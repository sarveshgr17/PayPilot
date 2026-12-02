import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { CLIENT_DIST_DIR, type AppEnv } from './config/env.js';
import type { SqliteDb } from './db/connection.js';
import { AdminSessionStore, createSiteAuthMiddleware } from './middleware/auth.js';
import type { RateLimitRuleOptions } from './middleware/rate-limit.js';
import {
  createRequestLoggerMiddleware,
  extractPathWithoutQuery,
  getRequestId,
  resolveStructuredLogSink,
  type StructuredLogger,
} from './middleware/request-logger.js';
import type { PipelineEventBus } from './pipeline/event-bus.js';
import type { PipelineQueue } from './pipeline/queue.js';
import type { GeminiRetryDelayOptions, GeminiTextClient } from './services/gemini-client.js';
import type { BoundedPoExtractionCache } from './services/po-extraction.js';
import { sendApiError } from './routes/api-error.js';
import { createAuthRouter } from './routes/auth.js';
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
  sessionStore?: AdminSessionStore;
  poExtractionGeminiClient?: GeminiTextClient;
  poExtractionCache?: BoundedPoExtractionCache;
  poExtractionTimeoutMs?: number;
  poExtractionRetry?: GeminiRetryDelayOptions;
  pipelineConcurrency?: number;
  requestLogger?: StructuredLogger;
  rateLimits?: {
    authLogin?: RateLimitRuleOptions;
    createRun?: RateLimitRuleOptions;
    createBatchRun?: RateLimitRuleOptions;
    rerunRun?: RateLimitRuleOptions;
    demoReset?: RateLimitRuleOptions;
    createVendor?: RateLimitRuleOptions;
    updateVendor?: RateLimitRuleOptions;
    deleteVendor?: RateLimitRuleOptions;
    extractPurchaseOrder?: RateLimitRuleOptions;
    createPurchaseOrder?: RateLimitRuleOptions;
    updatePurchaseOrder?: RateLimitRuleOptions;
    updateSettings?: RateLimitRuleOptions;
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
  const trustProxy = (env as Partial<AppEnv>).trustProxy ?? false;
  app.set('trust proxy', trustProxy);
  app.use(
    createRequestLoggerMiddleware({
      nodeEnv: env.nodeEnv,
      logger: options.requestLogger,
    }),
  );

  const devAllowedOrigins = new Set([
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://[::1]:5173',
  ]);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; object-src 'self'; base-uri 'self'; form-action 'self'",
    );
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Reject cross-site state-changing API requests (CSRF / localhost drive-by protection).
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }

    const fetchSite = req.header('sec-fetch-site')?.trim().toLowerCase();
    if (fetchSite === 'cross-site') {
      sendApiError(
        res,
        403,
        'FORBIDDEN_ORIGIN',
        'Cross-site state-changing requests are not permitted',
      );
      return;
    }

    const rawOrigin = req.header('origin')?.trim();
    if (rawOrigin) {
      let originUrl: URL;
      try {
        originUrl = new URL(rawOrigin);
      } catch {
        sendApiError(res, 403, 'FORBIDDEN_ORIGIN', 'Malformed Origin header');
        return;
      }

      const hostHeader = req.get('host')?.trim().toLowerCase();
      const expectedSameOrigin = hostHeader ? `${req.protocol}://${hostHeader}` : null;
      const normalizedOrigin = `${originUrl.protocol}//${originUrl.host.toLowerCase()}`;
      const isSameOrigin = expectedSameOrigin !== null && normalizedOrigin === expectedSameOrigin;
      const isAllowedDevVite =
        env.nodeEnv !== 'production' && devAllowedOrigins.has(normalizedOrigin);

      if (!isSameOrigin && !isAllowedDevVite) {
        sendApiError(
          res,
          403,
          'FORBIDDEN_ORIGIN',
          'Cross-origin state-changing requests are not permitted',
        );
        return;
      }
    }

    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const sessionStore = options.sessionStore ?? new AdminSessionStore();

  // Health & Auth endpoints stay reachable while locked; all business routes enforce site lock + CSRF below.
  app.use('/api', createHealthRouter(db, env));
  app.use(
    '/api',
    createAuthRouter({
      env,
      sessionStore,
      loginRateLimit: options.rateLimits?.authLogin,
    }),
  );
  app.use('/api', createSiteAuthMiddleware({ env, sessionStore }));

  if (env.nodeEnv !== 'production') {
    app.use('/api', createSmokeSseRouter(options.smokeSseOptions));
  }
  app.use(
    '/api',
    createRunsRouter({
      db,
      env,
      queue: pipelineQueue,
      eventBus,
      heartbeatIntervalMs: options.sseHeartbeatIntervalMs,
      createRunRateLimit: options.rateLimits?.createRun,
      createBatchRunRateLimit: options.rateLimits?.createBatchRun,
      rerunRunRateLimit: options.rateLimits?.rerunRun,
    }),
  );
  app.use(
    '/api',
    createReferenceRouter({
      db,
      env,
      poExtractionGeminiClient: options.poExtractionGeminiClient,
      poExtractionCache: options.poExtractionCache,
      poExtractionTimeoutMs: options.poExtractionTimeoutMs,
      poExtractionRetry: options.poExtractionRetry,
      rateLimits: {
        createVendor: options.rateLimits?.createVendor,
        updateVendor: options.rateLimits?.updateVendor,
        deleteVendor: options.rateLimits?.deleteVendor,
        extractPurchaseOrder: options.rateLimits?.extractPurchaseOrder,
        createPurchaseOrder: options.rateLimits?.createPurchaseOrder,
        updatePurchaseOrder: options.rateLimits?.updatePurchaseOrder,
        updateSettings: options.rateLimits?.updateSettings,
      },
    }),
  );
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

  const errorLogger = resolveStructuredLogSink({
    nodeEnv: env.nodeEnv,
    logger: options.requestLogger,
    fallbackConsole: 'error',
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = getRequestId(req);
    const logError = (status: number, code: string, message: string): void => {
      errorLogger({
        level: 'error',
        event: 'http_error',
        request_id: requestId,
        method: req.method,
        path: extractPathWithoutQuery(req),
        status,
        error_code: code,
        message,
        timestamp: new Date().toISOString(),
      });
    };

    if (err instanceof UploadRejectedError) {
      logError(err.status, err.code, err.message);
      sendApiError(res, err.status, err.code, err.message);
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      const msg = 'Malformed JSON request body';
      logError(400, 'INVALID_JSON', msg);
      sendApiError(res, 400, 'INVALID_JSON', msg);
      return;
    }
    const unexpectedMsg =
      err instanceof Error ? err.message : 'An unexpected server error occurred';
    logError(500, 'INTERNAL_ERROR', unexpectedMsg);
    sendApiError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
  });

  return app;
}
