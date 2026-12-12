import crypto from 'crypto';
import { Prisma, PrismaClient, SafetyLevel, SentimentLabel } from '@prisma/client';
import { NormalizedDiscoveredPost } from './types';
import { sanitizeDatabaseValue } from './text';

export interface AIAnalyzeResponseItem {
  contentId: string;
  primaryTopic: string;
  topicCluster: string;
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED';
  sentimentScore: number;
  confidence: number;
  uncertaintyNotes: string;
  extractedKeywords: string[];
  identifiedQuestions: string[];
  contentGaps: string[];
  engagementInsight: string;
  trendSignal: string;
  educationalRecommendation: string;
  humanReviewRecommended: boolean;
  safetyLevel: 'NONE' | 'MODERATE' | 'HIGH' | 'CRITICAL_SAFETY';
  safetyEscalationReason: string | null;
  evidenceSnippets: Array<{ quote: string; reason: string }>;
  provider: string;
  model: string;
  commentLeadSignals?: Array<{
    commentId: string; externalId: string;
    leadIntent: 'NONE' | 'INFORMATION_INQUIRY' | 'SERVICE_SEEKING' | 'HIGH_INTENT_BUYER';
    leadScore: number; leadReason: string; matchedKeywords: string[]; suggestedResponseTopic?: string | null;
  }>;
}

const MAX_DATABASE_INT = 2_147_483_647;

export function computeContentHash(text: string): string {
  const normalized = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function isPersistableComment(platform: string, text: string, metadata?: Record<string, unknown>): boolean {
  const value = text.replace(/\s+/g, ' ').trim();
  if (value.length < 2 || value.length > 4000) return false;
  if (platform !== 'INSTAGRAM') return true;
  if (/^\s*[\d,.]+\s*[KMB]?\s*$/i.test(value) || /^\s*\d+\s*[smhdw]\s*$/i.test(value)) return false;
  if (/^(?:reply|see translation|view replies?(?:\s*\(\d+\))?|liked by .+|audio|more|follow|like|share|comment|save)$/i.test(value)) return false;
  const author = String(metadata?.author || metadata?.username || '').replace(/^@/, '').trim();
  return !author || value.toLowerCase() !== author.toLowerCase();
}

export function finiteEngagementCount(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), MAX_DATABASE_INT)
    : fallback;
}

function optionalFiniteEngagementCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), MAX_DATABASE_INT)
    : undefined;
}

function safeValidDate(value: unknown, fallback = new Date()): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return fallback;
}

function slugifyTopic(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'general-topic'
  );
}

export async function persistIngestedPosts(
  prisma: PrismaClient,
  params: {
    organisationId: string;
    taskId: string;
    retentionDays: number;
    posts: NormalizedDiscoveredPost[];
  }
): Promise<{ createdIds: string[]; analysisIds: string[]; duplicateCount: number; skippedCount: number }> {
  const createdIds: string[] = [];
  const analysisIds: string[] = [];
  let duplicateCount = 0;
  let skippedCount = 0;
  const expiresAt = new Date(Date.now() + params.retentionDays * 24 * 60 * 60 * 1000);

  for (const rawPost of params.posts) {
    const post = sanitizeDatabaseValue(rawPost);
    if (!post.text || !post.postUrl || !post.externalId) {
      skippedCount += 1;
      continue;
    }

    const contentHash = computeContentHash(post.text);

    // Check if same external post already exists for org+platform
    const existingByExternal = await prisma.discoveredContent.findUnique({
      where: {
        organisationId_platform_externalId: {
          organisationId: params.organisationId,
          platform: post.platform,
          externalId: post.externalId,
        },
      },
      select: { id: true, processingStatus: true },
    });
    if (existingByExternal) {
      const likes = finiteEngagementCount(post.engagement.likes);
      const shares = finiteEngagementCount(post.engagement.shares);
      const views = finiteEngagementCount(post.engagement.views);
      const validComments = post.comments.filter((cm) => isPersistableComment(post.platform, cm.text, cm.metadata));
      const comments = optionalFiniteEngagementCount(post.engagement.comments) ?? validComments.length;
      const engagementScore = Number((likes + comments * 2 + shares * 3 + Math.log10(Math.max(1, views))).toFixed(2));
      const sourceProvider =
        post.provenance.sourceProvider ||
        (post.provenance.accessMode === 'agent_reach' ? 'agent_reach' : 'legacy_playwright');
      const sourceBackend = post.provenance.backend || null;
      const commentsExtractionStatus =
        post.provenance.commentsStatus || (validComments.length > 0 ? 'COLLECTED' : 'NONE');
      const safePublishedAt = safeValidDate(post.publishedAt);
      const safeFetchedAt = safeValidDate(post.provenance.fetchedAt);
      await prisma.discoveredContent.update({
        where: { id: existingByExternal.id },
        data: {
          postUrl: post.postUrl, title: post.title || null, text: post.text,
          communityOrChannel: post.communityOrChannel || null, hashtags: post.hashtags, publishedAt: safePublishedAt,
          metadata: { upsert: {
            update: { likeCount: likes, commentCount: comments, shareCount: shares, viewCount: views, engagementScore, sourceProvider, sourceBackend, commentsExtractionStatus, topicMetadata: post.topicMetadata ? post.topicMetadata as Prisma.InputJsonValue : undefined, provenance: post.provenance as unknown as Prisma.InputJsonValue, fetchedAt: safeFetchedAt },
            create: { likeCount: likes, commentCount: comments, shareCount: shares, viewCount: views, engagementScore, connectorName: post.provenance.connector, accessMode: post.provenance.accessMode, apiEndpoint: post.provenance.apiEndpoint, sourceProvider, sourceBackend, commentsExtractionStatus, topicMetadata: post.topicMetadata ? post.topicMetadata as Prisma.InputJsonValue : undefined, provenance: post.provenance as unknown as Prisma.InputJsonValue, fetchedAt: safeFetchedAt },
          }},
        },
      });
      let addedComment = false;
      for (const cm of validComments) {
        const commentLikes = finiteEngagementCount(cm.likeCount);
        const commentPublishedAt = safeValidDate(cm.publishedAt, safePublishedAt);
        const found = await prisma.commentRecord.findUnique({ where: { contentId_externalId: { contentId: existingByExternal.id, externalId: cm.externalId } }, select: { id: true } });
        await prisma.commentRecord.upsert({
          where: { contentId_externalId: { contentId: existingByExternal.id, externalId: cm.externalId } },
          update: { text: cm.text, likeCount: commentLikes, publishedAt: commentPublishedAt, metadata: cm.metadata ? cm.metadata as Prisma.InputJsonValue : undefined },
          create: { contentId: existingByExternal.id, externalId: cm.externalId, text: cm.text, likeCount: commentLikes, publishedAt: commentPublishedAt, metadata: cm.metadata ? cm.metadata as Prisma.InputJsonValue : undefined },
        });
        if (!found) addedComment = true;
      }
      if (addedComment || existingByExternal.processingStatus !== 'ANALYSED') {
        analysisIds.push(existingByExternal.id);
        await prisma.discoveredContent.update({ where: { id: existingByExternal.id }, data: { processingStatus: 'QUEUED' } });
      } else {
        skippedCount += 1;
      }
      await prisma.contentMetadata.updateMany({ where: { contentId: existingByExternal.id }, data: { commentCount: comments } });
      continue;
    }

    // Exact/normalized text duplicate detection across org
    const existingByHash = await prisma.discoveredContent.findFirst({
      where: {
        organisationId: params.organisationId,
        contentHash,
        deletedAt: null,
      },
      select: { id: true },
    });

    const isDuplicate = Boolean(existingByHash);
    if (isDuplicate) duplicateCount += 1;

    const validNewComments = post.comments.filter((cm) =>
      isPersistableComment(post.platform, cm.text, cm.metadata)
    );
    const likes = finiteEngagementCount(post.engagement.likes);
    const comments = finiteEngagementCount(post.engagement.comments, validNewComments.length);
    const shares = finiteEngagementCount(post.engagement.shares);
    const views = finiteEngagementCount(post.engagement.views);
    const engagementScore = Number(
      (likes + comments * 2 + shares * 3 + Math.log10(Math.max(1, views))).toFixed(2)
    );
    const sourceProvider =
      post.provenance.sourceProvider ||
      (post.provenance.accessMode === 'agent_reach' ? 'agent_reach' : 'legacy_playwright');
    const sourceBackend = post.provenance.backend || null;
    const commentsExtractionStatus =
      post.provenance.commentsStatus || (validNewComments.length > 0 ? 'COLLECTED' : 'NONE');
    const safePublishedAt = safeValidDate(post.publishedAt);
    const safeFetchedAt = safeValidDate(post.provenance.fetchedAt);

    const created = await prisma.discoveredContent.create({
      data: {
        organisationId: params.organisationId,
        taskId: params.taskId,
        platform: post.platform,
        externalId: post.externalId,
        contentHash,
        postUrl: post.postUrl,
        title: post.title || null,
        text: post.text,
        communityOrChannel: post.communityOrChannel || null,
        hashtags: post.hashtags,
        publishedAt: safePublishedAt,
        processingStatus: 'QUEUED',
        isDuplicate,
        duplicateOfId: existingByHash?.id || null,
        expiresAt,
        metadata: {
          create: {
            likeCount: likes,
            commentCount: comments,
            shareCount: shares,
            viewCount: views,
            engagementScore,
            connectorName: post.provenance.connector,
            accessMode: post.provenance.accessMode,
            apiEndpoint: post.provenance.apiEndpoint,
            sourceProvider,
            sourceBackend,
            commentsExtractionStatus,
            topicMetadata: post.topicMetadata
              ? (post.topicMetadata as Prisma.InputJsonValue)
              : undefined,
            provenance: post.provenance as unknown as Prisma.InputJsonValue,
            fetchedAt: safeFetchedAt,
          },
        },
        comments:
          validNewComments.length > 0
            ? {
                createMany: {
                  data: validNewComments.map((cm) => ({
                    externalId: cm.externalId,
                    text: cm.text,
                    likeCount: finiteEngagementCount(cm.likeCount),
                    publishedAt: safeValidDate(cm.publishedAt, safePublishedAt),
                    metadata: cm.metadata
                      ? (cm.metadata as Prisma.InputJsonValue)
                      : undefined,
                  })),
                  skipDuplicates: true,
                },
              }
            : undefined,
      },
      select: { id: true },
    });

    createdIds.push(created.id);
    analysisIds.push(created.id);
  }

  return { createdIds, analysisIds, duplicateCount, skippedCount };
}

export async function persistAIAnalysisRecords(
  prisma: PrismaClient,
  organisationId: string,
  results: AIAnalyzeResponseItem[],
  duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }> = []
) {
  const savedAnalyses = [];

  for (const pair of duplicatePairs) {
    await prisma.discoveredContent.updateMany({
      where: {
        organisationId,
        AND: [{ id: pair.contentId }, { id: { not: pair.duplicateOfId } }],
      },
      data: {
        isDuplicate: true,
        duplicateOfId: pair.duplicateOfId,
      },
    });
  }

  for (const rawItem of results) {
    const item = sanitizeDatabaseValue(rawItem);
    const clusterName = item.topicCluster || 'Community Discussions';
    const cluster = await prisma.topicCluster.upsert({
      where: { organisationId_name: { organisationId, name: clusterName } },
      update: {
        postCount: { increment: 1 },
        keywords: item.extractedKeywords.slice(0, 8),
        trendScore: Math.min(100, Math.round(item.confidence * 100)),
      },
      create: {
        organisationId,
        name: clusterName,
        description: `Clustered theme around ${clusterName}`,
        postCount: 1,
        keywords: item.extractedKeywords.slice(0, 8),
        trendScore: Math.min(100, Math.round(item.confidence * 100)),
      },
    });

    const topicName = item.primaryTopic || 'General Discussion';
    const topicSlug = slugifyTopic(topicName);
    const isSensitive = item.safetyLevel !== 'NONE';

    const topic = await prisma.topic.upsert({
      where: { organisationId_slug: { organisationId, slug: topicSlug } },
      update: {
        mentionCount: { increment: 1 },
        clusterId: cluster.id,
        isSensitive: isSensitive ? true : undefined,
      },
      create: {
        organisationId,
        clusterId: cluster.id,
        name: topicName,
        slug: topicSlug,
        mentionCount: 1,
        isSensitive,
      },
    });

    const analysis = await prisma.aIAnalysis.upsert({
      where: { contentId: item.contentId },
      update: {
        primaryTopicId: topic.id,
        provider: item.provider,
        model: item.model,
        sentiment: item.sentiment as SentimentLabel,
        sentimentScore: item.sentimentScore,
        confidence: item.confidence,
        uncertaintyNotes: item.uncertaintyNotes,
        extractedKeywords: item.extractedKeywords,
        identifiedQuestions: item.identifiedQuestions,
        contentGaps: item.contentGaps,
        engagementInsight: item.engagementInsight,
        trendSignal: item.trendSignal,
        educationalRecommendation: item.educationalRecommendation,
        humanReviewRecommended: item.humanReviewRecommended,
        safetyLevel: item.safetyLevel as SafetyLevel,
        safetyEscalationReason: item.safetyEscalationReason,
        evidenceSnippets: item.evidenceSnippets as unknown as Prisma.InputJsonValue,
        analysedAt: new Date(),
      },
      create: {
        organisationId,
        contentId: item.contentId,
        primaryTopicId: topic.id,
        provider: item.provider,
        model: item.model,
        sentiment: item.sentiment as SentimentLabel,
        sentimentScore: item.sentimentScore,
        confidence: item.confidence,
        uncertaintyNotes: item.uncertaintyNotes,
        extractedKeywords: item.extractedKeywords,
        identifiedQuestions: item.identifiedQuestions,
        contentGaps: item.contentGaps,
        engagementInsight: item.engagementInsight,
        trendSignal: item.trendSignal,
        educationalRecommendation: item.educationalRecommendation,
        humanReviewRecommended: item.humanReviewRecommended,
        safetyLevel: item.safetyLevel as SafetyLevel,
        safetyEscalationReason: item.safetyEscalationReason,
        evidenceSnippets: item.evidenceSnippets as unknown as Prisma.InputJsonValue,
      },
    });

    await prisma.discoveredContent.update({
      where: { id: item.contentId },
      data: { processingStatus: 'ANALYSED' },
    });

    if (item.safetyLevel === 'HIGH' || item.safetyLevel === 'CRITICAL_SAFETY') {
      await prisma.leadSignal.deleteMany({ where: { organisationId, contentId: item.contentId, status: 'NEW' } });
    } else {
      for (const signal of item.commentLeadSignals || []) {
        if (signal.leadIntent === 'NONE' || signal.leadScore < 0.55) continue;
        const comment = await prisma.commentRecord.findFirst({
          where: { id: signal.commentId, contentId: item.contentId }, select: { id: true },
        });
        if (!comment) continue;
        const existingSignal = await prisma.leadSignal.findUnique({ where: { commentId: comment.id }, select: { status: true } });
        if (existingSignal && existingSignal.status !== 'NEW') continue;
        await prisma.leadSignal.upsert({
          where: { commentId: comment.id },
          update: {
            leadIntent: signal.leadIntent, leadScore: signal.leadScore,
            reason: signal.leadReason, matchedKeywords: signal.matchedKeywords,
            suggestedResponseTopic: signal.suggestedResponseTopic || null,
          },
          create: {
            organisationId, contentId: item.contentId, commentId: comment.id,
            leadIntent: signal.leadIntent, leadScore: signal.leadScore,
            reason: signal.leadReason, matchedKeywords: signal.matchedKeywords,
            suggestedResponseTopic: signal.suggestedResponseTopic || null,
          },
        });
      }
    }

    const shouldQueueReview =
      item.humanReviewRecommended ||
      item.safetyLevel === 'HIGH' ||
      item.safetyLevel === 'CRITICAL_SAFETY' ||
      item.identifiedQuestions.length > 0;

    if (shouldQueueReview) {
      const isSafetyEscalation =
        item.safetyLevel === 'HIGH' || item.safetyLevel === 'CRITICAL_SAFETY';
      const priority =
        item.safetyLevel === 'CRITICAL_SAFETY'
          ? 'URGENT_SAFETY'
          : item.safetyLevel === 'HIGH'
          ? 'HIGH'
          : item.identifiedQuestions.length > 0
          ? 'NORMAL'
          : 'LOW';

      await prisma.reviewQueue.upsert({
        where: { contentId: item.contentId },
        update: {
          priority,
          safetyEscalation: isSafetyEscalation,
          educationalSuggestion: item.educationalRecommendation,
          status: isSafetyEscalation ? 'ESCALATED' : undefined,
        },
        create: {
          organisationId,
          contentId: item.contentId,
          status: isSafetyEscalation ? 'ESCALATED' : 'PENDING',
          priority,
          safetyEscalation: isSafetyEscalation,
          educationalSuggestion: item.educationalRecommendation,
          internalNotes: isSafetyEscalation
            ? `SAFETY PROTOCOL ESCALATION (${item.safetyLevel}): ${
                item.safetyEscalationReason || 'Sensitive health/crisis language detected.'
              } — Route to trained human moderator. Do NOT create individual prospect records.`
            : undefined,
        },
      });

      if (isSafetyEscalation) {
        await prisma.notification.create({
          data: {
            organisationId,
            title: 'Safety Protocol Escalation',
            message: `Sensitive discussion flagged (${item.safetyLevel}) and escalated to trained human moderators.`,
            severity: 'safety_alert',
            linkUrl: '/review',
          },
        });
      }
    }

    savedAnalyses.push(analysis);
  }

  return savedAnalyses;
}
