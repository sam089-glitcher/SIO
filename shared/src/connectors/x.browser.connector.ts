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

export class XBrowserConnector implements BrowserSessionConnector<Page> {
  readonly platform = 'X' as const;
  readonly kind = 'browser_session' as const;
  readonly displayName = 'X (Twitter)';
  readonly officialUrl = 'https://x.com/home';
  readonly loginUrl = 'https://x.com/i/flow/login';
  readonly termsNotice =
    'Uses an authorised company browser session on x.com. Respects rate limits, login prompts, and anti-bot challenges without bypass.';

  async inspectSession(page: Page, verifyCollection = true): Promise<SessionInspectionResult> {
    const checkedAt = new Date().toISOString();
    try {
      await page.goto(this.officialUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await settleSearchPage(page);
      await politeDelay(1500);

      const restrictions = await detectPageRestrictions(page);
      if (restrictions.captchaDetected) {
        return {
          loginStatus: 'CHALLENGE_REQUIRED',
          sessionStatus: 'REAUTH_REQUIRED',
          collectionVerified: false,
          collectionStatus: 'CAPTCHA_BLOCKED',
          permissions: [],
          errorMessage: 'X requires a security/CAPTCHA check. Complete it manually via Open Official Website.',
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
          errorMessage: 'X is currently rate-limiting requests.',
          checkedAt,
        };
      }

      const url = page.url();
      const cookies = await page.context().cookies('https://x.com');
      const hasAuthCookie = cookies.some((c) => c.name === 'auth_token');
      const isLoginRedirect = url.includes('/i/flow/login') || url.includes('/login');

      if (!hasAuthCookie || isLoginRedirect) {
        return {
          loginStatus: cookies.length > 0 ? 'EXPIRED' : 'DISCONNECTED',
          sessionStatus: cookies.length > 0 ? 'EXPIRED' : 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: [],
          errorMessage: 'X company session is not signed in or has expired. Re-authenticate manually.',
          checkedAt,
        };
      }

      if (!verifyCollection) {
        return {
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: ['browser_session'],
          checkedAt,
        };
      }

      await page.goto('https://x.com/search?q=public%20health&f=live', {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await settleSearchPage(page);
      await page
        .waitForSelector('article[data-testid="tweet"]', { timeout: 9000 })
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
          errorMessage: 'X search triggered a verification challenge.',
          checkedAt,
        };
      }

      const tweetCount = await page
        .locator('article[data-testid="tweet"]')
        .count()
        .catch(() => 0);

      return {
        loginStatus: 'LOGGED_IN',
        sessionStatus: 'ACTIVE',
        collectionVerified: tweetCount > 0,
        collectionStatus: tweetCount > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
        permissions: tweetCount > 0 ? ['read_public_search', 'browser_session'] : ['browser_session'],
        errorMessage:
          tweetCount > 0
            ? undefined
            : 'Session is logged in, but X search feed did not render accessible posts.',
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
      ...params.keywords.map((k) => (k.includes(' ') ? `"${k}"` : k)),
      ...params.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)),
    ].filter(Boolean);
    if (terms.length === 0) {
      return { posts: [], warnings: ['No search terms supplied for X browser discovery.'] };
    }

    const q = terms.slice(0, 5).join(' OR ');
    const targetUrl = `https://x.com/search?q=${encodeURIComponent(q)}&f=live`;

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await settleSearchPage(page);
    await scrollVisibleResults(page, 'article[data-testid="tweet"]', 4);
    await politeDelay(2500);

    const check = await detectPageRestrictions(page);
    if (check.captchaDetected || page.url().includes('/i/flow/login')) {
      throw new Error('X session expired or requires security challenge. Manual re-login required.');
    }
    if (check.rateLimited) {
      throw new Error('X rate limit detected. Retry after backoff.');
    }

    const limit = Math.min(Math.max(params.limit || 15, 1), 30);
    const extracted = await page.evaluate((maxItems) => {
      const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
      const items: Array<{
        id: string;
        text: string;
        url: string;
        timestamp: string;
        author?: string;
        likes: number;
        comments: number;
        shares: number;
        views: number;
      }> = [];

      for (const art of articles.slice(0, maxItems)) {
        const textEl = art.querySelector('[data-testid="tweetText"]');
        const text = (textEl?.textContent || '').trim();
        const linkEl = art.querySelector('a[href*="/status/"]') as HTMLAnchorElement | null;
        const timeEl = art.querySelector('time');
        const author = art.querySelector('[data-testid="User-Name"]')?.textContent?.trim() || undefined;
        const labels = Array.from(art.querySelectorAll('[aria-label]'))
          .map((el) => el.getAttribute('aria-label') || '')
          .join(' ')
          .toLowerCase();
        const metric = (pattern: RegExp) =>
          Number((labels.match(pattern)?.[1] || '0').replace(/,/g, '')) || 0;
        const url = linkEl?.href || '';
        if (!text || !url) continue;
        const statusId = url.split('/status/')[1]?.split(/[?/]/)[0] || url;
        items.push({
          id: statusId,
          text,
          url,
          timestamp: timeEl?.getAttribute('datetime') || new Date().toISOString(),
          author,
          likes: metric(/([\d,]+) likes?/),
          comments: metric(/([\d,]+) repl(?:y|ies)/),
          shares: metric(/([\d,]+) reposts?/),
          views: metric(/([\d,]+) views?/),
        });
      }
      return items;
    }, limit);

    const posts: NormalizedDiscoveredPost[] = extracted.map((t) => ({
      externalId: t.id,
      platform: 'X',
      postUrl: t.url,
      text: t.text,
      publishedAt: new Date(t.timestamp),
      communityOrChannel: 'X Public Search',
      topicMetadata: t.author ? { author: t.author } : undefined,
      hashtags: extractHashtags(t.text),
      engagement: { likes: t.likes, comments: t.comments, shares: t.shares, views: t.views },
      comments: [],
      provenance: {
        connector: 'XBrowserConnector',
        accessMode: 'browser_session',
        fetchedAt: new Date().toISOString(),
        apiEndpoint: targetUrl,
      },
    }));

    return {
      posts,
      warnings: posts.length === 0 ? ['No visible posts captured on X search page.'] : [],
      collectionStatus: posts.length > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
    };
  }
}
