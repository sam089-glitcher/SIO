import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AGENT_REACH_TO_PLATFORM,
  AgentReachChannelName,
  PLATFORM_TO_AGENT_REACH,
  SocialPlatform,
} from '@sio/shared';
import { AgentReachIntegrationError } from './agentReachErrors';
import {
  AgentReachActionEnvelope,
  AgentReachBrowserStatusResult,
  AgentReachCheckEnvelope,
  AgentReachDoctorResult,
  AgentReachMgmtEnvelope,
} from './agentReachTypes';

const DEFAULT_TIMEOUT_SECONDS = Number(process.env.AGENT_REACH_TIMEOUT_SECONDS || 60);
const SITE_MIN_PACING_MS = Number(process.env.AGENT_REACH_SITE_PACING_MS || 10_500);
const MAX_CONCURRENT_GLOBAL = 3;

export interface AgentReachExecOptions {
  timeoutSeconds?: number;
  channel?: AgentReachChannelName;
  action?: string;
  respectSitePacing?: boolean;
}

/**
 * Resolves the installed `agent-reach` executable and runs documented CLI JSON
 * commands with timeout enforcement, stdout JSON envelope validation, and
 * cross-task pacing aligned with Agent Reach's browser-lock limits.
 */
export class AgentReachClient {
  private resolvedBinPath: string | null = null;
  private activeGlobal = 0;
  private readonly globalWaiters: Array<() => void> = [];
  private readonly siteChain = new Map<string, Promise<void>>();
  private readonly lastSiteRunAt = new Map<string, number>();

  resolveBinaryPath(): string {
    const explicit = process.env.AGENT_REACH_BIN?.trim();
    if (explicit) {
      if (fs.existsSync(explicit) && fs.statSync(explicit).isFile()) {
        return explicit;
      }
      throw new AgentReachIntegrationError({
        code: 'CLI_NOT_FOUND',
        message: `Configured AGENT_REACH_BIN path does not exist: ${explicit}`,
        hint: 'Unset AGENT_REACH_BIN or point it to the valid official `agent-reach` executable.',
        collectionStatus: 'NOT_VERIFIED',
        loginStatus: 'DISCONNECTED',
        sessionStatus: 'NONE',
        capabilityStatus: 'UPSTREAM_ERROR',
      });
    }

    if (this.resolvedBinPath && fs.existsSync(this.resolvedBinPath)) {
      return this.resolvedBinPath;
    }

    const candidates: string[] = [];
    const exeName = process.platform === 'win32' ? 'agent-reach.exe' : 'agent-reach';
    candidates.push(path.join(os.homedir(), '.local', 'bin', exeName));
    if (process.platform === 'win32' && process.env.USERPROFILE) {
      candidates.push(path.join(process.env.USERPROFILE, '.local', 'bin', exeName));
    }

    const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      candidates.push(path.join(dir, exeName));
      if (process.platform === 'win32') {
        candidates.push(path.join(dir, 'agent-reach'));
      }
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          this.resolvedBinPath = candidate;
          return candidate;
        }
      } catch {
        // continue checking fallbacks
      }
    }

    throw new AgentReachIntegrationError({
      code: 'CLI_NOT_FOUND',
      message:
        'Official Agent Reach CLI (`agent-reach`) was not found on PATH or in ~/.local/bin.',
      hint: 'Install from GitHub using `uv tool install https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip` and run `agent-reach setup`.',
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'NONE',
      capabilityStatus: 'UPSTREAM_ERROR',
    });
  }

  private buildChildEnv(binPath: string): NodeJS.ProcessEnv {
    const binDir = path.dirname(binPath);
    const localBin = path.join(os.homedir(), '.local', 'bin');
    const currentPath = process.env.PATH || '';
    const extraDirs = [localBin, binDir].filter((d) => d && !currentPath.includes(d));
    return {
      ...process.env,
      PATH: extraDirs.length > 0 ? `${extraDirs.join(path.delimiter)}${path.delimiter}${currentPath}` : currentPath,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      AGENT_REACH_LANG: process.env.AGENT_REACH_LANG || 'en',
    };
  }

  private async acquireGlobalSlot(): Promise<void> {
    if (this.activeGlobal < MAX_CONCURRENT_GLOBAL) {
      this.activeGlobal += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.globalWaiters.push(resolve);
    });
    this.activeGlobal += 1;
  }

  private releaseGlobalSlot(): void {
    this.activeGlobal = Math.max(0, this.activeGlobal - 1);
    const next = this.globalWaiters.shift();
    if (next) next();
  }

  private async runWithSiteQueue<T>(
    channel: string | undefined,
    paceSite: boolean,
    fn: () => Promise<T>
  ): Promise<T> {
    if (!channel) {
      await this.acquireGlobalSlot();
      try {
        return await fn();
      } finally {
        this.releaseGlobalSlot();
      }
    }

    const previous = this.siteChain.get(channel) || Promise.resolve();
    let releaseChain!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseChain = resolve;
    });
    const chained = previous.then(() => gate);
    this.siteChain.set(channel, chained);

    await previous;
    try {
      if (paceSite) {
        const lastRun = this.lastSiteRunAt.get(channel) || 0;
        const elapsed = Date.now() - lastRun;
        if (lastRun > 0 && elapsed < SITE_MIN_PACING_MS) {
          await new Promise((r) => setTimeout(r, SITE_MIN_PACING_MS - elapsed));
        }
      }

      await this.acquireGlobalSlot();
      try {
        if (paceSite) {
          this.lastSiteRunAt.set(channel, Date.now());
        }
        return await fn();
      } finally {
        this.releaseGlobalSlot();
      }
    } finally {
      releaseChain();
      if (this.siteChain.get(channel) === chained) {
        this.siteChain.delete(channel);
      }
    }
  }

  private parseStdoutJson<T>(
    stdout: string,
    stderr: string,
    exitCode: number | null,
    channel?: string,
    action?: string
  ): T {
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line.startsWith('{') || !line.endsWith('}')) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.schema_version === 'number') {
          return parsed as unknown as T;
        }
      } catch {
        // continue scanning preceding lines
      }
    }

    throw new AgentReachIntegrationError({
      code: 'INVALID_OUTPUT',
      channel,
      action,
      exitCode,
      stderr,
      message: `Agent Reach CLI returned invalid or non-JSON output${action ? ` during ${action}` : ''}.`,
      hint: stderr.trim() || stdout.trim().slice(0, 300) || 'Verify `agent-reach doctor` in terminal.',
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'ERROR',
      capabilityStatus: 'UPSTREAM_ERROR',
    });
  }

  private spawnCli<T>(
    args: string[],
    opts: AgentReachExecOptions
  ): Promise<{ envelope: T; stdout: string; stderr: string; exitCode: number | null }> {
    const binPath = this.resolveBinaryPath();
    const timeoutSeconds = Math.max(5, opts.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS);
    const hardTimeoutMs = timeoutSeconds * 1000 + 25_000;

    return new Promise((resolve, reject) => {
      const child = spawn(binPath, args, {
        shell: false,
        windowsHide: true,
        env: this.buildChildEnv(binPath),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
          // ignore kill failures
        }
        reject(
          new AgentReachIntegrationError({
            code: 'TIMEOUT',
            channel: opts.channel,
            action: opts.action,
            message: `Agent Reach CLI timed out after ${Math.round(hardTimeoutMs / 1000)}s.`,
            hint: 'Increase timeout or inspect `agent-reach browser status`.',
            collectionStatus: 'NOT_VERIFIED',
            loginStatus: 'LOGGED_IN',
            sessionStatus: 'ACTIVE',
            capabilityStatus: 'UPSTREAM_ERROR',
          })
        );
      }, hardTimeoutMs);

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.on('error', (err) => {
        clearTimeout(timer);
        if (timedOut) return;
        reject(
          new AgentReachIntegrationError({
            code: 'CLI_NOT_FOUND',
            channel: opts.channel,
            action: opts.action,
            message: `Failed to execute Agent Reach CLI: ${err.message}`,
            hint: 'Ensure `agent-reach` is installed with `uv tool install` from GitHub.',
            collectionStatus: 'NOT_VERIFIED',
            loginStatus: 'DISCONNECTED',
            sessionStatus: 'NONE',
            capabilityStatus: 'UPSTREAM_ERROR',
          })
        );
      });

      child.on('close', (exitCode) => {
        clearTimeout(timer);
        if (timedOut) return;

        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        try {
          const envelope = this.parseStdoutJson<T>(
            stdout,
            stderr,
            exitCode,
            opts.channel,
            opts.action
          );
          resolve({ envelope, stdout, stderr, exitCode });
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  async runAction<TRaw = Record<string, unknown>>(
    platformOrChannel: SocialPlatform | AgentReachChannelName,
    action: string,
    args: string[] = [],
    options: { timeoutSeconds?: number; backend?: string; pace?: boolean } = {}
  ): Promise<AgentReachActionEnvelope<TRaw>> {
    const channel =
      platformOrChannel in PLATFORM_TO_AGENT_REACH
        ? PLATFORM_TO_AGENT_REACH[platformOrChannel as SocialPlatform]
        : (platformOrChannel as AgentReachChannelName);

    if (!(channel in AGENT_REACH_TO_PLATFORM)) {
      throw new AgentReachIntegrationError({
        code: 'BAD_INPUT',
        channel,
        action,
        message: `Unsupported Agent Reach channel "${channel}".`,
      });
    }

    const timeoutSec = Math.max(5, options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS);
    const cliArgs = [channel, action, ...args, '--timeout', String(timeoutSec)];
    if (options.backend) {
      cliArgs.push('--backend', options.backend);
    }

    const paceSite = options.pace !== false;
    const { envelope, stderr, exitCode } = await this.runWithSiteQueue<
      { envelope: AgentReachActionEnvelope<TRaw>; stdout: string; stderr: string; exitCode: number | null }
    >(channel, paceSite, () =>
      this.spawnCli<AgentReachActionEnvelope<TRaw>>(cliArgs, {
        timeoutSeconds: timeoutSec,
        channel,
        action,
      })
    );

    if (!envelope.ok || envelope.error) {
      const errObj = envelope.error || {};
      throw AgentReachIntegrationError.fromUpstreamError({
        rawCode: errObj.code || (exitCode !== 0 ? 'UPSTREAM_BROKEN' : undefined),
        message: errObj.message || `Agent Reach ${channel} ${action} failed.`,
        hint: errObj.hint,
        channel,
        action,
        exitCode,
        stderr,
      });
    }

    if (!Array.isArray(envelope.items)) {
      throw new AgentReachIntegrationError({
        code: 'INVALID_OUTPUT',
        channel,
        action,
        exitCode,
        stderr,
        message: `Agent Reach ${channel} ${action} returned missing \`items\` array.`,
      });
    }

    return envelope;
  }

  async version(): Promise<AgentReachMgmtEnvelope<{ version: string; install_method?: string }>> {
    const { envelope } = await this.spawnCli<
      AgentReachMgmtEnvelope<{ version: string; install_method?: string }>
    >(['version'], { timeoutSeconds: 15, action: 'version' });
    return envelope;
  }

  async doctor(): Promise<AgentReachMgmtEnvelope<AgentReachDoctorResult>> {
    const { envelope } = await this.spawnCli<AgentReachMgmtEnvelope<AgentReachDoctorResult>>(
      ['doctor'],
      { timeoutSeconds: 20, action: 'doctor' }
    );
    return envelope;
  }

  async check(
    channels: AgentReachChannelName[] = ['reddit', 'twitter', 'instagram', 'linkedin'],
    opts: { timeoutSeconds?: number; searchOnly?: boolean } = {}
  ): Promise<AgentReachCheckEnvelope> {
    const timeoutSec = Math.max(10, opts.timeoutSeconds || 45);
    const cliArgs = ['check', ...channels, '--timeout', String(timeoutSec)];
    if (opts.searchOnly) cliArgs.push('--search');

    const { envelope } = await this.spawnCli<AgentReachCheckEnvelope>(cliArgs, {
      timeoutSeconds: timeoutSec * channels.length + 20,
      action: 'check',
    });
    return envelope;
  }

  async browserStatus(): Promise<AgentReachMgmtEnvelope<AgentReachBrowserStatusResult>> {
    const { envelope } = await this.spawnCli<
      AgentReachMgmtEnvelope<AgentReachBrowserStatusResult>
    >(['browser', 'status'], { timeoutSeconds: 20, action: 'browser status' });
    return envelope;
  }

  async login(
    platformOrChannel: SocialPlatform | AgentReachChannelName,
    opts: { importExisting?: boolean; sync?: boolean } = {}
  ): Promise<AgentReachActionEnvelope | AgentReachMgmtEnvelope> {
    const channel =
      platformOrChannel in PLATFORM_TO_AGENT_REACH
        ? PLATFORM_TO_AGENT_REACH[platformOrChannel as SocialPlatform]
        : (platformOrChannel as AgentReachChannelName);

    const cliArgs = ['login', channel];
    if (opts.importExisting) cliArgs.push('--import-existing');
    if (opts.sync) cliArgs.push('--sync');

    const { envelope, stderr, exitCode } = await this.spawnCli<
      AgentReachActionEnvelope | AgentReachMgmtEnvelope
    >(cliArgs, {
      timeoutSeconds: 60,
      channel,
      action: 'login',
    });

    if (!envelope.ok && envelope.error) {
      throw AgentReachIntegrationError.fromUpstreamError({
        rawCode: envelope.error.code,
        message: envelope.error.message || `Failed to initiate Agent Reach login for ${channel}.`,
        hint: envelope.error.hint,
        channel,
        action: 'login',
        exitCode,
        stderr,
      });
    }

    return envelope;
  }

  async logout(
    platformOrChannel: SocialPlatform | AgentReachChannelName
  ): Promise<AgentReachActionEnvelope | AgentReachMgmtEnvelope> {
    const channel =
      platformOrChannel in PLATFORM_TO_AGENT_REACH
        ? PLATFORM_TO_AGENT_REACH[platformOrChannel as SocialPlatform]
        : (platformOrChannel as AgentReachChannelName);

    const { envelope, stderr, exitCode } = await this.spawnCli<
      AgentReachActionEnvelope | AgentReachMgmtEnvelope
    >(['logout', channel], {
      timeoutSeconds: 30,
      channel,
      action: 'logout',
    });

    if (!envelope.ok && envelope.error) {
      throw AgentReachIntegrationError.fromUpstreamError({
        rawCode: envelope.error.code,
        message: envelope.error.message || `Failed to log out ${channel} from Agent Reach.`,
        hint: envelope.error.hint,
        channel,
        action: 'logout',
        exitCode,
        stderr,
      });
    }

    return envelope;
  }
}

export const defaultAgentReachClient = new AgentReachClient();
