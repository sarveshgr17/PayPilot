import { Router } from 'express';
import { HealthResponseSchema } from '@paypilot/shared';
import type { AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import { checkDatabaseReadHealth } from '../db/health.js';

export function createHealthRouter(db: SqliteDb, env: AppEnv): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const status = checkDatabaseReadHealth(db);
    const payload = HealthResponseSchema.parse({
      ok: status.ok,
      db: status.ok ? 'ok' : 'error',
      wal: status.wal,
      models: {
        primary: env.geminiModel,
        fallback: env.geminiFallbackModel,
      },
      timestamp: new Date().toISOString(),
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(status.ok ? 200 : 503).json(payload);
  });

  return router;
}
