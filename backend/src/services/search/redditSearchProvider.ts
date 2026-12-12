import { createHash } from 'crypto';
import {
  NormalizedQuery,
  NormalizedSearchResultItem,
  SearchProviderAdapter,
  UniversalSearchFilters,
  UniversalSearchMode,
  UniversalSearchPlatformOutcome,
  canonicalizeSocialUrl,
  extractHashtagsFromText,
} from '@sio/shared';
import { executeCompliantWebSearch } from './webSearchProviders';

interface PullpushSubmission {
  id?: string;
  title?: string;
  selftext?: string;
  author?: string;
  subreddit?: string;
  created_utc?: number;
  score?: number;
  num_comments?: number;
  permalink?: string;
  url?: string;
}

interface PullpushComment {
  id?: string;
  author?: string;
  body?: string;
  score?: number;
  created_utc?: number;
}

export function hashExternalUrl(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 24);
}

export function detectSimpleLanguage(text: string): string {
  const sample = text.trim();
  if (!sample) return 'unknown';
  if (/[\u0900-\u097F]/.test(sample)) return 'hi';
  if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh';
  if (/[\u0600-\u06FF]/.test(sample)) return 'ar';
  if (/[a-zA-Z]{3,}/.test(sample)) return 'en';
  return 'unknown';
}

export function computeQueryRelevance(query: NormalizedQuery, text: string): number {
  const low = text.toLowerCase();
  if (query.keywords.length === 0) return 0.5;
  let hits = 0;
  for (const kw of query.keywords) {
    if (low.includes(kw)) hits += 1;
  }
  const exactBonus = low.includes(query.cleanText.toLowerCase()) ? 0.25 : 0;
  return Math.min(1, Number(((hits / query.keywords.length) * 0.75 + exactBonus).toFixed(3)));
}

function cleanAuthor(author?: string | null): { name: string | null; handle: string | null } {
  if (!author) return { name: null, handle: null };
  const trimmed = author.replace(/^u\//i, '').trim();
  if (!trimmed || trimmed === '[deleted]' || trimmed === '[removed]') {
    return { name: null, handle: null };
  }
  return { name: trimmed, handle: `u/${trimmed}` };
}

async function fetchPullpushComments(postId: string): Promise<PullpushComment[]> {
  try {
    const res = await fetch(
      `https://api.pullpush.io/reddit/search/comment/?link_id=t3_${encodeURIComponent(postId)}&size=3&sort=desc`,
      {
        headers: { 'User-Agent': process.env.REDDIT_USER_AGENT || 'SocialIntelligenceOS/1.0' },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: PullpushComment[] };
    return (data.data || []).filter((c) => typeof c.body === 'string' && c.body.trim().length > 3);
  } catch {
    return [];
  }
}

async function searchRedditOAuth(
  query: NormalizedQuery,
  limit: number
): Promise<NormalizedSearchResultItem[]> {
  const clientId = process.env.REDDIT_CLIENT_ID?.trim();
  const clientSecret = process.env.REDDIT_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return [];

  const ua = process.env.REDDIT_USER_AGENT || 'SocialIntelligenceOS/1.0';
  const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const tokenRes = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authHeader}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': ua,
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(8000),
  });
  if (!tokenRes.ok) return [];
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) return [];

  const u = new URL('https://oauth.reddit.com/search.json');
  u.searchParams.set('q', query.cleanText);
  u.searchParams.set('sort', 'relevance');
  u.searchParams.set('limit', String(limit));
  const res = await fetch(u.toString(), {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      'User-Agent': ua,
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return [];
  const json = (await res.json()) as { data?: { children?: Array<{ data: PullpushSubmission }> } };
  const items: NormalizedSearchResultItem[] = [];
  for (const child of json.data?.children || []) {
    const p = child.data;
    if (!p?.id) continue;
    const url = p.permalink
      ? `https://www.reddit.com${p.permalink}`
      : p.url || `https://www.reddit.com/comments/${p.id}`;
    const body = (p.selftext || '').trim() || (p.title || '').trim();
    if (!body) continue;
    const author = cleanAuthor(p.author);
    const likes = typeof p.score === 'number' ? Math.max(0, p.score) : null;
    const comments = typeof p.num_comments === 'number' ? Math.max(0, p.num_comments) : null;
    items.push({
      platform: 'REDDIT',
      externalId: `reddit-${p.id}`,
      canonicalUrl: canonicalizeSocialUrl(url),
      sourceProvider: 'reddit_oauth',
      sourceType: 'post',
      title: p.title || null,
      text: body,
      authorName: author.name,
      authorHandle: author.handle,
      communityOrChannel: p.subreddit ? `r/${p.subreddit.replace(/^r\//, '')}` : null,
      language: detectSimpleLanguage(`${p.title || ''} ${body}`),
      hashtags: extractHashtagsFromText(`${p.title || ''} ${body}`),
      publishedAt: typeof p.created_utc === 'number' ? new Date(p.created_utc * 1000) : null,
      likeCount: likes,
      commentCount: comments,
      shareCount: null,
      viewCount: null,
      engagementScore: (likes || 0) + (comments || 0) * 2,
      relevanceScore: computeQueryRelevance(query, `${p.title || ''} ${body}`),
    });
  }
  return items;
}

export class RedditSearchProvider implements SearchProviderAdapter {
  readonly platform = 'REDDIT' as const;
  readonly providerId = 'pullpush_reddit';
  readonly providerLabel = 'Reddit Public Archive (Pullpush)';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async search(
    query: NormalizedQuery,
    filters: UniversalSearchFilters,
    mode: UniversalSearchMode
  ): Promise<UniversalSearchPlatformOutcome> {
    const started = Date.now();
    const limit = Math.min(50, Math.max(5, filters.limitPerPlatform || (mode === 'DEEP' ? 25 : 15)));
    const items: NormalizedSearchResultItem[] = [];
    const seenUrls = new Set<string>();
    const limitations: string[] = [];
    let activeProviderId = this.providerId;
    let activeProviderLabel = this.providerLabel;

    // 1. Optional live Reddit OAuth API if configured
    if (process.env.REDDIT_CLIENT_ID?.trim() && process.env.REDDIT_CLIENT_SECRET?.trim()) {
      try {
        const oauthItems = await searchRedditOAuth(query, limit);
        for (const it of oauthItems) {
          if (!seenUrls.has(it.canonicalUrl)) {
            seenUrls.add(it.canonicalUrl);
            items.push(it);
          }
        }
        if (oauthItems.length > 0) {
          activeProviderId = 'reddit_oauth';
          activeProviderLabel = 'Reddit Official OAuth API';
        }
      } catch {
        limitations.push('Reddit OAuth request failed; falling back to Pullpush public archive.');
      }
    }

    // 2. Live unauthenticated Pullpush public Reddit search API
    let pullpushError: string | null = null;
    try {
      const pullUrl = new URL('https://api.pullpush.io/reddit/search/submission/');
      pullUrl.searchParams.set('q', query.cleanText || query.raw);
      pullUrl.searchParams.set('size', String(limit));
      pullUrl.searchParams.set('sort', 'desc');
      if (filters.dateFrom) {
        const ms = Date.parse(filters.dateFrom);
        if (Number.isFinite(ms)) pullUrl.searchParams.set('after', String(Math.floor(ms / 1000)));
      }
      if (filters.dateTo) {
        const ms = Date.parse(filters.dateTo);
        if (Number.isFinite(ms)) pullUrl.searchParams.set('before', String(Math.floor(ms / 1000)));
      }

      const res = await fetch(pullUrl.toString(), {
        headers: { 'User-Agent': process.env.REDDIT_USER_AGENT || 'SocialIntelligenceOS/1.0' },
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        pullpushError = `Pullpush returned HTTP ${res.status}`;
      } else {
        const json = (await res.json()) as { data?: PullpushSubmission[] };
        const rows = json.data || [];

        // Enrich top 3 posts with sample public comments in DEEP / TREND mode
        const commentMap = new Map<string, PullpushComment[]>();
        if (mode !== 'QUICK' && rows.length > 0) {
          const topIds = rows.slice(0, 3).map((r) => r.id).filter((id): id is string => Boolean(id));
          await Promise.all(
            topIds.map(async (id) => {
              const cmts = await fetchPullpushComments(id);
              if (cmts.length > 0) commentMap.set(id, cmts);
            })
          );
        }

        for (const row of rows) {
          if (!row?.id) continue;
          const postUrl = row.permalink
            ? `https://www.reddit.com${row.permalink}`
            : row.url || `https://www.reddit.com/comments/${row.id}`;
          const canonical = canonicalizeSocialUrl(postUrl);
          if (seenUrls.has(canonical)) continue;
          seenUrls.add(canonical);

          const rawText = (row.selftext || '').trim();
          const title = (row.title || '').trim() || null;
          const commentsList = commentMap.get(row.id) || [];
          const commentsExcerpt = commentsList
            .map((c) => `${c.author ? `u/${c.author}: ` : ''}${(c.body || '').trim()}`)
            .join('\n')
            .trim();
          const body = rawText || title || '';
          if (!body) continue;

          const author = cleanAuthor(row.author);
          const likes = typeof row.score === 'number' ? Math.max(0, row.score) : null;
          const commentCount = typeof row.num_comments === 'number' ? Math.max(0, row.num_comments) : null;
          const fullTextForAnalysis = commentsExcerpt
            ? `${body}\n\n[Sample Comments]\n${commentsExcerpt}`
            : body;

          items.push({
            platform: 'REDDIT',
            externalId: `reddit-${row.id}`,
            canonicalUrl: canonical,
            sourceProvider: 'pullpush_reddit',
            sourceType: 'post',
            title,
            text: fullTextForAnalysis,
            authorName: author.name,
            authorHandle: author.handle,
            communityOrChannel: row.subreddit ? `r/${row.subreddit.replace(/^r\//, '')}` : null,
            language: detectSimpleLanguage(`${title || ''} ${body}`),
            hashtags: extractHashtagsFromText(`${title || ''} ${body}`),
            publishedAt: typeof row.created_utc === 'number' ? new Date(row.created_utc * 1000) : null,
            likeCount: likes,
            commentCount,
            shareCount: null,
            viewCount: null,
            engagementScore: (likes || 0) + (commentCount || 0) * 2,
            relevanceScore: computeQueryRelevance(query, `${title || ''} ${body}`),
            rawMetadata: commentsList.length > 0 ? { sampleCommentCount: commentsList.length } : undefined,
          });
        }
      }
    } catch (err) {
      pullpushError = err instanceof Error ? err.message : 'Pullpush request failed';
    }

    // 3. Optional compliant web-index enrichment in DEEP/TREND or if Pullpush failed/empty
    if (mode !== 'QUICK' || items.length === 0) {
      const webRes = await executeCompliantWebSearch({
        query: query.cleanText || query.raw,
        normalizedQuery: query,
        includeDomains: ['reddit.com'],
        limit: Math.min(8, limit),
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
      });
      if (webRes.ok && webRes.items.length > 0) {
        if (items.length === 0) {
          activeProviderId = webRes.providerId;
          activeProviderLabel = webRes.providerLabel;
        }
        for (let idx = 0; idx < webRes.items.length; idx += 1) {
          const w = webRes.items[idx];
          const canonical = canonicalizeSocialUrl(w.url);
          if (seenUrls.has(canonical)) continue;
          seenUrls.add(canonical);
          const subMatch = canonical.match(/reddit\.com\/r\/([^/]+)/i);
          const author = cleanAuthor(w.author);
          const body = w.text || w.title || '';
          if (!body) continue;
          items.push({
            platform: 'REDDIT',
            externalId: `reddit-web-${hashExternalUrl(canonical)}`,
            canonicalUrl: canonical,
            sourceProvider: w.providerId,
            sourceType: 'post',
            title: w.title,
            text: body,
            authorName: author.name,
            authorHandle: author.handle,
            communityOrChannel: subMatch ? `r/${subMatch[1]}` : null,
            language: detectSimpleLanguage(`${w.title || ''} ${body}`),
            hashtags: extractHashtagsFromText(`${w.title || ''} ${body}`),
            publishedAt: w.publishedAt,
            likeCount: null,
            commentCount: null,
            shareCount: null,
            viewCount: null,
            engagementScore: 0,
            relevanceScore: computeQueryRelevance(query, `${w.title || ''} ${body}`),
          });
        }
      }
    }

    if (!process.env.REDDIT_CLIENT_ID?.trim()) {
      limitations.push(
        'Direct reddit.com JSON search requires OAuth; unauthenticated results use Pullpush public archive (timestamps may trail live submissions).'
      );
    }

    const elapsedMs = Date.now() - started;
    if (items.length === 0 && pullpushError) {
      return {
        platform: 'REDDIT',
        providerId: activeProviderId,
        providerLabel: activeProviderLabel,
        availability: 'ERROR',
        items: [],
        elapsedMs,
        statusMessage: `Reddit search failed: ${pullpushError}`,
        requiresAuth: false,
        limitations,
      };
    }

    return {
      platform: 'REDDIT',
      providerId: activeProviderId,
      providerLabel: activeProviderLabel,
      availability: items.length > 0 || !pullpushError ? 'AVAILABLE' : 'PARTIAL',
      items,
      elapsedMs,
      statusMessage: `${items.length} public Reddit discussion(s) retrieved via ${activeProviderLabel}.`,
      requiresAuth: false,
      limitations,
    };
  }
}
