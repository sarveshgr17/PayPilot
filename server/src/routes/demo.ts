import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { DemoResetResponseSchema } from '@paypilot/shared';
import { REPO_ROOT, type AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import { resetDemoData } from '../db/seed.js';
import {
  createIpRateLimiter,
  DEFAULT_DEMO_RESET_RATE_LIMIT,
  type RateLimitRuleOptions,
} from '../middleware/rate-limit.js';
import type { PipelineQueue } from '../pipeline/queue.js';
import { purgeOrphanedUploadParts, purgeUploadedFiles } from '../services/intake-files.js';
import { sendApiError } from './api-error.js';

export interface DemoRouterOptions {
  db: SqliteDb;
  env: Pick<AppEnv, 'demoMode' | 'adminResetSecret' | 'uploadDir'> &
    Partial<Pick<AppEnv, 'nodeEnv' | 'allowUnsafeProductionDemoMode'>>;
  queue: PipelineQueue;
  seedRunsPath?: string;
  demoResetRateLimit?: RateLimitRuleOptions;
}

function sha256Bytes(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isAuthorizedResetBearer(
  authHeader: string | undefined,
  configuredSecret: string,
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/.exec(authHeader.trim());
  const candidateToken = match?.[1]?.trim();
  if (!candidateToken) return false;

  return timingSafeEqual(
    sha256Bytes(candidateToken),
    sha256Bytes(configuredSecret),
  );
}

export function createDemoRouter(options: DemoRouterOptions): Router {
  const { db, env, queue } = options;
  const seedRunsPath =
    options.seedRunsPath ?? path.join(REPO_ROOT, 'server', 'data', 'seed_runs.json');
  const router = Router();
  const demoResetRateLimiter = createIpRateLimiter({
    maxRequests:
      options.demoResetRateLimit?.maxRequests ?? DEFAULT_DEMO_RESET_RATE_LIMIT.maxRequests,
    windowMs:
      options.demoResetRateLimit?.windowMs ?? DEFAULT_DEMO_RESET_RATE_LIMIT.windowMs,
    nowMs: options.demoResetRateLimit?.nowMs,
    message:
      options.demoResetRateLimit?.message ??
      'Too many demo reset requests from this IP address; please wait before resetting again',
  });

  router.post('/demo/reset', demoResetRateLimiter, (req, res) => {
    // Fail closed in production even if DEMO_MODE=true unless explicitly opted in.
    const unauthenticatedResetAllowed =
      env.demoMode &&
      (env.nodeEnv !== 'production' || Boolean(env.allowUnsafeProductionDemoMode));

    if (!unauthenticatedResetAllowed) {
      const configuredSecret = env.adminResetSecret?.trim() ?? '';
      if (configuredSecret.length === 0) {
        sendApiError(
          res,
          403,
          'RESET_FORBIDDEN',
          env.nodeEnv === 'production' && env.demoMode
            ? 'Unauthenticated demo reset is disabled in production; configure ADMIN_RESET_SECRET'
            : 'Demo reset is disabled when DEMO_MODE is false and ADMIN_RESET_SECRET is unset',
        );
        return;
      }

      if (!isAuthorizedResetBearer(req.header('authorization'), configuredSecret)) {
        sendApiError(
          res,
          401,
          'UNAUTHORIZED',
          'Valid Authorization: Bearer token is required for reset',
        );
        return;
      }
    }

    if (queue.hasPendingOrActive()) {
      sendApiError(
        res,
        409,
        'RUN_IN_PROGRESS',
        'Cannot reset demo data while a run is queued or currently processing',
      );
      return;
    }

    const seedResult = resetDemoData(db, { seedRunsPath });
    const uploadedDeleted = purgeUploadedFiles(env.uploadDir);
    purgeOrphanedUploadParts(env.uploadDir);

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(
      DemoResetResponseSchema.parse({
        ok: true,
        runs_cleared: true,
        history_inserted: seedResult.inserted,
        skipped_reason: seedResult.skippedReason,
        uploaded_files_deleted: uploadedDeleted,
      }),
    );
  });

  return router;
}
