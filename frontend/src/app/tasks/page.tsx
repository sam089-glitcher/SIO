'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Hash, History, Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Input,
  LoadingPanel,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface TaskKeyword {
  id: string;
  term: string;
  kind: string;
}

interface ProcessingJob {
  id: string;
  jobType: string;
  status: string;
  attempts: number;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  resultSummary?: Record<string, unknown> | null;
}

interface TaskCapabilityAssessment {
  platform: 'INSTAGRAM' | 'REDDIT' | 'LINKEDIN' | 'X';
  executable: boolean;
  capabilityStatus: string;
  commentsSupported: boolean;
  resolvedMode: string;
  warnings: string[];
  blockingReason?: string;
}

interface MonitoringTask {
  id: string;
  name: string;
  niche: string;
  platforms: Array<'INSTAGRAM' | 'REDDIT' | 'LINKEDIN' | 'X'>;
  frequencyMinutes: number;
  retentionDays: number;
  isActive: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastRunCapabilityStatus?: string | null;
  lastRunDiagnostics?: Record<string, unknown> | null;
  searchConfig?: Record<string, unknown> | null;
  keywords: TaskKeyword[];
  _count: { discoveredContents: number; processingJobs: number };
  processingJobs: ProcessingJob[];
  capabilityAssessments?: TaskCapabilityAssessment[];
  warnings?: string[];
}

const ALL_PLATFORMS = ['REDDIT', 'INSTAGRAM', 'LINKEDIN', 'X'] as const;

const PLATFORM_MODE_HINTS: Record<string, { badge: string; hint: string }> = {
  REDDIT: {
    badge: 'Posts + Partial Comments',
    hint: 'Supports keyword search, subreddit feeds, and reading posts with top comments.',
  },
  X: {
    badge: 'Experimental · Tweets & Replies',
    hint: 'Experimental; requires x.com login in Agent Reach browser. Supports tweet search, @user tweets, and partial thread replies.',
  },
  INSTAGRAM: {
    badge: 'Experimental · User Posts Only',
    hint: 'Agent Reach does NOT support Instagram keyword/hashtag post search or comments. Add specific @usernames below (or keywords to search matching user handles).',
  },
  LINKEDIN: {
    badge: 'Jobs Search / Job Read Only',
    hint: 'Agent Reach supports LinkedIn job listings (`jobs`) and `/jobs/view/<id>` pages ONLY. Social feed posts and comments are unsupported.',
  },
};

export default function TasksPage() {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<MonitoringTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [historyTask, setHistoryTask] = useState<MonitoringTask | null>(null);

  const [name, setName] = useState('');
  const [niche, setNiche] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [hashtagsText, setHashtagsText] = useState('');
  const [subredditsText, setSubredditsText] = useState('');
  const [instagramUsernamesText, setInstagramUsernamesText] = useState('');
  const [xUsernamesText, setXUsernamesText] = useState('');
  const [linkedinLocation, setLinkedinLocation] = useState('');
  const [linkedinJobUrlsText, setLinkedinJobUrlsText] = useState('');
  const [fetchComments, setFetchComments] = useState(true);
  const [platforms, setPlatforms] = useState<string[]>(['REDDIT']);
  const [frequencyMinutes, setFrequencyMinutes] = useState(60);
  const [retentionDays, setRetentionDays] = useState(90);
  const [saving, setSaving] = useState(false);
  const [apiHashtagSuggestions, setApiHashtagSuggestions] = useState<
    Array<{ tag: string; source: 'discovered' | 'topic' | 'keyword' }>
  >([]);
  const [showHashtagDropdown, setShowHashtagDropdown] = useState(false);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const hashtagPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showModal) {
      setShowHashtagDropdown(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoadingSuggestions(true);
      const params = new URLSearchParams();
      if (niche.trim()) params.set('niche', niche.trim());
      if (keywordsText.trim()) params.set('keywords', keywordsText.trim());
      void apiFetch<{ suggestions: Array<{ tag: string; source: 'discovered' | 'topic' | 'keyword' }> }>(
        `/api/tasks/hashtag-suggestions?${params.toString()}`
      )
        .then((res) => {
          setApiHashtagSuggestions(res.suggestions ?? []);
        })
        .catch(() => {
          // Keep client-derived keyword/niche suggestions if API request fails
        })
        .finally(() => {
          setLoadingSuggestions(false);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [showModal, niche, keywordsText]);

  useEffect(() => {
    if (!showHashtagDropdown) return;
    function handleOutsideClick(event: MouseEvent) {
      if (
        hashtagPickerRef.current &&
        !hashtagPickerRef.current.contains(event.target as Node)
      ) {
        setShowHashtagDropdown(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setShowHashtagDropdown(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showHashtagDropdown]);

  const parsedHashtags = useMemo(
    () =>
      hashtagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.startsWith('#') ? s : `#${s}`)),
    [hashtagsText]
  );

  const selectedHashtagsSet = useMemo(
    () => new Set(parsedHashtags.map((t) => t.toLowerCase())),
    [parsedHashtags]
  );

  const combinedHashtagSuggestions = useMemo(() => {
    const merged = new Map<string, { tag: string; source: 'discovered' | 'topic' | 'keyword' }>();
    for (const item of apiHashtagSuggestions) {
      merged.set(item.tag.toLowerCase(), item);
    }
    const deriveFromPhrase = (phrase: string) => {
      const cleaned = phrase
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim();
      if (!cleaned) return [];
      const compact = cleaned.replace(/\s+/g, '');
      const words = cleaned.split(/\s+/).filter((w) => w.length >= 4);
      return [compact, ...words].filter((w) => w.length >= 3 && w.length <= 40);
    };
    for (const phrase of keywordsText.split(',')) {
      for (const token of deriveFromPhrase(phrase)) {
        const tag = `#${token}`;
        if (!merged.has(tag)) {
          merged.set(tag, { tag, source: 'keyword' });
        }
      }
    }
    for (const token of deriveFromPhrase(niche)) {
      const tag = `#${token}`;
      if (!merged.has(tag)) {
        merged.set(tag, { tag, source: 'keyword' });
      }
    }
    return Array.from(merged.values()).slice(0, 20);
  }, [apiHashtagSuggestions, keywordsText, niche]);

  const trailingFilterToken = useMemo(() => {
    const parts = hashtagsText.split(',');
    const last = (parts[parts.length - 1] ?? '').trim().replace(/^#+/, '').toLowerCase();
    if (!last || selectedHashtagsSet.has(`#${last}`)) return '';
    return last;
  }, [hashtagsText, selectedHashtagsSet]);

  const visibleHashtagSuggestions = useMemo(() => {
    if (!trailingFilterToken) return combinedHashtagSuggestions;
    return combinedHashtagSuggestions.filter((item) =>
      item.tag.toLowerCase().includes(trailingFilterToken)
    );
  }, [combinedHashtagSuggestions, trailingFilterToken]);

  function toggleSuggestedHashtag(tag: string) {
    const normalizedLower = tag.toLowerCase();
    const parts = hashtagsText.split(',').map((s) => s.trim());
    const lastPart = parts[parts.length - 1] ?? '';
    const lastNormalized = lastPart ? (lastPart.startsWith('#') ? lastPart : `#${lastPart}`) : '';
    const isLastPartial =
      lastPart.length > 0 && !selectedHashtagsSet.has(lastNormalized.toLowerCase());

    const baseList = (isLastPartial ? parts.slice(0, -1) : parts)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.startsWith('#') ? s : `#${s}`));

    const existsIdx = baseList.findIndex((item) => item.toLowerCase() === normalizedLower);
    const nextList =
      existsIdx >= 0
        ? baseList.filter((_, idx) => idx !== existsIdx)
        : [...baseList, tag];

    setHashtagsText(nextList.join(', '));
  }

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ tasks: MonitoringTask[] }>('/api/tasks');
      setTasks(res.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load monitoring tasks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('create') === '1') {
      openCreateModal();
    }
  }, []);

  function openCreateModal() {
    setEditingId(null);
    setName('');
    setNiche('Health literacy and community education');
    setKeywordsText('');
    setHashtagsText('');
    setSubredditsText('');
    setInstagramUsernamesText('');
    setXUsernamesText('');
    setLinkedinLocation('');
    setLinkedinJobUrlsText('');
    setFetchComments(true);
    setPlatforms(['REDDIT']);
    setFrequencyMinutes(60);
    setRetentionDays(90);
    setShowHashtagDropdown(false);
    setShowModal(true);
  }

  function openEditModal(t: MonitoringTask) {
    setEditingId(t.id);
    setName(t.name);
    setNiche(t.niche);
    setKeywordsText(
      t.keywords
        .filter((k) => k.kind === 'keyword')
        .map((k) => k.term)
        .join(', ')
    );
    setHashtagsText(
      t.keywords
        .filter((k) => k.kind === 'hashtag')
        .map((k) => k.term)
        .join(', ')
    );
    const sc = (t.searchConfig || {}) as Record<string, unknown>;
    setSubredditsText(Array.isArray(sc.subreddits) ? sc.subreddits.join(', ') : '');
    setInstagramUsernamesText(
      Array.isArray(sc.instagramUsernames) ? sc.instagramUsernames.join(', ') : ''
    );
    setXUsernamesText(Array.isArray(sc.xUsernames) ? sc.xUsernames.join(', ') : '');
    setLinkedinLocation(typeof sc.linkedinLocation === 'string' ? sc.linkedinLocation : '');
    setLinkedinJobUrlsText(
      Array.isArray(sc.linkedinJobUrls) ? sc.linkedinJobUrls.join(', ') : ''
    );
    setFetchComments(sc.fetchComments !== false);
    setPlatforms(t.platforms);
    setFrequencyMinutes(t.frequencyMinutes);
    setRetentionDays(t.retentionDays);
    setShowModal(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const keywords = keywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hashtags = hashtagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const subreddits = subredditsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const instagramUsernames = instagramUsernamesText
      .split(',')
      .map((s) => s.trim().replace(/^@/, ''))
      .filter(Boolean);
    const xUsernames = xUsernamesText
      .split(',')
      .map((s) => s.trim().replace(/^@/, ''))
      .filter(Boolean);
    const linkedinJobUrls = linkedinJobUrlsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const searchConfig: Record<string, unknown> = { fetchComments };
    if (subreddits.length > 0) searchConfig.subreddits = subreddits;
    if (instagramUsernames.length > 0) searchConfig.instagramUsernames = instagramUsernames;
    if (xUsernames.length > 0) searchConfig.xUsernames = xUsernames;
    if (linkedinLocation.trim()) searchConfig.linkedinLocation = linkedinLocation.trim();
    if (linkedinJobUrls.length > 0) searchConfig.linkedinJobUrls = linkedinJobUrls;

    try {
      const payload = {
        name,
        niche,
        keywords,
        hashtags,
        platforms,
        frequencyMinutes: Number(frequencyMinutes),
        retentionDays: Number(retentionDays),
        searchConfig,
      };
      if (editingId) {
        await apiFetch(`/api/tasks/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        toast('Monitoring task updated.', 'success');
      } else {
        const res = await apiFetch<{ warnings?: string[] }>('/api/tasks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast(
          res.warnings && res.warnings.length > 0
            ? `Task created with capability notice: ${res.warnings[0]}`
            : 'Monitoring task created and queued.',
          res.warnings && res.warnings.length > 0 ? 'info' : 'success'
        );
      }
      setShowModal(false);
      await loadTasks();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save task.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function togglePause(t: MonitoringTask) {
    try {
      await apiFetch(`/api/tasks/${t.id}/${t.isActive ? 'pause' : 'resume'}`, {
        method: 'PATCH',
      });
      toast(t.isActive ? 'Task paused.' : 'Task resumed.', 'success');
      await loadTasks();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Action failed.', 'error');
    }
  }

  async function runNow(t: MonitoringTask) {
    try {
      await apiFetch(`/api/tasks/${t.id}/run`, { method: 'POST' });
      toast('Task run queued to BullMQ worker.', 'success');
      await loadTasks();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not queue task (verify Redis is running).',
        'error'
      );
      await loadTasks();
    }
  }

  async function handleDelete() {
    if (!deleteId) return;
    try {
      await apiFetch(`/api/tasks/${deleteId}`, { method: 'DELETE' });
      toast('Monitoring task deleted.', 'success');
      setDeleteId(null);
      await loadTasks();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  }

  return (
    <AppShell title="Monitoring Tasks">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Monitoring Tasks
          </h1>
          <p className="mt-1 text-xs text-muted">
            Choose keywords, hashtags, platforms, and run schedules.
          </p>
        </div>
        <Button variant="white" onClick={openCreateModal}>
          <Plus className="h-3.5 w-3.5" /> Create Task
        </Button>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadTasks} />
      ) : tasks.length === 0 ? (
        <EmptyState
          title="No monitoring tasks configured"
          description="Create your first monitoring task to schedule authorised discovery across Reddit, X, Instagram, or LinkedIn."
          action={
            <Button onClick={openCreateModal}>
              <Plus className="h-3.5 w-3.5" /> Create Monitoring Task
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {tasks.map((t) => (
            <Card key={t.id}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-base font-semibold">{t.name}</h3>
                    <Badge tone={t.isActive ? 'success' : 'default'}>
                      {t.isActive ? 'Active' : 'Paused'}
                    </Badge>
                    {t.lastRunCapabilityStatus && (
                      <Badge
                        tone={
                          t.lastRunCapabilityStatus === 'COMPLETE'
                            ? 'success'
                            : t.lastRunCapabilityStatus === 'PARTIAL'
                              ? 'warning'
                              : 'danger'
                        }
                      >
                        Last Run: {t.lastRunCapabilityStatus}
                      </Badge>
                    )}
                    {t.platforms.map((p) => (
                      <Badge key={p} tone="info">
                        {p}
                      </Badge>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    Niche: {t.niche} · Every {t.frequencyMinutes} min · Retention {t.retentionDays}{' '}
                    days
                  </p>
                  {t.warnings && t.warnings.length > 0 && (
                    <div className="mt-2 rounded-xl border border-[#735531]/60 bg-[#4f3a23]/30 px-3 py-1.5 text-[11px] text-[#f5e59c]">
                      {t.warnings[0]}
                    </div>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {t.keywords.map((kw) => (
                      <span
                        key={kw.id}
                        className="rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[10px] text-cream"
                      >
                        {kw.term}
                      </span>
                    ))}
                  </div>
                  <div className="mt-3 text-[11px] text-muted">
                    Discovered: <b className="text-white">{t._count.discoveredContents}</b> ·
                    Last run: {formatDate(t.lastRunAt)} · Next run: {formatDate(t.nextRunAt)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="subtle" onClick={() => runNow(t)}>
                    <RefreshCw className="h-3 w-3" /> Run Now
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => togglePause(t)}>
                    {t.isActive ? (
                      <>
                        <Pause className="h-3 w-3" /> Pause
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3" /> Resume
                      </>
                    )}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => openEditModal(t)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setHistoryTask(t)}>
                    <History className="h-3 w-3" /> History ({t._count.processingJobs})
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setDeleteId(t.id)}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <Card className="max-h-[90vh] w-full max-w-xl overflow-y-auto p-6">
            <h2 className="font-display text-lg font-semibold">
              {editingId ? 'Edit Monitoring Task' : 'Create Monitoring Task'}
            </h2>
            <form onSubmit={handleSave} className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Task Name</label>
                <Input
                  required
                  placeholder="Mental health literacy discussions"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Target Niche</label>
                <Input
                  required
                  placeholder="Community health awareness & verified resources"
                  value={niche}
                  onChange={(e) => setNiche(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Keywords (comma-separated)
                </label>
                <Input
                  required
                  placeholder="health literacy, verified health resources, support friend"
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                />
              </div>
              <div ref={hashtagPickerRef} className="relative">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-xs text-[#f2d7da]">
                    Hashtags (comma-separated, optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowHashtagDropdown((prev) => !prev)}
                    className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#1e0b0e] px-2.5 py-0.5 text-[11px] font-medium text-cream transition hover:border-accent/60 hover:bg-[#311318]"
                  >
                    <Hash className="h-3 w-3" />
                    Suggested Hashtags
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${showHashtagDropdown ? 'rotate-180' : ''}`}
                    />
                  </button>
                </div>
                <Input
                  placeholder="#publichealth, #healthliteracy"
                  value={hashtagsText}
                  onFocus={() => setShowHashtagDropdown(true)}
                  onChange={(e) => {
                    setHashtagsText(e.target.value);
                    setShowHashtagDropdown(true);
                  }}
                />
                {showHashtagDropdown && (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1.5 rounded-2xl border border-white/10 bg-[#230c10] p-2 shadow-2xl">
                    <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] text-muted">
                      <span>
                        {loadingSuggestions
                          ? 'Loading suggested hashtags...'
                          : 'Suggested hashtags (click to add/remove)'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowHashtagDropdown(false)}
                        className="text-muted hover:text-white"
                      >
                        Close
                      </button>
                    </div>
                    {visibleHashtagSuggestions.length === 0 ? (
                      <div className="px-2 py-3 text-xs text-muted">
                        Type a target niche or keywords above to generate hashtag suggestions.
                      </div>
                    ) : (
                      <ul className="max-h-48 space-y-1 overflow-y-auto pr-1">
                        {visibleHashtagSuggestions.map((item) => {
                          const isSelected = selectedHashtagsSet.has(item.tag.toLowerCase());
                          const sourceLabel =
                            item.source === 'discovered'
                              ? 'Discovered'
                              : item.source === 'topic'
                                ? 'AI Topic'
                                : 'From Keywords';
                          return (
                            <li key={item.tag}>
                              <button
                                type="button"
                                onClick={() => toggleSuggestedHashtag(item.tag)}
                                className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                                  isSelected
                                    ? 'bg-accent/20 text-cream'
                                    : 'text-[#f2d7da] hover:bg-white/[0.07]'
                                }`}
                              >
                                <span className="flex items-center gap-2 font-medium">
                                  <Check
                                    className={`h-3.5 w-3.5 ${
                                      isSelected ? 'opacity-100 text-cream' : 'opacity-0'
                                    }`}
                                  />
                                  {item.tag}
                                </span>
                                <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10px] text-muted">
                                  {sourceLabel}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-[#f2d7da]">Platforms &amp; Real Agent Reach Scope</label>
                <div className="flex flex-wrap gap-2">
                  {ALL_PLATFORMS.map((plat) => {
                    const checked = platforms.includes(plat);
                    return (
                      <button
                        type="button"
                        key={plat}
                        onClick={() =>
                          setPlatforms((prev) =>
                            checked ? prev.filter((p) => p !== plat) : [...prev, plat]
                          )
                        }
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                          checked
                            ? 'border-accent bg-accent text-white'
                            : 'border-white/10 bg-[#1e0b0e] text-muted hover:text-white'
                        }`}
                      >
                        {plat} · {PLATFORM_MODE_HINTS[plat].badge}
                      </button>
                    );
                  })}
                </div>
                {platforms.length > 0 && (
                  <div className="mt-2.5 space-y-1 rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3 text-[11px] text-[#f2d7da]">
                    {platforms.map((plat) => (
                      <div key={plat}>
                        <b className="text-cream">{plat}:</b> {PLATFORM_MODE_HINTS[plat]?.hint}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {platforms.includes('REDDIT') && (
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Subreddit Scope (optional, comma-separated, e.g. Health, AskDocs)
                  </label>
                  <Input
                    placeholder="Health"
                    value={subredditsText}
                    onChange={(e) => setSubredditsText(e.target.value)}
                  />
                </div>
              )}

              {platforms.includes('INSTAGRAM') && (
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Instagram Target Usernames (comma-separated @handles; required for post feed)
                  </label>
                  <Input
                    placeholder="who, cdcgov"
                    value={instagramUsernamesText}
                    onChange={(e) => setInstagramUsernamesText(e.target.value)}
                  />
                </div>
              )}

              {platforms.includes('X') && (
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    X / Twitter Target Handles (optional, comma-separated)
                  </label>
                  <Input
                    placeholder="WHO, NIH"
                    value={xUsernamesText}
                    onChange={(e) => setXUsernamesText(e.target.value)}
                  />
                </div>
              )}

              {platforms.includes('LINKEDIN') && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-[#f2d7da]">
                      LinkedIn Job Location (optional)
                    </label>
                    <Input
                      placeholder="India, Remote"
                      value={linkedinLocation}
                      onChange={(e) => setLinkedinLocation(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[#f2d7da]">
                      Specific LinkedIn Job URLs (/jobs/view/id)
                    </label>
                    <Input
                      placeholder="https://www.linkedin.com/jobs/view/..."
                      value={linkedinJobUrlsText}
                      onChange={(e) => setLinkedinJobUrlsText(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {(platforms.includes('REDDIT') || platforms.includes('X')) && (
                <label className="flex items-center gap-2 text-xs text-[#f2d7da]">
                  <input
                    type="checkbox"
                    checked={fetchComments}
                    onChange={(e) => setFetchComments(e.target.checked)}
                    className="rounded border-white/20 bg-[#1e0b0e] accent-accent"
                  />
                  Fetch top comments / replies on discovered Reddit &amp; X items
                </label>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Frequency (minutes)
                  </label>
                  <Input
                    type="number"
                    min={5}
                    max={10080}
                    value={frequencyMinutes}
                    onChange={(e) => setFrequencyMinutes(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Retention (days)
                  </label>
                  <Input
                    type="number"
                    min={7}
                    max={730}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <Button type="button" variant="outline" onClick={() => setShowModal(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={saving}>
                  {editingId ? 'Save Changes' : 'Create & Schedule'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {historyTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <Card className="max-h-[80vh] w-full max-w-2xl overflow-y-auto p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">
                Execution History · {historyTask.name}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setHistoryTask(null)}>
                Close
              </Button>
            </div>
            <div className="mt-4 space-y-2.5">
              {historyTask.processingJobs.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted">No executions yet.</p>
              ) : (
                historyTask.processingJobs.map((j) => (
                  <div
                    key={j.id}
                    className="rounded-2xl border border-white/[0.08] bg-[#1e0b0e] p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">
                        {j.jobType} (Attempt {j.attempts})
                      </span>
                      <Badge
                        tone={
                          j.status === 'COMPLETED'
                            ? 'success'
                            : j.status === 'FAILED'
                            ? 'danger'
                            : 'warning'
                        }
                      >
                        {j.status}
                      </Badge>
                    </div>
                    <div className="mt-1 text-[11px] text-muted">
                      Created: {formatDate(j.createdAt)} · Completed: {formatDate(j.completedAt)}
                    </div>
                    {j.errorMessage && (
                      <div className="mt-1.5 text-[11px] text-[#ffb4be]">{j.errorMessage}</div>
                    )}
                    {j.resultSummary && (
                      <pre className="mt-2 overflow-x-auto rounded-xl bg-black/35 p-2.5 text-[10px] text-[#f2d7da]">
                        {JSON.stringify(j.resultSummary, null, 2)}
                      </pre>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteId)}
        title="Delete Monitoring Task?"
        description="This soft-deletes the monitoring task and stops all future scheduled runs."
        confirmLabel="Delete Task"
        danger
        onConfirm={handleDelete}
        onCancel={() => setDeleteId(null)}
      />
    </AppShell>
  );
}
