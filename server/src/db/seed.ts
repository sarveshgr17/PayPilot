import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  SeedRunEntrySchema,
  SettingKeySchema,
  type SeedRunEntry,
} from '@paypilot/shared';
import { REPO_ROOT } from '../config/env.js';
import type { SqliteDb } from './connection.js';
import { insertPurchaseOrderIfAbsent } from './purchase-orders.repo.js';
import { countRuns } from './runs.repo.js';
import {
  DEFAULT_SETTINGS,
  SEED_PURCHASE_ORDERS,
  SEED_VENDORS,
} from './seed-data.js';
import { restoreDefaultSettings } from './settings.repo.js';
import { insertVendorIfAbsent } from './vendors.repo.js';

export interface ReferenceSeedSummary {
  vendorsInserted: number;
  purchaseOrdersInserted: number;
  settingsInserted: number;
}

export interface HistorySeedOptions {
  seedRunsPath?: string;
  resolveFilePath?: (storedPath: string) => string;
}

export interface HistorySeedResult {
  inserted: number;
  skippedReason: 'runs_not_empty' | 'seed_file_missing' | 'missing_pdf_files' | null;
}

function defaultResolveSeedFile(storedPath: string): string {
  return path.isAbsolute(storedPath)
    ? storedPath
    : path.resolve(REPO_ROOT, storedPath);
}

function loadValidatedHistoryEntries(
  options: HistorySeedOptions,
): { entries: SeedRunEntry[]; skippedReason: HistorySeedResult['skippedReason'] } {
  const seedRunsPath = options.seedRunsPath;
  if (!seedRunsPath || !existsSync(seedRunsPath)) {
    return { entries: [], skippedReason: 'seed_file_missing' };
  }

  const rawText = readFileSync(seedRunsPath, 'utf8');
  const entries = SeedRunEntrySchema.array().parse(JSON.parse(rawText));
  const resolveFilePath = options.resolveFilePath ?? defaultResolveSeedFile;

  for (const entry of entries) {
    const resolved = resolveFilePath(entry.file_path);
    if (!existsSync(resolved)) {
      return { entries: [], skippedReason: 'missing_pdf_files' };
    }
  }

  return { entries, skippedReason: null };
}

function insertHistoryEntries(db: SqliteDb, entries: ReadonlyArray<SeedRunEntry>): number {
  const insertRunStmt = db.prepare(
    `INSERT INTO runs (
       id, status, origin, file_name, file_path, file_hash,
       vendor_id, vendor_name_norm, po_id, invoice_number_norm,
       invoice_date, invoice_total_cents, decision, risk_score,
       decision_reasons, billed_lines, explanation, vendor_email_draft,
       reviewer_decision, reviewer_note, reviewed_at, settings_snapshot,
       error_message, created_at, completed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const insertStageStmt = db.prepare(
    `INSERT INTO stage_logs (
       run_id, stage, status, input, output, error, started_at, ended_at, duration_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let inserted = 0;
  for (const entry of entries) {
    insertRunStmt.run(
      entry.id,
      entry.status,
      entry.origin,
      entry.file_name,
      entry.file_path,
      entry.file_hash,
      entry.vendor_id,
      entry.vendor_name_norm,
      entry.po_id,
      entry.invoice_number_norm,
      entry.invoice_date,
      entry.invoice_total_cents,
      entry.decision,
      entry.risk_score,
      entry.decision_reasons !== null ? JSON.stringify(entry.decision_reasons) : null,
      entry.billed_lines !== null ? JSON.stringify(entry.billed_lines) : null,
      entry.explanation,
      entry.vendor_email_draft,
      entry.reviewer_decision,
      entry.reviewer_note,
      entry.reviewed_at,
      JSON.stringify(entry.settings_snapshot),
      entry.error_message,
      entry.created_at,
      entry.completed_at,
    );

    for (const log of entry.stage_logs) {
      insertStageStmt.run(
        entry.id,
        log.stage,
        log.status,
        log.input !== null ? JSON.stringify(log.input) : null,
        log.output !== null ? JSON.stringify(log.output) : null,
        log.error,
        log.started_at,
        log.ended_at,
        log.duration_ms,
      );
    }

    inserted += 1;
  }

  return inserted;
}

function insertSeedReferenceRecords(db: SqliteDb): ReferenceSeedSummary {
  let vendorsInserted = 0;
  for (const vendor of SEED_VENDORS) {
    if (insertVendorIfAbsent(db, vendor)) {
      vendorsInserted += 1;
    }
  }

  let purchaseOrdersInserted = 0;
  for (const po of SEED_PURCHASE_ORDERS) {
    if (insertPurchaseOrderIfAbsent(db, po)) {
      purchaseOrdersInserted += 1;
    }
  }

  const now = new Date().toISOString();
  const insertSettingStmt = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)`,
  );

  let settingsInserted = 0;
  for (const key of SettingKeySchema.options) {
    const info = insertSettingStmt.run(
      key,
      JSON.stringify(DEFAULT_SETTINGS[key]),
      now,
    );
    if (info.changes > 0) {
      settingsInserted += 1;
    }
  }

  return {
    vendorsInserted,
    purchaseOrdersInserted,
    settingsInserted,
  };
}

/**
 * Transactionally and idempotently seed reference vendors, POs, and default settings.
 */
export function seedReferenceData(db: SqliteDb): ReferenceSeedSummary {
  const tx = db.transaction((): ReferenceSeedSummary => insertSeedReferenceRecords(db));
  return tx();
}

/**
 * Insert pre-warmed history runs only when the runs table is empty and all
 * referenced static PDF files exist on disk.
 */
export function seedHistoryRunsIfEmpty(
  db: SqliteDb,
  options: HistorySeedOptions = {},
): HistorySeedResult {
  if (countRuns(db) > 0) {
    return { inserted: 0, skippedReason: 'runs_not_empty' };
  }

  const { entries, skippedReason } = loadValidatedHistoryEntries(options);
  if (skippedReason !== null) {
    return { inserted: 0, skippedReason };
  }

  const tx = db.transaction((): HistorySeedResult => {
    if (countRuns(db) > 0) {
      return { inserted: 0, skippedReason: 'runs_not_empty' };
    }
    const inserted = insertHistoryEntries(db, entries);
    return { inserted, skippedReason: null };
  });

  return tx();
}

/**
 * Clear runs and stage logs, delete user-created purchase orders then user-created vendors
 * (preserving seed records identified via SEED_VENDORS and SEED_PURCHASE_ORDERS),
 * restore default settings, reseed missing reference rows, and reseed history if available.
 */
export function resetDemoData(
  db: SqliteDb,
  options: HistorySeedOptions = {},
): HistorySeedResult {
  const { entries, skippedReason } = loadValidatedHistoryEntries(options);
  const seedPoIds = SEED_PURCHASE_ORDERS.map((po) => po.id);
  const seedVendorIds = SEED_VENDORS.map((v) => v.id);

  const tx = db.transaction((): HistorySeedResult => {
    db.prepare('DELETE FROM stage_logs').run();
    db.prepare('DELETE FROM runs').run();

    if (seedPoIds.length > 0) {
      const poPlaceholders = seedPoIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM purchase_orders WHERE id NOT IN (${poPlaceholders})`).run(
        ...seedPoIds,
      );
    } else {
      db.prepare('DELETE FROM purchase_orders').run();
    }

    if (seedVendorIds.length > 0) {
      const vendorPlaceholders = seedVendorIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM vendors WHERE id NOT IN (${vendorPlaceholders})`).run(
        ...seedVendorIds,
      );
    } else {
      db.prepare('DELETE FROM vendors').run();
    }

    restoreDefaultSettings(db);
    insertSeedReferenceRecords(db);

    if (skippedReason !== null) {
      return { inserted: 0, skippedReason };
    }

    const inserted = insertHistoryEntries(db, entries);
    return { inserted, skippedReason: null };
  });

  return tx();
}
