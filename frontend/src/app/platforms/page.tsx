'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Globe,
  Info,
  MonitorCheck,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Unplug,
} from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorBanner,
  LoadingPanel,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/utils';

type CapabilityStatus =
  | 'AVAILABLE'
  | 'AUTHENTICATION_REQUIRED'
  | 'EXPERIMENTAL'
  | 'UNSUPPORTED'
  | 'UPSTREAM_ERROR';

interface CapabilityOperation {
  operation: string;
  label: string;
  agentReachAction: string | null;
  status: CapabilityStatus;
  requiresAuth: string;
  notes: string;
}

interface AgentReachMeta {
  installed: boolean;
  version: string | null;
  checkedAt?: string;
  browser?: {
    backend?: string | null;
    running?: boolean;
    opencli_connected?: boolean | null;
    extension_version?: string | null;
  } | null;
  rawError?: string | null;
}

interface PlatformBrowserItem {
  id: string;
  platform: 'INSTAGRAM' | 'REDDIT' | 'LINKEDIN' | 'X';
  channel?: string;
  supportLevel?: 'default' | 'optional' | 'experimental';
  displayName: string;
  kind: string;
  officialUrl: string;
  loginUrl: string;
  termsNotice: string;
  limitations?: string[];
  capabilities?: CapabilityOperation[];
  capabilityStatus?: CapabilityStatus;
  doctorStatus?: string;
  agentReachInstalled?: boolean;
  problems?: string[];
  hint?: string | null;
  hostSessionWarning?: string;
  status: string;
  accessMode: string;
  loginStatus: 'DISCONNECTED' | 'AWAITING_MANUAL_LOGIN' | 'LOGGED_IN' | 'EXPIRED' | 'CHALLENGE_REQUIRED';
  sessionStatus: 'NONE' | 'ACTIVE' | 'EXPIRED' | 'REAUTH_REQUIRED' | 'ERROR';
  collectionVerified: boolean;
  collectionStatus:
    | 'NOT_VERIFIED'
    | 'VERIFIED_ACCESSIBLE'
    | 'RESTRICTED_BY_PLATFORM'
    | 'RATE_LIMITED'
    | 'CAPTCHA_BLOCKED';
  accountLabel: string | null;
  permissions: string[];
  lastSessionCheckAt: string | null;
  lastDiagnosticAt?: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

const PLATFORM_VISUALS: Record<
  PlatformBrowserItem['platform'],
  { badge: string; accentClass: string }
> = {
  INSTAGRAM: { badge: 'IG', accentClass: 'bg-gradient-to-br from-[#ec5f63] to-[#9b2f3b] text-white' },
  REDDIT: { badge: 'r/', accentClass: 'bg-gradient-to-br from-[#e88a55] to-[#964222] text-white' },
  LINKEDIN: { badge: 'in', accentClass: 'bg-gradient-to-br from-[#9281f2] to-[#4f429c] text-white' },
  X: { badge: '𝕏', accentClass: 'bg-gradient-to-br from-[#6d4248] to-[#34181d] text-white' },
};

function loginTone(status: PlatformBrowserItem['loginStatus']) {
  if (status === 'LOGGED_IN') return 'success';
  if (status === 'AWAITING_MANUAL_LOGIN') return 'info';
  if (status === 'EXPIRED' || status === 'CHALLENGE_REQUIRED') return 'danger';
  return 'default';
}

function capabilityTone(status?: CapabilityStatus | string) {
  if (status === 'AVAILABLE') return 'success';
  if (status === 'EXPERIMENTAL') return 'warning';
  if (status === 'AUTHENTICATION_REQUIRED') return 'info';
  if (status === 'UNSUPPORTED') return 'default';
  return 'danger';
}

function collectionTone(status: PlatformBrowserItem['collectionStatus']) {
  if (status === 'VERIFIED_ACCESSIBLE') return 'success';
  if (
    status === 'RESTRICTED_BY_PLATFORM' ||
    status === 'RATE_LIMITED' ||
    status === 'CAPTCHA_BLOCKED'
  ) {
    return 'warning';
  }
  return 'default';
}

export default function PlatformsPage() {
  const { toast } = useToast();
  const [platforms, setPlatforms] = useState<PlatformBrowserItem[]>([]);
  const [agentReach, setAgentReach] = useState<AgentReachMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<PlatformBrowserItem | null>(null);

  const loadPlatforms = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ platforms: PlatformBrowserItem[]; agentReach?: AgentReachMeta }>(
        '/api/platforms'
      );
      setPlatforms(res.platforms);
      setAgentReach(res.agentReach || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Agent Reach platform status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlatforms();
  }, [loadPlatforms]);

  async function handleOpenAgentReachLogin(item: PlatformBrowserItem, importExisting = false) {
    const key = `${importExisting ? 'import' : 'connect'}:${item.platform}`;
    setBusyKey(key);
    try {
      const res = await apiFetch<{ url?: string; message?: string }>(
        `/api/platforms/${item.platform.toLowerCase()}/connect`,
        {
          method: 'POST',
          body: JSON.stringify({ importExisting }),
        }
      );
      toast(
        res.message ||
          `Agent Reach browser opened for ${item.displayName}. Sign in there, then click Verify.`,
        'info'
      );
      await loadPlatforms();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : `Could not start login for ${item.displayName}.`,
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleVerify(item: PlatformBrowserItem) {
    setBusyKey(`verify:${item.platform}`);
    try {
      const res = await apiFetch<{
        inspection?: {
          loginStatus: string;
          collectionStatus: string;
          capabilityStatus?: string;
          collectionVerified: boolean;
          errorMessage?: string;
        };
      }>(`/api/platforms/${item.platform.toLowerCase()}/verify`, {
        method: 'POST',
        body: JSON.stringify({ live: true }),
      });

      const ins = res.inspection;
      if (ins) {
        toast(
          `${item.displayName}: ${ins.capabilityStatus || ins.collectionStatus}${ins.errorMessage ? ` — ${ins.errorMessage}` : ''}`,
          ins.collectionVerified ? 'success' : 'info'
        );
      }
      await loadPlatforms();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Live Agent Reach verification failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDisconnect() {
    if (!disconnectTarget) return;
    setBusyKey(`disconnect:${disconnectTarget.platform}`);
    try {
      await apiFetch(`/api/platforms/${disconnectTarget.id}`, { method: 'DELETE' });
      toast(`${disconnectTarget.displayName} session cleared via Agent Reach logout.`, 'success');
      setDisconnectTarget(null);
      await loadPlatforms();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to disconnect account.', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <AppShell title="Platforms">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Agent Reach Connectors
          </h1>
          <p className="mt-1 text-xs text-muted">
            Backed by official <span className="font-mono text-cream">Panniantong/Agent-Reach</span> CLI. Only verified platform operations are enabled.
          </p>
        </div>
        <Button variant="white" onClick={loadPlatforms} loading={loading}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh Diagnostics
        </Button>
      </div>

      <div className="mb-6 grid gap-3 lg:grid-cols-12">
        <div className="flex items-start gap-3 rounded-[22px] border border-white/[0.08] bg-white/[0.04] p-4 lg:col-span-7">
          {agentReach?.installed ? (
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#b8f0c0]" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#ffb4be]" />
          )}
          <div className="text-xs leading-relaxed text-[#eed1d4]">
            <div className="flex flex-wrap items-center gap-2">
              <b className="text-white">
                {agentReach?.installed
                  ? `Agent Reach v${agentReach.version || '1.6.1'} Ready`
                  : 'Agent Reach CLI Not Installed'}
              </b>
              {agentReach?.browser?.backend && (
                <Badge tone={agentReach.browser.opencli_connected ? 'success' : 'warning'}>
                  Browser: {agentReach.browser.backend}
                  {agentReach.browser.opencli_connected ? ' · OpenCLI Connected' : ''}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-[11px] text-muted">
              {agentReach?.installed
                ? 'Click "Login in Agent Reach" to open the dedicated Reach browser window, sign in once on the platform, then click "Verify (Live Check)" to test extraction.'
                : agentReach?.rawError || 'Install Agent Reach from GitHub using uv before running platform checks.'}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-[22px] border border-white/[0.08] bg-[#1e0b0e] p-4 lg:col-span-5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-cream" />
          <div className="text-[11px] leading-relaxed text-[#f2d7da]">
            <b className="text-white">Host-Level Session Model:</b> Agent Reach stores logins per host under{' '}
            <span className="font-mono text-cream">~/.agent-reach/</span> rather than per organisation browser sandboxes.
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingPanel label="Reading Agent Reach doctor & platform status..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadPlatforms} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {platforms.map((item) => {
            const vis = PLATFORM_VISUALS[item.platform];
            const needsLoginOrChallenge =
              item.capabilityStatus === 'AUTHENTICATION_REQUIRED' ||
              item.loginStatus === 'EXPIRED' ||
              item.loginStatus === 'CHALLENGE_REQUIRED' ||
              item.sessionStatus === 'REAUTH_REQUIRED' ||
              Boolean(item.lastError);

            return (
              <Card key={item.platform} className="flex flex-col justify-between">
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className={`grid h-10 w-10 place-items-center rounded-xl font-display text-sm font-bold ${vis.accentClass}`}
                      >
                        {vis.badge}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-base font-semibold">{item.displayName}</h3>
                          {item.supportLevel && (
                            <Badge tone={item.supportLevel === 'experimental' ? 'warning' : 'default'}>
                              {item.supportLevel}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-muted">{item.officialUrl}</div>
                      </div>
                    </div>
                    <Badge tone={capabilityTone(item.capabilityStatus)}>
                      {item.capabilityStatus || 'NOT_VERIFIED'}
                    </Badge>
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-[#f2d7da]">{item.termsNotice}</p>

                  <div className="mt-4 grid grid-cols-1 gap-2 rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 text-xs sm:grid-cols-3">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">Doctor / Auth</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge tone={loginTone(item.loginStatus)}>{item.loginStatus}</Badge>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">Doctor State</div>
                      <div className="mt-1">
                        <Badge tone={item.doctorStatus === 'ready' || item.doctorStatus === 'search_ready' ? 'success' : 'default'}>
                          {item.doctorStatus || 'unknown'}
                        </Badge>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">Collection</div>
                      <div className="mt-1">
                        <Badge tone={collectionTone(item.collectionStatus)}>
                          {item.collectionVerified && <CheckCircle2 className="h-3 w-3" />}
                          {item.collectionStatus}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  {/* Verified Capability Matrix per platform */}
                  {item.capabilities && item.capabilities.length > 0 && (
                    <div className="mt-4 rounded-2xl border border-white/[0.06] bg-black/20 p-3">
                      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
                        Agent Reach Capability Matrix
                      </div>
                      <div className="space-y-1.5">
                        {item.capabilities.map((op) => (
                          <div
                            key={op.operation}
                            className="flex items-start justify-between gap-2 text-[11px]"
                            title={op.notes}
                          >
                            <div className="text-[#f2d7da]">
                              <span className="font-medium text-white">{op.label}</span>
                              {op.agentReachAction && (
                                <span className="ml-1.5 font-mono text-[10px] text-muted">
                                  ({item.channel} {op.agentReachAction})
                                </span>
                              )}
                            </div>
                            <Badge tone={capabilityTone(op.status)}>{op.status}</Badge>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {item.limitations && item.limitations.length > 0 && (
                    <ul className="mt-3 space-y-1 text-[11px] text-muted">
                      {item.limitations.map((lim) => (
                        <li key={lim}>• {lim}</li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                    <span>Last Sync: {formatDate(item.lastSyncedAt)}</span>
                    <span>Last Diagnostic: {formatDate(item.lastDiagnosticAt || item.lastSessionCheckAt)}</span>
                  </div>

                  {needsLoginOrChallenge && (
                    <div className="mt-3 flex items-start gap-2 rounded-2xl border border-[#735531] bg-[#4f3a23]/60 px-3 py-2 text-[11px] text-cream">
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cream" />
                      <div>
                        <div>
                          {item.lastError ||
                            item.hint ||
                            `Authentication may be required for ${item.displayName}.`}
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-white/80">
                          CLI alternative: agent-reach login {item.channel}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
                  <Button
                    size="sm"
                    variant="white"
                    onClick={() => void handleOpenAgentReachLogin(item, false)}
                    loading={busyKey === `connect:${item.platform}`}
                    disabled={!agentReach?.installed}
                  >
                    <Globe className="h-3.5 w-3.5" /> Login in Agent Reach
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleOpenAgentReachLogin(item, true)}
                    loading={busyKey === `import:${item.platform}`}
                    disabled={!agentReach?.installed}
                    title="Ask Agent Reach to reuse/sync your local Chrome login if present"
                  >
                    <Terminal className="h-3.5 w-3.5" /> Import Session
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => void handleVerify(item)}
                    loading={busyKey === `verify:${item.platform}`}
                    disabled={!agentReach?.installed}
                  >
                    <MonitorCheck className="h-3.5 w-3.5" /> Verify (Live Check)
                  </Button>
                  <a
                    href={item.officialUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1 rounded-full border border-white/10 px-3 text-[11px] text-muted hover:text-white"
                  >
                    Site <ExternalLink className="h-3 w-3" />
                  </a>
                  <Button
                    size="sm"
                    variant="danger"
                    className="ml-auto"
                    onClick={() => setDisconnectTarget(item)}
                    loading={busyKey === `disconnect:${item.platform}`}
                    disabled={!agentReach?.installed}
                  >
                    <Unplug className="h-3.5 w-3.5" /> Logout
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        title={`Log out ${disconnectTarget?.displayName || 'Channel'} from Agent Reach?`}
        description="This runs `agent-reach logout <channel>` to clear site cookies inside the Agent Reach dedicated browser profile without wiping other channels."
        confirmLabel="Logout Channel"
        danger
        onConfirm={handleDisconnect}
        onCancel={() => setDisconnectTarget(null)}
      />
    </AppShell>
  );
}
