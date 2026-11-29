import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { CLIENT_DIST_DIR, type AppEnv } from './config/env.js';
import type { SqliteDb } from './db/connection.js';
import type { RateLimitRuleOptions } from './middleware/rate-limit.js';
import type { PipelineEventBus } from './pipeline/event-bus.js';
import type { PipelineQueue } from './pipeline/queue.js';
import { sendApiError } from './routes/api-error.js';
import { createDemoRouter } from './routes/demo.js';
import { createHealthRouter } from './routes/health.js';
import { createReferenceRouter } from './routes/reference.js';
import { createRunsRouter } from './routes/runs.js';
import { createSmokeSseRouter, type SmokeSseOptions } from './routes/smoke-sse.js';
import { UploadRejectedError } from './services/intake-files.js';

export interface AppDependencies {
  db: SqliteDb;
  env: AppEnv;
  pipelineQueue: PipelineQueue;
  eventBus: PipelineEventBus;
}

export interface CreateAppOptions {
  clientDistDir?: string;
  smokeSseOptions?: SmokeSseOptions;
  sseHeartbeatIntervalMs?: number;
  rateLimits?: {
    createRun?: RateLimitRuleOptions;
    demoReset?: RateLimitRuleOptions;
  };
}

/**
 * Create the Express application with security headers, Tier 1 API/SSE endpoints,
 * pipeline orchestration bindings, and static frontend serving.
 */
export function createApp(
  deps: AppDependencies,
  options: CreateAppOptions = {},
): express.Express {
  const { db, env, pipelineQueue, eventBus } = deps;
  const clientDistDir = options.clientDistDir ?? CLIENT_DIST_DIR;

  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; object-src 'self'",
    );
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createHealthRouter(db, env));
  app.use('/api', createSmokeSseRouter(options.smokeSseOptions));
  app.use(
    '/api',
    createRunsRouter({
      db,
      env,
      queue: pipelineQueue,
      eventBus,
      heartbeatIntervalMs: options.sseHeartbeatIntervalMs,
      createRunRateLimit: options.rateLimits?.createRun,
    }),
  );
  app.use('/api', createReferenceRouter({ db }));
  app.use(
    '/api',
    createDemoRouter({
      db,
      env,
      queue: pipelineQueue,
      demoResetRateLimit: options.rateLimits?.demoReset,
    }),
  );

  app.use('/api', (_req, res) => {
    sendApiError(res, 404, 'NOT_FOUND', 'API route not found');
  });

  const indexHtmlPath = path.join(clientDistDir, 'index.html');
  if (existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof UploadRejectedError) {
      sendApiError(res, err.status, err.code, err.message);
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      sendApiError(res, 400, 'INVALID_JSON', 'Malformed JSON request body');
      return;
    }
    sendApiError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
  });

  return app;
}
