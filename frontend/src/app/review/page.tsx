'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, Flag, ShieldAlert, UserCheck, X } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingPanel,
  Select,
  Textarea,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface ReviewItem {
  id: string;
  status: string;
  priority: string;
  safetyEscalation: boolean;
  educationalSuggestion: string | null;
  internalNotes: string | null;
  createdAt: string;
  assignedTo?: { id: string; fullName: string; email: string } | null;
  content: {
    id: string;
    platform: string;
    title: string | null;
    text: string;
    postUrl: string;
    publishedAt: string;
    aiAnalysis?: {
      sentiment: string;
      confidence: number;
      safetyLevel: string;
      safetyEscalationReason: string | null;
      primaryTopic?: { name: string } | null;
    } | null;
  };
  decisions: Array<{
    id: string;
    action: string;
    notes: string | null;
    createdAt: string;
    reviewer: { fullName: string; email: string };
  }>;
}

interface TeamUser {
  id: string;
  fullName: string;
  email: string;
  role: { name: string };
}

export default function ReviewPage() {
  const { toast } = useToast();
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [team, setTeam] = useState<TeamUser[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [assigneeById, setAssigneeById] = useState<Record<string, string>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      const [revRes, teamRes] = await Promise.all([
        apiFetch<{ reviews: ReviewItem[] }>(`/api/reviews?${params.toString()}`),
        apiFetch<{ users: TeamUser[] }>('/api/settings/team'),
      ]);
      setReviews(revRes.reviews);
      setTeam(teamRes.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load human review queue.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function act(
    id: string,
    endpoint: 'approve' | 'reject' | 'flag' | 'assign' | 'resolve',
    extra: Record<string, unknown> = {}
  ) {
    try {
      await apiFetch(`/api/reviews/${id}/${endpoint}`, {
        method: 'POST',
        body: JSON.stringify({
          notes: notesById[id] || undefined,
          assignedToId: assigneeById[id] || undefined,
          ...extra,
        }),
      });
      toast(`Review decision (${endpoint}) saved to audit trail.`, 'success');
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Review update failed.', 'error');
    }
  }

  return (
    <AppShell title="Human Review">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Human Review
          </h1>
          <p className="mt-1 text-xs text-muted">
            Approve recommendations, handle sensitive escalations, and track decisions.
          </p>
        </div>
        <div className="w-52">
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="ESCALATED">Safety Escalated</option>
            <option value="IN_REVIEW">In Review</option>
            <option value="APPROVED">Approved</option>
            <option value="FLAGGED">Flagged</option>
            <option value="REJECTED">Rejected</option>
            <option value="RESOLVED">Resolved</option>
          </Select>
        </div>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadData} />
      ) : reviews.length === 0 ? (
        <EmptyState
          title="Review queue is clear"
          description="Items flagged by the AI intelligence pipeline for human oversight or safety escalation will appear here."
        />
      ) : (
        <div className="space-y-4">
          {reviews.map((item) => (
            <Card
              key={item.id}
              className={item.safetyEscalation ? 'border-[#8a6539]' : undefined}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{item.content.platform}</Badge>
                  <Badge
                    tone={
                      item.status === 'APPROVED' || item.status === 'RESOLVED'
                        ? 'success'
                        : item.status === 'REJECTED'
                        ? 'danger'
                        : 'warning'
                    }
                  >
                    {item.status}
                  </Badge>
                  <Badge tone={item.safetyEscalation ? 'danger' : 'default'}>
                    {item.priority}
                  </Badge>
                  {item.content.aiAnalysis?.primaryTopic && (
                    <span className="text-xs font-medium text-cream">
                      {item.content.aiAnalysis.primaryTopic.name}
                    </span>
                  )}
                </div>
                <a
                  href={item.content.postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-white hover:text-accent"
                >
                  Open Source <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              {item.safetyEscalation && (
                <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-[#735531] bg-[#4f3a23]/60 p-3 text-xs text-cream">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-cream" />
                  <div>
                    <b>Safety Protocol Active:</b>{' '}
                    {item.content.aiAnalysis?.safetyEscalationReason ||
                      'Escalate to trained human moderators. Do not score vulnerability or add to prospect lists.'}
                  </div>
                </div>
              )}

              {item.content.title && (
                <h3 className="mt-3 font-display text-base font-semibold text-white">
                  {item.content.title}
                </h3>
              )}
              <p className="mt-1.5 text-xs leading-relaxed text-[#f2d7da]">
                {item.content.text}
              </p>

              {item.educationalSuggestion && (
                <div className="mt-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-xs text-[#eed1d4]">
                  <b className="text-white">AI Suggestion:</b> {item.educationalSuggestion}
                </div>
              )}

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <Textarea
                  rows={2}
                  placeholder="Add internal review notes for audit log..."
                  value={notesById[item.id] ?? item.internalNotes ?? ''}
                  onChange={(e) =>
                    setNotesById((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                />
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <label className="mb-1 block text-[11px] text-muted">
                      Assign Reviewer
                    </label>
                    <Select
                      value={assigneeById[item.id] ?? item.assignedTo?.id ?? ''}
                      onChange={(e) =>
                        setAssigneeById((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                    >
                      <option value="">Unassigned</option>
                      {team.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName} ({u.role.name})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => act(item.id, 'assign')}>
                    <UserCheck className="h-3.5 w-3.5" /> Assign
                  </Button>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.07] pt-3">
                <Button size="sm" variant="white" onClick={() => act(item.id, 'approve')}>
                  <Check className="h-3.5 w-3.5" /> Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => act(item.id, 'resolve')}>
                  Mark Resolved
                </Button>
                <Button size="sm" variant="subtle" onClick={() => act(item.id, 'flag')}>
                  <Flag className="h-3.5 w-3.5" /> Flag
                </Button>
                <Button size="sm" variant="danger" onClick={() => act(item.id, 'reject')}>
                  <X className="h-3.5 w-3.5" /> Reject
                </Button>
              </div>

              {item.decisions.length > 0 && (
                <div className="mt-4 border-t border-white/[0.07] pt-3">
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Decision Audit Trail
                  </div>
                  <div className="space-y-1">
                    {item.decisions.map((d) => (
                      <div key={d.id} className="text-[11px] text-muted">
                        <span className="font-semibold text-white">{d.action}</span> by{' '}
                        {d.reviewer.fullName} · {formatDate(d.createdAt)}
                        {d.notes ? ` — "${d.notes}"` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
