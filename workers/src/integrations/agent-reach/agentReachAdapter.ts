import crypto from 'crypto';
import {
  NormalizedComment,
  NormalizedDiscoveredPost,
  SocialPlatform,
  sanitizeDatabaseText,
} from '@sio/shared';
import { AgentReachActionEnvelope, AgentReachRawItem } from './agentReachTypes';

const HASHTAG_RE = /#([\p{L}\p{N}_]{2,40})/gu;
const REDDIT_TRUNCATION_STUB_RE = /^\s*\[\+\d+ more (?:replies|top-level comments)\]\s*$/i;

function extractHashtags(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(HASHTAG_RE)) {
    const tag = `#${match[1].toLowerCase()}`;
    if (!seen.has(tag)) seen.add(tag);
    if (seen.size >= 20) break;
  }
  return Array.from(seen);
}

function finiteCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  }
  if (typeof value === 'string' && value.trim()) {
    const cleaned = value.trim().replace(/,/g, '');
    const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i);
    if (!match) return undefined;
    const base = Number(match[1]);
    if (!Number.isFinite(base)) return undefined;
    const suffix = (match[2] || '').toUpperCase();
    const mult = suffix === 'B' ? 1_000_000_000 : suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1;
    const computed = Math.floor(base * mult);
    return Number.isFinite(computed) && computed >= 0 ? computed : undefined;
  }
  return undefined;
}

function parseDateSafe(value: unknown, fallback = new Date()): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    const d = new Date(ms);
    if (Number.isFinite(d.getTime())) return d;
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value.trim());
    if (Number.isFinite(asNum) && asNum > 0) {
      return parseDateSafe(asNum, fallback);
    }
    const parsed = new Date(value.trim());
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return fallback;
}

function stableShortHash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 12);
}

function safeRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringVal(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function buildProvenance(params: {
  platform: SocialPlatform;
  action: string;
  backend?: string | null;
  fetchedAt: string;
  commentsStatus: 'COLLECTED' | 'PARTIAL' | 'UNSUPPORTED' | 'UNAVAILABLE' | 'NONE';
  commentsNote?: string;
}): NormalizedDiscoveredPost['provenance'] {
  return {
    connector: `agent_reach:${params.platform.toLowerCase()}`,
    accessMode: 'agent_reach',
    fetchedAt: params.fetchedAt,
    apiEndpoint: `agent-reach:${params.platform.toLowerCase()}:${params.action}`,
    sourceProvider: 'agent_reach',
    backend: params.backend || 'opencli',
    commentsStatus: params.commentsStatus,
    commentsNote: params.commentsNote,
  };
}

export function adaptRedditPostItems(
  envelope: AgentReachActionEnvelope,
  action: 'search' | 'subreddit'
): NormalizedDiscoveredPost[] {
  const fetchedAt = new Date().toISOString();
  const posts: NormalizedDiscoveredPost[] = [];

  for (const item of envelope.items) {
    const raw = safeRecord(item.raw);
    const title = sanitizeDatabaseText(stringVal(item.title || raw.title));
    const selftext = sanitizeDatabaseText(stringVal(raw.selftext || item.text));
    const postUrl = stringVal(item.url || raw.url);
    const rawId = stringVal(raw.id);
    const urlIdMatch = postUrl.match(/\/comments\/([a-z0-9]+)/i);
    const externalId = rawId || urlIdMatch?.[1] || `reddit-${stableShortHash(postUrl || title)}`;
    const text = selftext || title;
    if (!text || !postUrl) continue;

    const likes = finiteCount(raw.score ?? raw.upvotes);
    const commentCount = finiteCount(raw.comments);
    const publishedAt = parseDateSafe(item.published_at || raw.created_utc);
    const subreddit = sanitizeDatabaseText(stringVal(raw.subreddit)) || undefined;
    const author = sanitizeDatabaseText(stringVal(item.author || raw.author)) || undefined;

    posts.push({
      externalId,
      platform: 'REDDIT',
      postUrl,
      title: title || undefined,
      text,
      communityOrChannel: subreddit,
      hashtags: extractHashtags(`${title} ${text}`),
      publishedAt,
      topicMetadata: {
        author,
        subreddit,
        postHint: stringVal(raw.post_hint) || undefined,
        agentReachAction: action,
      },
      engagement: {
        likes,
        comments: commentCount,
      },
      comments: [],
      provenance: buildProvenance({
        platform: 'REDDIT',
        action,
        backend: envelope.backend,
        fetchedAt,
        commentsStatus: 'NONE',
      }),
    });
  }

  return posts;
}

export function attachRedditReadComments(
  post: NormalizedDiscoveredPost,
  readEnvelope: AgentReachActionEnvelope
): NormalizedDiscoveredPost {
  const item = readEnvelope.items[0];
  if (!item) return post;

  const raw = safeRecord(item.raw);
  const postRaw = safeRecord(raw.post ?? raw);
  const rawComments = Array.isArray(raw.comments) ? raw.comments : [];
  const fetchedAt = new Date().toISOString();

  const comments: NormalizedComment[] = [];
  rawComments.forEach((entry, idx) => {
    const row = safeRecord(entry);
    const rowType = stringVal(row.type);
    if (rowType.toUpperCase() === 'POST') return;
    const author = sanitizeDatabaseText(stringVal(row.author));
    const text = sanitizeDatabaseText(stringVal(row.text || row.body));
    if (!text) return;
    if (!author && REDDIT_TRUNCATION_STUB_RE.test(text)) return;

    const likeCount = finiteCount(row.score);
    comments.push({
      externalId: `${post.externalId}-c-${idx}-${stableShortHash(`${author}:${text}`)}`,
      text,
      publishedAt: parseDateSafe(row.created_utc, post.publishedAt),
      likeCount,
      metadata: {
        author: author || undefined,
        username: author || undefined,
        depth: rowType || undefined,
        source: 'agent_reach_reddit_read',
      },
    });
  });

  const bodyFromRead = sanitizeDatabaseText(stringVal(postRaw.text));
  const commentsStatus: 'PARTIAL' | 'NONE' = comments.length > 0 ? 'PARTIAL' : 'NONE';
  return {
    ...post,
    text: bodyFromRead && bodyFromRead.length > post.text.length ? bodyFromRead : post.text,
    engagement: {
      ...post.engagement,
      likes: post.engagement.likes ?? finiteCount(postRaw.score),
      comments: post.engagement.comments ?? comments.length,
    },
    comments,
    provenance: buildProvenance({
      platform: 'REDDIT',
      action: 'read',
      backend: readEnvelope.backend,
      fetchedAt,
      commentsStatus,
      commentsNote:
        comments.length > 0
          ? 'Partial Reddit top-comment tree extracted via `agent-reach reddit read`.'
          : 'No readable comments returned for this Reddit post.',
    }),
  };
}

export function adaptTwitterTweetItems(
  envelope: AgentReachActionEnvelope,
  action: 'search' | 'tweets'
): NormalizedDiscoveredPost[] {
  const fetchedAt = new Date().toISOString();
  const posts: NormalizedDiscoveredPost[] = [];

  for (const item of envelope.items) {
    const raw = safeRecord(item.raw);
    const text = sanitizeDatabaseText(stringVal(item.text || raw.text));
    const authorHandle = sanitizeDatabaseText(stringVal(item.author || raw.author)).replace(/^@/, '');
    const tweetId = stringVal(raw.id);
    const postUrl =
      stringVal(item.url || raw.url) ||
      (authorHandle && tweetId ? `https://x.com/${authorHandle}/status/${tweetId}` : '');
    const externalId = tweetId || `x-${stableShortHash(postUrl || text)}`;
    if (!text || !postUrl) continue;

    posts.push({
      externalId,
      platform: 'X',
      postUrl,
      text,
      communityOrChannel: authorHandle ? `@${authorHandle}` : undefined,
      hashtags: extractHashtags(text),
      publishedAt: parseDateSafe(item.published_at || raw.created_at),
      topicMetadata: {
        author: authorHandle || undefined,
        displayName: sanitizeDatabaseText(stringVal(raw.name)) || undefined,
        isRetweet: Boolean(raw.is_retweet),
        agentReachAction: action,
      },
      engagement: {
        likes: finiteCount(raw.likes),
        shares: finiteCount(raw.retweets),
        comments: finiteCount(raw.replies),
        views: finiteCount(raw.views),
      },
      comments: [],
      provenance: buildProvenance({
        platform: 'X',
        action,
        backend: envelope.backend,
        fetchedAt,
        commentsStatus: 'NONE',
      }),
    });
  }

  return posts;
}

export function attachTwitterThreadReplies(
  post: NormalizedDiscoveredPost,
  threadEnvelope: AgentReachActionEnvelope
): NormalizedDiscoveredPost {
  const fetchedAt = new Date().toISOString();
  const comments: NormalizedComment[] = [];

  for (const item of threadEnvelope.items) {
    const raw = safeRecord(item.raw);
    const id = stringVal(raw.id);
    if (id && id === post.externalId) continue;

    const text = sanitizeDatabaseText(stringVal(item.text || raw.text));
    if (!text) continue;

    const author = sanitizeDatabaseText(stringVal(item.author || raw.author)).replace(/^@/, '');
    const url = stringVal(item.url || raw.url) || (author && id ? `https://x.com/${author}/status/${id}` : '');
    comments.push({
      externalId: id || `${post.externalId}-reply-${stableShortHash(`${author}:${text}`)}`,
      text,
      publishedAt: parseDateSafe(item.published_at || raw.created_at, post.publishedAt),
      likeCount: finiteCount(raw.likes),
      metadata: {
        author: author || undefined,
        username: author || undefined,
        profileUrl: author ? `https://x.com/${author}` : undefined,
        commentPermalink: url || undefined,
        bio: sanitizeDatabaseText(stringVal(raw.bio)) || undefined,
        inReplyTo: stringVal(raw.in_reply_to) || undefined,
        source: 'agent_reach_twitter_thread',
      },
    });
  }

  const commentsStatus: 'PARTIAL' | 'NONE' = comments.length > 0 ? 'PARTIAL' : 'NONE';
  return {
    ...post,
    engagement: {
      ...post.engagement,
      comments: post.engagement.comments ?? comments.length,
    },
    comments,
    provenance: buildProvenance({
      platform: 'X',
      action: 'thread',
      backend: threadEnvelope.backend,
      fetchedAt,
      commentsStatus,
      commentsNote:
        comments.length > 0
          ? 'Partial tweet replies captured via `agent-reach twitter thread` (experimental).'
          : 'No replies returned by `agent-reach twitter thread`.',
    }),
  };
}

export function adaptInstagramUserPosts(
  username: string,
  envelope: AgentReachActionEnvelope
): NormalizedDiscoveredPost[] {
  const cleanHandle = username.replace(/^@/, '').trim();
  const fetchedAt = new Date().toISOString();
  const posts: NormalizedDiscoveredPost[] = [];

  envelope.items.forEach((item: AgentReachRawItem, idx: number) => {
    const raw = safeRecord(item.raw);
    const caption = sanitizeDatabaseText(stringVal(item.text || raw.caption));
    const mediaType = stringVal(raw.type) || 'post';
    const rawDate = stringVal(item.published_at || raw.date);
    const postUrl = stringVal(item.url || raw.url) || `https://www.instagram.com/${cleanHandle}/`;
    const indexVal = stringVal(raw.index || idx + 1);
    const text = caption || `Instagram ${mediaType} post #${indexVal} by @${cleanHandle}`;
    const externalId = `ig-${cleanHandle.toLowerCase()}-${stableShortHash(`${rawDate}:${mediaType}:${caption}:${indexVal}`)}`;

    posts.push({
      externalId,
      platform: 'INSTAGRAM',
      postUrl,
      text,
      communityOrChannel: `@${cleanHandle}`,
      hashtags: extractHashtags(text),
      publishedAt: parseDateSafe(rawDate, new Date()),
      topicMetadata: {
        author: cleanHandle,
        mediaType,
        captionTruncatedAt100ByOpenCli: caption.length >= 100,
        agentReachAction: 'posts',
      },
      engagement: {
        likes: finiteCount(raw.likes),
        comments: finiteCount(raw.comments),
      },
      comments: [],
      provenance: buildProvenance({
        platform: 'INSTAGRAM',
        action: 'posts',
        backend: envelope.backend,
        fetchedAt,
        commentsStatus: 'UNSUPPORTED',
        commentsNote:
          'Agent Reach v1.6.1 does not expose Instagram comment extraction; only profile-level post captions and counts are returned.',
      }),
    });
  });

  return posts;
}

export function extractInstagramSearchUsernames(envelope: AgentReachActionEnvelope): string[] {
  const seen = new Set<string>();
  for (const item of envelope.items) {
    const raw = safeRecord(item.raw);
    const handle = sanitizeDatabaseText(stringVal(raw.username || item.author || item.title))
      .replace(/^@/, '')
      .trim();
    if (handle && !seen.has(handle.toLowerCase())) {
      seen.add(handle);
    }
  }
  return Array.from(seen);
}

export function adaptLinkedInJobs(
  envelope: AgentReachActionEnvelope,
  detailByUrl: Map<string, AgentReachRawItem> = new Map()
): NormalizedDiscoveredPost[] {
  const fetchedAt = new Date().toISOString();
  const posts: NormalizedDiscoveredPost[] = [];

  for (const item of envelope.items) {
    const raw = safeRecord(item.raw);
    const url = stringVal(item.url || raw.url);
    const detailItem = url ? detailByUrl.get(url) : undefined;
    const detailRaw = safeRecord(detailItem?.raw);

    const jobTitle = sanitizeDatabaseText(stringVal(detailRaw.title || item.title || raw.title));
    const company = sanitizeDatabaseText(stringVal(detailRaw.company || raw.company || item.author));
    const location = sanitizeDatabaseText(stringVal(detailRaw.location || raw.location));
    const listed = sanitizeDatabaseText(stringVal(detailRaw.listed || raw.listed || item.published_at));
    const salary = sanitizeDatabaseText(stringVal(raw.salary));
    const workplaceType = sanitizeDatabaseText(stringVal(detailRaw.workplace_type));
    const jobType = sanitizeDatabaseText(stringVal(detailRaw.job_type));
    const description = sanitizeDatabaseText(stringVal(detailRaw.description || raw.description || item.text));
    const applyUrl = stringVal(detailRaw.apply_url || raw.apply_url);

    if (!jobTitle || !url) continue;

    const jobIdMatch = url.match(/\/jobs\/view\/(?:[^/]+-)?(\d+)/i);
    const externalId = jobIdMatch?.[1]
      ? `li-job-${jobIdMatch[1]}`
      : `li-job-${stableShortHash(url)}`;

    const summaryLines = [
      company ? `Company: ${company}` : '',
      location ? `Location: ${location}` : '',
      workplaceType ? `Workplace: ${workplaceType}` : '',
      jobType ? `Type: ${jobType}` : '',
      salary ? `Salary: ${salary}` : '',
      listed ? `Listed: ${listed}` : '',
      applyUrl ? `Apply URL: ${applyUrl}` : '',
      description ? `\n${description}` : '',
    ].filter(Boolean);

    const text = summaryLines.join(' · ').trim() || jobTitle;

    posts.push({
      externalId,
      platform: 'LINKEDIN',
      postUrl: url,
      title: company ? `${jobTitle} — ${company}` : jobTitle,
      text,
      communityOrChannel: company || 'LinkedIn Jobs',
      hashtags: extractHashtags(`${jobTitle} ${description}`),
      publishedAt: new Date(),
      topicMetadata: {
        entityType: 'linkedin_job',
        company: company || undefined,
        location: location || undefined,
        salary: salary || undefined,
        workplaceType: workplaceType || undefined,
        jobType: jobType || undefined,
        listed: listed || undefined,
        applyUrl: applyUrl || undefined,
        agentReachAction: detailItem ? 'jobs+read' : 'jobs',
      },
      engagement: {},
      comments: [],
      provenance: buildProvenance({
        platform: 'LINKEDIN',
        action: detailItem ? 'read' : 'jobs',
        backend: envelope.backend,
        fetchedAt,
        commentsStatus: 'UNSUPPORTED',
        commentsNote:
          'Agent Reach v1.6.1 supports LinkedIn job listings only; social feed posts and comments are unsupported.',
      }),
    });
  }

  return posts;
}
