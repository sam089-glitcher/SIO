import jwt from 'jsonwebtoken';
import { getBrowserConnector, SocialPlatform } from '@sio/shared';
import { WebSocketServer } from 'ws';
import { createApp } from './app';
import { env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './db/prisma';
import { JwtPayload } from './middleware/auth';
import { parsePlatformParam, sessionManager } from './routes/platforms.routes';
import { closeQueues } from './services/queue';

const app = createApp();

const server = app.listen(env.port, () => {
  logger.info(`SIO Backend API listening on port ${env.port}`, {
    docsUrl: `${env.apiUrl}/api/docs`,
  });
});

// Low-latency CDP Screencast WebSocket for Controlled Login Browser
const wss = new WebSocketServer({ server, path: '/api/platforms/ws' });

wss.on('connection', async (ws, req) => {
  let stopScreencast: (() => Promise<void>) | null = null;

  try {
    const reqUrl = new URL(req.url || '/', `http://localhost:${env.port}`);
    const token = reqUrl.searchParams.get('token') || '';
    const rawPlatform = reqUrl.searchParams.get('platform') || '';

    if (!token || !rawPlatform) {
      ws.close(4401, 'Authentication and platform required');
      return;
    }

    const decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
    const platform: SocialPlatform = parsePlatformParam(rawPlatform);
    const connector = getBrowserConnector(platform);

    stopScreencast = await sessionManager.startScreencast(
      decoded.orgId,
      platform,
      (frame) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'frame', ...frame }));
        }
      }
    );

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        await sessionManager.interactWithPage(decoded.orgId, platform, connector, msg);
      } catch (err) {
        if (ws.readyState === ws.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'error',
              message: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }
    });
  } catch (err) {
    ws.close(4400, err instanceof Error ? err.message : 'Screencast error');
  }

  ws.on('close', () => {
    if (stopScreencast) {
      void stopScreencast();
    }
  });
});

async function shutdown(signal: string) {
  logger.info(`Received ${signal}, shutting down backend gracefully`);
  wss.close();
  server.close(async () => {
    await closeQueues();
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
