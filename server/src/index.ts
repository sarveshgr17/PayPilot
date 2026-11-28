import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { ensureDirectoryExists, openDatabase } from './db/connection.js';
import { verifyDatabaseStartup } from './db/health.js';

function main(): void {
  const env = loadEnv();

  console.info(
    `[paypilot] Starting server (env=${env.nodeEnv}, primaryModel=${env.geminiModel}, fallbackModel=${env.geminiFallbackModel}, demoMode=${String(env.demoMode)})`,
  );

  ensureDirectoryExists(env.uploadDir);
  const db = openDatabase(env.databasePath);
  const verification = verifyDatabaseStartup(db, env.uploadDir);

  console.info(
    `[paypilot] SQLite startup check passed (journalMode=${verification.journalMode}, wal=${String(verification.wal)}, checkedAt=${verification.checkedAt})`,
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
