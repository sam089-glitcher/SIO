'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Brain, ExternalLink, HelpCircle, ShieldAlert, Sparkles } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingPanel,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface InsightsResponse {
  totalAnalysed: number;
  averageConfidence: number;
  sentimentCounts: Record<string, number>;
  safetyCounts: Record<string, number>;
  frequentlyAskedQuestions: Array<{ question: string; count: number; evidenceIds: string[] }>;
  contentGaps: Array<{ gap: string; count: number; recommendation?: string }>;
  recentAnalyses: Array<{
    id: string;
    provider: string;
    model: string;
    sentiment: string;
    confidence: number;
    uncertaintyNotes: string;
    safetyLevel: string;
    safetyEscalationReason: string | null;
    educationalRecommendation: string | null;
    evidenceSnippets: Array<{ quote: string; reason: string }>;
    primaryTopic?: { name: string } | null;
    content: {
      id: string;
      platform: string;
      title: string | null;
      text: string;
      postUrl: string;
    };
  }>;
}

interface TopicCluster {
  id: string;
  name: string;
  postCount: number;
  trendScore: number;
  keywords: string[];
  topics: Array<{ id: string; name: string; mentionCount: number; isSensitive: boolean }>;
}

export default function IntelligencePage() {
  const { toast } = useToast();
  const [insights, setInsights] = useState<InsightsResponse | null>(null);
  const [clusters, setClusters] = useState<TopicCluster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ins, top] = await Promise.all([
        apiFetch<InsightsResponse>('/api/ai/insights'),
        apiFetch<{ clusters: TopicCluster[] }>('/api/ai/topics'),
      ]);
      setInsights(ins);
      setClusters(top.clusters);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI intelligence.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function triggerBatch() {
    setRunning(true);
    try {
      const res = await apiFetch<{ analysedCount: number; message?: string }>(
        '/api/ai/analyze',
        { method: 'POST', body: JSON.stringify({}) }
      );
      toast(res.message || `Analysed ${res.analysedCount} items.`, 'success');
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'AI batch failed.', 'error');
    } finally {
      setRunning(false);
    }
  }

  return (
    <AppShell title="AI Intelligence">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            AI Intelligence
          </h1>
          <p className="mt-1 text-xs text-muted">
            Topic clusters, sentiment, frequent questions, and source quotes.
          </p>
        </div>
        <Button variant="white" onClick={triggerBatch} loading={running}>
          <Brain className="h-3.5 w-3.5" /> Analyse Pending
        </Button>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadData} />
      ) : !insights || insights.totalAnalysed === 0 ? (
        <EmptyState
          title="No AI analyses persisted yet"
          description="Ingest public content via Discovery / Monitoring Tasks and run the Python AI pipeline."
          action={
            <Button onClick={triggerBatch} loading={running}>
              Run AI Analysis
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            <Card className="p-4">
              <div className="text-[11px] text-muted">Analysed Posts</div>
              <div className="mt-2 font-display text-2xl font-bold text-white">
                {insights.totalAnalysed}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted">Avg Confidence</div>
              <div className="mt-2 font-display text-2xl font-bold text-cream">
                {(insights.averageConfidence * 100).toFixed(1)}%
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted">Safety Flags</div>
              <div className="mt-2 font-display text-2xl font-bold text-accent">
                {(insights.safetyCounts.HIGH || 0) +
                  (insights.safetyCounts.CRITICAL_SAFETY || 0)}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted">Topic Clusters</div>
              <div className="mt-2 font-display text-2xl font-bold text-lavender">{clusters.length}</div>
            </Card>
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <Card>
              <h2 className="font-display text-base font-semibold text-white">Topic Clusters</h2>
              <p className="mb-4 text-[11px] text-muted">
                Main themes across discovered posts
              </p>
              <div className="space-y-3">
                {clusters.map((cluster) => (
                  <div
                    key={cluster.id}
                    className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-white">
                      <span>{cluster.name}</span>
                      <span className="text-cream">{cluster.postCount} posts</span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {cluster.keywords.map((kw) => (
                        <span
                          key={kw}
                          className="rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[10px] text-[#f2d7da]"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card>
              <h2 className="font-display text-base font-semibold text-white">
                Questions & Gaps
              </h2>
              <p className="mb-4 text-[11px] text-muted">
                Common questions and missing answers
              </p>
              <div className="space-y-3">
                {insights.frequentlyAskedQuestions.slice(0, 5).map((faq, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2.5 rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 text-xs"
                  >
                    <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                    <div className="flex-1">
                      <div className="text-white">{faq.question}</div>
                      <div className="mt-1 text-[10px] text-muted">
                        Observed {faq.count} time(s)
                      </div>
                    </div>
                  </div>
                ))}
                {insights.contentGaps.slice(0, 4).map((gap, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2.5 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-xs"
                  >
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-cream" />
                    <div>
                      <div className="font-semibold text-white">{gap.gap}</div>
                      {gap.recommendation && (
                        <p className="mt-0.5 text-[11px] text-[#eed1d4]">{gap.recommendation}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <Card className="mt-6">
            <h2 className="font-display text-base font-semibold text-white">
              Evidence & Reasoning
            </h2>
            <p className="mb-4 text-[11px] text-muted">
              Quotes, confidence scores, and uncertainty notes per item.
            </p>
            <div className="space-y-4">
              {insights.recentAnalyses.map((a) => (
                <div
                  key={a.id}
                  className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="info">{a.content.platform}</Badge>
                    <Badge tone="default">{a.primaryTopic?.name || 'Uncategorised'}</Badge>
                    <Badge
                      tone={
                        a.sentiment === 'POSITIVE'
                          ? 'success'
                          : a.sentiment === 'NEGATIVE'
                          ? 'danger'
                          : 'warning'
                      }
                    >
                      {a.sentiment}
                    </Badge>
                    <span className="text-[11px] text-muted">
                      Confidence: {(a.confidence * 100).toFixed(0)}% · {a.provider} ({a.model})
                    </span>
                    <a
                      href={a.content.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto inline-flex items-center gap-1 font-medium text-cream hover:underline"
                    >
                      Source <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  {a.safetyLevel !== 'NONE' && (
                    <div className="mt-2.5 flex items-start gap-2 rounded-2xl border border-[#735531] bg-[#4f3a23]/60 p-3 text-[11px] text-cream">
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cream" />
                      <span>
                        Safety Level {a.safetyLevel}: {a.safetyEscalationReason}
                      </span>
                    </div>
                  )}

                  <div className="mt-3 space-y-1.5">
                    {a.evidenceSnippets.map((ev, i) => (
                      <div key={i} className="border-l-2 border-accent pl-3 text-[11px]">
                        <div className="italic text-white">&ldquo;{ev.quote}&rdquo;</div>
                        <div className="text-muted">{ev.reason}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2.5 text-[11px] text-muted">
                    Uncertainty: {a.uncertaintyNotes}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </AppShell>
  );
}
