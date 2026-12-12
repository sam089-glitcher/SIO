import { execSync, spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { normaliseUniversalQuery } from '@sio/shared';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') return reject(new Error('No port'));
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

describe('Universal Social Search Engine — Orchestrator, Filters, AI & Persistence (Mocked External Platform HTTP Fixtures)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const pgDataDir = path.join(rootDir, 'prisma', 'test-pgdata-search-' + Date.now());
  const originalFetch = globalThis.fetch;

  let embeddedPg: EmbeddedPostgres | null = null;
  let aiProc: ChildProcess | null = null;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let prisma: typeof import('../src/db/prisma').prisma;
  let resetExaCooldown: () => void;

  let tokenOrgA = '';
  let tokenOrgB = '';
  let savedOrgASearchId = '';

  // Mutable fixture behavior controlled per test case (labeled mocked external provider HTTP responses)
  type MockMode = 'normal' | 'hashtag' | 'reddit_down' | 'empty' | 'duplicates';
  let mockBehavior: MockMode = 'normal';

  function installMockedSocialHttpFetch() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      // Always forward local FastAPI AI service requests to the real loopback server
      if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
        return originalFetch(input, init);
      }

      // 1. Mocked Pullpush Reddit API (submissions & comments)
      if (url.startsWith('https://api.pullpush.io/reddit/search/submission/')) {
        if (mockBehavior === 'reddit_down') {
          return new Response('Upstream error', { status: 500 });
        }
        if (mockBehavior === 'empty') {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (mockBehavior === 'hashtag') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'rd-dep-1',
                  title: 'Coping with #depression and work burnout lately',
                  selftext:
                    'Feeling exhausted trying to juggle rent and therapy waitlist delays. How do others manage #depression during job searches?',
                  author: 'care_seeker_1',
                  subreddit: 'mentalhealth',
                  created_utc: 1765000000,
                  score: 42,
                  num_comments: 9,
                  permalink: '/r/mentalhealth/comments/rd-dep-1/coping_with_depression/',
                },
                {
                  id: 'rd-dep-2',
                  title: 'Peer support group update #depression #mentalhealth',
                  selftext:
                    'Grateful our community counselor shared free resources and crisis hotline contacts this week.',
                  author: 'counselor_notes',
                  subreddit: 'depression_help',
                  created_utc: 1765100000,
                  score: 18,
                  num_comments: 4,
                  permalink: '/r/depression_help/comments/rd-dep-2/peer_support/',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (mockBehavior === 'duplicates') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'dup-1',
                  title: 'AI automation impact on hiring',
                  selftext:
                    'Many support teams worry AI automation is reducing junior entry-level roles across software engineering.',
                  author: 'tech_worker_1',
                  subreddit: 'jobs',
                  created_utc: 1765200000,
                  score: 30,
                  num_comments: 5,
                  permalink: '/r/jobs/comments/dup-1/ai_automation_impact/',
                },
                {
                  id: 'dup-1b',
                  title: 'AI automation impact on hiring',
                  selftext:
                    'Many support teams worry AI automation is reducing junior entry-level roles across software engineering.',
                  author: 'tech_worker_1',
                  subreddit: 'jobs',
                  created_utc: 1765200100,
                  score: 30,
                  num_comments: 5,
                  // Duplicate canonical URL via trailing utm_source param
                  permalink: '/r/jobs/comments/dup-1/ai_automation_impact/?utm_source=share',
                },
                {
                  id: 'dup-2',
                  title: 'AI automation impact on hiring mirror',
                  selftext:
                    'Many support teams worry AI automation is reducing junior entry-level roles across software engineering.',
                  author: 'tech_worker_2',
                  subreddit: 'career',
                  created_utc: 1765200200,
                  score: 11,
                  num_comments: 2,
                  permalink: '/r/career/comments/dup-2/ai_automation_mirror/',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // normal keyword ('unemployment')
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'rd-unemp-1',
                title: 'Months of unemployment after factory layoff',
                selftext:
                  'Why do state unemployment insurance claims take six weeks to verify? I urgently need advice on paying utility bills.',
                author: 'laid_off_worker',
                subreddit: 'unemployment',
                created_utc: 1765300000,
                score: 55,
                num_comments: 14,
                permalink: '/r/unemployment/comments/rd-unemp-1/months_of_unemployment/',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://api.pullpush.io/reddit/search/comment/')) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // 2. Mocked LinkedIn Public Guest Jobs Endpoint
      if (url.startsWith('https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search')) {
        if (mockBehavior === 'empty' || mockBehavior === 'hashtag') {
          return new Response('<ul></ul>', { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        const kw = mockBehavior === 'duplicates' ? 'AI automation' : 'unemployment';
        const html = `<ul><li><div class="base-search-card" data-entity-urn="urn:li:jobPosting:99001122">
          <a href="https://www.linkedin.com/jobs/view/99001122?trk=public_jobs">link</a>
          <h3 class="base-search-card__title">Policy Analyst — ${kw} & Workforce Programs</h3>
          <h4 class="base-search-card__subtitle">Civic Labor Institute</h4>
          <span class="job-search-card__location">Chicago, IL</span>
          <time datetime="2026-10-01"></time>
        </div></li></ul>`;
        return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }

      // 3. Mocked Exa Free Hosted MCP Endpoint
      if (url === 'https://mcp.exa.ai/mcp') {
        const bodyObj = init?.body ? JSON.parse(String(init.body)) : {};
        const rpcQuery = String(bodyObj?.params?.arguments?.query || '');

        if (mockBehavior === 'empty') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '' }] } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        // Simulate unauthenticated X/Twitter returning rate-limit or unavailable when not mocked,
        // except in 'hashtag' multi-platform test where Exa indexes public LinkedIn & X discussions
        if (rpcQuery.includes('x.com')) {
          if (mockBehavior === 'hashtag') {
            const xText = `Title: Why #depression stigma stops workers from using EAP benefits
URL: https://x.com/public_policy_org/status/1888111222
Published: 2026-10-05T12:00:00Z
Author: @public_policy_org
Text: Employers need confidential counseling access. #depression #mentalhealth`;
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                result: { content: [{ type: 'text', text: xText }] },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('Rate limited', { status: 429 });
        }

        if (rpcQuery.includes('linkedin.com') && mockBehavior === 'hashtag') {
          const liText = `Title: Workplace Mental Health & #depression Support Roundtable
URL: https://www.linkedin.com/posts/civic-health_mentalhealth-depression-activity-12345
Published: 2026-10-06T09:00:00Z
Author: Civic Health Network
Text: Survey highlights barriers employees face requesting leave for #depression and burnout.`;
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { content: [{ type: 'text', text: liText }] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        // Instagram left intentionally unindexed to test honest unauthenticated unavailability
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '' }] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not found in mocked external provider fixture', { status: 404 });
    }) as typeof fetch;
  }

  beforeAll(async () => {
    const pgPort = await getFreePort();
    const aiPort = await getFreePort();

    embeddedPg = new EmbeddedPostgres({
      databaseDir: pgDataDir,
      user: 'sio_search_test',
      password: 'sio_search_password',
      port: pgPort,
      persistent: false,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
    });
    await embeddedPg.initialise();
    await embeddedPg.start();
    await embeddedPg.createDatabase('sio_search_test_db');

    const dbUrl = `postgresql://sio_search_test:sio_search_password@127.0.0.1:${pgPort}/sio_search_test_db?schema=public`;
    process.env.DATABASE_URL = dbUrl;
    process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiPort}`;
    process.env.AI_SERVICE_API_KEY = 'test-search-ai-key';
    process.env.JWT_SECRET = 'test-jwt-secret-key-32-characters-long';
    process.env.ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    // Ensure paid keys are unset so no-auth defaults are tested deterministically
    delete process.env.EXA_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.SERPER_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.X_BEARER_TOKEN;
    delete process.env.INSTAGRAM_ACCESS_TOKEN;

    execSync('npx prisma db push --schema=prisma/schema.prisma --skip-generate', {
      cwd: rootDir,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });

    execSync('npx tsx prisma/seed.ts', {
      cwd: rootDir,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });

    const pythonExe = path.join(rootDir, 'ai-service', '.venv', 'Scripts', 'python.exe');
    const pyBin = fs.existsSync(pythonExe) ? pythonExe : 'python';
    aiProc = spawn(
      pyBin,
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(aiPort)],
      {
        cwd: path.join(rootDir, 'ai-service'),
        env: { ...process.env, AI_SERVICE_API_KEY: 'test-search-ai-key' },
        stdio: 'pipe',
      }
    );

    let aiReady = false;
    for (let i = 0; i < 120; i++) {
      try {
        const res = await originalFetch(`http://127.0.0.1:${aiPort}/health`);
        if (res.ok) {
          aiReady = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!aiReady) {
      throw new Error(`AI service failed to start on port ${aiPort}`);
    }

    const appMod = await import('../src/app');
    const dbMod = await import('../src/db/prisma');
    const webMod = await import('../src/services/search/webSearchProviders');
    prisma = dbMod.prisma;
    app = appMod.createApp();
    resetExaCooldown = webMod.resetExaFreeMcpCooldownForTests;

    const regA = await request(app).post('/api/auth/register').send({
      fullName: 'Search Org Alpha',
      organisationName: 'Search Alpha Org',
      email: 'search-alpha@example.org',
      password: 'Password123!',
    });
    tokenOrgA = regA.body.token;

    const regB = await request(app).post('/api/auth/register').send({
      fullName: 'Search Org Beta',
      organisationName: 'Search Beta Org',
      email: 'search-beta@example.org',
      password: 'Password123!',
    });
    tokenOrgB = regB.body.token;

    installMockedSocialHttpFetch();
  });

  afterEach(() => {
    resetExaCooldown?.();
    mockBehavior = 'normal';
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    if (aiProc) aiProc.kill();
    if (prisma) await prisma.$disconnect();
    if (embeddedPg) await embeddedPg.stop();
    if (fs.existsSync(pgDataDir)) {
      fs.rmSync(pgDataDir, { recursive: true, force: true });
    }
  });

  it('1. Normalizes keywords and hashtags cleanly without mutating user meaning', () => {
    const kw = normaliseUniversalQuery('  AI   Automation  ');
    expect(kw.normalized).toBe('ai automation');
    expect(kw.isHashtagQuery).toBe(false);
    expect(kw.keywords).toEqual(['ai', 'automation']);

    const tag = normaliseUniversalQuery('#Depression #MentalHealth support');
    expect(tag.isHashtagQuery).toBe(true);
    expect(tag.hashtags).toEqual(['#depression', '#mentalhealth']);
    expect(tag.keywords).toContain('depression');
  });

  it('2. Rejects invalid empty or control-character search queries with 400', async () => {
    const emptyRes = await request(app).post('/api/search/universal').send({ query: '   ' });
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.error.code).toBe('VALIDATION_ERROR');

    const ctrlRes = await request(app)
      .post('/api/search/universal')
      .send({ query: 'bad\u0007query' });
    expect(ctrlRes.status).toBe(400);
  });

  it('3. Searches unauthenticated normal keyword ("unemployment") with real AI analysis', async () => {
    mockBehavior = 'normal';
    const res = await request(app)
      .post('/api/search/universal')
      .send({
        query: 'unemployment',
        mode: 'QUICK',
        platforms: ['REDDIT', 'LINKEDIN'],
      });

    expect(res.status).toBe(200);
    expect(res.body.search.rawQuery).toBe('unemployment');
    expect(res.body.search.totalResults).toBe(2);
    expect(res.body.search.uniqueAuthors).toBe(2);
    expect(res.body.search.authorsObservedCount).toBe(2);
    expect(res.body.insightsReport.aiProvider).toBeTruthy();
    expect(res.body.insightsReport.frequentlyAskedQuestions.length).toBeGreaterThan(0);
    expect(res.body.insightsReport.methodologyNote).toContain(
      'not the number of distinct individuals'
    );
  });

  it('4. Searches hashtag ("#depression") across all four platforms and reports Instagram unavailability honestly', async () => {
    mockBehavior = 'hashtag';
    const res = await request(app)
      .post('/api/search/universal')
      .send({
        query: '#depression',
        mode: 'DEEP',
        platforms: ['REDDIT', 'LINKEDIN', 'X', 'INSTAGRAM'],
      });

    expect(res.status).toBe(200);
    expect(res.body.search.status).toBe('PARTIAL');
    expect(res.body.search.totalResults).toBe(4); // 2 Reddit + 1 LinkedIn + 1 X + 0 Instagram

    const reportsByPlatform = new Map<string, Record<string, unknown>>(
      res.body.platformReports.map((r: Record<string, unknown>) => [String(r.platform), r])
    );
    expect(reportsByPlatform.get('REDDIT')?.resultCount).toBe(2);
    expect(reportsByPlatform.get('LINKEDIN')?.resultCount).toBe(1);
    expect(reportsByPlatform.get('X')?.resultCount).toBe(1);
    expect(reportsByPlatform.get('INSTAGRAM')?.resultCount).toBe(0);
    expect(reportsByPlatform.get('INSTAGRAM')?.availability).toBe('UNAVAILABLE_WITHOUT_AUTH');
    expect(res.body.insightsReport.crossPlatformInsights.length).toBe(3);

    // Filter stored results by platform + hashtag
    const filtered = await request(app).get(
      `/api/search/${res.body.search.id}/results?platform=REDDIT&hashtag=depression`
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.items.length).toBe(2);
  });

  it('5. Isolates partial platform failures when one provider returns an upstream error', async () => {
    mockBehavior = 'reddit_down';
    const res = await request(app)
      .post('/api/search/universal')
      .send({
        query: 'unemployment',
        mode: 'QUICK',
        platforms: ['REDDIT', 'LINKEDIN'],
      });

    expect(res.status).toBe(200);
    expect(res.body.search.status).toBe('PARTIAL');
    expect(res.body.search.totalResults).toBe(1);
    const redditReport = res.body.platformReports.find(
      (r: { platform: string }) => r.platform === 'REDDIT'
    );
    expect(redditReport.availability).toBe('ERROR');
    expect(redditReport.resultCount).toBe(0);
  });

  it('6. Handles empty results honestly without fabricating fake posts', async () => {
    mockBehavior = 'empty';
    const res = await request(app)
      .post('/api/search/universal')
      .send({
        query: 'nonexistent_topic_xyz123',
        mode: 'QUICK',
        platforms: ['REDDIT', 'LINKEDIN'],
      });

    expect(res.status).toBe(200);
    expect(res.body.search.totalResults).toBe(0);
    expect(res.body.search.uniqueAuthors).toBeNull();
    expect(res.body.results).toEqual([]);
    expect(res.body.insightsReport.totalPosts).toBe(0);
  });

  it('7. Collapses exact canonical URL duplicates and flags near-identical content', async () => {
    mockBehavior = 'duplicates';
    const res = await request(app)
      .post('/api/search/universal')
      .send({
        query: 'AI automation',
        mode: 'QUICK',
        platforms: ['REDDIT'],
      });

    expect(res.status).toBe(200);
    // dup-1 and dup-1b share the exact canonical URL -> 1b dropped before storage;
    // dup-2 has identical body hash -> stored with isDuplicate=true
    expect(res.body.search.totalResults).toBe(2);

    const hiddenDups = await request(app).get(
      `/api/search/${res.body.search.id}/results?hideDuplicates=true`
    );
    expect(hiddenDups.status).toBe(200);
    expect(hiddenDups.body.items.length).toBe(1);
  });

  it('8. Computes TREND baseline comparison honestly across sequential runs and enforces tenant isolation', async () => {
    mockBehavior = 'normal';
    const run1 = await request(app)
      .post('/api/search/universal')
      .set('Authorization', `Bearer ${tokenOrgA}`)
      .send({
        query: 'unemployment',
        mode: 'TREND',
        platforms: ['REDDIT', 'LINKEDIN'],
      });

    expect(run1.status).toBe(200);
    savedOrgASearchId = run1.body.search.id;
    expect(run1.body.insightsReport.trendSummary.hasHistoricalBaseline).toBe(false);

    const run2 = await request(app)
      .post('/api/search/universal')
      .set('Authorization', `Bearer ${tokenOrgA}`)
      .send({
        query: 'unemployment',
        mode: 'TREND',
        platforms: ['REDDIT', 'LINKEDIN'],
      });

    expect(run2.status).toBe(200);
    expect(run2.body.insightsReport.trendSummary.hasHistoricalBaseline).toBe(true);
    expect(run2.body.insightsReport.trendSummary.previousRunCount).toBeGreaterThanOrEqual(1);

    // Org A sees history
    const histRes = await request(app)
      .get('/api/search/history')
      .set('Authorization', `Bearer ${tokenOrgA}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.searches.some((s: { id: string }) => s.id === savedOrgASearchId)).toBe(true);

    // Org B cannot read Org A's private search run
    const isolatedRes = await request(app)
      .get(`/api/search/${savedOrgASearchId}`)
      .set('Authorization', `Bearer ${tokenOrgB}`);
    expect(isolatedRes.status).toBe(404);
  });

  it('9. Reports provider capability disclosures accurately via /api/search/providers/status', async () => {
    const res = await request(app).get('/api/search/providers/status');
    expect(res.status).toBe(200);
    expect(res.body.providers).toHaveLength(4);
    const ig = res.body.providers.find((p: { platform: string }) => p.platform === 'INSTAGRAM');
    expect(ig.unauthenticatedDirectAvailable).toBe(false);
    expect(ig.configuredOrDirectReady).toBe(false);
  });
});
