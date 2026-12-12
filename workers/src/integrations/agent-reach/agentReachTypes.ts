import type {
  AgentReachChannelHealthSnapshot,
  AgentReachChannelName,
  AgentReachErrorCode,
  CommentsExtractionStatus,
  PlatformCapabilitySpec,
  PlatformCapabilityStatus,
} from '@sio/shared';
import type { CollectionStatus, NormalizedDiscoveredPost, SocialPlatform } from '@sio/shared';

export type {
  AgentReachChannelHealthSnapshot,
  AgentReachChannelName,
  AgentReachErrorCode,
  CommentsExtractionStatus,
  PlatformCapabilitySpec,
  PlatformCapabilityStatus,
};

export interface AgentReachRawItem<TRaw = Record<string, unknown>> {
  title?: string | null;
  url?: string | null;
  author?: string | null;
  published_at?: string | null;
  text?: string | null;
  raw?: TRaw | null;
}

export interface AgentReachErrorPayload {
  code?: string;
  message?: string;
  hint?: string | null;
}

export interface AgentReachActionEnvelope<TRaw = Record<string, unknown>> {
  schema_version: number;
  ok: boolean;
  channel: string | null;
  action: string | null;
  backend?: string | null;
  items: Array<AgentReachRawItem<TRaw>>;
  meta?: {
    elapsed_ms?: number;
    attempts?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
  error: AgentReachErrorPayload | null;
}

export interface AgentReachMgmtEnvelope<TResult = Record<string, unknown>> {
  schema_version: number;
  ok: boolean;
  action: string;
  result: TResult | null;
  error: AgentReachErrorPayload | null;
}

export interface AgentReachDoctorChannelEntry {
  channel: string;
  level: string;
  status: string;
  problems: string[];
  hint?: string;
  checked_at?: string;
  verified_actions?: string[];
  regressed?: boolean;
}

export interface AgentReachDoctorResult {
  version: string;
  channels: AgentReachDoctorChannelEntry[];
  tools: Array<{
    tool: string;
    owner?: string;
    scope?: string;
    version?: string | null;
  }>;
  capability_summary?: Record<string, unknown>;
}

export interface AgentReachCheckEntry {
  channel: string;
  action: string;
  backend: string | null;
  passed: boolean;
  verified: boolean;
  elapsed_ms: number;
  error: { code: string; message: string } | null;
  item_count: number;
  attempts: Array<Record<string, unknown>>;
}

export interface AgentReachCheckEnvelope {
  schema_version: number;
  ok: boolean;
  scope: 'all' | 'search';
  results: AgentReachCheckEntry[];
}

export interface AgentReachBrowserStatusResult {
  profile_dir?: string;
  chrome?: string | null;
  backend?: string | null;
  fallback_reason?: string | null;
  extension_version?: string | null;
  running?: boolean;
  headless?: boolean | null;
  opencli_context?: string | null;
  opencli_connected?: boolean | null;
  idle_close_after_s?: number;
}

export interface AgentReachHealthSummary {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  checkedAt: string;
  browser: AgentReachBrowserStatusResult | null;
  channels: AgentReachChannelHealthSnapshot[];
  rawError?: string | null;
}

export interface AgentReachCollectionRequest {
  platform: SocialPlatform;
  keywords: string[];
  hashtags: string[];
  niche?: string;
  searchConfig?: unknown;
  limit?: number;
  knownPosts?: Array<{ externalId: string; postUrl: string }>;
}

export interface AgentReachCollectionOutput {
  platform: SocialPlatform;
  channel: AgentReachChannelName;
  posts: NormalizedDiscoveredPost[];
  warnings: string[];
  commentsStatus: CommentsExtractionStatus;
  collectionStatus: CollectionStatus;
  capabilityStatus: PlatformCapabilityStatus;
  resolvedActions: string[];
  discoveredHandles?: string[];
}
