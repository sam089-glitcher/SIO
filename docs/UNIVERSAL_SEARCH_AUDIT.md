# SIO — Universal Social Search & Intelligence Engine Audit & Plan

**Audit Date:** 2026-12-12  
**Repository:** `c:\Users\Saumitra\Downloads\social-intelligence-os`

---

## 1. Existing Architecture Audit

SIO is an npm-workspaces TypeScript + Python monorepo:

- **`shared/` (`@sio/shared`)**: Core domain types (`types.ts`), Zod request schemas (`schemas.ts`), AES-256-GCM encryption/hashing helpers (`crypto.ts`), Agent Reach capability matrix & error classifier (`agentReach.ts`), persistence/deduplication helpers (`persistence.ts`), text sanitization (`text.ts`), and legacy browser connector interfaces (`connectors/*`, `browser/sessionManager.ts`).
- **`backend/` (`@sio/backend`)**: Express API server (`app.ts`, `server.ts`, port `4000`) with JWT + RBAC auth (`middleware/auth.ts`), Prisma ORM (`db/prisma.ts`), BullMQ queue producer (`services/queue.ts`), AI service HTTP client (`services/aiClient.ts`), Agent Reach diagnostics/login service (`services/agentReachService.ts`), and route modules (`auth`, `platforms`, `tasks`, `content`, `ai`, `reviews`, `leads`, `campaigns`, `analytics`, `settings`).
- **`workers/` (`@sio/workers`)**: BullMQ ingestion and health workers (`worker.ts`, `processors.ts`, health port `4010`) plus the `integrations/agent-reach/` CLI adapter (`agentReachClient.ts`, `agentReachAdapter.ts`, `agentReachCapabilities.ts`, `agentReachHealth.ts`).
- **`ai-service/`**: FastAPI service (port `8000`) providing `GET /health` and `POST /analyze`, backed by deterministic NLP + TF-IDF cosine similarity deduplication (`nlp_engine.py`) and optional OpenAI / HuggingFace / local LLM dispatch (`providers.py`).
- **`frontend/` (`@sio/frontend`)**: Next.js 15 App Router dark dashboard (port `3000`) with Tailwind CSS (`Bebas Neue` display + `Inter` body), `AppShell.tsx`, `AuthProvider.tsx`, `ToastProvider.tsx`, Recharts charts, and pages for Overview (`/`), Tasks (`/tasks`), Platforms (`/platforms`), Discovery (`/discovery`), Leads (`/leads`), Intelligence (`/intelligence`), Review (`/review`), Campaigns (`/campaigns`), Analytics (`/analytics`), and Settings (`/settings`).
- **`prisma/schema.prisma`**: PostgreSQL 19 schema centered around `MonitoringTask`, `PlatformConnection`, `DiscoveredContent`, `ContentMetadata`, `CommentRecord`, `AIAnalysis`, `Topic`, `TopicCluster`, `ProcessingJob`, `ReviewQueue`, `LeadSignal`, `Campaign`, `ConsentRecord`, `AuditLog`.

---

## 2. Existing Discovery, Connector, AI & Database Assessment

- **Discovery & Ingestion Today**:
  - Task-centric: requires `Organisation` -> `PlatformConnection` (user browser login via Agent Reach) -> `MonitoringTask` (`keywords`/`hashtags`/`platforms`) -> BullMQ `INGESTION` job -> `DiscoveredContent` (requires non-null `taskId`).
  - `/discovery` and `AppShell` search box only query **already-stored PostgreSQL rows** (`GET /api/content`), NOT live external search across platforms.
  - `/` (Homepage) currently shows static task-pipeline Overview metrics rather than a universal Google-like search bar.
- **AI Engine Today**:
  - `ai-service` (`POST /analyze`) performs per-item `assess_safety`, `analyze_sentiment` (`POSITIVE`/`NEUTRAL`/`NEGATIVE`/`MIXED`), `classify_topic`, keyword/question/gap extraction, and `detect_duplicates_tfidf`.
  - **Gap**: `TOPIC_RULES` in `ai-service/app/nlp_engine.py` is heavily specialized to 6 healthcare/privacy topics and lacks general public-discourse domains (`employment/economy`, `AI/technology`, `climate/environment`, `cyberbullying/online safety`, `customer complaints/product issues`), and `ai-service` has no single-call **search-level intelligence synthesizer** (cross-platform comparison, recurring issues/complaints summary, trend comparison vs prior runs, epistemic caveats).
- **Database Today**:
  - `DiscoveredContent` requires a `MonitoringTask` (`taskId` non-nullable) and unique `[organisationId, platform, externalId]`.
  - There are no models for **on-demand Universal Search runs**, **per-platform search execution status**, or **search-level aggregate AI reports / trend snapshots**.

---

## 3. Reusable Components

| Component | Path | Reuse Role |
|---|---|---|
| Safety, sentiment, TF-IDF dedup, LLM dispatcher | `ai-service/app/nlp_engine.py`, `providers.py` | Core NLP pipeline & safety rules (`HIGH`, `CRITICAL_SAFETY`), extended for broad topics + search-level synthesis |
| AI HTTP client | `backend/src/services/aiClient.ts` | Reuse pattern for `callAIServiceAnalyzeSearch(...)` |
| Auth, rate limiting, sanitization, error handling | `backend/src/middleware/*` | Reuse `authenticate`, optional auth resolution, `sanitizeDeep`, `AppError`, `express-rate-limit` |
| Hash/dedup/text utilities | `shared/src/persistence.ts`, `shared/src/text.ts` | Reuse `computeContentHash`, `finiteEngagementCount`, `safeValidDate`, `sanitizeDatabaseValue` |
| UI design system & charts | `frontend/src/components/AppShell.tsx`, `ui/primitives.tsx` | Preserve existing dark burgundy/accent theme, `Bebas Neue` + `Inter`, `Card`/`Badge`/`Button`/Recharts |
| Existing pipeline pages (`/tasks`, `/platforms`, `/discovery`, `/review`, `/leads`, `/campaigns`, `/analytics`) | `frontend/src/app/*` | Keep 100% intact; relocate old `/` pipeline overview to `/overview` so nothing is removed |

---

## 4. Verified Unauthenticated Platform Search Capabilities & Limitations

Live HTTP & CLI probes executed against real endpoints from this host on **2026-12-12**:

| Platform | Direct Unauthenticated Endpoint Tested | Live Probe Result | Search Provider / Index Fallback | Accessible Without Login | Unavailable / Limitations | Keys / Quotas |
|---|---|---|---|---|---|---|
| **Reddit** | `www.reddit.com/search.json`, `old.reddit.com/search.json`, `www.reddit.com/search.rss`, `api.pullpush.io/reddit/search/submission/` | `www.reddit.com/search.json` -> **`403`**; `old.reddit.com` -> `302`; `.rss` -> `404`/`429`; **Pullpush API (`api.pullpush.io`) -> `200 OK`** (structured JSON posts + comments) | 1. **Pullpush Public Reddit API** (live verified zero-auth)<br>2. Optional **Reddit OAuth** (`REDDIT_CLIENT_ID`/`SECRET`)<br>3. Optional **Compliant Web Search Index** (Exa/Tavily/Serper/Brave) | Post title, selftext, author username, subreddit, `created_utc`, score, comment count, permalink, top comments via `/reddit/search/comment/` | Pullpush archive index lags real-time Reddit by weeks/months (latest observed `2026-10-13`); direct `reddit.com` blocks unauthenticated `.json` | Pullpush: **No key required**; subject to public endpoint availability |
| **LinkedIn** | `linkedin.com/search/results/content/`, `linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search` | Feed/content search -> **`307`** (login wall); **Public Guest Jobs API -> `200 OK`** (`30KB` job cards HTML); **Agent Reach Exa MCP (`site:linkedin.com/posts`) -> `200 OK`** (`1.5s`, returned real public posts with reactions & comments) | 1. **Compliant Web Search Index** (`EXA_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GOOGLE_CSE_API_KEY`+`CX`, or unthrottled Exa MCP) for `linkedin.com/posts` & `/pulse`<br>2. **LinkedIn Guest Jobs API** (`jobs-guest`) for job listings | Public LinkedIn posts via compliant web search (author, post text, date, reactions/comments when indexed); public job listings directly unauthenticated (`contentType: job_posting`) | Direct unauthenticated scraping of LinkedIn user feeds/posts returns `307` login wall; Guest Jobs only returns hiring posts, not organic social discussions | Guest Jobs: **No key**; LinkedIn posts via web search: Exa free MCP shares strict IP burst limit unless `EXA_API_KEY` or another web search key is configured |
| **X (Twitter)** | `x.com/search?q=...`, Agent Reach Exa MCP `site:x.com` | Direct `x.com/search` -> **`307`** (login wall); Exa MCP -> **`200 OK`** when unthrottled, then **`RATE_LIMITED`** after burst (`3569s` cooldown) | 1. **Official X API v2 Recent Search** when `X_BEARER_TOKEN` configured<br>2. **Compliant Web Search Index** (strictly filtered to `x.com` / `twitter.com` status/profile URLs) | Tweet text/snippets, handles, timestamps, URLs when X API v2 Bearer Token or an accessible web search provider returns real `x.com`/`twitter.com` links | Direct unauthenticated X search is login-walled (`307`); Exa unauthenticated search frequently includes third-party mirrors unless strictly filtered; shared unauthenticated Exa MCP is rate-limited quickly | Official X v2 requires `X_BEARER_TOKEN`; web index reliable with `EXA_API_KEY`/`SERPER_API_KEY`/`TAVILY_API_KEY`/`BRAVE_SEARCH_API_KEY` |
| **Instagram** | `instagram.com/api/v1/web/search/topsearch/`, Bing RSS check, DuckDuckGo HTML | Instagram web search -> **`404` (`not-logged-in`)**; Bing RSS -> ignored `site:` filter; DDG HTML -> **`202`** anti-bot challenge | 1. **Meta Graph API** (`INSTAGRAM_ACCESS_TOKEN` + `INSTAGRAM_BUSINESS_ACCOUNT_ID`) for hashtag search<br>2. **Compliant Web Search Index** (`site:instagram.com/p/` OR `site:instagram.com/reel/`) | Publicly indexed post/reel snippets, hashtags, handles, URLs when compliant search API or Graph API is available/configured | No unauthenticated direct keyword/hashtag endpoint exists on Instagram; even authenticated Agent Reach only searches users, not posts; unauthenticated comment lists unavailable | Requires Meta Graph token or configured compliant web search API key (or unthrottled Exa MCP) |

*(Note: Bing RSS was tested and rejected because it ignored `site:` constraints and returned generic WHO/Wikipedia links. DuckDuckGo HTML/Lite returned HTTP `202` challenge pages and is NOT scraped.)*

---

## 5. Concise Implementation Plan

### Phase 1 — Schema & Shared Search Contracts (`prisma/`, `shared/`)
1. Add Prisma models (`UniversalSearchRun`, `UniversalSearchResult`, `UniversalSearchPlatformReport`, enum `UniversalSearchMode`, `UniversalSearchStatus`) with indexes on `normalizedQuery`, `createdAt`, `organisationId`, and migration SQL.
2. Add shared TypeScript types & Zod schemas in `shared/src/universalSearch.ts` for:
   - `UniversalSearchProvider` interface (`platform`, `providerId`, `isAvailable()`, `search(query, filters)`, `normalizeResults(...)`)
   - Query normalization (extracting hashtags, normalized terms, query intent)
   - Search modes (`QUICK`, `DEEP`, `TREND`), filters (`platforms`, `hashtag`, `dateFrom`, `dateTo`, `language`, `sentiment`, `sort`: `relevance` | `recent` | `popularity`), pagination, and honest per-platform status codes (`AVAILABLE`, `PARTIAL`, `RATE_LIMITED`, `UNAVAILABLE_WITHOUT_AUTH`, `PROVIDER_NOT_CONFIGURED`, `ERROR`).

### Phase 2 — Universal Search Orchestrator & Platform Adapters (`backend/src/services/search/`)
1. Implement `QueryUnderstanding` normalizer (`normaliseUniversalQuery`).
2. Implement compliant Web Search Index transport (`webSearchProviders.ts`) supporting configured APIs (`EXA_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GOOGLE_CSE_API_KEY`+`GOOGLE_CSE_CX`) plus rate-limit-aware fallback to Exa's free MCP (`https://mcp.exa.ai/mcp`) without retrying on `429`/cooldown.
3. Implement 4 independent adapters executing concurrently via `Promise.allSettled`:
   - `redditSearchProvider.ts`: Live Pullpush API (`/reddit/search/submission/` + `/reddit/search/comment/` in `DEEP` mode), optional Reddit OAuth, plus optional compliant web-index enrichment.
   - `linkedinSearchProvider.ts`: Compliant web index (`site:linkedin.com/posts OR site:linkedin.com/pulse`) + honest Public Guest Jobs fallback (`linkedin.com/jobs-guest`, clearly labeled `sourceType: "job_posting"` / filterable) with transparent status messaging.
   - `xSearchProvider.ts`: Official X API v2 (`X_BEARER_TOKEN`) when configured + compliant web-index `site:x.com` / `site:twitter.com` strictly verified by hostname; otherwise reports `UNAVAILABLE_WITHOUT_AUTH`.
   - `instagramSearchProvider.ts`: Official Meta Instagram Graph API when configured + compliant web-index `site:instagram.com/p/ OR site:instagram.com/reel/` strictly verified by hostname; otherwise reports `UNAVAILABLE_WITHOUT_AUTH` (`"Results unavailable without an authorised source or configured search index"`).
4. Implement cross-provider deduplication (canonical URL + content hash + AI TF-IDF similarity) and honest aggregate counts (unique author count computed *only* across results that carry non-empty public author fields, explicitly labeled as observed authors).

### Phase 3 — AI Intelligence Synthesis (`ai-service/`)
1. Expand `ai-service/app/nlp_engine.py` topic rules and lexicons across public discourse domains (economy/employment, AI/tech, climate, cyberbullying/harassment, consumer complaints/bugs, health/safety) plus dynamic keyword fallback.
2. Add `POST /analyze-search` in `ai-service/app/main.py`:
   - Computes per-post sentiment, topic, keywords, questions, safety level, language, and TF-IDF duplicates.
   - Computes aggregate sentiment/platform/topic distributions, key discussion insights, recurring issues/complaints, cross-platform differences, and epistemic disclaimers (volume != people count).
   - Modes: `QUICK` (fast rule NLP + summary), `DEEP` (full extraction + active LLM/HF provider if configured + deeper comment/issue synthesis), `TREND` (time-bucketed post volume + comparison vs historical PostgreSQL `UniversalSearchRun` records when `>= 2` timestamped snapshots exist; honest insufficient-history note otherwise).

### Phase 4 — Backend Search API (`backend/src/routes/search.routes.ts`)
1. Endpoints mounted at `/api/search`:
   - `POST /api/search/universal` — Execute concurrent universal search, normalize, deduplicate, run AI synthesis, persist `UniversalSearchRun` + `UniversalSearchResult` + `UniversalSearchPlatformReport` in PostgreSQL. Works seamlessly with optional SIO auth (`organisationId` persisted when logged in; anonymous searches work publicly without exposing any private org records).
   - `GET /api/search/history` — Recent searches for authenticated org (or empty/local recent list cleanly handled).
   - `GET /api/search/providers/status` — Real verified provider availability & configuration state per platform (never hardcoding unavailable providers as ready).
   - `GET /api/search/:searchId` — Summary, platform statuses, insights report.
   - `GET /api/search/:searchId/results` — Server-side filtered (`platform`, `hashtag`, `q`, `dateFrom`, `dateTo`, `language`, `sentiment`, `sort`: `relevance`/`recent`/`popularity`) & paginated results.
   - `GET /api/search/:searchId/insights` — Full AI insights, recurring issues, cross-platform breakdown, and historical trend points.

### Phase 5 — Google-Like Universal Search Homepage & UI (`frontend/`)
1. Move existing `/` pipeline Overview component cleanly to **`/overview`** and add it to navigation (`AppShell.tsx`), keeping all advanced tools (`Tasks`, `Platforms`, `Discovery`, `Leads`, `Intelligence`, `Review`, `Campaigns`, `Analytics`, `Settings`) accessible.
2. Transform **`/`** into the **SIO Universal Social Search & Intelligence Engine**:
   - Prominent centered Google-style universal search bar with quick suggestion chips (`#depression`, `mental health`, `unemployment`, `AI automation`, `cyberbullying`, `climate change`, `customer complaints`), mode selector (`Quick Search`, `Deep Search`, `Trend Analysis`), platform filter toggles, and recent searches.
   - **Overall Search Summary**: total accessible posts, per-platform status & count cards (e.g. `Instagram: Results unavailable without an authorised source`, `Reddit: N posts`), observed unique authors (with unknown count honestly shown when missing), execution time, timestamp.
   - **Platform Filter Tabs** + rich filter bar (hashtag/keyword refine, date range, language, sentiment, sort by relevance/date/popularity) + pagination / Load More.
   - **Content Cards**: Platform badge, author (when available), timestamp, hashtags, full snippet/title, engagement stats (when available), sentiment badge, topic chip, duplicate indicator, source attribution, and "Open Original Post" external link.
   - **AI Intelligence Panel**: Sentiment chart, platform comparison breakdown, topic distribution chart, time-series trend chart (or honest single-snapshot notice), recurring complaints/issues & questions, discussion summary, and population caveat banner.
   - Works cleanly both when signed into SIO (`AppShell`) and when visiting `/` directly without prior SIO login.

### Phase 6 — Tests & End-to-End Verification
1. Automated Vitest + Python pytest suites covering all 10 required scenarios (`keyword`, `hashtag`, `4-platform orchestration`, `one platform failing`, `zero results`, `invalid input`, `partial multi-platform results`, `dedup`, `AI analysis of real/fixture results`, `PostgreSQL persistence`, `tenant isolation`). Mocked network fixtures explicitly labeled as mocked.
2. Live unauthenticated search test against real public endpoints (e.g. `depression` / `AI automation` -> live Reddit/LinkedIn/AI service -> PostgreSQL -> HTTP 200 API verification + Next.js production build & live stack health verification).
