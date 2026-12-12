import { z } from 'zod';
import { SocialPlatformSchema } from './schemas';
import type { SafetyLevel, SocialPlatform } from './types';

export type UniversalSearchMode = 'QUICK' | 'DEEP' | 'TREND';

export type UniversalSearchStatus = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export type SearchProviderAvailability =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE_WITHOUT_AUTH'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'ERROR';

export type UniversalSearchSort = 'relevance' | 'recent' | 'popularity';

export type SearchSentimentFilter = 'ALL' | 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED';

export interface NormalizedQuery {
  raw: string;
  normalized: string;
  cleanText: string;
  hashtags: string[];
  keywords: string[];
  isHashtagQuery: boolean;
}

export interface UniversalSearchFilters {
  platforms?: SocialPlatform[];
  hashtag?: string;
  dateFrom?: string;
  dateTo?: string;
  language?: string;
  sentiment?: SearchSentimentFilter;
  sort?: UniversalSearchSort;
  limitPerPlatform?: number;
}

export interface NormalizedSearchResultItem {
  platform: SocialPlatform;
  externalId: string;
  canonicalUrl: string;
  sourceProvider: string;
  sourceType: 'post' | 'comment' | 'job_posting' | 'article';
  title: string | null;
  text: string;
  authorName: string | null;
  authorHandle: string | null;
  communityOrChannel: string | null;
  language: string | null;
  hashtags: string[];
  publishedAt: Date | null;
  likeCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  viewCount: number | null;
  engagementScore: number;
  relevanceScore: number;
  rawMetadata?: Record<string, unknown>;
}

export interface UniversalSearchPlatformOutcome {
  platform: SocialPlatform;
  providerId: string;
  providerLabel: string;
  availability: SearchProviderAvailability;
  items: NormalizedSearchResultItem[];
  elapsedMs: number;
  statusMessage: string;
  requiresAuth: boolean;
  limitations: string[];
}

export interface SearchProviderAdapter {
  readonly platform: SocialPlatform;
  readonly providerId: string;
  readonly providerLabel: string;
  isAvailable(): Promise<boolean>;
  search(
    query: NormalizedQuery,
    filters: UniversalSearchFilters,
    mode: UniversalSearchMode
  ): Promise<UniversalSearchPlatformOutcome>;
  normalizeResults?(rawItems: unknown[]): NormalizedSearchResultItem[];
}

export interface UniversalSearchInsightReport {
  totalPosts: number;
  sentimentDistribution: Record<'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED', number>;
  safetyCounts: Record<SafetyLevel, number>;
  platformDistribution: Array<{
    platform: SocialPlatform;
    count: number;
    dominantSentiment: string;
    topTopics: string[];
  }>;
  topicDistribution: Array<{
    topic: string;
    cluster: string;
    count: number;
  }>;
  timeTrends: Array<{
    date: string;
    count: number;
    positive: number;
    negative: number;
    neutral: number;
  }>;
  discussionSummary: string;
  keyThemes: string[];
  recurringIssues: Array<{
    issue: string;
    count: number;
    sampleQuotes: string[];
  }>;
  frequentlyAskedQuestions: Array<{
    question: string;
    count: number;
  }>;
  crossPlatformInsights: Array<{
    platform: SocialPlatform;
    summary: string;
  }>;
  trendSummary: {
    hasHistoricalBaseline: boolean;
    previousRunCount: number;
    previousTotalResults: number | null;
    deltaPercent: number | null;
    note: string;
  };
  methodologyNote: string;
  aiProvider: string;
  aiModel: string;
}

export interface PlatformUnauthDisclosure {
  platform: SocialPlatform;
  displayName: string;
  unauthenticatedAvailable: boolean;
  permittedEndpoints: string[];
  accessibleFields: string[];
  unavailableFields: string[];
  rateLimitsAndRestrictions: string[];
  optionalKeys: string[];
}

export const PLATFORM_UNAUTH_DISCLOSURES: Record<SocialPlatform, PlatformUnauthDisclosure> = {
  REDDIT: {
    platform: 'REDDIT',
    displayName: 'Reddit',
    unauthenticatedAvailable: true,
    permittedEndpoints: [
      'Pullpush Public Reddit Search API (https://api.pullpush.io/reddit/search/submission/)',
      'Optional Reddit OAuth API when REDDIT_CLIENT_ID & REDDIT_CLIENT_SECRET are configured',
      'Optional Compliant Web Search Index (EXA_API_KEY / TAVILY_API_KEY / SERPER_API_KEY / BRAVE_SEARCH_API_KEY / Agent Reach Exa MCP)',
    ],
    accessibleFields: [
      'Post title, body (selftext), permalink, author username, subreddit, UTC timestamp, score, comment count, sample public comments (Pullpush in Deep/Trend mode)',
    ],
    unavailableFields: [
      'Real-time posts on direct reddit.com/search.json without OAuth (direct endpoint returns HTTP 403 on this host)',
      'Complete exhaustive nested reply trees',
    ],
    rateLimitsAndRestrictions: [
      'Pullpush public archive index can lag real-time Reddit submissions.',
      'Respects public endpoint rate limits with bounded timeouts and no login bypass.',
    ],
    optionalKeys: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET', 'EXA_API_KEY', 'TAVILY_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY'],
  },
  LINKEDIN: {
    platform: 'LINKEDIN',
    displayName: 'LinkedIn',
    unauthenticatedAvailable: true,
    permittedEndpoints: [
      'LinkedIn Public Guest Jobs Endpoint (https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search)',
      'Compliant Web Search Index (site:linkedin.com/posts OR site:linkedin.com/pulse via EXA_API_KEY / TAVILY_API_KEY / SERPER_API_KEY / BRAVE_SEARCH_API_KEY / Agent Reach Exa MCP)',
    ],
    accessibleFields: [
      'Public job titles, organizations, locations, URLs (Guest Jobs)',
      'Indexed public LinkedIn posts/articles, author name, date, and snippets when web search index is available',
    ],
    unavailableFields: [
      'Direct unauthenticated LinkedIn feed/content search (linkedin.com/search/results/content returns HTTP 307 login wall)',
      'Post commenters list and private member profiles without authorisation',
    ],
    rateLimitsAndRestrictions: [
      'Guest Jobs only covers public hiring posts rather than general topic opinion threads.',
      'Shared unauthenticated Exa MCP is rate-limited; configure EXA_API_KEY / TAVILY_API_KEY / SERPER_API_KEY / BRAVE_SEARCH_API_KEY for high-volume post indexing.',
    ],
    optionalKeys: ['EXA_API_KEY', 'TAVILY_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY', 'GOOGLE_CSE_API_KEY', 'GOOGLE_CSE_CX'],
  },
  X: {
    platform: 'X',
    displayName: 'X (Twitter)',
    unauthenticatedAvailable: false,
    permittedEndpoints: [
      'Official X API v2 Recent Search (https://api.twitter.com/2/tweets/search/recent) when X_BEARER_TOKEN is configured',
      'Compliant Web Search Index (site:x.com OR site:twitter.com via EXA_API_KEY / TAVILY_API_KEY / SERPER_API_KEY / BRAVE_SEARCH_API_KEY / Agent Reach Exa MCP)',
    ],
    accessibleFields: [
      'Public tweets, author handles, timestamps, and metrics via X API v2 when X_BEARER_TOKEN is configured',
      'Indexed public X post URLs and text snippets when a compliant web search provider is accessible',
    ],
    unavailableFields: [
      'Direct unauthenticated search on x.com (redirects to login wall HTTP 307)',
    ],
    rateLimitsAndRestrictions: [
      'X API v2 requires X_BEARER_TOKEN.',
      'Web-index results strictly require canonical x.com or twitter.com hostnames (never third-party mirrors).',
    ],
    optionalKeys: ['X_BEARER_TOKEN', 'EXA_API_KEY', 'TAVILY_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY'],
  },
  INSTAGRAM: {
    platform: 'INSTAGRAM',
    displayName: 'Instagram',
    unauthenticatedAvailable: false,
    permittedEndpoints: [
      'Meta Instagram Graph API Hashtag Search when INSTAGRAM_ACCESS_TOKEN & INSTAGRAM_BUSINESS_ACCOUNT_ID are configured',
      'Compliant Web Search Index (site:instagram.com/p/ OR site:instagram.com/reel/ via EXA_API_KEY / TAVILY_API_KEY / SERPER_API_KEY / BRAVE_SEARCH_API_KEY / Agent Reach Exa MCP)',
    ],
    accessibleFields: [
      'Public hashtag media captions, permalinks, and engagement counts via authorized Meta Graph API',
      'Indexed public Instagram post/reel links and captions when a compliant web search API is configured and unthrottled',
    ],
    unavailableFields: [
      'Direct unauthenticated keyword/hashtag search (Instagram returns HTTP 404 / login prompt)',
      'General post comment threads without authorised Graph API',
    ],
    rateLimitsAndRestrictions: [
      'Without an authorised Meta Graph token or a configured web search provider key, Instagram reports results unavailable honestly.',
    ],
    optionalKeys: ['INSTAGRAM_ACCESS_TOKEN', 'INSTAGRAM_BUSINESS_ACCOUNT_ID', 'EXA_API_KEY', 'TAVILY_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY'],
  },
};

export const UniversalSearchRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, 'Enter a search query or #hashtag.')
    .max(200, 'Search query must be 200 characters or fewer.')
    .refine((val) => !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(val), {
      message: 'Query contains invalid control characters.',
    }),
  mode: z.enum(['QUICK', 'DEEP', 'TREND']).default('QUICK'),
  platforms: z
    .array(SocialPlatformSchema)
    .min(1)
    .max(4)
    .default(['REDDIT', 'LINKEDIN', 'X', 'INSTAGRAM']),
  filters: z
    .object({
      hashtag: z.string().trim().max(80).optional(),
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
      language: z.string().trim().max(16).optional(),
      sentiment: z.enum(['ALL', 'POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED']).optional(),
      sort: z.enum(['relevance', 'recent', 'popularity']).optional(),
      limitPerPlatform: z.number().int().min(3).max(50).optional(),
    })
    .optional(),
});

export function normaliseUniversalQuery(rawInput: string): NormalizedQuery {
  const raw = rawInput.trim().replace(/\s+/g, ' ');
  const tagMatches = raw.match(/#[A-Za-z0-9_]+/g) || [];
  const hashtags = Array.from(new Set(tagMatches.map((t) => t.toLowerCase())));

  const stripped = raw
    .replace(/#/g, ' ')
    .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = stripped
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  const keywords = Array.from(new Set(words)).slice(0, 12);

  return {
    raw,
    normalized: raw.toLowerCase(),
    cleanText: stripped || raw.replace(/^#+/, '').trim(),
    hashtags,
    keywords,
    isHashtagQuery: raw.startsWith('#') || hashtags.length > 0,
  };
}

export function extractHashtagsFromText(text: string): string[] {
  const matches = text.match(/#[A-Za-z0-9_]{2,60}/g) || [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase()))).slice(0, 20);
}

export function canonicalizeSocialUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    const dropParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 's', 't', 'igsh', 'trk'];
    for (const p of dropParams) parsed.searchParams.delete(p);
    let out = parsed.toString();
    if (out.endsWith('/') && parsed.pathname !== '/') {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    return rawUrl.trim();
  }
}
