import { Prisma, PrismaClient, SafetyLevel, SentimentLabel, SocialPlatform } from '@prisma/client';
import {
  NormalizedSearchResultItem,
  PLATFORM_UNAUTH_DISCLOSURES,
  SearchProviderAdapter,
  UniversalSearchFilters,
  UniversalSearchInsightReport,
  UniversalSearchMode,
  UniversalSearchPlatformOutcome,
  UniversalSearchStatus,
  computeContentHash,
  finiteEngagementCount,
  normaliseUniversalQuery,
  sanitizeDatabaseValue,
} from '@sio/shared';
import { callAIServiceAnalyzeSearch, OrgAIConfig } from '../aiClient';
import { InstagramSearchProvider } from './instagramSearchProvider';
import { LinkedInSearchProvider } from './linkedinSearchProvider';
import { RedditSearchProvider } from './redditSearchProvider';
import { getConfiguredWebSearchProviderNames, isExaFreeMcpInCooldown } from './webSearchProviders';
import { XSearchProvider } from './xSearchProvider';

export function buildDefaultSearchProviders(): SearchProviderAdapter[] {
  return [
    new RedditSearchProvider(),
    new LinkedInSearchProvider(),
    new XSearchProvider(),
    new InstagramSearchProvider(),
  ];
}

function matchesSearchFilters(
  item: NormalizedSearchResultItem,
  filters: UniversalSearchFilters
): boolean {
  if (filters.hashtag) {
    const tag = filters.hashtag.toLowerCase().startsWith('#')
      ? filters.hashtag.toLowerCase()
      : `#${filters.hashtag.toLowerCase()}`;
    const bodyHas = `${item.title || ''} ${item.text}`.toLowerCase().includes(tag);
    if (!item.hashtags.includes(tag) && !bodyHas) return false;
  }
  if (filters.dateFrom && item.publishedAt) {
    const fromMs = Date.parse(filters.dateFrom);
    if (Number.isFinite(fromMs) && item.publishedAt.getTime() < fromMs) return false;
  }
  if (filters.dateTo && item.publishedAt) {
    const toMs = Date.parse(filters.dateTo);
    if (Number.isFinite(toMs) && item.publishedAt.getTime() > toMs) return false;
  }
  if (filters.language && filters.language !== 'ALL') {
    if (item.language && item.language.toLowerCase() !== filters.language.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function sortSearchItems<T extends { relevanceScore: number; publishedAt: Date | null; engagementScore: number }>(
  items: T[],
  sort: UniversalSearchFilters['sort']
): T[] {
  const copy = [...items];
  if (sort === 'recent') {
    return copy.sort((a, b) => (b.publishedAt?.getTime() || 0) - (a.publishedAt?.getTime() || 0));
  }
  if (sort === 'popularity') {
    return copy.sort((a, b) => b.engagementScore - a.engagementScore);
  }
  return copy.sort(
    (a, b) =>
      b.relevanceScore * 100 +
      Math.log10(b.engagementScore + 1) * 5 -
      (a.relevanceScore * 100 + Math.log10(a.engagementScore + 1) * 5)
  );
}

export async function getUniversalSearchProvidersStatus(
  providers: SearchProviderAdapter[] = buildDefaultSearchProviders()
) {
  const configuredWebAPIs = getConfiguredWebSearchProviderNames();
  const exaCooldown = isExaFreeMcpInCooldown();

  const statuses = await Promise.all(
    providers.map(async (provider) => {
      const disclosure = PLATFORM_UNAUTH_DISCLOSURES[provider.platform];
      let isConfiguredOrDirect = false;
      try {
        isConfiguredOrDirect = await provider.isAvailable();
      } catch {
        isConfiguredOrDirect = false;
      }

      const modeHint =
        provider.platform === 'REDDIT'
          ? 'Unauthenticated Pullpush API active'
          : provider.platform === 'LINKEDIN'
          ? configuredWebAPIs.length > 0
            ? `Guest Jobs API + ${configuredWebAPIs.join(', ')}`
            : 'Guest Jobs API live; posts use web index when unthrottled'
          : isConfiguredOrDirect
          ? 'Configured official/web provider active'
          : exaCooldown
          ? 'Direct search requires authorisation; free Exa index in cooldown'
          : 'Direct search requires authorisation; falls back to free Exa MCP if within burst quota';

      return {
        platform: provider.platform,
        displayName: disclosure.displayName,
        providerId: provider.providerId,
        providerLabel: provider.providerLabel,
        unauthenticatedDirectAvailable: disclosure.unauthenticatedAvailable,
        configuredOrDirectReady: isConfiguredOrDirect,
        configuredWebSearchProviders: configuredWebAPIs,
        freeExaInCooldown: exaCooldown,
        statusSummary: modeHint,
        disclosure,
      };
    })
  );

  return {
    checkedAt: new Date().toISOString(),
    configuredWebSearchProviders: configuredWebAPIs,
    freeExaInCooldown: exaCooldown,
    providers: statuses,
  };
}

export async function executeUniversalSearch(
  prisma: PrismaClient,
  params: {
    rawQuery: string;
    mode: UniversalSearchMode;
    platforms: SocialPlatform[];
    filters?: UniversalSearchFilters;
    organisationId?: string | null;
    createdById?: string | null;
    providers?: SearchProviderAdapter[];
  }
) {
  const startedAt = Date.now();
  const query = normaliseUniversalQuery(params.rawQuery);
  const filters: UniversalSearchFilters = {
    ...(params.filters || {}),
    platforms: params.platforms,
  };
  const providers = (params.providers || buildDefaultSearchProviders()).filter((p) =>
    params.platforms.includes(p.platform)
  );

  // Create search run record in PostgreSQL upfront
  const run = await prisma.universalSearchRun.create({
    data: {
      organisationId: params.organisationId || null,
      createdById: params.createdById || null,
      rawQuery: sanitizeDatabaseValue(query.raw) as string,
      normalizedQuery: sanitizeDatabaseValue(query.normalized) as string,
      mode: params.mode,
      platforms: params.platforms,
      filters: filters as Prisma.InputJsonValue,
      status: 'RUNNING',
    },
  });

  // Fetch historical snapshots & optional Org AI config concurrently with provider search
  const [orgRow, historicalRuns, settledOutcomes] = await Promise.all([
    params.organisationId
      ? prisma.organisation.findUnique({
          where: { id: params.organisationId },
          select: {
            aiProvider: true,
            aiModel: true,
            aiEndpoint: true,
            encryptedAiApiKey: true,
          },
        })
      : Promise.resolve(null),
    prisma.universalSearchRun.findMany({
      where: {
        id: { not: run.id },
        normalizedQuery: query.normalized,
        status: { in: ['COMPLETED', 'PARTIAL'] },
        ...(params.organisationId ? { organisationId: params.organisationId } : {}),
      },
      select: { createdAt: true, totalResults: true },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    Promise.allSettled(
      providers.map((provider) =>
        Promise.race<UniversalSearchPlatformOutcome>([
          provider.search(query, filters, params.mode),
          new Promise<UniversalSearchPlatformOutcome>((resolve) =>
            setTimeout(
              () =>
                resolve({
                  platform: provider.platform,
                  providerId: provider.providerId,
                  providerLabel: provider.providerLabel,
                  availability: 'ERROR',
                  items: [],
                  elapsedMs: 18_000,
                  statusMessage: `${provider.platform} search timed out after 18s.`,
                  requiresAuth: false,
                  limitations: ['Provider request exceeded 18s timeout boundary.'],
                }),
              18_000
            )
          ),
        ])
      )
    ),
  ]);

  const outcomes: UniversalSearchPlatformOutcome[] = settledOutcomes.map((settled, index) => {
    const provider = providers[index];
    if (settled.status === 'fulfilled') return settled.value;
    return {
      platform: provider.platform,
      providerId: provider.providerId,
      providerLabel: provider.providerLabel,
      availability: 'ERROR',
      items: [],
      elapsedMs: Date.now() - startedAt,
      statusMessage:
        settled.reason instanceof Error ? settled.reason.message : `${provider.platform} adapter failed.`,
      requiresAuth: false,
      limitations: ['Unexpected adapter error isolated from remaining platforms.'],
    };
  });

  // Deduplicate exact URLs and content hashes across providers, preserving order
  const dedupedItems: Array<
    NormalizedSearchResultItem & {
      tempKey: string;
      contentHash: string;
      exactDuplicateOfKey: string | null;
    }
  > = [];
  const seenUrlMap = new Map<string, string>();
  const seenHashMap = new Map<string, string>();
  const droppedDuplicateByUrl = new Set<string>();

  for (const outcome of outcomes) {
    for (const rawItem of outcome.items) {
      if (!matchesSearchFilters(rawItem, filters)) continue;
      const canonical = rawItem.canonicalUrl;
      const extKey = `${rawItem.platform}:${rawItem.externalId}`;
      if (droppedDuplicateByUrl.has(canonical)) continue;
      if (seenUrlMap.has(canonical)) {
        droppedDuplicateByUrl.add(canonical);
        continue;
      }

      const contentHash = computeContentHash(`${rawItem.title || ''} ${rawItem.text}`);
      const dupKey = seenHashMap.get(contentHash) || null;
      const tempKey = `${rawItem.platform}::${rawItem.externalId}`;
      seenUrlMap.set(canonical, tempKey);
      if (!dupKey) seenHashMap.set(contentHash, tempKey);

      dedupedItems.push({
        ...rawItem,
        tempKey,
        contentHash,
        exactDuplicateOfKey: dupKey,
      });
    }
  }

  // Run AI intelligence analysis & TF-IDF near-duplicate check
  let aiResultsById = new Map<
    string,
    {
      sentiment: SentimentLabel;
      sentimentScore: number;
      confidence: number;
      primaryTopic: string;
      topicCluster: string;
      safetyLevel: SafetyLevel;
      safetyEscalationReason: string | null;
      extractedKeywords: string[];
      identifiedQuestions: string[];
    }
  >();
  const nearDupMap = new Map<string, string>();
  let insightsReport: UniversalSearchInsightReport;

  try {
    const aiPayloadItems = dedupedItems.map((it) => ({
      contentId: it.tempKey,
      platform: it.platform,
      sourceType: it.sourceType,
      title: it.title,
      text: it.text.slice(0, 4000),
      hashtags: it.hashtags,
      publishedAt: it.publishedAt ? it.publishedAt.toISOString() : null,
    }));

    const orgConfig: OrgAIConfig | null = orgRow
      ? {
          aiProvider: orgRow.aiProvider,
          aiModel: orgRow.aiModel,
          aiEndpoint: orgRow.aiEndpoint,
          encryptedAiApiKey: orgRow.encryptedAiApiKey,
        }
      : null;

    const aiRes = await callAIServiceAnalyzeSearch({
      query: query.raw,
      mode: params.mode,
      items: aiPayloadItems,
      historicalSnapshots: historicalRuns.map((h) => ({
        createdAt: h.createdAt.toISOString(),
        totalResults: h.totalResults,
      })),
      orgConfig,
    });

    for (const r of aiRes.results) {
      aiResultsById.set(r.contentId, {
        sentiment: r.sentiment as SentimentLabel,
        sentimentScore: r.sentimentScore,
        confidence: r.confidence,
        primaryTopic: r.primaryTopic,
        topicCluster: r.topicCluster,
        safetyLevel: r.safetyLevel as SafetyLevel,
        safetyEscalationReason: r.safetyEscalationReason,
        extractedKeywords: r.extractedKeywords || [],
        identifiedQuestions: r.identifiedQuestions || [],
      });
    }
    for (const dp of aiRes.duplicatePairs) {
      if (dp.contentId !== dp.duplicateOfId) {
        nearDupMap.set(dp.contentId, dp.duplicateOfId);
      }
    }
    insightsReport = aiRes.insightsReport;
  } catch (err) {
    const aiErr = err instanceof Error ? err.message : 'AI service unreachable';
    insightsReport = {
      totalPosts: dedupedItems.length,
      sentimentDistribution: { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0, MIXED: 0 },
      safetyCounts: { NONE: 0, MODERATE: 0, HIGH: 0, CRITICAL_SAFETY: 0 },
      platformDistribution: outcomes
        .filter((o) => o.items.length > 0)
        .map((o) => ({
          platform: o.platform,
          count: o.items.length,
          dominantSentiment: 'UNANALYSED',
          topTopics: [],
        })),
      topicDistribution: [],
      timeTrends: [],
      discussionSummary: `Retrieved ${dedupedItems.length} accessible post(s), but AI intelligence synthesis failed (${aiErr}).`,
      keyThemes: [],
      recurringIssues: [],
      frequentlyAskedQuestions: [],
      crossPlatformInsights: [],
      trendSummary: {
        hasHistoricalBaseline: historicalRuns.length > 0,
        previousRunCount: historicalRuns.length,
        previousTotalResults: historicalRuns[0]?.totalResults ?? null,
        deltaPercent: null,
        note: 'Trend AI synthesis unavailable because the AI service did not respond.',
      },
      methodologyNote:
        'Search result volume reflects accessible public posts returned at query time, not population size.',
      aiProvider: 'unavailable',
      aiModel: 'none',
    };
  }

  // Optional post-AI sentiment filter
  const finalItems = dedupedItems.filter((it) => {
    if (!filters.sentiment || filters.sentiment === 'ALL') return true;
    const ai = aiResultsById.get(it.tempKey);
    return ai?.sentiment === filters.sentiment;
  });

  const sortedItems = sortSearchItems(finalItems, filters.sort || 'relevance');

  // Honest unique author computation ONLY over posts that carry an attributed author
  const distinctAuthors = new Set<string>();
  let authorsObservedCount = 0;
  for (const it of sortedItems) {
    const attr = (it.authorHandle || it.authorName || '').trim().toLowerCase();
    if (attr) {
      distinctAuthors.add(`${it.platform}:${attr}`);
      authorsObservedCount += 1;
    }
  }
  const uniqueAuthors = authorsObservedCount > 0 ? distinctAuthors.size : null;

  // Compute aggregate run status accurately
  const usableCount = outcomes.filter(
    (o) => o.availability === 'AVAILABLE' || o.availability === 'PARTIAL'
  ).length;
  const runStatus: UniversalSearchStatus =
    usableCount === outcomes.length
      ? 'COMPLETED'
      : usableCount > 0
      ? 'PARTIAL'
      : sortedItems.length > 0
      ? 'PARTIAL'
      : 'FAILED';

  const executionTimeMs = Date.now() - startedAt;

  // Persist platform reports + results cleanly
  await prisma.$transaction(async (tx) => {
    await tx.universalSearchPlatformReport.createMany({
      data: outcomes.map((o) => ({
        searchRunId: run.id,
        platform: o.platform,
        providerId: o.providerId,
        providerLabel: o.providerLabel,
        availability: o.availability,
        resultCount: sortedItems.filter((i) => i.platform === o.platform).length,
        elapsedMs: o.elapsedMs,
        statusMessage: sanitizeDatabaseValue(o.statusMessage) as string,
        requiresAuth: o.requiresAuth,
        limitations: o.limitations.map((l) => sanitizeDatabaseValue(l) as string),
      })),
    });

    if (sortedItems.length > 0) {
      await tx.universalSearchResult.createMany({
        data: sortedItems.map((it) => {
          const ai = aiResultsById.get(it.tempKey);
          const isDup = Boolean(it.exactDuplicateOfKey || nearDupMap.has(it.tempKey));
          return {
            searchRunId: run.id,
            platform: it.platform,
            externalId: sanitizeDatabaseValue(it.externalId) as string,
            canonicalUrl: sanitizeDatabaseValue(it.canonicalUrl) as string,
            contentHash: it.contentHash,
            sourceProvider: it.sourceProvider,
            sourceType: it.sourceType,
            title: it.title ? (sanitizeDatabaseValue(it.title) as string) : null,
            text: sanitizeDatabaseValue(it.text) as string,
            authorName: it.authorName ? (sanitizeDatabaseValue(it.authorName) as string) : null,
            authorHandle: it.authorHandle ? (sanitizeDatabaseValue(it.authorHandle) as string) : null,
            communityOrChannel: it.communityOrChannel
              ? (sanitizeDatabaseValue(it.communityOrChannel) as string)
              : null,
            language: it.language,
            hashtags: it.hashtags,
            publishedAt: it.publishedAt,
            likeCount: it.likeCount !== null ? finiteEngagementCount(it.likeCount) : null,
            commentCount: it.commentCount !== null ? finiteEngagementCount(it.commentCount) : null,
            shareCount: it.shareCount !== null ? finiteEngagementCount(it.shareCount) : null,
            viewCount: it.viewCount !== null ? finiteEngagementCount(it.viewCount) : null,
            engagementScore: Number.isFinite(it.engagementScore) ? it.engagementScore : 0,
            relevanceScore: Number.isFinite(it.relevanceScore) ? it.relevanceScore : 0,
            sentiment: ai?.sentiment || null,
            sentimentScore: ai?.sentimentScore ?? null,
            confidence: ai?.confidence ?? null,
            primaryTopic: ai?.primaryTopic || null,
            topicCluster: ai?.topicCluster || null,
            safetyLevel: ai?.safetyLevel || 'NONE',
            safetyReason: ai?.safetyEscalationReason || null,
            extractedKeywords: ai?.extractedKeywords || [],
            identifiedQuestions: ai?.identifiedQuestions || [],
            isDuplicate: isDup,
            rawMetadata: (it.rawMetadata ? sanitizeDatabaseValue(it.rawMetadata) : undefined) as
              | Prisma.InputJsonValue
              | undefined,
          };
        }),
        skipDuplicates: true,
      });
    }

    await tx.universalSearchRun.update({
      where: { id: run.id },
      data: {
        status: runStatus,
        totalResults: sortedItems.length,
        uniqueAuthors,
        authorsObservedCount,
        executionTimeMs,
        insightsReport: sanitizeDatabaseValue(insightsReport) as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    });
  });

  const savedRun = await prisma.universalSearchRun.findUniqueOrThrow({
    where: { id: run.id },
    include: {
      platformReports: { orderBy: { platform: 'asc' } },
      results: { orderBy: [{ relevanceScore: 'desc' }, { engagementScore: 'desc' }], take: 60 },
    },
  });

  return savedRun;
}
