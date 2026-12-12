import { decryptSecret, UniversalSearchInsightReport } from '@sio/shared';
import { env } from '../config/env';

export interface AIAnalyzeRequestItem {
  contentId: string;
  platform: string;
  title?: string | null;
  text: string;
  hashtags: string[];
  comments: string[];
  commentItems?: Array<{ commentId: string; externalId: string; text: string }>;
  niche?: string;
}

export interface AIAnalyzeResponseItem {
  contentId: string;
  primaryTopic: string;
  topicCluster: string;
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED';
  sentimentScore: number;
  confidence: number;
  uncertaintyNotes: string;
  extractedKeywords: string[];
  identifiedQuestions: string[];
  contentGaps: string[];
  engagementInsight: string;
  trendSignal: string;
  educationalRecommendation: string;
  humanReviewRecommended: boolean;
  safetyLevel: 'NONE' | 'MODERATE' | 'HIGH' | 'CRITICAL_SAFETY';
  safetyEscalationReason: string | null;
  evidenceSnippets: Array<{ quote: string; reason: string }>;
  provider: string;
  model: string;
  commentLeadSignals?: Array<{ commentId: string; externalId: string; leadIntent: 'NONE' | 'INFORMATION_INQUIRY' | 'SERVICE_SEEKING' | 'HIGH_INTENT_BUYER'; leadScore: number; leadReason: string; matchedKeywords: string[]; suggestedResponseTopic?: string | null }>;
}

export interface OrgAIConfig {
  aiProvider: string;
  aiModel: string;
  aiEndpoint?: string | null;
  encryptedAiApiKey?: string | null;
}

export async function callAIServiceAnalyze(
  items: AIAnalyzeRequestItem[],
  orgConfig: OrgAIConfig,
  existingTextsForDedup: Array<{ contentId: string; text: string }> = []
): Promise<{
  results: AIAnalyzeResponseItem[];
  duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }>;
}> {
  let apiKey: string | undefined;
  if (orgConfig.encryptedAiApiKey) {
    try {
      apiKey = decryptSecret(orgConfig.encryptedAiApiKey, env.encryptionKey);
    } catch {
      apiKey = undefined;
    }
  }

  const res = await fetch(`${env.aiServiceUrl}/analyze`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AI-Service-Key': env.aiServiceApiKey,
    },
    body: JSON.stringify({
      items,
      existingCorpus: existingTextsForDedup,
      providerConfig: {
        provider: orgConfig.aiProvider || 'local_nlp',
        model: orgConfig.aiModel || 'sio-hybrid-nlp-v1',
        endpoint: orgConfig.aiEndpoint || undefined,
        apiKey,
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`AI service returned HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  return (await res.json()) as {
    results: AIAnalyzeResponseItem[];
    duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }>;
  };
}

export async function checkAIServiceHealth(): Promise<{
  healthy: boolean;
  details?: Record<string, unknown>;
}> {
  try {
    const res = await fetch(`${env.aiServiceUrl}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { healthy: false };
    return { healthy: true, details: (await res.json()) as Record<string, unknown> };
  } catch {
    return { healthy: false };
  }
}

export interface SearchAnalyzeItemPayload {
  contentId: string;
  platform: string;
  sourceType: string;
  title?: string | null;
  text: string;
  hashtags: string[];
  publishedAt?: string | null;
}

export async function callAIServiceAnalyzeSearch(params: {
  query: string;
  mode: string;
  items: SearchAnalyzeItemPayload[];
  historicalSnapshots: Array<{ createdAt: string; totalResults: number }>;
  orgConfig?: OrgAIConfig | null;
}): Promise<{
  results: AIAnalyzeResponseItem[];
  duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }>;
  insightsReport: UniversalSearchInsightReport;
}> {
  let apiKey: string | undefined;
  if (params.orgConfig?.encryptedAiApiKey) {
    try {
      apiKey = decryptSecret(params.orgConfig.encryptedAiApiKey, env.encryptionKey);
    } catch {
      apiKey = undefined;
    }
  }

  const res = await fetch(`${env.aiServiceUrl}/analyze-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AI-Service-Key': env.aiServiceApiKey,
    },
    body: JSON.stringify({
      query: params.query,
      mode: params.mode,
      items: params.items,
      historicalSnapshots: params.historicalSnapshots,
      providerConfig: {
        provider: params.orgConfig?.aiProvider || 'local_nlp',
        model: params.orgConfig?.aiModel || 'sio-hybrid-nlp-v1',
        endpoint: params.orgConfig?.aiEndpoint || undefined,
        apiKey,
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`AI search analysis returned HTTP ${res.status}: ${body.slice(0, 240)}`);
  }

  return (await res.json()) as {
    results: AIAnalyzeResponseItem[];
    duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }>;
    insightsReport: UniversalSearchInsightReport;
  };
}
