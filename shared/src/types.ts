export type SocialPlatform = 'INSTAGRAM' | 'REDDIT' | 'LINKEDIN' | 'X';

export type ConnectorKind = 'browser_session' | 'official_api';

export type ConnectionStatus =
  | 'CONNECTED'
  | 'PENDING_APPROVAL'
  | 'UNAVAILABLE'
  | 'ERROR'
  | 'DISCONNECTED';

export type LoginStatus =
  | 'DISCONNECTED'
  | 'AWAITING_MANUAL_LOGIN'
  | 'LOGGED_IN'
  | 'EXPIRED'
  | 'CHALLENGE_REQUIRED';

export type SessionStatus =
  | 'NONE'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REAUTH_REQUIRED'
  | 'ERROR';

export type CollectionStatus =
  | 'NOT_VERIFIED'
  | 'VERIFIED_ACCESSIBLE'
  | 'RESTRICTED_BY_PLATFORM'
  | 'RATE_LIMITED'
  | 'CAPTCHA_BLOCKED';

export type AIProviderType = 'openai' | 'huggingface' | 'local_llm' | 'local_nlp';

export type SafetyLevel = 'NONE' | 'MODERATE' | 'HIGH' | 'CRITICAL_SAFETY';

export interface PlatformSearchParams {
  keywords: string[];
  hashtags: string[];
  niche?: string;
  subreddits?: string[];
  since?: Date;
  until?: Date;
  limit?: number;
  /** Previously discovered posts for bounded detail refresh when a search surface returns no tiles. */
  knownPosts?: Array<{ externalId: string; postUrl: string }>;
}

export interface NormalizedComment {
  externalId: string;
  text: string;
  publishedAt: Date;
  likeCount?: number;
  metadata?: Record<string, unknown>;
}

export interface NormalizedDiscoveredPost {
  externalId: string;
  platform: SocialPlatform;
  postUrl: string;
  text: string;
  title?: string;
  publishedAt: Date;
  communityOrChannel?: string;
  hashtags: string[];
  topicMetadata?: Record<string, unknown>;
  engagement: {
    likes?: number;
    comments?: number;
    shares?: number;
    views?: number;
    score?: number;
  };
  comments: NormalizedComment[];
  provenance: {
    connector: string;
    accessMode: 'browser_session' | 'oauth' | 'app_bearer' | 'public_readonly' | 'agent_reach';
    fetchedAt: string;
    apiEndpoint: string;
    sourceProvider?: 'agent_reach' | 'legacy_playwright';
    backend?: string;
    commentsStatus?: 'COLLECTED' | 'PARTIAL' | 'UNSUPPORTED' | 'UNAVAILABLE' | 'NONE';
    commentsNote?: string;
  };
}

export interface SessionInspectionResult {
  loginStatus: LoginStatus;
  sessionStatus: SessionStatus;
  collectionVerified: boolean;
  collectionStatus: CollectionStatus;
  accountLabel?: string;
  permissions: string[];
  errorMessage?: string;
  checkedAt: string;
}

export interface ConnectorFetchResult {
  posts: NormalizedDiscoveredPost[];
  rateLimit?: {
    remaining?: number;
    limit?: number;
    resetAt?: string;
  };
  warnings: string[];
  collectionStatus?: CollectionStatus;
}

export interface BrowserSessionConnector<TPage = unknown> {
  readonly platform: SocialPlatform;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly officialUrl: string;
  readonly loginUrl: string;
  readonly termsNotice: string;
  inspectSession(page: TPage, verifyCollection?: boolean): Promise<SessionInspectionResult>;
  fetchContentWithPage(
    page: TPage,
    params: PlatformSearchParams
  ): Promise<ConnectorFetchResult>;
}

/**
 * Modular interface preserved so official platform API adapters can be plugged
 * alongside browser-session connectors in the future if approved.
 */
export interface OfficialApiConnector {
  readonly platform: SocialPlatform;
  readonly kind: 'official_api';
  fetchContent(
    params: PlatformSearchParams,
    credentials?: Record<string, string>
  ): Promise<ConnectorFetchResult>;
}

export const QUEUE_NAMES = {
  TASK_INGESTION: 'sio-task-ingestion',
  AI_ANALYSIS: 'sio-ai-analysis',
  RETENTION_CLEANUP: 'sio-retention-cleanup',
  SESSION_HEALTH: 'sio-session-health',
} as const;

export const SAFETY_PROTOCOL_NOTICE =
  'Sensitive medical or suicide-related discussions are routed exclusively to trained human moderators. Individual vulnerability scoring and targeted prospect lists are strictly disabled.';
