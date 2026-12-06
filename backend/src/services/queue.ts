import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { QUEUE_NAMES } from '@sio/shared';
import { env } from '../config/env';
import { logger } from '../config/logger';

let redisConnection: IORedis | null = null;
let ingestionQueue: Queue | null = null;
let aiQueue: Queue | null = null;
let retentionQueue: Queue | null = null;
let redisHealthy = false;

export function getRedisConnection(): IORedis {
  if (!redisConnection) {
    redisConnection = new IORedis(env.redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: (times) => Math.min(times * 500, 10000),
    });
    redisConnection.on('ready', () => {
      redisHealthy = true;
      logger.info('Redis connection ready');
    });
    redisConnection.on('error', (err) => {
      redisHealthy = false;
      logger.warn('Redis connection error', { error: err.message });
    });
  }
  return redisConnection;
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const conn = getRedisConnection();
    if (conn.status === 'end') return false;
    if (conn.status !== 'ready') {
      await Promise.race([
        conn.status === 'wait' ? conn.connect() : Promise.resolve(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Redis timeout')), 1000)),
      ]);
    }
    if (conn.status !== 'ready') return false;
    const pong = await Promise.race([
      conn.ping(),
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('Redis ping timeout')), 1000)),
    ]);
    redisHealthy = pong === 'PONG';
    return redisHealthy;
  } catch {
    redisHealthy = false;
    return false;
  }
}

export function getIngestionQueue(): Queue {
  if (!ingestionQueue) {
    ingestionQueue = new Queue(QUEUE_NAMES.TASK_INGESTION, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    });
  }
  return ingestionQueue;
}

export function getAiQueue(): Queue {
  if (!aiQueue) {
    aiQueue = new Queue(QUEUE_NAMES.AI_ANALYSIS, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: 500,
        removeOnFail: 200,
      },
    });
  }
  return aiQueue;
}

export function getRetentionQueue(): Queue {
  if (!retentionQueue) {
    retentionQueue = new Queue(QUEUE_NAMES.RETENTION_CLEANUP, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 50,
        removeOnFail: 50,
      },
    });
  }
  return retentionQueue;
}

export async function closeQueues() {
  await Promise.allSettled([
    ingestionQueue?.close(),
    aiQueue?.close(),
    retentionQueue?.close(),
    redisConnection?.quit(),
  ]);
}
