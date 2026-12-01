import path from 'node:path';
import { Router } from 'express';
import { DemoResetResponseSchema } from '@paypilot/shared';
import { REPO_ROOT, type AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import { resetDemoData } from '../db/seed.js';
import {
  extractBearerToken,
  getAuthContext,
  getConfiguredAdminResetSecret,
  getConfiguredAdminSecret,
  getExplicitAdminResetSecret,
  timingSafeSecretEquals,
} from '../middleware/auth.js';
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
  env: Pick<AppEnv, 'demoMode' | 'adminSecret' | 'uploadDir'> &
    Partial<Pick<AppEnv, 'nodeEnv' | 'allowUnsafeProductionDemoMode' | 'adminResetSecret'>>;
  queue: PipelineQueue;
  seedRunsPath?: string;
  demoResetRateLimit?: RateLimitRuleOptions;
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
    const auth = getAuthContext(req);
    const configuredAdminSecret = getConfiguredAdminSecret(env);
    const explicitResetSecret = getExplicitAdminResetSecret(env);
    const configuredResetSecret = getConfiguredAdminResetSecret(env);

    // When a dedicated ADMIN_RESET_SECRET is set (and differs from ADMIN_SECRET),
    // require explicit ADMIN_RESET_SECRET Bearer auth rather than reusing the site session cookie.
    const hasDedicatedResetSecret =
      explicitResetSecret.length > 0 &&
      (configuredAdminSecret.length === 0 ||
        !timingSafeSecretEquals(explicitResetSecret, configuredAdminSecret));

    const authenticatedWithSession =
      !hasDedicatedResetSecret && auth?.authMethod === 'session' && auth.authenticated;

    const bearerToken = extractBearerToken(req.header('authorization'));
    const validBearer =
      configuredResetSecret.length > 0 &&
      bearerToken !== null &&
      timingSafeSecretEquals(bearerToken, configuredResetSecret);

    // Fail closed in production even if DEMO_MODE=true unless authenticated or explicitly opted in
    // without an explicit ADMIN_RESET_SECRET configured.
    const unauthenticatedResetAllowed =
      env.demoMode &&
      explicitResetSecret.length === 0 &&
      (env.nodeEnv !== 'production' || Boolean(env.allowUnsafeProductionDemoMode));

    if (!authenticatedWithSession && !validBearer && !unauthenticatedResetAllowed) {
      if (configuredResetSecret.length === 0) {
        sendApiError(
          res,
          403,
          'RESET_FORBIDDEN',
          env.nodeEnv === 'production' && env.demoMode
            ? 'Unauthenticated demo reset is disabled in production; configure ADMIN_RESET_SECRET or ADMIN_SECRET'
            : 'Demo reset is disabled when DEMO_MODE is false and no admin reset secret is configured',
        );
        return;
      }

      sendApiError(
        res,
        401,
        'UNAUTHORIZED',
        'Valid Authorization: Bearer token or authenticated admin session is required for reset',
      );
      return;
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
