import { describe, expect, it } from 'vitest';
import {
  AGENT_REACH_CAPABILITY_MATRIX,
  assessTaskPlatformCapability,
  classifyAgentReachError,
  mapAgentReachDoctorToSioState,
} from '@sio/shared';
import {
  AgentReachClient,
  AgentReachIntegrationError,
  adaptInstagramUserPosts,
  adaptLinkedInJobs,
  adaptRedditPostItems,
  adaptTwitterTweetItems,
  assertOperationSupported,
  attachRedditReadComments,
  attachTwitterThreadReplies,
  extractInstagramSearchUsernames,
} from '../src/integrations/agent-reach';
import { AgentReachActionEnvelope } from '../src/integrations/agent-reach/agentReachTypes';

describe('Agent Reach Integration Layer', () => {
  it('enforces explicit platform capability boundaries and rejects unsupported actions', () => {
    expect(AGENT_REACH_CAPABILITY_MATRIX.INSTAGRAM.operations.find((o) => o.operation === 'search_posts')?.status).toBe(
      'UNSUPPORTED'
    );
    expect(AGENT_REACH_CAPABILITY_MATRIX.INSTAGRAM.operations.find((o) => o.operation === 'fetch_comments')?.status).toBe(
      'UNSUPPORTED'
    );
    expect(AGENT_REACH_CAPABILITY_MATRIX.LINKEDIN.operations.find((o) => o.operation === 'search_posts')?.status).toBe(
      'UNSUPPORTED'
    );

    expect(() => assertOperationSupported('INSTAGRAM', 'search_posts')).toThrow(
      AgentReachIntegrationError
    );
    expect(() => assertOperationSupported('INSTAGRAM', 'fetch_comments')).toThrow(
      AgentReachIntegrationError
    );
    expect(() => assertOperationSupported('LINKEDIN', 'search_posts')).toThrow(
      AgentReachIntegrationError
    );
    expect(() => assertOperationSupported('LINKEDIN', 'fetch_comments')).toThrow(
      AgentReachIntegrationError
    );

    expect(() => assertOperationSupported('REDDIT', 'search_posts')).not.toThrow();
    expect(() => assertOperationSupported('LINKEDIN', 'search_jobs')).not.toThrow();
  });

  it('assesses task capabilities honestly across all 4 platforms', () => {
    const igNoHandle = assessTaskPlatformCapability({
      platform: 'INSTAGRAM',
      keywords: ['publichealth'],
      hashtags: ['#health'],
      searchConfig: {},
    });
    expect(igNoHandle.resolvedMode).toBe('search_users_discovery');
    expect(igNoHandle.commentsSupported).toBe(false);
    expect(igNoHandle.warnings[0]).toContain('UNSUPPORTED');

    const igWithHandle = assessTaskPlatformCapability({
      platform: 'INSTAGRAM',
      keywords: ['health'],
      hashtags: [],
      searchConfig: { instagramUsernames: ['@who'] },
    });
    expect(igWithHandle.resolvedMode).toBe('user_posts');
    expect(igWithHandle.commentsSupported).toBe(false);

    const liAssessment = assessTaskPlatformCapability({
      platform: 'LINKEDIN',
      keywords: ['nurse educator'],
      hashtags: [],
    });
    expect(liAssessment.resolvedMode).toBe('jobs_search');
    expect(liAssessment.commentsSupported).toBe(false);
  });

  it('classifies upstream login errors honestly including Instagram HTTP 404 auth messages', () => {
    const igLogin = classifyAgentReachError(
      'UPSTREAM_BROKEN',
      'Error: HTTP 404 - make sure you are logged in to Instagram'
    );
    expect(igLogin.normalizedCode).toBe('NEED_LOGIN');
    expect(igLogin.authRequired).toBe(true);
    expect(igLogin.capabilityStatus).toBe('AUTHENTICATION_REQUIRED');
    expect(igLogin.collectionStatus).toBe('NOT_VERIFIED');

    const xLogin = classifyAgentReachError('NEED_LOGIN', 'Not logged into x.com (no ct0 cookie)');
    expect(xLogin.normalizedCode).toBe('NEED_LOGIN');
    expect(xLogin.authRequired).toBe(true);
    expect(xLogin.collectionStatus).toBe('NOT_VERIFIED');

    const boundsErr = classifyAgentReachError(
      'UPSTREAM_BROKEN',
      'Pre-navigation to https://www.instagram.com failed: Invalid value for bounds.'
    );
    expect(boundsErr.normalizedCode).toBe('UPSTREAM_BROKEN');
    expect(boundsErr.collectionStatus).toBe('NOT_VERIFIED');
    expect(boundsErr.capabilityStatus).toBe('UPSTREAM_ERROR');

    const restricted = classifyAgentReachError('PLATFORM_BLOCKED', 'HTTP 403 Forbidden - account access denied');
    expect(restricted.collectionStatus).toBe('RESTRICTED_BY_PLATFORM');
    expect(restricted.loginStatus).toBe('EXPIRED');

    const blocked = classifyAgentReachError('PLATFORM_BLOCKED', 'CAPTCHA verification required');
    expect(blocked.collectionStatus).toBe('CAPTCHA_BLOCKED');
    expect(blocked.loginStatus).toBe('CHALLENGE_REQUIRED');

    const awaitingAfterStaleBroken = mapAgentReachDoctorToSioState(
      'INSTAGRAM',
      { status: 'broken', checked_at: '2026-12-07T18:10:00Z', problems: ['live check failed'] },
      [],
      { loginStatus: 'AWAITING_MANUAL_LOGIN', lastDiagnosticAt: '2026-12-07T18:12:00Z' }
    );
    expect(awaitingAfterStaleBroken.capabilityStatus).toBe('AUTHENTICATION_REQUIRED');
    expect(awaitingAfterStaleBroken.collectionStatus).toBe('NOT_VERIFIED');
    expect(awaitingAfterStaleBroken.loginStatus).toBe('AWAITING_MANUAL_LOGIN');

    const needsLoginDoctor = mapAgentReachDoctorToSioState(
      'REDDIT',
      { status: 'needs_login', problems: ['login required'] },
      []
    );
    expect(needsLoginDoctor.collectionStatus).toBe('NOT_VERIFIED');
    expect(needsLoginDoctor.capabilityStatus).toBe('AUTHENTICATION_REQUIRED');
  });

  it('adapts Reddit search, subreddit, and read comment trees while dropping stub rows', () => {
    const searchEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'reddit',
      action: 'search',
      backend: 'opencli',
      items: [
        {
          title: 'Trusted medical info guides?',
          url: 'https://www.reddit.com/r/Health/comments/1abc12/trusted_guides/',
          author: 'op_user',
          published_at: '2026-12-01T10:00:00Z',
          text: 'Looking for verified community brochures.',
          raw: {
            id: '1abc12',
            title: 'Trusted medical info guides?',
            subreddit: 'r/Health',
            author: 'op_user',
            score: 45,
            comments: 12,
            url: 'https://www.reddit.com/r/Health/comments/1abc12/trusted_guides/',
            created_utc: 1796119200,
            selftext: 'Looking for verified community brochures #HealthLiteracy',
          },
        },
      ],
      error: null,
    };

    const posts = adaptRedditPostItems(searchEnv, 'search');
    expect(posts).toHaveLength(1);
    expect(posts[0].externalId).toBe('1abc12');
    expect(posts[0].engagement).toEqual({ likes: 45, comments: 12 });
    expect(posts[0].hashtags).toContain('#healthliteracy');

    const readEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'reddit',
      action: 'read',
      backend: 'opencli',
      items: [
        {
          title: 'Trusted medical info guides?',
          url: 'https://www.reddit.com/r/Health/comments/1abc12/trusted_guides/',
          raw: {
            post: { type: 'POST', author: 'op_user', score: 45, text: 'Full body text' },
            comments: [
              { type: 'L0', author: 'helper_1', score: 11, text: 'Where can I download the PDF guide?' },
              { type: 'L1', author: '', score: '', text: '  [+4 more replies]' },
              { type: '', author: '', score: '', text: '[+8 more top-level comments]' },
            ],
          },
        },
      ],
      error: null,
    };

    const enriched = attachRedditReadComments(posts[0], readEnv);
    expect(enriched.comments).toHaveLength(1);
    expect(enriched.comments[0].text).toBe('Where can I download the PDF guide?');
    expect(enriched.comments[0].metadata?.author).toBe('helper_1');
    expect(enriched.provenance.commentsStatus).toBe('PARTIAL');
    expect(enriched.provenance.sourceProvider).toBe('agent_reach');
  });

  it('adapts Twitter/X search results and attaches thread replies', () => {
    const tweetsEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'twitter',
      action: 'search',
      backend: 'opencli',
      items: [
        {
          url: 'https://x.com/org/status/190001',
          author: 'org',
          published_at: '2026-12-05T12:00:00Z',
          text: 'Check our immunization FAQ #PublicHealth',
          raw: {
            id: '190001',
            author: 'org',
            text: 'Check our immunization FAQ #PublicHealth',
            likes: 20,
            retweets: 5,
            replies: 2,
            views: 300,
          },
        },
      ],
      error: null,
    };
    const posts = adaptTwitterTweetItems(tweetsEnv, 'search');
    expect(posts).toHaveLength(1);
    expect(posts[0].engagement).toEqual({ likes: 20, shares: 5, comments: 2, views: 300 });

    const threadEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'twitter',
      action: 'thread',
      backend: 'opencli',
      items: [
        tweetsEnv.items[0],
        {
          url: 'https://x.com/citizen/status/190002',
          author: 'citizen',
          published_at: '2026-12-05T12:15:00Z',
          text: 'Is this translated to Hindi?',
          raw: { id: '190002', author: 'citizen', text: 'Is this translated to Hindi?', likes: 3 },
        },
      ],
      error: null,
    };
    const withReplies = attachTwitterThreadReplies(posts[0], threadEnv);
    expect(withReplies.comments).toHaveLength(1);
    expect(withReplies.comments[0].metadata?.username).toBe('citizen');
    expect(withReplies.provenance.commentsStatus).toBe('PARTIAL');
  });

  it('adapts Instagram OpenCLI user posts and LinkedIn jobs with honest UNSUPPORTED comments status', () => {
    const igSearchEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'instagram',
      action: 'search',
      backend: 'opencli',
      items: [{ raw: { rank: 1, username: 'who', name: 'WHO' } }],
      error: null,
    };
    expect(extractInstagramSearchUsernames(igSearchEnv)).toEqual(['who']);

    const igPostsEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'instagram',
      action: 'posts',
      backend: 'opencli',
      items: [
        {
          text: 'Stay healthy #wellness',
          raw: { index: 1, caption: 'Stay healthy #wellness', likes: 150, comments: 18, type: 'photo', date: '12/05/2026' },
        },
      ],
      error: null,
    };
    const igPosts = adaptInstagramUserPosts('@who', igPostsEnv);
    expect(igPosts).toHaveLength(1);
    expect(igPosts[0].comments).toEqual([]);
    expect(igPosts[0].engagement).toEqual({ likes: 150, comments: 18 });
    expect(igPosts[0].provenance.commentsStatus).toBe('UNSUPPORTED');

    const liJobsEnv: AgentReachActionEnvelope = {
      schema_version: 1,
      ok: true,
      channel: 'linkedin',
      action: 'jobs',
      backend: 'opencli',
      items: [
        {
          title: 'Health Program Coordinator',
          url: 'https://www.linkedin.com/jobs/view/4123456789',
          raw: {
            rank: 1,
            title: 'Health Program Coordinator',
            company: 'Global Health Org',
            location: 'Remote',
            listed: '2 days ago',
            url: 'https://www.linkedin.com/jobs/view/4123456789',
          },
        },
      ],
      error: null,
    };
    const liJobs = adaptLinkedInJobs(liJobsEnv);
    expect(liJobs).toHaveLength(1);
    expect(liJobs[0].externalId).toBe('li-job-4123456789');
    expect(liJobs[0].provenance.commentsStatus).toBe('UNSUPPORTED');
  });

  it('reports CLI_NOT_FOUND cleanly when configured binary path is invalid', async () => {
    const prev = process.env.AGENT_REACH_BIN;
    process.env.AGENT_REACH_BIN = 'Z:/nonexistent/agent-reach-missing.exe';
    try {
      const client = new AgentReachClient();
      expect(() => client.resolveBinaryPath()).toThrowError(AgentReachIntegrationError);
    } finally {
      if (prev === undefined) delete process.env.AGENT_REACH_BIN;
      else process.env.AGENT_REACH_BIN = prev;
    }
  });

  it('detects the installed official Agent Reach CLI and offline doctor snapshot', async () => {
    const { defaultAgentReachHealthService } = await import('../src/integrations/agent-reach');
    const summary = await defaultAgentReachHealthService.getHealthSummary({ runLiveCheck: false });
    expect(summary.installed).toBe(true);
    expect(summary.version).toBe('1.6.1');
    expect(summary.channels).toHaveLength(4);
    expect(summary.channels.map((c) => c.platform).sort()).toEqual([
      'INSTAGRAM',
      'LINKEDIN',
      'REDDIT',
      'X',
    ]);
  }, 20_000);
});
