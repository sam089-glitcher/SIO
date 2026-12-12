import { Page, Response } from 'playwright';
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
  comments: InstagramCommentSnapshot[];
}

export interface InstagramCommentSnapshot {
  externalId?: string;
  author?: string;
  username?: string;
  displayName?: string;
  text: string;
  publishedAt?: string;
  likeCount?: number;
  url?: string;
}

const MAX_DATABASE_COUNT = 2_147_483_647;

function finiteInstagramMetric(value: unknown): number | undefined {
  const metric = Number(value);
  return Number.isFinite(metric) && metric >= 0
    ? Math.min(Math.floor(metric), MAX_DATABASE_COUNT)
    : undefined;
}

export function instagramProfileUrl(username: string | undefined): string | undefined {
  const cleanUsername = username?.trim().replace(/^@/, '');
  if (!cleanUsername || !/^[A-Za-z0-9._]{1,30}$/.test(cleanUsername)) return undefined;
  return `https://www.instagram.com/${cleanUsername}/`;
}

export function parseInstagramCount(value: string | undefined | null): number | undefined {
  const match = value?.trim().match(/^(\d+(?:[.,]\d+)?)\s*([KMB])?$/i);
  if (!match) return undefined;
  const raw = match[1];
  const normalized = /^\d{1,3}(?:,\d{3})+$/.test(raw)
    ? raw.replace(/,/g, '')
    : raw.replace(',', '.');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  const multiplier = { K: 1e3, M: 1e6, B: 1e9 }[String(match[2] || '').toUpperCase()] || 1;
  const count = Math.round(amount * multiplier);
  return Number.isFinite(count) && count >= 0 ? Math.min(count, MAX_DATABASE_COUNT) : undefined;
}

export function parseInstagramResponsePayload(body: string): unknown | null {
  const cleaned = body.replace(/^\uFEFF/, '').trim()
    .replace(/^(?:for\s*\(\s*;\s*;\s*\)\s*;|while\s*\(\s*1\s*\)\s*;|\)\]\}',?)/, '')
    .trim();
  if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) return null;
  try { return JSON.parse(cleaned) as unknown; } catch { return null; }
}

export function canonicalizeInstagramPostUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, 'https://www.instagram.com');
    if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/i);
    return match ? `https://www.instagram.com/${match[1].toLowerCase()}/${match[2]}/` : null;
  } catch { return null; }
}

const COMMENT_UI_NOISE = /^(?:reply|see translation|view replies?(?:\s*\(\d+\))?|liked by .+|audio|more|follow|like|share|comment|save|\d+[smhdw]|\d+(?:[,.]\d+)*\s*[KMB]?)$/i;
export function isUsefulInstagramComment(text: string, author = '', caption = ''): boolean {
  const value = text.replace(/\s+/g, ' ').trim();
  if (value.length < 2 || value.length > 4000 || COMMENT_UI_NOISE.test(value)) return false;
  if (/^\s*[\d,.]+\s*[KMB]?\s*$/i.test(value) || /^\s*\d+\s*[smhdw]\s*$/i.test(value)) return false;
  if (value.toLowerCase() === author.replace(/^@/, '').trim().toLowerCase() || value === caption.trim()) return false;
  return true;
}

export function extractInstagramCommentsFromPayload(payload: unknown, caption = ''): InstagramDetailSnapshot['comments'] {
  const found: InstagramDetailSnapshot['comments'] = [];
  const visited = new Set<object>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object' || visited.has(value as object)) return;
    visited.add(value as object);
    if (Array.isArray(value)) { for (const child of value) walk(child); return; }
    const node = value as Record<string, unknown>;
    const user = (node.owner || node.user || node.author) as Record<string, unknown> | undefined;
    const username = typeof user?.username === 'string' ? user.username : typeof node.username === 'string' ? node.username : undefined;
    const displayName = typeof user?.full_name === 'string' ? user.full_name : typeof node.full_name === 'string' ? node.full_name : undefined;
    const author = username;
    const text = typeof node.text === 'string' ? node.text : undefined;
    const id = node.pk ?? node.id ?? node.comment_id;
    if (text && author && id !== undefined && isUsefulInstagramComment(text, author, caption)) {
      const createdRaw = node.created_at_utc ?? node.created_at ?? node.timestamp;
      const created = Number(createdRaw);
      const parsedDate = Number.isFinite(created) ? new Date(created < 1e12 ? created * 1000 : created) : new Date(String(createdRaw || ''));
      const date = Number.isNaN(parsedDate.getTime()) ? undefined : parsedDate.toISOString();
      found.push({ externalId: String(id), author, username, displayName, text, publishedAt: date, likeCount: finiteInstagramMetric(node.comment_like_count ?? node.like_count) ?? 0, url: typeof node.permalink === 'string' ? node.permalink : undefined });
    }
    for (const child of Object.values(node)) walk(child);
  };
  walk(payload);
  return Array.from(new Map(found.map((item) => [`${item.author}|${item.text}|${item.publishedAt || ''}`, item])).values()).slice(0, 20);
}

export function normalizeInstagramPostDetail(
  snapshot: InstagramDetailSnapshot,
  fetchedAt = new Date()
): NormalizedDiscoveredPost | null {
  const text = snapshot.caption.trim();
  if (!text) return null;
  const postUrl = canonicalizeInstagramPostUrl(snapshot.url);
  const externalId = postUrl?.split('/').filter(Boolean).pop();
  if (!postUrl || !externalId) return null;
  const comments = snapshot.comments.slice(0, 20).filter((comment) => isUsefulInstagramComment(comment.text, comment.username || comment.author, text)).map((comment, index) => {
    const publishedAt = comment.publishedAt ? new Date(comment.publishedAt) : fetchedAt;
    const stable = [comment.author || '', comment.text.trim(), comment.publishedAt || '', index].join('|');
    return {
      externalId: comment.externalId || comment.url?.split('/').filter(Boolean).pop() || crypto.createHash('sha256').update(stable).digest('hex'),
      text: comment.text.trim(),
      publishedAt: Number.isNaN(publishedAt.getTime()) ? fetchedAt : publishedAt,
      likeCount: finiteInstagramMetric(comment.likeCount) ?? 0,
      metadata: {
        ...(comment.author ? { author: comment.author } : {}),
        ...(comment.username || comment.author ? { username: (comment.username || comment.author)!.replace(/^@/, '') } : {}),
        ...(comment.displayName ? { displayName: comment.displayName } : {}),
        ...(instagramProfileUrl(comment.username || comment.author) ? { profileUrl: instagramProfileUrl(comment.username || comment.author) } : {}),
        ...(comment.url ? { commentPermalink: comment.url } : {}),
      },
    };
  });
  const publishedAt = snapshot.publishedAt ? new Date(snapshot.publishedAt) : fetchedAt;
  const likes = finiteInstagramMetric(snapshot.likes);
  const commentCount = finiteInstagramMetric(snapshot.commentCount);
  return {
    externalId, platform: 'INSTAGRAM', postUrl, text, publishedAt: Number.isNaN(publishedAt.getTime()) ? fetchedAt : publishedAt,
    communityOrChannel: snapshot.author ? `Instagram · ${snapshot.author}` : 'Instagram',
    topicMetadata: snapshot.author ? { author: snapshot.author } : undefined,
    hashtags: extractHashtags(text),
    engagement: { ...(likes !== undefined ? { likes } : {}), ...(commentCount !== undefined ? { comments: commentCount } : {}) },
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

    const maxItems = Math.min(Math.max(params.limit || 10, 1), 5);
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
            const canonical = href ? href.match(/^https?:\/\/www\.instagram\.com\/(p|reel)\/([A-Za-z0-9_-]+)\/?(?:[?#]|$)/i) : null;
            if (!canonical) continue;
            const url = `https://www.instagram.com/${canonical[1].toLowerCase()}/${canonical[2]}/`;
            if (seen.has(url)) continue;
            seen.add(url);
            items.push({ id: canonical[2], url });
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
      const url = canonicalizeInstagramPostUrl(known.postUrl);
      if (url && !candidateUrls.has(url)) {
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
      const capturedPayloads: unknown[] = [];
      const pendingPayloads: Promise<void>[] = [];
      const captureCommentResponse = (response: Response) => {
        const responseUrl = response.url();
        if (!/instagram\.com\/(?:graphql\/query|api\/graphql|graphql|api\/v1\/media\/.*comments|api\/v1\/.*comments)/i.test(responseUrl)) return;
        pendingPayloads.push(response.text().then((body) => {
          const payload = parseInstagramResponsePayload(body);
          if (payload !== null) capturedPayloads.push(payload);
        }).catch(() => undefined));
      };
      page.on('response', captureCommentResponse);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined);
      await settleSearchPage(page);
      await page.waitForSelector('article', { timeout: 4500 }).catch(() => undefined);
      const detailVisible = (await page.locator('article').count().catch(() => 0)) > 0;
      if (/\/challenge|\/checkpoint/.test(page.url()) || (!detailVisible && await this.hasManualChallenge(page))) {
        throw new SessionAuthRequiredError('Instagram detail view requires manual sign-in or security checkpoint resolution.', 'CHALLENGE_REQUIRED', 'REAUTH_REQUIRED', 'CAPTCHA_BLOCKED');
      }
      if (page.url().includes('/accounts/login')) throw new SessionAuthRequiredError('Instagram login expired; sign in manually to continue.', 'EXPIRED', 'EXPIRED', 'NOT_VERIFIED');
      for (let expansion = 0; expansion < 3; expansion += 1) {
        const expand = page.getByText(/view all .*comments|view more comments|load more comments/i).first();
        if (!(await expand.isVisible().catch(() => false))) break;
        await expand.click({ timeout: 900 }).catch(() => undefined);
        await politeDelay(350);
      }
      await page.evaluate(() => {
        const blocks = Array.from(document.querySelectorAll('[role="main"] li,main li,[role="dialog"] li,article li'));
        let node: HTMLElement | null = (blocks[0] as HTMLElement | undefined) || null;
        while (node) {
          const style = getComputedStyle(node);
          if (node.scrollHeight > node.clientHeight + 80 && /(auto|scroll)/.test(style.overflowY)) {
            node.scrollTop = node.scrollHeight;
            return;
          }
          node = node.parentElement;
        }
        window.scrollBy(0, Math.max(400, Math.floor(window.innerHeight * 0.7)));
      }).catch(() => undefined);
      await scrollVisibleResults(page, 'article li', 2);
      await politeDelay(450);
      const snapshot = await page.evaluate(() => {
        const article = document.querySelector('article') || document.querySelector('main') || document.querySelector('[role="dialog"]');
        if (!article) return { url: location.href, caption: '', comments: [] as InstagramCommentSnapshot[], debug: { articleFound: false, mainFound: Boolean(document.querySelector('main')), h1Count: document.querySelectorAll('h1').length, autoSpanCount: document.querySelectorAll('span[dir="auto"]').length, ogDescriptionLength: document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.length || 0 } };
        const textOf = (el: Element | null) => (el?.textContent || '').trim();
        const captionNode = article.querySelector('h1') || article.querySelector('[data-testid="post-caption"]') ||
          article.querySelector('[data-sentry-component*="Caption"]') ||
          Array.from(article.querySelectorAll('span[dir="auto"]')).find((el) => (el.textContent || '').trim().length > 20) || null;
        const time = article.querySelector('time[datetime]') as HTMLTimeElement | null;
        const authorLink = article.querySelector('header a[href^="/"]') as HTMLAnchorElement | null;
        const body = (article as HTMLElement).innerText || '';
        const likeMatch = body.match(/([\d,.]+\s*[KMB]?)\s+likes?/i);
        const count = (value?: string) => {
          const match = value?.trim().match(/^(\d+(?:[.,]\d+)?)\s*([KMB])?$/i);
          if (!match) return undefined;
          const raw = match[1];
          const normalized = /^\d{1,3}(?:,\d{3})+$/.test(raw) ? raw.replace(/,/g, '') : raw.replace(',', '.');
          const amount = Number(normalized);
          if (!Number.isFinite(amount) || amount < 0) return undefined;
          const multiplier = { K: 1e3, M: 1e6, B: 1e9 }[String(match[2] || '').toUpperCase()] || 1;
          const result = Math.round(amount * multiplier);
          return Number.isFinite(result) && result >= 0 ? Math.min(result, 2_147_483_647) : undefined;
        };
        const panels = Array.from(document.querySelectorAll('[role="main"],main,[role="dialog"],article'));
        const blocks = Array.from(new Set(panels.flatMap((panel) => Array.from(panel.querySelectorAll('li,[role="article"],[data-testid*="comment"]')))));
        const comments = blocks.map((li) => {
          const links = Array.from(li.querySelectorAll('a[href]')) as HTMLAnchorElement[];
          const profile = links.find((a) => /^\/[A-Za-z0-9._]+\/$/.test(new URL(a.href).pathname) && !/^\/(?:explore|accounts|direct|reel|p)\//.test(new URL(a.href).pathname));
          const profilePath = profile ? new URL(profile.href).pathname.replace(/^\//, '').replace(/\/$/, '') : '';
          const username = /^[A-Za-z0-9._]{1,30}$/.test(profilePath) ? profilePath : undefined;
          const profileLabel = profile?.textContent?.trim().replace(/^@/, '');
          const author = username || profileLabel;
          const displayName = profileLabel && username && profileLabel.toLowerCase() !== username.toLowerCase() ? profileLabel : undefined;
          const timeEl = li.querySelector('time[datetime]') as HTMLTimeElement | null;
          const permalink = timeEl?.closest('a') as HTMLAnchorElement | null;
          const noise = /^(?:reply|see translation|view replies?(?:\s*\(\d+\))?|liked by .+|audio|more|follow|like|share|comment|save|\d+[smhdw]|[\d,.]+\s*[KMB]?)$/i;
          const textCandidates = Array.from(li.querySelectorAll('span[dir="auto"],p'))
            .filter((el) => !el.closest('a,button,time'))
            .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
            .filter((value) => value.length >= 2 && value.length <= 4000 && !noise.test(value) && !/^\s*[\d,.]+\s*[KMB]?\s*$/i.test(value) && value.toLowerCase() !== (author || '').toLowerCase());
          const text = textCandidates.sort((a,b) => b.length-a.length)[0] || '';
          const likes = (li as HTMLElement).innerText.match(/(\d+)\s+likes?/i)?.[1];
          return { author, username, displayName, text, publishedAt: timeEl?.dateTime, likeCount: likes ? Number(likes) : 0, url: permalink?.href };
        }).filter((c) => c.author && c.text && c.text !== textOf(captionNode)).slice(0, 20);
        let caption = textOf(captionNode);
        if (!caption) {
          const description = document.querySelector('meta[property="og:description"]')?.getAttribute('content') || document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
          const fromPost = description.match(/Instagram:\s*[“"']?(.*?)[”"']?\s*$/i)?.[1]?.trim();
          caption = (fromPost || description).trim();
        }
        return { url: location.href, caption, author: textOf(authorLink), publishedAt: time?.dateTime, likes: count(likeMatch?.[1]), commentCount: count(body.match(/([\d,.]+\s*[KMB]?)\s+comments?/i)?.[1]), comments, debug: { articleFound: true, articleTextLength: body.length, h1Count: article.querySelectorAll('h1').length, autoSpanCount: article.querySelectorAll('span[dir="auto"]').length, captionLength: caption.length, ogDescriptionLength: document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.length || 0 } };
      });
      page.off('response', captureCommentResponse);
      await Promise.all(pendingPayloads);
      const responseComments = capturedPayloads.flatMap((payload) => extractInstagramCommentsFromPayload(payload, snapshot.caption));
      const mergedComments = [...responseComments, ...snapshot.comments];
      snapshot.comments = Array.from(new Map(mergedComments.map((comment) => [`${comment.author || ''}|${comment.text.trim().toLowerCase()}`, comment])).values()).slice(0, 20);
      const normalized = normalizeInstagramPostDetail(snapshot, new Date());
      if (normalized) {
        posts.push(normalized);
        if ((normalized.engagement.comments || 0) > 0 && normalized.comments.length === 0) {
          warnings.push(`Instagram post ${normalized.externalId} reports comments but none were extracted (responses=${capturedPayloads.length}, domComments=${snapshot.comments.length}).`);
        }
      }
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
