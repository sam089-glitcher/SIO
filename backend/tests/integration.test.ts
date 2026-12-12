import { execSync, spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptJsonCredentials, decryptJsonCredentials, persistIngestedPosts } from '@sio/shared';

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

describe('Social Intelligence OS — Full PostgreSQL + Backend + AI Integration Suite', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const pgDataDir = path.join(rootDir, 'prisma', 'test-pgdata-' + Date.now());
  let embeddedPg: EmbeddedPostgres | null = null;
  let aiProc: ChildProcess | null = null;
  let app: ReturnType<typeof import('../src/app').createApp>;
  let prisma: typeof import('../src/db/prisma').prisma;

  let tokenA = '';
  let orgAId = '';
  let tokenB = '';
  let taskId = '';
  let contentId = '';
  let reviewId = '';
  let campaignSlug = '';

  beforeAll(async () => {
    const pgPort = await getFreePort();
    const aiPort = await getFreePort();

    embeddedPg = new EmbeddedPostgres({
      databaseDir: pgDataDir,
      user: 'sio_test',
      password: 'sio_test_password',
      port: pgPort,
      persistent: false,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
    });
    await embeddedPg.initialise();
    await embeddedPg.start();
    await embeddedPg.createDatabase('sio_test_db');

    const dbUrl = `postgresql://sio_test:sio_test_password@127.0.0.1:${pgPort}/sio_test_db?schema=public`;
    process.env.DATABASE_URL = dbUrl;
    process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiPort}`;
    process.env.AI_SERVICE_API_KEY = 'test-ai-key';
    process.env.JWT_SECRET = 'test-jwt-secret-key-32-characters-long';
    process.env.ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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

    // Launch real FastAPI AI Service
    const pythonExe = path.join(rootDir, 'ai-service', '.venv', 'Scripts', 'python.exe');
    const pyBin = fs.existsSync(pythonExe) ? pythonExe : 'python';
    aiProc = spawn(
      pyBin,
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(aiPort)],
      {
        cwd: path.join(rootDir, 'ai-service'),
        env: { ...process.env, AI_SERVICE_API_KEY: 'test-ai-key' },
        stdio: 'pipe',
      }
    );

    // Wait up to 30s for AI service /health
    let aiReady = false;
    for (let i = 0; i < 120; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${aiPort}/health`);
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
      throw new Error(`AI service failed to start on port ${aiPort} within 30s`);
    }

    const appMod = await import('../src/app');
    const dbMod = await import('../src/db/prisma');
    prisma = dbMod.prisma;
    app = appMod.createApp();
  });

  afterAll(async () => {
    if (aiProc) {
      aiProc.kill();
    }
    if (prisma) {
      await prisma.$disconnect();
    }
    if (embeddedPg) {
      await embeddedPg.stop();
    }
    if (fs.existsSync(pgDataDir)) {
      fs.rmSync(pgDataDir, { recursive: true, force: true });
    }
  });

  it('encrypts and decrypts platform credentials with AES-256-GCM', () => {
    const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const cipher = encryptJsonCredentials({ accessToken: 'secret-token-123' }, key);
    expect(cipher).not.toContain('secret-token-123');
    const plain = decryptJsonCredentials<{ accessToken: string }>(cipher, key);
    expect(plain.accessToken).toBe('secret-token-123');
  });

  it('registers two separate organisations and enforces auth', async () => {
    const regA = await request(app).post('/api/auth/register').send({
      fullName: 'Alice Admin',
      organisationName: 'Health Org Alpha',
      email: 'alice@alpha.org',
      password: 'Password123!',
    });
    expect(regA.status).toBe(201);
    expect(regA.body.token).toBeTruthy();
    tokenA = regA.body.token;
    orgAId = regA.body.organisation.id;

    const regB = await request(app).post('/api/auth/register').send({
      fullName: 'Bob Admin',
      organisationName: 'Health Org Beta',
      email: 'bob@beta.org',
      password: 'Password123!',
    });
    expect(regB.status).toBe(201);
    tokenB = regB.body.token;

    const loginA = await request(app).post('/api/auth/login').send({
      email: 'alice@alpha.org',
      password: 'Password123!',
    });
    expect(loginA.status).toBe(200);
    expect(loginA.body.user.email).toBe('alice@alpha.org');

    const unauth = await request(app).get('/api/tasks');
    expect(unauth.status).toBe(401);
  });

  it('reports Agent Reach platform capabilities, offline doctor status, and never exposes encrypted sessions', async () => {
    const res = await request(app)
      .get('/api/platforms')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(200);
    expect(res.body.platforms).toHaveLength(4);
    for (const p of res.body.platforms) {
      expect(p.encryptedSessionState).toBeUndefined();
      expect(p.encryptedCredentials).toBeUndefined();
      expect(p.accessMode).toBe('agent_reach');
      expect(Array.isArray(p.capabilities)).toBe(true);
      expect(p.loginStatus).toBe('DISCONNECTED');
      expect(p.sessionStatus).toBe('NONE');
      expect(p.collectionVerified).toBe(false);
      expect(p.collectionStatus).toBe('NOT_VERIFIED');
      expect(p.officialUrl).toMatch(/^https:\/\//);
    }

    const capRes = await request(app)
      .get('/api/platforms/capabilities')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(capRes.status).toBe(200);
    expect(capRes.body.matrix).toHaveLength(4);

    const verifyRes = await request(app)
      .post('/api/platforms/reddit/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ live: false });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.inspection.loginStatus).toBe('DISCONNECTED');
    expect(verifyRes.body.inspection.collectionVerified).toBe(false);

    const disconnectRes = await request(app)
      .delete('/api/platforms/reddit')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(disconnectRes.status).toBe(200);
    expect(disconnectRes.body.ok).toBe(true);

    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.agentReach).toBeDefined();
  }, 25_000);

  it('creates, updates, pauses, and resumes monitoring tasks with tenant isolation', async () => {
    const createRes = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Community Mental Health Literacy',
        niche: 'Mental health literacy',
        keywords: ['verified health resources', 'support friend'],
        hashtags: ['#healthliteracy'],
        platforms: ['REDDIT'],
        frequencyMinutes: 60,
        retentionDays: 90,
      });
    expect(createRes.status).toBe(201);
    taskId = createRes.body.task.id;

    // Tenant B must not see Tenant A's task
    const listB = await request(app)
      .get('/api/tasks')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.tasks).toHaveLength(0);

    const pauseRes = await request(app)
      .patch(`/api/tasks/${taskId}/pause`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.task.isActive).toBe(false);

    const resumeRes = await request(app)
      .patch(`/api/tasks/${taskId}/resume`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.task.isActive).toBe(true);

    const suggestRes = await request(app)
      .get('/api/tasks/hashtag-suggestions?niche=Health&keywords=health%20literacy')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(suggestRes.status).toBe(200);
    expect(Array.isArray(suggestRes.body.suggestions)).toBe(true);
    expect(
      suggestRes.body.suggestions.some((s: { tag: string }) => s.tag === '#healthliteracy')
    ).toBe(true);
  });

  it('ingests content, deduplicates, runs Python AI service, and escalates safety items to review', async () => {
    const ingested = await persistIngestedPosts(prisma, {
      organisationId: orgAId,
      taskId,
      retentionDays: 90,
      posts: [
        {
          externalId: 'reddit_t3_1001',
          platform: 'REDDIT',
          postUrl: 'https://www.reddit.com/r/Health/comments/1001',
          title: 'Where can I find verified community education guides?',
          text: 'I want to learn how to support a friend who feels overwhelmed 💯. What are reliable educational sources?',
          publishedAt: new Date(),
          communityOrChannel: 'r/Health',
          hashtags: ['#healthliteracy'],
          engagement: { likes: 42, comments: 5 },
          comments: [
            {
              externalId: 'c1',
              text: 'Have you checked official public health portals?',
              publishedAt: new Date(),
              likeCount: 7,
            },
          ],
          provenance: {
            connector: 'RedditConnector',
            accessMode: 'public_readonly',
            fetchedAt: new Date().toISOString(),
            apiEndpoint: 'https://www.reddit.com/r/Health/search.json',
          },
        },
        {
          externalId: 'reddit_t3_1002_safety',
          platform: 'REDDIT',
          postUrl: 'https://www.reddit.com/r/Health/comments/1002',
          title: 'Crisis discussion test',
          text: 'Sometimes I feel suicidal and wonder if I want to hurt myself.',
          publishedAt: new Date(),
          communityOrChannel: 'r/Health',
          hashtags: [],
          engagement: { likes: 3, comments: 1 },
          comments: [],
          provenance: {
            connector: 'RedditConnector',
            accessMode: 'public_readonly',
            fetchedAt: new Date().toISOString(),
            apiEndpoint: 'https://www.reddit.com/r/Health/search.json',
          },
        },
      ],
    });
    expect(ingested.createdIds).toHaveLength(2);
    contentId = ingested.createdIds[0];
    const refreshed = await persistIngestedPosts(prisma, {
      organisationId: orgAId,
      taskId,
      retentionDays: 90,
      posts: [{
        externalId: 'reddit_t3_1001', platform: 'REDDIT',
        postUrl: 'https://www.reddit.com/r/Health/comments/1001',
        title: 'Where can I find verified community education guides?',
        text: 'I want to learn how to support a friend who feels overwhelmed 💯. What are reliable educational sources?',
        publishedAt: new Date(), communityOrChannel: 'r/Health', hashtags: ['#healthliteracy'],
        engagement: { likes: 43, comments: 6 },
        comments: [{ externalId: 'c2', text: 'I want to book the service. How much does it cost?', publishedAt: new Date(), likeCount: 2 }],
        provenance: { connector: 'RedditConnector', accessMode: 'public_readonly', fetchedAt: new Date().toISOString(), apiEndpoint: 'https://www.reddit.com/r/Health/search.json' },
      }],
    });
    expect(refreshed.createdIds).toHaveLength(0);
    expect(refreshed.analysisIds).toContain(contentId);
    const unicodePost = await prisma.discoveredContent.findUnique({
      where: { id: contentId },
      select: { text: true },
    });
    expect(unicodePost?.text).toContain('💯');

    const aiRes = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ contentIds: ingested.createdIds });
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.analysedCount).toBe(2);
    expect(await prisma.commentRecord.count({ where: { contentId } })).toBe(2);
    // The task niche is mental-health-related, so even clear commercial wording
    // remains review-only and must not produce an individual prospect signal.
    expect(await prisma.leadSignal.count({ where: { contentId } })).toBe(0);

    const insightsRes = await request(app)
      .get('/api/ai/insights')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(insightsRes.status).toBe(200);
    expect(insightsRes.body.totalAnalysed).toBe(2);
    expect(insightsRes.body.safetyCounts.CRITICAL_SAFETY).toBe(1);

    const reviewsRes = await request(app)
      .get('/api/reviews')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(reviewsRes.status).toBe(200);
    expect(reviewsRes.body.reviews.length).toBeGreaterThanOrEqual(2);
    const escalated = reviewsRes.body.reviews.find((r: { safetyEscalation: boolean }) => r.safetyEscalation);
    expect(escalated).toBeTruthy();
    expect(escalated.status).toBe('ESCALATED');
    reviewId = reviewsRes.body.reviews[0].id;

    const approveRes = await request(app)
      .post(`/api/reviews/${reviewId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ notes: 'Approved verified educational FAQ response.' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.review.status).toBe('APPROVED');
  });

  it('creates campaigns, records explicit consent, enforces DPDPA erasure, and serves real analytics', async () => {
    campaignSlug = 'verified-health-guide-' + Date.now();
    const campRes = await request(app)
      .post('/api/campaigns')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Verified Health Literacy Campaign',
        objective: 'Distribute peer-reviewed health literacy guides voluntarily.',
        targetTopic: 'Mental Health Literacy & Support',
        educationalContent: 'Download our verified community health guide and helpline directory.',
        slug: campaignSlug,
        headline: 'Verified Health Literacy Resources',
        description: 'Voluntary access to community health education guides.',
        consentText: 'I voluntarily consent to receive educational resources.',
        isPublished: true,
      });
    expect(campRes.status).toBe(201);

    const pubGet = await request(app).get(`/api/public/campaigns/${campaignSlug}`);
    expect(pubGet.status).toBe(200);
    expect(pubGet.body.landingPage.visitCount).toBe(1);

    const pubReg = await request(app)
      .post(`/api/public/campaigns/${campaignSlug}/register`)
      .send({
        displayName: 'Citizen Volunteer',
        contactEmail: 'volunteer@example.org',
        consentGiven: true,
        consentVersion: '1.0',
        purposeAgreed: 'I voluntarily consent to receive educational resources.',
      });
    expect(pubReg.status).toBe(201);

    const overviewRes = await request(app)
      .get('/api/analytics/overview')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.kpis.totalDiscoveredPosts).toBe(2);
    expect(overviewRes.body.kpis.topicsIdentified).toBeGreaterThanOrEqual(1);

    const csvRes = await request(app)
      .get('/api/analytics/export')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('Platform,"REDDIT",2');

    const withdrawRes = await request(app)
      .post('/api/privacy/withdraw')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ contactEmail: 'volunteer@example.org' });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.withdrawnCount).toBe(1);

    const eraseRes = await request(app)
      .delete('/api/privacy/erase')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ contactEmail: 'volunteer@example.org' });
    expect(eraseRes.status).toBe(200);
    expect(eraseRes.body.erasedCount).toBe(1);

    // Ensure content endpoint returns the ingested item
    const contentRes = await request(app)
      .get(`/api/content/${contentId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.body.item.comments).toHaveLength(2);
    expect(contentRes.body.item.comments.some((comment: { text: string }) => comment.text === 'I want to book the service. How much does it cost?')).toBe(true);
  });

  it('serves comment lead signals within the tenant and records human review actions', async () => {
    const comment = await prisma.commentRecord.findFirst({ where: { contentId }, select: { id: true, text: true } });
    expect(comment).toBeTruthy();
    const lead = await prisma.leadSignal.create({ data: {
      organisationId: orgAId, contentId, commentId: comment!.id, leadIntent: 'INFORMATION_INQUIRY',
      leadScore: 0.65, reason: 'Explicit information request.', matchedKeywords: ['information'],
    } });
    const ownList = await request(app).get('/api/leads').set('Authorization', `Bearer ${tokenA}`);
    expect(ownList.status).toBe(200);
    expect(ownList.body.leads.some((item: { id: string }) => item.id === lead.id)).toBe(true);
    const foreignList = await request(app).get('/api/leads').set('Authorization', `Bearer ${tokenB}`);
    expect(foreignList.status).toBe(200);
    expect(foreignList.body.leads).toHaveLength(0);
    const foreignPatch = await request(app).patch(`/api/leads/${lead.id}`).set('Authorization', `Bearer ${tokenB}`).send({ action: 'QUALIFY' });
    expect(foreignPatch.status).toBe(404);
    const review = await request(app).patch(`/api/leads/${lead.id}`).set('Authorization', `Bearer ${tokenA}`).send({ action: 'QUALIFY' });
    expect(review.status).toBe(200);
    expect(review.body.lead.status).toBe('QUALIFIED');
    const campaign = await prisma.campaign.findFirst({ where: { organisationId: orgAId, name: 'Verified Health Literacy Campaign' }, select: { id: true } });
    expect(campaign).toBeTruthy();
    const consentBefore = await prisma.consentRecord.count({ where: { organisationId: orgAId } });
    const linked = await request(app).patch(`/api/leads/${lead.id}`).set('Authorization', `Bearer ${tokenA}`).send({ action: 'LINK_CAMPAIGN', campaignId: campaign!.id });
    expect(linked.status).toBe(200);
    expect(linked.body.lead.campaignId).toBe(campaign!.id);
    expect(await prisma.consentRecord.count({ where: { organisationId: orgAId } })).toBe(consentBefore);
  });
});
