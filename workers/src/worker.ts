import { PrismaClient } from '@prisma/client';
import { QUEUE_NAMES } from '@sio/shared';
import { Queue, Worker } from 'bullmq';
import dotenv from 'dotenv';
import http from 'http';
import IORedis from 'ioredis';
import path from 'path';
import pino from 'pino';
import {
  AIJobData,
  IngestionJobData,
  SessionHealthJobData,
  processAIAnalysisJob,
  processIngestionJob,
  processRetentionCleanup,
  processSessionHealthJob,
} from './processors';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const logger = pino({ name: 'sio-workers' });
const prisma = new PrismaClient();

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const concurrency = Number(process.env.WORKER_CONCURRENCY || 5);
const healthPort = Number(process.env.WORKER_HEALTH_PORT || 4010);
const encryptionKey =
  process.env.ENCRYPTION_KEY ||
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const profileRoot =
  process.env.SIO_PROFILE_DIR || path.resolve(process.cwd(), '.sio-browser-profiles');
const aiServiceUrl = process.env.AI_SERVICE_URL || 'http://localhost:8000';
const aiServiceApiKey = process.env.AI_SERVICE_API_KEY || 'dev-ai-service-key';

const connection = new IORedis(redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

const ingestionQueue = new Queue(QUEUE_NAMES.TASK_INGESTION, { connection });
const aiQueue = new Queue(QUEUE_NAMES.AI_ANALYSIS, { connection });
const retentionQueue = new Queue(QUEUE_NAMES.RETENTION_CLEANUP, { connection });
const sessionHealthQueue = new Queue(QUEUE_NAMES.SESSION_HEALTH, { connection });

let lastSchedulerTickAt: string | null = null;
let redisConnected = false;

connection.on('ready', () => {
  redisConnected = true;
  logger.info('Worker Redis connection ready');
});
connection.on('error', (err) => {
  redisConnected = false;
  logger.error({ err: err.message }, 'Worker Redis error');
});

const ingestionWorker = new Worker<IngestionJobData>(
  QUEUE_NAMES.TASK_INGESTION,
  async (job) => {
    logger.info({ jobId: job.id, taskId: job.data.taskId }, 'Running Agent Reach ingestion job');
    return processIngestionJob(
      prisma,
      aiQueue,
      job.data,
      { encryptionKey, profileRoot },
      job.attemptsMade
    );
  },
  // Cap concurrency at 2 so parallel BullMQ jobs remain within Agent Reach's SITE_SLOTS=2 / BROWSER_SLOTS=4 locks
  { connection, concurrency: Math.min(concurrency, 2), lockDuration: 240000, stalledInterval: 60000 }
);

const aiWorker = new Worker<AIJobData>(
  QUEUE_NAMES.AI_ANALYSIS,
  async (job) => {
    logger.info(
      { jobId: job.id, count: job.data.contentIds.length },
      'Running AI analysis job'
    );
    return processAIAnalysisJob(
      prisma,
      job.data,
      { aiServiceUrl, aiServiceApiKey, encryptionKey },
      job.attemptsMade
    );
  },
  { connection, concurrency }
);

const retentionWorker = new Worker(
  QUEUE_NAMES.RETENTION_CLEANUP,
  async () => {
    logger.info('Running scheduled data retention cleanup');
    return processRetentionCleanup(prisma);
  },
  { connection, concurrency: 1 }
);

const sessionHealthWorker = new Worker<SessionHealthJobData>(
  QUEUE_NAMES.SESSION_HEALTH,
  async (job) => {
    logger.info('Running browser session health check');
    return processSessionHealthJob(
      prisma,
      { encryptionKey, profileRoot },
      job.data?.organisationId
    );
  },
  { connection, concurrency: 1, lockDuration: 180000, stalledInterval: 60000 }
);

for (const w of [ingestionWorker, aiWorker, retentionWorker, sessionHealthWorker]) {
  w.on('failed', (job, err) => {
    logger.error({ queue: w.name, jobId: job?.id, err: err.message }, 'BullMQ job failed');
  });
  w.on('completed', (job) => {
    logger.info({ queue: w.name, jobId: job.id }, 'BullMQ job completed');
  });
}

async function scheduleDueTasks() {
  lastSchedulerTickAt = new Date().toISOString();
  try {
    const now = new Date();
    const dueTasks = await prisma.monitoringTask.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        OR: [{ nextRunAt: { lte: now } }, { nextRunAt: null }],
      },
      take: 20,
    });

    for (const task of dueTasks) {
      const nextRunAt = new Date(Date.now() + task.frequencyMinutes * 60 * 1000);

      const inFlight = await prisma.processingJob.findFirst({
        where: {
          taskId: task.id,
          jobType: 'INGESTION',
          status: { in: ['QUEUED', 'ACTIVE', 'RETRYING'] },
        },
        select: { id: true },
      });

      if (inFlight) {
        await prisma.monitoringTask.update({
          where: { id: task.id },
          data: { nextRunAt },
        });
        logger.debug(
          { taskId: task.id, existingJobId: inFlight.id },
          'Skipping duplicate scheduled ingestion enqueue while existing run is active/queued'
        );
        continue;
      }

      await prisma.monitoringTask.update({
        where: { id: task.id },
        data: { nextRunAt },
      });

      const dbJob = await prisma.processingJob.create({
        data: {
          organisationId: task.organisationId,
          taskId: task.id,
          jobType: 'INGESTION',
          status: 'QUEUED',
          payload: { taskId: task.id, triggeredBy: 'scheduler' },
        },
      });

      const bullJob = await ingestionQueue.add(
        'scheduled-task',
        {
          processingJobId: dbJob.id,
          organisationId: task.organisationId,
          taskId: task.id,
        },
        {
          jobId: `ingestion-${dbJob.id}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10000 },
          removeOnComplete: 200,
          removeOnFail: 200,
        }
      );

      await prisma.processingJob.update({
        where: { id: dbJob.id },
        data: { bullJobId: String(bullJob.id) },
      });
    }
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'Scheduler tick failed');
  }
}

const schedulerInterval = setInterval(() => {
  void scheduleDueTasks();
}, 30000);

const sessionHealthInterval = setInterval(() => {
  void sessionHealthQueue.add('periodic-session-health', {});
}, 30 * 60 * 1000);

const retentionInterval = setInterval(() => {
  void retentionQueue.add('daily-retention-cleanup', {});
}, 6 * 60 * 60 * 1000);

const healthServer = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(redisConnected ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: redisConnected ? 'healthy' : 'degraded',
        redisConnected,
        lastSchedulerTickAt,
        queues: Object.values(QUEUE_NAMES),
      })
    );
    return;
  }
  res.writeHead(404);
  res.end();
});

healthServer.listen(healthPort, () => {
  logger.info({ healthPort }, 'SIO Worker health server listening');
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down workers gracefully');
  clearInterval(schedulerInterval);
  clearInterval(sessionHealthInterval);
  clearInterval(retentionInterval);
  healthServer.close();
  await Promise.allSettled([
    ingestionWorker.close(),
    aiWorker.close(),
    retentionWorker.close(),
    sessionHealthWorker.close(),
    ingestionQueue.close(),
    aiQueue.close(),
    retentionQueue.close(),
    sessionHealthQueue.close(),
    connection.quit(),
    prisma.$disconnect(),
  ]);
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
