'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Globe,
  Lock,
  MonitorCheck,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  X,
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
import { apiFetch, getApiBaseUrl, getStoredToken } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface PlatformBrowserItem {
  id: string;
  platform: 'INSTAGRAM' | 'REDDIT' | 'LINKEDIN' | 'X';
  displayName: string;
  kind: string;
  officialUrl: string;
  loginUrl: string;
  termsNotice: string;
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
  hasEncryptedSession: boolean;
  interactiveWindowOpen: boolean;
  lastSessionCheckAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

interface FrameData {
  url: string;
  title: string;
  imageBase64: string;
  width: number;
  height: number;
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

function sessionTone(status: PlatformBrowserItem['sessionStatus']) {
  if (status === 'ACTIVE') return 'success';
  if (status === 'EXPIRED' || status === 'REAUTH_REQUIRED' || status === 'ERROR') return 'danger';
  return 'default';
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<PlatformBrowserItem | null>(null);

  // Live Interactive Browser Modal state
  const [browserModalItem, setBrowserModalItem] = useState<PlatformBrowserItem | null>(null);
  const [frame, setFrame] = useState<FrameData | null>(null);
  const [savingBrowser, setSavingBrowser] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pendingScrollRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadPlatforms = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ platforms: PlatformBrowserItem[] }>('/api/platforms');
      setPlatforms(res.platforms);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load browser session statuses.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlatforms();
  }, [loadPlatforms]);

  // Low-latency CDP Screencast WebSocket stream (with sequential HTTP fallback if WS unavailable)
  useEffect(() => {
    if (!browserModalItem) return;
    let active = true;
    const plat = browserModalItem.platform.toLowerCase();
    const token = getStoredToken() || '';
    const baseUrl = getApiBaseUrl();
    const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/api/platforms/ws?platform=${encodeURIComponent(
      plat
    )}&token=${encodeURIComponent(token)}`;

    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let wsConnected = false;

    const pollFallback = async () => {
      if (!active || wsConnected) return;
      try {
        const res = await apiFetch<FrameData>(`/api/platforms/${plat}/browser/frame`);
        if (active) setFrame(res);
      } catch {
        // ignore transient errors
      }
      if (active && !wsConnected) {
        fallbackTimer = setTimeout(pollFallback, 500);
      }
    };

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        wsConnected = true;
      };

      ws.onmessage = (ev) => {
        if (!active) return;
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            url?: string;
            imageBase64?: string;
            width?: number;
            height?: number;
          };
          if (msg.type === 'frame' && msg.imageBase64) {
            setFrame({
              url: msg.url || browserModalItem.loginUrl,
              title: browserModalItem.displayName,
              imageBase64: msg.imageBase64,
              width: msg.width || 1280,
              height: msg.height || 800,
            });
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onerror = () => {
        wsConnected = false;
        void pollFallback();
      };

      ws.onclose = () => {
        wsConnected = false;
        if (active) void pollFallback();
      };
    } catch {
      void pollFallback();
    }

    return () => {
      active = false;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [browserModalItem]);

  async function openControlledBrowser(
    item: PlatformBrowserItem,
    endpoint: 'connect' | 'open'
  ) {
    setBusyKey(`${endpoint}:${item.platform}`);
    try {
      await apiFetch(`/api/platforms/${item.platform.toLowerCase()}/${endpoint}`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'embedded' }),
      });
      setFrame(null);
      setBrowserModalItem(item);
      setTimeout(() => viewportRef.current?.focus(), 150);
      await loadPlatforms();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : `Could not open browser for ${item.displayName}.`,
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  }

  function sendBrowserInteraction(payload: Record<string, unknown>) {
    if (!browserModalItem) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }
    void apiFetch<FrameData>(
      `/api/platforms/${browserModalItem.platform.toLowerCase()}/browser/interact`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    )
      .then((next) => setFrame(next))
      .catch(() => {});
  }

  function handleWheelScroll(e: React.WheelEvent<HTMLDivElement>) {
    pendingScrollRef.current.dx += e.deltaX;
    pendingScrollRef.current.dy += e.deltaY;
    if (scrollTimerRef.current) return;
    scrollTimerRef.current = setTimeout(() => {
      const { dx, dy } = pendingScrollRef.current;
      pendingScrollRef.current = { dx: 0, dy: 0 };
      scrollTimerRef.current = null;
      if (dx !== 0 || dy !== 0) {
        sendBrowserInteraction({ type: 'scroll', deltaX: dx, deltaY: dy });
      }
    }, 45);
  }

  function handleImageClick(e: React.MouseEvent<HTMLImageElement>) {
    if (!frame) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * frame.width;
    const y = ((e.clientY - rect.top) / rect.height) * frame.height;
    viewportRef.current?.focus();
    sendBrowserInteraction({ type: 'click', x, y });
  }

  function handleViewportKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!browserModalItem) return;
    if ((e.ctrlKey || e.metaKey) && ['r', 'c', 'v'].includes(e.key.toLowerCase())) {
      if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        navigator.clipboard?.readText().then((txt) => {
          if (txt) sendBrowserInteraction({ type: 'paste', text: txt });
        }).catch(() => {});
      }
      return;
    }

    e.preventDefault();
    const specialKeys = [
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Delete',
      'Home',
      'End',
    ];
    if (specialKeys.includes(e.key)) {
      sendBrowserInteraction({ type: 'press', key: e.key });
    } else if (e.key.length === 1) {
      sendBrowserInteraction({ type: 'type', text: e.key });
    }
  }

  async function handleFinishAndVerify() {
    if (!browserModalItem) return;
    setSavingBrowser(true);
    try {
      const res = await apiFetch<{
        inspection?: {
          loginStatus: string;
          sessionStatus: string;
          collectionVerified: boolean;
          collectionStatus: string;
        };
      }>(`/api/platforms/${browserModalItem.platform.toLowerCase()}/browser/close`, {
        method: 'POST',
      });
      const ins = res.inspection;
      if (ins) {
        toast(
          `${browserModalItem.displayName}: Login=${ins.loginStatus}, Session=${ins.sessionStatus}, Collection=${ins.collectionStatus}`,
          ins.loginStatus === 'LOGGED_IN' ? 'success' : 'info'
        );
      }
      setBrowserModalItem(null);
      setFrame(null);
      await loadPlatforms();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save browser session.', 'error');
    } finally {
      setSavingBrowser(false);
    }
  }

  async function handleVerify(item: PlatformBrowserItem) {
    setBusyKey(`verify:${item.platform}`);
    try {
      const res = await apiFetch<{
        inspection: {
          loginStatus: string;
          sessionStatus: string;
          collectionVerified: boolean;
          collectionStatus: string;
        };
      }>(`/api/platforms/${item.platform.toLowerCase()}/verify`, { method: 'POST' });

      const ins = res.inspection;
      toast(
        `${item.displayName}: Login=${ins.loginStatus}, Session=${ins.sessionStatus}, Collection=${ins.collectionStatus}`,
        ins.loginStatus === 'LOGGED_IN' && ins.collectionVerified ? 'success' : 'info'
      );
      await loadPlatforms();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Session verification failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDisconnect() {
    if (!disconnectTarget) return;
    setBusyKey(`disconnect:${disconnectTarget.platform}`);
    try {
      await apiFetch(`/api/platforms/${disconnectTarget.id}`, { method: 'DELETE' });
      toast(`${disconnectTarget.displayName} browser session disconnected and wiped.`, 'success');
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
            Connected Accounts
          </h1>
          <p className="mt-1 text-xs text-muted">
            Sign in inside the built-in browser window. Passwords are never saved.
          </p>
        </div>
        <Button variant="white" onClick={loadPlatforms} loading={loading}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      <div className="mb-6 flex items-start gap-3 rounded-[22px] border border-white/[0.08] bg-white/[0.04] p-4">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cream" />
        <div className="text-xs leading-relaxed text-[#eed1d4]">
          <b className="text-white">How it works:</b> Use <b>Connect Account</b> to sign in, then{' '}
          <b>Verify Session</b> to confirm public posts can be collected safely.
        </div>
      </div>

      {loading ? (
        <LoadingPanel label="Loading encrypted browser session states..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadPlatforms} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {platforms.map((item) => {
            const vis = PLATFORM_VISUALS[item.platform];
            const isExpiredOrChallenge =
              item.loginStatus === 'EXPIRED' ||
              item.loginStatus === 'CHALLENGE_REQUIRED' ||
              item.sessionStatus === 'REAUTH_REQUIRED' ||
              item.sessionStatus === 'EXPIRED';

            return (
              <Card key={item.platform} className="flex flex-col justify-between">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div
                        className={`grid h-10 w-10 place-items-center rounded-xl font-display text-sm font-bold ${vis.accentClass}`}
                      >
                        {vis.badge}
                      </div>
                      <div>
                        <h3 className="font-display text-base font-semibold">
                          {item.displayName}
                        </h3>
                        <div className="text-[11px] text-muted">{item.officialUrl}</div>
                      </div>
                    </div>
                    {item.interactiveWindowOpen && (
                      <Button
                        size="sm"
                        variant="subtle"
                        onClick={() => setBrowserModalItem(item)}
                      >
                        Resume Browser Login
                      </Button>
                    )}
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-[#f2d7da]">{item.termsNotice}</p>

                  <div className="mt-4 grid grid-cols-1 gap-2 rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 text-xs sm:grid-cols-3">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">
                        Login
                      </div>
                      <div className="mt-1">
                        <Badge tone={loginTone(item.loginStatus)}>{item.loginStatus}</Badge>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">
                        Session
                      </div>
                      <div className="mt-1">
                        <Badge tone={sessionTone(item.sessionStatus)}>{item.sessionStatus}</Badge>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted">
                        Collection
                      </div>
                      <div className="mt-1">
                        <Badge tone={collectionTone(item.collectionStatus)}>
                          {item.collectionVerified && <CheckCircle2 className="h-3 w-3" />}
                          {item.collectionStatus}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                    <span>Last Sync: {formatDate(item.lastSyncedAt)}</span>
                    <span>Last Check: {formatDate(item.lastSessionCheckAt)}</span>
                  </div>

                  {item.permissions.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {item.permissions.map((perm) => (
                        <Badge key={perm} tone="info">
                          {perm}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {(isExpiredOrChallenge || item.lastError) && (
                    <div className="mt-3 flex items-start gap-2 rounded-2xl border border-[#735531] bg-[#4f3a23]/60 px-3 py-2 text-[11px] text-cream">
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cream" />
                      <span>
                        {item.lastError ||
                          'Session expired or verification challenge detected. Use Connect Account to sign in again.'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
                  <Button
                    size="sm"
                    variant="white"
                    onClick={() => openControlledBrowser(item, 'connect')}
                    loading={busyKey === `connect:${item.platform}`}
                  >
                    <Globe className="h-3.5 w-3.5" />{' '}
                    {isExpiredOrChallenge ? 'Re-Authenticate' : 'Connect Account'}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openControlledBrowser(item, 'open')}
                    loading={busyKey === `open:${item.platform}`}
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open Site
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => handleVerify(item)}
                    loading={busyKey === `verify:${item.platform}`}
                  >
                    <MonitorCheck className="h-3.5 w-3.5" /> Verify
                  </Button>
                  {(item.hasEncryptedSession || item.loginStatus !== 'DISCONNECTED') && (
                    <Button
                      size="sm"
                      variant="danger"
                      className="ml-auto"
                      onClick={() => setDisconnectTarget(item)}
                      loading={busyKey === `disconnect:${item.platform}`}
                    >
                      <Unplug className="h-3.5 w-3.5" /> Disconnect
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Controlled Interactive Playwright Browser Login Modal */}
      {browserModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#180709]/85 p-3 backdrop-blur-sm">
          <div className="flex max-h-[95vh] w-full max-w-5xl flex-col overflow-hidden rounded-[26px] border border-white/15 bg-card shadow-2xl">
            <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-surface px-4 py-3">
              <div className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-cream" />
                <span className="font-display text-sm font-semibold text-white">
                  {browserModalItem.displayName} · Controlled Browser
                </span>
              </div>
              <div className="flex flex-1 items-center gap-1.5 rounded-full border border-white/10 bg-[#1e0b0e] px-3 py-1.5 text-[11px] text-[#f2d7da]">
                <button
                  onClick={() => void sendBrowserInteraction({ type: 'back' })}
                  className="rounded-full p-0.5 text-muted hover:text-white"
                  title="Back"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => void sendBrowserInteraction({ type: 'reload' })}
                  className="rounded-full p-0.5 text-muted hover:text-white"
                  title="Reload"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
                <span className="truncate font-mono text-[11px] text-muted">
                  {frame?.url || browserModalItem.loginUrl}
                </span>
              </div>
              <Button
                size="sm"
                variant="white"
                onClick={handleFinishAndVerify}
                loading={savingBrowser}
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Done · Save Session
              </Button>
              <button
                onClick={() => {
                  setBrowserModalItem(null);
                  setFrame(null);
                }}
                className="rounded-full p-1.5 text-muted hover:bg-white/10 hover:text-white"
                title="Hide window (keeps session open)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="border-b border-white/[0.07] bg-[#2e1216] px-4 py-1.5 text-[11px] text-[#f2d7da]">
              Click inside the page below to focus an input field, then type normally (supports
              Ctrl+V paste, Enter, Tab, 2FA &amp; CAPTCHA). When signed in, click{' '}
              <b className="text-cream">Done · Save Session</b>.
            </div>

            <div
              ref={viewportRef}
              tabIndex={0}
              onKeyDown={handleViewportKeyDown}
              onWheel={handleWheelScroll}
              className="relative flex-1 overflow-auto bg-[#180709] outline-none focus:ring-2 focus:ring-accent/40"
            >
              {frame ? (
                <img
                  src={`data:image/jpeg;base64,${frame.imageBase64}`}
                  alt={`${browserModalItem.displayName} live session`}
                  onClick={handleImageClick}
                  draggable={false}
                  className="mx-auto block w-full max-w-[1280px] cursor-pointer select-none"
                />
              ) : (
                <div className="py-24">
                  <LoadingPanel label={`Loading ${browserModalItem.displayName} official website...`} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        title={`Disconnect ${disconnectTarget?.displayName || 'Account'}?`}
        description="This permanently wipes the encrypted browser session cookies and deletes the local persistent browser profile for this platform."
        confirmLabel="Disconnect Account"
        danger
        onConfirm={handleDisconnect}
        onCancel={() => setDisconnectTarget(null)}
      />
    </AppShell>
  );
}
