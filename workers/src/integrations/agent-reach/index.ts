import {
  AgentReachChannelHealthSnapshot,
  CommentsExtractionStatus,
  PlatformCapabilityStatus,
  SocialPlatform,
  assessTaskPlatformCapability,
  normalizeTaskSearchConfig,
} from '@sio/shared';
import {
  adaptInstagramUserPosts,
  adaptLinkedInJobs,
  adaptRedditPostItems,
  adaptTwitterTweetItems,
  attachRedditReadComments,
  attachTwitterThreadReplies,
  extractInstagramSearchUsernames,
} from './agentReachAdapter';
import { assertOperationSupported } from './agentReachCapabilities';
import { AgentReachClient, defaultAgentReachClient } from './agentReachClient';
import { AgentReachIntegrationError } from './agentReachErrors';
import { AgentReachHealthService, defaultAgentReachHealthService } from './agentReachHealth';
import {
  AgentReachCollectionOutput,
  AgentReachCollectionRequest,
  AgentReachRawItem,
} from './agentReachTypes';

export * from './agentReachTypes';
export * from './agentReachErrors';
export * from './agentReachCapabilities';
export * from './agentReachClient';
export * from './agentReachHealth';
export * from './agentReachAdapter';

function buildSearchQuery(keywords: string[], hashtags: string[]): string {
  const parts = [...keywords, ...hashtags].map((s) => s.trim()).filter(Boolean);
  return parts.slice(0, 4).join(' OR ');
}

function summarizeCommentsStatus(
  statuses: Array<CommentsExtractionStatus | undefined>,
  fallback: CommentsExtractionStatus
): CommentsExtractionStatus {
  if (statuses.includes('COLLECTED')) return 'COLLECTED';
  if (statuses.includes('PARTIAL')) return 'PARTIAL';
  if (statuses.includes('UNSUPPORTED')) return 'UNSUPPORTED';
  if (statuses.includes('UNAVAILABLE')) return 'UNAVAILABLE';
  return fallback;
}

/**
 * High-level collection orchestrator backed exclusively by official Agent Reach CLI
 * commands and guarded by the verified capability matrix.
 */
export class AgentReachCollector {
  constructor(
    private readonly client: AgentReachClient = defaultAgentReachClient,
    private readonly health: AgentReachHealthService = defaultAgentReachHealthService
  ) {}

  async collectForTask(
    request: AgentReachCollectionRequest
  ): Promise<AgentReachCollectionOutput> {
    const assessment = assessTaskPlatformCapability({
      platform: request.platform,
      keywords: request.keywords,
      hashtags: request.hashtags,
      searchConfig: request.searchConfig,
    });

    const warnings = [...assessment.warnings];
    if (!assessment.executable) {
      throw new AgentReachIntegrationError({
        code: 'BAD_INPUT',
        channel: assessment.channel,
        message:
          assessment.blockingReason ||
          `Task configuration cannot execute on ${request.platform} via Agent Reach.`,
        hint: warnings[0],
        capabilityStatus: 'UNSUPPORTED',
        collectionStatus: 'NOT_VERIFIED',
      });
    }

    const cfg = normalizeTaskSearchConfig(request.searchConfig);
    const limit = Math.min(Math.max(request.limit || cfg.limit || 10, 1), 25);

    switch (request.platform) {
      case 'REDDIT':
        return this.collectReddit(request, cfg, limit, warnings, assessment.capabilityStatus);
      case 'X':
        return this.collectTwitter(request, cfg, limit, warnings, assessment.capabilityStatus);
      case 'INSTAGRAM':
        return this.collectInstagram(request, cfg, limit, warnings, assessment.capabilityStatus);
      case 'LINKEDIN':
        return this.collectLinkedIn(request, cfg, limit, warnings, assessment.capabilityStatus);
    }
  }

  private async collectReddit(
    request: AgentReachCollectionRequest,
    cfg: ReturnType<typeof normalizeTaskSearchConfig>,
    limit: number,
    warnings: string[],
    capabilityStatus: PlatformCapabilityStatus
  ): Promise<AgentReachCollectionOutput> {
    const resolvedActions: string[] = [];
    const seenUrls = new Set<string>();
    const postsMap = new Map<string, ReturnType<typeof adaptRedditPostItems>[number]>();
    const query = buildSearchQuery(request.keywords, request.hashtags);

    if (query) {
      assertOperationSupported('REDDIT', 'search_posts');
      const env = await this.client.runAction('reddit', 'search', [query, '--limit', String(limit)]);
      resolvedActions.push('reddit search');
      for (const p of adaptRedditPostItems(env, 'search')) {
        if (!seenUrls.has(p.postUrl)) {
          seenUrls.add(p.postUrl);
          postsMap.set(p.externalId, p);
        }
      }
    }

    for (const sub of cfg.subreddits.slice(0, 3)) {
      assertOperationSupported('REDDIT', 'subreddit_feed');
      const env = await this.client.runAction('reddit', 'subreddit', [
        sub,
        '--limit',
        String(Math.min(limit, 8)),
      ]);
      resolvedActions.push(`reddit subreddit:${sub}`);
      for (const p of adaptRedditPostItems(env, 'subreddit')) {
        if (!seenUrls.has(p.postUrl)) {
          seenUrls.add(p.postUrl);
          postsMap.set(p.externalId, p);
        }
      }
    }

    let posts = Array.from(postsMap.values()).slice(0, limit);

    if (cfg.fetchComments && posts.length > 0) {
      assertOperationSupported('REDDIT', 'read_post_with_comments');
      const enriched: typeof posts = [];
      // Bound detail reads per run so Agent Reach site locks & pacing stay fast
      const maxReadDetails = Math.min(posts.length, 4);
      for (let i = 0; i < posts.length; i += 1) {
        const current = posts[i];
        if (i < maxReadDetails) {
          try {
            const readEnv = await this.client.runAction('reddit', 'read', [current.postUrl], {
              timeoutSeconds: 45,
            });
            if (!resolvedActions.includes('reddit read')) resolvedActions.push('reddit read');
            enriched.push(attachRedditReadComments(current, readEnv));
          } catch (err) {
            warnings.push(
              `reddit read skipped for ${current.externalId}: ${err instanceof Error ? err.message : String(err)}`
            );
            enriched.push(current);
          }
        } else {
          enriched.push(current);
        }
      }
      posts = enriched;
    }

    const commentsStatus = summarizeCommentsStatus(
      posts.map((p) => p.provenance.commentsStatus),
      cfg.fetchComments ? 'NONE' : 'UNAVAILABLE'
    );

    return {
      platform: 'REDDIT',
      channel: 'reddit',
      posts,
      warnings,
      commentsStatus,
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      capabilityStatus,
      resolvedActions,
    };
  }

  private async collectTwitter(
    request: AgentReachCollectionRequest,
    cfg: ReturnType<typeof normalizeTaskSearchConfig>,
    limit: number,
    warnings: string[],
    capabilityStatus: PlatformCapabilityStatus
  ): Promise<AgentReachCollectionOutput> {
    const resolvedActions: string[] = [];
    const seenIds = new Set<string>();
    let posts: ReturnType<typeof adaptTwitterTweetItems> = [];
    const query = [...request.keywords, ...request.hashtags].filter(Boolean).slice(0, 4).join(' ');

    if (cfg.xUsernames.length > 0) {
      assertOperationSupported('X', 'user_posts');
      for (const handle of cfg.xUsernames.slice(0, 3)) {
        const env = await this.client.runAction('twitter', 'tweets', [
          handle,
          '--limit',
          String(Math.min(limit, 8)),
        ]);
        resolvedActions.push(`twitter tweets:@${handle}`);
        for (const p of adaptTwitterTweetItems(env, 'tweets')) {
          if (!seenIds.has(p.externalId)) {
            seenIds.add(p.externalId);
            posts.push(p);
          }
        }
      }
    }

    if (query) {
      assertOperationSupported('X', 'search_posts');
      const env = await this.client.runAction('twitter', 'search', [query, '--limit', String(limit)]);
      resolvedActions.push('twitter search');
      for (const p of adaptTwitterTweetItems(env, 'search')) {
        if (!seenIds.has(p.externalId)) {
          seenIds.add(p.externalId);
          posts.push(p);
        }
      }
    }

    posts = posts.slice(0, limit);

    if (cfg.fetchComments && posts.length > 0) {
      assertOperationSupported('X', 'tweet_thread');
      const maxThreads = Math.min(posts.length, 3);
      const enriched: typeof posts = [];
      for (let i = 0; i < posts.length; i += 1) {
        const current = posts[i];
        if (i < maxThreads) {
          try {
            const threadEnv = await this.client.runAction('twitter', 'thread', [current.postUrl], {
              timeoutSeconds: 45,
            });
            if (!resolvedActions.includes('twitter thread')) resolvedActions.push('twitter thread');
            enriched.push(attachTwitterThreadReplies(current, threadEnv));
          } catch (err) {
            warnings.push(
              `twitter thread skipped for ${current.externalId}: ${err instanceof Error ? err.message : String(err)}`
            );
            enriched.push(current);
          }
        } else {
          enriched.push(current);
        }
      }
      posts = enriched;
    }

    const commentsStatus = summarizeCommentsStatus(
      posts.map((p) => p.provenance.commentsStatus),
      cfg.fetchComments ? 'NONE' : 'UNAVAILABLE'
    );

    return {
      platform: 'X',
      channel: 'twitter',
      posts,
      warnings,
      commentsStatus,
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      capabilityStatus,
      resolvedActions,
    };
  }

  private async collectInstagram(
    request: AgentReachCollectionRequest,
    cfg: ReturnType<typeof normalizeTaskSearchConfig>,
    limit: number,
    warnings: string[],
    capabilityStatus: PlatformCapabilityStatus
  ): Promise<AgentReachCollectionOutput> {
    const resolvedActions: string[] = [];
    let targetHandles = [...cfg.instagramUsernames];
    const discoveredHandles: string[] = [];

    if (targetHandles.length === 0) {
      const userQuery = request.keywords[0] || request.hashtags[0]?.replace(/^#/, '');
      if (!userQuery) {
        throw new AgentReachIntegrationError({
          code: 'UNSUPPORTED_OPERATION',
          channel: 'instagram',
          action: 'search',
          message:
            'Instagram keyword/hashtag post search is unsupported in Agent Reach v1.6.1. Configure specific Instagram usernames in task settings.',
          hint: 'Use `instagramUsernames` in task searchConfig or run user search to discover handles.',
          capabilityStatus: 'UNSUPPORTED',
          collectionStatus: 'NOT_VERIFIED',
        });
      }

      assertOperationSupported('INSTAGRAM', 'search_users');
      const searchEnv = await this.client.runAction('instagram', 'search', [
        userQuery,
        '--limit',
        '3',
      ]);
      resolvedActions.push('instagram search');
      const handles = extractInstagramSearchUsernames(searchEnv).slice(0, 2);
      discoveredHandles.push(...handles);
      targetHandles = handles;
      if (handles.length > 0) {
        warnings.push(
          `Discovered Instagram user handles via user search (${handles.map((h) => `@${h}`).join(', ')}); fetching recent posts from those accounts.`
        );
      } else {
        warnings.push(`Instagram user search for "${userQuery}" returned 0 matching handles.`);
      }
    }

    const posts: ReturnType<typeof adaptInstagramUserPosts> = [];
    if (targetHandles.length > 0) {
      assertOperationSupported('INSTAGRAM', 'user_posts');
      for (const handle of targetHandles.slice(0, 3)) {
        const postEnv = await this.client.runAction('instagram', 'posts', [
          handle,
          '--limit',
          String(Math.min(limit, 6)),
        ]);
        resolvedActions.push(`instagram posts:@${handle}`);
        posts.push(...adaptInstagramUserPosts(handle, postEnv));
      }
    }

    return {
      platform: 'INSTAGRAM',
      channel: 'instagram',
      posts: posts.slice(0, limit),
      warnings,
      commentsStatus: 'UNSUPPORTED',
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      capabilityStatus,
      resolvedActions,
      discoveredHandles,
    };
  }

  private async collectLinkedIn(
    request: AgentReachCollectionRequest,
    cfg: ReturnType<typeof normalizeTaskSearchConfig>,
    limit: number,
    warnings: string[],
    capabilityStatus: PlatformCapabilityStatus
  ): Promise<AgentReachCollectionOutput> {
    const resolvedActions: string[] = [];
    const detailByUrl = new Map<string, AgentReachRawItem>();

    if (cfg.linkedinJobUrls.length > 0) {
      assertOperationSupported('LINKEDIN', 'read_job');
      const items: AgentReachRawItem[] = [];
      for (const jobUrl of cfg.linkedinJobUrls.slice(0, 4)) {
        const readEnv = await this.client.runAction('linkedin', 'read', [jobUrl], {
          timeoutSeconds: 90,
        });
        resolvedActions.push('linkedin read');
        const first = readEnv.items[0];
        if (first) {
          detailByUrl.set(jobUrl, first);
          items.push({ ...first, url: first.url || jobUrl });
        }
      }
      const syntheticEnv = {
        schema_version: 1,
        ok: true,
        channel: 'linkedin',
        action: 'read',
        backend: 'opencli',
        items,
        error: null,
      };
      return {
        platform: 'LINKEDIN',
        channel: 'linkedin',
        posts: adaptLinkedInJobs(syntheticEnv, detailByUrl),
        warnings,
        commentsStatus: 'UNSUPPORTED',
        collectionStatus: 'VERIFIED_ACCESSIBLE',
        capabilityStatus,
        resolvedActions,
      };
    }

    assertOperationSupported('LINKEDIN', 'search_jobs');
    const query = [...request.keywords, ...request.hashtags.map((h) => h.replace(/^#/, ''))]
      .filter(Boolean)
      .slice(0, 3)
      .join(' ');
    const cliArgs = [query, '--limit', String(limit)];
    if (cfg.linkedinLocation) {
      cliArgs.push('--location', cfg.linkedinLocation);
    }

    const jobsEnv = await this.client.runAction('linkedin', 'jobs', cliArgs, {
      timeoutSeconds: 120,
    });
    resolvedActions.push('linkedin jobs');

    const topUrls = jobsEnv.items
      .map((i) => i.url)
      .filter((u): u is string => typeof u === 'string' && /\/jobs\/view\//i.test(u))
      .slice(0, 2);

    for (const url of topUrls) {
      try {
        const detailEnv = await this.client.runAction('linkedin', 'read', [url], {
          timeoutSeconds: 90,
        });
        if (!resolvedActions.includes('linkedin read')) resolvedActions.push('linkedin read');
        if (detailEnv.items[0]) {
          detailByUrl.set(url, detailEnv.items[0]);
        }
      } catch (err) {
        warnings.push(
          `linkedin read skipped for ${url}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      platform: 'LINKEDIN',
      channel: 'linkedin',
      posts: adaptLinkedInJobs(jobsEnv, detailByUrl).slice(0, limit),
      warnings,
      commentsStatus: 'UNSUPPORTED',
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      capabilityStatus,
      resolvedActions,
    };
  }

  getHealthService(): AgentReachHealthService {
    return this.health;
  }

  async getChannelHealthSnapshot(): Promise<AgentReachChannelHealthSnapshot[]> {
    const summary = await this.health.getHealthSummary({ runLiveCheck: false });
    return summary.channels;
  }
}

export const defaultAgentReachCollector = new AgentReachCollector();
