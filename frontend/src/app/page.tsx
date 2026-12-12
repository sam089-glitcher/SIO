'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Brain,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Filter,
  Globe,
  Hash,
  History,
  Info,
  Layers,
  Lock,
  MessageSquare,
  Search,
  ShieldAlert,
  Sparkles,
  ThumbsUp,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AppShell } from '@/components/AppShell';
import { useAuth } from '@/components/AuthProvider';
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

type SocialPlatform = 'REDDIT' | 'LINKEDIN' | 'X' | 'INSTAGRAM';
type SearchMode = 'QUICK' | 'DEEP' | 'TREND';
type ProviderAvailability =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE_WITHOUT_AUTH'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'ERROR';

interface PlatformProviderStatus {
  platform: SocialPlatform;
  displayName: string;
  providerId: string;
  providerLabel: string;
  unauthenticatedDirectAvailable: boolean;
  configuredOrDirectReady: boolean;
  statusSummary: string;
  disclosure: {
    platform: SocialPlatform;
    displayName: string;
    unauthenticatedAvailable: boolean;
    permittedEndpoints: string[];
    accessibleFields: string[];
    unavailableFields: string[];
    rateLimitsAndRestrictions: string[];
    optionalKeys: string[];
  };
}

interface ProvidersStatusResponse {
  checkedAt: string;
  configuredWebSearchProviders: string[];
  freeExaInCooldown: boolean;
  providers: PlatformProviderStatus[];
}

interface PlatformReportDTO {
  id?: string;
  platform: SocialPlatform;
  providerId: string;
  providerLabel: string;
  availability: ProviderAvailability;
  resultCount: number;
  elapsedMs: number;
  statusMessage: string;
  requiresAuth: boolean;
  limitations: string[];
}

interface SearchResultDTO {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  canonicalUrl: string;
  sourceProvider: string;
  sourceType: string;
  title: string | null;
  text: string;
  authorName: string | null;
  authorHandle: string | null;
  communityOrChannel: string | null;
  language: string | null;
  hashtags: string[];
  publishedAt: string | null;
  likeCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  viewCount: number | null;
  engagementScore: number;
  relevanceScore: number;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED' | null;
  sentimentScore: number | null;
  confidence: number | null;
  primaryTopic: string | null;
  topicCluster: string | null;
  safetyLevel: string;
  safetyReason: string | null;
  extractedKeywords: string[];
  identifiedQuestions: string[];
  isDuplicate: boolean;
}

interface SearchInsightReport {
  totalPosts: number;
  sentimentDistribution: Record<'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED', number>;
  safetyCounts?: Record<string, number>;
  platformDistribution: Array<{
    platform: SocialPlatform;
    count: number;
    dominantSentiment: string;
    topTopics: string[];
  }>;
  topicDistribution: Array<{
    topic: string;
    cluster: string;
    count: number;
  }>;
  timeTrends: Array<{
    date: string;
    count: number;
    positive: number;
    negative: number;
    neutral: number;
  }>;
  discussionSummary: string;
  keyThemes: string[];
  recurringIssues: Array<{
    issue: string;
    count: number;
    sampleQuotes: string[];
  }>;
  frequentlyAskedQuestions: Array<{
    question: string;
    count: number;
  }>;
  crossPlatformInsights: Array<{
    platform: SocialPlatform;
    summary: string;
  }>;
  trendSummary: {
    hasHistoricalBaseline: boolean;
    previousRunCount: number;
    previousTotalResults: number | null;
    deltaPercent: number | null;
    note: string;
  };
  methodologyNote: string;
  aiProvider: string;
  aiModel: string;
}

interface SearchSummaryDTO {
  id: string;
  rawQuery: string;
  normalizedQuery: string;
  mode: SearchMode;
  platforms: SocialPlatform[];
  status: string;
  totalResults: number;
  uniqueAuthors: number | null;
  authorsObservedCount: number;
  executionTimeMs: number | null;
  createdAt: string;
  completedAt: string | null;
}

interface UniversalSearchResponse {
  search: SearchSummaryDTO;
  platformReports: PlatformReportDTO[];
  insightsReport: SearchInsightReport;
  results: SearchResultDTO[];
}

interface SearchResultsPageResponse {
  items: SearchResultDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
}

interface HistorySearchEntry {
  id: string;
  rawQuery: string;
  mode: SearchMode;
  totalResults: number;
  createdAt: string;
}

const ALL_PLATFORMS: SocialPlatform[] = ['REDDIT', 'LINKEDIN', 'X', 'INSTAGRAM'];

const PLATFORM_META: Record<
  SocialPlatform,
  { name: string; short: string; badgeClass: string; barColor: string }
> = {
  REDDIT: {
    name: 'Reddit',
    short: 'RD',
    badgeClass: 'bg-[#f46b38]/20 text-[#ffb89c] border-[#f46b38]/40',
    barColor: '#f46b38',
  },
  LINKEDIN: {
    name: 'LinkedIn',
    short: 'IN',
    badgeClass: 'bg-[#3d8ef7]/20 text-[#a4ccff] border-[#3d8ef7]/40',
    barColor: '#5ea4ff',
  },
  X: {
    name: 'X (Twitter)',
    short: 'X',
    badgeClass: 'bg-white/10 text-[#f5e7e8] border-white/25',
    barColor: '#e7d4d6',
  },
  INSTAGRAM: {
    name: 'Instagram',
    short: 'IG',
    badgeClass: 'bg-[#e64d7a]/20 text-[#ffadc5] border-[#e64d7a]/40',
    barColor: '#ec5f63',
  },
};

const SUGGESTION_QUERIES = [
  '#depression',
  'mental health',
  'unemployment',
  'AI automation',
  'cyberbullying',
  'climate change',
  'customer complaints',
];

const SENTIMENT_COLORS: Record<'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED', string> = {
  POSITIVE: '#7dd898',
  NEGATIVE: '#ec5f63',
  NEUTRAL: '#9ea8b8',
  MIXED: '#f4e59e',
};

const LOCAL_RECENT_KEY = 'sio_recent_universal_searches';

function availabilityTone(
  availability: ProviderAvailability
): 'success' | 'warning' | 'danger' | 'info' | 'default' {
  switch (availability) {
    case 'AVAILABLE':
      return 'success';
    case 'PARTIAL':
    case 'RATE_LIMITED':
      return 'warning';
    case 'UNAVAILABLE_WITHOUT_AUTH':
    case 'PROVIDER_NOT_CONFIGURED':
      return 'info';
    case 'ERROR':
      return 'danger';
    default:
      return 'default';
  }
}

function availabilityLabel(availability: ProviderAvailability): string {
  switch (availability) {
    case 'AVAILABLE':
      return 'Live Results';
    case 'PARTIAL':
      return 'Partial';
    case 'RATE_LIMITED':
      return 'Rate Limited';
    case 'UNAVAILABLE_WITHOUT_AUTH':
      return 'Auth Required';
    case 'PROVIDER_NOT_CONFIGURED':
      return 'Not Configured';
    case 'ERROR':
      return 'Provider Error';
    default:
      return availability;
  }
}

function sentimentTone(
  sentiment: string | null
): 'success' | 'danger' | 'warning' | 'default' {
  if (sentiment === 'POSITIVE') return 'success';
  if (sentiment === 'NEGATIVE') return 'danger';
  if (sentiment === 'MIXED') return 'warning';
  return 'default';
}

function formatDateSafe(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function UniversalSearchEngineContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading } = useAuth();

  // Search form controls
  const [queryInput, setQueryInput] = useState('');
  const [mode, setMode] = useState<SearchMode>('QUICK');
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatform[]>(ALL_PLATFORMS);
  const [showPreFilters, setShowPreFilters] = useState(false);
  const [showDisclosures, setShowDisclosures] = useState(false);

  // Pre-search filters
  const [preDateFrom, setPreDateFrom] = useState('');
  const [preDateTo, setPreDateTo] = useState('');
  const [preLanguage, setPreLanguage] = useState('ALL');
  const [preHashtag, setPreHashtag] = useState('');
  const [preSort, setPreSort] = useState<'relevance' | 'recent' | 'popularity'>('relevance');

  // Providers status + recent searches
  const [providersStatus, setProvidersStatus] = useState<ProvidersStatusResponse | null>(null);
  const [recentQueries, setRecentQueries] = useState<string[]>([]);
  const [orgHistory, setOrgHistory] = useState<HistorySearchEntry[]>([]);

  // Active search data
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeSearch, setActiveSearch] = useState<SearchSummaryDTO | null>(null);
  const [platformReports, setPlatformReports] = useState<PlatformReportDTO[]>([]);
  const [insightsReport, setInsightsReport] = useState<SearchInsightReport | null>(null);

  // Result list + post-search filtering & pagination
  const [results, setResults] = useState<SearchResultDTO[]>([]);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [activePlatformTab, setActivePlatformTab] = useState<'ALL' | SocialPlatform>('ALL');
  const [filterKeyword, setFilterKeyword] = useState('');
  const [filterHashtag, setFilterHashtag] = useState('');
  const [filterSentiment, setFilterSentiment] = useState<string>('ALL');
  const [filterLanguage, setFilterLanguage] = useState<string>('ALL');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [filterSort, setFilterSort] = useState<'relevance' | 'recent' | 'popularity'>('relevance');
  const [hideDuplicates, setHideDuplicates] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });

  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const autoRanParamRef = useRef<string | null>(null);

  // Load provider capability matrix & local history
  useEffect(() => {
    apiFetch<ProvidersStatusResponse>('/api/search/providers/status')
      .then((res) => setProvidersStatus(res))
      .catch(() => undefined);

    if (typeof window !== 'undefined') {
      try {
        const stored = window.localStorage.getItem(LOCAL_RECENT_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            setRecentQueries(parsed.filter((v): v is string => typeof v === 'string').slice(0, 8));
          }
        }
      } catch {
        // Ignore storage read errors
      }
    }
  }, []);

  // Load workspace search history when authenticated
  useEffect(() => {
    if (!user) {
      setOrgHistory([]);
      return;
    }
    apiFetch<{ searches: HistorySearchEntry[] }>('/api/search/history?limit=10')
      .then((res) => setOrgHistory(res.searches || []))
      .catch(() => undefined);
  }, [user]);

  const saveRecentLocalQuery = useCallback((q: string) => {
    if (typeof window === 'undefined') return;
    setRecentQueries((prev) => {
      const next = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 8);
      try {
        window.localStorage.setItem(LOCAL_RECENT_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota errors
      }
      return next;
    });
  }, []);

  const fetchFilteredResults = useCallback(
    async (
      searchId: string,
      opts?: {
        targetPage?: number;
        append?: boolean;
        platformTab?: 'ALL' | SocialPlatform;
        keyword?: string;
        hashtag?: string;
        sentiment?: string;
        language?: string;
        dateFrom?: string;
        dateTo?: string;
        sort?: 'relevance' | 'recent' | 'popularity';
        dedup?: boolean;
      }
    ) => {
      setResultsLoading(true);
      try {
        const targetPage = opts?.targetPage ?? 1;
        const params = new URLSearchParams();
        params.set('page', String(targetPage));
        params.set('limit', '20');
        const pTab = opts?.platformTab ?? activePlatformTab;
        const kw = opts?.keyword ?? filterKeyword;
        const tag = opts?.hashtag ?? filterHashtag;
        const sent = opts?.sentiment ?? filterSentiment;
        const lang = opts?.language ?? filterLanguage;
        const dFrom = opts?.dateFrom ?? filterDateFrom;
        const dTo = opts?.dateTo ?? filterDateTo;
        const sort = opts?.sort ?? filterSort;
        const dedup = opts?.dedup ?? hideDuplicates;

        if (pTab !== 'ALL') params.set('platform', pTab);
        if (kw.trim()) params.set('q', kw.trim());
        if (tag.trim()) params.set('hashtag', tag.trim());
        if (sent !== 'ALL') params.set('sentiment', sent);
        if (lang !== 'ALL') params.set('language', lang);
        if (dFrom) params.set('dateFrom', dFrom);
        if (dTo) params.set('dateTo', dTo);
        params.set('sort', sort);
        if (dedup) params.set('hideDuplicates', 'true');

        const data = await apiFetch<SearchResultsPageResponse>(
          `/api/search/${searchId}/results?${params.toString()}`
        );
        setPagination(data.pagination);
        setPage(data.pagination.page);
        if (opts?.append) {
          setResults((prev) => [...prev, ...data.items]);
        } else {
          setResults(data.items);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Failed to load search results.');
      } finally {
        setResultsLoading(false);
      }
    },
    [
      activePlatformTab,
      filterKeyword,
      filterHashtag,
      filterSentiment,
      filterLanguage,
      filterDateFrom,
      filterDateTo,
      filterSort,
      hideDuplicates,
    ]
  );

  const runSearch = useCallback(
    async (overrideQuery?: string, overrideMode?: SearchMode) => {
      const q = (overrideQuery ?? queryInput).trim();
      if (!q) {
        setSearchError('Enter a keyword or #hashtag to search public social discussions.');
        return;
      }
      if (selectedPlatforms.length === 0) {
        setSearchError('Select at least one platform to search.');
        return;
      }

      const activeMode = overrideMode ?? mode;
      setSearching(true);
      setSearchError(null);
      setActivePlatformTab('ALL');
      setFilterKeyword('');
      setFilterHashtag(preHashtag.trim());
      setFilterSentiment('ALL');
      setFilterLanguage(preLanguage);
      setFilterDateFrom(preDateFrom);
      setFilterDateTo(preDateTo);
      setFilterSort(preSort);
      setPage(1);

      try {
        const res = await apiFetch<UniversalSearchResponse>('/api/search/universal', {
          method: 'POST',
          body: JSON.stringify({
            query: q,
            mode: activeMode,
            platforms: selectedPlatforms,
            filters: {
              ...(preHashtag.trim() ? { hashtag: preHashtag.trim() } : {}),
              ...(preDateFrom ? { dateFrom: preDateFrom } : {}),
              ...(preDateTo ? { dateTo: preDateTo } : {}),
              ...(preLanguage !== 'ALL' ? { language: preLanguage } : {}),
              sort: preSort,
              limitPerPlatform: activeMode === 'QUICK' ? 12 : 25,
            },
          }),
        });

        setActiveSearch(res.search);
        setPlatformReports(res.platformReports || []);
        setInsightsReport(res.insightsReport || null);
        saveRecentLocalQuery(q);

        // Fetch clean filtered/deduped first page from persisted DB run
        await fetchFilteredResults(res.search.id, {
          targetPage: 1,
          append: false,
          platformTab: 'ALL',
          keyword: '',
          hashtag: preHashtag.trim(),
          sentiment: 'ALL',
          language: preLanguage,
          dateFrom: preDateFrom,
          dateTo: preDateTo,
          sort: preSort,
          dedup: hideDuplicates,
        });

        // Refresh org history if logged in
        if (user) {
          apiFetch<{ searches: HistorySearchEntry[] }>('/api/search/history?limit=10')
            .then((h) => setOrgHistory(h.searches || []))
            .catch(() => undefined);
        }

        // Update URL cleanly for sharing / reload restoration
        router.replace(`/?q=${encodeURIComponent(q)}&searchId=${res.search.id}`, {
          scroll: false,
        });
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Universal search failed.');
      } finally {
        setSearching(false);
      }
    },
    [
      queryInput,
      mode,
      selectedPlatforms,
      preHashtag,
      preDateFrom,
      preDateTo,
      preLanguage,
      preSort,
      hideDuplicates,
      saveRecentLocalQuery,
      fetchFilteredResults,
      user,
      router,
    ]
  );

  const loadExistingSearchById = useCallback(
    async (searchId: string) => {
      setSearching(true);
      setSearchError(null);
      try {
        const meta = await apiFetch<{
          search: SearchSummaryDTO;
          platformReports: PlatformReportDTO[];
          insightsReport: SearchInsightReport;
        }>(`/api/search/${searchId}`);

        setQueryInput(meta.search.rawQuery);
        setMode(meta.search.mode);
        setActiveSearch(meta.search);
        setPlatformReports(meta.platformReports || []);
        setInsightsReport(meta.insightsReport || null);
        setActivePlatformTab('ALL');
        await fetchFilteredResults(searchId, {
          targetPage: 1,
          append: false,
          platformTab: 'ALL',
        });
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Unable to load saved search run.');
      } finally {
        setSearching(false);
      }
    },
    [fetchFilteredResults]
  );

  // Sync URL ?searchId= or ?q= on initial mount
  useEffect(() => {
    const paramSearchId = searchParams.get('searchId');
    const paramQ = searchParams.get('q');
    const key = `${paramSearchId || ''}|${paramQ || ''}`;
    if (!paramSearchId && !paramQ) return;
    if (autoRanParamRef.current === key) return;
    autoRanParamRef.current = key;

    if (paramSearchId) {
      loadExistingSearchById(paramSearchId);
    } else if (paramQ) {
      setQueryInput(paramQ);
      runSearch(paramQ);
    }
  }, [searchParams, loadExistingSearchById, runSearch]);

  function togglePlatformSelection(platform: SocialPlatform) {
    setSelectedPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  }

  function handlePlatformTabChange(tab: 'ALL' | SocialPlatform) {
    setActivePlatformTab(tab);
    if (activeSearch) {
      fetchFilteredResults(activeSearch.id, { targetPage: 1, append: false, platformTab: tab });
    }
  }

  function handleApplyPostFilters() {
    if (!activeSearch) return;
    fetchFilteredResults(activeSearch.id, { targetPage: 1, append: false });
  }

  function handleClearPostFilters() {
    setActivePlatformTab('ALL');
    setFilterKeyword('');
    setFilterHashtag('');
    setFilterSentiment('ALL');
    setFilterLanguage('ALL');
    setFilterDateFrom('');
    setFilterDateTo('');
    setFilterSort('relevance');
    setHideDuplicates(true);
    if (activeSearch) {
      fetchFilteredResults(activeSearch.id, {
        targetPage: 1,
        append: false,
        platformTab: 'ALL',
        keyword: '',
        hashtag: '',
        sentiment: 'ALL',
        language: 'ALL',
        dateFrom: '',
        dateTo: '',
        sort: 'relevance',
        dedup: true,
      });
    }
  }

  const sentimentChartData = useMemo(() => {
    if (!insightsReport) return [];
    const dist = insightsReport.sentimentDistribution;
    return (['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'MIXED'] as const)
      .map((label) => ({
        name: label.charAt(0) + label.slice(1).toLowerCase(),
        key: label,
        value: dist[label] || 0,
        color: SENTIMENT_COLORS[label],
      }))
      .filter((d) => d.value > 0);
  }, [insightsReport]);

  const topicChartData = useMemo(() => {
    if (!insightsReport?.topicDistribution) return [];
    return insightsReport.topicDistribution.slice(0, 7).map((t) => ({
      name: t.topic.length > 26 ? `${t.topic.slice(0, 24)}…` : t.topic,
      fullTopic: t.topic,
      count: t.count,
    }));
  }, [insightsReport]);

  const providerMap = useMemo(() => {
    const map = new Map<SocialPlatform, PlatformProviderStatus>();
    for (const p of providersStatus?.providers || []) {
      map.set(p.platform, p);
    }
    return map;
  }, [providersStatus]);

  const coreContent = (
    <div className="space-y-6">
      {/* Universal Google-like Search Hero Card */}
      <Card
        className={
          activeSearch
            ? 'border-white/10 bg-gradient-to-br from-[#2e1015] via-[#260d11] to-[#1d090d] p-5 md:p-6'
            : 'mx-auto mt-2 max-w-5xl border-white/15 bg-gradient-to-br from-[#341218] via-[#280e12] to-[#1b080b] p-6 shadow-2xl md:p-10'
        }
      >
        <div className={activeSearch ? 'space-y-4' : 'space-y-6 text-center'}>
          {!activeSearch && (
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1 text-[11px] font-medium text-[#f4e59e]">
                <Globe className="h-3.5 w-3.5" />
                Universal Public Social Search &amp; Grounded Intelligence
              </div>
              <h1 className="font-display text-4xl tracking-wider text-white sm:text-5xl">
                SEARCH PUBLIC SOCIAL DISCUSSIONS
              </h1>
              <p className="mx-auto max-w-2xl text-xs leading-relaxed text-[#d7b5b9] sm:text-sm">
                Enter any keyword or hashtag to search publicly accessible discussions concurrently
                across Reddit, LinkedIn, X, and Instagram — then inspect grounded sentiment,
                emerging themes, and recurring concerns without login walls or fabricated metrics.
              </p>
            </div>
          )}

          {/* Main Universal Search Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSearch();
            }}
            className="mx-auto w-full max-w-4xl"
          >
            <div className="flex flex-col gap-2.5 rounded-[26px] border border-white/15 bg-[#170609]/95 p-2 shadow-xl sm:flex-row sm:items-center">
              <div className="relative flex flex-1 items-center">
                <Search className="pointer-events-none ml-3 h-4 w-4 shrink-0 text-[#c9969c]" />
                <input
                  type="text"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search any keyword or #hashtag (e.g., #depression, mental health, AI automation, unemployment)"
                  aria-label="Universal social search query"
                  className="w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder:text-[#9a6b70] focus:outline-none"
                />
                {queryInput && (
                  <button
                    type="button"
                    onClick={() => setQueryInput('')}
                    className="mr-1 rounded-full p-1 text-muted hover:bg-white/10 hover:text-white"
                    aria-label="Clear search query"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 px-1 sm:px-0">
                <Select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as SearchMode)}
                  aria-label="Search mode"
                  className="h-10 w-36 rounded-full border-white/10 bg-[#2a1014] px-3 text-xs font-medium text-white"
                >
                  <option value="QUICK">Quick Search</option>
                  <option value="DEEP">Deep Search</option>
                  <option value="TREND">Trend Analysis</option>
                </Select>

                <Button
                  type="submit"
                  size="lg"
                  loading={searching}
                  className="h-10 rounded-full px-6"
                >
                  <Search className="h-3.5 w-3.5" />
                  Search
                </Button>
              </div>
            </div>
          </form>

          {/* Platform Toggles & Pre-filter Controls */}
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-muted">Sources:</span>
              {ALL_PLATFORMS.map((platform) => {
                const selected = selectedPlatforms.includes(platform);
                const statusInfo = providerMap.get(platform);
                const ready = statusInfo?.configuredOrDirectReady ?? false;
                return (
                  <button
                    key={platform}
                    type="button"
                    onClick={() => togglePlatformSelection(platform)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition ${
                      selected
                        ? 'border-white/30 bg-white/[0.11] text-white'
                        : 'border-white/10 bg-transparent text-muted opacity-60 hover:opacity-100'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        ready ? 'bg-[#86e3a2]' : 'bg-[#f4c675]'
                      }`}
                    />
                    {PLATFORM_META[platform].name}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPreFilters((s) => !s)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] text-[#f2d7da] hover:bg-white/[0.09]"
              >
                <Filter className="h-3 w-3" />
                {showPreFilters ? 'Hide Search Options' : 'Search Options'}
              </button>
              <button
                type="button"
                onClick={() => setShowDisclosures((s) => !s)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] text-[#f4e59e] hover:bg-white/[0.09]"
              >
                <Info className="h-3 w-3" />
                Provider Access Status
              </button>
            </div>
          </div>

          {/* Pre-search Filters Drawer */}
          {showPreFilters && (
            <div className="mx-auto grid max-w-4xl gap-3 rounded-2xl border border-white/10 bg-[#1a080b]/85 p-4 text-left sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                  Hashtag
                </label>
                <Input
                  value={preHashtag}
                  onChange={(e) => setPreHashtag(e.target.value)}
                  placeholder="#mentalhealth"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                  Date From
                </label>
                <Input
                  type="date"
                  value={preDateFrom}
                  onChange={(e) => setPreDateFrom(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                  Date To
                </label>
                <Input
                  type="date"
                  value={preDateTo}
                  onChange={(e) => setPreDateTo(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                  Language
                </label>
                <Select value={preLanguage} onChange={(e) => setPreLanguage(e.target.value)}>
                  <option value="ALL">All Languages</option>
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="es">Spanish (es)</option>
                  <option value="fr">French (fr)</option>
                </Select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                  Initial Sort
                </label>
                <Select
                  value={preSort}
                  onChange={(e) =>
                    setPreSort(e.target.value as 'relevance' | 'recent' | 'popularity')
                  }
                >
                  <option value="relevance">Relevance</option>
                  <option value="recent">Most Recent</option>
                  <option value="popularity">Engagement</option>
                </Select>
              </div>
            </div>
          )}

          {/* Suggestions & Recent Searches */}
          <div className="mx-auto max-w-4xl space-y-2.5 pt-1 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                <Sparkles className="h-3 w-3 text-[#f4e59e]" />
                Try:
              </span>
              {SUGGESTION_QUERIES.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => {
                    setQueryInput(chip);
                    runSearch(chip);
                  }}
                  className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] text-[#f4d7da] transition hover:border-accent/50 hover:bg-accent/20 hover:text-white"
                >
                  {chip}
                </button>
              ))}
            </div>

            {(recentQueries.length > 0 || orgHistory.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                  <History className="h-3 w-3 text-lavender" />
                  Recent:
                </span>
                {orgHistory.slice(0, 4).map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => loadExistingSearchById(h.id)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#230c10] px-2.5 py-1 text-[11px] text-[#d6b7bb] hover:border-white/25 hover:text-white"
                  >
                    <span>{h.rawQuery}</span>
                    <span className="text-[10px] text-muted">({h.totalResults})</span>
                  </button>
                ))}
                {orgHistory.length === 0 &&
                  recentQueries.slice(0, 5).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => {
                        setQueryInput(q);
                        runSearch(q);
                      }}
                      className="rounded-full border border-white/10 bg-[#230c10] px-2.5 py-1 text-[11px] text-[#d6b7bb] hover:border-white/25 hover:text-white"
                    >
                      {q}
                    </button>
                  ))}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* Live Unauthenticated Capability Matrix Drawer */}
      {showDisclosures && providersStatus && (
        <Card className="border-white/10 bg-[#240d11]/95">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl tracking-wide text-white">
                NO-AUTHENTICATION PROVIDER CAPABILITIES &amp; LIMITS
              </h2>
              <p className="text-xs text-muted">
                Live runtime status checked at {new Date(providersStatus.checkedAt).toLocaleTimeString()} ·{' '}
                {providersStatus.configuredWebSearchProviders.length > 0
                  ? `Configured Search Indexes: ${providersStatus.configuredWebSearchProviders.join(', ')}`
                  : 'No paid web search API keys configured (using direct permitted public endpoints only)'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDisclosures(false)}
              className="rounded-full border border-white/10 px-3 py-1 text-[11px] text-muted hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {providersStatus.providers.map((p) => (
              <div
                key={p.platform}
                className="rounded-2xl border border-white/10 bg-[#1a080b] p-4 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-white">{p.displayName}</div>
                  <Badge tone={p.configuredOrDirectReady ? 'success' : 'warning'}>
                    {p.configuredOrDirectReady ? 'Unauth Endpoint Ready' : 'Auth / Index Needed'}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[11px] text-[#ebd1d4]">{p.statusSummary}</p>
                <div className="mt-2 space-y-1 text-[11px] text-muted">
                  <div>
                    <span className="font-medium text-[#f5d5d8]">Permitted endpoints: </span>
                    {p.disclosure.permittedEndpoints[0]}
                  </div>
                  <div>
                    <span className="font-medium text-[#f5d5d8]">Unavailable without auth: </span>
                    {p.disclosure.unavailableFields[0]}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {searchError && <ErrorBanner message={searchError} />}

      {searching && (
        <LoadingPanel label="Searching public platforms concurrently & running grounded NLP analysis..." />
      )}

      {/* Results + Summary + AI Intelligence Dashboard */}
      {!searching && activeSearch && (
        <div className="space-y-6">
          {/* A. Overall Search Summary Banner */}
          <Card className="border-white/10 bg-[#270e12]/95">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{activeSearch.mode} MODE</Badge>
                  <Badge
                    tone={
                      activeSearch.status === 'COMPLETED'
                        ? 'success'
                        : activeSearch.status === 'PARTIAL'
                        ? 'warning'
                        : 'danger'
                    }
                  >
                    {activeSearch.status}
                  </Badge>
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                    <Clock className="h-3 w-3" />
                    {activeSearch.executionTimeMs !== null
                      ? `${activeSearch.executionTimeMs} ms`
                      : 'N/A'}
                  </span>
                  <span className="text-[11px] text-muted">
                    · {new Date(activeSearch.createdAt).toLocaleString()}
                  </span>
                </div>
                <h2 className="mt-2 font-display text-2xl tracking-wide text-white">
                  RESULTS FOR &ldquo;{activeSearch.rawQuery}&rdquo;
                </h2>
              </div>

              <div className="flex flex-wrap gap-3">
                <div className="rounded-2xl border border-white/10 bg-[#1a080b] px-4 py-2.5 text-right">
                  <div className="text-[10px] uppercase tracking-wider text-muted">
                    Accessible Posts
                  </div>
                  <div className="font-display text-2xl text-white">
                    {activeSearch.totalResults}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/10 bg-[#1a080b] px-4 py-2.5 text-right">
                  <div className="text-[10px] uppercase tracking-wider text-muted">
                    Observed Authors
                  </div>
                  <div className="font-display text-2xl text-cream">
                    {activeSearch.uniqueAuthors !== null && activeSearch.authorsObservedCount > 0
                      ? activeSearch.uniqueAuthors
                      : 'N/A'}
                  </div>
                  <div className="text-[10px] text-muted">
                    {activeSearch.authorsObservedCount > 0
                      ? `across ${activeSearch.authorsObservedCount} attributed posts`
                      : 'author metadata unavailable'}
                  </div>
                </div>
              </div>
            </div>

            {/* Platform Availability Breakdown Grid */}
            <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {platformReports.map((rep) => (
                <div
                  key={rep.platform}
                  className="rounded-2xl border border-white/10 bg-[#1a080b]/90 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                        PLATFORM_META[rep.platform]?.badgeClass || ''
                      }`}
                    >
                      {PLATFORM_META[rep.platform]?.name || rep.platform}
                    </span>
                    <Badge tone={availabilityTone(rep.availability)}>
                      {availabilityLabel(rep.availability)}
                    </Badge>
                  </div>

                  <div className="mt-2.5 flex items-baseline justify-between">
                    <span className="font-display text-xl text-white">
                      {rep.resultCount}{' '}
                      <span className="font-sans text-[11px] font-normal text-muted">posts</span>
                    </span>
                    <span className="text-[10px] text-muted">{rep.elapsedMs} ms</span>
                  </div>

                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#dfc0c4]">
                    {rep.statusMessage}
                  </p>
                </div>
              ))}
            </div>
          </Card>

          {/* Main Grid: Feed Left (7 cols) + AI Intelligence Right (5 cols) */}
          <div className="grid gap-6 xl:grid-cols-12">
            {/* LEFT: Platform Tabs, Filters & Results Feed */}
            <div className="space-y-4 xl:col-span-7">
              {/* Platform Filter Tabs */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handlePlatformTabChange('ALL')}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                    activePlatformTab === 'ALL'
                      ? 'bg-accent text-white shadow'
                      : 'border border-white/10 bg-[#270e12] text-[#e8c8cc] hover:bg-white/[0.07]'
                  }`}
                >
                  All Platforms ({activeSearch.totalResults})
                </button>
                {platformReports.map((rep) => (
                  <button
                    key={rep.platform}
                    type="button"
                    onClick={() => handlePlatformTabChange(rep.platform)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      activePlatformTab === rep.platform
                        ? 'bg-accent text-white shadow'
                        : 'border border-white/10 bg-[#270e12] text-[#e8c8cc] hover:bg-white/[0.07]'
                    }`}
                  >
                    {PLATFORM_META[rep.platform].name} ({rep.resultCount})
                  </button>
                ))}
              </div>

              {/* Granular Search Results Filters */}
              <Card className="border-white/10 bg-[#250d11]/90 p-4">
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  <Input
                    value={filterKeyword}
                    onChange={(e) => setFilterKeyword(e.target.value)}
                    placeholder="Filter by keyword or author..."
                  />
                  <Input
                    value={filterHashtag}
                    onChange={(e) => setFilterHashtag(e.target.value)}
                    placeholder="Filter by #hashtag..."
                  />
                  <Select
                    value={filterSentiment}
                    onChange={(e) => setFilterSentiment(e.target.value)}
                  >
                    <option value="ALL">All Sentiments</option>
                    <option value="POSITIVE">Positive</option>
                    <option value="NEUTRAL">Neutral</option>
                    <option value="NEGATIVE">Negative</option>
                    <option value="MIXED">Mixed / Uncertain</option>
                  </Select>
                  <Select
                    value={filterLanguage}
                    onChange={(e) => setFilterLanguage(e.target.value)}
                  >
                    <option value="ALL">All Languages</option>
                    <option value="en">English (en)</option>
                    <option value="hi">Hindi (hi)</option>
                    <option value="es">Spanish (es)</option>
                    <option value="fr">French (fr)</option>
                  </Select>
                  <Select
                    value={filterSort}
                    onChange={(e) =>
                      setFilterSort(e.target.value as 'relevance' | 'recent' | 'popularity')
                    }
                  >
                    <option value="relevance">Sort: Relevance</option>
                    <option value="recent">Sort: Newest Published</option>
                    <option value="popularity">Sort: Engagement</option>
                  </Select>
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={handleApplyPostFilters} className="flex-1">
                      Apply
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleClearPostFilters}
                      title="Reset filters"
                    >
                      Reset
                    </Button>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={hideDuplicates}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setHideDuplicates(checked);
                        if (activeSearch) {
                          fetchFilteredResults(activeSearch.id, {
                            targetPage: 1,
                            append: false,
                            dedup: checked,
                          });
                        }
                      }}
                      className="rounded border-white/20 bg-[#1a080b]"
                    />
                    Hide duplicate / syndicated posts
                  </label>
                  <span>
                    Showing {results.length} of {pagination.total} matching stored results
                  </span>
                </div>
              </Card>

              {/* Content Results Feed */}
              {resultsLoading && results.length === 0 ? (
                <LoadingPanel label="Loading matching results..." />
              ) : results.length === 0 ? (
                <EmptyState
                  title="No Accessible Results Match These Filters"
                  description="Either the selected platforms returned 0 unauthenticated public results for this query, or your active filters narrowed the feed to zero items."
                  action={
                    <Button variant="outline" size="sm" onClick={handleClearPostFilters}>
                      Reset Feed Filters
                    </Button>
                  }
                />
              ) : (
                <div className="space-y-3">
                  {results.map((item) => {
                    const isExpanded = Boolean(expandedCards[item.id]);
                    const displayDate = formatDateSafe(item.publishedAt);
                    const hasLongText = item.text.length > 360;
                    const bodyText =
                      isExpanded || !hasLongText ? item.text : `${item.text.slice(0, 360)}…`;

                    return (
                      <Card
                        key={item.id}
                        className="border-white/10 bg-[#270e12]/90 p-4 transition hover:border-white/20"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                                PLATFORM_META[item.platform]?.badgeClass || ''
                              }`}
                            >
                              {PLATFORM_META[item.platform]?.name || item.platform}
                            </span>
                            <Badge>{item.sourceType}</Badge>
                            {item.sentiment && (
                              <Badge tone={sentimentTone(item.sentiment)}>
                                {item.sentiment}
                              </Badge>
                            )}
                            {item.primaryTopic && <Badge tone="info">{item.primaryTopic}</Badge>}
                            {item.safetyLevel &&
                              item.safetyLevel !== 'NONE' &&
                              item.safetyLevel !== 'LOW' && (
                                <Badge tone="danger">
                                  <ShieldAlert className="h-3 w-3" />
                                  {item.safetyLevel} Sensitive
                                </Badge>
                              )}
                          </div>

                          <a
                            href={item.canonicalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[11px] font-medium text-white transition hover:bg-accent hover:border-transparent"
                          >
                            Open Original
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>

                        {item.title && (
                          <h3 className="mt-2.5 text-sm font-semibold text-white">{item.title}</h3>
                        )}

                        <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-[#f0d8db]">
                          {bodyText}
                        </p>

                        {hasLongText && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCards((prev) => ({ ...prev, [item.id]: !isExpanded }))
                            }
                            className="mt-1 text-[11px] font-medium text-accent hover:underline"
                          >
                            {isExpanded ? 'Show less' : 'Read full snippet'}
                          </button>
                        )}

                        {item.hashtags.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {item.hashtags.slice(0, 8).map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => {
                                  setFilterHashtag(tag);
                                  if (activeSearch) {
                                    fetchFilteredResults(activeSearch.id, {
                                      targetPage: 1,
                                      append: false,
                                      hashtag: tag,
                                    });
                                  }
                                }}
                                className="inline-flex items-center gap-0.5 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-[#f4e59e] hover:bg-white/[0.12]"
                              >
                                <Hash className="h-2.5 w-2.5" />
                                {tag.replace(/^#/, '')}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Grounded Metadata Footer */}
                        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2.5 text-[11px] text-muted">
                          <div className="flex flex-wrap items-center gap-3">
                            {(item.authorName || item.authorHandle) && (
                              <span className="inline-flex items-center gap-1 text-[#e8ccd0]">
                                <Users className="h-3 w-3" />
                                {item.authorName || item.authorHandle}
                              </span>
                            )}
                            {item.communityOrChannel && <span>{item.communityOrChannel}</span>}
                            {displayDate && (
                              <span className="inline-flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                {displayDate}
                              </span>
                            )}
                            <span className="text-[10px] opacity-80">
                              via {item.sourceProvider}
                            </span>
                          </div>

                          <div className="flex items-center gap-3">
                            {item.likeCount !== null && (
                              <span className="inline-flex items-center gap-1">
                                <ThumbsUp className="h-3 w-3" />
                                {item.likeCount}
                              </span>
                            )}
                            {item.commentCount !== null && (
                              <span className="inline-flex items-center gap-1">
                                <MessageSquare className="h-3 w-3" />
                                {item.commentCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </Card>
                    );
                  })}

                  {/* Pagination */}
                  {(pagination.hasMore || page > 1) && (
                    <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#250d11] px-4 py-3 text-xs">
                      <span className="text-muted">
                        Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
                      </span>
                      <div className="flex items-center gap-2">
                        {pagination.hasMore && (
                          <Button
                            variant="outline"
                            size="sm"
                            loading={resultsLoading}
                            onClick={() =>
                              activeSearch &&
                              fetchFilteredResults(activeSearch.id, {
                                targetPage: page + 1,
                                append: true,
                              })
                            }
                          >
                            Load More Results
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* RIGHT: AI-Powered Social Intelligence Panel */}
            <div className="space-y-4 xl:col-span-5">
              {insightsReport && (
                <>
                  {/* Executive Grounded Summary */}
                  <Card className="border-white/10 bg-gradient-to-br from-[#2d1014] to-[#210b0e]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Brain className="h-4 w-4 text-[#f4e59e]" />
                        <h3 className="font-display text-lg tracking-wide text-white">
                          AI DISCOURSE INTELLIGENCE
                        </h3>
                      </div>
                      <Badge tone="info">
                        {insightsReport.aiProvider} · {insightsReport.aiModel}
                      </Badge>
                    </div>

                    <p className="mt-3 text-xs leading-relaxed text-[#f1d9dc]">
                      {insightsReport.discussionSummary}
                    </p>

                    {insightsReport.keyThemes.length > 0 && (
                      <div className="mt-3.5">
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                          Emerging Themes
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {insightsReport.keyThemes.map((theme) => (
                            <Badge key={theme} tone="default">
                              {theme}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="mt-4 rounded-xl border border-white/10 bg-[#18070a]/90 p-3 text-[11px] leading-relaxed text-[#cfb0b4]">
                      <span className="font-semibold text-[#f4e59e]">Methodology Caveat: </span>
                      {insightsReport.methodologyNote}
                    </div>
                  </Card>

                  {/* Sentiment & Topic Distribution Charts */}
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
                    <Card className="border-white/10 bg-[#270e12]/90">
                      <h4 className="font-display text-base tracking-wide text-white">
                        SENTIMENT DISTRIBUTION
                      </h4>
                      {sentimentChartData.length === 0 ? (
                        <p className="mt-3 text-xs text-muted">
                          No posts available to compute sentiment breakdown.
                        </p>
                      ) : (
                        <div className="mt-3 grid grid-cols-2 items-center gap-2">
                          <div className="h-40 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <PieChart>
                                <Pie
                                  data={sentimentChartData}
                                  dataKey="value"
                                  nameKey="name"
                                  innerRadius={34}
                                  outerRadius={56}
                                  paddingAngle={2}
                                >
                                  {sentimentChartData.map((entry) => (
                                    <Cell key={entry.key} fill={entry.color} />
                                  ))}
                                </Pie>
                                <Tooltip
                                  contentStyle={{
                                    backgroundColor: '#1f090c',
                                    borderColor: 'rgba(255,255,255,0.15)',
                                    borderRadius: '12px',
                                    fontSize: '11px',
                                  }}
                                />
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                          <div className="space-y-1.5 text-xs">
                            {sentimentChartData.map((s) => (
                              <div key={s.key} className="flex items-center justify-between">
                                <span className="flex items-center gap-1.5 text-[#ebd1d4]">
                                  <span
                                    className="h-2.5 w-2.5 rounded-full"
                                    style={{ backgroundColor: s.color }}
                                  />
                                  {s.name}
                                </span>
                                <span className="font-semibold text-white">{s.value}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </Card>

                    <Card className="border-white/10 bg-[#270e12]/90">
                      <h4 className="font-display text-base tracking-wide text-white">
                        TOPIC DISTRIBUTION
                      </h4>
                      {topicChartData.length === 0 ? (
                        <p className="mt-3 text-xs text-muted">No recurring topics extracted yet.</p>
                      ) : (
                        <div className="mt-3 h-48 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={topicChartData} layout="vertical" margin={{ left: 6, right: 16 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                              <XAxis type="number" tick={{ fill: '#b89499', fontSize: 10 }} />
                              <YAxis
                                type="category"
                                dataKey="name"
                                width={128}
                                tick={{ fill: '#f2d9dc', fontSize: 10 }}
                              />
                              <Tooltip
                                contentStyle={{
                                  backgroundColor: '#1f090c',
                                  borderColor: 'rgba(255,255,255,0.15)',
                                  borderRadius: '12px',
                                  fontSize: '11px',
                                }}
                              />
                              <Bar dataKey="count" fill="#ec5f63" radius={[0, 6, 6, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </Card>
                  </div>

                  {/* Time Trends & Historical Comparison */}
                  <Card className="border-white/10 bg-[#270e12]/90">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <TrendingUp className="h-4 w-4 text-cream" />
                        <h4 className="font-display text-base tracking-wide text-white">
                          TIMELINE &amp; HISTORICAL BASELINE
                        </h4>
                      </div>
                      <Badge
                        tone={insightsReport.trendSummary.hasHistoricalBaseline ? 'success' : 'info'}
                      >
                        {insightsReport.trendSummary.hasHistoricalBaseline
                          ? `${insightsReport.trendSummary.previousRunCount} prior runs`
                          : 'Single Snapshot'}
                      </Badge>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-[#dec0c4]">
                      {insightsReport.trendSummary.note}
                    </p>

                    {insightsReport.timeTrends.length > 0 && (
                      <div className="mt-3 h-40 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={insightsReport.timeTrends}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                            <XAxis dataKey="date" tick={{ fill: '#b89499', fontSize: 10 }} />
                            <YAxis tick={{ fill: '#b89499', fontSize: 10 }} width={28} />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: '#1f090c',
                                borderColor: 'rgba(255,255,255,0.15)',
                                borderRadius: '12px',
                                fontSize: '11px',
                              }}
                            />
                            <Area
                              type="monotone"
                              dataKey="count"
                              stroke="#f4e59e"
                              fill="#ec5f63"
                              fillOpacity={0.28}
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </Card>

                  {/* Recurring Issues & Common Questions */}
                  {(insightsReport.recurringIssues.length > 0 ||
                    insightsReport.frequentlyAskedQuestions.length > 0) && (
                    <Card className="border-white/10 bg-[#270e12]/90 space-y-4">
                      {insightsReport.recurringIssues.length > 0 && (
                        <div>
                          <div className="flex items-center gap-2">
                            <AlertCircle className="h-4 w-4 text-[#ff9ea9]" />
                            <h4 className="font-display text-base tracking-wide text-white">
                              RECURRING ISSUES &amp; CONCERNS
                            </h4>
                          </div>
                          <div className="mt-2.5 space-y-2">
                            {insightsReport.recurringIssues.map((issue) => (
                              <div
                                key={issue.issue}
                                className="rounded-xl border border-white/[0.07] bg-[#1a080b] p-3 text-xs"
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-white">{issue.issue}</span>
                                  <Badge>{issue.count} mentions</Badge>
                                </div>
                                {issue.sampleQuotes[0] && (
                                  <p className="mt-1.5 text-[11px] italic text-muted">
                                    &ldquo;{issue.sampleQuotes[0]}&rdquo;
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {insightsReport.frequentlyAskedQuestions.length > 0 && (
                        <div>
                          <h4 className="font-display text-base tracking-wide text-white">
                            FREQUENTLY ASKED QUESTIONS IN DISCUSSIONS
                          </h4>
                          <ul className="mt-2 space-y-1.5 text-xs text-[#ecd2d5]">
                            {insightsReport.frequentlyAskedQuestions.map((faq) => (
                              <li
                                key={faq.question}
                                className="flex items-start justify-between gap-2 rounded-xl bg-[#1a080b] px-3 py-2"
                              >
                                <span>{faq.question}</span>
                                <span className="shrink-0 text-[10px] text-muted">
                                  ×{faq.count}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </Card>
                  )}

                  {/* Cross-Platform Narrative Comparison */}
                  {insightsReport.crossPlatformInsights.length > 0 && (
                    <Card className="border-white/10 bg-[#270e12]/90">
                      <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-lavender" />
                        <h4 className="font-display text-base tracking-wide text-white">
                          HOW DISCUSSION DIFFERS ACROSS PLATFORMS
                        </h4>
                      </div>
                      <div className="mt-3 space-y-2">
                        {insightsReport.crossPlatformInsights.map((cp) => (
                          <div
                            key={cp.platform}
                            className="rounded-xl border border-white/[0.07] bg-[#1a080b] p-3 text-xs"
                          >
                            <div className="font-semibold text-white">
                              {PLATFORM_META[cp.platform]?.name || cp.platform}
                            </div>
                            <p className="mt-1 text-[11px] leading-relaxed text-[#dec0c4]">
                              {cp.summary}
                            </p>
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* First-visit Feature Explanation Grid when no search executed yet */}
      {!searching && !activeSearch && (
        <div className="mx-auto grid max-w-5xl gap-4 md:grid-cols-3">
          <Card className="border-white/10 bg-[#270e12]/80">
            <div className="flex items-center gap-2 text-[#f4e59e]">
              <Globe className="h-4 w-4" />
              <h3 className="font-display text-base tracking-wide text-white">
                ZERO-LOGIN PUBLIC SEARCH
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#d9b8bc]">
              Search public social conversations immediately without connecting personal accounts.
              Platforms that block unauthenticated keyword search report unavailability honestly.
            </p>
          </Card>

          <Card className="border-white/10 bg-[#270e12]/80">
            <div className="flex items-center gap-2 text-[#a4ccff]">
              <Brain className="h-4 w-4" />
              <h3 className="font-display text-base tracking-wide text-white">
                GROUNDED AI ANALYSIS
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#d9b8bc]">
              Every sentiment breakdown, recurring complaint, FAQ, and topic distribution is
              computed strictly from retrieved public posts using SIO&apos;s local NLP service.
            </p>
          </Card>

          <Card className="border-white/10 bg-[#270e12]/80">
            <div className="flex items-center gap-2 text-[#98eab0]">
              <CheckCircle2 className="h-4 w-4" />
              <h3 className="font-display text-base tracking-wide text-white">
                ADVANCED OPS PRESERVED
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#d9b8bc]">
              Continuous monitoring tasks, human review queues, CRM lead outreach, and workspace
              analytics remain available in the advanced workspace navigation.
            </p>
          </Card>
        </div>
      )}
    </div>
  );

  // If authenticated, render inside full SIO workspace navigation shell
  if (!authLoading && user) {
    return (
      <AppShell title="Universal Social Search">
        {coreContent}
      </AppShell>
    );
  }

  // Public unauthenticated view (no workspace login required to search)
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#210a0d]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1380px] items-center justify-between px-5 py-3.5 lg:px-9">
          <Link href="/" className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-2xl bg-gradient-to-br from-[#ec5f63] to-[#b8323e] font-display text-lg text-white shadow-md">
              S
            </div>
            <div>
              <div className="font-display text-lg tracking-wider text-white">
                SOCIAL INTELLIGENCE OS
              </div>
              <div className="text-[10px] uppercase tracking-widest text-muted">
                Universal Public Search Engine
              </div>
            </div>
          </Link>

          <div className="flex items-center gap-2.5">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/[0.12]"
            >
              <Lock className="h-3.5 w-3.5 text-[#f4e59e]" />
              Workspace Sign In
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1380px] px-5 py-7 lg:px-9">{coreContent}</main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-background p-6">
          <LoadingPanel label="Loading Social Intelligence Search Engine..." />
        </div>
      }
    >
      <UniversalSearchEngineContent />
    </Suspense>
  );
}
