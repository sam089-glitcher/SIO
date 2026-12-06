'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Brain, ExternalLink, Search } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  LoadingPanel,
  Select,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface DiscoveredItem {
  id: string;
  platform: string;
  postUrl: string;
  title: string | null;
  text: string;
  communityOrChannel: string | null;
  hashtags: string[];
  publishedAt: string;
  processingStatus: string;
  isDuplicate: boolean;
  metadata?: {
    likeCount: number;
    commentCount: number;
    shareCount: number;
    engagementScore: number;
    connectorName: string;
    accessMode: string;
  } | null;
  aiAnalysis?: {
    sentiment: string;
    confidence: number;
    safetyLevel: string;
    primaryTopic?: { name: string } | null;
  } | null;
}

export default function DiscoveryPage() {
  const { toast } = useToast();
  const [items, setItems] = useState<DiscoveredItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [topic, setTopic] = useState('');

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const initialQ = sp.get('q');
    const initialPlat = sp.get('platform');
    if (initialQ) setQ(initialQ);
    if (initialPlat && ['INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X'].includes(initialPlat)) {
      setPlatform(initialPlat);
    }
  }, []);

  const loadContent = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ limit: '40' });
      if (q.trim()) params.set('q', q.trim());
      if (platform !== 'ALL') params.set('platform', platform);
      if (status !== 'ALL') params.set('status', status);
      if (topic.trim()) params.set('topic', topic.trim());

      const res = await apiFetch<{ items: DiscoveredItem[]; pagination: { total: number } }>(
        `/api/content?${params.toString()}`
      );
      setItems(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load discovered content.');
    } finally {
      setLoading(false);
    }
  }, [q, platform, status, topic]);

  useEffect(() => {
    void loadContent();
  }, [loadContent]);

  async function handleRunAI() {
    setAnalyzing(true);
    try {
      const res = await apiFetch<{ analysedCount: number; message?: string }>(
        '/api/ai/analyze',
        { method: 'POST', body: JSON.stringify({}) }
      );
      toast(res.message || `AI processed ${res.analysedCount} record(s).`, 'success');
      await loadContent();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'AI analysis failed.', 'error');
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <AppShell title="Discovery">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Discovery Feed
          </h1>
          <p className="mt-1 text-xs text-muted">
            {total} public post{total === 1 ? '' : 's'} saved from connected social sessions.
          </p>
        </div>
        <Button variant="white" onClick={handleRunAI} loading={analyzing}>
          <Brain className="h-3.5 w-3.5" /> Analyse Pending
        </Button>
      </div>

      <Card className="mb-5 p-4">
        <div className="grid gap-3 md:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              className="pl-9"
              placeholder="Search text or #hashtag..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Select value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="ALL">All Platforms</option>
            <option value="REDDIT">Reddit</option>
            <option value="INSTAGRAM">Instagram</option>
            <option value="LINKEDIN">LinkedIn</option>
            <option value="X">X / Twitter</option>
          </Select>
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="QUEUED">Queued</option>
            <option value="ANALYSED">Analysed</option>
            <option value="FAILED">Failed</option>
          </Select>
          <Input
            placeholder="Filter by topic..."
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
        </div>
      </Card>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadContent} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No posts match your filters"
          description="Run a monitoring task with an active platform session to start gathering posts."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {items.map((item) => (
            <Card key={item.id} className="flex flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{item.platform}</Badge>
                  <span className="text-[11px] text-muted">
                    {item.communityOrChannel || 'Public feed'} · {formatDate(item.publishedAt)}
                  </span>
                  <div className="ml-auto flex gap-1.5">
                    {item.isDuplicate && <Badge tone="warning">Duplicate</Badge>}
                    <Badge
                      tone={
                        item.processingStatus === 'ANALYSED'
                          ? 'success'
                          : item.processingStatus === 'FAILED'
                          ? 'danger'
                          : 'warning'
                      }
                    >
                      {item.processingStatus}
                    </Badge>
                  </div>
                </div>

                {item.title && (
                  <h3 className="mt-3 font-display text-sm font-semibold text-white">
                    {item.title}
                  </h3>
                )}
                <p className="mt-2 line-clamp-4 text-xs leading-relaxed text-[#f2d7da]">
                  {item.text}
                </p>

                {item.hashtags.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {item.hashtags.slice(0, 6).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[10px] text-cream"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-[11px] text-muted">
                <div className="flex flex-wrap items-center gap-3">
                  <span>Likes: {item.metadata?.likeCount ?? 0}</span>
                  <span>Comments: {item.metadata?.commentCount ?? 0}</span>
                  {item.aiAnalysis?.primaryTopic && (
                    <span className="font-medium text-cream">
                      {item.aiAnalysis.primaryTopic.name}
                    </span>
                  )}
                </div>
                <a
                  href={item.postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-white hover:text-accent"
                >
                  Open <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
