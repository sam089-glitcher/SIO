import { Prisma, ProcessingStatus, SocialPlatform } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';

export const contentRouter = Router();

function buildContentWhere(orgId: string, query: Record<string, unknown>): Prisma.DiscoveredContentWhereInput {
  const where: Prisma.DiscoveredContentWhereInput = {
    organisationId: orgId,
    deletedAt: null,
  };

  if (typeof query.platform === 'string' && query.platform !== 'ALL') {
    const p = query.platform.toUpperCase();
    if (p === 'INSTAGRAM' || p === 'REDDIT' || p === 'LINKEDIN' || p === 'X') {
      where.platform = p as SocialPlatform;
    }
  }

  if (typeof query.status === 'string' && query.status !== 'ALL') {
    const s = query.status.toUpperCase();
    if (['PENDING', 'QUEUED', 'PROCESSING', 'ANALYSED', 'FAILED', 'ARCHIVED'].includes(s)) {
      where.processingStatus = s as ProcessingStatus;
    }
  }

  if (typeof query.taskId === 'string' && query.taskId) {
    where.taskId = query.taskId;
  }

  if (typeof query.topic === 'string' && query.topic) {
    where.aiAnalysis = {
      primaryTopic: {
        name: { contains: query.topic, mode: 'insensitive' },
      },
    };
  }

  if (typeof query.q === 'string' && query.q.trim()) {
    const q = query.q.trim();
    where.OR = [
      { text: { contains: q, mode: 'insensitive' } },
      { title: { contains: q, mode: 'insensitive' } },
      { communityOrChannel: { contains: q, mode: 'insensitive' } },
      { hashtags: { has: q.toLowerCase().startsWith('#') ? q.toLowerCase() : `#${q.toLowerCase()}` } },
    ];
  }

  if (typeof query.dateFrom === 'string' && query.dateFrom) {
    where.publishedAt = { ...(where.publishedAt as Prisma.DateTimeFilter), gte: new Date(query.dateFrom) };
  }
  if (typeof query.dateTo === 'string' && query.dateTo) {
    where.publishedAt = { ...(where.publishedAt as Prisma.DateTimeFilter), lte: new Date(query.dateTo) };
  }

  if (typeof query.minEngagement === 'string' && !Number.isNaN(Number(query.minEngagement))) {
    where.metadata = {
      engagementScore: { gte: Number(query.minEngagement) },
    };
  }

  return where;
}

contentRouter.get(
  '/',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const where = buildContentWhere(req.auth!.organisationId, req.query as Record<string, unknown>);

    const [items, total] = await Promise.all([
      prisma.discoveredContent.findMany({
        where,
        include: {
          metadata: true,
          task: { select: { id: true, name: true, niche: true } },
          aiAnalysis: {
            include: { primaryTopic: true },
          },
          reviewQueue: {
            select: { id: true, status: true, priority: true, safetyEscalation: true },
          },
          _count: { select: { comments: true } },
        },
        orderBy: { publishedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.discoveredContent.count({ where }),
    ]);

    return res.json({
      items,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  })
);

contentRouter.get(
  '/search',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    const where = buildContentWhere(req.auth!.organisationId, req.query as Record<string, unknown>);
    const items = await prisma.discoveredContent.findMany({
      where,
      include: {
        metadata: true,
        task: { select: { id: true, name: true } },
        aiAnalysis: { include: { primaryTopic: true } },
        reviewQueue: { select: { id: true, status: true, priority: true } },
      },
      orderBy: { publishedAt: 'desc' },
      take: limit,
    });
    return res.json({ items, total: items.length });
  })
);

contentRouter.get(
  '/:id',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const item = await prisma.discoveredContent.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
      include: {
        metadata: true,
        comments: {
          orderBy: { publishedAt: 'asc' },
          include: { leadSignal: { select: { id: true, leadIntent: true, leadScore: true, status: true } } },
        },
        task: { select: { id: true, name: true, niche: true } },
        aiAnalysis: { include: { primaryTopic: true } },
        reviewQueue: {
          include: {
            decisions: {
              include: { reviewer: { select: { id: true, fullName: true, email: true } } },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
      },
    });
    if (!item) {
      throw new AppError('Content record not found.', 404, 'NOT_FOUND');
    }
    return res.json({ item });
  })
);
