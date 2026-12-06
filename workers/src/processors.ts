import { Prisma, PrismaClient } from '@prisma/client';
import {
  AIAnalyzeResponseItem,
  BrowserSessionManager,
  QUEUE_NAMES,
  SessionAuthRequiredError,
  SocialPlatform,
  decryptSecret,
  getBrowserConnector,
  persistAIAnalysisRecords,
  persistIngestedPosts,
  safeErrorForDatabase,
} from '@sio/shared';
import { Queue, UnrecoverableError } from 'bullmq';
import pino from 'pino';

const logger = pino({ name: 'sio-worker-processors' });

export interface IngestionJobData {
  processingJobId: string;
  organisationId: string;
  taskId: string;
}

export interface AIJobData {
  processingJobId: string;
  organisationId: string;
  contentIds: string[];
}

export interface SessionHealthJobData {
  organisationId?: string;
}

export async function processIngestionJob(
  prisma: PrismaClient,
  aiQueue: Queue,
  data: IngestionJobData,
  config: { encryptionKey: string; profileRoot?: string },
  attemptsMade: number
) {
  const { processingJobId, organisationId, taskId } = data;
  const sessionManager = new BrowserSessionManager({
    encryptionKey: config.encryptionKey,
    profileRoot: config.profileRoot,
  });

  await prisma.processingJob.updateMany({
    where: { id: processingJobId },
    data: {
      status: 'ACTIVE',
      attempts: attemptsMade + 1,
      startedAt: new Date(),
      errorMessage: null,
    },
  });

  const task = await prisma.monitoringTask.findFirst({
    where: { id: taskId, organisationId, deletedAt: null },
    include: { keywords: true },
  });

  if (!task) {
    await prisma.processingJob.updateMany({
      where: { id: processingJobId },
      data: {
        status: 'CANCELLED',
        completedAt: new Date(),
        errorMessage: 'Monitoring task no longer exists.',
      },
    });
    return { cancelled: true };
  }

  const keywords = task.keywords.filter((k) => k.kind === 'keyword').map((k) => k.term);
  const hashtags = task.keywords.filter((k) => k.kind === 'hashtag').map((k) => k.term);
  const searchConfig = (task.searchConfig || {}) as { subreddits?: string[]; limit?: number };

  const allCreatedIds: string[] = [];
  const allAnalysisIds: string[] = [];
  let totalDuplicates = 0;
  let totalSkipped = 0;
  const platformErrors: Array<{ platform: string; error: string; authRequired?: boolean }> = [];
  const platformWarnings: string[] = [];
  let successfulPlatforms = 0;

  for (const platform of task.platforms) {
    const connector = getBrowserConnector(platform as SocialPlatform);

    try {
      const knownPosts = platform === 'INSTAGRAM'
        ? await prisma.discoveredContent.findMany({
            where: { organisationId, taskId: task.id, platform: 'INSTAGRAM', deletedAt: null },
            select: { externalId: true, postUrl: true }, orderBy: { createdAt: 'desc' }, take: 5,
          })
        : undefined;
      const fetchResult = await sessionManager.collectWithSession(
        prisma,
        connector,
        organisationId,
        {
          keywords,
          hashtags,
          niche: task.niche,
          subreddits: searchConfig.subreddits,
          since: task.dateFrom || undefined,
          until: task.dateTo || undefined,
          limit: searchConfig.limit || 15,
          knownPosts,
        }
      );

      if (fetchResult.warnings.length > 0) {
        platformWarnings.push(...fetchResult.warnings);
      }

      const persisted = await persistIngestedPosts(prisma, {
        organisationId,
        taskId: task.id,
        retentionDays: task.retentionDays,
        posts: fetchResult.posts,
      });

      allCreatedIds.push(...persisted.createdIds);
      allAnalysisIds.push(...persisted.analysisIds);
      totalDuplicates += persisted.duplicateCount;
      totalSkipped += persisted.skippedCount;
      successfulPlatforms += 1;
    } catch (err) {
      const rawError = err instanceof Error ? err.message : String(err);
      const errMsg = safeErrorForDatabase(err);
      const authRequired = err instanceof SessionAuthRequiredError;
      platformErrors.push({ platform, error: errMsg, authRequired });
      logger.warn({ platform, taskId, errMsg: rawError, authRequired }, 'Browser session collection failed');

      if (!authRequired) {
        try {
          await prisma.platformConnection.updateMany({
            where: { organisationId, platform },
            data: {
              status: 'ERROR',
              lastError: errMsg,
            },
          });
        } catch (recordError) {
          logger.error(
            { platform, taskId, error: safeErrorForDatabase(recordError) },
            'Could not record browser collection error; continuing ingestion error handling'
          );
        }
      }
    }
  }

  await prisma.monitoringTask.update({
    where: { id: task.id },
    data: {
      lastRunAt: new Date(),
      nextRunAt: task.isActive
        ? new Date(Date.now() + task.frequencyMinutes * 60 * 1000)
        : null,
    },
  });

  if (successfulPlatforms === 0 && platformErrors.length > 0) {
    const combined = safeErrorForDatabase(
      platformErrors.map((e) => `${e.platform}: ${e.error}`).join(' | ')
    );
    const allAuthBlocked = platformErrors.every((e) => e.authRequired);

    await prisma.processingJob.updateMany({
      where: { id: processingJobId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage: combined,
        resultSummary: { platformErrors, createdCount: 0 } as Prisma.InputJsonValue,
      },
    });

    // Do not spam retries when manual re-authentication or CAPTCHA completion is required
    if (allAuthBlocked) {
      throw new UnrecoverableError(combined);
    }
    throw new Error(combined);
  }

  let aiJobId: string | null = null;
  if (allAnalysisIds.length > 0) {
    const aiDbJob = await prisma.processingJob.create({
      data: {
        organisationId,
        taskId: task.id,
        jobType: 'AI_ANALYSIS',
        status: 'QUEUED',
        payload: { contentIds: allAnalysisIds },
      },
    });
    const queued = await aiQueue.add(QUEUE_NAMES.AI_ANALYSIS, {
      processingJobId: aiDbJob.id,
      organisationId,
      contentIds: allAnalysisIds,
    } satisfies AIJobData);
    aiJobId = aiDbJob.id;
    await prisma.processingJob.update({
      where: { id: aiDbJob.id },
      data: { bullJobId: String(queued.id) },
    });
  }

  await prisma.processingJob.updateMany({
    where: { id: processingJobId },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      resultSummary: {
        createdCount: allCreatedIds.length,
          analysisQueuedCount: allAnalysisIds.length,
        duplicateCount: totalDuplicates,
        skippedCount: totalSkipped,
        successfulPlatforms,
        platformErrors,
        platformWarnings,
        queuedAiJobId: aiJobId,
      } as Prisma.InputJsonValue,
    },
  });

  return {
    createdCount: allCreatedIds.length,
    duplicateCount: totalDuplicates,
    platformErrors,
  };
}

export async function processSessionHealthJob(
  prisma: PrismaClient,
  config: { encryptionKey: string; profileRoot?: string },
  organisationId?: string
) {
  const sessionManager = new BrowserSessionManager({
    encryptionKey: config.encryptionKey,
    profileRoot: config.profileRoot,
  });

  const activeConnections = await prisma.platformConnection.findMany({
    where: {
      deletedAt: null,
      encryptedSessionState: { not: null },
      ...(organisationId ? { organisationId } : {}),
    },
  });

  let checked = 0;
  let expiredOrBlocked = 0;

  for (const conn of activeConnections) {
    const connector = getBrowserConnector(conn.platform);
    const inspection = await sessionManager.verifySessionHealth(
      prisma,
      connector,
      conn.organisationId,
      false
    );
    checked += 1;
    if (inspection.sessionStatus !== 'ACTIVE' || inspection.loginStatus !== 'LOGGED_IN') {
      expiredOrBlocked += 1;
    }
  }

  return { checked, expiredOrBlocked };
}

export async function processAIAnalysisJob(
  prisma: PrismaClient,
  data: AIJobData,
  config: { aiServiceUrl: string; aiServiceApiKey: string; encryptionKey: string },
  attemptsMade: number
) {
  const { processingJobId, organisationId, contentIds } = data;

  await prisma.processingJob.updateMany({
    where: { id: processingJobId },
    data: {
      status: 'ACTIVE',
      attempts: attemptsMade + 1,
      startedAt: new Date(),
      errorMessage: null,
    },
  });

  try {
    const org = await prisma.organisation.findUnique({
      where: { id: organisationId },
      select: {
        aiProvider: true,
        aiModel: true,
        aiEndpoint: true,
        encryptedAiApiKey: true,
      },
    });

    const contents = await prisma.discoveredContent.findMany({
      where: { organisationId, id: { in: contentIds }, deletedAt: null },
      include: {
        comments: { take: 20, orderBy: { publishedAt: 'asc' } },
        task: { select: { niche: true } },
      },
    });

    if (contents.length === 0) {
      await prisma.processingJob.updateMany({
        where: { id: processingJobId },
        data: { status: 'COMPLETED', completedAt: new Date(), resultSummary: { analysedCount: 0 } },
      });
      return { analysedCount: 0 };
    }

    await prisma.discoveredContent.updateMany({
      where: { id: { in: contents.map((c) => c.id) } },
      data: { processingStatus: 'PROCESSING' },
    });

    const recentCorpus = await prisma.discoveredContent.findMany({
      where: { organisationId, deletedAt: null, id: { notIn: contentIds } },
      select: { id: true, text: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    let apiKey: string | undefined;
    if (org?.encryptedAiApiKey) {
      try {
        apiKey = decryptSecret(org.encryptedAiApiKey, config.encryptionKey);
      } catch {
        apiKey = undefined;
      }
    }

    const res = await fetch(`${config.aiServiceUrl}/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AI-Service-Key': config.aiServiceApiKey,
      },
      body: JSON.stringify({
        items: contents.map((c) => ({
          contentId: c.id,
          platform: c.platform,
          title: c.title,
          text: c.text,
          hashtags: c.hashtags,
          comments: c.comments.map((cm) => cm.text),
          commentItems: c.comments.map((cm) => ({ commentId: cm.id, externalId: cm.externalId, text: cm.text })),
          niche: c.task?.niche,
        })),
        existingCorpus: recentCorpus.map((c) => ({ contentId: c.id, text: c.text })),
        providerConfig: {
          provider: org?.aiProvider || 'local_nlp',
          model: org?.aiModel || 'sio-hybrid-nlp-v1',
          endpoint: org?.aiEndpoint || undefined,
          apiKey,
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`AI service HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }

    const aiResponse = (await res.json()) as {
      results: AIAnalyzeResponseItem[];
      duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }>;
    };

    const saved = await persistAIAnalysisRecords(
      prisma,
      organisationId,
      aiResponse.results,
      aiResponse.duplicatePairs
    );

    await prisma.processingJob.updateMany({
      where: { id: processingJobId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        resultSummary: {
          analysedCount: saved.length,
          duplicatesDetected: aiResponse.duplicatePairs.length,
        },
      },
    });

    return { analysedCount: saved.length };
  } catch (err) {
    const errMsg = safeErrorForDatabase(err);
    await Promise.allSettled([
      prisma.discoveredContent.updateMany({
        where: { id: { in: contentIds }, processingStatus: 'PROCESSING' },
        data: { processingStatus: 'FAILED' },
      }),
      prisma.processingJob.updateMany({
        where: { id: processingJobId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: errMsg,
        },
      }),
    ]);
    throw err;
  }
}

export async function processRetentionCleanup(prisma: PrismaClient) {
  const now = new Date();
  const expired = await prisma.discoveredContent.updateMany({
    where: {
      expiresAt: { lte: now },
      deletedAt: null,
    },
    data: {
      deletedAt: now,
      processingStatus: 'ARCHIVED',
    },
  });
  return { archivedCount: expired.count };
}
