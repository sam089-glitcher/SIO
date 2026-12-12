# Agent Reach Integration Audit (`Phase 1` — Inspection Only)

**Repository:** `c:\Users\Saumitra\Downloads\social-intelligence-os`  
**Upstream Reference:** `https://github.com/Panniantong/Agent-Reach` (`main`, verified release `v1.6.1`, `MIT`)  
**Audit Date:** 2026-12-07  
**Phase Gate:** Phase 1 completed before edits; **Phase 2 live installation & verification addendum appended below** (2026-12-07) after installing official `agent-reach v1.6.1`.

> **Verification Standard:** Facts below come directly from inspected SIO files, live database/runtime state inspected in this session, and official `Panniantong/Agent-Reach` source (`v1.6.1`) downloaded for inspection. Anything that depends on live local installation or uninspected nested tool responses is explicitly marked **`UNKNOWN`** or **`UNVERIFIED`**.

---

## 1. Executive Summary

Social Intelligence OS (SIO) currently attempts social data collection via custom in-repo Playwright browser connectors (`shared/src/connectors/*` + `shared/src/browser/sessionManager.ts`), alongside an unused/sample Crawlee crawler (`workers/src/crawlers/testCrawler.ts`). The live pipeline fails for two distinct classes of reasons:

1. **In-repo connector and persistence bugs** (notably an unhandled `NaN` `commentCount` crash in `instagram.browser.connector.ts:403` -> `shared/src/persistence.ts:131`, and hardcoded `comments: []` stubs in the Reddit, LinkedIn, and X Playwright connectors).
2. **Upstream platform blocks and session disconnects** (`LINKEDIN` and `REDDIT` in `ERROR` due to `CHALLENGE_REQUIRED` / `REAUTH_REQUIRED` / `CAPTCHA_BLOCKED`, and `X` in `DISCONNECTED`).

Integrating **Agent Reach (`v1.6.1`)** gives SIO a structured JSON-emitting CLI wrapper over maintained community extraction backends (`opencli` + `public_web` + CloakBrowser/Chrome dedicated sessions). However, **inspecting Agent Reach's actual source code reveals critical capability gaps compared to SIO's current 4-platform assumptions**:

- **Reddit** (`optional`): Supports keyword `search`, `subreddit`, and post `read` (returning top comments in `raw.comments`, though full reply trees are not guaranteed).
- **X / Twitter** (`experimental`): Supports `search`, `profile`, `tweets`, and `thread` (single tweet + replies, no full tree guarantee; fragile anti-bot enforcement).
- **Instagram** (`experimental`, `opencli` only): Supports **user search only** (`search`), `profile <username>`, and `posts <username>` (specific handle's recent posts). It does **NOT** support keyword/hashtag post search and has **NO** unified comment-scraping action.
- **LinkedIn** (`optional`): Supports **`jobs` search** and **`read` strictly on `/jobs/view/<job-id>` URLs**. It does **NOT** support general social feed post search or LinkedIn comment scraping.

Instead of faking parity across unsupported endpoints or reinventing Playwright scrapers, the Phase 2–8 integration must introduce an explicit **Capability Matrix** (`AVAILABLE`, `AUTHENTICATION_REQUIRED`, `EXPERIMENTAL`, `UNSUPPORTED`, `UPSTREAM_ERROR`) and honor Agent Reach's documented constraints end-to-end across workers, backend APIs, and the frontend dashboard.

---

## 2. Existing SIO Architecture

Verified from `package.json`, workspace manifests, service source files, and runtime checks (`node -v`, `python --version`):

### 2.1 Monorepo & Runtimes
- **Package manager / layout:** `npm` workspaces monorepo (`package.json`) with 4 TypeScript packages:
  - `shared/`
  - `backend/`
  - `workers/`
  - `frontend/`
- **Toolchain versions:**
  - `engines.node >= 20.0.0` (verified host Node.js: `v25.6.0`)
  - `typescript ^5.8.2` (`tsconfig.base.json`)
  - `prisma ^6.6.0`, `@prisma/client ^6.19.3`
  - Verified host Python: `Python 3.11.9`
- **Auxiliary AI microservice (`ai-service/`):** Python FastAPI service (`ai-service/requirements.txt`) exposing analysis and safety screening on local port `8000` (`ai-service/app/providers.py`, `ai-service/app/nlp_engine.py`). Always runs deterministic safety assessment (`assess_safety`) before LLM or local NLP (`run_local_nlp_analysis`) enrichment.

### 2.2 Service Topology & Ports (Observed Running Locally)
| Component | Path | Purpose | Observed Local Port |
| --- | --- | --- | --- |
| Frontend | `frontend/` | React / Next.js dashboard (`/`, `/platforms`, `/tasks`, `/discovery`, `/leads`, `/intelligence`, `/review`, `/campaigns`, `/analytics`, `/settings`, `/login`, `/register`, `/c/[slug]`) | `3000` |
| Backend API | `backend/` | Express API (`app.ts`, `server.ts`), auth/RBAC, queue producer, CRUD & AI dispatch routes | `4000` |
| Workers | `workers/` | BullMQ consumers (`ingestionWorker`, `aiWorker`, `retentionWorker`, `sessionHealthWorker`), HTTP health server, periodic schedulers | `4010` |
| AI Service | `ai-service/` | FastAPI NLP, topic/sentiment/trend/safety engine | `8000` |
| PostgreSQL | `prisma/` | UTF-8 database (`social_intelligence_os_utf8`, migrated from earlier `WIN1252`) | `5432` |
| Redis | `backend/` & `workers/` | BullMQ queue broker | `6379` |

### 2.3 Database & Multi-Tenancy (`prisma/schema.prisma`)
- Uses PostgreSQL + Prisma 6.
- Multi-tenant isolation via `organisationId` (`@db.Uuid`) across core operational tables.
- Verified core models inspected:
  - `PlatformConnection`: per-organisation platform auth/session state (holds encrypted cookie/session blobs via `AES-256-GCM` in `shared/src/crypto.ts`).
  - `ProcessingJob`: tracks asynchronous job lifecycle (`INGESTION`, `AI_ANALYSIS`, etc.) with `status`, `startedAt`, `payload`.
  - `DiscoveredContent`: collected social posts (`platform`, `title`, `text`, `hashtags`, `processingStatus`, relation to `comments` and `task`).
  - `CommentRecord`: collected comments attached to `DiscoveredContent` (verified currently **0 rows** in live DB).
  - `LeadSignal`: extracted lead/CTA/contact signals (verified currently **0 rows** in live DB; exact full column list was not re-read in this final pass and must be verified against `prisma/schema.prisma` before Phase 3/4 schema updates).
  - `CampaignSubscriber`, `AuditLog`, `Notification`: campaign capture, audit logging, and safety/ops alerts (`info | warning | safety_alert | error`).

### 2.4 Queue & Worker Architecture (`backend/src/services/queue.ts`, `workers/src/worker.ts`)
- **4 BullMQ queues/workers:**
  1. `ingestionQueue` / `ingestionWorker`
  2. `aiQueue` / `aiWorker`
  3. `retentionQueue` / `retentionWorker`
  4. `sessionHealthQueue` / `sessionHealthWorker`
- **Worker Loops (`workers/src/worker.ts`):**
  - `schedulerInterval`: runs `scheduleDueTasks` every `30s`.
  - `sessionHealthInterval` & `retentionInterval`.
  - Health endpoint on `healthPort` (`4010`).
  - Graceful shutdown (`shutdown(signal)` on `SIGTERM` / `SIGINT`, lines 200–222) clears intervals, closes health HTTP server, workers, queues, Redis connection, and `prisma.$disconnect()`.
- **Synchronous vs Queued AI (`backend/src/routes/ai.routes.ts`):**
  - `GET /health` proxies `checkAIServiceHealth()`.
  - `POST /analyze` fetches up to 25 pending/queued/failed `DiscoveredContent` items (up to 20 comments each + up to 100 recent corpus items), creates an `ACTIVE` `ProcessingJob` (`AI_ANALYSIS`), calls `callAIServiceAnalyze` synchronously, and persists via `persistAIAnalysisBatch`.

---

## 3. Existing Scraping Implementation & Root Causes of Failure

### 3.1 Current Implementation
- `shared/src/connectors/registry.ts` dispatches platform tasks to 4 custom Playwright connectors backed by `BrowserSessionManager` (`shared/src/browser/sessionManager.ts`) and helper utilities (`shared/src/connectors/browserHelpers.ts`):
  - `shared/src/connectors/instagram.browser.connector.ts`
  - `shared/src/connectors/reddit.browser.connector.ts`
  - `shared/src/connectors/linkedin.browser.connector.ts`
  - `shared/src/connectors/x.browser.connector.ts`
- `workers/src/processors.ts` orchestrates task execution, connector invocation, persistence (`shared/src/persistence.ts`), and downstream AI queueing.
- `workers/src/crawlers/testCrawler.ts` contains a separate/sample Crawlee script unrelated to live connector routing.

### 3.2 Verified Errors & Root Causes
1. **Unhandled `NaN` `commentCount` Crash in Ingestion Persistence (Live Production Error):**
   - **Observed Failure:** `ProcessingJob` `3d549f01-a669-4bab-bd6f-629d4d65200d` (`INGESTION`) failed at `shared/dist/persistence.js:99:42` (`shared/src/persistence.ts:131`):
     `Invalid prisma.contentMetadata.updateMany() invocation ... Argument commentCount is missing.`
   - **Root Cause:** In `shared/src/connectors/instagram.browser.connector.ts:403`, the `count()` parser uses regex `^([\d.]+)\s*([KMB])?$`, which matches a lone dot `"."` and evaluates `parseFloat(".")` to `NaN`. Because `post.engagement.comments ?? validComments.length` preserves `NaN` (nullish coalescing only falls back on `null`/`undefined`), `NaN` reaches `prisma.contentMetadata.updateMany()`, which omits/rejects non-finite integers.
2. **Upstream Authentication, Challenge, & CAPTCHA Failures:**
   - **Observed DB State (`PlatformConnection`):**
     - `LINKEDIN`: `ERROR` (`CHALLENGE_REQUIRED` / `REAUTH_REQUIRED` / `CAPTCHA_BLOCKED`)
     - `REDDIT`: `ERROR` (`CHALLENGE_REQUIRED` / `REAUTH_REQUIRED` / `CAPTCHA_BLOCKED`)
     - `X`: `DISCONNECTED` (`NONE`)
     - `INSTAGRAM`: `LOGGED_IN` / `ACTIVE` (yet `CommentRecord = 0` and `LeadSignal = 0`)
3. **Comment Extraction Missing on 3 of 4 Platforms:**
   - `reddit.browser.connector.ts`, `linkedin.browser.connector.ts`, and `x.browser.connector.ts` hardcode `comments: []`. Even when posts are discovered, zero comment records or lead signals can ever be extracted.
4. **Fragile Instagram Comment Interception & DOM UI Artifact Pollution:**
   - `instagram.browser.connector.ts:371` only intercepts `/graphql/query` or `/api/v1/...comments` responses whose `content-type` matches JSON. Unmatched or DOM-rendered comment panels either yield nothing or previously captured standalone numeric counter strings (`"295"`, `"1,516"`), which required a standalone cleanup script (`scripts/cleanup-instagram-comment-artifacts.mjs`).
5. **Missing BullMQ Job Deduplication:**
   - `backend/src/routes/tasks.routes.ts` (`enqueueTaskRun` on `POST /:id/run`) and `workers/src/worker.ts` (`scheduleDueTasks` every 30s) create a new `ProcessingJob` and BullMQ queue item without enforcing `jobId` deduplication against already-`QUEUED` or `ACTIVE` jobs for the same `taskId`.
6. **Prior Windows PostgreSQL `WIN1252` Encoding Failures (`22P05`):**
   - Emoji/non-Latin scraped text previously triggered Postgres `22P05` errors; mitigated via migration to UTF-8 database `social_intelligence_os_utf8` (`scripts/migrate-db-encoding.mjs`) and `shared/src/text.ts` sanitization. Agent Reach output ingestion must continue passing all strings through `shared/src/text.ts`.

---

## 4. Agent Reach Installation Requirements & Host Status

### 4.1 Local Host Verification (Phase 1)
| Requirement | Source Spec (`v1.6.1`) | Host Check Result | Status |
| --- | --- | --- | --- |
| Python | `>= 3.10` (`pyproject.toml:2-3`) | `Python 3.11.9` | Ready |
| Node.js | Required for `opencli` channel installs (`manage.py:111-114`) | `v25.6.0` | Ready |
| `uv` | Package/tool manager used by `docs/install.md` | Not found (`Get-Command uv` failed) | **Missing (Phase 2)** |
| `agent-reach` CLI | GitHub release archive (`v1.6.1`) | Not found (`Get-Command agent-reach` failed) | **Missing (Phase 2)** |
| `~/.agent-reach/` | Runtime state, config & lock folder | `False` (does not exist) | **Missing (Phase 2)** |

### 4.2 Official Installation Procedure (`docs/install.md`, Windows)
1. **Install `uv`:**
   ```powershell
   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
   ```
2. **Install Agent Reach from GitHub (NEVER PyPI):**
   ```powershell
   uv tool install https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip
   ```
   > **CRITICAL (`docs/install.md:5`):** The `agent-reach` package on PyPI is an unrelated project. Do **not** install via `pip install agent-reach` or bare PyPI `uv tool install agent-reach`.
3. **Run initial setup:**
   ```powershell
   agent-reach setup
   ```
4. **Install required optional/experimental channels (`manage.py:111-114, 266-274`):**
   ```powershell
   agent-reach add reddit
   agent-reach add linkedin
   agent-reach add twitter
   agent-reach add instagram
   ```
   `agent-reach add <channel>` installs runtime dependencies (`node`, `opencli`, and Chrome / CloakBrowser runtime bindings where needed).

### 4.3 Runtime State, Browser Binding, & Windows Concurrency Locks
Verified from `agent_reach/runtime/state.py`, `browser_binding.py`, and `dispatch.py`:
- **Persistent state folder:** `~/.agent-reach/` (`state.json`, `config.yaml`, `browser-locks/`).
- **Shared dedicated browser profile:** Browser-backed channels use `profile_for = "dedicated"` (`OPENCLI_PROFILE`). All platforms on the host share this single Agent Reach-owned browser profile.
- **Cross-process concurrency limits & pacing (`dispatch.py:28, 133-146`, `browser_binding.py`):**
  - Uses OS file locks (`msvcrt.locking` on Windows) inside `~/.agent-reach/browser-locks/`.
  - `SITE_SLOTS = 2` concurrent queries per site.
  - `BROWSER_SLOTS = 4` concurrent browser queries total across all sites.
  - `QUEUE_WAIT = 120.0`s lock wait timeout.
  - `BROWSER_SEARCH_INTERVAL = 10.0`s pacing interval per site.
  - Exceeding slots or timing out on lock acquisition fails immediately with error code `BUSY`.

---

## 5. Verified Agent Reach CLI Commands, JSON Schema & Error Codes

Verified directly from `agent_reach/runtime/cli.py` and `agent_reach/runtime/result.py`:

### 5.1 CLI Command Surface (`cli.py:48-70, 549-582`)
- **Channel & URL execution:**
  - `agent-reach channels`
  - `agent-reach <channel> <action> [args] [--backend <name|public-web>] [--timeout SECONDS]`
  - `agent-reach read <url>`
- **Setup, diagnostics, & auth:**
  - `agent-reach setup [--text]`
  - `agent-reach add <channel>`
  - `agent-reach remove <channel>`
  - `agent-reach login <channel> [--import-existing|--sync]`
  - `agent-reach logout <channel>`
  - `agent-reach browser setup|status|stop|profiles|use`
  - `agent-reach doctor [--text]`
  - `agent-reach check [channel...] [--text] [--timeout SEC] [--search]`
  - `agent-reach update [--check|--sync-only]`
  - `agent-reach configure <key> [value]`
  - `agent-reach uninstall [--dry-run]`
  - `agent-reach version`

### 5.2 JSON Output Contract (`result.py:85-142`, `cli.py:82-90`)
All commands emit one JSON object to stdout (unless `--text` is passed on `setup`, `doctor`, or `check`) with exit code `0` when `ok: true` and `1` on error.

- **Channel action envelope (`result.py:85-142`):**
  ```json
  {
    "schema_version": 1,
    "ok": true,
    "channel": "reddit",
    "action": "search",
    "backend": "opencli",
    "items": [
      {
        "title": "string | null",
        "url": "string | null",
        "author": "string | null",
        "published_at": "string | null",
        "text": "string | null",
        "raw": {}
      }
    ],
    "meta": {
      "elapsed_ms": 1234,
      "attempts": []
    },
    "error": null
  }
  ```
- **Management command (`_mgmt`) envelope (`cli.py:82-90`):**
  ```json
  {
    "schema_version": 1,
    "ok": true,
    "action": "doctor",
    "result": {},
    "error": null
  }
  ```
- **Error object:** `{ "code": "<ERROR_CODE>", "message": "...", "hint": "..." }`.

### 5.3 Verified Error Codes (`result.py:23-30`, `browser_binding.py:76`)
- `NEED_SETUP` — channel/runtime not installed or setup incomplete.
- `NEED_LOGIN` — session authentication required for requested operation.
- `UPSTREAM_BROKEN` — upstream backend (`opencli` / web parser) broke or returned unexpected output.
- `TIMEOUT` — command execution timed out.
- `RATE_LIMITED` — upstream platform throttled requests.
- `PLATFORM_BLOCKED` — anti-bot / WAF / challenge block.
- `NOT_FOUND` — target resource/URL/user not found.
- `BAD_INPUT` — invalid arguments or unsupported URL/target format.
- `BUSY` — browser/site concurrency lock exhausted (`SITE_SLOTS` / `BROWSER_SLOTS` / `QUEUE_WAIT`).

---

## 6. Verified Capabilities, Gaps, & Unknowns Matrix

Verified from `agent_reach/channels/{reddit,twitter,instagram,linkedin}.py`, `skill/references/capabilities.md`, and `docs/README_en.md`:

| Platform | Agent Reach Level | Backends | Verified Commands & Args | SIO Capability Status | Known Gaps / Caveats |
| --- | --- | --- | --- | --- | --- |
| **Reddit** | `optional` | `opencli`, `public_web` (`reddit.com/r/`, `redd.it/`) | `search <query> [--limit N]` (`default=5`)<br>`read <target>` (`opencli reddit read <target> --limit 20`)<br>`subreddit <name> [--limit N]` (`default=5`) | `AVAILABLE` / `AUTHENTICATION_REQUIRED` (depending on command/state) | `read` merges top comments into `text` and `raw = {"post": ..., "comments": [...]}`; `capabilities.md:19` warns it does **not** guarantee full comment tree / all replies. |
| **X / Twitter** | `experimental` | `opencli`, `public_web` (`x.com/`, `twitter.com/`) | `search <query> [--limit N]` (`default=5`)<br>`profile <username>`<br>`tweets <username> [--limit N]` (`default=5`)<br>`thread <target>` | `EXPERIMENTAL` / `AUTHENTICATION_REQUIRED` | Marked `experimental`; strict anti-bot rules (`README_en.md`). `capabilities.md:20` notes single tweet readable, full reply tree not guaranteed. |
| **Instagram** | `experimental` | `opencli` **only** (no `public_web`) | `search <query> [--limit N]` (**users search ONLY**)<br>`profile <username>`<br>`posts <username> [--limit N]` (`default=6`, maps to `opencli instagram user <username> --limit N`) | User/Profile/User-Posts: `EXPERIMENTAL` / `AUTHENTICATION_REQUIRED`<br>Keyword/Hashtag Post Search: **`UNSUPPORTED`**<br>Unified Comment Extraction: **`UNSUPPORTED`** | `instagram.py:22`: `"Search users (not posts)"`. No hashtag/keyword post discovery action. `capabilities.md:22`: `"无统一评论动作"` (no unified comment action). |
| **LinkedIn** | `optional` | `opencli`, `public_web` (`linkedin.com/jobs/view/`) | `jobs <query> [--location LOC] [--limit N]` (`default=5`)<br>`read <target>` (**strictly `/jobs/view/<job-id>`**) | Job Search / Job Read: `AVAILABLE` / `AUTHENTICATION_REQUIRED`<br>Social Feed Post Search: **`UNSUPPORTED`**<br>Comment Scraping: **`UNSUPPORTED`** | `linkedin.py:45-49` restricts `read` strictly to `/jobs/view/<job-id>` URLs. Does **not** scrape social posts, company updates, or comments. |

### 6.1 Critical Functional & Architectural Mismatches
1. **Instagram Parity Gap:** SIO's current UI/task model expects keyword/hashtag discovery + post comments on Instagram. Agent Reach `v1.6.1` **only** supports user search, reading a user profile, and fetching a **specific username's** posts (`posts <username>`), and provides **no** comment action.
2. **LinkedIn Parity Gap:** Agent Reach is a **job search & job description** connector on LinkedIn (`jobs` + `/jobs/view/<id>`). It cannot power general LinkedIn post listening or comment lead scraping.
3. **Multi-Tenancy Mismatch:** SIO isolates `PlatformConnection` and tasks by `organisationId`, encrypting sessions in Postgres. Agent Reach operates a **single host-level** `~/.agent-reach/` config + dedicated `OPENCLI_PROFILE` Chrome/CloakBrowser profile. Multiple SIO organisations on one worker host share the same local Agent Reach session unless explicitly documented as single-host operator authentication (or later multi-profile isolated, which is outside `v1.6.1`'s default single dedicated profile assumption).

### 6.2 Explicit `UNKNOWN` / `UNVERIFIED` Register (Resolve in Phase 2)
The following items **cannot be verified statically** from repo inspection and must be recorded after Phase 2 live installation:
- **`UNKNOWN` (`opencli` `items[*].raw` schemas):** Aside from the top-level envelope (`title`, `url`, `author`, `published_at`, `text`, `raw`) and Reddit `read` setting `raw = {"post": ..., "comments": [...]}`, the exact nested keys inside `items[*].raw` (engagement counts, comment author handles, comment timestamps, replies structure, user follower metadata) are `UNVERIFIED` until live commands run against `opencli`.
- **`UNKNOWN` (`_mgmt` `result` payloads):** The exact nested object shapes returned inside `result` by `agent-reach doctor`, `agent-reach check`, `agent-reach channels`, `agent-reach browser status`, and `agent-reach login` are `UNVERIFIED` locally until executed.
- **`UNKNOWN` (Windows Chrome / Cookie Import / CloakBrowser Behavior):** How `agent-reach login <channel> --import-existing` interacts with multi-profile Windows Chrome installs and whether headless CloakBrowser triggers live login challenges on this host's IP is `UNVERIFIED`.
- **`UNKNOWN` (`LeadSignal` & Full `MonitoringTask` Columns):** Exact field additions needed on `LeadSignal` / `MonitoringTask` / `DiscoveredContent` require reading the full `prisma/schema.prisma` target models right before Phase 3/4 edits.

---

## 7. Proposed Integration Architecture (Phases 2–8)

Preserve SIO's existing stack (**npm workspaces, Node.js, TypeScript, PostgreSQL, Prisma 6, Redis/BullMQ, React frontend, FastAPI `ai-service`**). Do **not** add Crawlee/Playwright scrapers or replace Redis/Postgres.

### 7.1 Workers Integration Module (`workers/src/integrations/agent-reach/`)
| File | Responsibility |
| --- | --- |
| `agentReachTypes.ts` | Exact TypeScript interfaces for `schema_version: 1` channel & `_mgmt` JSON envelopes, normalized capability enum, health snapshot, and normalized SIO ingestion DTOs. |
| `agentReachErrors.ts` | Typed error classes mapping `NEED_SETUP`, `NEED_LOGIN`, `UPSTREAM_BROKEN`, `TIMEOUT`, `RATE_LIMITED`, `PLATFORM_BLOCKED`, `NOT_FOUND`, `BAD_INPUT`, `BUSY`, plus CLI spawn / JSON parse errors. |
| `agentReachCapabilities.ts` | Authoritative runtime capability matrix mapping `(platform, operation)` -> `AVAILABLE` / `AUTHENTICATION_REQUIRED` / `EXPERIMENTAL` / `UNSUPPORTED` / `UPSTREAM_ERROR` + auth notes and UI hints. Blocks unsupported operations cleanly before spawning CLI calls. |
| `agentReachClient.ts` | Subprocess runner (`child_process.spawn` without shell injection) calling the installed `agent-reach` executable with explicit `--timeout`, capturing stdout/stderr, validating JSON envelope, enforcing clean exit/error normalization, and coordinating BullMQ/worker throttling to respect Agent Reach's `SITE_SLOTS = 2`, `BROWSER_SLOTS = 4`, and `10s` per-site pacing. |
| `agentReachHealth.ts` | Wraps `agent-reach version`, `agent-reach doctor`, `agent-reach check <channel>`, and `agent-reach channels` into structured per-platform health summaries (`INSTALLED` / `NOT_INSTALLED`, session status, backend availability, actionable diagnostics). |
| `agentReachAdapter.ts` | Maps verified `items[]` (and verified comment fields like Reddit `raw.comments` and X `thread`) into SIO's persistence shape (`DiscoveredContent`, `CommentRecord`, engagement numbers). Sanitizes strings via `shared/src/text.ts`, guarantees finite numeric defaults (eliminating `NaN` crashes permanently), preserves source `url` and collection timestamps, and tolerates missing/unknown optional fields safely. |

### 7.2 Backend, Queues, & Database Changes
- **Capability Pre-Validation & Honest Error Reporting (`backend/src/routes/tasks.routes.ts`, `platforms.routes.ts`):**
  - Reject or clearly warn on unsupported task configurations (e.g., Instagram keyword/hashtag search, LinkedIn feed/comment scraping) using shared capability metadata.
  - Prevent duplicate `INGESTION` job creation when a task already has an `ACTIVE` or `QUEUED` `ProcessingJob` / BullMQ `jobId`.
  - Expose live Agent Reach health (`doctor` / `check`) + capability matrix via backend API endpoints (no raw Playwright session cloning hacks required where Agent Reach owns the session).
- **Worker Orchestration (`workers/src/processors.ts`):**
  - Route supported Reddit / X / Instagram / LinkedIn operations through `workers/src/integrations/agent-reach/`.
  - Keep `workers/src/worker.ts` BullMQ ingestion concurrency aligned with Agent Reach's `BROWSER_SLOTS = 4` / `SITE_SLOTS = 2` constraints so jobs do not fail spuriously with `BUSY`.
  - Record partial/unsupported outcomes transparently (e.g., LinkedIn job collection or Instagram profile posts succeed with explicit `commentsStatus: UNSUPPORTED` instead of masquerading as `0 comments found`).
- **Prisma Schema (`prisma/schema.prisma`, minimal additive migration):**
  - Add additive metadata fields where needed (e.g., collection source/backend, capability/comment availability flags, last upstream Agent Reach error code/hint) after inspecting exact columns of `MonitoringTask`, `PlatformConnection`, `DiscoveredContent`, and `LeadSignal` in Phase 3/4.
- **Persistence Hardening (`shared/src/persistence.ts`):**
  - Enforce finite integer normalization (`Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0`) at the persistence boundary regardless of upstream source, permanently preventing `commentCount` / `likeCount` / `shareCount` `NaN` Prisma crashes.

### 7.3 Frontend Dashboard Integration (`frontend/src/app/*`)
- **`/platforms`:** Render verified capability badges (`AVAILABLE`, `EXPERIMENTAL`, `AUTHENTICATION_REQUIRED`, `UNSUPPORTED`, `UPSTREAM_ERROR`), live Agent Reach `doctor`/`check` status, clear Agent Reach login/sync guidance, and host-level session ownership note.
- **`/tasks`:** Adapt task forms dynamically to real capabilities:
  - Reddit: keyword search, subreddit feed, post URL + comments.
  - X/Twitter: keyword search, username tweets/profile, tweet thread (`EXPERIMENTAL` badge).
  - Instagram: username/handle discovery & user post collection (`EXPERIMENTAL` badge; explicitly mark hashtag/keyword post search & general comment scraping `UNSUPPORTED`).
  - LinkedIn: job search & `/jobs/view/<id>` read (`jobs` mode; explicitly mark social post feed & comment scraping `UNSUPPORTED`).
- **`/discovery`, `/leads`, `/analytics`:** Surface collection provenance (`agent-reach` + backend), show comment/lead extraction scope honestly (`partial`, `unsupported`, or `collected`), and ensure zero fabricated metrics or sample placeholders.

---

## 8. Files Requiring Modification (Phases 2–8 Roadmap)

> **Phase 1 Reminder:** None of the files below have been modified yet.

### New Files (`workers/src/integrations/agent-reach/`)
- `workers/src/integrations/agent-reach/agentReachTypes.ts`
- `workers/src/integrations/agent-reach/agentReachErrors.ts`
- `workers/src/integrations/agent-reach/agentReachCapabilities.ts`
- `workers/src/integrations/agent-reach/agentReachClient.ts`
- `workers/src/integrations/agent-reach/agentReachHealth.ts`
- `workers/src/integrations/agent-reach/agentReachAdapter.ts`
- `workers/src/integrations/agent-reach/index.ts`

### Existing Files Planned for Targeted Updates
- `shared/src/types.ts`, `shared/src/schemas.ts`, `shared/src/persistence.ts` — shared capability/health DTO types, finite numeric persistence guards, and ingestion metadata support.
- `prisma/schema.prisma` (+ generated migration under `prisma/migrations/`) — minimal additive capability/diagnostics/provenance columns.
- `workers/src/processors.ts` & `workers/src/worker.ts` — wire ingestion & session health jobs to `AgentReach` integration layer, add BullMQ `taskId` deduplication and site/browser concurrency bounds.
- `backend/src/routes/platforms.routes.ts`, `backend/src/routes/tasks.routes.ts`, `backend/src/routes/content.routes.ts`, `backend/src/routes/analytics.routes.ts`, `backend/src/services/queue.ts` — expose capability matrix, Agent Reach diagnostics, honest error states, and queued job deduplication.
- `frontend/src/lib/api.ts`, `frontend/src/app/platforms/page.tsx`, `frontend/src/app/tasks/page.tsx`, `frontend/src/app/discovery/page.tsx`, `frontend/src/app/leads/page.tsx`, `frontend/src/app/analytics/page.tsx` — reflect real capabilities, experimental/unsupported warnings, Agent Reach diagnostics, and collected data provenance.
- Legacy Playwright connectors (`shared/src/connectors/*`) — isolate/deprecate in ingestion flow so they are no longer invoked by mistake once Agent Reach integration replaces them (keep or cleanly guard until integration tests pass).

---

## 9. Phase 2 Live Installation & Verification Addendum (2026-12-07)

### 9.1 Installation & Windows CloakBrowser Fix
1. Installed `uv 0.13.13` to `C:\Users\Saumitra\.local\bin\uv.exe`.
2. Installed official `agent-reach==1.6.1` from `https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip` to `C:\Users\Saumitra\.local\bin\agent-reach.exe` (`agent-reach version` -> `ok: true`, `"install_method": "uv"`).
3. Ran `agent-reach setup` (`ok: true`), provisioning `~/.agent-reach/`, `ffmpeg 0.8.2`, `bili-cli 0.6.2`, and skills.
4. **Live Windows Compatibility Issue Resolved:** During `agent-reach add reddit`, `tools.ensure("cloakbrowser")` installed `cloakbrowser==0.6.3` with `playwright==1.65.3` inside `~/.agent-reach/tools/cloakbrowser/venv`. `playwright 1.65.3` renamed `playwright._impl._js_handle` -> `playwright._impl.js_handle`, causing `ModuleNotFoundError: No module named 'playwright._impl._js_handle'` in `cloakbrowser/human/engine.py:29` and forcing fallback to Chrome Web Store interactive install (`_STORE_WAIT = 180s`). Pinning `playwright==1.58.0` (which satisfies `cloakbrowser 0.6.3`'s `playwright>=1.53`) in `~/.agent-reach/tools/cloakbrowser/venv` and running `agent-reach browser setup --retry-cloak` succeeded (`ok: true`, `"backend": "cloakbrowser"`, Chromium `146.0.7680.177.5`, OpenCLI extension `1.0.27`, `"opencli_connected": true`, `"headless": true`).
5. Ran `agent-reach add reddit`, `linkedin`, `twitter`, `instagram` (all `ok: true`, `opencli 1.8.7`).

### 9.2 Verified OpenCLI `1.8.7` Output Schemas (`~/.agent-reach/tools/npm-global/.../@jackwener/opencli/clis/`)
Inspected directly from installed OpenCLI adapter files to resolve Phase 1 `items[*].raw` unknowns:
- **Reddit (`reddit/search.js`, `subreddit.js`, `read.js`):**
  - `search`: `{ id, title, subreddit, author, score, comments, url, created_utc, selftext, post_hint, url_overridden_by_dest, preview_image_url, gallery_urls }`.
  - `subreddit`: uses `upvotes` instead of `score`, otherwise same columns.
  - `read`: Agent Reach wraps post + comment tree rows as `raw: { post, comments }`. OpenCLI's `walkComment` emits `{ type: 'POST'|'L0'|'L1'|..., author, score, text, ... }` plus summary stub rows (`author: ""`, `text: "[+N more replies]"` / `"[+N more top-level comments]"`) which SIO's adapter must filter out instead of persisting as comments.
- **Twitter/X (`twitter/search.js`, `tweets.js`, `profile.js`, `thread.js`):**
  - `tweets` & `thread` items: `{ id, author, name?/bio?, text, likes, retweets, replies?, views?, is_retweet?, in_reply_to?, created_at, url, ... }`.
  - `profile`: `{ screen_name, name, bio, location, url, followers, following, tweets, likes, verified, created_at }` (user profile entity, not a post).
- **Instagram (`instagram/search.js`, `profile.js`, `user.js`):**
  - `search` (users only): `{ rank, username, name, verified, private, url }`.
  - `profile`: `{ username, name, bio, followers, following, posts, verified }`.
  - `posts` (`opencli instagram user`): `{ index, caption, likes, comments, type, date }` (note: OpenCLI truncates `caption` at 100 chars and does NOT emit per-post shortcode URLs or comment bodies).
- **LinkedIn (`linkedin/search.js`, `job-detail.js`):**
  - `jobs`: `{ rank, title, company, location, listed, salary, url, ... }` (optional `description`, `apply_url` when `--details` used).
  - `read` (`job-detail`): `{ url, title, company, company_url, location, workplace_type, job_type, applicants, listed, apply_url, description }`.

### 9.3 Live `agent-reach check` & `doctor` Baseline (Unauthenticated Dedicated Profile)
- `twitter` (`search`, `profile`): `NEED_LOGIN` (`"Not logged into x.com (no ct0 cookie)"`) -> `doctor`: `needs_login`.
- `linkedin` (`jobs`): `NEED_LOGIN` (`"Not logged in to linkedin.com"`) -> `doctor`: `needs_login`.
- `instagram` (`search`, `profile`, `posts`): `opencli` returned `UPSTREAM_BROKEN` (`"Error: HTTP 404 - make sure you are logged in to Instagram"` on `search`/`posts`; `"User not found: nasa"` on `profile`) -> Note: `agent-reach` classifies `HTTP 404` as `UPSTREAM_BROKEN`, so SIO's error mapper detects `"make sure you are logged in to Instagram"` to present an accurate `NEED_LOGIN` / `AUTHENTICATION_REQUIRED` diagnosis while preserving the raw code.
- `reddit` (`search`, `subreddit`): `UPSTREAM_BROKEN` (`"SyntaxError: Unexpected token '<', \"<body clas\"... is not valid JSON"`) because unauthenticated headless Reddit `.json` endpoints returned HTML instead of JSON.
- **Implication for SIO Design:** All 4 channels are installed (`cloakbrowser` + `opencli 1.8.7`), and SIO must guide operators cleanly through `agent-reach login <channel>` (without blocking startup or fabricating results when upstream auth/HTML blocks occur).
