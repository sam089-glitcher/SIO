# Social Intelligence OS (SIO)

Production-oriented multi-platform social listening, AI intelligence, human review, and consent-based awareness campaign platform following the **TASK → OPERATION → HANDLE → OUTPUT** workflow.

## Architecture

Monorepo layout:
- `frontend/` — Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, Recharts, Lucide icons
- `backend/` — Node.js, Express, TypeScript REST API, JWT auth, RBAC, AES-256-GCM secret encryption, Swagger/OpenAPI (`/api/docs`)
- `workers/` — BullMQ + Redis background workers, scheduled task runner, exponential backoff retries, retention cleanup, health server (`:4010/health`)
- `ai-service/` — Python 3.11 + FastAPI AI pipeline supporting OpenAI, Hugging Face, Local LLM (Ollama/vLLM), and built-in hybrid NLP, TF-IDF duplicate detection, and safety protocol escalation
- `shared/` — Shared Zod schemas, TypeScript contracts, AES-256-GCM cryptography, platform connectors, and persistence helpers
- `prisma/` — Normalised PostgreSQL schema (21+ models with UUIDs, tenant isolation, retention fields, soft deletes) and RBAC seed script
- `infrastructure/` — Production Dockerfiles for all services

## Authorised Browser-Session Connector Architecture

SIO uses a Playwright-based **Authorised Browser Session Manager** for **Instagram**, **Reddit**, **LinkedIn**, and **X (Twitter)** (`shared/src/browser/sessionManager.ts` + independent connectors in `shared/src/connectors/`):

1. **Manual Company Login**: Clicking **Connect Account** on `/platforms` opens the official website (`instagram.com`, `reddit.com`, `linkedin.com`, `x.com`) in a controlled Playwright browser window so an authorised company user signs in manually (including completing 2FA or CAPTCHA challenges). Raw passwords are never collected or stored.
2. **Encrypted Local & DB Session Storage**: Browser `storageState` (cookies and local origins) is AES-256-GCM encrypted (`ENCRYPTION_KEY`) both in PostgreSQL (`PlatformConnection.encryptedSessionState`) and in access-controlled local profile files (`SIO_PROFILE_DIR/<org>/<platform>/session.enc`).
3. **Session vs. Collection Verification**: **Verify Session** separately inspects `loginStatus`, `sessionStatus`, and `collectionVerified` / `collectionStatus` so a logged-in session is cleanly distinguished from verified ability to collect permitted public content.
4. **Expiry & Challenge Detection**: Expired sessions, rate limits, and CAPTCHA/checkpoint walls halt collection cleanly without bypass and alert admins to re-authenticate manually.
5. **Modular Design**: `OfficialApiConnector` interfaces remain available in `shared/src/types.ts` if official API adapters are added later.

## Safety, Ethics & DPDPA Compliance

- **No automated outreach**: SIO never sends unsolicited DMs, auto-comments, or synthetic engagement.
- **Sensitive medical & suicide-safety protocol**: Discussions matching crisis or sensitive health criteria are escalated automatically to trained human moderators (`CRITICAL_SAFETY` / `HIGH`), never scored for individual vulnerability, and never converted into prospect lists.
- **Consent-based outreach**: Voluntary campaign landing pages (`/c/[slug]`) store explicit `ConsentRecord`s separated from discovery data, with withdrawal (`POST /api/privacy/withdraw`) and erasure (`DELETE /api/privacy/erase`) workflows.

## Quick Start (Docker Compose)

```bash
cp .env.example .env
# Edit .env with your secrets and any approved platform credentials
docker compose up --build -d
```

Services:
- Frontend: `http://localhost:3000`
- Backend API & OpenAPI Docs: `http://localhost:4000/api/docs`
- AI Service Health: `http://localhost:8000/health`
- Worker Health: `http://localhost:4010/health`

## Local Development & Verification

```bash
# 1. Install Node workspace dependencies
npm install

# 2. Generate Prisma Client and push schema to PostgreSQL
npm run prisma:generate
npx prisma db push --schema=prisma/schema.prisma
npm run prisma:seed

# 3. Set up Python AI service
cd ai-service
python -m venv .venv
.venv/Scripts/activate   # or source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# 4. Run Backend, Workers, and Frontend
npm run dev:backend
npm run dev:workers
npm run dev:frontend
```

## Automated Tests

```bash
# Python AI service tests (pytest)
cd ai-service && .venv/Scripts/python -m pytest -v

# Backend full PostgreSQL + FastAPI integration tests (vitest)
npm run test:backend

# Worker & connector unit tests (vitest)
npm run test:workers
```
