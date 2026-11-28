import { constants, accessSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { SqliteDb } from './connection.js';

export interface StartupVerificationResult {
  journalMode: string;
  wal: boolean;
  checkedAt: string;
}

export interface ReadHealthResult {
  ok: boolean;
  wal: boolean;
}

/**
 * Run a one-time SQLite write/read roundtrip and verify upload directory writability on startup.
 */
export function verifyDatabaseStartup(
  db: SqliteDb,
  uploadDir: string,
): StartupVerificationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _startup_probe (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      checked_at TEXT NOT NULL
    )
  `);

  const now = new Date().toISOString();
  const runRoundtrip = db.transaction((timestamp: string): string => {
    db.prepare(
      'INSERT OR REPLACE INTO _startup_probe (id, checked_at) VALUES (1, ?)',
    ).run(timestamp);

    const row = db
      .prepare('SELECT checked_at FROM _startup_probe WHERE id = 1')
      .get() as { checked_at: string } | undefined;

    if (!row || row.checked_at !== timestamp) {
      throw new Error('SQLite startup read/write verification mismatch');
    }
    return row.checked_at;
  });

  const checkedAt = runRoundtrip(now);
  const journalMode = String(
    db.pragma('journal_mode', { simple: true }),
  ).toLowerCase();

  accessSync(uploadDir, constants.R_OK | constants.W_OK);
  const probeFile = path.join(uploadDir, `.startup-probe-${process.pid}`);
  writeFileSync(probeFile, checkedAt, 'utf8');
  unlinkSync(probeFile);

  return {
    journalMode,
    wal: journalMode === 'wal',
    checkedAt,
  };
}

/**
 * Perform a lightweight read-only check for /api/health polls.
 */
export function checkDatabaseReadHealth(db: SqliteDb): ReadHealthResult {
  try {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    const journalMode = String(
      db.pragma('journal_mode', { simple: true }),
    ).toLowerCase();
    return {
      ok: row?.ok === 1,
      wal: journalMode === 'wal',
    };
  } catch {
    return {
      ok: false,
      wal: false,
    };
  }
}
