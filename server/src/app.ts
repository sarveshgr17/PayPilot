import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ApiErrorSchema } from '@paypilot/shared';
import { CLIENT_DIST_DIR, type AppEnv } from './config/env.js';
import type { SqliteDb } from './db/connection.js';
import { PipelineEventBus } from './pipeline/event-bus.js';
import { PipelineQueue } from './pipeline/queue.js';
import { recoverInterruptedRuns } from './pipeline/recovery.js';
import { executePipelineRun } from './pipeline/runner.js';
import { createDemoRouter } from './routes/demo.js';
import { createHealthRouter } from './routes/health.js';
import { createReferenceRouter } from './routes/reference.js';
import { createRunsRouter } from './routes/runs.js';
import { createSmokeSseRouter, type SmokeSseOptions } from './routes/smoke-sse.js';
import type { GeminiRetryDelayOptions, GeminiTextClient } from './services/gemini-client.js';
import {
  purgeOrphanedUploadParts,
  UploadRejectedError,
} from './services/intake-files.js';
import type { RateLimitRuleOptions } from './middleware/rate-limit.js';

function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const payload = ApiErrorSchema.parse({
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  });
  res.status(status).json(payload);
}

export interface CreateAppOptions {
  clientDistDir?: string;
  smokeSseOptions?: SmokeSseOptions;
  testInvoicesDir?: string;
  seedRunsPath?: string;
  geminiClient?: GeminiTextClient;
  bypassExtractionCache?: boolean;
  geminiTimeoutMs?: number;
  geminiRetry?: GeminiRetryDelayOptions;
  sseHeartbeatIntervalMs?: number;
  rateLimits?: {
    createRun?: RateLimitRuleOptions;
    demoReset?: RateLimitRuleOptions;
  };
  asOf?: string;
  pipelineQueue?: PipelineQueue;
  eventBus?: PipelineEventBus;
  recoverOnBoot?: boolean;
}

/**
 * Create the Express application with security headers, Tier 1 API/SSE endpoints,
 * pipeline orchestration, and static frontend serving.
 */
export function createApp(
  db: SqliteDb,
  env: AppEnv,
  options: CreateAppOptions = {},
): express.Express {
  const clientDistDir = options.clientDistDir ?? CLIENT_DIST_DIR;
  const eventBus = options.eventBus ?? new PipelineEventBus();
  const pipelineQueue =
    options.pipelineQueue ??
    new PipelineQueue((runId) =>
      executePipelineRun(db, runId, {
        env,
        eventBus,
        testInvoicesDir: options.testInvoicesDir,
        geminiClient: options.geminiClient,
        bypassExtractionCache: options.bypassExtractionCache,
        geminiTimeoutMs: options.geminiTimeoutMs,
        geminiRetry: options.geminiRetry,
        asOf: options.asOf,
      }),
    );

  if (options.recoverOnBoot !== false) {
    try {
      recoverInterruptedRuns(db, pipelineQueue);
      purgeOrphanedUploadParts(env.uploadDir);
    } catch (err) {
      // Allow minimal health-only DB instances (e.g. Phase 0 boot checks before migrations) to mount cleanly.
      const msg = err instanceof Error ? err.message : '';
      if (options.recoverOnBoot === true || !msg.includes('no such table')) {
        throw err;
      }
    }
  }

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
      testInvoicesDir: options.testInvoicesDir,
      heartbeatIntervalMs: options.sseHeartbeatIntervalMs,
      createRunRateLimit: options.rateLimits?.createRun,
      sendError: sendApiError,
    }),
  );
  app.use(
    '/api',
    createReferenceRouter({
      db,
      testInvoicesDir: options.testInvoicesDir,
      sendError: sendApiError,
    }),
  );
  app.use(
    '/api',
    createDemoRouter({
      db,
      env,
      queue: pipelineQueue,
      seedRunsPath: options.seedRunsPath,
      demoResetRateLimit: options.rateLimits?.demoReset,
      sendError: sendApiError,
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
