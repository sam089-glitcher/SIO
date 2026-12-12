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

function isCanonicalInstagramUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'instagram.com' || host === 'www.instagram.com';
  } catch {
    return false;
  }
}

async function searchOfficialMetaInstagram(
  query: NormalizedQuery,
  limit: number
): Promise<{ ok: boolean; items: NormalizedSearchResultItem[]; errorMessage?: string }> {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();
  const userId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID?.trim();
  if (!token || !userId) return { ok: false, items: [] };

  const hashtag = (query.hashtags[0] || query.keywords[0] || query.cleanText)
    .replace(/^#/, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .toLowerCase();
  if (!hashtag) return { ok: false, items: [] };

  const idUrl = new URL('https://graph.facebook.com/v19.0/ig_hashtag_search');
  idUrl.searchParams.set('user_id', userId);
  idUrl.searchParams.set('q', hashtag);
  idUrl.searchParams.set('access_token', token);

  const idRes = await fetch(idUrl.toString(), { signal: AbortSignal.timeout(8000) });
  if (!idRes.ok) {
    return { ok: false, items: [], errorMessage: `Meta Graph API HTTP ${idRes.status}` };
  }
  const idJson = (await idRes.json()) as { data?: Array<{ id: string }> };
  const hashtagId = idJson.data?.[0]?.id;
  if (!hashtagId) return { ok: true, items: [] };

  const mediaUrl = new URL(`https://graph.facebook.com/v19.0/${hashtagId}/recent_media`);
  mediaUrl.searchParams.set('user_id', userId);
  mediaUrl.searchParams.set('fields', 'id,caption,permalink,timestamp,like_count,comments_count');
  mediaUrl.searchParams.set('limit', String(Math.min(25, limit)));
  mediaUrl.searchParams.set('access_token', token);

  const mediaRes = await fetch(mediaUrl.toString(), { signal: AbortSignal.timeout(10_000) });
  if (!mediaRes.ok) {
    return { ok: false, items: [], errorMessage: `Meta Graph recent_media HTTP ${mediaRes.status}` };
  }
  const mediaJson = (await mediaRes.json()) as {
    data?: Array<{
      id: string;
      caption?: string;
      permalink?: string;
      timestamp?: string;
      like_count?: number;
      comments_count?: number;
    }>;
  };

  const items: NormalizedSearchResultItem[] = [];
  for (const m of mediaJson.data || []) {
    const caption = (m.caption || '').trim();
    if (!caption || !m.permalink) continue;
    const likes = typeof m.like_count === 'number' ? m.like_count : null;
    const comments = typeof m.comments_count === 'number' ? m.comments_count : null;
    items.push({
      platform: 'INSTAGRAM',
      externalId: `ig-${m.id}`,
      canonicalUrl: canonicalizeSocialUrl(m.permalink),
      sourceProvider: 'meta_instagram_graph',
      sourceType: 'post',
      title: null,
      text: caption,
      authorName: null,
      authorHandle: null,
      communityOrChannel: `#${hashtag}`,
      language: detectSimpleLanguage(caption),
      hashtags: extractHashtagsFromText(caption),
      publishedAt: m.timestamp ? new Date(m.timestamp) : null,
      likeCount: likes,
      commentCount: comments,
      shareCount: null,
      viewCount: null,
      engagementScore: (likes || 0) + (comments || 0) * 2,
      relevanceScore: computeQueryRelevance(query, caption),
    });
  }
  return { ok: true, items };
}

export class InstagramSearchProvider implements SearchProviderAdapter {
  readonly platform = 'INSTAGRAM' as const;
  readonly providerId = 'instagram_graph_or_web_index';
  readonly providerLabel = 'Instagram Graph API / Compliant Web Index';

  async isAvailable(): Promise<boolean> {
    return (
      Boolean(process.env.INSTAGRAM_ACCESS_TOKEN?.trim() && process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID?.trim()) ||
      getConfiguredWebSearchProviderNames().length > 0
    );
  }

  async search(
    query: NormalizedQuery,
    filters: UniversalSearchFilters,
    mode: UniversalSearchMode
  ): Promise<UniversalSearchPlatformOutcome> {
    const started = Date.now();
    const limit = Math.min(25, Math.max(3, filters.limitPerPlatform || (mode === 'DEEP' ? 12 : 8)));
    const limitations: string[] = [
      'Direct unauthenticated Instagram search endpoints return HTTP 404 (not-logged-in); public results require an authorised Meta Graph token or a compliant web-search API key.',
    ];

    if (process.env.INSTAGRAM_ACCESS_TOKEN?.trim() && process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID?.trim()) {
      const graphRes = await searchOfficialMetaInstagram(query, limit);
      if (graphRes.ok) {
        return {
          platform: 'INSTAGRAM',
          providerId: 'meta_instagram_graph',
          providerLabel: 'Meta Instagram Graph API',
          availability: 'AVAILABLE',
          items: graphRes.items,
          elapsedMs: Date.now() - started,
          statusMessage: `${graphRes.items.length} public Instagram hashtag post(s) retrieved via Meta Graph API.`,
          requiresAuth: false,
          limitations: ['Meta Graph Hashtag Search returns aggregate captions without commenter usernames.'],
        };
      }
      if (graphRes.errorMessage) limitations.push(graphRes.errorMessage);
    }

    const webRes = await executeCompliantWebSearch({
      query: `(site:instagram.com/p/ OR site:instagram.com/reel/) ${query.cleanText || query.raw}`,
      normalizedQuery: query,
      includeDomains: ['instagram.com'],
      limit,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    const elapsedMs = Date.now() - started;
    if (!webRes.ok) {
      return {
        platform: 'INSTAGRAM',
        providerId: webRes.providerId,
        providerLabel: webRes.providerLabel,
        availability: webRes.rateLimited ? 'RATE_LIMITED' : 'UNAVAILABLE_WITHOUT_AUTH',
        items: [],
        elapsedMs,
        statusMessage: webRes.rateLimited
          ? 'Instagram web-search index is currently rate-limited; retry shortly or configure an API key / Meta Graph token.'
          : 'Results unavailable without an authorised source or configured web-search API key.',
        requiresAuth: !webRes.rateLimited,
        limitations,
      };
    }

    const items: NormalizedSearchResultItem[] = [];
    const seenUrls = new Set<string>();
    for (const hit of webRes.items) {
      if (!isCanonicalInstagramUrl(hit.url)) continue;
      const canonical = canonicalizeSocialUrl(hit.url);
      if (seenUrls.has(canonical)) continue;
      seenUrls.add(canonical);
      const body = (hit.text || hit.title || '').trim();
      if (!body) continue;

      const handleMatch = /@([A-Za-z0-9._]{2,30})/.exec(`${hit.title || ''} ${body}`);
      items.push({
        platform: 'INSTAGRAM',
        externalId: `ig-web-${hashExternalUrl(canonical)}`,
        canonicalUrl: canonical,
        sourceProvider: hit.providerId,
        sourceType: 'post',
        title: hit.title,
        text: body.slice(0, 2000),
        authorName: hit.author,
        authorHandle: handleMatch ? `@${handleMatch[1]}` : null,
        communityOrChannel: 'Instagram Public Post',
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
        platform: 'INSTAGRAM',
        providerId: webRes.providerId,
        providerLabel: webRes.providerLabel,
        availability: 'UNAVAILABLE_WITHOUT_AUTH',
        items: [],
        elapsedMs,
        statusMessage: 'Results unavailable without an authorised source or configured web-search API key.',
        requiresAuth: true,
        limitations,
      };
    }

    return {
      platform: 'INSTAGRAM',
      providerId: webRes.providerId,
      providerLabel: webRes.providerLabel,
      availability: 'AVAILABLE',
      items,
      elapsedMs,
      statusMessage: `${items.length} public Instagram item(s) retrieved via ${webRes.providerLabel}.`,
      requiresAuth: false,
      limitations,
    };
  }
}
