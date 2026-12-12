-- Additive migration for Agent Reach integration metadata and capability tracking
ALTER TABLE "PlatformConnection"
  ALTER COLUMN "accessMode" SET DEFAULT 'agent_reach',
  ADD COLUMN IF NOT EXISTS "lastDiagnosticAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "capabilityStatus" TEXT NOT NULL DEFAULT 'NOT_VERIFIED';

ALTER TABLE "MonitoringTask"
  ADD COLUMN IF NOT EXISTS "lastRunCapabilityStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "lastRunDiagnostics" JSONB;

ALTER TABLE "ContentMetadata"
  ADD COLUMN IF NOT EXISTS "sourceProvider" TEXT NOT NULL DEFAULT 'legacy_playwright',
  ADD COLUMN IF NOT EXISTS "sourceBackend" TEXT,
  ADD COLUMN IF NOT EXISTS "commentsExtractionStatus" TEXT NOT NULL DEFAULT 'UNKNOWN';
