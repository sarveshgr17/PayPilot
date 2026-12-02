import {
  SettingKeySchema,
  SettingsMapSchema,
  type SettingKey,
  type SettingsMap,
} from '@volt/shared';
import type { SqliteDb } from './connection.js';
import { DEFAULT_SETTINGS } from './seed-data.js';

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

/**
 * Read and validate all settings as a typed SettingsMap.
 */
export function getAllSettings(db: SqliteDb): SettingsMap {
  const rows = db
    .prepare('SELECT key, value, updated_at FROM settings')
    .all() as SettingRow[];

  const rawMap: Record<string, unknown> = {};
  for (const row of rows) {
    const key = SettingKeySchema.safeParse(row.key);
    if (key.success) {
      rawMap[key.data] = JSON.parse(row.value) as unknown;
    }
  }

  return SettingsMapSchema.parse(rawMap);
}

export function getSetting<K extends SettingKey>(
  db: SqliteDb,
  key: K,
): SettingsMap[K] {
  const all = getAllSettings(db);
  return all[key];
}

export class SettingsValidationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'SettingsValidationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function readMergedSettingsRows(db: SqliteDb): Record<string, unknown> {
  const existingRows = db
    .prepare('SELECT key, value, updated_at FROM settings')
    .all() as SettingRow[];

  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of existingRows) {
    const parsedKey = SettingKeySchema.safeParse(row.key);
    if (parsedKey.success) {
      merged[parsedKey.data] = JSON.parse(row.value) as unknown;
    }
  }
  return merged;
}

function writeSettingsMap(
  db: SqliteDb,
  validated: SettingsMap,
  updatedAt: string,
): void {
  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  );

  for (const key of SettingKeySchema.options) {
    stmt.run(key, JSON.stringify(validated[key]), updatedAt);
  }
}

/**
 * Update one or more settings transactionally after validating the resulting map.
 */
export function upsertSettings(
  db: SqliteDb,
  patch: Partial<SettingsMap>,
  updatedAt: string = new Date().toISOString(),
): SettingsMap {
  const tx = db.transaction((): SettingsMap => {
    const merged = readMergedSettingsRows(db);

    for (const [key, val] of Object.entries(patch)) {
      if (val !== undefined) {
        merged[key] = val;
      }
    }

    const validated = SettingsMapSchema.parse(merged);
    writeSettingsMap(db, validated, updatedAt);
    return validated;
  });

  return tx();
}

/**
 * Validate cross-field threshold invariants against current DB settings and persist updates atomically.
 */
export function updateSettingsValidated(
  db: SqliteDb,
  patch: Partial<SettingsMap>,
  updatedAt: string = new Date().toISOString(),
): SettingsMap {
  const tx = db.transaction((): SettingsMap => {
    const merged = readMergedSettingsRows(db);

    for (const [key, val] of Object.entries(patch)) {
      if (val !== undefined) {
        merged[key] = val;
      }
    }

    const validated = SettingsMapSchema.parse(merged);
    if (
      validated.vendor_match_lookalike_threshold >=
      validated.vendor_match_probable_threshold
    ) {
      throw new SettingsValidationError(
        400,
        'INVALID_REQUEST',
        'vendor_match_lookalike_threshold must be strictly less than vendor_match_probable_threshold',
      );
    }

    writeSettingsMap(db, validated, updatedAt);
    return validated;
  });

  return tx.immediate();
}

/**
 * Restore all settings keys to their specification defaults.
 */
export function restoreDefaultSettings(
  db: SqliteDb,
  updatedAt: string = new Date().toISOString(),
): SettingsMap {
  const tx = db.transaction((): SettingsMap => {
    writeSettingsMap(db, DEFAULT_SETTINGS, updatedAt);
    return { ...DEFAULT_SETTINGS };
  });

  return tx();
}
