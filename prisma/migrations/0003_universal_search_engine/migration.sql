-- Migration 0003: Universal Social Search & Intelligence Engine

CREATE TYPE "UniversalSearchMode" AS ENUM ('QUICK', 'DEEP', 'TREND');
CREATE TYPE "UniversalSearchStatus" AS ENUM ('RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');
CREATE TYPE "SearchProviderAvailability" AS ENUM (
  'AVAILABLE',
  'PARTIAL',
  'RATE_LIMITED',
  'UNAVAILABLE_WITHOUT_AUTH',
  'PROVIDER_NOT_CONFIGURED',
  'ERROR'
);

CREATE TABLE "UniversalSearchRun" (
  "id" UUID NOT NULL,
  "organisationId" UUID,
  "createdById" UUID,
  "rawQuery" TEXT NOT NULL,
  "normalizedQuery" TEXT NOT NULL,
  "mode" "UniversalSearchMode" NOT NULL DEFAULT 'QUICK',
  "platforms" "SocialPlatform"[] NOT NULL,
  "filters" JSONB,
  "status" "UniversalSearchStatus" NOT NULL DEFAULT 'RUNNING',
  "totalResults" INTEGER NOT NULL DEFAULT 0,
  "uniqueAuthors" INTEGER,
  "authorsObservedCount" INTEGER NOT NULL DEFAULT 0,
  "executionTimeMs" INTEGER NOT NULL DEFAULT 0,
  "insightsReport" JSONB,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "UniversalSearchRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UniversalSearchRun_organisationId_fkey"
    FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UniversalSearchRun_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "UniversalSearchPlatformReport" (
  "id" UUID NOT NULL,
  "searchRunId" UUID NOT NULL,
  "platform" "SocialPlatform" NOT NULL,
  "providerId" TEXT NOT NULL,
  "providerLabel" TEXT NOT NULL,
  "availability" "SearchProviderAvailability" NOT NULL,
  "resultCount" INTEGER NOT NULL DEFAULT 0,
  "elapsedMs" INTEGER NOT NULL DEFAULT 0,
  "statusMessage" TEXT NOT NULL,
  "requiresAuth" BOOLEAN NOT NULL DEFAULT false,
  "limitations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UniversalSearchPlatformReport_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UniversalSearchPlatformReport_searchRunId_fkey"
    FOREIGN KEY ("searchRunId") REFERENCES "UniversalSearchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "UniversalSearchResult" (
  "id" UUID NOT NULL,
  "searchRunId" UUID NOT NULL,
  "platform" "SocialPlatform" NOT NULL,
  "externalId" TEXT NOT NULL,
  "canonicalUrl" TEXT NOT NULL,
  "contentHash" TEXT NOT NULL,
  "sourceProvider" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL DEFAULT 'post',
  "title" TEXT,
  "text" TEXT NOT NULL,
  "authorName" TEXT,
  "authorHandle" TEXT,
  "communityOrChannel" TEXT,
  "language" TEXT,
  "hashtags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "publishedAt" TIMESTAMP(3),
  "likeCount" INTEGER,
  "commentCount" INTEGER,
  "shareCount" INTEGER,
  "viewCount" INTEGER,
  "engagementScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "relevanceScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "sentiment" "SentimentLabel",
  "sentimentScore" DOUBLE PRECISION,
  "confidence" DOUBLE PRECISION,
  "primaryTopic" TEXT,
  "topicCluster" TEXT,
  "safetyLevel" "SafetyLevel" NOT NULL DEFAULT 'NONE',
  "safetyReason" TEXT,
  "extractedKeywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "identifiedQuestions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "isDuplicate" BOOLEAN NOT NULL DEFAULT false,
  "duplicateOfId" UUID,
  "rawMetadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UniversalSearchResult_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UniversalSearchResult_searchRunId_fkey"
    FOREIGN KEY ("searchRunId") REFERENCES "UniversalSearchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "UniversalSearchRun_organisationId_createdAt_idx" ON "UniversalSearchRun"("organisationId", "createdAt");
CREATE INDEX "UniversalSearchRun_normalizedQuery_createdAt_idx" ON "UniversalSearchRun"("normalizedQuery", "createdAt");
CREATE INDEX "UniversalSearchRun_status_idx" ON "UniversalSearchRun"("status");
CREATE UNIQUE INDEX "UniversalSearchPlatformReport_searchRunId_platform_key" ON "UniversalSearchPlatformReport"("searchRunId", "platform");
CREATE INDEX "UniversalSearchPlatformReport_searchRunId_idx" ON "UniversalSearchPlatformReport"("searchRunId");
CREATE UNIQUE INDEX "UniversalSearchResult_searchRunId_platform_externalId_key" ON "UniversalSearchResult"("searchRunId", "platform", "externalId");
CREATE INDEX "UniversalSearchResult_searchRunId_platform_idx" ON "UniversalSearchResult"("searchRunId", "platform");
CREATE INDEX "UniversalSearchResult_searchRunId_sentiment_idx" ON "UniversalSearchResult"("searchRunId", "sentiment");
CREATE INDEX "UniversalSearchResult_searchRunId_publishedAt_idx" ON "UniversalSearchResult"("searchRunId", "publishedAt");
CREATE INDEX "UniversalSearchResult_searchRunId_engagementScore_idx" ON "UniversalSearchResult"("searchRunId", "engagementScore");
CREATE INDEX "UniversalSearchResult_contentHash_idx" ON "UniversalSearchResult"("contentHash");
