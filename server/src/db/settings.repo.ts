import {
  SettingKeySchema,
  SettingsMapSchema,
  type SettingKey,
  type SettingsMap,
} from '@paypilot/shared';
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

/**
 * Read a single setting by key.
 */
export function getSetting<K extends SettingKey>(
  db: SqliteDb,
  key: K,
): SettingsMap[K] {
  const all = getAllSettings(db);
  return all[key];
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

    for (const [key, val] of Object.entries(patch)) {
      if (val !== undefined) {
        merged[key] = val;
      }
    }

    const validated = SettingsMapSchema.parse(merged);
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

    return validated;
  });

  return tx();
}

/**
 * Restore all settings keys to their specification defaults.
 */
export function restoreDefaultSettings(
  db: SqliteDb,
  updatedAt: string = new Date().toISOString(),
): SettingsMap {
  const tx = db.transaction((): SettingsMap => {
    const stmt = db.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`,
    );

    for (const key of SettingKeySchema.options) {
      stmt.run(key, JSON.stringify(DEFAULT_SETTINGS[key]), updatedAt);
    }

    return { ...DEFAULT_SETTINGS };
  });

  return tx();
}
