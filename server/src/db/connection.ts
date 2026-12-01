import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type SqliteDb = Database.Database;

/**
 * Ensure the upload directory exists before startup verification or uploads.
 */
export function ensureDirectoryExists(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

/**
 * Open SQLite with WAL mode and foreign keys enabled.
 */
export function openDatabase(databasePath: string): SqliteDb {
  if (databasePath !== ':memory:') {
    ensureDirectoryExists(path.dirname(databasePath));
  }

  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}
