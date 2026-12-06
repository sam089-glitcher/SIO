import pino from 'pino';

export interface LogEntry {
  timestamp: string;
  level: string;
  message: string;
  context?: Record<string, unknown>;
}

const LOG_BUFFER_LIMIT = 300;
const recentLogs: LogEntry[] = [];

export function appendLogBuffer(entry: LogEntry): void {
  recentLogs.unshift(entry);
  if (recentLogs.length > LOG_BUFFER_LIMIT) {
    recentLogs.length = LOG_BUFFER_LIMIT;
  }
}

export function getRecentLogs(levelFilter?: string): LogEntry[] {
  if (!levelFilter || levelFilter === 'all') {
    return [...recentLogs];
  }
  return recentLogs.filter((l) => l.level === levelFilter);
}

const baseLogger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.password',
      '*.passwordHash',
      '*.encryptedCredentials',
      '*.aiApiKey',
      '*.bearerToken',
      '*.accessToken',
      '*.clientSecret',
    ],
    censor: '[REDACTED]',
  },
});

export const logger = {
  info(msg: string, context?: Record<string, unknown>) {
    appendLogBuffer({ timestamp: new Date().toISOString(), level: 'info', message: msg, context });
    baseLogger.info(context || {}, msg);
  },
  warn(msg: string, context?: Record<string, unknown>) {
    appendLogBuffer({ timestamp: new Date().toISOString(), level: 'warn', message: msg, context });
    baseLogger.warn(context || {}, msg);
  },
  error(msg: string, context?: Record<string, unknown>) {
    appendLogBuffer({ timestamp: new Date().toISOString(), level: 'error', message: msg, context });
    baseLogger.error(context || {}, msg);
  },
  debug(msg: string, context?: Record<string, unknown>) {
    appendLogBuffer({ timestamp: new Date().toISOString(), level: 'debug', message: msg, context });
    baseLogger.debug(context || {}, msg);
  },
  raw: baseLogger,
};
