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
import { executeCompliantWebSearch } from './webSearchProviders';

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isLinkedInPostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return false;
    return (
      parsed.pathname.includes('/posts/') ||
      parsed.pathname.includes('/pulse/') ||
      parsed.pathname.includes('/feed/update/')
    );
  } catch {
    return false;
  }
}

async function fetchLinkedInGuestJobs(
  query: NormalizedQuery,
  limit: number
): Promise<NormalizedSearchResultItem[]> {
  const u = new URL('https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search');
  u.searchParams.set('keywords', query.cleanText || query.raw);
  u.searchParams.set('start', '0');

  const res = await fetch(u.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: 'text/html',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return [];
  const html = await res.text();

  const cards = html.split(/<li>\s*<div[^>]*base-search-card/i).slice(1);
  const results: NormalizedSearchResultItem[] = [];
  for (const card of cards) {
    if (results.length >= limit) break;
    const linkMatch = /href="([^"]*linkedin\.com\/jobs\/view\/[^"?]+)[^"]*"/i.exec(card);
    const titleMatch = /<h3[^>]*base-search-card__title[^>]*>([\s\S]*?)<\/h3>/i.exec(card);
    const orgMatch = /<h4[^>]*base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/i.exec(card);
    const locMatch = /<span[^>]*job-search-card__location[^>]*>([\s\S]*?)<\/span>/i.exec(card);
    const timeMatch = /<time[^>]*datetime="([^"]+)"/i.exec(card);
    const urnMatch = /data-entity-urn="urn:li:jobPosting:(\d+)"/i.exec(card);

    const url = linkMatch ? decodeHtml(linkMatch[1]) : null;
    const title = titleMatch ? decodeHtml(titleMatch[1].replace(/<[^>]+>/g, '')) : null;
    const company = orgMatch ? decodeHtml(orgMatch[1].replace(/<[^>]+>/g, '')) : null;
    const location = locMatch ? decodeHtml(locMatch[1].replace(/<[^>]+>/g, '')) : null;
    if (!url || !title) continue;

    const text = `Public LinkedIn job listing: ${title}${company ? ` at ${company}` : ''}${location ? ` (${location})` : ''}.`;
    const relevance = computeQueryRelevance(query, `${title} ${company || ''} ${location || ''}`);
    // Require query token match so unrelated sponsored listings don't pollute topic searches
    if (relevance < 0.25) continue;

    const publishedAt = timeMatch?.[1] ? new Date(timeMatch[1]) : null;
    const validDate = publishedAt && Number.isFinite(publishedAt.getTime()) ? publishedAt : null;
    const externalId = urnMatch?.[1]
      ? `li-job-${urnMatch[1]}`
      : `li-job-${hashExternalUrl(url)}`;

    results.push({
      platform: 'LINKEDIN',
      externalId,
      canonicalUrl: canonicalizeSocialUrl(url),
      sourceProvider: 'linkedin_guest_jobs',
      sourceType: 'job_posting',
      title,
      text,
      authorName: company,
      authorHandle: null,
      communityOrChannel: location ? `${company || 'LinkedIn'} · ${location}` : company,
      language: detectSimpleLanguage(text),
      hashtags: [],
      publishedAt: validDate,
      likeCount: null,
      commentCount: null,
      shareCount: null,
      viewCount: null,
      engagementScore: 0,
      relevanceScore: relevance,
    });
  }
  return results;
}

export class LinkedInSearchProvider implements SearchProviderAdapter {
  readonly platform = 'LINKEDIN' as const;
  readonly providerId = 'linkedin_web_index_and_guest_jobs';
  readonly providerLabel = 'LinkedIn Public Web Index & Guest Jobs';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async search(
    query: NormalizedQuery,
    filters: UniversalSearchFilters,
    mode: UniversalSearchMode
  ): Promise<UniversalSearchPlatformOutcome> {
    const started = Date.now();
    const limit = Math.min(25, Math.max(3, filters.limitPerPlatform || (mode === 'DEEP' ? 12 : 8)));
    const items: NormalizedSearchResultItem[] = [];
    const seenUrls = new Set<string>();
    const limitations: string[] = [
      'Direct LinkedIn feed search requires login (HTTP 307 auth wall); public posts rely on compliant web-search indexing while Guest Jobs is directly accessible.',
    ];

    // 1. Public LinkedIn posts/articles via compliant web index
    const webRes = await executeCompliantWebSearch({
      query: `(site:linkedin.com/posts OR site:linkedin.com/pulse) ${query.cleanText || query.raw}`,
      normalizedQuery: query,
      includeDomains: ['linkedin.com'],
      limit,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    if (webRes.ok) {
      for (const hit of webRes.items) {
        if (!isLinkedInPostUrl(hit.url)) continue;
        const canonical = canonicalizeSocialUrl(hit.url);
        if (seenUrls.has(canonical)) continue;
        seenUrls.add(canonical);

        const body = (hit.text || hit.title || '').trim();
        if (!body) continue;

        const reactionsMatch = /- Reactions:\s*(\d+)/i.exec(body);
        const commentsMatch = /- Comments:\s*(\d+)/i.exec(body);
        const likes = reactionsMatch ? Number(reactionsMatch[1]) : null;
        const comments = commentsMatch ? Number(commentsMatch[1]) : null;
        const cleanTitle = hit.title ? hit.title.split('|')[0]?.trim() || hit.title : null;
        const inferredAuthor =
          hit.author ||
          (hit.title && hit.title.includes('|') ? hit.title.split('|').slice(1).join('|').trim() : null);

        items.push({
          platform: 'LINKEDIN',
          externalId: `li-post-${hashExternalUrl(canonical)}`,
          canonicalUrl: canonical,
          sourceProvider: webRes.providerId,
          sourceType: canonical.includes('/pulse/') ? 'article' : 'post',
          title: cleanTitle,
          text: body.slice(0, 2200),
          authorName: inferredAuthor || null,
          authorHandle: null,
          communityOrChannel: 'LinkedIn Public Post',
          language: detectSimpleLanguage(`${cleanTitle || ''} ${body}`),
          hashtags: extractHashtagsFromText(`${cleanTitle || ''} ${body}`),
          publishedAt: hit.publishedAt,
          likeCount: likes,
          commentCount: comments,
          shareCount: null,
          viewCount: null,
          engagementScore: (likes || 0) + (comments || 0) * 2,
          relevanceScore: computeQueryRelevance(query, `${cleanTitle || ''} ${body}`),
        });
      }
    }

    // 2. Public Guest Jobs endpoint (no auth required)
    let guestJobsCount = 0;
    try {
      const remaining = Math.max(3, limit - items.length);
      const jobs = await fetchLinkedInGuestJobs(query, Math.min(8, remaining));
      for (const job of jobs) {
        if (seenUrls.has(job.canonicalUrl)) continue;
        seenUrls.add(job.canonicalUrl);
        items.push(job);
        guestJobsCount += 1;
      }
    } catch {
      limitations.push('LinkedIn Guest Jobs endpoint request failed.');
    }

    const elapsedMs = Date.now() - started;
    if (items.length === 0 && !webRes.ok) {
      return {
        platform: 'LINKEDIN',
        providerId: webRes.providerId,
        providerLabel: this.providerLabel,
        availability: webRes.rateLimited ? 'RATE_LIMITED' : 'UNAVAILABLE_WITHOUT_AUTH',
        items: [],
        elapsedMs,
        statusMessage:
          webRes.errorMessage ||
          'LinkedIn public posts unavailable without a configured web-search provider key or authorised session.',
        requiresAuth: !webRes.rateLimited,
        limitations,
      };
    }

    const postCount = items.length - guestJobsCount;
    const statusParts: string[] = [];
    if (postCount > 0) statusParts.push(`${postCount} public post(s) via ${webRes.providerLabel}`);
    if (guestJobsCount > 0) statusParts.push(`${guestJobsCount} public job listing(s) via Guest Jobs`);
    if (postCount === 0 && !webRes.ok) {
      statusParts.push('feed posts require web-search API key or authorised login');
    }

    return {
      platform: 'LINKEDIN',
      providerId: postCount > 0 ? webRes.providerId : 'linkedin_guest_jobs',
      providerLabel: this.providerLabel,
      availability: postCount > 0 ? 'AVAILABLE' : 'PARTIAL',
      items,
      elapsedMs,
      statusMessage: statusParts.join('; ') || '0 matching LinkedIn public results found.',
      requiresAuth: postCount === 0 && !webRes.ok,
      limitations,
    };
  }
}
