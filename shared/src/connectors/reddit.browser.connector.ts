import { Page } from 'playwright';
import {
  BrowserSessionConnector,
  ConnectorFetchResult,
  NormalizedDiscoveredPost,
  PlatformSearchParams,
  SessionInspectionResult,
} from '../types';
import {
  detectPageRestrictions,
  extractHashtags,
  politeDelay,
  scrollVisibleResults,
  settleSearchPage,
} from './browserHelpers';

export class RedditBrowserConnector implements BrowserSessionConnector<Page> {
  readonly platform = 'REDDIT' as const;
  readonly kind = 'browser_session' as const;
  readonly displayName = 'Reddit';
  readonly officialUrl = 'https://www.reddit.com';
  readonly loginUrl = 'https://www.reddit.com/login';
  readonly termsNotice =
    'Uses an authorised company browser session on reddit.com. Never bypasses CAPTCHAs, rate limits, or private subreddit rules.';

  async inspectSession(page: Page, verifyCollection = true): Promise<SessionInspectionResult> {
    const checkedAt = new Date().toISOString();
    try {
      await page.goto(this.officialUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await settleSearchPage(page);
      await politeDelay(1000);

      const restrictions = await detectPageRestrictions(page);
      if (restrictions.captchaDetected) {
        return {
          loginStatus: 'CHALLENGE_REQUIRED',
          sessionStatus: 'REAUTH_REQUIRED',
          collectionVerified: false,
          collectionStatus: 'CAPTCHA_BLOCKED',
          permissions: [],
          errorMessage: 'Reddit presented a human verification challenge. Complete it manually via Open Official Website.',
          checkedAt,
        };
      }
      if (restrictions.rateLimited) {
        return {
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          collectionVerified: false,
          collectionStatus: 'RATE_LIMITED',
          permissions: ['browser_session'],
          errorMessage: 'Reddit is temporarily rate-limiting requests.',
          checkedAt,
        };
      }

      const cookies = await page.context().cookies('https://www.reddit.com');
      const hasSessionCookie = cookies.some(
        (c) => c.name === 'reddit_session' || c.name === 'token_v2'
      );

      const loginBtnVisible =
        (await page.locator('a[href*="/login"], #login-button').count().catch(() => 0)) > 0;
      const isLoggedIn = hasSessionCookie && !loginBtnVisible;

      if (!isLoggedIn) {
        return {
          loginStatus: cookies.length > 0 ? 'EXPIRED' : 'DISCONNECTED',
          sessionStatus: cookies.length > 0 ? 'EXPIRED' : 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: [],
          errorMessage: 'Reddit company session is not logged in or has expired. Please sign in manually.',
          checkedAt,
        };
      }

      if (!verifyCollection) {
        return {
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: ['read_public_discussions'],
          checkedAt,
        };
      }

      // Verify ability to actually view permitted search results
      await page.goto('https://www.reddit.com/search/?q=health&sort=new', {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await settleSearchPage(page);
      await page
        .waitForSelector('shreddit-post, [data-testid="post-container"], a[href*="/comments/"]', {
          timeout: 8000,
        })
        .catch(() => {});
      await politeDelay(800);
      const searchCheck = await detectPageRestrictions(page);
      if (searchCheck.captchaDetected) {
        return {
          loginStatus: 'CHALLENGE_REQUIRED',
          sessionStatus: 'REAUTH_REQUIRED',
          collectionVerified: false,
          collectionStatus: 'CAPTCHA_BLOCKED',
          permissions: ['browser_session'],
          errorMessage: 'Reddit search triggered verification challenge.',
          checkedAt,
        };
      }

      const postCount = await page
        .locator('shreddit-post, [data-testid="post-container"], a[href*="/comments/"]')
        .count()
        .catch(() => 0);

      return {
        loginStatus: 'LOGGED_IN',
        sessionStatus: 'ACTIVE',
        collectionVerified: postCount > 0,
        collectionStatus: postCount > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
        permissions: postCount > 0 ? ['read_public_discussions', 'search_permitted_pages'] : ['browser_session'],
        errorMessage:
          postCount > 0
            ? undefined
            : 'Session is logged in, but search results did not render accessible posts.',
        checkedAt,
      };
    } catch (err) {
      return {
        loginStatus: 'EXPIRED',
        sessionStatus: 'ERROR',
        collectionVerified: false,
        collectionStatus: 'RESTRICTED_BY_PLATFORM',
        permissions: [],
        errorMessage: err instanceof Error ? err.message : String(err),
        checkedAt,
      };
    }
  }

  async fetchContentWithPage(
    page: Page,
    params: PlatformSearchParams
  ): Promise<ConnectorFetchResult> {
    const terms = [
      ...params.keywords,
      ...params.hashtags.map((h) => h.replace(/^#/, '')),
    ].filter(Boolean);
    if (terms.length === 0) {
      return { posts: [], warnings: ['No keywords supplied for Reddit browser discovery.'] };
    }

    const q = terms.slice(0, 5).join(' OR ');
    const sub =
      params.subreddits && params.subreddits.length === 1
        ? `/r/${encodeURIComponent(params.subreddits[0].replace(/^r\//i, ''))}`
        : '';
    const targetUrl = `https://www.reddit.com${sub}/search/?q=${encodeURIComponent(q)}&sort=new&t=month`;

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await settleSearchPage(page);
    await scrollVisibleResults(page, 'shreddit-post, [data-testid="post-container"]', 4);
    await politeDelay(1800);

    const check = await detectPageRestrictions(page);
    if (check.captchaDetected) {
      throw new Error('Reddit presented a CAPTCHA or verification check. Manual re-authentication required.');
    }
    if (check.rateLimited) {
      throw new Error('Reddit rate limit detected in browser session. Retry after backoff.');
    }

    const limit = Math.min(Math.max(params.limit || 15, 1), 30);
    const extracted = await page.evaluate((maxItems) => {
      const results: Array<{
        id: string;
        title: string;
        text: string;
        url: string;
        subreddit: string;
        timestamp: string;
        comments: number;
        likes: number;
        author?: string;
      }> = [];

      const shredditPosts = Array.from(document.querySelectorAll('shreddit-post'));
      for (const el of shredditPosts.slice(0, maxItems)) {
        const permalink = el.getAttribute('permalink') || '';
        const id = el.getAttribute('id') || permalink;
        const title = el.getAttribute('post-title') || '';
        const subreddit = el.getAttribute('subreddit-prefixed-name') || 'Reddit';
        const timestamp = el.getAttribute('created-timestamp') || '';
        const commentCount = Number(el.getAttribute('comment-count') || 0);
        const score = Number(el.getAttribute('score') || 0);
        const author = el.getAttribute('author') || undefined;
        const body = (el.querySelector('[slot="text-body"]')?.textContent || '').trim();
        if (!permalink || (!title && !body)) continue;
        results.push({
          id,
          title,
          text: [title, body].filter(Boolean).join('\n\n'),
          url: permalink.startsWith('http') ? permalink : `https://www.reddit.com${permalink}`,
          subreddit,
          timestamp,
          comments: Number.isNaN(commentCount) ? 0 : commentCount,
          likes: Number.isNaN(score) ? 0 : score,
          author,
        });
      }

      if (results.length === 0) {
        const links = Array.from(document.querySelectorAll('a[href*="/comments/"]'));
        const seen = new Set<string>();
        for (const a of links) {
          const href = (a as HTMLAnchorElement).href;
          const text = (a.textContent || '').trim();
          if (!href || text.length < 10 || seen.has(href)) continue;
          seen.add(href);
          results.push({
            id: href,
            title: text,
            text,
            url: href,
            subreddit: 'Reddit',
            timestamp: a.closest('shreddit-post')?.getAttribute('created-timestamp') ||
              a.closest('article')?.querySelector('time')?.getAttribute('datetime') || '',
            comments: 0,
            likes: 0,
            author: a.closest('shreddit-post')?.getAttribute('author') || undefined,
          });
          if (results.length >= maxItems) break;
        }
      }

      return results;
    }, limit);

    const posts: NormalizedDiscoveredPost[] = extracted.map((item) => ({
      externalId: item.id,
      platform: 'REDDIT',
      postUrl: item.url,
      title: item.title || undefined,
      text: item.text,
      publishedAt: item.timestamp && !Number.isNaN(Date.parse(item.timestamp)) ? new Date(item.timestamp) : new Date(),
      communityOrChannel: item.subreddit,
      topicMetadata: item.author ? { author: item.author } : undefined,
      hashtags: extractHashtags(item.text),
      engagement: {
        likes: item.likes,
        comments: item.comments,
      },
      comments: [],
      provenance: {
        connector: 'RedditBrowserConnector',
        accessMode: 'browser_session',
        fetchedAt: new Date().toISOString(),
        apiEndpoint: targetUrl,
      },
    }));

    return {
      posts,
      warnings: posts.length === 0 ? ['No public posts matched on Reddit search page.'] : [],
      collectionStatus: posts.length > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
    };
  }
}
