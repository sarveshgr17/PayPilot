import { realpathSync } from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type express from 'express';
import { createApp, type CreateAppOptions } from './app.js';
import { loadEnv, REPO_ROOT, type AppEnv } from './config/env.js';
import { ensureDirectoryExists, openDatabase, type SqliteDb } from './db/connection.js';
import { verifyDatabaseStartup, type StartupVerificationResult } from './db/health.js';
import { runMigrations } from './db/migrations.js';
import { seedHistoryRunsIfEmpty, seedReferenceData } from './db/seed.js';
import { isSiteLockEnabled } from './middleware/auth.js';
import { PipelineEventBus } from './pipeline/event-bus.js';
import { PipelineQueue } from './pipeline/queue.js';
import { recoverInterruptedRuns, type RecoverySummary } from './pipeline/recovery.js';
import { executePipelineRun, type PipelineRunnerDeps } from './pipeline/runner.js';
import { purgeOrphanedUploadParts } from './services/intake-files.js';

export interface StartServerOptions {
  rawEnv?: NodeJS.ProcessEnv;
  host?: string;
  port?: number;
  seedRunsPath?: string;
  appOptions?: CreateAppOptions;
  runnerOptions?: Pick<PipelineRunnerDeps, 'geminiClient' | 'asOf'>;
}

export interface BootstrappedServer {
  env: AppEnv;
  db: SqliteDb;
  verification: StartupVerificationResult;
  appliedMigrationsCount: number;
  eventBus: PipelineEventBus;
  pipelineQueue: PipelineQueue;
  recovery: RecoverySummary;
  orphanedPartsRemoved: number;
  app: express.Express;
}

export interface StartedServer extends BootstrappedServer {
  server: http.Server;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

/**
 * Bootstrap all server runtime dependencies once:
 * open SQLite, verify startup, apply migrations and seed data,
 * create the single event bus and FIFO queue, recover interrupted runs once,
 * purge orphaned upload parts, and build the HTTP application.
 */
export function bootstrapServer(options: StartServerOptions = {}): BootstrappedServer {
  const env = loadEnv(options.rawEnv);

  console.info(
    `[paypilot] Starting server (env=${env.nodeEnv}, primaryModel=${env.geminiModel}, fallbackModel=${env.geminiFallbackModel}, demoMode=${String(env.demoMode)}, sitePasswordEnabled=${String(isSiteLockEnabled(env))})`,
  );

  ensureDirectoryExists(env.uploadDir);
  const db = openDatabase(env.databasePath);
  try {
    const verification = verifyDatabaseStartup(db, env.uploadDir);
    const appliedMigrations = runMigrations(db);
    const referenceSeed = seedReferenceData(db);
    const historySeed = seedHistoryRunsIfEmpty(db, {
      seedRunsPath:
        options.seedRunsPath ?? path.join(REPO_ROOT, 'server', 'data', 'seed_runs.json'),
    });

    const eventBus = new PipelineEventBus();
    const pipelineQueue = new PipelineQueue((runId) =>
      executePipelineRun(db, runId, {
        env,
        eventBus,
        ...options.runnerOptions,
      }),
    );
    const recovery = recoverInterruptedRuns(db, pipelineQueue);
    const orphanedPartsRemoved = purgeOrphanedUploadParts(env.uploadDir);

    console.info(
      `[paypilot] SQLite ready (journal=${verification.journalMode}, migrations=${String(appliedMigrations.length)}, ` +
        `seed=${String(referenceSeed.vendorsInserted)}v/${String(referenceSeed.purchaseOrdersInserted)}po/${String(referenceSeed.settingsInserted)}s/${String(historySeed.inserted)}h, ` +
        `recoveredFailed=${String(recovery.failedRunningRunIds.length)}, recoveredQueued=${String(recovery.reenqueuedRunIds.length)}, orphanedParts=${String(orphanedPartsRemoved)})`,
    );

    const app = createApp(
      {
        db,
        env,
        pipelineQueue,
        eventBus,
      },
      options.appOptions,
    );

    return {
      env,
      db,
      verification,
      appliedMigrationsCount: appliedMigrations.length,
      eventBus,
      pipelineQueue,
      recovery,
      orphanedPartsRemoved,
      app,
    };
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * Compose runtime dependencies and start listening for HTTP traffic.
 */
export function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const runtime = bootstrapServer(options);
  const listenPort = options.port ?? runtime.env.port;

  return new Promise((resolvePromise, rejectPromise) => {
    const onListening = (): void => {
      server.off('error', onStartupError);
      const address = server.address() as AddressInfo | null;
      const port = address?.port ?? listenPort;
      const hostForUrl = options.host ?? '127.0.0.1';
      console.info(`[paypilot] Listening on port ${String(port)}`);

      resolvePromise({
        ...runtime,
        server,
        port,
        baseUrl: `http://${hostForUrl}:${String(port)}`,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.closeAllConnections();
            server.close((err) => {
              void runtime.pipelineQueue.waitForIdle().finally(() => {
                runtime.db.close();
                if (err) closeReject(err);
                else closeResolve();
              });
            });
          }),
      });
    };

    const server = options.host
      ? runtime.app.listen(listenPort, options.host, onListening)
      : runtime.app.listen(listenPort, onListening);

    const onStartupError = (err: Error): void => {
      void runtime.pipelineQueue.waitForIdle().finally(() => {
        runtime.db.close();
        rejectPromise(err);
      });
    };

    server.once('error', onStartupError);
  });
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(import.meta.filename);
  } catch {
    return path.resolve(entry) === path.resolve(import.meta.filename);
  }
}

async function main(): Promise<void> {
  const runtime = await startServer();

  const shutdown = (signal: string): void => {
    console.info(`[paypilot] Received ${signal}, closing server`);
    runtime.server.close(() => {
      void runtime.pipelineQueue.waitForIdle().finally(() => {
        runtime.db.close();
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (isDirectEntrypoint()) {
  void main().catch((err: unknown) => {
    console.error('[paypilot] Fatal startup error:', err);
    process.exit(1);
  });
}
