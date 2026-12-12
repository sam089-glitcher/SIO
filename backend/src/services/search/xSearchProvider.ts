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
import { computeQueryRelevance, detectSimpleLanguage, hashExternalUrl } from './redditSearchProvider';
import { executeCompliantWebSearch, getConfiguredWebSearchProviderNames } from './webSearchProviders';

function isCanonicalXUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'x.com' ||
      host === 'www.x.com' ||
      host === 'twitter.com' ||
      host === 'www.twitter.com' ||
      host === 'mobile.twitter.com'
    );
  } catch {
    return false;
  }
}

function extractXHandle(rawUrl: string): string | null {
  try {
    const segs = new URL(rawUrl).pathname.split('/').filter(Boolean);
    if (segs.length >= 1 && !['search', 'explore', 'hashtag', 'i'].includes(segs[0].toLowerCase())) {
      return `@${segs[0].replace(/^@/, '')}`;
    }
    return null;
  } catch {
    return null;
  }
}

async function searchOfficialXApi(
  query: NormalizedQuery,
  filters: UniversalSearchFilters,
  limit: number
): Promise<{ ok: boolean; items: NormalizedSearchResultItem[]; errorMessage?: string; rateLimited?: boolean }> {
  const bearer = process.env.X_BEARER_TOKEN?.trim();
  if (!bearer) return { ok: false, items: [] };

  const u = new URL('https://api.twitter.com/2/tweets/search/recent');
  u.searchParams.set('query', `${query.raw} -is:retweet`);
  u.searchParams.set('max_results', String(Math.min(50, Math.max(10, limit))));
  u.searchParams.set('tweet.fields', 'created_at,public_metrics,lang,entities,author_id');
  u.searchParams.set('expansions', 'author_id');
  u.searchParams.set('user.fields', 'name,username');
  if (filters.dateFrom) {
    const d = new Date(filters.dateFrom);
    if (Number.isFinite(d.getTime())) u.searchParams.set('start_time', d.toISOString());
  }
  if (filters.dateTo) {
    const d = new Date(filters.dateTo);
    if (Number.isFinite(d.getTime())) u.searchParams.set('end_time', d.toISOString());
  }

  const res = await fetch(u.toString(), {
    headers: { Authorization: `Bearer ${bearer}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 429) {
    return { ok: false, items: [], rateLimited: true, errorMessage: 'X API v2 rate limit reached.' };
  }
  if (!res.ok) {
    return { ok: false, items: [], errorMessage: `X API v2 HTTP ${res.status}` };
  }

  const json = (await res.json()) as {
    data?: Array<{
      id: string;
      text: string;
      created_at?: string;
      lang?: string;
      author_id?: string;
      public_metrics?: {
        like_count?: number;
        reply_count?: number;
        retweet_count?: number;
        impression_count?: number;
      };
      entities?: { hashtags?: Array<{ tag: string }> };
    }>;
    includes?: { users?: Array<{ id: string; name?: string; username?: string }> };
  };

  const userById = new Map((json.includes?.users || []).map((usr) => [usr.id, usr]));
  const items: NormalizedSearchResultItem[] = [];
  for (const t of json.data || []) {
    const author = t.author_id ? userById.get(t.author_id) : undefined;
    const handle = author?.username ? `@${author.username}` : null;
    const url = author?.username
      ? `https://x.com/${author.username}/status/${t.id}`
      : `https://x.com/i/web/status/${t.id}`;
    const likes = typeof t.public_metrics?.like_count === 'number' ? t.public_metrics.like_count : null;
    const comments = typeof t.public_metrics?.reply_count === 'number' ? t.public_metrics.reply_count : null;
    const shares = typeof t.public_metrics?.retweet_count === 'number' ? t.public_metrics.retweet_count : null;
    const views = typeof t.public_metrics?.impression_count === 'number' ? t.public_metrics.impression_count : null;
    const apiTags = (t.entities?.hashtags || []).map((h) => `#${h.tag.toLowerCase()}`);

    items.push({
      platform: 'X',
      externalId: `x-${t.id}`,
      canonicalUrl: url,
      sourceProvider: 'x_api_v2',
      sourceType: 'post',
      title: null,
      text: t.text,
      authorName: author?.name || null,
      authorHandle: handle,
      communityOrChannel: handle,
      language: t.lang || detectSimpleLanguage(t.text),
      hashtags: apiTags.length > 0 ? apiTags : extractHashtagsFromText(t.text),
      publishedAt: t.created_at ? new Date(t.created_at) : null,
      likeCount: likes,
      commentCount: comments,
      shareCount: shares,
      viewCount: views,
      engagementScore: (likes || 0) + (comments || 0) * 2 + (shares || 0) * 2,
      relevanceScore: computeQueryRelevance(query, t.text),
    });
  }
  return { ok: true, items };
}

export class XSearchProvider implements SearchProviderAdapter {
  readonly platform = 'X' as const;
  readonly providerId = 'x_v2_or_web_index';
  readonly providerLabel = 'X API v2 / Compliant Web Index';

  async isAvailable(): Promise<boolean> {
    return Boolean(process.env.X_BEARER_TOKEN?.trim()) || getConfiguredWebSearchProviderNames().length > 0;
  }

  async search(
    query: NormalizedQuery,
    filters: UniversalSearchFilters,
    mode: UniversalSearchMode
  ): Promise<UniversalSearchPlatformOutcome> {
    const started = Date.now();
    const limit = Math.min(30, Math.max(5, filters.limitPerPlatform || (mode === 'DEEP' ? 15 : 10)));
    const limitations: string[] = [
      'Direct unauthenticated x.com/search redirects to a login wall (HTTP 307); results require X_BEARER_TOKEN or an active web-search provider returning verified x.com/twitter.com URLs.',
    ];

    if (process.env.X_BEARER_TOKEN?.trim()) {
      const apiRes = await searchOfficialXApi(query, filters, limit);
      if (apiRes.ok) {
        return {
          platform: 'X',
          providerId: 'x_api_v2',
          providerLabel: 'Official X API v2',
          availability: 'AVAILABLE',
          items: apiRes.items,
          elapsedMs: Date.now() - started,
          statusMessage: `${apiRes.items.length} tweet(s) retrieved via X API v2.`,
          requiresAuth: false,
          limitations: [],
        };
      }
      if (apiRes.errorMessage) limitations.push(apiRes.errorMessage);
    }

    const webRes = await executeCompliantWebSearch({
      query: query.cleanText || query.raw,
      normalizedQuery: query,
      includeDomains: ['x.com', 'twitter.com'],
      limit,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    const elapsedMs = Date.now() - started;
    if (!webRes.ok) {
      return {
        platform: 'X',
        providerId: webRes.providerId,
        providerLabel: webRes.providerLabel,
        availability: webRes.rateLimited ? 'RATE_LIMITED' : 'UNAVAILABLE_WITHOUT_AUTH',
        items: [],
        elapsedMs,
        statusMessage: webRes.rateLimited
          ? 'X web-search index is currently rate-limited; configure X_BEARER_TOKEN or a dedicated search API key.'
          : 'Results unavailable without X_BEARER_TOKEN, an authorised X source, or a configured web-search API key.',
        requiresAuth: !webRes.rateLimited,
        limitations,
      };
    }

    const items: NormalizedSearchResultItem[] = [];
    const seenUrls = new Set<string>();
    for (const hit of webRes.items) {
      if (!isCanonicalXUrl(hit.url)) continue;
      const canonical = canonicalizeSocialUrl(hit.url);
      if (seenUrls.has(canonical)) continue;
      seenUrls.add(canonical);
      const body = (hit.text || hit.title || '').trim();
      if (!body) continue;

      const handle = extractXHandle(canonical);
      items.push({
        platform: 'X',
        externalId: `x-web-${hashExternalUrl(canonical)}`,
        canonicalUrl: canonical,
        sourceProvider: hit.providerId,
        sourceType: 'post',
        title: hit.title,
        text: body.slice(0, 2000),
        authorName: hit.author,
        authorHandle: handle,
        communityOrChannel: handle || 'X Public Index',
        language: detectSimpleLanguage(`${hit.title || ''} ${body}`),
        hashtags: extractHashtagsFromText(`${hit.title || ''} ${body}`),
        publishedAt: hit.publishedAt,
        likeCount: null,
        commentCount: null,
        shareCount: null,
        viewCount: null,
        engagementScore: 0,
        relevanceScore: computeQueryRelevance(query, `${hit.title || ''} ${body}`),
      });
    }

    if (items.length === 0 && getConfiguredWebSearchProviderNames().length === 0) {
      return {
        platform: 'X',
        providerId: webRes.providerId,
        providerLabel: webRes.providerLabel,
        availability: 'UNAVAILABLE_WITHOUT_AUTH',
        items: [],
        elapsedMs,
        statusMessage: 'X/Twitter search unavailable without X_BEARER_TOKEN or a configured web-search API key.',
        requiresAuth: true,
        limitations,
      };
    }

    return {
      platform: 'X',
      providerId: webRes.providerId,
      providerLabel: webRes.providerLabel,
      availability: 'AVAILABLE',
      items,
      elapsedMs,
      statusMessage: `${items.length} public X post(s) retrieved via ${webRes.providerLabel}.`,
      requiresAuth: false,
      limitations,
    };
  }
}
