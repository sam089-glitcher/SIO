import type {
  CollectionStatus,
  ConnectionStatus,
  LoginStatus,
  SessionStatus,
  SocialPlatform,
} from './types';

export type AgentReachChannelName = 'reddit' | 'twitter' | 'instagram' | 'linkedin';

export type AgentReachSupportLevel = 'default' | 'optional' | 'experimental';

export type PlatformCapabilityStatus =
  | 'AVAILABLE'
  | 'AUTHENTICATION_REQUIRED'
  | 'EXPERIMENTAL'
  | 'UNSUPPORTED'
  | 'UPSTREAM_ERROR';

export type AgentReachOperation =
  | 'search_posts'
  | 'subreddit_feed'
  | 'read_post_with_comments'
  | 'search_users'
  | 'user_profile'
  | 'user_posts'
  | 'tweet_thread'
  | 'search_jobs'
  | 'read_job'
  | 'fetch_comments';

export type AgentReachErrorCode =
  | 'NEED_SETUP'
  | 'NEED_LOGIN'
  | 'UPSTREAM_BROKEN'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'PLATFORM_BLOCKED'
  | 'NOT_FOUND'
  | 'BAD_INPUT'
  | 'BUSY'
  | 'CLI_NOT_FOUND'
  | 'INVALID_OUTPUT'
  | 'UNSUPPORTED_OPERATION';

export type CommentsExtractionStatus =
  | 'COLLECTED'
  | 'PARTIAL'
  | 'UNSUPPORTED'
  | 'UNAVAILABLE'
  | 'NONE';

export type TaskCollectionMode =
  | 'AUTO'
  | 'KEYWORD_SEARCH'
  | 'SUBREDDIT_FEED'
  | 'USER_POSTS'
  | 'JOBS_SEARCH';

export interface CapabilityOperationSpec {
  operation: AgentReachOperation;
  label: string;
  agentReachAction: string | null;
  status: PlatformCapabilityStatus;
  requiresAuth: 'no' | 'when_blocked' | 'usually' | 'yes' | 'n/a';
  notes: string;
}

export interface PlatformCapabilitySpec {
  platform: SocialPlatform;
  channel: AgentReachChannelName;
  level: AgentReachSupportLevel;
  displayName: string;
  loginUrl: string;
  officialUrl: string;
  summary: string;
  limitations: string[];
  operations: CapabilityOperationSpec[];
}

export interface AgentReachChannelHealthSnapshot {
  platform: SocialPlatform;
  channel: AgentReachChannelName;
  installed: boolean;
  doctorStatus: string;
  capabilityStatus: PlatformCapabilityStatus;
  problems: string[];
  hint?: string | null;
  checkedAt?: string | null;
  verifiedActions?: string[];
  regressed?: boolean;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
}

export const PLATFORM_TO_AGENT_REACH: Record<SocialPlatform, AgentReachChannelName> = {
  REDDIT: 'reddit',
  X: 'twitter',
  INSTAGRAM: 'instagram',
  LINKEDIN: 'linkedin',
};

export const AGENT_REACH_TO_PLATFORM: Record<AgentReachChannelName, SocialPlatform> = {
  reddit: 'REDDIT',
  twitter: 'X',
  instagram: 'INSTAGRAM',
  linkedin: 'LINKEDIN',
};

export const AGENT_REACH_CAPABILITY_MATRIX: Record<SocialPlatform, PlatformCapabilitySpec> = {
  REDDIT: {
    platform: 'REDDIT',
    channel: 'reddit',
    level: 'optional',
    displayName: 'Reddit (Agent Reach)',
    loginUrl: 'https://www.reddit.com/login/',
    officialUrl: 'https://www.reddit.com',
    summary:
      'Supports keyword search, subreddit feeds, and reading posts with top comments via Agent Reach OpenCLI.',
    limitations: [
      'reddit read returns top comments as a flattened tree up to configured depth/limits; full exhaustive reply trees are not guaranteed.',
      'Anonymous headless .json endpoints can return an HTML challenge page (SyntaxError / UPSTREAM_BROKEN); authenticated sessions are more reliable.',
    ],
    operations: [
      {
        operation: 'search_posts',
        label: 'Keyword Post Search',
        agentReachAction: 'search',
        status: 'AVAILABLE',
        requiresAuth: 'when_blocked',
        notes: 'Uses `agent-reach reddit search <query> --limit N`.',
      },
      {
        operation: 'subreddit_feed',
        label: 'Subreddit Feed',
        agentReachAction: 'subreddit',
        status: 'AVAILABLE',
        requiresAuth: 'when_blocked',
        notes: 'Uses `agent-reach reddit subreddit <name> --limit N`.',
      },
      {
        operation: 'read_post_with_comments',
        label: 'Read Post & Top Comments',
        agentReachAction: 'read',
        status: 'AVAILABLE',
        requiresAuth: 'when_blocked',
        notes: 'Uses `agent-reach reddit read <url|id>`; partial comment tree.',
      },
      {
        operation: 'fetch_comments',
        label: 'Comment Extraction (Partial)',
        agentReachAction: 'read',
        status: 'AVAILABLE',
        requiresAuth: 'when_blocked',
        notes: 'Partial comment tree only; "+N more" truncation markers are excluded from saved records.',
      },
      {
        operation: 'search_users',
        label: 'User Directory Search',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'Not exposed by Agent Reach Reddit channel.',
      },
      {
        operation: 'search_jobs',
        label: 'Job Board Search',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'Not applicable to Reddit.',
      },
    ],
  },
  X: {
    platform: 'X',
    channel: 'twitter',
    level: 'experimental',
    displayName: 'X / Twitter (Agent Reach)',
    loginUrl: 'https://x.com/i/flow/login',
    officialUrl: 'https://x.com',
    summary:
      'Experimental support for tweet keyword search, profile/tweets lookup, and single-tweet reply threads when signed in.',
    limitations: [
      'Marked experimental in Agent Reach; X enforces strict anti-bot and session cookies (auth_token + ct0).',
      'twitter thread returns currently exposed replies only and does not guarantee full conversation capture.',
    ],
    operations: [
      {
        operation: 'search_posts',
        label: 'Tweet Keyword Search',
        agentReachAction: 'search',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach twitter search <query> --limit N`; requires logged-in x.com session.',
      },
      {
        operation: 'user_profile',
        label: 'User Profile',
        agentReachAction: 'profile',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach twitter profile <username>`.',
      },
      {
        operation: 'user_posts',
        label: 'User Recent Tweets',
        agentReachAction: 'tweets',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach twitter tweets <username> --limit N`.',
      },
      {
        operation: 'tweet_thread',
        label: 'Tweet Thread & Replies',
        agentReachAction: 'thread',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach twitter thread <tweet_url|id>`; partial replies only.',
      },
      {
        operation: 'fetch_comments',
        label: 'Reply Extraction (Partial)',
        agentReachAction: 'thread',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Extracts returned replies from `twitter thread`; experimental & best-effort.',
      },
    ],
  },
  INSTAGRAM: {
    platform: 'INSTAGRAM',
    channel: 'instagram',
    level: 'experimental',
    displayName: 'Instagram (Agent Reach)',
    loginUrl: 'https://www.instagram.com/accounts/login/',
    officialUrl: 'https://www.instagram.com',
    summary:
      'Experimental support limited to Instagram user search, user profiles, and specific user post feeds (`posts <username>`).',
    limitations: [
      'Keyword/hashtag post discovery is UNSUPPORTED in Agent Reach (`instagram search` searches users only, not posts).',
      'Comment scraping is UNSUPPORTED in Agent Reach v1.6.1 (no unified comment action; OpenCLI returns comment counts only).',
      'OpenCLI `instagram user` truncates post captions to 100 characters and omits individual post permalinks.',
    ],
    operations: [
      {
        operation: 'search_users',
        label: 'Instagram User Search',
        agentReachAction: 'search',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Searches Instagram accounts by query (`agent-reach instagram search <query>`), NOT posts.',
      },
      {
        operation: 'user_profile',
        label: 'Instagram Profile',
        agentReachAction: 'profile',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach instagram profile <username>`.',
      },
      {
        operation: 'user_posts',
        label: 'Specific User Recent Posts',
        agentReachAction: 'posts',
        status: 'EXPERIMENTAL',
        requiresAuth: 'yes',
        notes: 'Uses `agent-reach instagram posts <username> --limit N` for explicit target usernames.',
      },
      {
        operation: 'search_posts',
        label: 'Keyword / Hashtag Post Search',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'Not supported by Agent Reach v1.6.1. Provide Instagram usernames via searchConfig to collect user posts instead.',
      },
      {
        operation: 'fetch_comments',
        label: 'Comment Extraction',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'No comment-reading action exists on Agent Reach Instagram channel.',
      },
    ],
  },
  LINKEDIN: {
    platform: 'LINKEDIN',
    channel: 'linkedin',
    level: 'optional',
    displayName: 'LinkedIn Jobs (Agent Reach)',
    loginUrl: 'https://www.linkedin.com/login',
    officialUrl: 'https://www.linkedin.com',
    summary:
      'Supports LinkedIn job search (`jobs`) and job description reading (`/jobs/view/<id>`) ONLY.',
    limitations: [
      'General social feed post search, profile/company post feeds, and post comments are UNSUPPORTED in Agent Reach v1.6.1.',
      '`linkedin read` accepts `/jobs/view/<job-id>` URLs strictly and rejects profile/feed URLs.',
    ],
    operations: [
      {
        operation: 'search_jobs',
        label: 'LinkedIn Job Search',
        agentReachAction: 'jobs',
        status: 'AUTHENTICATION_REQUIRED',
        requiresAuth: 'usually',
        notes: 'Uses `agent-reach linkedin jobs <query> [--location LOC] --limit N`.',
      },
      {
        operation: 'read_job',
        label: 'Read LinkedIn Job Detail',
        agentReachAction: 'read',
        status: 'AUTHENTICATION_REQUIRED',
        requiresAuth: 'usually',
        notes: 'Uses `agent-reach linkedin read <https://www.linkedin.com/jobs/view/id>`.',
      },
      {
        operation: 'search_posts',
        label: 'Social Feed Post Search',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'Not supported by Agent Reach v1.6.1.',
      },
      {
        operation: 'fetch_comments',
        label: 'Comment Extraction',
        agentReachAction: null,
        status: 'UNSUPPORTED',
        requiresAuth: 'n/a',
        notes: 'Not supported by Agent Reach v1.6.1.',
      },
    ],
  },
};

export interface TaskSearchConfigNormalized {
  subreddits: string[];
  instagramUsernames: string[];
  xUsernames: string[];
  linkedinLocation?: string;
  linkedinJobUrls: string[];
  redditPostUrls: string[];
  xTweetUrls: string[];
  collectionMode: TaskCollectionMode;
  fetchComments: boolean;
  limit: number;
}

export interface PlatformTaskCapabilityAssessment {
  platform: SocialPlatform;
  channel: AgentReachChannelName;
  executable: boolean;
  capabilityStatus: PlatformCapabilityStatus;
  commentsSupported: boolean;
  resolvedMode: string;
  warnings: string[];
  blockingReason?: string;
}

function cleanStringList(value: unknown, stripPrefix?: RegExp): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .map((entry) => (stripPrefix ? entry.replace(stripPrefix, '').trim() : entry))
    .filter(Boolean);
}

export function normalizeTaskSearchConfig(rawConfig: unknown): TaskSearchConfigNormalized {
  const cfg = rawConfig && typeof rawConfig === 'object' ? (rawConfig as Record<string, unknown>) : {};
  const sharedHandles = cleanStringList(cfg.usernames, /^@/);
  const igSpecific = cleanStringList(cfg.instagramUsernames, /^@/);
  const xSpecific = cleanStringList(cfg.xUsernames, /^@/);
  const limitRaw = typeof cfg.limit === 'number' ? cfg.limit : Number(cfg.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 25) : 10;
  const rawMode = typeof cfg.collectionMode === 'string' ? cfg.collectionMode.toUpperCase() : 'AUTO';
  const collectionMode: TaskCollectionMode = (
    ['AUTO', 'KEYWORD_SEARCH', 'SUBREDDIT_FEED', 'USER_POSTS', 'JOBS_SEARCH'].includes(rawMode)
      ? rawMode
      : 'AUTO'
  ) as TaskCollectionMode;

  return {
    subreddits: cleanStringList(cfg.subreddits, /^\/?r\//i),
    instagramUsernames: igSpecific.length > 0 ? igSpecific : sharedHandles,
    xUsernames: xSpecific.length > 0 ? xSpecific : sharedHandles,
    linkedinLocation:
      typeof cfg.linkedinLocation === 'string' && cfg.linkedinLocation.trim()
        ? cfg.linkedinLocation.trim()
        : typeof cfg.location === 'string' && cfg.location.trim()
          ? cfg.location.trim()
          : undefined,
    linkedinJobUrls: cleanStringList(cfg.linkedinJobUrls ?? cfg.jobUrls),
    redditPostUrls: cleanStringList(cfg.redditPostUrls),
    xTweetUrls: cleanStringList(cfg.xTweetUrls),
    collectionMode,
    fetchComments: cfg.fetchComments !== false,
    limit,
  };
}

export function assessTaskPlatformCapability(params: {
  platform: SocialPlatform;
  keywords: string[];
  hashtags: string[];
  searchConfig?: unknown;
}): PlatformTaskCapabilityAssessment {
  const cfg = normalizeTaskSearchConfig(params.searchConfig);
  const hasKeywords = params.keywords.length > 0 || params.hashtags.length > 0;

  if (params.platform === 'REDDIT') {
    const hasTargets = hasKeywords || cfg.subreddits.length > 0 || cfg.redditPostUrls.length > 0;
    const warnings: string[] = [];
    if (cfg.fetchComments) {
      warnings.push(
        'Reddit comments are fetched on discovered posts via `agent-reach reddit read` (partial top-comment tree, not guaranteed exhaustive).'
      );
    }
    return {
      platform: 'REDDIT',
      channel: 'reddit',
      executable: hasTargets,
      capabilityStatus: 'AVAILABLE',
      commentsSupported: true,
      resolvedMode:
        cfg.subreddits.length > 0 && !hasKeywords ? 'subreddit_feed' : 'search_and_read',
      warnings,
      blockingReason: hasTargets
        ? undefined
        : 'Provide at least one keyword, subreddit, or Reddit post URL.',
    };
  }

  if (params.platform === 'X') {
    const hasTargets = hasKeywords || cfg.xUsernames.length > 0 || cfg.xTweetUrls.length > 0;
    const warnings: string[] = [
      'X / Twitter integration is EXPERIMENTAL in Agent Reach and requires an active x.com login in the Agent Reach browser.',
    ];
    if (cfg.fetchComments) {
      warnings.push('Reply collection uses `twitter thread` on selected posts and captures returned replies only.');
    }
    return {
      platform: 'X',
      channel: 'twitter',
      executable: hasTargets,
      capabilityStatus: 'EXPERIMENTAL',
      commentsSupported: true,
      resolvedMode: cfg.xUsernames.length > 0 && !hasKeywords ? 'user_posts' : 'search_tweets',
      warnings,
      blockingReason: hasTargets ? undefined : 'Provide keywords, X usernames, or tweet URLs.',
    };
  }

  if (params.platform === 'INSTAGRAM') {
    if (cfg.instagramUsernames.length > 0) {
      return {
        platform: 'INSTAGRAM',
        channel: 'instagram',
        executable: true,
        capabilityStatus: 'EXPERIMENTAL',
        commentsSupported: false,
        resolvedMode: 'user_posts',
        warnings: [
          'Instagram integration is EXPERIMENTAL: collects recent posts for specified usernames only (`instagram posts`), captions are limited to 100 chars by OpenCLI, and comment scraping is UNSUPPORTED.',
        ],
      };
    }

    return {
      platform: 'INSTAGRAM',
      channel: 'instagram',
      executable: hasKeywords,
      capabilityStatus: 'EXPERIMENTAL',
      commentsSupported: false,
      resolvedMode: 'search_users_discovery',
      warnings: [
        'Instagram keyword/hashtag post search and comment scraping are UNSUPPORTED in Agent Reach v1.6.1. Keyword queries use `instagram search` to discover matching user profiles; add explicit Instagram usernames in task settings to pull user posts.',
      ],
      blockingReason: hasKeywords
        ? undefined
        : 'Add target Instagram usernames or a user-discovery keyword.',
    };
  }

  // LINKEDIN
  const hasLinkedinTargets = hasKeywords || cfg.linkedinJobUrls.length > 0;
  return {
    platform: 'LINKEDIN',
    channel: 'linkedin',
    executable: hasLinkedinTargets,
    capabilityStatus: 'AUTHENTICATION_REQUIRED',
    commentsSupported: false,
    resolvedMode: 'jobs_search',
    warnings: [
      'LinkedIn in Agent Reach supports job search (`linkedin jobs`) and `/jobs/view/<id>` job pages ONLY. Social feed post discovery and comment scraping are UNSUPPORTED.',
    ],
    blockingReason: hasLinkedinTargets
      ? undefined
      : 'Provide job search keywords or `/jobs/view/<id>` URLs for LinkedIn.',
  };
}

export function classifyAgentReachError(
  rawCode: string | undefined | null,
  rawMessage: string
): {
  normalizedCode: AgentReachErrorCode;
  authRequired: boolean;
  collectionStatus: CollectionStatus;
  loginStatus: LoginStatus;
  sessionStatus: SessionStatus;
  capabilityStatus: PlatformCapabilityStatus;
} {
  const code = (rawCode || 'UPSTREAM_BROKEN').toUpperCase();
  const msg = rawMessage || '';
  const low = msg.toLowerCase();

  const looksLikeLoginPrompt =
    code === 'NEED_LOGIN' ||
    low.includes('make sure you are logged in') ||
    low.includes('not logged in') ||
    low.includes('no ct0 cookie') ||
    low.includes('auth_token') ||
    low.includes('sign in to');

  if (looksLikeLoginPrompt) {
    return {
      normalizedCode: 'NEED_LOGIN',
      authRequired: true,
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'EXPIRED',
      sessionStatus: 'REAUTH_REQUIRED',
      capabilityStatus: 'AUTHENTICATION_REQUIRED',
    };
  }

  const looksLikeCaptchaOrChallenge =
    low.includes('captcha') ||
    low.includes('验证码') ||
    low.includes('challenge') ||
    low.includes('安全验证') ||
    low.includes('环境异常') ||
    low.includes('环境存在异常') ||
    low.includes('account_risk');

  const looksLikeRestriction =
    code === 'PLATFORM_BLOCKED' ||
    low.includes('http 403') ||
    low.includes('forbidden') ||
    low.includes('account suspended') ||
    low.includes('access denied') ||
    low.includes('blocked by platform') ||
    low.includes('restricted by platform');

  if (looksLikeCaptchaOrChallenge) {
    return {
      normalizedCode: 'PLATFORM_BLOCKED',
      authRequired: true,
      collectionStatus: 'CAPTCHA_BLOCKED',
      loginStatus: 'CHALLENGE_REQUIRED',
      sessionStatus: 'REAUTH_REQUIRED',
      capabilityStatus: 'UPSTREAM_ERROR',
    };
  }

  if (looksLikeRestriction) {
    return {
      normalizedCode: 'PLATFORM_BLOCKED',
      authRequired: code === 'PLATFORM_BLOCKED',
      collectionStatus: 'RESTRICTED_BY_PLATFORM',
      loginStatus: 'EXPIRED',
      sessionStatus: 'REAUTH_REQUIRED',
      capabilityStatus: 'UPSTREAM_ERROR',
    };
  }

  if (code === 'RATE_LIMITED') {
    return {
      normalizedCode: 'RATE_LIMITED',
      authRequired: false,
      collectionStatus: 'RATE_LIMITED',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      capabilityStatus: 'UPSTREAM_ERROR',
    };
  }

  if (code === 'NEED_SETUP' || code === 'CLI_NOT_FOUND') {
    return {
      normalizedCode: code === 'CLI_NOT_FOUND' ? 'CLI_NOT_FOUND' : 'NEED_SETUP',
      authRequired: false,
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'NONE',
      capabilityStatus: 'UPSTREAM_ERROR',
    };
  }

  if (code === 'UNSUPPORTED_OPERATION') {
    return {
      normalizedCode: 'UNSUPPORTED_OPERATION',
      authRequired: false,
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'NONE',
      capabilityStatus: 'UNSUPPORTED',
    };
  }

  if (code === 'TIMEOUT' || code === 'BUSY' || code === 'NOT_FOUND' || code === 'BAD_INPUT' || code === 'INVALID_OUTPUT') {
    return {
      normalizedCode: code as AgentReachErrorCode,
      authRequired: false,
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      capabilityStatus: 'UPSTREAM_ERROR',
    };
  }

  return {
    normalizedCode: 'UPSTREAM_BROKEN',
    authRequired: false,
    collectionStatus: 'NOT_VERIFIED',
    loginStatus: 'DISCONNECTED',
    sessionStatus: 'ERROR',
    capabilityStatus: 'UPSTREAM_ERROR',
  };
}

export interface AgentReachDoctorInput {
  status: string;
  problems?: string[];
  hint?: string | null;
  checked_at?: string | null;
  verified_actions?: string[];
}

export interface AgentReachCheckInput {
  passed: boolean;
  error?: { code?: string | null; message?: string | null } | null;
}

export interface AgentReachPersistedHint {
  loginStatus?: string | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
  lastDiagnosticAt?: Date | string | null;
}

export interface MappedAgentReachSioState {
  status: ConnectionStatus;
  connectionStatus: ConnectionStatus;
  loginStatus: LoginStatus;
  sessionStatus: SessionStatus;
  collectionVerified: boolean;
  collectionStatus: CollectionStatus;
  capabilityStatus: PlatformCapabilityStatus;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}

function toTimestampMs(value?: Date | string | null): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export function mapAgentReachDoctorToSioState(
  platform: SocialPlatform,
  doc: AgentReachDoctorInput | undefined,
  checks: AgentReachCheckInput[],
  persistedHint?: AgentReachPersistedHint
): MappedAgentReachSioState {
  const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
  const failure = checks.find((c) => !c.passed && c.error);
  const passed = checks.find((c) => c.passed);

  if (!doc) {
    return {
      status: 'UNAVAILABLE',
      connectionStatus: 'UNAVAILABLE',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'NONE',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'UPSTREAM_ERROR',
      lastErrorCode: 'NEED_SETUP',
      lastErrorMessage: `Channel ${spec.channel} missing from Agent Reach doctor output.`,
    };
  }

  if (doc.status === 'not_added' || doc.status === 'needs_setup') {
    return {
      status: 'DISCONNECTED',
      connectionStatus: 'DISCONNECTED',
      loginStatus: 'DISCONNECTED',
      sessionStatus: 'NONE',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'UPSTREAM_ERROR',
      lastErrorCode: 'NEED_SETUP',
      lastErrorMessage: (doc.problems || []).join('; ') || `Run \`agent-reach add ${spec.channel}\`.`,
    };
  }

  if (doc.status === 'ready' || doc.status === 'search_ready' || passed) {
    const cap: PlatformCapabilityStatus = spec.level === 'experimental' ? 'EXPERIMENTAL' : 'AVAILABLE';
    return {
      status: 'CONNECTED',
      connectionStatus: 'CONNECTED',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      collectionVerified: true,
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      capabilityStatus: cap,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
  }

  if (doc.status === 'needs_login') {
    const waitingManual = persistedHint?.loginStatus === 'AWAITING_MANUAL_LOGIN';
    return {
      status: waitingManual ? 'PENDING_APPROVAL' : 'ERROR',
      connectionStatus: waitingManual ? 'PENDING_APPROVAL' : 'ERROR',
      loginStatus: waitingManual ? 'AWAITING_MANUAL_LOGIN' : 'EXPIRED',
      sessionStatus: waitingManual ? 'NONE' : 'REAUTH_REQUIRED',
      collectionVerified: false,
      collectionStatus: 'NOT_VERIFIED',
      capabilityStatus: 'AUTHENTICATION_REQUIRED',
      lastErrorCode: 'NEED_LOGIN',
      lastErrorMessage:
        failure?.error?.message ||
        (doc.problems || []).join('; ') ||
        `Login required in Agent Reach dedicated browser (${spec.channel}).`,
    };
  }

  if (doc.status === 'needs_user_action') {
    return {
      status: 'ERROR',
      connectionStatus: 'ERROR',
      loginStatus: 'CHALLENGE_REQUIRED',
      sessionStatus: 'REAUTH_REQUIRED',
      collectionVerified: false,
      collectionStatus: 'CAPTCHA_BLOCKED',
      capabilityStatus: 'UPSTREAM_ERROR',
      lastErrorCode: 'PLATFORM_BLOCKED',
      lastErrorMessage:
        failure?.error?.message ||
        (doc.problems || []).join('; ') ||
        `${platform} verification challenge detected.`,
    };
  }

  if (doc.status === 'cooldown') {
    return {
      status: 'ERROR',
      connectionStatus: 'ERROR',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      collectionVerified: false,
      collectionStatus: 'RATE_LIMITED',
      capabilityStatus: 'UPSTREAM_ERROR',
      lastErrorCode: 'RATE_LIMITED',
      lastErrorMessage: failure?.error?.message || (doc.problems || []).join('; ') || 'Upstream rate limited.',
    };
  }

  if (doc.status === 'broken') {
    const awaitingSince = toTimestampMs(persistedHint?.lastDiagnosticAt);
    const doctorAt = toTimestampMs(doc.checked_at);
    // Preserve AWAITING_MANUAL_LOGIN when user opened login after the stale broken check
    if (persistedHint?.loginStatus === 'AWAITING_MANUAL_LOGIN' && (doctorAt === 0 || awaitingSince >= doctorAt)) {
      return {
        status: 'PENDING_APPROVAL',
        connectionStatus: 'PENDING_APPROVAL',
        loginStatus: 'AWAITING_MANUAL_LOGIN',
        sessionStatus: 'NONE',
        collectionVerified: false,
        collectionStatus: 'NOT_VERIFIED',
        capabilityStatus: 'AUTHENTICATION_REQUIRED',
        lastErrorCode: 'NEED_LOGIN',
        lastErrorMessage:
          persistedHint.lastError ||
          `Finish signing in to ${spec.displayName} in Agent Reach browser, then click Verify (Live Check).`,
      };
    }

    const usePersistedContext = !failure && Boolean(persistedHint?.lastError || persistedHint?.lastErrorCode);
    const rawCode = failure?.error?.code ?? (usePersistedContext ? persistedHint?.lastErrorCode : undefined);
    const rawMsg =
      failure?.error?.message ||
      (usePersistedContext ? persistedHint?.lastError : null) ||
      (doc.problems || []).join('; ') ||
      `Live check failed for ${spec.channel}.`;
    const classified = classifyAgentReachError(rawCode, rawMsg);
    const connStatus: ConnectionStatus = 'ERROR';
    return {
      status: connStatus,
      connectionStatus: connStatus,
      loginStatus: classified.loginStatus,
      sessionStatus: classified.sessionStatus,
      collectionVerified: false,
      collectionStatus: classified.collectionStatus,
      capabilityStatus: classified.capabilityStatus,
      lastErrorCode: classified.normalizedCode,
      lastErrorMessage: rawMsg,
    };
  }

  const awaitingManual = persistedHint?.loginStatus === 'AWAITING_MANUAL_LOGIN';
  return {
    status: 'PENDING_APPROVAL',
    connectionStatus: 'PENDING_APPROVAL',
    loginStatus: awaitingManual ? 'AWAITING_MANUAL_LOGIN' : 'DISCONNECTED',
    sessionStatus: 'NONE',
    collectionVerified: false,
    collectionStatus: 'NOT_VERIFIED',
    capabilityStatus: spec.level === 'experimental' ? 'EXPERIMENTAL' : 'AUTHENTICATION_REQUIRED',
    lastErrorCode: null,
    lastErrorMessage: doc.hint || 'Channel configured; click Verify (Live Check) to run live Agent Reach diagnostics.',
  };
}
