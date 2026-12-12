import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { logger } from './config/logger';
import { swaggerSpec } from './config/swagger';
import { checkDatabaseConnection } from './db/prisma';
import { errorHandler } from './middleware/errorHandler';
import { aiRouter } from './routes/ai.routes';
import { analyticsRouter } from './routes/analytics.routes';
import { authRouter } from './routes/auth.routes';
import { campaignsRouter, publicCampaignsRouter } from './routes/campaigns.routes';
import { contentRouter } from './routes/content.routes';
import { platformsRouter } from './routes/platforms.routes';
import { reviewsRouter } from './routes/reviews.routes';
import { leadsRouter } from './routes/leads.routes';
import { searchRouter } from './routes/search.routes';
import { settingsRouter } from './routes/settings.routes';
import { tasksRouter } from './routes/tasks.routes';
import { checkAIServiceHealth } from './services/aiClient';
import { getAgentReachDoctorSnapshot } from './services/agentReachService';
import { checkRedisHealth } from './services/queue';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
    })
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        if (
          env.nodeEnv !== 'production' &&
          /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/.test(
            origin
          )
        ) {
          return callback(null, true);
        }
        return callback(new Error('CORS origin not allowed'));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  app.use(
    pinoHttp({
      logger: logger.raw,
      autoLogging: {
        ignore: (req) =>
          req.url === '/api/health' || Boolean(req.url?.includes('/browser/')),
      },
    })
  );

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use('/api', apiLimiter);
  app.use('/api/auth', authLimiter);

  app.get('/api/health', async (_req, res) => {
    const [dbOk, redisOk, aiHealth, agentReach] = await Promise.all([
      checkDatabaseConnection(),
      checkRedisHealth(),
      checkAIServiceHealth(),
      getAgentReachDoctorSnapshot().catch(() => null),
    ]);
    return res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      dependencies: {
        postgres: dbOk,
        redis: redisOk,
        aiService: aiHealth.healthy,
        agentReach: Boolean(agentReach?.installed),
      },
      agentReach: agentReach
        ? {
            installed: agentReach.installed,
            version: agentReach.version,
            checkedAt: agentReach.checkedAt,
          }
        : { installed: false, version: null },
    });
  });

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get('/api/openapi.json', (_req, res) => res.json(swaggerSpec));

  app.use('/api/auth', authRouter);
  app.use('/api/platforms', platformsRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/search', searchRouter);
  app.use('/api/content', contentRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/reviews', reviewsRouter);
  app.use('/api/leads', leadsRouter);
  app.use('/api/campaigns', campaignsRouter);
  app.use('/api/public/campaigns', publicCampaignsRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api', settingsRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } });
  });

  app.use(errorHandler);

  return app;
}
