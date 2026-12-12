import { Router } from 'express';
import {
  AGENT_REACH_CAPABILITY_MATRIX,
  BrowserInteractionInput,
  BrowserSessionManager,
  SocialPlatform,
  getBrowserConnector,
  mapAgentReachDoctorToSioState,
} from '@sio/shared';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import {
  BackendAgentReachSnapshot,
  disconnectAgentReachPlatform,
  getAgentReachDoctorSnapshot,
  initiateAgentReachLogin,
  verifyAgentReachPlatformAndSync,
} from '../services/agentReachService';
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
  importExisting: z.boolean().optional().default(false),
  sync: z.boolean().optional().default(false),
});

const VerifyBodySchema = z.object({
  live: z.boolean().optional().default(true),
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

const ALL_PLATFORMS: SocialPlatform[] = ['INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X'];

async function ensurePlatformRows(organisationId: string) {
  const existing = await prisma.platformConnection.findMany({
    where: { organisationId, deletedAt: null },
  });
  const byPlat = new Set(existing.map((r) => r.platform));

  const legacyRows = existing.filter((r) => r.accessMode !== 'agent_reach');
  if (legacyRows.length > 0) {
    await prisma.platformConnection.updateMany({
      where: { id: { in: legacyRows.map((r) => r.id) } },
      data: {
        accessMode: 'agent_reach',
        status: 'DISCONNECTED',
        loginStatus: 'DISCONNECTED',
        sessionStatus: 'NONE',
        collectionVerified: false,
        collectionStatus: 'NOT_VERIFIED',
        lastError: null,
      },
    });
  }

  // Clear stale RESTRICTED_BY_PLATFORM on rows that are only awaiting login or failed without a real platform block
  const staleRestrictedRows = existing.filter((r) => {
    if (r.accessMode !== 'agent_reach' || r.collectionStatus !== 'RESTRICTED_BY_PLATFORM') {
      return false;
    }
    const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
    const lastErrorCode = typeof meta.lastErrorCode === 'string' ? meta.lastErrorCode : null;
    return (
      r.loginStatus === 'AWAITING_MANUAL_LOGIN' ||
      lastErrorCode !== 'PLATFORM_BLOCKED'
    );
  });
  if (staleRestrictedRows.length > 0) {
    await prisma.platformConnection.updateMany({
      where: { id: { in: staleRestrictedRows.map((r) => r.id) } },
      data: { collectionStatus: 'NOT_VERIFIED' },
    });
  }

  const missing = ALL_PLATFORMS.filter((p) => !byPlat.has(p));
  if (missing.length > 0) {
    await prisma.platformConnection.createMany({
      data: missing.map((platform) => {
        const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
        return {
          organisationId,
          platform,
          status: 'DISCONNECTED',
          accessMode: 'agent_reach',
          loginStatus: 'DISCONNECTED',
          sessionStatus: 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          capabilityStatus:
            spec.level === 'experimental' ? 'EXPERIMENTAL' : 'AUTHENTICATION_REQUIRED',
          officialWebsiteUrl: spec.officialUrl,
          permissions: [],
        };
      }),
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
    capabilityStatus?: string;
    officialWebsiteUrl: string | null;
    accountLabel: string | null;
    permissions: string[];
    lastSessionCheckAt: Date | null;
    lastDiagnosticAt?: Date | null;
    lastSyncedAt: Date | null;
    lastError: string | null;
    encryptedSessionState: string | null;
    metadata?: unknown;
    updatedAt: Date;
  },
  snapshot?: BackendAgentReachSnapshot
) {
  const spec = AGENT_REACH_CAPABILITY_MATRIX[record.platform];
  const channelHealth = snapshot?.channels.find((c) => c.platform === record.platform);
  const metaObj =
    record.metadata && typeof record.metadata === 'object'
      ? (record.metadata as Record<string, unknown>)
      : null;
  const metaLastErrorCode =
    typeof metaObj?.lastErrorCode === 'string' ? metaObj.lastErrorCode : null;

  const reconciled = channelHealth
    ? mapAgentReachDoctorToSioState(
        record.platform,
        {
          status: channelHealth.doctorStatus,
          problems: channelHealth.problems,
          hint: channelHealth.hint,
          checked_at: channelHealth.checkedAt,
          verified_actions: channelHealth.verifiedActions,
        },
        [],
        {
          loginStatus: record.loginStatus,
          lastError: record.lastError,
          lastErrorCode: metaLastErrorCode,
          lastDiagnosticAt: record.lastDiagnosticAt,
        }
      )
    : null;

  const normalizedCollectionStatus =
    record.collectionStatus === 'RESTRICTED_BY_PLATFORM' && metaLastErrorCode !== 'PLATFORM_BLOCKED'
      ? reconciled?.collectionStatus || 'NOT_VERIFIED'
      : record.collectionStatus;

  return {
    id: record.id,
    platform: record.platform,
    channel: spec.channel,
    supportLevel: spec.level,
    displayName: spec.displayName,
    kind: 'agent_reach',
    officialUrl: record.officialWebsiteUrl || spec.officialUrl,
    loginUrl: spec.loginUrl,
    termsNotice: spec.summary,
    limitations: spec.limitations,
    capabilities: spec.operations,
    capabilityStatus:
      reconciled?.capabilityStatus ||
      channelHealth?.capabilityStatus ||
      record.capabilityStatus ||
      'NOT_VERIFIED',
    doctorStatus: channelHealth?.doctorStatus || 'unknown',
    agentReachInstalled: snapshot?.installed ?? false,
    problems: channelHealth?.problems || [],
    hint: channelHealth?.hint || null,
    status: record.status,
    accessMode: record.accessMode,
    loginStatus: record.loginStatus,
    sessionStatus: record.sessionStatus,
    collectionVerified: record.collectionVerified,
    collectionStatus: normalizedCollectionStatus,
    accountLabel: record.accountLabel,
    permissions: record.permissions,
    hasEncryptedSession: Boolean(record.encryptedSessionState),
    interactiveWindowOpen: false,
    hostSessionWarning:
      'Agent Reach manages browser login cookies once per host under ~/.agent-reach/. Organisations on the same host share that session.',
    lastSessionCheckAt: record.lastSessionCheckAt,
    lastDiagnosticAt: record.lastDiagnosticAt || null,
    lastSyncedAt: record.lastSyncedAt,
    lastError: record.lastError || reconciled?.lastErrorMessage || channelHealth?.lastErrorMessage || null,
    metadata: record.metadata || null,
    updatedAt: record.updatedAt,
  };
}

platformsRouter.get(
  '/capabilities',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (_req, res) => {
    const snapshot = await getAgentReachDoctorSnapshot();
    return res.json({
      agentReach: {
        installed: snapshot.installed,
        version: snapshot.version,
        checkedAt: snapshot.checkedAt,
        browser: snapshot.browser,
        rawError: snapshot.rawError,
      },
      matrix: Object.values(AGENT_REACH_CAPABILITY_MATRIX).map((spec) => ({
        ...spec,
        health: snapshot.channels.find((c) => c.platform === spec.platform) || null,
      })),
    });
  })
);

platformsRouter.get(
  '/',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const orgId = req.auth!.organisationId;
    await ensurePlatformRows(orgId);
    const [rows, snapshot] = await Promise.all([
      prisma.platformConnection.findMany({
        where: { organisationId: orgId, deletedAt: null },
        orderBy: { platform: 'asc' },
      }),
      getAgentReachDoctorSnapshot(),
    ]);
    return res.json({
      agentReach: {
        installed: snapshot.installed,
        version: snapshot.version,
        checkedAt: snapshot.checkedAt,
        browser: snapshot.browser,
        rawError: snapshot.rawError,
      },
      platforms: rows.map((r) => formatPlatformResponse(r, snapshot)),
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
    const [rows, snapshot] = await Promise.all([
      prisma.platformConnection.findMany({
        where: { organisationId: orgId, deletedAt: null },
        orderBy: { platform: 'asc' },
      }),
      getAgentReachDoctorSnapshot(),
    ]);
    return res.json({
      agentReach: {
        installed: snapshot.installed,
        version: snapshot.version,
        checkedAt: snapshot.checkedAt,
        browser: snapshot.browser,
        rawError: snapshot.rawError,
      },
      statuses: rows.map((r) => formatPlatformResponse(r, snapshot)),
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
    const orgId = req.auth!.organisationId;

    const result = await initiateAgentReachLogin(prisma, orgId, platform, {
      importExisting: body.importExisting,
      sync: body.sync,
    });

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_AGENT_REACH_LOGIN_OPENED',
      resourceType: 'PlatformConnection',
      details: {
        platform,
        channel: result.channel,
        mode: result.mode,
        url: result.url,
        importExisting: body.importExisting,
      },
      ip: req.ip,
    });

    const [updated, snapshot] = await Promise.all([
      prisma.platformConnection.findUnique({
        where: { organisationId_platform: { organisationId: orgId, platform } },
      }),
      getAgentReachDoctorSnapshot(true),
    ]);

    return res.json({
      ...result,
      connection: updated ? formatPlatformResponse(updated, snapshot) : null,
    });
  })
);

platformsRouter.post(
  '/:platform/open',
  authenticate,
  requirePermission('platform:read'),
  asyncHandler(async (req, res) => {
    const platform = parsePlatformParam(String(req.params.platform));
    const orgId = req.auth!.organisationId;
    const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
    const result = await initiateAgentReachLogin(prisma, orgId, platform);

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_AGENT_REACH_BROWSER_OPENED',
      resourceType: 'PlatformConnection',
      details: { platform, mode: result.mode, url: spec.officialUrl },
      ip: req.ip,
    });

    return res.json(result);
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
    const body = VerifyBodySchema.parse(sanitizeDeep(req.body || {}));
    const orgId = req.auth!.organisationId;

    if (!body.live) {
      const snapshot = await getAgentReachDoctorSnapshot(true);
      const ch = snapshot.channels.find((c) => c.platform === platform);
      const existing = await prisma.platformConnection.findUnique({
        where: { organisationId_platform: { organisationId: orgId, platform } },
      });
      return res.json({
        inspection: {
          platform,
          loginStatus: existing?.loginStatus || 'DISCONNECTED',
          sessionStatus: existing?.sessionStatus || 'NONE',
          collectionVerified: existing?.collectionVerified || false,
          collectionStatus: existing?.collectionStatus || 'NOT_VERIFIED',
          capabilityStatus: ch?.capabilityStatus || existing?.capabilityStatus || 'NOT_VERIFIED',
          doctorStatus: ch?.doctorStatus || 'unknown',
          permissions: ch?.verifiedActions || [],
          errorMessage: ch?.lastErrorMessage || existing?.lastError || undefined,
          checkedAt: snapshot.checkedAt,
        },
        connection: existing ? formatPlatformResponse(existing, snapshot) : null,
        snapshot,
      });
    }

    const { snapshot, inspections } = await verifyAgentReachPlatformAndSync(
      prisma,
      orgId,
      platform
    );
    const inspection = inspections[0];

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_AGENT_REACH_VERIFIED',
      resourceType: 'PlatformConnection',
      details: {
        platform,
        loginStatus: inspection?.loginStatus,
        sessionStatus: inspection?.sessionStatus,
        collectionVerified: inspection?.collectionVerified,
        collectionStatus: inspection?.collectionStatus,
        capabilityStatus: inspection?.capabilityStatus,
      },
      ip: req.ip,
    });

    const updated = await prisma.platformConnection.findUnique({
      where: { organisationId_platform: { organisationId: orgId, platform } },
    });

    return res.json({
      inspection,
      connection: updated ? formatPlatformResponse(updated, snapshot) : null,
      snapshot,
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

    const shouldClearHost =
      conn.loginStatus !== 'DISCONNECTED' || conn.sessionStatus !== 'NONE';
    const result = await disconnectAgentReachPlatform(prisma, orgId, conn.platform, {
      clearHostSession: shouldClearHost,
    });
    try {
      const connector = getBrowserConnector(conn.platform);
      await sessionManager.disconnectSession(prisma, connector, orgId);
    } catch {
      // Legacy Playwright profile may not exist
    }

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'PLATFORM_DISCONNECT',
      resourceType: 'PlatformConnection',
      resourceId: conn.id,
      details: { platform: conn.platform, channel: result.channel },
      ip: req.ip,
    });

    return res.json({ ok: true, channel: result.channel });
  })
);
