import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { callAIServiceAnalyze, checkAIServiceHealth } from '../services/aiClient';
import { persistAIAnalysisBatch } from '../services/analysisPersistence';
import { recordAuditLog } from '../services/audit';

export const aiRouter = Router();

const AnalyzeRequestSchema = z.object({
  contentIds: z.array(z.string().uuid()).max(50).optional(),
});

aiRouter.get(
  '/health',
  authenticate,
  asyncHandler(async (_req, res) => {
    const status = await checkAIServiceHealth();
    return res.status(status.healthy ? 200 : 503).json(status);
  })
);

aiRouter.post(
  '/analyze',
  authenticate,
  requirePermission('ai:run'),
  asyncHandler(async (req, res) => {
    const body = AnalyzeRequestSchema.parse(req.body || {});
    const orgId = req.auth!.organisationId;

    const org = await prisma.organisation.findUnique({
      where: { id: orgId },
      select: {
        aiProvider: true,
        aiModel: true,
        aiEndpoint: true,
        encryptedAiApiKey: true,
      },
    });
    if (!org) throw new AppError('Organisation not found.', 404, 'NOT_FOUND');

    const contents = await prisma.discoveredContent.findMany({
      where: {
        organisationId: orgId,
        deletedAt: null,
        ...(body.contentIds && body.contentIds.length > 0
          ? { id: { in: body.contentIds } }
          : { processingStatus: { in: ['PENDING', 'QUEUED', 'FAILED'] } }),
      },
      include: {
        comments: { take: 20, orderBy: { publishedAt: 'asc' } },
        task: { select: { niche: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });

    if (contents.length === 0) {
      return res.json({ analysedCount: 0, results: [], message: 'No pending content items found to analyse.' });
    }

    const recentCorpus = await prisma.discoveredContent.findMany({
      where: {
        organisationId: orgId,
        deletedAt: null,
        id: { notIn: contents.map((c) => c.id) },
      },
      select: { id: true, text: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const job = await prisma.processingJob.create({
      data: {
        organisationId: orgId,
        jobType: 'AI_ANALYSIS',
        status: 'ACTIVE',
        startedAt: new Date(),
        payload: { contentIds: contents.map((c) => c.id), provider: org.aiProvider },
      },
    });

    try {
      const aiResponse = await callAIServiceAnalyze(
        contents.map((c) => ({
          contentId: c.id,
          platform: c.platform,
          title: c.title,
          text: c.text,
          hashtags: c.hashtags,
          comments: c.comments.map((cm) => cm.text),
          commentItems: c.comments.map((cm) => ({ commentId: cm.id, externalId: cm.externalId, text: cm.text })),
          niche: c.task?.niche,
        })),
        org,
        recentCorpus.map((c) => ({ contentId: c.id, text: c.text }))
      );

      const saved = await persistAIAnalysisBatch(
        orgId,
        aiResponse.results,
        aiResponse.duplicatePairs
      );

      await prisma.processingJob.update({
        where: { id: job.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          resultSummary: {
            analysedCount: saved.length,
            duplicatesDetected: aiResponse.duplicatePairs.length,
          },
        },
      });

      await recordAuditLog({
        organisationId: orgId,
        userId: req.auth!.userId,
        action: 'AI_ANALYZE_BATCH',
        resourceType: 'AIAnalysis',
        details: { count: saved.length, provider: org.aiProvider },
        ip: req.ip,
      });

      return res.json({
        analysedCount: saved.length,
        duplicatesDetected: aiResponse.duplicatePairs.length,
        results: saved,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await prisma.processingJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: msg,
        },
      });
      throw new AppError(`AI analysis service failed: ${msg}`, 503, 'AI_SERVICE_UNAVAILABLE');
    }
  })
);

aiRouter.get(
  '/insights',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;

    const analyses = await prisma.aIAnalysis.findMany({
      where: { organisationId: orgId },
      include: {
        primaryTopic: true,
        content: {
          select: {
            id: true,
            platform: true,
            title: true,
            text: true,
            postUrl: true,
            publishedAt: true,
            communityOrChannel: true,
            metadata: { select: { engagementScore: true, commentCount: true, likeCount: true } },
          },
        },
      },
      orderBy: { analysedAt: 'desc' },
      take: 200,
    });

    const sentimentCounts = { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0, MIXED: 0 };
    const safetyCounts = { NONE: 0, MODERATE: 0, HIGH: 0, CRITICAL_SAFETY: 0 };
    const questionFreq = new Map<string, { question: string; count: number; evidenceIds: string[] }>();
    const gapFreq = new Map<string, { gap: string; count: number; recommendation?: string }>();
    let totalConfidence = 0;

    for (const a of analyses) {
      sentimentCounts[a.sentiment] = (sentimentCounts[a.sentiment] || 0) + 1;
      safetyCounts[a.safetyLevel] = (safetyCounts[a.safetyLevel] || 0) + 1;
      totalConfidence += a.confidence;

      for (const q of a.identifiedQuestions) {
        const key = q.trim().toLowerCase();
        if (!key) continue;
        const entry = questionFreq.get(key) || { question: q.trim(), count: 0, evidenceIds: [] };
        entry.count += 1;
        if (entry.evidenceIds.length < 5) entry.evidenceIds.push(a.contentId);
        questionFreq.set(key, entry);
      }

      for (const g of a.contentGaps) {
        const key = g.trim().toLowerCase();
        if (!key) continue;
        const entry = gapFreq.get(key) || {
          gap: g.trim(),
          count: 0,
          recommendation: a.educationalRecommendation || undefined,
        };
        entry.count += 1;
        gapFreq.set(key, entry);
      }
    }

    const trendingDiscussions = [...analyses]
      .sort(
        (a, b) =>
          (b.content.metadata?.engagementScore || 0) -
          (a.content.metadata?.engagementScore || 0)
      )
      .slice(0, 8);

    return res.json({
      totalAnalysed: analyses.length,
      averageConfidence:
        analyses.length > 0 ? Number((totalConfidence / analyses.length).toFixed(3)) : 0,
      sentimentCounts,
      safetyCounts,
      frequentlyAskedQuestions: Array.from(questionFreq.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 15),
      contentGaps: Array.from(gapFreq.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 15),
      trendingDiscussions,
      recentAnalyses: analyses.slice(0, 20),
    });
  })
);

aiRouter.get(
  '/topics',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    const [clusters, topics] = await Promise.all([
      prisma.topicCluster.findMany({
        where: { organisationId: orgId },
        include: { topics: { orderBy: { mentionCount: 'desc' } } },
        orderBy: { postCount: 'desc' },
      }),
      prisma.topic.findMany({
        where: { organisationId: orgId },
        include: { cluster: { select: { id: true, name: true } } },
        orderBy: { mentionCount: 'desc' },
      }),
    ]);

    return res.json({ clusters, topics });
  })
);
