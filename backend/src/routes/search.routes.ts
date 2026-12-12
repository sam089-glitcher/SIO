import { Prisma, SentimentLabel, SocialPlatform } from '@prisma/client';
import { UniversalSearchRequestSchema } from '@sio/shared';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { prisma } from '../db/prisma';
import { authenticate, optionalAuthenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';
import {
  executeUniversalSearch,
  getUniversalSearchProvidersStatus,
} from '../services/search';

export const searchRouter = Router();

const universalSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

function isUuid(val: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

async function loadAuthorizedSearchRun(searchId: string, organisationId?: string) {
  if (!isUuid(searchId)) {
    throw new AppError('Search run not found.', 404, 'NOT_FOUND');
  }
  const run = await prisma.universalSearchRun.findUnique({
    where: { id: searchId },
    include: { platformReports: { orderBy: { platform: 'asc' } } },
  });
  if (!run) {
    throw new AppError('Search run not found.', 404, 'NOT_FOUND');
  }
  // Enforce strict tenant isolation for org-owned searches
  if (run.organisationId && run.organisationId !== organisationId) {
    throw new AppError('Search run not found.', 404, 'NOT_FOUND');
  }
  return run;
}

searchRouter.get(
  '/providers/status',
  optionalAuthenticate,
  asyncHandler(async (_req, res) => {
    const status = await getUniversalSearchProvidersStatus();
    return res.json(status);
  })
);

searchRouter.get(
  '/history',
  authenticate,
  requirePermission('content:read'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(30, Math.max(1, Number(req.query.limit || 15)));
    const runs = await prisma.universalSearchRun.findMany({
      where: { organisationId: req.auth!.organisationId },
      select: {
        id: true,
        rawQuery: true,
        normalizedQuery: true,
        mode: true,
        platforms: true,
        status: true,
        totalResults: true,
        uniqueAuthors: true,
        executionTimeMs: true,
        createdAt: true,
        platformReports: {
          select: {
            platform: true,
            availability: true,
            resultCount: true,
          },
          orderBy: { platform: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return res.json({ searches: runs });
  })
);

searchRouter.post(
  '/universal',
  universalSearchLimiter,
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const parsed = UniversalSearchRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError(
        parsed.error.issues[0]?.message || 'Invalid search request payload.',
        400,
        'VALIDATION_ERROR'
      );
    }

    const body = sanitizeDeep(parsed.data);
    const savedRun = await executeUniversalSearch(prisma, {
      rawQuery: body.query,
      mode: body.mode,
      platforms: body.platforms,
      filters: body.filters,
      organisationId: req.auth?.organisationId || null,
      createdById: req.auth?.userId || null,
    });

    if (req.auth) {
      await recordAuditLog({
        organisationId: req.auth.organisationId,
        userId: req.auth.userId,
        action: 'UNIVERSAL_SEARCH_EXECUTED',
        resourceType: 'UniversalSearchRun',
        resourceId: savedRun.id,
        details: {
          query: savedRun.rawQuery,
          mode: savedRun.mode,
          platforms: savedRun.platforms,
          totalResults: savedRun.totalResults,
          status: savedRun.status,
        },
        ip: req.ip,
      });
    }

    return res.status(200).json({
      search: {
        id: savedRun.id,
        rawQuery: savedRun.rawQuery,
        normalizedQuery: savedRun.normalizedQuery,
        mode: savedRun.mode,
        platforms: savedRun.platforms,
        status: savedRun.status,
        totalResults: savedRun.totalResults,
        uniqueAuthors: savedRun.uniqueAuthors,
        authorsObservedCount: savedRun.authorsObservedCount,
        executionTimeMs: savedRun.executionTimeMs,
        createdAt: savedRun.createdAt,
        completedAt: savedRun.completedAt,
      },
      platformReports: savedRun.platformReports,
      insightsReport: savedRun.insightsReport,
      results: savedRun.results,
    });
  })
);

searchRouter.get(
  '/:searchId',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const run = await loadAuthorizedSearchRun(
      String(req.params.searchId),
      req.auth?.organisationId
    );
    return res.json({
      search: {
        id: run.id,
        rawQuery: run.rawQuery,
        normalizedQuery: run.normalizedQuery,
        mode: run.mode,
        platforms: run.platforms,
        filters: run.filters,
        status: run.status,
        totalResults: run.totalResults,
        uniqueAuthors: run.uniqueAuthors,
        authorsObservedCount: run.authorsObservedCount,
        executionTimeMs: run.executionTimeMs,
        createdAt: run.createdAt,
        completedAt: run.completedAt,
      },
      platformReports: run.platformReports,
      insightsReport: run.insightsReport,
    });
  })
);

searchRouter.get(
  '/:searchId/results',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const run = await loadAuthorizedSearchRun(
      String(req.params.searchId),
      req.auth?.organisationId
    );

    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const where: Prisma.UniversalSearchResultWhereInput = { searchRunId: run.id };

    if (typeof req.query.platform === 'string' && req.query.platform !== 'ALL') {
      const p = req.query.platform.toUpperCase();
      if (p === 'INSTAGRAM' || p === 'REDDIT' || p === 'LINKEDIN' || p === 'X') {
        where.platform = p as SocialPlatform;
      }
    }

    if (typeof req.query.sentiment === 'string' && req.query.sentiment !== 'ALL') {
      const s = req.query.sentiment.toUpperCase();
      if (['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED'].includes(s)) {
        where.sentiment = s as SentimentLabel;
      }
    }

    if (typeof req.query.language === 'string' && req.query.language !== 'ALL' && req.query.language.trim()) {
      where.language = req.query.language.trim().toLowerCase();
    }

    if (typeof req.query.hashtag === 'string' && req.query.hashtag.trim()) {
      const tag = req.query.hashtag.trim().toLowerCase();
      const normalizedTag = tag.startsWith('#') ? tag : `#${tag}`;
      where.OR = [
        { hashtags: { has: normalizedTag } },
        { text: { contains: normalizedTag, mode: 'insensitive' } },
      ];
    }

    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const qStr = req.query.q.trim();
      const textFilter: Prisma.UniversalSearchResultWhereInput[] = [
        { text: { contains: qStr, mode: 'insensitive' } },
        { title: { contains: qStr, mode: 'insensitive' } },
        { authorName: { contains: qStr, mode: 'insensitive' } },
        { authorHandle: { contains: qStr, mode: 'insensitive' } },
        { communityOrChannel: { contains: qStr, mode: 'insensitive' } },
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: textFilter }];
        delete where.OR;
      } else {
        where.OR = textFilter;
      }
    }

    if (typeof req.query.dateFrom === 'string' && req.query.dateFrom) {
      const d = new Date(req.query.dateFrom);
      if (Number.isFinite(d.getTime())) {
        where.publishedAt = { ...(where.publishedAt as Prisma.DateTimeNullableFilter), gte: d };
      }
    }
    if (typeof req.query.dateTo === 'string' && req.query.dateTo) {
      const d = new Date(req.query.dateTo);
      if (Number.isFinite(d.getTime())) {
        where.publishedAt = { ...(where.publishedAt as Prisma.DateTimeNullableFilter), lte: d };
      }
    }

    if (req.query.hideDuplicates === 'true') {
      where.isDuplicate = false;
    }

    const sortParam = String(req.query.sort || 'relevance').toLowerCase();
    const orderBy: Prisma.UniversalSearchResultOrderByWithRelationInput[] =
      sortParam === 'recent'
        ? [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { relevanceScore: 'desc' }]
        : sortParam === 'popularity'
        ? [{ engagementScore: 'desc' }, { relevanceScore: 'desc' }]
        : [{ relevanceScore: 'desc' }, { engagementScore: 'desc' }];

    const [items, total] = await Promise.all([
      prisma.universalSearchResult.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.universalSearchResult.count({ where }),
    ]);

    return res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        hasMore: page * limit < total,
      },
    });
  })
);

searchRouter.get(
  '/:searchId/insights',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const run = await loadAuthorizedSearchRun(
      String(req.params.searchId),
      req.auth?.organisationId
    );
    return res.json({
      searchId: run.id,
      rawQuery: run.rawQuery,
      normalizedQuery: run.normalizedQuery,
      mode: run.mode,
      status: run.status,
      totalResults: run.totalResults,
      uniqueAuthors: run.uniqueAuthors,
      authorsObservedCount: run.authorsObservedCount,
      executionTimeMs: run.executionTimeMs,
      createdAt: run.createdAt,
      platformReports: run.platformReports,
      insightsReport: run.insightsReport,
    });
  })
);
