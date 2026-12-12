import { Prisma, PrismaClient } from '@prisma/client';
import {
  AIAnalyzeResponseItem,
  QUEUE_NAMES,
  SocialPlatform,
  decryptSecret,
  persistAIAnalysisRecords,
  persistIngestedPosts,
  safeErrorForDatabase,
} from '@sio/shared';
import { Queue, UnrecoverableError } from 'bullmq';
import pino from 'pino';
import {
  AgentReachIntegrationError,
  defaultAgentReachCollector,
  defaultAgentReachHealthService,
} from './integrations/agent-reach';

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
  _config: { encryptionKey: string; profileRoot?: string },
  attemptsMade: number
) {
  const { processingJobId, organisationId, taskId } = data;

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
  const searchConfig = (task.searchConfig || {}) as { limit?: number; [key: string]: unknown };

  const allCreatedIds: string[] = [];
  const allAnalysisIds: string[] = [];
  let totalDuplicates = 0;
  let totalSkipped = 0;
  const platformErrors: Array<{
    platform: string;
    error: string;
    errorCode?: string;
    hint?: string;
    authRequired?: boolean;
  }> = [];
  const platformOutcomes: Array<Record<string, unknown>> = [];
  const platformWarnings: string[] = [];
  let successfulPlatforms = 0;

  for (const platform of task.platforms as SocialPlatform[]) {
    try {
      const knownPosts =
        platform === 'INSTAGRAM' || platform === 'REDDIT'
          ? await prisma.discoveredContent.findMany({
              where: { organisationId, taskId: task.id, platform, deletedAt: null },
              select: { externalId: true, postUrl: true },
              orderBy: { createdAt: 'desc' },
              take: 5,
            })
          : undefined;

      const collected = await defaultAgentReachCollector.collectForTask({
        platform,
        keywords,
        hashtags,
        niche: task.niche,
        searchConfig,
        limit: typeof searchConfig.limit === 'number' ? searchConfig.limit : 10,
        knownPosts,
      });

      if (collected.warnings.length > 0) {
        platformWarnings.push(...collected.warnings);
      }

      const persisted = await persistIngestedPosts(prisma, {
        organisationId,
        taskId: task.id,
        retentionDays: task.retentionDays,
        posts: collected.posts,
      });

      const commentsCollected = collected.posts.reduce((sum, p) => sum + p.comments.length, 0);

      await prisma.platformConnection.upsert({
        where: { organisationId_platform: { organisationId, platform } },
        update: {
          accessMode: 'agent_reach',
          status: 'CONNECTED',
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          collectionVerified: true,
          collectionStatus: collected.collectionStatus,
          capabilityStatus: collected.capabilityStatus,
          lastSyncedAt: new Date(),
          lastDiagnosticAt: new Date(),
          lastError: null,
          permissions: collected.resolvedActions,
          metadata: {
            source: 'agent_reach',
            channel: collected.channel,
            resolvedActions: collected.resolvedActions,
            commentsStatus: collected.commentsStatus,
            lastErrorCode: null,
          } as Prisma.InputJsonValue,
        },
        create: {
          organisationId,
          platform,
          accessMode: 'agent_reach',
          status: 'CONNECTED',
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          collectionVerified: true,
          collectionStatus: collected.collectionStatus,
          capabilityStatus: collected.capabilityStatus,
          lastSyncedAt: new Date(),
          lastDiagnosticAt: new Date(),
          permissions: collected.resolvedActions,
          metadata: {
            source: 'agent_reach',
            channel: collected.channel,
            resolvedActions: collected.resolvedActions,
            commentsStatus: collected.commentsStatus,
          } as Prisma.InputJsonValue,
        },
      });

      allCreatedIds.push(...persisted.createdIds);
      allAnalysisIds.push(...persisted.analysisIds);
      totalDuplicates += persisted.duplicateCount;
      totalSkipped += persisted.skippedCount;
      successfulPlatforms += 1;

      platformOutcomes.push({
        platform,
        channel: collected.channel,
        status: collected.commentsStatus === 'UNSUPPORTED' || collected.commentsStatus === 'PARTIAL' ? 'PARTIAL' : 'SUCCESS',
        postsCollected: collected.posts.length,
        createdCount: persisted.createdIds.length,
        commentsCollected,
        commentsStatus: collected.commentsStatus,
        capabilityStatus: collected.capabilityStatus,
        resolvedActions: collected.resolvedActions,
        discoveredHandles: collected.discoveredHandles,
        warnings: collected.warnings,
      });
    } catch (err) {
      const arErr = err instanceof AgentReachIntegrationError ? err : null;
      const rawError = err instanceof Error ? err.message : String(err);
      const formattedMessage = arErr?.hint ? `${rawError} — ${arErr.hint}` : rawError;
      const errMsg = safeErrorForDatabase(formattedMessage);
      const authRequired = Boolean(arErr?.authRequired);
      const errorCode = arErr?.code || 'UPSTREAM_BROKEN';

      platformErrors.push({
        platform,
        error: errMsg,
        errorCode,
        hint: arErr?.hint || undefined,
        authRequired,
      });

      platformOutcomes.push({
        platform,
        channel: arErr?.channel || platform.toLowerCase(),
        status: errorCode === 'UNSUPPORTED_OPERATION' ? 'UNSUPPORTED' : 'FAILED',
        postsCollected: 0,
        commentsCollected: 0,
        errorCode,
        errorMessage: errMsg,
        hint: arErr?.hint || undefined,
      });

      logger.warn(
        { platform, taskId, errorCode, errMsg: rawError, authRequired },
        'Agent Reach ingestion failed'
      );

      try {
        await prisma.platformConnection.updateMany({
          where: { organisationId, platform },
          data: {
            accessMode: 'agent_reach',
            status:
              errorCode === 'NEED_SETUP' || errorCode === 'CLI_NOT_FOUND'
                ? 'DISCONNECTED'
                : 'ERROR',
            loginStatus: arErr?.loginStatus || 'DISCONNECTED',
            sessionStatus: arErr?.sessionStatus || 'ERROR',
            collectionVerified: false,
            collectionStatus: arErr?.collectionStatus || 'RESTRICTED_BY_PLATFORM',
            capabilityStatus: arErr?.capabilityStatus || 'UPSTREAM_ERROR',
            lastDiagnosticAt: new Date(),
            lastError: errMsg,
            metadata: {
              source: 'agent_reach',
              lastErrorCode: errorCode,
              rawErrorCode: arErr?.rawCode || null,
              hint: arErr?.hint || null,
            } as Prisma.InputJsonValue,
          },
        });
      } catch (recordError) {
        logger.error(
          { platform, taskId, error: safeErrorForDatabase(recordError) },
          'Could not persist Agent Reach platform diagnostic error; continuing'
        );
      }
    }
  }

  const allUnsupported =
    platformErrors.length > 0 &&
    successfulPlatforms === 0 &&
    platformErrors.every((e) => e.errorCode === 'UNSUPPORTED_OPERATION');
  const lastRunCapabilityStatus = allUnsupported
    ? 'UNSUPPORTED'
    : successfulPlatforms === 0 && platformErrors.length > 0
      ? 'BLOCKED'
      : platformErrors.length > 0 ||
          platformOutcomes.some((o) => o.status === 'PARTIAL') ||
          platformWarnings.length > 0
        ? 'PARTIAL'
        : 'COMPLETE';

  await prisma.monitoringTask.update({
    where: { id: task.id },
    data: {
      lastRunAt: new Date(),
      nextRunAt: task.isActive
        ? new Date(Date.now() + task.frequencyMinutes * 60 * 1000)
        : null,
      lastRunCapabilityStatus,
      lastRunDiagnostics: {
        source: 'agent_reach',
        collectedAt: new Date().toISOString(),
        platformOutcomes,
        platformErrors,
        platformWarnings,
      } as Prisma.InputJsonValue,
    },
  });

  if (successfulPlatforms === 0 && platformErrors.length > 0) {
    const combined = safeErrorForDatabase(
      platformErrors.map((e) => `${e.platform} [${e.errorCode || 'ERROR'}]: ${e.error}`).join(' | ')
    );
    const nonRetryable = platformErrors.every(
      (e) =>
        e.authRequired ||
        e.errorCode === 'UNSUPPORTED_OPERATION' ||
        e.errorCode === 'NEED_SETUP' ||
        e.errorCode === 'CLI_NOT_FOUND' ||
        e.errorCode === 'BAD_INPUT'
    );

    await prisma.processingJob.updateMany({
      where: { id: processingJobId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage: combined,
        resultSummary: {
          source: 'agent_reach',
          platformErrors,
          platformWarnings,
          platformOutcomes,
          createdCount: 0,
        } as Prisma.InputJsonValue,
      },
    });

    if (nonRetryable) {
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
    const queued = await aiQueue.add(
      QUEUE_NAMES.AI_ANALYSIS,
      {
        processingJobId: aiDbJob.id,
        organisationId,
        contentIds: allAnalysisIds,
      } satisfies AIJobData,
      { jobId: `ai-${aiDbJob.id}` }
    );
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
        source: 'agent_reach',
        createdCount: allCreatedIds.length,
        analysisQueuedCount: allAnalysisIds.length,
        duplicateCount: totalDuplicates,
        skippedCount: totalSkipped,
        successfulPlatforms,
        platformErrors,
        platformWarnings,
        platformOutcomes,
        queuedAiJobId: aiJobId,
      } as Prisma.InputJsonValue,
    },
  });

  return {
    createdCount: allCreatedIds.length,
    duplicateCount: totalDuplicates,
    platformErrors,
    platformOutcomes,
  };
}

export async function processSessionHealthJob(
  prisma: PrismaClient,
  _config: { encryptionKey: string; profileRoot?: string },
  organisationId?: string
) {
  const organisations = organisationId
    ? [{ id: organisationId }]
    : await prisma.organisation.findMany({
        where: { deletedAt: null },
        select: { id: true },
      });

  if (organisations.length === 0) {
    return { checked: 0, expiredOrBlocked: 0, organisationsChecked: 0 };
  }

  let totalChecked = 0;
  let totalAuthOrBlocked = 0;
  let lastSummary = null;

  for (const org of organisations) {
    const summary = await defaultAgentReachHealthService.syncOrganisationConnections(
      prisma,
      org.id,
      { runLiveCheck: false }
    );
    lastSummary = summary;
    totalChecked += summary.channels.length;
    totalAuthOrBlocked += summary.channels.filter(
      (c) =>
        c.capabilityStatus === 'AUTHENTICATION_REQUIRED' ||
        c.capabilityStatus === 'UPSTREAM_ERROR'
    ).length;
  }

  return {
    checked: totalChecked,
    expiredOrBlocked: totalAuthOrBlocked,
    organisationsChecked: organisations.length,
    agentReachInstalled: lastSummary?.installed ?? false,
    agentReachVersion: lastSummary?.version ?? null,
  };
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
