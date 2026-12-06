import { Router } from 'express';
import {
  BrowserInteractionInput,
  BrowserSessionManager,
  SocialPlatform,
  getAllBrowserConnectors,
  getBrowserConnector,
} from '@sio/shared';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';

export const platformsRouter = Router();

export const sessionManager = new BrowserSessionManager({
  profileRoot: env.sioProfileDir,
  encryptionKey: env.encryptionKey,
});

export function parsePlatformParam(raw: string): SocialPlatform {
  const upper = raw.toUpperCase();
  if (upper === 'INSTAGRAM' || upper === 'REDDIT' || upper === 'LINKEDIN' || upper === 'X') {
    return upper;
  }
  throw new AppError(`Unsupported platform: ${raw}`, 400, 'UNSUPPORTED_PLATFORM');
}

const ConnectBodySchema = z.object({
  accountLabel: z.string().min(1).max(120).optional(),
  mode: z.enum(['embedded', 'desktop']).optional().default('embedded'),
});

const InteractSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), x: z.number(), y: z.number() }),
  z.object({ type: z.literal('type'), text: z.string().max(500) }),
  z.object({ type: z.literal('paste'), text: z.string().max(500) }),
  z.object({ type: z.literal('press'), key: z.string().max(40) }),
  z.object({ type: z.literal('scroll'), deltaY: z.number(), deltaX: z.number().optional() }),
  z.object({ type: z.literal('back') }),
  z.object({ type: z.literal('reload') }),
  z.object({ type: z.literal('goto'), url: z.string().url() }),
]);

async function ensurePlatformRows(organisationId: string) {
  const connectors = getAllBrowserConnectors();
  const existing = await prisma.platformConnection.findMany({
    where: { organisationId, deletedAt: null },
  });
  const byPlat = new Set(existing.map((r) => r.platform));

  // Clear stale pre-migration API/OAuth error messages if row is disconnected browser session
  for (const row of existing) {
    if (
      row.lastError &&
      (row.lastError.includes('OAuth2') || row.lastError.includes('public endpoint returned HTTP 403')) &&
      row.loginStatus === 'DISCONNECTED'
    ) {
      await prisma.platformConnection.update({
        where: { id: row.id },
        data: { accessMode: 'browser_session', lastError: null },
      });
    }
  }

  const missing = connectors.filter((c) => !byPlat.has(c.platform));
  if (missing.length > 0) {
    await prisma.platformConnection.createMany({
      data: missing.map((c) => ({
        organisationId,
        platform: c.platform,
        status: 'DISCONNECTED',
        accessMode: 'browser_session',
        loginStatus: 'DISCONNECTED',
        sessionStatus: 'NONE',
        collectionVerified: false,
        collectionStatus: 'NOT_VERIFIED',
        officialWebsiteUrl: c.officialUrl,
        permissions: [],
      })),
      skipDuplicates: true,
    });
  }
}

function formatPlatformResponse(
  record: {
    id: string;
    platform: SocialPlatform;
    status: string;
    accessMode: string;
    loginStatus: string;
    sessionStatus: string;
    collectionVerified: boolean;
    collectionStatus: string;
    officialWebsiteUrl: string | null;
    accountLabel: string | null;
    permissions: string[];
    lastSessionCheckAt: Date | null;
    lastSyncedAt: Date | null;
    lastError: string | null;
    encryptedSessionState: string | null;
    updatedAt: Date;
  },
  organisationId: string
) {
  const connector = getBrowserConnector(record.platform);
  return {
    id: record.id,
    platform: record.platform,
    displayName: connector.displayName,
    kind: connector.kind,
    officialUrl: record.officialWebsiteUrl || connector.officialUrl,
    loginUrl: connector.loginUrl,
    termsNotice: connector.termsNotice,
    status: record.status,
    accessMode: record.accessMode,
    loginStatus: record.loginStatus,
    sessionStatus: record.sessionStatus,
    collectionVerified: record.collectionVerified,
    collectionStatus: record.collectionStatus,
    accountLabel: record.accountLabel,
    permissions: record.permissions,
    hasEncryptedSession: Boolean(record.encryptedSessionState),
    interactiveWindowOpen: sessionManager.hasInteractiveWindow(organisationId, record.platform),
    lastSessionCheckAt: record.lastSessionCheckAt,
    lastSyncedAt: record.lastSyncedAt,
    lastError: record.lastError,
    updatedAt: record.updatedAt,
  };
}

platformsRouter.get(
  '/',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    await ensurePlatformRows(orgId);
    const rows = await prisma.platformConnection.findMany({
      where: { organisationId: orgId, deletedAt: null },
      orderBy: { platform: 'asc' },
    });
    return res.json({
      platforms: rows.map((r) => formatPlatformResponse(r, orgId)),
    });
  })
);

platformsRouter.get(
  '/status',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    await ensurePlatformRows(orgId);
    const rows = await prisma.platformConnection.findMany({
      where: { organisationId: orgId, deletedAt: null },
      orderBy: { platform: 'asc' },
    });
    return res.json({
      statuses: rows.map((r) => formatPlatformResponse(r, orgId)),
    });
  })
);

platformsRouter.post(
  '/:platform/connect',
  authenticate,
  requirePermission('platform:manage'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const body = ConnectBodySchema.parse(sanitizeDeep(req.body || {}));
    const connector = getBrowserConnector(platform);
    const orgId = req.auth!.organisationId;

    try {
      const result = await sessionManager.openManualLoginWindow(prisma, connector, orgId, {
        targetUrl: connector.loginUrl,
        accountLabel: body.accountLabel,
        mode: body.mode,
      });

      await recordAuditLog({
        organisationId: orgId,
        userId: req.auth!.userId,
        action: 'PLATFORM_BROWSER_CONNECT_OPENED',
        resourceType: 'PlatformConnection',
        details: { platform, mode: result.mode, url: result.url },
        ip: req.ip,
      });

      const updated = await prisma.platformConnection.findUnique({
        where: { organisationId_platform: { organisationId: orgId, platform } },
      });

      return res.json({
        ...result,
        connection: updated ? formatPlatformResponse(updated, orgId) : null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await prisma.platformConnection.updateMany({
        where: { organisationId: orgId, platform },
        data: { status: 'UNAVAILABLE', lastError: msg },
      });
      throw new AppError(msg, 422, 'BROWSER_LAUNCH_FAILED');
    }
  })
);

platformsRouter.post(
  '/:platform/open',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const body = ConnectBodySchema.parse(sanitizeDeep(req.body || {}));
    const connector = getBrowserConnector(platform);
    const orgId = req.auth!.organisationId;

    try {
      const result = await sessionManager.openManualLoginWindow(prisma, connector, orgId, {
        targetUrl: connector.officialUrl,
        mode: body.mode,
      });

      await recordAuditLog({
        organisationId: orgId,
        userId: req.auth!.userId,
        action: 'PLATFORM_OFFICIAL_WEBSITE_OPENED',
        resourceType: 'PlatformConnection',
        details: { platform, mode: result.mode, url: result.url },
        ip: req.ip,
      });

      return res.json(result);
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : String(err),
        422,
        'BROWSER_LAUNCH_FAILED'
      );
    }
  })
);

platformsRouter.get(
  '/:platform/browser/frame',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const frame = await sessionManager.getInteractiveFrame(req.auth!.organisationId, platform);
    return res.json(frame);
  })
);

platformsRouter.post(
  '/:platform/browser/interact',
  authenticate,
  requirePermission('platform:manage'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const action = InteractSchema.parse(req.body) as BrowserInteractionInput;
    const connector = getBrowserConnector(platform);
    await sessionManager.interactWithPage(
      req.auth!.organisationId,
      platform,
      connector,
      action
    );
    const frame = await sessionManager.getInteractiveFrame(req.auth!.organisationId, platform);
    return res.json(frame);
  })
);

platformsRouter.post(
  '/:platform/browser/close',
  authenticate,
  requirePermission('platform:manage'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const connector = getBrowserConnector(platform);
    const inspection = await sessionManager.closeInteractiveWindow(
      prisma,
      connector,
      req.auth!.organisationId,
      true
    );
    return res.json({ ok: true, inspection });
  })
);

platformsRouter.post(
  '/:platform/verify',
  authenticate,
  requirePermission('platform:manage'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const connector = getBrowserConnector(platform);
    const orgId = req.auth!.organisationId;

    const inspection = await sessionManager.verifySessionHealth(prisma, connector, orgId, true);

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_SESSION_VERIFIED',
      resourceType: 'PlatformConnection',
      details: {
        platform,
        loginStatus: inspection.loginStatus,
        sessionStatus: inspection.sessionStatus,
        collectionVerified: inspection.collectionVerified,
        collectionStatus: inspection.collectionStatus,
      },
      ip: req.ip,
    });

    const updated = await prisma.platformConnection.findUnique({
      where: { organisationId_platform: { organisationId: orgId, platform } },
    });

    return res.json({
      inspection,
      connection: updated ? formatPlatformResponse(updated, orgId) : null,
    });
  })
);

platformsRouter.delete(
  '/:id',
  authenticate,
  requirePermission('platform:manage'),
  asyncHandler(async (req, res) => {
    const param = String(req.params.id);
    const orgId = req.auth!.organisationId;
    const isUuid = /^[0-9a-f-]{36}$/i.test(param);

    const conn = await prisma.platformConnection.findFirst({
      where: isUuid
        ? { id: param, organisationId: orgId, deletedAt: null }
        : { platform: parsePlatformParam(param), organisationId: orgId, deletedAt: null },
    });

    if (!conn) {
      throw new AppError('Platform connection not found.', 404, 'NOT_FOUND');
    }

    const connector = getBrowserConnector(conn.platform);
    await sessionManager.disconnectSession(prisma, connector, orgId);

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_DISCONNECT',
      resourceType: 'PlatformConnection',
      resourceId: conn.id,
      details: { platform: conn.platform },
      ip: req.ip,
    });

    return res.json({ ok: true });
  })
);
