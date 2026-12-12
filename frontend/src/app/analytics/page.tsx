'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingPanel,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface PlatformAnalytics {
  platforms: Array<{
    platform: string;
    posts: number;
    analysed: number;
    totalLikes: number;
    totalComments: number;
    scrapedComments?: number;
    agentReachPosts?: number;
    avgEngagementScore: number;
    commentsBreakdown?: Record<string, number>;
  }>;
}

interface TopicAnalytics {
  topicDistribution: Array<{ id: string; name: string; mentionCount: number }>;
  dailyTrends: Array<{ date: string; discoveries: number; avgEngagement: number }>;
  campaignPerformance: Array<{
    id: string;
    name: string;
    status: string;
    visits: number;
    voluntaryRegistrations: number;
  }>;
  reviewPerformance: Array<{ status: string; count: number }>;
}

export default function AnalyticsPage() {
  const { toast } = useToast();
  const [platData, setPlatData] = useState<PlatformAnalytics | null>(null);
  const [topicData, setTopicData] = useState<TopicAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [p, t] = await Promise.all([
        apiFetch<PlatformAnalytics>('/api/analytics/platforms'),
        apiFetch<TopicAnalytics>('/api/analytics/topics'),
      ]);
      setPlatData(p);
      setTopicData(t);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  async function handleExportCsv() {
    try {
      const csv = await apiFetch<string>('/api/analytics/export');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sio-aggregate-analytics.csv';
      a.click();
      URL.revokeObjectURL(url);
      toast('Aggregate CSV report exported.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'CSV export failed.', 'error');
    }
  }

  return (
    <AppShell title="Analytics">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Analytics
          </h1>
          <p className="mt-1 text-xs text-muted">
            Aggregate platform discovery, topic trends, campaign opt-ins, and reviews.
          </p>
        </div>
        <Button variant="white" onClick={handleExportCsv}>
          <Download className="h-3.5 w-3.5" /> Export CSV
        </Button>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadAnalytics} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <h2 className="font-display text-base font-semibold text-white">Discovery by Platform</h2>
            <p className="mb-4 text-[11px] text-muted">Total and analysed posts per source</p>
            {platData && platData.platforms.length > 0 ? (
              <div className="space-y-4">
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={platData.platforms}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                      <XAxis dataKey="platform" stroke="#b5868b" fontSize={10} tickLine={false} axisLine={false} />
                      <YAxis stroke="#b5868b" fontSize={10} allowDecimals={false} tickLine={false} axisLine={false} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#260e11', borderColor: 'rgba(255,255,255,0.12)', borderRadius: '14px', fontSize: 11, color: '#fff' }}
                      />
                      <Bar dataKey="posts" name="Total Posts" fill="#ec5f63" radius={[8, 8, 0, 0]} maxBarSize={44} />
                      <Bar dataKey="analysed" name="Analysed" fill="#f4e59e" radius={[8, 8, 0, 0]} maxBarSize={44} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {platData.platforms.map((p) => (
                    <div key={p.platform} className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] px-3 py-2 text-[11px]">
                      <div className="flex items-center justify-between font-semibold text-white">
                        <span>{p.platform}</span>
                        <span className="text-cream">{p.agentReachPosts ?? 0} via Agent Reach</span>
                      </div>
                      <div className="mt-1 text-muted">
                        Saved comments: {p.scrapedComments ?? 0} · Unsupported:{' '}
                        {p.commentsBreakdown?.UNSUPPORTED ?? 0} · Partial: {p.commentsBreakdown?.PARTIAL ?? 0}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <EmptyState title="No platform data yet" description="Run a monitoring task to populate platform analytics." />
            )}
          </Card>

          <Card>
            <h2 className="font-display text-base font-semibold text-white">
              Daily Discovery & Engagement
            </h2>
            <p className="mb-4 text-[11px] text-muted">14-day published timeline</p>
            {topicData && topicData.dailyTrends.length > 0 ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={topicData.dailyTrends}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="date" stroke="#b5868b" fontSize={10} tickLine={false} axisLine={false} />
                    <YAxis stroke="#b5868b" fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#260e11', borderColor: 'rgba(255,255,255,0.12)', borderRadius: '14px', fontSize: 11, color: '#fff' }}
                    />
                    <Line type="monotone" dataKey="discoveries" stroke="#ec5f63" strokeWidth={2.5} dot={{ r: 3 }} />
                    <Line type="monotone" dataKey="avgEngagement" stroke="#9281f2" strokeWidth={2.5} dot={{ r: 3 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No trend data yet" description="Ingested content dates will chart here." />
            )}
          </Card>

          <Card>
            <h2 className="font-display text-base font-semibold text-white">Topic Distribution</h2>
            <p className="mb-4 text-[11px] text-muted">Top AI-extracted themes</p>
            {topicData && topicData.topicDistribution.length > 0 ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={topicData.topicDistribution} layout="vertical">
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis type="number" stroke="#b5868b" fontSize={10} allowDecimals={false} tickLine={false} axisLine={false} />
                    <YAxis type="category" dataKey="name" width={150} stroke="#b5868b" fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#260e11', borderColor: 'rgba(255,255,255,0.12)', borderRadius: '14px', fontSize: 11, color: '#fff' }}
                    />
                    <Bar dataKey="mentionCount" name="Mentions" fill="#f4e59e" radius={[0, 8, 8, 0]} maxBarSize={24} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No topics yet" description="Run AI analysis to populate topic distribution." />
            )}
          </Card>

          <Card>
            <h2 className="font-display text-base font-semibold text-white">
              Campaigns & Reviews
            </h2>
            <p className="mb-4 text-[11px] text-muted">Voluntary registrations and moderation states</p>
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-xs font-semibold text-[#f2d7da]">Review Statuses</div>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {(topicData?.reviewPerformance || []).map((r) => (
                    <div
                      key={r.status}
                      className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3 text-xs"
                    >
                      <div className="text-[10px] text-muted">{r.status}</div>
                      <div className="font-display text-lg font-bold text-cream">{r.count}</div>
                    </div>
                  ))}
                  {(!topicData || topicData.reviewPerformance.length === 0) && (
                    <div className="col-span-3 text-xs text-muted">No review decisions yet.</div>
                  )}
                </div>
              </div>
              <div>
                <div className="mb-2 text-xs font-semibold text-[#f2d7da]">Campaign Opt-Ins</div>
                {(topicData?.campaignPerformance || []).length === 0 ? (
                  <div className="text-xs text-muted">No campaigns created yet.</div>
                ) : (
                  <div className="space-y-2">
                    {topicData!.campaignPerformance.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-2xl border border-white/[0.07] bg-[#1e0b0e] px-3.5 py-2.5 text-xs"
                      >
                        <span className="text-white">{c.name}</span>
                        <span className="font-medium text-cream">
                          {c.visits} visits · {c.voluntaryRegistrations} opt-ins
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}
    </AppShell>
  );
}
