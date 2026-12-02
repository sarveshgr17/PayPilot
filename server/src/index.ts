import { realpathSync } from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type express from 'express';
import { createApp, type CreateAppOptions } from './app.js';
import { loadEnv, REPO_ROOT, type AppEnv } from './config/env.js';
import {
  checkpointAndCloseDatabase,
  ensureDirectoryExists,
  openDatabase,
  type SqliteDb,
} from './db/connection.js';
import { verifyDatabaseStartup, type StartupVerificationResult } from './db/health.js';
import { runMigrations } from './db/migrations.js';
import { seedHistoryRunsIfEmpty, seedReferenceData } from './db/seed.js';
import { isSiteLockEnabled } from './middleware/auth.js';
import { PipelineEventBus } from './pipeline/event-bus.js';
import {
  AsyncMutex,
  DEFAULT_PIPELINE_CONCURRENCY,
  PipelineQueue,
} from './pipeline/queue.js';
import { recoverInterruptedRuns, type RecoverySummary } from './pipeline/recovery.js';
import { executePipelineRun, type PipelineRunnerDeps } from './pipeline/runner.js';
import { purgeOrphanedUploadParts } from './services/intake-files.js';

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface StartServerOptions {
  rawEnv?: NodeJS.ProcessEnv;
  host?: string;
  port?: number;
  seedRunsPath?: string;
  shutdownTimeoutMs?: number;
  installSignalHandlers?: boolean;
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
    `[volt] Starting server (env=${env.nodeEnv}, primaryModel=${env.geminiModel}, fallbackModel=${env.geminiFallbackModel}, demoMode=${String(env.demoMode)}, sitePasswordEnabled=${String(isSiteLockEnabled(env))})`,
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
    const ledgerMutex = new AsyncMutex();
    const pipelineConcurrency =
      options.appOptions?.pipelineConcurrency ??
      env.pipelineConcurrency ??
      DEFAULT_PIPELINE_CONCURRENCY;
    const pipelineQueue = new PipelineQueue(
      (runId) =>
        executePipelineRun(db, runId, {
          env,
          eventBus,
          ledgerMutex,
          ...options.runnerOptions,
        }),
      { concurrency: pipelineConcurrency },
    );
    const recovery = recoverInterruptedRuns(db, pipelineQueue);
    const orphanedPartsRemoved = purgeOrphanedUploadParts(env.uploadDir);

    console.info(
      `[volt] SQLite ready (journal=${verification.journalMode}, migrations=${String(appliedMigrations.length)}, ` +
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
  const shutdownTimeoutMs = Math.max(
    0,
    options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  const installSignalHandlers = options.installSignalHandlers ?? false;

  return new Promise((resolvePromise, rejectPromise) => {
    let closePromise: Promise<void> | null = null;
    let cleanupSignalListeners: (() => void) | undefined;

    const onListening = (): void => {
      server.off('error', onStartupError);
      const address = server.address() as AddressInfo | null;
      const port = address?.port ?? listenPort;
      const hostForUrl = options.host ?? '127.0.0.1';
      console.info(`[volt] Listening on port ${String(port)}`);

      const closeServerGracefully = (): Promise<void> => {
        if (closePromise) {
          return closePromise;
        }

        closePromise = new Promise<void>((closeResolve, closeReject) => {
          runtime.pipelineQueue.close();

          const closeHttpServer = new Promise<Error | null>((resolveHttp) => {
            server.close((err) => {
              resolveHttp(err ?? null);
            });
            if (typeof server.closeIdleConnections === 'function') {
              server.closeIdleConnections();
            }
            server.closeAllConnections();
          });

          void closeHttpServer.then(async (httpErr) => {
            try {
              await runtime.pipelineQueue.waitForIdle(shutdownTimeoutMs);
            } finally {
              checkpointAndCloseDatabase(runtime.db);
              cleanupSignalListeners?.();
            }

            if (
              httpErr &&
              (httpErr as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING'
            ) {
              closeReject(httpErr);
            } else {
              closeResolve();
            }
          });
        });

        return closePromise;
      };

      if (installSignalHandlers) {
        let shutdownTriggered = false;
        const handleSignal = (signal: 'SIGINT' | 'SIGTERM'): void => {
          if (shutdownTriggered) {
            return;
          }
          shutdownTriggered = true;
          console.info(
            JSON.stringify({
              level: 'info',
              event: 'server_shutdown',
              signal,
              timestamp: new Date().toISOString(),
            }),
          );
          void closeServerGracefully()
            .then(() => {
              process.exitCode = 0;
            })
            .catch((shutdownErr: unknown) => {
              console.error(
                JSON.stringify({
                  level: 'error',
                  event: 'server_shutdown_error',
                  signal,
                  message:
                    shutdownErr instanceof Error
                      ? shutdownErr.message
                      : 'Shutdown failure',
                  timestamp: new Date().toISOString(),
                }),
              );
              process.exitCode = 1;
            });
        };

        const onSigint = (): void => handleSignal('SIGINT');
        const onSigterm = (): void => handleSignal('SIGTERM');
        cleanupSignalListeners = () => {
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
        };
        process.on('SIGINT', onSigint);
        process.on('SIGTERM', onSigterm);
      }

      resolvePromise({
        ...runtime,
        server,
        port,
        baseUrl: `http://${hostForUrl}:${String(port)}`,
        close: closeServerGracefully,
      });
    };

    const server = options.host
      ? runtime.app.listen(listenPort, options.host, onListening)
      : runtime.app.listen(listenPort, onListening);

    const onStartupError = (err: Error): void => {
      runtime.pipelineQueue.close();
      void runtime.pipelineQueue.waitForIdle(shutdownTimeoutMs).finally(() => {
        checkpointAndCloseDatabase(runtime.db);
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
  await startServer({ installSignalHandlers: true });
}

if (isDirectEntrypoint()) {
  void main().catch((err: unknown) => {
    console.error('[volt] Fatal startup error:', err);
    process.exit(1);
  });
}
