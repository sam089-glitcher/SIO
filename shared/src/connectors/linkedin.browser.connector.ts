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

export class LinkedInBrowserConnector implements BrowserSessionConnector<Page> {
  readonly platform = 'LINKEDIN' as const;
  readonly kind = 'browser_session' as const;
  readonly displayName = 'LinkedIn';
  readonly officialUrl = 'https://www.linkedin.com/feed/';
  readonly loginUrl = 'https://www.linkedin.com/login';
  readonly termsNotice =
    'Uses an authorised company browser session on linkedin.com. Respects checkpoints, privacy boundaries, and rate limits.';

  async inspectSession(page: Page, verifyCollection = true): Promise<SessionInspectionResult> {
    const checkedAt = new Date().toISOString();
    try {
      await page.goto(this.officialUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await settleSearchPage(page);
      await politeDelay(1500);

      const restrictions = await detectPageRestrictions(page);
      if (restrictions.captchaDetected || page.url().includes('/checkpoint/')) {
        return {
          loginStatus: 'CHALLENGE_REQUIRED',
          sessionStatus: 'REAUTH_REQUIRED',
          collectionVerified: false,
          collectionStatus: 'CAPTCHA_BLOCKED',
          permissions: [],
          errorMessage: 'LinkedIn presented a security checkpoint. Complete it manually via Open Official Website.',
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
          errorMessage: 'LinkedIn temporarily rate-limited requests.',
          checkedAt,
        };
      }

      const url = page.url();
      const cookies = await page.context().cookies('https://www.linkedin.com');
      const hasLiAt = cookies.some((c) => c.name === 'li_at');
      const isLoginPage = url.includes('/login') || url.includes('/uas/login');

      if (!hasLiAt || isLoginPage) {
        return {
          loginStatus: cookies.length > 0 ? 'EXPIRED' : 'DISCONNECTED',
          sessionStatus: cookies.length > 0 ? 'EXPIRED' : 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          permissions: [],
          errorMessage: 'LinkedIn company session is not logged in or has expired.',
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

      await page.goto(
        'https://www.linkedin.com/search/results/content/?keywords=public%20health',
        { waitUntil: 'domcontentloaded', timeout: 25000 }
      );
      await settleSearchPage(page);
      await page
        .waitForSelector('.feed-shared-update-v2, .update-components-text, [data-urn*="activity"]', {
          timeout: 9000,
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
          errorMessage: 'LinkedIn search triggered a verification checkpoint.',
          checkedAt,
        };
      }

      const resultCount = await page
        .locator('.feed-shared-update-v2, .update-components-text, [data-urn*="activity"]')
        .count()
        .catch(() => 0);

      return {
        loginStatus: 'LOGGED_IN',
        sessionStatus: 'ACTIVE',
        collectionVerified: resultCount > 0,
        collectionStatus: resultCount > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
        permissions:
          resultCount > 0 ? ['read_permitted_posts', 'browser_session'] : ['browser_session'],
        errorMessage:
          resultCount > 0
            ? undefined
            : 'Session is logged in, but LinkedIn content search did not render accessible posts.',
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
    const terms = [...params.keywords, ...params.hashtags.map((h) => h.replace(/^#/, ''))].filter(
      Boolean
    );
    if (terms.length === 0) {
      return { posts: [], warnings: ['No keywords supplied for LinkedIn browser discovery.'] };
    }

    const q = terms.slice(0, 4).join(' ');
    const targetUrl = `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(
      q
    )}&sortBy=%22date_posted%22`;

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await settleSearchPage(page);
    await scrollVisibleResults(page, '.feed-shared-update-v2, .occludable-update, [data-urn*="urn:li:activity"]', 4);
    await politeDelay(2500);

    const check = await detectPageRestrictions(page);
    if (
      check.captchaDetected ||
      page.url().includes('/login') ||
      page.url().includes('/checkpoint/')
    ) {
      throw new Error('LinkedIn session expired or checkpoint triggered. Manual re-login required.');
    }
    if (check.rateLimited) {
      throw new Error('LinkedIn rate limit detected. Retry after backoff.');
    }

    const extracted = await page.evaluate((maxItems) => {
      const cards = Array.from(
        document.querySelectorAll('.feed-shared-update-v2, .occludable-update, [data-urn*="urn:li:activity"]')
      );
      const items: Array<{
        id: string;
        text: string;
        url: string;
        author?: string;
        timestamp?: string;
        likes: number;
        comments: number;
      }> = [];
      for (const card of cards.slice(0, maxItems)) {
        const urn = card.getAttribute('data-urn') || '';
        const text = (
          card.querySelector('.update-components-text, .feed-shared-text, .break-words')?.textContent || ''
        ).trim();
        if (!text) continue;
        const id = urn || String(items.length + 1) + '-' + text.slice(0, 24);
        const url = urn
          ? `https://www.linkedin.com/feed/update/${encodeURIComponent(urn)}/`
          : 'https://www.linkedin.com/feed/';
        const author = card.querySelector('.update-components-actor__name, .feed-shared-actor__name, .update-components-actor__title')?.textContent?.trim();
        const timestamp = card.querySelector('time')?.getAttribute('datetime') || undefined;
        const labels = Array.from(card.querySelectorAll('[aria-label]'))
          .map((el) => el.getAttribute('aria-label') || '')
          .join(' ')
          .toLowerCase();
        const metric = (pattern: RegExp) =>
          Number((labels.match(pattern)?.[1] || '0').replace(/,/g, '')) || 0;
        items.push({
          id,
          text,
          url,
          author: author || undefined,
          timestamp,
          likes: metric(/([\d,]+) reactions?/),
          comments: metric(/([\d,]+) comments?/),
        });
      }
      return items;
    }, Math.min(params.limit || 12, 25));

    const posts: NormalizedDiscoveredPost[] = extracted.map((item) => ({
      externalId: item.id,
      platform: 'LINKEDIN',
      postUrl: item.url,
      text: item.text,
      publishedAt: item.timestamp && !Number.isNaN(Date.parse(item.timestamp)) ? new Date(item.timestamp) : new Date(),
      communityOrChannel: 'LinkedIn Permitted Content',
      topicMetadata: item.author ? { author: item.author } : undefined,
      hashtags: extractHashtags(item.text),
      engagement: { likes: item.likes, comments: item.comments },
      comments: [],
      provenance: {
        connector: 'LinkedInBrowserConnector',
        accessMode: 'browser_session',
        fetchedAt: new Date().toISOString(),
        apiEndpoint: targetUrl,
      },
    }));

    return {
      posts,
      warnings: posts.length === 0 ? ['No accessible LinkedIn posts matched query.'] : [],
      collectionStatus: posts.length > 0 ? 'VERIFIED_ACCESSIBLE' : 'RESTRICTED_BY_PLATFORM',
    };
  }
}
