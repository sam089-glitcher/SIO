import { Prisma } from '@prisma/client';
import { Router } from 'express';
import {
  CreateTaskSchema,
  SocialPlatform,
  UpdateTaskSchema,
  assessTaskPlatformCapability,
} from '@sio/shared';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';
import { checkRedisHealth, getIngestionQueue } from '../services/queue';

export const tasksRouter = Router();

async function enqueueTaskRun(organisationId: string, taskId: string, userId?: string) {
  const inFlight = await prisma.processingJob.findFirst({
    where: {
      organisationId,
      taskId,
      jobType: 'INGESTION',
      status: { in: ['QUEUED', 'ACTIVE', 'RETRYING'] },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (inFlight) {
    return { job: inFlight, queued: true, deduplicated: true };
  }

  const jobRecord = await prisma.processingJob.create({
    data: {
      organisationId,
      taskId,
      jobType: 'INGESTION',
      status: 'QUEUED',
      payload: { taskId, triggeredBy: userId || 'system' },
    },
  });

  const redisOk = await checkRedisHealth();
  if (!redisOk) {
    await prisma.processingJob.update({
      where: { id: jobRecord.id },
      data: {
        status: 'FAILED',
        errorMessage: 'Redis queue broker is unreachable. Start Redis and workers to execute jobs.',
      },
    });
    return { job: { ...jobRecord, status: 'FAILED' }, queued: false };
  }

  const bullJob = await getIngestionQueue().add(
    'run-monitoring-task',
    {
      processingJobId: jobRecord.id,
      organisationId,
      taskId,
    },
    {
      jobId: `ingestion-${jobRecord.id}`,
    }
  );

  const updated = await prisma.processingJob.update({
    where: { id: jobRecord.id },
    data: { bullJobId: String(bullJob.id) },
  });

  return { job: updated, queued: true, deduplicated: false };
}

function evaluateTaskAssessments(params: {
  platforms: SocialPlatform[];
  keywords: string[];
  hashtags: string[];
  searchConfig?: unknown;
}) {
  const assessments = params.platforms.map((platform) =>
    assessTaskPlatformCapability({
      platform,
      keywords: params.keywords,
      hashtags: params.hashtags,
      searchConfig: params.searchConfig,
    })
  );
  const warnings = assessments.flatMap((a) => a.warnings);
  return { assessments, warnings };
}

tasksRouter.post(
  '/',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const body = CreateTaskSchema.parse(sanitizeDeep(req.body));
    const orgId = req.auth!.organisationId;

    const { assessments, warnings } = evaluateTaskAssessments({
      platforms: body.platforms as SocialPlatform[],
      keywords: body.keywords,
      hashtags: body.hashtags,
      searchConfig: body.searchConfig,
    });
    if (assessments.every((a) => !a.executable)) {
      throw new AppError(
        assessments.map((a) => `${a.platform}: ${a.blockingReason || 'Unsupported'}`).join(' | '),
        422,
        'UNSUPPORTED_TASK_CONFIGURATION'
      );
    }

    const nextRunAt = body.isActive
      ? new Date(Date.now() + body.frequencyMinutes * 60 * 1000)
      : null;

    const task = await prisma.monitoringTask.create({
      data: {
        organisationId: orgId,
        createdById: req.auth!.userId,
        name: body.name,
        niche: body.niche,
        platforms: body.platforms,
        frequencyMinutes: body.frequencyMinutes,
        dateFrom: body.dateFrom ? new Date(body.dateFrom) : null,
        dateTo: body.dateTo ? new Date(body.dateTo) : null,
        retentionDays: body.retentionDays,
        searchConfig: body.searchConfig ? (body.searchConfig as Prisma.InputJsonValue) : undefined,
        isActive: body.isActive,
        nextRunAt,
        keywords: {
          create: [
            ...body.keywords.map((term) => ({ term, kind: 'keyword' })),
            ...body.hashtags.map((term) => ({
              term: term.startsWith('#') ? term : `#${term}`,
              kind: 'hashtag',
            })),
            ...body.topics.map((term) => ({ term, kind: 'topic' })),
          ],
        },
      },
      include: { keywords: true },
    });

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'TASK_CREATE',
      resourceType: 'MonitoringTask',
      resourceId: task.id,
      details: { name: task.name, platforms: task.platforms },
      ip: req.ip,
    });

    let initialRun = null;
    if (task.isActive) {
      initialRun = await enqueueTaskRun(orgId, task.id, req.auth!.userId);
    }

    return res.status(201).json({ task, initialRun, capabilityAssessments: assessments, warnings });
  })
);

tasksRouter.get(
  '/',
  authenticate,
  requirePermission('task:read'),
  asyncHandler(async (req, res) => {
    const tasks = await prisma.monitoringTask.findMany({
      where: { organisationId: req.auth!.organisationId, deletedAt: null },
      include: {
        keywords: true,
        _count: { select: { discoveredContents: true, processingJobs: true } },
        processingJobs: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const enriched = tasks.map((t) => {
      const kws = t.keywords.filter((k) => k.kind === 'keyword').map((k) => k.term);
      const hts = t.keywords.filter((k) => k.kind === 'hashtag').map((k) => k.term);
      const { assessments, warnings } = evaluateTaskAssessments({
        platforms: t.platforms as SocialPlatform[],
        keywords: kws,
        hashtags: hts,
        searchConfig: t.searchConfig,
      });
      return { ...t, capabilityAssessments: assessments, warnings };
    });

    return res.json({ tasks: enriched });
  })
);

tasksRouter.get(
  '/hashtag-suggestions',
  authenticate,
  requirePermission('task:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    const niche = typeof req.query.niche === 'string' ? req.query.niche.trim() : '';
    const keywordsRaw = typeof req.query.keywords === 'string' ? req.query.keywords : '';
    const keywords = keywordsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const [recentContent, existingTaskTags, orgTopics] = await Promise.all([
      prisma.discoveredContent.findMany({
        where: { organisationId: orgId, deletedAt: null },
        select: { hashtags: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.taskKeyword.findMany({
        where: { kind: 'hashtag', task: { organisationId: orgId, deletedAt: null } },
        select: { term: true },
        take: 50,
      }),
      prisma.topic.findMany({
        where: { organisationId: orgId },
        select: { name: true, mentionCount: true },
        orderBy: { mentionCount: 'desc' },
        take: 20,
      }),
    ]);

    const seen = new Map<string, { tag: string; source: 'discovered' | 'topic' | 'keyword' }>();
    const addSuggestion = (raw: string, source: 'discovered' | 'topic' | 'keyword') => {
      const cleaned = raw.trim().replace(/^#+/, '').replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
      if (cleaned.length < 3 || cleaned.length > 40) return;
      const tag = `#${cleaned}`;
      if (!seen.has(tag)) {
        seen.set(tag, { tag, source });
      }
    };

    // 1. Real hashtags from discovered posts & existing monitoring tasks
    for (const row of recentContent) {
      for (const h of row.hashtags) addSuggestion(h, 'discovered');
    }
    for (const row of existingTaskTags) {
      addSuggestion(row.term, 'discovered');
    }

    // 2. Topics identified in PostgreSQL
    for (const t of orgTopics) {
      addSuggestion(t.name, 'topic');
    }

    // 3. Derived from the user's current keywords & niche input
    for (const kw of keywords) {
      addSuggestion(kw, 'keyword');
      for (const word of kw.split(/\s+/)) {
        if (word.length >= 4) addSuggestion(word, 'keyword');
      }
    }
    if (niche) {
      for (const part of niche.split(/[,&/]+/)) {
        addSuggestion(part, 'keyword');
      }
    }

    return res.json({ suggestions: Array.from(seen.values()).slice(0, 24) });
  })
);

tasksRouter.get(
  '/:id',
  authenticate,
  requirePermission('task:read'),
  asyncHandler(async (req, res) => {
    const task = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
      include: {
        keywords: true,
        processingJobs: { orderBy: { createdAt: 'desc' }, take: 25 },
        _count: { select: { discoveredContents: true } },
      },
    });
    if (!task) {
      throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');
    }
    return res.json({ task });
  })
);

tasksRouter.put(
  '/:id',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');
    }

    const body = UpdateTaskSchema.parse(sanitizeDeep(req.body));

    const updated = await prisma.$transaction(async (tx) => {
      if (body.keywords || body.hashtags || body.topics) {
        await tx.taskKeyword.deleteMany({ where: { taskId: existing.id } });
        const rows = [
          ...(body.keywords || []).map((term) => ({ taskId: existing.id, term, kind: 'keyword' })),
          ...(body.hashtags || []).map((term) => ({
            taskId: existing.id,
            term: term.startsWith('#') ? term : `#${term}`,
            kind: 'hashtag',
          })),
          ...(body.topics || []).map((term) => ({ taskId: existing.id, term, kind: 'topic' })),
        ];
        if (rows.length > 0) {
          await tx.taskKeyword.createMany({ data: rows, skipDuplicates: true });
        }
      }

      return tx.monitoringTask.update({
        where: { id: existing.id },
        data: {
          name: body.name,
          niche: body.niche,
          platforms: body.platforms,
          frequencyMinutes: body.frequencyMinutes,
          dateFrom: body.dateFrom !== undefined ? (body.dateFrom ? new Date(body.dateFrom) : null) : undefined,
          dateTo: body.dateTo !== undefined ? (body.dateTo ? new Date(body.dateTo) : null) : undefined,
          retentionDays: body.retentionDays,
          searchConfig: body.searchConfig ? (body.searchConfig as Prisma.InputJsonValue) : undefined,
          isActive: body.isActive,
        },
        include: { keywords: true },
      });
    });

    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'TASK_UPDATE',
      resourceType: 'MonitoringTask',
      resourceId: existing.id,
      ip: req.ip,
    });

    return res.json({ task: updated });
  })
);

tasksRouter.patch(
  '/:id/pause',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
    });
    if (!existing) throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');

    const task = await prisma.monitoringTask.update({
      where: { id: existing.id },
      data: { isActive: false, nextRunAt: null },
    });
    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'TASK_PAUSE',
      resourceType: 'MonitoringTask',
      resourceId: task.id,
      ip: req.ip,
    });
    return res.json({ task });
  })
);

tasksRouter.patch(
  '/:id/resume',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
    });
    if (!existing) throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');

    const task = await prisma.monitoringTask.update({
      where: { id: existing.id },
      data: {
        isActive: true,
        nextRunAt: new Date(Date.now() + existing.frequencyMinutes * 60 * 1000),
      },
    });
    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'TASK_RESUME',
      resourceType: 'MonitoringTask',
      resourceId: task.id,
      ip: req.ip,
    });
    return res.json({ task });
  })
);

tasksRouter.post(
  '/:id/run',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
    });
    if (!existing) throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');

    const runResult = await enqueueTaskRun(req.auth!.organisationId, existing.id, req.auth!.userId);
    return res.status(runResult.queued ? 202 : 503).json(runResult);
  })
);

tasksRouter.get(
  '/:id/history',
  authenticate,
  requirePermission('task:read'),
  asyncHandler(async (req, res) => {
    const jobs = await prisma.processingJob.findMany({
      where: { taskId: String(req.params.id), organisationId: req.auth!.organisationId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return res.json({ history: jobs });
  })
);

tasksRouter.delete(
  '/:id',
  authenticate,
  requirePermission('task:write'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.monitoringTask.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
    });
    if (!existing) throw new AppError('Monitoring task not found.', 404, 'NOT_FOUND');

    await prisma.monitoringTask.update({
      where: { id: existing.id },
      data: { deletedAt: new Date(), isActive: false, nextRunAt: null },
    });

    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'TASK_DELETE',
      resourceType: 'MonitoringTask',
      resourceId: existing.id,
      ip: req.ip,
    });

    return res.json({ ok: true });
  })
);
