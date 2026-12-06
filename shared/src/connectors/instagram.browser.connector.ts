import { Page } from 'playwright';
import crypto from 'crypto';
import { SessionAuthRequiredError } from '../browser/sessionManager';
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

export interface InstagramDetailSnapshot {
  url: string;
  caption: string;
  author?: string;
  publishedAt?: string;
  likes?: number;
  commentCount?: number;
  comments: Array<{ author?: string; text: string; publishedAt?: string; likeCount?: number; url?: string }>;
}

export function normalizeInstagramPostDetail(
  snapshot: InstagramDetailSnapshot,
  fetchedAt = new Date()
): NormalizedDiscoveredPost | null {
  const text = snapshot.caption.trim();
  if (!text) return null;
  const postUrl = snapshot.url.split('?')[0];
  const externalId = postUrl.split('/').filter(Boolean).pop();
  if (!externalId) return null;
  const comments = snapshot.comments.slice(0, 20).filter((comment) => comment.text.trim()).map((comment, index) => {
    const publishedAt = comment.publishedAt ? new Date(comment.publishedAt) : fetchedAt;
    const stable = [comment.author || '', comment.text.trim(), comment.publishedAt || '', index].join('|');
    return {
      externalId: comment.url?.split('/').filter(Boolean).pop() || crypto.createHash('sha256').update(stable).digest('hex'),
      text: comment.text.trim(),
      publishedAt: Number.isNaN(publishedAt.getTime()) ? fetchedAt : publishedAt,
      likeCount: comment.likeCount || 0,
      metadata: { ...(comment.author ? { author: comment.author } : {}), ...(comment.url ? { commentPermalink: comment.url } : {}) },
    };
  });
  const publishedAt = snapshot.publishedAt ? new Date(snapshot.publishedAt) : fetchedAt;
  return {
    externalId, platform: 'INSTAGRAM', postUrl, text, publishedAt: Number.isNaN(publishedAt.getTime()) ? fetchedAt : publishedAt,
    communityOrChannel: snapshot.author ? `Instagram · ${snapshot.author}` : 'Instagram',
    topicMetadata: snapshot.author ? { author: snapshot.author } : undefined,
    hashtags: extractHashtags(text),
    engagement: { ...(snapshot.likes !== undefined ? { likes: snapshot.likes } : {}), ...(snapshot.commentCount !== undefined ? { comments: snapshot.commentCount } : {}) },
    comments,
    provenance: { connector: 'InstagramBrowserConnector', accessMode: 'browser_session', fetchedAt: fetchedAt.toISOString(), apiEndpoint: postUrl },
  };
}

export class InstagramBrowserConnector implements BrowserSessionConnector<Page> {
  readonly platform = 'INSTAGRAM' as const;
  readonly kind = 'browser_session' as const;
  readonly displayName = 'Instagram';
  readonly officialUrl = 'https://www.instagram.com/';
  readonly loginUrl = 'https://www.instagram.com/accounts/login/';
  readonly termsNotice =
    'Uses an authorised company browser session on instagram.com. Respects login checkpoints, 2FA, and public content visibility.';

  private async waitForPostsOnPage(page: Page, timeoutMs = 9000): Promise<number> {
    await page
      .waitForSelector('a[href*="/p/"], a[href*="/reel/"], article', { timeout: timeoutMs })
      .catch(() => {});
    await politeDelay(800);
    return page
      .locator('a[href*="/p/"], a[href*="/reel/"]')
      .count()
      .catch(() => 0);
  }

  private async hasManualChallenge(page: Page): Promise<boolean> {
    if (/\/challenge|\/checkpoint/.test(page.url())) return true;
    const captchaFrame = await page.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="arkose"]').count().catch(() => 0);
    if (captchaFrame > 0) return true;
    const body = await page.evaluate(() => (document.body?.innerText || '').slice(0, 4000).toLowerCase()).catch(() => '');
    return ['verify you are human', 'confirm you’re human', "confirm you're human", 'unusual activity', 'complete the security check', 'enter the characters you see'].some((signal) => body.includes(signal));
  }

  async inspectSession(page: Page, verifyCollection = true): Promise<SessionInspectionResult> {
    const checkedAt = new Date().toISOString();
    try {
      await page.goto(this.officialUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await settleSearchPage(page);
      await politeDelay(1500);

      const restrictions = await detectPageRestrictions(page);
      if (await this.hasManualChallenge(page)) {
        return {
          loginStatus: 'CHALLENGE_REQUIRED',
          sessionStatus: 'REAUTH_REQUIRED',
          collectionVerified: false,
          collectionStatus: 'CAPTCHA_BLOCKED',
          permissions: [],
          errorMessage:
            'Instagram triggered a security checkpoint or challenge. Complete manually via Open Official Website.',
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
          errorMessage: 'Instagram temporarily rate-limited navigation.',
          checkedAt,
        };
      }

      const url = page.url();
      const cookies = await page.context().cookies('https://www.instagram.com');
      const hasSessionCookie = cookies.some((c) => c.name === 'sessionid');
      const isLoginPage = url.includes('/accounts/login');

      if (!hasSessionCookie || isLoginPage) {
        return {
          loginStatus: cookies.length > 0 ? 'EXPIRED' : 'DISCONNECTED',
          sessionStatus: cookies.length > 0 ? 'EXPIRED' : 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: [],
          errorMessage: 'Instagram company session is not logged in or has expired.',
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

      // Check keyword/hashtag search, then tag page, then Explore feed (Instagram varies routes by region)
      const probeUrls = [
        'https://www.instagram.com/explore/search/keyword/?q=%23health',
        'https://www.instagram.com/explore/tags/health/',
        'https://www.instagram.com/explore/',
      ];

      let postCount = 0;
      for (const probeUrl of probeUrls) {
        await page.goto(probeUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await settleSearchPage(page);
        if (/\/challenge|\/checkpoint/.test(page.url()) || (await this.hasManualChallenge(page))) {
          return {
            loginStatus: 'CHALLENGE_REQUIRED',
            sessionStatus: 'REAUTH_REQUIRED',
            collectionVerified: false,
            collectionStatus: 'CAPTCHA_BLOCKED',
            permissions: ['browser_session'],
            errorMessage: 'Instagram public discovery view required re-authentication or verification.',
            checkedAt,
          };
        }
        postCount = await this.waitForPostsOnPage(page, 9000);
        if (page.url().includes('/accounts/login')) {
          return {
            loginStatus: 'EXPIRED', sessionStatus: 'EXPIRED', collectionVerified: false,
            collectionStatus: 'NOT_VERIFIED', permissions: [],
            errorMessage: 'Instagram session expired during public discovery; sign in manually.', checkedAt,
          };
        }
        if (postCount > 0) break;
      }

      return {
        loginStatus: 'LOGGED_IN',
        sessionStatus: 'ACTIVE',
        collectionVerified: postCount > 0,
        collectionStatus: postCount > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
        permissions:
          postCount > 0 ? ['read_public_posts', 'browser_session'] : ['browser_session'],
        errorMessage:
          postCount > 0
            ? undefined
            : 'Session is logged in, but Instagram search/explore views did not render public posts.',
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
    const rawTerms = [
      ...params.hashtags.map((h) => h.replace(/^#/, '').trim()),
      ...params.keywords.map((k) => k.trim()),
    ].filter(Boolean);

    if (rawTerms.length === 0) {
      return {
        posts: [],
        warnings: ['No hashtag or keyword available for Instagram browser view.'],
      };
    }

    const posts: NormalizedDiscoveredPost[] = [];
    const warnings: string[] = [];

    const maxItems = Math.min(Math.max(params.limit || 10, 1), 3);
    const deadline = Date.now() + 105000;
    const candidates: Array<{ id: string; url: string }> = [];
    for (const term of rawTerms.slice(0, 3)) {
      if (posts.length >= maxItems) break;
      if (Date.now() >= deadline - 30000) break;
      const cleanTag = term.replace(/[^a-zA-Z0-9_]/g, '');
      const candidateUrls = [
        `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(term)}`,
        ...(cleanTag ? [`https://www.instagram.com/explore/tags/${encodeURIComponent(cleanTag)}/`] : []),
      ];

      let extracted: Array<{ id: string; url: string }> = [];
      let usedUrl = candidateUrls[0];

      for (const targetUrl of candidateUrls) {
        usedUrl = targetUrl;
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
        await settleSearchPage(page);
        await this.waitForPostsOnPage(page, 9000);
        await scrollVisibleResults(page, 'a[href*="/p/"], a[href*="/reel/"]', 3);

        const check = await detectPageRestrictions(page);
        const visiblePostCount = await page.locator('a[href*="/p/"], a[href*="/reel/"]').count().catch(() => 0);
        if (/\/challenge|\/checkpoint/.test(page.url()) || (visiblePostCount === 0 && await this.hasManualChallenge(page))) {
          throw new SessionAuthRequiredError('Instagram security checkpoint requires manual resolution; automated collection stopped.', 'CHALLENGE_REQUIRED', 'REAUTH_REQUIRED', 'CAPTCHA_BLOCKED');
        }
        if (page.url().includes('/accounts/login')) throw new SessionAuthRequiredError('Instagram login expired; sign in manually to continue.', 'EXPIRED', 'EXPIRED', 'NOT_VERIFIED');
        if (check.rateLimited && visiblePostCount === 0) {
          throw new Error('Instagram rate limit detected. Retry after backoff.');
        }

        const found = await page.evaluate((maxItems) => {
          const anchors = Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]'));
          const items: Array<{ id: string; url: string }> = [];
          const seen = new Set<string>();
          for (const a of anchors) {
            const href = (a as HTMLAnchorElement).href;
            if (!href || seen.has(href)) continue;
            seen.add(href);
            const id = href.split('/').filter(Boolean).pop() || href;
            items.push({ id, url: href });
            if (items.length >= maxItems) break;
          }
          return items;
        }, Math.max(1, maxItems - posts.length));
        extracted = found;

        if (extracted.length > 0) break;
      }

      candidates.push(...extracted);
    }

    const candidateUrls = new Set(candidates.map((candidate) => candidate.url.split('?')[0]));
    for (const known of params.knownPosts || []) {
      if (candidates.length >= maxItems) break;
      const url = known.postUrl.split('?')[0];
      if (!candidateUrls.has(url)) {
        candidates.push({ id: known.externalId, url });
        candidateUrls.add(url);
      }
    }

    const visited = new Set<string>();
    for (const item of candidates) {
      if (posts.length >= maxItems || Date.now() >= deadline) break;
      const url = item.url.split('?')[0];
      if (visited.has(url)) continue;
      visited.add(url);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined);
      await settleSearchPage(page);
      await page.waitForSelector('article', { timeout: 4500 }).catch(() => undefined);
      const detailVisible = (await page.locator('article').count().catch(() => 0)) > 0;
      if (/\/challenge|\/checkpoint/.test(page.url()) || (!detailVisible && await this.hasManualChallenge(page))) {
        throw new SessionAuthRequiredError('Instagram detail view requires manual sign-in or security checkpoint resolution.', 'CHALLENGE_REQUIRED', 'REAUTH_REQUIRED', 'CAPTCHA_BLOCKED');
      }
      if (page.url().includes('/accounts/login')) throw new SessionAuthRequiredError('Instagram login expired; sign in manually to continue.', 'EXPIRED', 'EXPIRED', 'NOT_VERIFIED');
      for (let expansion = 0; expansion < 3; expansion += 1) {
        const expand = page.getByText(/view all .*comments|view more comments/i).first();
        if (!(await expand.isVisible().catch(() => false))) break;
        await expand.click({ timeout: 900 }).catch(() => undefined);
        await politeDelay(350);
      }
      await scrollVisibleResults(page, 'article li', 2);
      const snapshot = await page.evaluate(() => {
        const article = document.querySelector('article') || document.querySelector('main') || document.querySelector('[role="dialog"]');
        if (!article) return { url: location.href, caption: '', comments: [], debug: { articleFound: false, mainFound: Boolean(document.querySelector('main')), h1Count: document.querySelectorAll('h1').length, autoSpanCount: document.querySelectorAll('span[dir="auto"]').length, ogDescriptionLength: document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.length || 0 } };
        const textOf = (el: Element | null) => (el?.textContent || '').trim();
        const captionNode = article.querySelector('h1') || article.querySelector('[data-testid="post-caption"]') ||
          article.querySelector('[data-sentry-component*="Caption"]') ||
          Array.from(article.querySelectorAll('span[dir="auto"]')).find((el) => (el.textContent || '').trim().length > 20) || null;
        const time = article.querySelector('time[datetime]') as HTMLTimeElement | null;
        const authorLink = article.querySelector('header a[href^="/"]') as HTMLAnchorElement | null;
        const body = (article as HTMLElement).innerText || '';
        const likeMatch = body.match(/([\d,.]+\s*[KMB]?)\s+likes?/i);
        const count = (value?: string) => { if (!value) return undefined; const v = value.replace(/,/g, '').trim(); const m = v.match(/^([\d.]+)\s*([KMB])?$/i); if (!m) return undefined; const factor = { K: 1e3, M: 1e6, B: 1e9 }[String(m[2] || '').toUpperCase()] || 1; return Math.round(Number(m[1]) * factor); };
        const comments = Array.from(article.querySelectorAll('ul li')).map((li) => {
          const spans = Array.from(li.querySelectorAll('span[dir="auto"]')).map((el) => (el.textContent || '').trim()).filter(Boolean);
          const links = Array.from(li.querySelectorAll('a[href]')) as HTMLAnchorElement[];
          const author = links.find((a) => /^\/@?[^/]+\/$/.test(new URL(a.href).pathname))?.textContent?.trim();
          const timeEl = li.querySelector('time[datetime]') as HTMLTimeElement | null;
          const permalink = timeEl?.closest('a') as HTMLAnchorElement | null;
          const text = spans.filter((s) => s !== author).sort((a,b) => b.length-a.length)[0] || '';
          const likes = (li as HTMLElement).innerText.match(/(\d+)\s+likes?/i)?.[1];
          return { author, text, publishedAt: timeEl?.dateTime, likeCount: likes ? Number(likes) : 0, url: permalink?.href };
        }).filter((c) => c.text).slice(0, 20);
        let caption = textOf(captionNode);
        if (!caption) {
          const description = document.querySelector('meta[property="og:description"]')?.getAttribute('content') || document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
          const fromPost = description.match(/Instagram:\s*[“"']?(.*?)[”"']?\s*$/i)?.[1]?.trim();
          caption = (fromPost || description).trim();
        }
        return { url: location.href, caption, author: textOf(authorLink), publishedAt: time?.dateTime, likes: count(likeMatch?.[1]), commentCount: count(body.match(/([\d,.]+\s*[KMB]?)\s+comments?/i)?.[1]), comments, debug: { articleFound: true, articleTextLength: body.length, h1Count: article.querySelectorAll('h1').length, autoSpanCount: article.querySelectorAll('span[dir="auto"]').length, captionLength: caption.length, ogDescriptionLength: document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.length || 0 } };
      });
      const normalized = normalizeInstagramPostDetail(snapshot, new Date());
      if (normalized) posts.push(normalized);
      else warnings.push(`Instagram detail page had no usable caption (article=${Boolean(snapshot.debug?.articleFound)}, captionLength=${snapshot.debug?.captionLength || 0}, ogLength=${snapshot.debug?.ogDescriptionLength || 0}).`);
      await politeDelay(900);
    }

    if (posts.length === 0) warnings.push(candidates.length === 0
      ? 'Instagram search rendered no public post tiles; no detail pages were available.'
      : 'Instagram detail pages rendered no usable public captions in this pass.');

    return {
      posts,
      warnings,
      collectionStatus: 'VERIFIED_ACCESSIBLE',
    };
  }
}
