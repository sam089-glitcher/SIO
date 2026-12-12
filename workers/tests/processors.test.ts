import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  BrowserSessionManager,
  computeContentHash,
  deriveConnectionStatus,
  getAllBrowserConnectors,
  getBrowserConnector,
  safeErrorForDatabase,
  sanitizeDatabaseText,
} from '@sio/shared';
import { canonicalizeInstagramPostUrl, extractInstagramCommentsFromPayload, instagramProfileUrl, normalizeInstagramPostDetail, parseInstagramCount, parseInstagramResponsePayload } from '../../shared/src/connectors/instagram.browser.connector';
import { finiteEngagementCount } from '../../shared/src/persistence';

describe('SIO Workers, Browser Session Manager & Connector Registry Tests', () => {
  it('computes deterministic normalized content hashes for deduplication', () => {
    const h1 = computeContentHash('Hello World! Check https://example.com/abc   now');
    const h2 = computeContentHash('  hello world! check   now ');
    expect(h1).toBe(h2);
  });

  it('keeps Unicode content intact while removing PostgreSQL-invalid NUL and malformed UTF-16', () => {
    expect(sanitizeDatabaseText('caption 💯\u0000 café\ud800')).toBe('caption 💯 café�');
    expect(safeErrorForDatabase(new Error('failed → 💯\u0000'))).toBe('failed ? ??');
  });

  it('normalizes visible Instagram detail fields and comment metadata', () => {
    const post = normalizeInstagramPostDetail({
      url: 'https://www.instagram.com/p/ABC123/',
      caption: 'Full caption 💯 #HealthInfo', author: 'public_account',
      publishedAt: '2025-01-02T03:04:05.000Z', likes: 12, commentCount: 1,
      comments: [{ author: 'visitor', text: 'Where can I find the service link?', publishedAt: '2025-01-03T03:04:05.000Z', likeCount: 2, url: 'https://www.instagram.com/p/ABC123/c/55/' }],
    }, new Date('2025-01-04T00:00:00.000Z'));
    expect(post?.text).toBe('Full caption 💯 #HealthInfo');
    expect(post?.hashtags).toContain('#healthinfo');
    expect(post?.externalId).toBe('ABC123');
    expect(post?.engagement).toEqual({ likes: 12, comments: 1 });
    expect(post?.comments[0].externalId).toBe('55');
    expect(post?.comments[0].metadata?.author).toBe('visitor');
    expect(post?.comments[0].metadata?.username).toBe('visitor');
    expect(post?.comments[0].metadata?.profileUrl).toBe('https://www.instagram.com/visitor/');
    expect(instagramProfileUrl('@visitor.name')).toBe('https://www.instagram.com/visitor.name/');
    expect(instagramProfileUrl('not/a/profile')).toBeUndefined();
  });

  it('rejects malformed Instagram metrics and never passes NaN counts into persistence', () => {
    expect(parseInstagramCount('.')).toBeUndefined();
    expect(parseInstagramCount('1,516')).toBe(1516);
    expect(parseInstagramCount('1.5K')).toBe(1500);
    expect(finiteEngagementCount(Number.NaN, 3)).toBe(3);
    expect(finiteEngagementCount(Number.POSITIVE_INFINITY)).toBe(0);
    const post = normalizeInstagramPostDetail({
      url: 'https://www.instagram.com/p/ABC123/', caption: 'Caption',
      likes: Number.NaN, commentCount: Number.NaN, comments: [],
    });
    expect(post?.engagement).toEqual({});
  });

  it('rejects numeric counters and comment permalinks as posts while retaining real JSON comments', () => {
    expect(canonicalizeInstagramPostUrl('https://www.instagram.com/p/DgaTC-RMI5L/c/18020029110000836/')).toBeNull();
    expect(canonicalizeInstagramPostUrl('https://www.instagram.com/reel/ABC123/?utm_source=x')).toBe('https://www.instagram.com/reel/ABC123/');
    const comments = extractInstagramCommentsFromPayload({ comments: [
      { pk: 'real-1', text: 'Where can I get more details?', created_at: 1700000000, owner: { username: 'public_user', full_name: 'Public User' } },
      { pk: 'counter', text: '1,516', created_at: 1700000000, owner: { username: 'public_user' } },
      { pk: 'ui', text: 'View replies', created_at: 1700000000, owner: { username: 'public_user' } },
    ] });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ externalId: 'real-1', author: 'public_user', username: 'public_user', displayName: 'Public User', text: 'Where can I get more details?' });
    expect(parseInstagramResponsePayload('for (;;);{"comments":[{"text":"ok"}]}')).toEqual({ comments: [{ text: 'ok' }] });
    expect(parseInstagramResponsePayload('{invalid')).toBeNull();
  });

  it('registers all four independent browser-session connectors', () => {
    const all = getAllBrowserConnectors();
    expect(all).toHaveLength(4);

    const instagram = getBrowserConnector('INSTAGRAM');
    const linkedin = getBrowserConnector('LINKEDIN');
    const x = getBrowserConnector('X');
    const reddit = getBrowserConnector('REDDIT');

    for (const c of [instagram, linkedin, x, reddit]) {
      expect(c.kind).toBe('browser_session');
      expect(c.officialUrl).toMatch(/^https:\/\//);
      expect(c.loginUrl).toMatch(/^https:\/\//);
    }
  });

  it('encrypts browser storageState on disk and never writes plaintext cookies', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sio-profile-test-'));
    try {
      const mgr = new BrowserSessionManager({
        profileRoot: tmpRoot,
        encryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      });
      const sampleState = {
        cookies: [
          {
            name: 'sessionid',
            value: 'sensitive-session-cookie-value',
            domain: '.instagram.com',
            path: '/',
            expires: -1,
            httpOnly: true,
            secure: true,
            sameSite: 'Lax' as const,
          },
        ],
        origins: [],
      };

      mgr.saveEncryptedSessionToDisk('org-123', 'INSTAGRAM', sampleState);
      const diskPath = mgr.getEncryptedProfilePath('org-123', 'INSTAGRAM');
      const rawFile = fs.readFileSync(diskPath, 'utf8');
      expect(rawFile).not.toContain('sensitive-session-cookie-value');

      const restored = mgr.loadEncryptedSessionFromDisk('org-123', 'INSTAGRAM');
      expect(restored?.cookies[0].value).toBe('sensitive-session-cookie-value');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('distinguishes logged-in browser session from verified data collection capability', () => {
    const loggedInUnverified = deriveConnectionStatus({
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      collectionVerified: false,
      collectionStatus: 'RESTRICTED_BY_PLATFORM',
      permissions: ['browser_session'],
      checkedAt: new Date().toISOString(),
    });
    expect(loggedInUnverified).toBe('PENDING_APPROVAL');

    const loggedInAndVerified = deriveConnectionStatus({
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'ACTIVE',
      collectionVerified: true,
      collectionStatus: 'VERIFIED_ACCESSIBLE',
      permissions: ['read_public_discussions'],
      checkedAt: new Date().toISOString(),
    });
    expect(loggedInAndVerified).toBe('CONNECTED');
  });
});
