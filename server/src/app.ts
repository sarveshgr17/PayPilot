import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ApiErrorSchema } from '@paypilot/shared';
import { CLIENT_DIST_DIR, type AppEnv } from './config/env.js';
import type { SqliteDb } from './db/connection.js';
import { createHealthRouter } from './routes/health.js';
import { createSmokeSseRouter, type SmokeSseOptions } from './routes/smoke-sse.js';

function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  const payload = ApiErrorSchema.parse({
    error: { code, message },
  });
  res.status(status).json(payload);
}

export interface CreateAppOptions {
  clientDistDir?: string;
  smokeSseOptions?: SmokeSseOptions;
}

/**
 * Create the Express application with security headers, Phase 0 endpoints,
 * and static frontend serving.
 */
export function createApp(
  db: SqliteDb,
  env: AppEnv,
  options: CreateAppOptions = {},
): express.Express {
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
    if (err instanceof SyntaxError && 'body' in err) {
      sendApiError(res, 400, 'INVALID_JSON', 'Malformed JSON request body');
      return;
    }
    sendApiError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
  });

  return app;
}
