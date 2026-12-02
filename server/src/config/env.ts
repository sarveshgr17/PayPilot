import { existsSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Resolve the repository root from server/src/config (or server/dist/config)
 * so workspace commands work regardless of process.cwd().
 */
export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const CLIENT_DIST_DIR = path.join(REPO_ROOT, 'client', 'dist');

const rootEnvPath = path.join(REPO_ROOT, '.env');
if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, quiet: true });
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_PATH: z.string().min(1).default('./server/data/app.db'),
  UPLOAD_DIR: z.string().min(1).default('./server/data/uploads'),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_FALLBACK_MODEL: z.string().min(1).default('gemini-3.1-flash-lite'),
  GEMINI_API_KEY: z.string().optional(),
  PIPELINE_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  DEMO_MODE: z
    .string()
    .optional()
    .transform((val) => val === 'true'),
  ALLOW_UNSAFE_PRODUCTION_DEMO_MODE: z
    .string()
    .optional()
    .transform((val) => val === 'true'),
  APP_ACCESS_PASSWORD_ENABLED: z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      const normalized = val.trim().toLowerCase();
      if (normalized.length === 0) return undefined;
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'APP_ACCESS_PASSWORD_ENABLED must be "true" or "false"',
      });
      return z.NEVER;
    }),
  ADMIN_SECRET: z.string().optional(),
  ADMIN_RESET_SECRET: z.string().optional(),
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((val): boolean | number | string => {
      const trimmed = val?.trim() ?? '';
      if (trimmed.length === 0 || trimmed.toLowerCase() === 'false') {
        return false;
      }
      if (trimmed.toLowerCase() === 'true') {
        return true;
      }
      if (/^\d+$/.test(trimmed)) {
        return Number.parseInt(trimmed, 10);
      }
      return trimmed;
    }),
});

export interface AppEnv {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  databasePath: string;
  uploadDir: string;
  geminiModel: string;
  geminiFallbackModel: string;
  geminiApiKey: string | undefined;
  pipelineConcurrency: number;
  demoMode: boolean;
  allowUnsafeProductionDemoMode: boolean;
  appAccessPasswordEnabled: boolean | undefined;
  adminSecret: string | undefined;
  adminResetSecret: string | undefined;
  trustProxy: boolean | number | string;
}

function resolveFromRepoRoot(target: string): string {
  if (target === ':memory:' || path.isAbsolute(target)) {
    return target;
  }
  return path.resolve(REPO_ROOT, target);
}

/**
 * Parse and normalize environment variables into typed runtime configuration.
 */
export function loadEnv(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.parse(rawEnv);
  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databasePath: resolveFromRepoRoot(parsed.DATABASE_PATH),
    uploadDir: resolveFromRepoRoot(parsed.UPLOAD_DIR),
    geminiModel: parsed.GEMINI_MODEL,
    geminiFallbackModel: parsed.GEMINI_FALLBACK_MODEL,
    geminiApiKey: parsed.GEMINI_API_KEY,
    pipelineConcurrency: parsed.PIPELINE_CONCURRENCY,
    demoMode: parsed.DEMO_MODE,
    allowUnsafeProductionDemoMode: parsed.ALLOW_UNSAFE_PRODUCTION_DEMO_MODE,
    appAccessPasswordEnabled: parsed.APP_ACCESS_PASSWORD_ENABLED,
    adminSecret: parsed.ADMIN_SECRET,
    adminResetSecret: parsed.ADMIN_RESET_SECRET,
    trustProxy: parsed.TRUST_PROXY,
  };
}
