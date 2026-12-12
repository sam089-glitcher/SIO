import { Router } from 'express';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';

export const analyticsRouter = Router();

analyticsRouter.get(
  '/overview',
  authenticate,
  requirePermission('analytics:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [
      totalDiscoveredPosts,
      connectedPlatforms,
      activeMonitoringTasks,
      processingJobsCount,
      topicsIdentified,
      pendingHumanReviews,
      weeklyDiscovered,
      platformStatsRaw,
      recentJobs,
      recentAuditLogs,
    ] = await Promise.all([
      prisma.discoveredContent.count({ where: { organisationId: orgId, deletedAt: null } }),
      prisma.platformConnection.count({
        where: {
          organisationId: orgId,
          loginStatus: 'LOGGED_IN',
          sessionStatus: 'ACTIVE',
          deletedAt: null,
        },
      }),
      prisma.monitoringTask.count({
        where: { organisationId: orgId, isActive: true, deletedAt: null },
      }),
      prisma.processingJob.count({
        where: { organisationId: orgId, status: { in: ['QUEUED', 'ACTIVE', 'RETRYING'] } },
      }),
      prisma.topic.count({ where: { organisationId: orgId } }),
      prisma.reviewQueue.count({
        where: {
          organisationId: orgId,
          status: { in: ['PENDING', 'IN_REVIEW', 'FLAGGED', 'ESCALATED'] },
        },
      }),
      prisma.discoveredContent.findMany({
        where: {
          organisationId: orgId,
          deletedAt: null,
          createdAt: { gte: sevenDaysAgo },
        },
        select: { createdAt: true, platform: true },
      }),
      prisma.discoveredContent.groupBy({
        by: ['platform'],
        where: { organisationId: orgId, deletedAt: null },
        _count: { _all: true },
      }),
      prisma.processingJob.findMany({
        where: { organisationId: orgId },
        include: { task: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      prisma.auditLog.findMany({
        where: { organisationId: orgId },
        include: { user: { select: { fullName: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    const dailyMap = new Map<string, number>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      dailyMap.set(d.toISOString().slice(0, 10), 0);
    }
    for (const row of weeklyDiscovered) {
      const key = row.createdAt.toISOString().slice(0, 10);
      if (dailyMap.has(key)) {
        dailyMap.set(key, (dailyMap.get(key) || 0) + 1);
      }
    }

    return res.json({
      kpis: {
        totalDiscoveredPosts,
        connectedPlatforms,
        activeMonitoringTasks,
        processingJobs: processingJobsCount,
        topicsIdentified,
        pendingHumanReviews,
        weeklyDiscoveredTotal: weeklyDiscovered.length,
      },
      weeklyActivity: Array.from(dailyMap.entries()).map(([date, count]) => ({ date, count })),
      platformStats: platformStatsRaw.map((row) => ({
        platform: row.platform,
        count: row._count._all,
      })),
      recentJobs,
      recentAuditLogs,
    });
  })
);

analyticsRouter.get(
  '/platforms',
  authenticate,
  requirePermission('analytics:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    const contents = await prisma.discoveredContent.findMany({
      where: { organisationId: orgId, deletedAt: null },
      select: {
        platform: true,
        processingStatus: true,
        metadata: {
          select: {
            likeCount: true,
            commentCount: true,
            shareCount: true,
            viewCount: true,
            engagementScore: true,
            sourceProvider: true,
            commentsExtractionStatus: true,
          },
        },
        _count: { select: { comments: true } },
      },
    });

    const summary = new Map<
      string,
      {
        platform: string;
        posts: number;
        analysed: number;
        totalLikes: number;
        totalComments: number;
        scrapedComments: number;
        agentReachPosts: number;
        avgEngagementScore: number;
        commentsBreakdown: Record<string, number>;
      }
    >();

    for (const c of contents) {
      const entry = summary.get(c.platform) || {
        platform: c.platform,
        posts: 0,
        analysed: 0,
        totalLikes: 0,
        totalComments: 0,
        scrapedComments: 0,
        agentReachPosts: 0,
        avgEngagementScore: 0,
        commentsBreakdown: {},
      };
      entry.posts += 1;
      if (c.processingStatus === 'ANALYSED') entry.analysed += 1;
      entry.totalLikes += c.metadata?.likeCount || 0;
      entry.totalComments += c.metadata?.commentCount || 0;
      entry.scrapedComments += c._count.comments;
      if (c.metadata?.sourceProvider === 'agent_reach') entry.agentReachPosts += 1;
      const cStatus = c.metadata?.commentsExtractionStatus || 'UNKNOWN';
      entry.commentsBreakdown[cStatus] = (entry.commentsBreakdown[cStatus] || 0) + 1;
      entry.avgEngagementScore += c.metadata?.engagementScore || 0;
      summary.set(c.platform, entry);
    }

    const platforms = Array.from(summary.values()).map((s) => ({
      ...s,
      avgEngagementScore: s.posts > 0 ? Number((s.avgEngagementScore / s.posts).toFixed(2)) : 0,
    }));

    return res.json({ platforms });
  })
);

analyticsRouter.get(
  '/topics',
  authenticate,
  requirePermission('analytics:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;

    const [topics, campaigns, reviewStatsRaw, dailyContent] = await Promise.all([
      prisma.topic.findMany({
        where: { organisationId: orgId },
        orderBy: { mentionCount: 'desc' },
        take: 15,
      }),
      prisma.campaign.findMany({
        where: { organisationId: orgId, deletedAt: null },
        include: {
          landingPage: { select: { slug: true, visitCount: true, isPublished: true } },
          _count: {
            select: {
              consentRecords: { where: { withdrawnAt: null, erasedAt: null } },
            },
          },
        },
      }),
      prisma.reviewQueue.groupBy({
        by: ['status'],
        where: { organisationId: orgId },
        _count: { _all: true },
      }),
      prisma.discoveredContent.findMany({
        where: {
          organisationId: orgId,
          deletedAt: null,
          publishedAt: { gte: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) },
        },
        select: {
          publishedAt: true,
          metadata: { select: { engagementScore: true } },
        },
        orderBy: { publishedAt: 'asc' },
      }),
    ]);

    const trendMap = new Map<string, { date: string; discoveries: number; totalEngagement: number }>();
    for (const row of dailyContent) {
      const date = row.publishedAt.toISOString().slice(0, 10);
      const cur = trendMap.get(date) || { date, discoveries: 0, totalEngagement: 0 };
      cur.discoveries += 1;
      cur.totalEngagement += row.metadata?.engagementScore || 0;
      trendMap.set(date, cur);
    }

    const dailyTrends = Array.from(trendMap.values()).map((d) => ({
      date: d.date,
      discoveries: d.discoveries,
      avgEngagement: Number((d.totalEngagement / d.discoveries).toFixed(2)),
    }));

    return res.json({
      topicDistribution: topics,
      dailyTrends,
      campaignPerformance: campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        visits: c.landingPage?.visitCount || 0,
        voluntaryRegistrations: c._count.consentRecords,
      })),
      reviewPerformance: reviewStatsRaw.map((r) => ({
        status: r.status,
        count: r._count._all,
      })),
    });
  })
);

analyticsRouter.get(
  '/export',
  authenticate,
  requirePermission('analytics:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    const [platformStats, topics, reviewStats] = await Promise.all([
      prisma.discoveredContent.groupBy({
        by: ['platform'],
        where: { organisationId: orgId, deletedAt: null },
        _count: { _all: true },
      }),
      prisma.topic.findMany({
        where: { organisationId: orgId },
        orderBy: { mentionCount: 'desc' },
      }),
      prisma.reviewQueue.groupBy({
        by: ['status'],
        where: { organisationId: orgId },
        _count: { _all: true },
      }),
    ]);

    const lines = ['Section,Label,AggregateCount'];
    for (const p of platformStats) {
      lines.push(`Platform,"${p.platform}",${p._count._all}`);
    }
    for (const t of topics) {
      lines.push(`Topic,"${t.name.replace(/"/g, '""')}",${t.mentionCount}`);
    }
    for (const r of reviewStats) {
      lines.push(`ReviewQueue,"${r.status}",${r._count._all}`);
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sio-aggregate-analytics.csv"');
    return res.send(lines.join('\n'));
  })
);
