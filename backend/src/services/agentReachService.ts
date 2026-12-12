import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  AGENT_REACH_CAPABILITY_MATRIX,
  AgentReachChannelHealthSnapshot,
  AgentReachChannelName,
  CollectionStatus,
  ConnectionStatus,
  LoginStatus,
  PLATFORM_TO_AGENT_REACH,
  PlatformCapabilityStatus,
  SessionStatus,
  SocialPlatform,
  classifyAgentReachError,
  mapAgentReachDoctorToSioState,
  safeErrorForDatabase,
} from '@sio/shared';
import { AppError } from '../middleware/errorHandler';

const ALL_SIO_PLATFORMS: SocialPlatform[] = ['REDDIT', 'X', 'INSTAGRAM', 'LINKEDIN'];
const DOCTOR_CACHE_TTL_MS = 10_000;

interface CliMgmtEnvelope {
  schema_version: number;
  ok: boolean;
  action?: string;
  channel?: string;
  backend?: string;
  items?: Array<Record<string, unknown>>;
  result?: Record<string, unknown> | null;
  error?: { code?: string; message?: string; hint?: string | null } | null;
}

interface DoctorChannel {
  channel: string;
  level: string;
  status: string;
  problems?: string[];
  hint?: string;
  checked_at?: string;
  verified_actions?: string[];
  regressed?: boolean;
}

interface CheckResultItem {
  channel: string;
  action: string;
  backend: string | null;
  passed: boolean;
  verified: boolean;
  elapsed_ms: number;
  error: { code: string; message: string } | null;
}

export interface BackendAgentReachSnapshot {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  checkedAt: string;
  browser: Record<string, unknown> | null;
  channels: AgentReachChannelHealthSnapshot[];
  rawError?: string | null;
}

let cachedDoctor: { at: number; value: BackendAgentReachSnapshot } | null = null;

export function resolveAgentReachBinary(): string | null {
  const explicit = process.env.AGENT_REACH_BIN?.trim();
  if (explicit) {
    try {
      return fs.existsSync(explicit) && fs.statSync(explicit).isFile() ? explicit : null;
    } catch {
      return null;
    }
  }

  const candidates: string[] = [];
  const exe = process.platform === 'win32' ? 'agent-reach.exe' : 'agent-reach';
  candidates.push(path.join(os.homedir(), '.local', 'bin', exe));
  if (process.platform === 'win32' && process.env.USERPROFILE) {
    candidates.push(path.join(process.env.USERPROFILE, '.local', 'bin', exe));
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, exe));
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // continue scanning candidates
    }
  }
  return null;
}

function execAgentReachJson(
  args: string[],
  timeoutMs = 20_000,
  options: { windowsHide?: boolean } = {}
): Promise<{ ok: boolean; parsed: CliMgmtEnvelope | null; stdout: string; stderr: string }> {
  const binPath = resolveAgentReachBinary();
  if (!binPath) {
    return Promise.resolve({
      ok: false,
      parsed: null,
      stdout: '',
      stderr: 'Agent Reach CLI binary not found in ~/.local/bin or PATH.',
    });
  }

  const localBin = path.join(os.homedir(), '.local', 'bin');
  const currentPath = process.env.PATH || '';
  const pathPrefix = currentPath.includes(localBin) ? currentPath : `${localBin}${path.delimiter}${currentPath}`;

  return new Promise((resolve) => {
    const child = spawn(binPath, args, {
      shell: false,
      windowsHide: options.windowsHide ?? true,
      env: {
        ...process.env,
        PATH: pathPrefix,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        AGENT_REACH_LANG: process.env.AGENT_REACH_LANG || 'en',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const out: Buffer[] = [];
    const errBuf: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve({
        ok: false,
        parsed: null,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: `Timed out executing agent-reach ${args.join(' ')}`,
      });
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => errBuf.push(c));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, parsed: null, stdout: '', stderr: err.message });
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(errBuf).toString('utf8');
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      let parsed: CliMgmtEnvelope | null = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i].startsWith('{')) continue;
        try {
          const obj = JSON.parse(lines[i]) as CliMgmtEnvelope;
          if (typeof obj.schema_version === 'number') {
            parsed = obj;
            break;
          }
        } catch {
          // continue
        }
      }
      resolve({ ok: Boolean(parsed?.ok), parsed, stdout, stderr });
    });
  });
}

function mapStateFromDoctorAndChecks(
  platform: SocialPlatform,
  doc: DoctorChannel | undefined,
  checks: CheckResultItem[]
) {
  return mapAgentReachDoctorToSioState(platform, doc, checks);
}

export async function getAgentReachDoctorSnapshot(forceRefresh = false): Promise<BackendAgentReachSnapshot> {
  if (!forceRefresh && cachedDoctor && Date.now() - cachedDoctor.at < DOCTOR_CACHE_TTL_MS) {
    return cachedDoctor.value;
  }

  const binPath = resolveAgentReachBinary();
  const checkedAt = new Date().toISOString();

  if (!binPath) {
    const empty: BackendAgentReachSnapshot = {
      installed: false,
      version: null,
      binaryPath: null,
      checkedAt,
      browser: null,
      rawError: 'Official Agent Reach CLI (`agent-reach`) is not installed on this host.',
      channels: ALL_SIO_PLATFORMS.map((platform) => ({
        platform,
        channel: PLATFORM_TO_AGENT_REACH[platform],
        installed: false,
        doctorStatus: 'cli_missing',
        capabilityStatus: 'UPSTREAM_ERROR',
        problems: ['Agent Reach CLI missing'],
        hint: 'Install from GitHub using `uv tool install`.',
        checkedAt: null,
        verifiedActions: [],
        regressed: false,
      })),
    };
    cachedDoctor = { at: Date.now(), value: empty };
    return empty;
  }

  const [docRes, browserRes] = await Promise.all([
    execAgentReachJson(['doctor'], 15_000),
    execAgentReachJson(['browser', 'status'], 15_000),
  ]);

  const docData = docRes.parsed?.result || {};
  const version = typeof docData.version === 'string' ? docData.version : null;
  const docChannels = Array.isArray(docData.channels) ? (docData.channels as DoctorChannel[]) : [];
  const byName = new Map(docChannels.map((c) => [c.channel, c]));

  const channels: AgentReachChannelHealthSnapshot[] = ALL_SIO_PLATFORMS.map((platform) => {
    const channel = PLATFORM_TO_AGENT_REACH[platform];
    const docEntry = byName.get(channel);
    const mapped = mapStateFromDoctorAndChecks(platform, docEntry, []);
    return {
      platform,
      channel,
      installed: Boolean(docEntry && docEntry.status !== 'not_added'),
      doctorStatus: docEntry?.status || 'unknown',
      capabilityStatus: mapped.capabilityStatus,
      problems: docEntry?.problems || [],
      hint: docEntry?.hint || null,
      checkedAt: docEntry?.checked_at || checkedAt,
      verifiedActions: docEntry?.verified_actions || [],
      regressed: Boolean(docEntry?.regressed),
      lastErrorCode: mapped.lastErrorCode,
      lastErrorMessage: mapped.lastErrorMessage,
    };
  });

  const snapshot: BackendAgentReachSnapshot = {
    installed: true,
    version,
    binaryPath: binPath,
    checkedAt,
    browser: browserRes.parsed?.result || null,
    channels,
    rawError: docRes.ok ? null : docRes.stderr || 'Failed to read agent-reach doctor.',
  };
  cachedDoctor = { at: Date.now(), value: snapshot };
  return snapshot;
}

export async function verifyAgentReachPlatformAndSync(
  prisma: PrismaClient,
  organisationId: string,
  platform?: SocialPlatform
) {
  const targetPlatforms = platform ? [platform] : ALL_SIO_PLATFORMS;
  const targetChannels: AgentReachChannelName[] = targetPlatforms.map((p) => PLATFORM_TO_AGENT_REACH[p]);
  const binPath = resolveAgentReachBinary();
  if (!binPath) {
    throw new AppError(
      'Agent Reach CLI is not installed on this server host. Install it first before verifying platforms.',
      503,
      'AGENT_REACH_NOT_INSTALLED'
    );
  }

  const checkTimeoutMs = targetChannels.length * 55_000 + 20_000;
  const checkRes = await execAgentReachJson(
    ['check', ...targetChannels, '--timeout', '45'],
    checkTimeoutMs
  );
  const checkResults = Array.isArray((checkRes.parsed as unknown as { results?: CheckResultItem[] })?.results)
    ? ((checkRes.parsed as unknown as { results: CheckResultItem[] }).results || [])
    : [];

  cachedDoctor = null;
  const doctorRes = await execAgentReachJson(['doctor'], 15_000);
  const docData = doctorRes.parsed?.result || {};
  const docChannels = Array.isArray(docData.channels) ? (docData.channels as DoctorChannel[]) : [];
  const docByChannel = new Map(docChannels.map((c) => [c.channel, c]));
  const now = new Date();

  const inspections: Array<Record<string, unknown>> = [];
  for (const plat of targetPlatforms) {
    const channel = PLATFORM_TO_AGENT_REACH[plat];
    const docEntry = docByChannel.get(channel);
    const platChecks = checkResults.filter((r) => r.channel === channel);
    const mapped = mapStateFromDoctorAndChecks(plat, docEntry, platChecks);
    const spec = AGENT_REACH_CAPABILITY_MATRIX[plat];

    await prisma.platformConnection.upsert({
      where: { organisationId_platform: { organisationId, platform: plat } },
      update: {
        accessMode: 'agent_reach',
        status: mapped.status,
        loginStatus: mapped.loginStatus,
        sessionStatus: mapped.sessionStatus,
        collectionVerified: mapped.collectionVerified,
        collectionStatus: mapped.collectionStatus,
        capabilityStatus: mapped.capabilityStatus,
        lastSessionCheckAt: now,
        lastDiagnosticAt: now,
        lastError: mapped.lastErrorMessage ? safeErrorForDatabase(mapped.lastErrorMessage) : null,
        permissions: docEntry?.verified_actions || [],
        metadata: {
          source: 'agent_reach',
          version: typeof docData.version === 'string' ? docData.version : null,
          channel,
          doctorStatus: docEntry?.status || 'unknown',
          lastErrorCode: mapped.lastErrorCode,
          hint: docEntry?.hint || null,
          checks: platChecks.map((c) => ({
            action: c.action,
            backend: c.backend,
            passed: c.passed,
            elapsedMs: c.elapsed_ms,
            error: c.error,
          })),
        } as Prisma.InputJsonValue,
      },
      create: {
        organisationId,
        platform: plat,
        accessMode: 'agent_reach',
        officialWebsiteUrl: spec.officialUrl,
        status: mapped.status,
        loginStatus: mapped.loginStatus,
        sessionStatus: mapped.sessionStatus,
        collectionVerified: mapped.collectionVerified,
        collectionStatus: mapped.collectionStatus,
        capabilityStatus: mapped.capabilityStatus,
        lastSessionCheckAt: now,
        lastDiagnosticAt: now,
        lastError: mapped.lastErrorMessage ? safeErrorForDatabase(mapped.lastErrorMessage) : null,
        permissions: docEntry?.verified_actions || [],
        metadata: {
          source: 'agent_reach',
          channel,
          doctorStatus: docEntry?.status || 'unknown',
          lastErrorCode: mapped.lastErrorCode,
        } as Prisma.InputJsonValue,
      },
    });

    inspections.push({
      platform: plat,
      channel,
      loginStatus: mapped.loginStatus,
      sessionStatus: mapped.sessionStatus,
      collectionVerified: mapped.collectionVerified,
      collectionStatus: mapped.collectionStatus,
      capabilityStatus: mapped.capabilityStatus,
      doctorStatus: docEntry?.status || 'unknown',
      permissions: docEntry?.verified_actions || [],
      errorMessage: mapped.lastErrorMessage || undefined,
      errorCode: mapped.lastErrorCode || undefined,
      checks: platChecks,
      checkedAt: now.toISOString(),
    });
  }

  return {
    snapshot: await getAgentReachDoctorSnapshot(true),
    inspections,
  };
}

export async function initiateAgentReachLogin(
  prisma: PrismaClient,
  organisationId: string,
  platform: SocialPlatform,
  opts: { importExisting?: boolean; sync?: boolean } = {}
) {
  const channel = PLATFORM_TO_AGENT_REACH[platform];
  const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
  const cliArgs = ['login', channel];
  if (opts.importExisting) cliArgs.push('--import-existing');
  if (opts.sync) cliArgs.push('--sync');

  // windowsHide must be false on Windows so the headed CloakBrowser login window is visible on the desktop
  const res = await execAgentReachJson(cliArgs, 90_000, {
    windowsHide: Boolean(opts.importExisting || opts.sync),
  });
  if (!res.ok) {
    const errMsg =
      res.parsed?.error?.message ||
      res.stderr ||
      `Could not launch Agent Reach login for ${channel}.`;
    throw new AppError(errMsg, 422, res.parsed?.error?.code || 'AGENT_REACH_LOGIN_FAILED');
  }

  const firstItem = (res.parsed?.items?.[0] || {}) as Record<string, unknown>;
  const openedUrl = typeof firstItem.opened === 'string' ? firstItem.opened : spec.loginUrl;
  const nextStep =
    typeof firstItem.next === 'string'
      ? firstItem.next
      : `Sign in inside the Agent Reach dedicated browser window, then click Verify.`;

  await prisma.platformConnection.upsert({
    where: { organisationId_platform: { organisationId, platform } },
    update: {
      accessMode: 'agent_reach',
      status: 'PENDING_APPROVAL',
      loginStatus: 'AWAITING_MANUAL_LOGIN',
      sessionStatus: 'NONE',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'AUTHENTICATION_REQUIRED',
      lastDiagnosticAt: new Date(),
      lastError: null,
      metadata: {
        source: 'agent_reach',
        channel,
        loginUrl: openedUrl,
        loginNext: nextStep,
      } as Prisma.InputJsonValue,
    },
    create: {
      organisationId,
      platform,
      accessMode: 'agent_reach',
      officialWebsiteUrl: spec.officialUrl,
      status: 'PENDING_APPROVAL',
      loginStatus: 'AWAITING_MANUAL_LOGIN',
      sessionStatus: 'NONE',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'AUTHENTICATION_REQUIRED',
      lastDiagnosticAt: new Date(),
      metadata: {
        source: 'agent_reach',
        channel,
        loginUrl: openedUrl,
        loginNext: nextStep,
      } as Prisma.InputJsonValue,
    },
  });

  cachedDoctor = null;
  return {
    mode: 'agent_reach_browser',
    channel,
    url: openedUrl,
    message: nextStep,
    raw: res.parsed,
  };
}

export async function disconnectAgentReachPlatform(
  prisma: PrismaClient,
  organisationId: string,
  platform: SocialPlatform,
  opts: { clearHostSession?: boolean } = {}
) {
  const channel = PLATFORM_TO_AGENT_REACH[platform];
  const res =
    opts.clearHostSession === false
      ? { ok: true }
      : await execAgentReachJson(['logout', channel], 45_000);
  cachedDoctor = null;

  await prisma.platformConnection.updateMany({
    where: { organisationId, platform },
    data: {
      accessMode: 'agent_reach',
      status: 'DISCONNECTED',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'NONE',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'AUTHENTICATION_REQUIRED',
      encryptedSessionState: null,
      permissions: [],
      lastError: null,
      lastDiagnosticAt: new Date(),
      metadata: {
        source: 'agent_reach',
        channel,
        loggedOutAt: new Date().toISOString(),
        logoutResult: res.ok,
      } as Prisma.InputJsonValue,
    },
  });

  return { ok: true, channel, logoutCommandSucceeded: res.ok };
}
