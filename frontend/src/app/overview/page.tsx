'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ChevronRight,
  Flame,
  Inbox,
  ListChecks,
  MessageCircle,
  Plug,
  Plus,
  Radar,
  Sparkles,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AppShell } from '@/components/AppShell';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  LoadingPanel,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface OverviewResponse {
  kpis: {
    totalDiscoveredPosts: number;
    connectedPlatforms: number;
    activeMonitoringTasks: number;
    processingJobs: number;
    topicsIdentified: number;
    pendingHumanReviews: number;
    weeklyDiscoveredTotal: number;
  };
  weeklyActivity: Array<{ date: string; count: number }>;
  platformStats: Array<{ platform: string; count: number }>;
  recentJobs: Array<{
    id: string;
    jobType: string;
    status: string;
    createdAt: string;
    errorMessage?: string | null;
    task?: { name: string } | null;
  }>;
  recentAuditLogs: Array<{
    id: string;
    action: string;
    resourceType: string;
    createdAt: string;
    user?: { fullName: string } | null;
  }>;
}

const PLATFORM_META: Record<
  string,
  { label: string; symbol: string; gradient: string }
> = {
  INSTAGRAM: {
    label: 'Instagram',
    symbol: 'IG',
    gradient: 'from-[#6a263b] via-[#3c1522] to-[#240c12]',
  },
  REDDIT: {
    label: 'Reddit',
    symbol: 'r/',
    gradient: 'from-[#6b2e21] via-[#3e1915] to-[#240c12]',
  },
  LINKEDIN: {
    label: 'LinkedIn',
    symbol: 'in',
    gradient: 'from-[#2e2958] via-[#261838] to-[#240c12]',
  },
  X: {
    label: 'X / Twitter',
    symbol: '𝕏',
    gradient: 'from-[#4a262c] via-[#31151a] to-[#240c12]',
  },
};

export default function OverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [leadCount, setLeadCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [res, leadsRes] = await Promise.all([
        apiFetch<OverviewResponse>('/api/analytics/overview'),
        apiFetch<{ leads: Array<{ status: string }> }>('/api/leads').catch(() => ({ leads: [] })),
      ]);
      setData(res);
      setLeadCount(leadsRes.leads.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const latestJob = data?.recentJobs[0];
  const countsMap = new Map(
    (data?.platformStats || []).map((p) => [p.platform, p.count])
  );

  return (
    <AppShell title="Overview">
      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadOverview} />
      ) : data ? (
        <div className="space-y-6">
          {/* Top Row: Coral Featured Card + Stacked Quick Access Cards */}
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="relative overflow-hidden rounded-[28px] bg-gradient-to-br from-[#e26c67] via-[#cf5356] to-[#982f39] p-7 shadow-xl shadow-black/25 lg:col-span-8">
              {/* Soft decorative orb */}
              <div className="pointer-events-none -right-12 -top-12 hidden h-64 w-64 rounded-full bg-gradient-to-br from-[#f4e59e]/45 via-[#fff]/15 to-transparent blur-xl sm:block sm:absolute" />
              <div className="pointer-events-none absolute -bottom-16 right-12 h-52 w-52 rounded-full bg-[#240d10]/30 blur-2xl" />

              <div className="relative z-10 flex h-full flex-col justify-between gap-6">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-cream px-3 py-1 text-[11px] font-bold text-[#240d10] shadow-sm">
                      <Flame className="h-3.5 w-3.5 text-[#cc474b]" /> Live Pipeline
                    </span>
                    <span className="rounded-full bg-black/20 px-3 py-1 text-[11px] font-medium text-white/90">
                      {data.kpis.connectedPlatforms}/4 Connected
                    </span>
                  </div>

                  <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
                    Social Intelligence
                  </h1>
                  <p className="mt-2 max-w-lg text-xs leading-relaxed text-white/85">
                    {data.kpis.totalDiscoveredPosts} posts collected ({data.kpis.weeklyDiscoveredTotal} this
                    week), {data.kpis.activeMonitoringTasks} active monitoring task(s), and{' '}
                    {data.kpis.pendingHumanReviews} item(s) waiting in human review.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-2">
                    <div className="flex -space-x-2">
                      {(['INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X'] as const).map((plat) => (
                        <span
                          key={plat}
                          className="grid h-8 w-8 place-items-center rounded-full border-2 border-[#c84b4f] bg-[#260e11] text-[10px] font-bold text-white"
                        >
                          {PLATFORM_META[plat].symbol}
                        </span>
                      ))}
                    </div>
                    <span className="ml-1 rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#240d10]">
                      +{data.kpis.topicsIdentified} Topics
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <Link href="/leads">
                      <Button
                        variant="outline"
                        size="md"
                        className="border-white/30 bg-black/20 text-white hover:bg-black/35"
                      >
                        <MessageCircle className="h-3.5 w-3.5" /> Comment Leads ({leadCount})
                      </Button>
                    </Link>
                    <Link href="/tasks?create=1">
                      <Button variant="white" size="md">
                        <Plus className="h-3.5 w-3.5" /> New Task
                      </Button>
                    </Link>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 lg:col-span-4">
              {[
                {
                  href: '/platforms',
                  title: 'Connected Accounts',
                  sub: `${data.kpis.connectedPlatforms} of 4 browser sessions active`,
                  icon: Plug,
                  badgeBg: 'bg-gradient-to-br from-[#ec5f63] to-[#9b2f3b]',
                },
                {
                  href: '/leads',
                  title: 'Comment Leads',
                  sub: `${leadCount} high-intent inquiries ready`,
                  icon: MessageCircle,
                  badgeBg: 'bg-gradient-to-br from-[#f4e59e] to-[#d99d4c] text-[#240d10]',
                },
                {
                  href: '/review',
                  title: 'Human Review',
                  sub: `${data.kpis.pendingHumanReviews} pending moderation items`,
                  icon: Inbox,
                  badgeBg: 'bg-gradient-to-br from-[#9281f2] to-[#5644ab]',
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="group flex flex-1 items-center gap-3.5 rounded-[22px] border border-white/[0.07] bg-card/90 px-4 py-3.5 transition hover:border-white/20 hover:bg-[#331419]"
                  >
                    <div
                      className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl text-white shadow-md ${item.badgeBg}`}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-sm font-semibold text-white">
                        {item.title}
                      </div>
                      <div className="truncate text-[11px] text-muted">{item.sub}</div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted transition group-hover:translate-x-0.5 group-hover:text-white" />
                  </Link>
                );
              })}
            </div>
          </div>

          {/* Middle & Bottom Row: Channels + Recent Activity vs "Your Statistics" Orb */}
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="flex flex-col gap-5 lg:col-span-8">
              <div>
                <div className="mb-3 flex items-center justify-between px-1">
                  <h2 className="font-display text-base font-semibold text-white">
                    Channels
                  </h2>
                  <Link
                    href="/discovery"
                    className="text-xs font-medium text-muted transition hover:text-white"
                  >
                    See More →
                  </Link>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
                  {(['INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X'] as const).map((plat) => {
                    const meta = PLATFORM_META[plat];
                    const count = countsMap.get(plat) || 0;
                    return (
                      <Link
                        key={plat}
                        href={`/discovery?platform=${plat}`}
                        className={`group relative flex flex-col justify-between overflow-hidden rounded-[24px] border border-white/[0.08] bg-gradient-to-br ${meta.gradient} p-4 transition hover:-translate-y-0.5 hover:border-white/25`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="grid h-9 w-9 place-items-center rounded-full bg-white/15 font-display text-xs font-bold text-white">
                            {meta.symbol}
                          </span>
                          <span className="grid h-8 w-8 place-items-center rounded-full bg-white/95 text-[#240d10] opacity-85 transition group-hover:opacity-100">
                            <ArrowRight className="h-3.5 w-3.5" />
                          </span>
                        </div>
                        <div className="mt-7">
                          <div className="font-display text-sm font-semibold text-white">
                            {meta.label}
                          </div>
                          <div className="mt-0.5 text-[11px] text-white/75">
                            {count} discovered post{count === 1 ? '' : 's'}
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>

              {/* Last Run / Latest Activity Horizontal Banner */}
              <div>
                <div className="mb-3 flex items-center justify-between px-1">
                  <h2 className="font-display text-base font-semibold text-white">
                    Latest Activity
                  </h2>
                  <Link
                    href="/tasks"
                    className="text-xs font-medium text-muted transition hover:text-white"
                  >
                    See More →
                  </Link>
                </div>

                <div className="relative overflow-hidden rounded-[24px] border border-white/[0.08] bg-gradient-to-r from-[#b94449]/75 via-[#4e1b22] to-[#260e11] p-4 shadow-lg">
                  {latestJob ? (
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5">
                        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white text-accent shadow">
                          <Radar className="h-5 w-5" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-display text-sm font-semibold text-white">
                              {latestJob.task?.name || latestJob.jobType}
                            </span>
                            <Badge
                              tone={
                                latestJob.status === 'COMPLETED'
                                  ? 'success'
                                  : latestJob.status === 'FAILED'
                                  ? 'danger'
                                  : 'warning'
                              }
                            >
                              {latestJob.status}
                            </Badge>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#eed1d4]">
                            {latestJob.jobType.replaceAll('_', ' ')} · {formatDate(latestJob.createdAt)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <Link href="/tasks">
                          <Button variant="white" size="sm">
                            Open Tasks <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-4 py-1">
                      <div className="text-xs text-[#f2d7da]">
                        No runs yet. Create a monitoring task to start collecting posts & comments.
                      </div>
                      <Link href="/tasks?create=1">
                        <Button variant="white" size="sm">
                          <Plus className="h-3.5 w-3.5" /> Start Task
                        </Button>
                      </Link>
                    </div>
                  )}
                </div>
              </div>

              {/* Clean Compact Weekly Bar Chart */}
              <Card>
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white">
                      Weekly Discovery
                    </h3>
                    <p className="text-[11px] text-muted">Posts saved over the last 7 days</p>
                  </div>
                  <Badge tone="warning">PostgreSQL Live</Badge>
                </div>
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.weeklyActivity}>
                      <XAxis dataKey="date" stroke="#b5868b" fontSize={10} tickLine={false} axisLine={false} />
                      <YAxis stroke="#b5868b" fontSize={10} allowDecimals={false} tickLine={false} axisLine={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#260e11',
                          borderColor: 'rgba(255,255,255,0.12)',
                          borderRadius: '14px',
                          fontSize: 11,
                          color: '#fff',
                        }}
                      />
                      <Bar dataKey="count" fill="#ec5f63" radius={[8, 8, 8, 8]} maxBarSize={40} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>
            </div>

            {/* Right Column: "Your Statistics" Glowing Orb Widget */}
            <div className="lg:col-span-4">
              <div className="mb-3 flex items-center justify-between px-1">
                <h2 className="font-display text-base font-semibold text-white">
                  Your Statistics
                </h2>
                <Link
                  href="/analytics"
                  className="text-muted transition hover:text-white"
                  title="Open Analytics"
                >
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>

              <div className="flex flex-col items-center justify-between rounded-[28px] border border-white/[0.08] bg-gradient-to-b from-[#3b151e] via-[#270e14] to-[#1e0a0e] p-6 shadow-xl">
                <div className="relative my-5 grid h-52 w-52 place-items-center">
                  {/* Multi-tone organic blurred petals inspired by reference orb */}
                  <div className="absolute inset-2 rounded-[44%] bg-gradient-to-tr from-[#ec5f63] via-[#f4e59e] to-[#9281f2] opacity-80 blur-md" />
                  <div className="absolute inset-4 rotate-45 rounded-[42%] bg-gradient-to-bl from-[#9281f2] via-[#ec5f63] to-[#f4e59e] opacity-85" />
                  <div className="relative z-10 flex h-36 w-36 flex-col items-center justify-center rounded-full border border-white/10 bg-[#230c10] text-center shadow-2xl">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted">
                      Total Posts
                    </span>
                    <span className="mt-1 font-display text-3xl font-bold tracking-tight text-white">
                      {data.kpis.totalDiscoveredPosts}
                    </span>
                  </div>
                </div>

                <div className="mt-4 grid w-full grid-cols-3 gap-3 text-center">
                  <Link href="/tasks" className="group flex flex-col items-center">
                    <span className="grid h-12 w-12 place-items-center rounded-full bg-accent text-white shadow-lg shadow-[#ec5f63]/25 transition group-hover:scale-105">
                      <ListChecks className="h-5 w-5" />
                    </span>
                    <span className="mt-2 font-display text-sm font-bold text-white">
                      {data.kpis.activeMonitoringTasks}
                    </span>
                    <span className="text-[10px] text-muted">Tasks</span>
                  </Link>

                  <Link href="/intelligence" className="group flex flex-col items-center">
                    <span className="grid h-12 w-12 place-items-center rounded-full bg-cream text-[#240d10] shadow-lg shadow-[#f4e59e]/20 transition group-hover:scale-105">
                      <Sparkles className="h-5 w-5" />
                    </span>
                    <span className="mt-2 font-display text-sm font-bold text-white">
                      {data.kpis.topicsIdentified}
                    </span>
                    <span className="text-[10px] text-muted">Topics</span>
                  </Link>

                  <Link href="/review" className="group flex flex-col items-center">
                    <span className="grid h-12 w-12 place-items-center rounded-full bg-lavender text-white shadow-lg shadow-[#9281f2]/25 transition group-hover:scale-105">
                      <Inbox className="h-5 w-5" />
                    </span>
                    <span className="mt-2 font-display text-sm font-bold text-white">
                      {data.kpis.pendingHumanReviews}
                    </span>
                    <span className="text-[10px] text-muted">Reviews</span>
                  </Link>
                </div>

                <div className="mt-6 w-full rounded-2xl border border-white/[0.06] bg-white/[0.03] px-4 py-3 text-center text-[11px] text-muted">
                  Queued jobs: <b className="text-white">{data.kpis.processingJobs}</b> · Weekly:{' '}
                  <b className="text-cream">{data.kpis.weeklyDiscoveredTotal}</b>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
