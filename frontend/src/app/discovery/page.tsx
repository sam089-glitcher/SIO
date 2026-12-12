'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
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
  _count?: { comments: number };
  metadata?: {
    likeCount: number;
    commentCount: number;
    shareCount: number;
    engagementScore: number;
    connectorName: string;
    accessMode: string;
    sourceProvider?: string;
    sourceBackend?: string | null;
    commentsExtractionStatus?: string;
  } | null;
  aiAnalysis?: {
    sentiment: string;
    confidence: number;
    safetyLevel: string;
    primaryTopic?: { name: string } | null;
  } | null;
}

interface ScrapedComment {
  id: string; text: string; likeCount: number; publishedAt: string;
  metadata?: { author?: string; username?: string; displayName?: string; profileUrl?: string; commentPermalink?: string } | null;
  leadSignal?: { id: string; leadIntent: string; leadScore: number; status: string } | null;
}

function safeProfileHref(platform: string, value?: string | null, fallbackAuthor?: string | null): string | null {
  if (value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:') return url.href;
    } catch {
      // fallback below
    }
  }
  const clean = (fallbackAuthor || '').replace(/^@/, '').trim();
  if (!clean) return null;
  if (platform === 'INSTAGRAM' && /^[A-Za-z0-9._]{1,30}$/.test(clean)) {
    return `https://www.instagram.com/${clean}/`;
  }
  if (platform === 'X' && /^[A-Za-z0-9_]{1,20}$/.test(clean)) {
    return `https://x.com/${clean}`;
  }
  if (platform === 'REDDIT' && /^[A-Za-z0-9_-]{2,30}$/.test(clean) && clean !== '[deleted]') {
    return `https://www.reddit.com/user/${clean}/`;
  }
  return null;
}

export default function DiscoveryPage() {
  const { toast } = useToast();
  const [items, setItems] = useState<DiscoveredItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [commentsFor, setCommentsFor] = useState<DiscoveredItem | null>(null);
  const [scrapedComments, setScrapedComments] = useState<ScrapedComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState('');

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

  async function openComments(item: DiscoveredItem) {
    setCommentsFor(item); setScrapedComments([]); setCommentsError(''); setCommentsLoading(true);
    try {
      const result = await apiFetch<{ item: { comments: ScrapedComment[] } }>(`/api/content/${item.id}`);
      setScrapedComments(result.item.comments);
    } catch (err) {
      setCommentsError(err instanceof Error ? err.message : 'Could not load scraped comments.');
    } finally { setCommentsLoading(false); }
  }

  async function reanalyzeComments() {
    if (!commentsFor) return;
    setAnalyzing(true);
    try {
      const result = await apiFetch<{ analysedCount: number }>('/api/ai/analyze', { method: 'POST', body: JSON.stringify({ contentIds: [commentsFor.id] }) });
      toast(`AI re-analysed ${result.analysedCount} post(s) and comments.`, 'success');
      await openComments(commentsFor);
      await loadContent();
    } catch (err) { toast(err instanceof Error ? err.message : 'AI analysis failed.', 'error'); }
    finally { setAnalyzing(false); }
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
                  {item.metadata?.sourceProvider === 'agent_reach' && (
                    <Badge tone="default">
                      Agent Reach{item.metadata.sourceBackend ? ` · ${item.metadata.sourceBackend}` : ''}
                    </Badge>
                  )}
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
                  <span>
                    Saved comments: {item._count?.comments ?? 0} · Total: {item.metadata?.commentCount ?? 0}
                  </span>
                  {item.metadata?.commentsExtractionStatus === 'UNSUPPORTED' && (
                    <Badge tone="default">Comments Unsupported</Badge>
                  )}
                  {item.metadata?.commentsExtractionStatus === 'PARTIAL' && (
                    <Badge tone="warning">Partial Tree</Badge>
                  )}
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
                <Button size="sm" variant="outline" disabled={(item._count?.comments ?? 0) === 0} onClick={() => void openComments(item)}>
                  View Comments ({item._count?.comments ?? 0})
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {commentsFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#180709]/85 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="comments-title" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommentsFor(null); }}>
          <div className="max-h-[88vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-white/10 bg-[#290f13] shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-white/10 p-5">
              <div><h2 id="comments-title" className="font-display text-lg font-semibold text-white">Scraped Comments</h2><p className="mt-1 line-clamp-1 text-xs text-muted">{commentsFor.title || commentsFor.text}</p></div>
              <button className="rounded-md px-2 py-1 text-sm text-muted hover:text-white" onClick={() => setCommentsFor(null)} aria-label="Close comments">✕</button>
            </div>
            <div className="max-h-[62vh] space-y-3 overflow-y-auto p-5">
              {commentsLoading ? <LoadingPanel label="Loading scraped comments..." /> : commentsError ? <ErrorBanner message={commentsError} onRetry={() => void openComments(commentsFor)} /> : scrapedComments.length === 0 ? <EmptyState title={commentsFor.metadata?.commentsExtractionStatus === 'UNSUPPORTED' ? 'Comment scraping is unsupported on this platform' : 'No comments were collected'} description={commentsFor.metadata?.commentsExtractionStatus === 'UNSUPPORTED' ? 'Agent Reach does not expose comment extraction for this channel.' : 'This post may have zero accessible comments, or detailed replies require login.'} /> : scrapedComments.map((comment) => {
                const username = (comment.metadata?.username || comment.metadata?.author || '').replace(/^@/, '');
                const profileHref = safeProfileHref(commentsFor.platform, comment.metadata?.profileUrl, username);
                return <div key={comment.id} className="rounded-xl border border-white/[0.08] bg-black/15 p-4">
                  <div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold text-cream">{username ? (profileHref ? <a href={profileHref} target="_blank" rel="noopener noreferrer" className="hover:text-accent hover:underline">@{username} <ExternalLink className="inline h-3 w-3" /></a> : `@${username}`) : 'Public commenter'}</span>{comment.metadata?.displayName && comment.metadata.displayName !== username && <span className="text-[11px] text-muted">{comment.metadata.displayName}</span>}<span className="text-[10px] text-muted">{formatDate(comment.publishedAt)} · {comment.likeCount} likes</span>{comment.leadSignal && <Badge tone="warning">{comment.leadSignal.leadIntent.replaceAll('_', ' ')} · {comment.leadSignal.status}</Badge>}</div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#f2d7da]">{comment.text}</p>
                  {comment.metadata?.commentPermalink && <a href={comment.metadata.commentPermalink} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[11px] text-white hover:text-accent">Open comment <ExternalLink className="h-3 w-3" /></a>}
                </div>;
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 p-4">
              <Link href="/leads" className="text-xs text-cream hover:text-accent">Open Comment Leads →</Link>
              <div className="flex gap-2"><Button size="sm" variant="outline" loading={analyzing} onClick={() => void reanalyzeComments()}>Re-run AI Analysis</Button><Button size="sm" variant="white" onClick={() => setCommentsFor(null)}>Close</Button></div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
