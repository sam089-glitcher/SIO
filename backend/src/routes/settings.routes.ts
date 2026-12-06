import { Router } from 'express';
import { UpdateOrgSettingsSchema, encryptSecret } from '@sio/shared';
import { z } from 'zod';
import { env } from '../config/env';
import { getRecentLogs } from '../config/logger';
import { prisma, checkDatabaseConnection } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { checkAIServiceHealth } from '../services/aiClient';
import { recordAuditLog } from '../services/audit';
import { checkRedisHealth } from '../services/queue';

export const settingsRouter = Router();

settingsRouter.get(
  '/settings',
  authenticate,
  requirePermission('org:manage'),
  asyncHandler(async (req, res) => {
    const org = await prisma.organisation.findUnique({
      where: { id: req.auth!.organisationId },
      select: {
        id: true,
        name: true,
        slug: true,
        defaultNiche: true,
        retentionDays: true,
        requireHumanApproval: true,
        aggregateSensitiveOnly: true,
        aiProvider: true,
        aiModel: true,
        aiEndpoint: true,
        encryptedAiApiKey: true,
      },
    });
    if (!org) throw new AppError('Organisation not found.', 404, 'NOT_FOUND');

    const { encryptedAiApiKey, ...safeOrg } = org;
    return res.json({
      settings: {
        ...safeOrg,
        hasAiApiKey: Boolean(encryptedAiApiKey),
      },
    });
  })
);

settingsRouter.put(
  '/settings',
  authenticate,
  requirePermission('org:manage'),
  asyncHandler(async (req, res) => {
    const body = UpdateOrgSettingsSchema.parse(sanitizeDeep(req.body));
    const orgId = req.auth!.organisationId;

    const updated = await prisma.organisation.update({
      where: { id: orgId },
      data: {
        name: body.name,
        defaultNiche: body.defaultNiche,
        retentionDays: body.retentionDays,
        requireHumanApproval: body.requireHumanApproval,
        aggregateSensitiveOnly: body.aggregateSensitiveOnly,
        aiProvider: body.aiProvider,
        aiModel: body.aiModel,
        aiEndpoint: body.aiEndpoint,
        encryptedAiApiKey: body.aiApiKey
          ? encryptSecret(body.aiApiKey, env.encryptionKey)
          : undefined,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        defaultNiche: true,
        retentionDays: true,
        requireHumanApproval: true,
        aggregateSensitiveOnly: true,
        aiProvider: true,
        aiModel: true,
        aiEndpoint: true,
        encryptedAiApiKey: true,
      },
    });

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'ORG_SETTINGS_UPDATE',
      resourceType: 'Organisation',
      resourceId: orgId,
      details: { aiProvider: updated.aiProvider, retentionDays: updated.retentionDays },
      ip: req.ip,
    });

    const { encryptedAiApiKey, ...safeOrg } = updated;
    return res.json({
      settings: {
        ...safeOrg,
        hasAiApiKey: Boolean(encryptedAiApiKey),
      },
    });
  })
);

settingsRouter.get(
  '/settings/team',
  authenticate,
  asyncHandler(async (req, res) => {
    const users = await prisma.user.findMany({
      where: { organisationId: req.auth!.organisationId, deletedAt: null },
      select: {
        id: true,
        email: true,
        fullName: true,
        isActive: true,
        lastLoginAt: true,
        role: { select: { name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return res.json({ users });
  })
);

settingsRouter.get(
  '/notifications',
  authenticate,
  asyncHandler(async (req, res) => {
    const notifications = await prisma.notification.findMany({
      where: { organisationId: req.auth!.organisationId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return res.json({ notifications });
  })
);

settingsRouter.post(
  '/notifications/:id/read',
  authenticate,
  asyncHandler(async (req, res) => {
    await prisma.notification.updateMany({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId },
      data: { readAt: new Date() },
    });
    return res.json({ ok: true });
  })
);

settingsRouter.get(
  '/audit-logs',
  authenticate,
  requirePermission('org:manage'),
  asyncHandler(async (req, res) => {
    const logs = await prisma.auditLog.findMany({
      where: { organisationId: req.auth!.organisationId },
      include: { user: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return res.json({ auditLogs: logs });
  })
);

settingsRouter.get(
  '/system/logs',
  authenticate,
  requirePermission('org:manage'),
  asyncHandler(async (req, res) => {
    const level = typeof req.query.level === 'string' ? req.query.level : 'all';
    return res.json({ logs: getRecentLogs(level) });
  })
);

settingsRouter.get(
  '/system/jobs',
  authenticate,
  requirePermission('task:read'),
  asyncHandler(async (req, res) => {
    const [jobs, dbOk, redisOk, aiHealth] = await Promise.all([
      prisma.processingJob.findMany({
        where: { organisationId: req.auth!.organisationId },
        include: { task: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      checkDatabaseConnection(),
      checkRedisHealth(),
      checkAIServiceHealth(),
    ]);

    return res.json({
      jobs,
      services: {
        postgres: dbOk,
        redis: redisOk,
        aiService: aiHealth.healthy,
      },
    });
  })
);

const PrivacyEmailSchema = z.object({
  contactEmail: z.string().email(),
});

settingsRouter.post(
  '/privacy/withdraw',
  authenticate,
  requirePermission('privacy:manage'),
  asyncHandler(async (req, res) => {
    const { contactEmail } = PrivacyEmailSchema.parse(req.body);
    const updated = await prisma.consentRecord.updateMany({
      where: {
        organisationId: req.auth!.organisationId,
        contactEmail: contactEmail.toLowerCase(),
        withdrawnAt: null,
      },
      data: { consentGiven: false, withdrawnAt: new Date() },
    });

    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'PRIVACY_CONSENT_WITHDRAWN',
      resourceType: 'ConsentRecord',
      details: { count: updated.count },
      ip: req.ip,
    });

    return res.json({ withdrawnCount: updated.count });
  })
);

settingsRouter.delete(
  '/privacy/erase',
  authenticate,
  requirePermission('privacy:manage'),
  asyncHandler(async (req, res) => {
    const { contactEmail } = PrivacyEmailSchema.parse(req.body);
    const updated = await prisma.consentRecord.updateMany({
      where: {
        organisationId: req.auth!.organisationId,
        contactEmail: contactEmail.toLowerCase(),
        erasedAt: null,
      },
      data: {
        displayName: '[ERASED]',
        contactEmail: `erased-${Date.now()}@redacted.local`,
        consentGiven: false,
        withdrawnAt: new Date(),
        erasedAt: new Date(),
      },
    });

    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'PRIVACY_DATA_ERASED',
      resourceType: 'ConsentRecord',
      details: { count: updated.count },
      ip: req.ip,
    });

    return res.json({ erasedCount: updated.count });
  })
);
