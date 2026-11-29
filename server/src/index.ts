import path from 'node:path';
import { createApp } from './app.js';
import { loadEnv, REPO_ROOT } from './config/env.js';
import { ensureDirectoryExists, openDatabase } from './db/connection.js';
import { verifyDatabaseStartup } from './db/health.js';
import { runMigrations } from './db/migrations.js';
import { seedHistoryRunsIfEmpty, seedReferenceData } from './db/seed.js';

function main(): void {
  const env = loadEnv();

  console.info(
    `[paypilot] Starting server (env=${env.nodeEnv}, primaryModel=${env.geminiModel}, fallbackModel=${env.geminiFallbackModel}, demoMode=${String(env.demoMode)})`,
  );

  ensureDirectoryExists(env.uploadDir);
  const db = openDatabase(env.databasePath);
  const verification = verifyDatabaseStartup(db, env.uploadDir);
  const appliedMigrations = runMigrations(db);
  const referenceSeed = seedReferenceData(db);
  const historySeed = seedHistoryRunsIfEmpty(db, {
    seedRunsPath: path.join(REPO_ROOT, 'server', 'data', 'seed_runs.json'),
  });

  console.info(
    `[paypilot] SQLite ready (journalMode=${verification.journalMode}, wal=${String(verification.wal)}, migrationsApplied=${String(appliedMigrations.length)}, vendorsInserted=${String(referenceSeed.vendorsInserted)}, posInserted=${String(referenceSeed.purchaseOrdersInserted)}, settingsInserted=${String(referenceSeed.settingsInserted)}, historyInserted=${String(historySeed.inserted)})`,
  );

  const app = createApp(db, env);
  const server = app.listen(env.port, () => {
    console.info(`[paypilot] Listening on port ${String(env.port)}`);
  });

  const shutdown = (signal: string): void => {
    console.info(`[paypilot] Received ${signal}, closing server`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
