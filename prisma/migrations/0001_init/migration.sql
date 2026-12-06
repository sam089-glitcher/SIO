-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "SocialPlatform" AS ENUM ('INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('CONNECTED', 'PENDING_APPROVAL', 'UNAVAILABLE', 'ERROR', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "LoginStatus" AS ENUM ('DISCONNECTED', 'AWAITING_MANUAL_LOGIN', 'LOGGED_IN', 'EXPIRED', 'CHALLENGE_REQUIRED');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('NONE', 'ACTIVE', 'EXPIRED', 'REAUTH_REQUIRED', 'ERROR');

-- CreateEnum
CREATE TYPE "CollectionStatus" AS ENUM ('NOT_VERIFIED', 'VERIFIED_ACCESSIBLE', 'RESTRICTED_BY_PLATFORM', 'RATE_LIMITED', 'CAPTCHA_BLOCKED');

-- CreateEnum
CREATE TYPE "ProcessingStatus" AS ENUM ('PENDING', 'QUEUED', 'PROCESSING', 'ANALYSED', 'FAILED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('INGESTION', 'AI_ANALYSIS', 'RETENTION_CLEANUP', 'SESSION_HEALTH');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'ACTIVE', 'COMPLETED', 'FAILED', 'RETRYING', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'FLAGGED', 'ESCALATED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ReviewPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT_SAFETY');

-- CreateEnum
CREATE TYPE "SafetyLevel" AS ENUM ('NONE', 'MODERATE', 'HIGH', 'CRITICAL_SAFETY');

-- CreateEnum
CREATE TYPE "SentimentLabel" AS ENUM ('POSITIVE', 'NEUTRAL', 'NEGATIVE', 'MIXED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "Organisation" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "defaultNiche" TEXT NOT NULL DEFAULT 'Public awareness and community intelligence',
    "retentionDays" INTEGER NOT NULL DEFAULT 90,
    "requireHumanApproval" BOOLEAN NOT NULL DEFAULT true,
    "aggregateSensitiveOnly" BOOLEAN NOT NULL DEFAULT true,
    "aiProvider" TEXT NOT NULL DEFAULT 'local_nlp',
    "aiModel" TEXT NOT NULL DEFAULT 'sio-hybrid-nlp-v1',
    "aiEndpoint" TEXT,
    "encryptedAiApiKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Organisation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL,
    "organisationId" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" UUID NOT NULL,
    "permissionId" UUID NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformConnection" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "accessMode" TEXT NOT NULL DEFAULT 'browser_session',
    "loginStatus" "LoginStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "sessionStatus" "SessionStatus" NOT NULL DEFAULT 'NONE',
    "collectionVerified" BOOLEAN NOT NULL DEFAULT false,
    "collectionStatus" "CollectionStatus" NOT NULL DEFAULT 'NOT_VERIFIED',
    "officialWebsiteUrl" TEXT,
    "profileDirKey" TEXT,
    "accountLabel" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "encryptedSessionState" TEXT,
    "encryptedCredentials" TEXT,
    "rateLimitRemaining" INTEGER,
    "rateLimitLimit" INTEGER,
    "rateLimitResetAt" TIMESTAMP(3),
    "lastSessionCheckAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PlatformConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitoringTask" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "niche" TEXT NOT NULL,
    "platforms" "SocialPlatform"[],
    "frequencyMinutes" INTEGER NOT NULL DEFAULT 60,
    "dateFrom" TIMESTAMP(3),
    "dateTo" TIMESTAMP(3),
    "retentionDays" INTEGER NOT NULL DEFAULT 90,
    "searchConfig" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "MonitoringTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskKeyword" (
    "id" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "term" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'keyword',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskKeyword_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscoveredContent" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "externalId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "postUrl" TEXT NOT NULL,
    "title" TEXT,
    "text" TEXT NOT NULL,
    "communityOrChannel" TEXT,
    "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "processingStatus" "ProcessingStatus" NOT NULL DEFAULT 'PENDING',
    "isDuplicate" BOOLEAN NOT NULL DEFAULT false,
    "duplicateOfId" UUID,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DiscoveredContent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentMetadata" (
    "id" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "shareCount" INTEGER NOT NULL DEFAULT 0,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "engagementScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "connectorName" TEXT NOT NULL,
    "accessMode" TEXT NOT NULL,
    "apiEndpoint" TEXT NOT NULL,
    "topicMetadata" JSONB,
    "provenance" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentMetadata_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommentRecord" (
    "id" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TopicCluster" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "trendScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "postCount" INTEGER NOT NULL DEFAULT 0,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TopicCluster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Topic" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "clusterId" UUID,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "mentionCount" INTEGER NOT NULL DEFAULT 0,
    "isSensitive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Topic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIAnalysis" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "primaryTopicId" UUID,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "sentiment" "SentimentLabel" NOT NULL,
    "sentimentScore" DOUBLE PRECISION NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "uncertaintyNotes" TEXT,
    "extractedKeywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "identifiedQuestions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "contentGaps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "engagementInsight" TEXT,
    "trendSignal" TEXT,
    "educationalRecommendation" TEXT,
    "humanReviewRecommended" BOOLEAN NOT NULL DEFAULT false,
    "safetyLevel" "SafetyLevel" NOT NULL DEFAULT 'NONE',
    "safetyEscalationReason" TEXT,
    "evidenceSnippets" JSONB NOT NULL,
    "rawMetadata" JSONB,
    "analysedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessingJob" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "taskId" UUID,
    "bullJobId" TEXT,
    "jobType" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "payload" JSONB,
    "resultSummary" JSONB,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcessingJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewQueue" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "assignedToId" UUID,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "priority" "ReviewPriority" NOT NULL DEFAULT 'NORMAL',
    "safetyEscalation" BOOLEAN NOT NULL DEFAULT false,
    "educationalSuggestion" TEXT,
    "internalNotes" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewQueue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewDecision" (
    "id" UUID NOT NULL,
    "reviewQueueId" UUID NOT NULL,
    "reviewerId" UUID NOT NULL,
    "action" "ReviewStatus" NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "targetTopic" TEXT NOT NULL,
    "educationalContent" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LandingPage" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "consentText" TEXT NOT NULL,
    "privacyNoticeUrl" TEXT,
    "visitCount" INTEGER NOT NULL DEFAULT 0,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandingPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "landingPageId" UUID NOT NULL,
    "displayName" TEXT,
    "contactEmail" TEXT NOT NULL,
    "consentGiven" BOOLEAN NOT NULL DEFAULT true,
    "consentVersion" TEXT NOT NULL,
    "purposeAgreed" TEXT NOT NULL,
    "preferredTopics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ipHash" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "erasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT,
    "details" JSONB,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "userId" UUID,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "linkUrl" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organisation_slug_key" ON "Organisation"("slug");

-- CreateIndex
CREATE INDEX "Organisation_deletedAt_idx" ON "Organisation"("deletedAt");

-- CreateIndex
CREATE INDEX "Role_name_idx" ON "Role"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Role_organisationId_name_key" ON "Role"("organisationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_code_key" ON "Permission"("code");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_organisationId_idx" ON "User"("organisationId");

-- CreateIndex
CREATE INDEX "User_roleId_idx" ON "User"("roleId");

-- CreateIndex
CREATE INDEX "User_deletedAt_idx" ON "User"("deletedAt");

-- CreateIndex
CREATE INDEX "PlatformConnection_organisationId_status_idx" ON "PlatformConnection"("organisationId", "status");

-- CreateIndex
CREATE INDEX "PlatformConnection_organisationId_sessionStatus_idx" ON "PlatformConnection"("organisationId", "sessionStatus");

-- CreateIndex
CREATE INDEX "PlatformConnection_deletedAt_idx" ON "PlatformConnection"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformConnection_organisationId_platform_key" ON "PlatformConnection"("organisationId", "platform");

-- CreateIndex
CREATE INDEX "MonitoringTask_organisationId_isActive_idx" ON "MonitoringTask"("organisationId", "isActive");

-- CreateIndex
CREATE INDEX "MonitoringTask_nextRunAt_idx" ON "MonitoringTask"("nextRunAt");

-- CreateIndex
CREATE INDEX "MonitoringTask_deletedAt_idx" ON "MonitoringTask"("deletedAt");

-- CreateIndex
CREATE INDEX "TaskKeyword_taskId_idx" ON "TaskKeyword"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskKeyword_taskId_term_kind_key" ON "TaskKeyword"("taskId", "term", "kind");

-- CreateIndex
CREATE INDEX "DiscoveredContent_organisationId_platform_publishedAt_idx" ON "DiscoveredContent"("organisationId", "platform", "publishedAt");

-- CreateIndex
CREATE INDEX "DiscoveredContent_organisationId_contentHash_idx" ON "DiscoveredContent"("organisationId", "contentHash");

-- CreateIndex
CREATE INDEX "DiscoveredContent_organisationId_processingStatus_idx" ON "DiscoveredContent"("organisationId", "processingStatus");

-- CreateIndex
CREATE INDEX "DiscoveredContent_taskId_idx" ON "DiscoveredContent"("taskId");

-- CreateIndex
CREATE INDEX "DiscoveredContent_expiresAt_idx" ON "DiscoveredContent"("expiresAt");

-- CreateIndex
CREATE INDEX "DiscoveredContent_deletedAt_idx" ON "DiscoveredContent"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DiscoveredContent_organisationId_platform_externalId_key" ON "DiscoveredContent"("organisationId", "platform", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ContentMetadata_contentId_key" ON "ContentMetadata"("contentId");

-- CreateIndex
CREATE INDEX "ContentMetadata_engagementScore_idx" ON "ContentMetadata"("engagementScore");

-- CreateIndex
CREATE INDEX "CommentRecord_contentId_idx" ON "CommentRecord"("contentId");

-- CreateIndex
CREATE UNIQUE INDEX "CommentRecord_contentId_externalId_key" ON "CommentRecord"("contentId", "externalId");

-- CreateIndex
CREATE INDEX "TopicCluster_organisationId_trendScore_idx" ON "TopicCluster"("organisationId", "trendScore");

-- CreateIndex
CREATE UNIQUE INDEX "TopicCluster_organisationId_name_key" ON "TopicCluster"("organisationId", "name");

-- CreateIndex
CREATE INDEX "Topic_organisationId_mentionCount_idx" ON "Topic"("organisationId", "mentionCount");

-- CreateIndex
CREATE UNIQUE INDEX "Topic_organisationId_slug_key" ON "Topic"("organisationId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "AIAnalysis_contentId_key" ON "AIAnalysis"("contentId");

-- CreateIndex
CREATE INDEX "AIAnalysis_organisationId_sentiment_idx" ON "AIAnalysis"("organisationId", "sentiment");

-- CreateIndex
CREATE INDEX "AIAnalysis_organisationId_safetyLevel_idx" ON "AIAnalysis"("organisationId", "safetyLevel");

-- CreateIndex
CREATE INDEX "AIAnalysis_primaryTopicId_idx" ON "AIAnalysis"("primaryTopicId");

-- CreateIndex
CREATE INDEX "ProcessingJob_organisationId_status_idx" ON "ProcessingJob"("organisationId", "status");

-- CreateIndex
CREATE INDEX "ProcessingJob_taskId_createdAt_idx" ON "ProcessingJob"("taskId", "createdAt");

-- CreateIndex
CREATE INDEX "ProcessingJob_bullJobId_idx" ON "ProcessingJob"("bullJobId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewQueue_contentId_key" ON "ReviewQueue"("contentId");

-- CreateIndex
CREATE INDEX "ReviewQueue_organisationId_status_priority_idx" ON "ReviewQueue"("organisationId", "status", "priority");

-- CreateIndex
CREATE INDEX "ReviewQueue_assignedToId_idx" ON "ReviewQueue"("assignedToId");

-- CreateIndex
CREATE INDEX "ReviewDecision_reviewQueueId_createdAt_idx" ON "ReviewDecision"("reviewQueueId", "createdAt");

-- CreateIndex
CREATE INDEX "Campaign_organisationId_status_idx" ON "Campaign"("organisationId", "status");

-- CreateIndex
CREATE INDEX "Campaign_deletedAt_idx" ON "Campaign"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LandingPage_campaignId_key" ON "LandingPage"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "LandingPage_slug_key" ON "LandingPage"("slug");

-- CreateIndex
CREATE INDEX "ConsentRecord_organisationId_campaignId_idx" ON "ConsentRecord"("organisationId", "campaignId");

-- CreateIndex
CREATE INDEX "ConsentRecord_contactEmail_idx" ON "ConsentRecord"("contactEmail");

-- CreateIndex
CREATE INDEX "ConsentRecord_withdrawnAt_idx" ON "ConsentRecord"("withdrawnAt");

-- CreateIndex
CREATE INDEX "AuditLog_organisationId_createdAt_idx" ON "AuditLog"("organisationId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_resourceType_resourceId_idx" ON "AuditLog"("resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "Notification_organisationId_readAt_createdAt_idx" ON "Notification"("organisationId", "readAt", "createdAt");

-- AddForeignKey
ALTER TABLE "Role" ADD CONSTRAINT "Role_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformConnection" ADD CONSTRAINT "PlatformConnection_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitoringTask" ADD CONSTRAINT "MonitoringTask_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitoringTask" ADD CONSTRAINT "MonitoringTask_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskKeyword" ADD CONSTRAINT "TaskKeyword_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "MonitoringTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveredContent" ADD CONSTRAINT "DiscoveredContent_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveredContent" ADD CONSTRAINT "DiscoveredContent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "MonitoringTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveredContent" ADD CONSTRAINT "DiscoveredContent_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "DiscoveredContent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentMetadata" ADD CONSTRAINT "ContentMetadata_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "DiscoveredContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentRecord" ADD CONSTRAINT "CommentRecord_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "DiscoveredContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TopicCluster" ADD CONSTRAINT "TopicCluster_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Topic" ADD CONSTRAINT "Topic_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Topic" ADD CONSTRAINT "Topic_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "TopicCluster"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIAnalysis" ADD CONSTRAINT "AIAnalysis_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIAnalysis" ADD CONSTRAINT "AIAnalysis_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "DiscoveredContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIAnalysis" ADD CONSTRAINT "AIAnalysis_primaryTopicId_fkey" FOREIGN KEY ("primaryTopicId") REFERENCES "Topic"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "MonitoringTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewQueue" ADD CONSTRAINT "ReviewQueue_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewQueue" ADD CONSTRAINT "ReviewQueue_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "DiscoveredContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewQueue" ADD CONSTRAINT "ReviewQueue_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewDecision" ADD CONSTRAINT "ReviewDecision_reviewQueueId_fkey" FOREIGN KEY ("reviewQueueId") REFERENCES "ReviewQueue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewDecision" ADD CONSTRAINT "ReviewDecision_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LandingPage" ADD CONSTRAINT "LandingPage_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_landingPageId_fkey" FOREIGN KEY ("landingPageId") REFERENCES "LandingPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
