import type { SqliteDb } from './connection.js';

interface Migration {
  id: string;
  sql: string;
}

const MIGRATIONS: ReadonlyArray<Migration> = [
  {
    id: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS vendors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        aliases TEXT NOT NULL DEFAULT '[]',
        tax_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('approved', 'blocked')),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_vendors_normalized_name
        ON vendors (normalized_name);
      CREATE INDEX IF NOT EXISTS idx_vendors_status
        ON vendors (status);

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL REFERENCES vendors (id),
        currency TEXT NOT NULL DEFAULT 'USD',
        line_items TEXT NOT NULL,
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        valid_from TEXT NOT NULL,
        valid_until TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
        created_at TEXT NOT NULL,
        CHECK (valid_from <= valid_until)
      );

      CREATE INDEX IF NOT EXISTS idx_po_vendor_id
        ON purchase_orders (vendor_id);
      CREATE INDEX IF NOT EXISTS idx_po_status
        ON purchase_orders (status);

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        origin TEXT NOT NULL CHECK (origin IN ('upload', 'sample', 'seed')),
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_hash TEXT,
        vendor_id TEXT REFERENCES vendors (id),
        vendor_name_norm TEXT,
        po_id TEXT REFERENCES purchase_orders (id),
        invoice_number_norm TEXT,
        invoice_date TEXT,
        invoice_total_cents INTEGER,
        decision TEXT CHECK (
          decision IS NULL OR decision IN ('Approve', 'Flag for review', 'Reject', 'Request info')
        ),
        risk_score INTEGER CHECK (
          risk_score IS NULL OR (risk_score >= 0 AND risk_score <= 100)
        ),
        decision_reasons TEXT,
        billed_lines TEXT,
        explanation TEXT,
        vendor_email_draft TEXT,
        reviewer_decision TEXT CHECK (
          reviewer_decision IS NULL OR reviewer_decision IN ('approved', 'rejected')
        ),
        reviewer_note TEXT,
        reviewed_at TEXT,
        settings_snapshot TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_runs_status
        ON runs (status);
      CREATE INDEX IF NOT EXISTS idx_runs_decision
        ON runs (decision);
      CREATE INDEX IF NOT EXISTS idx_runs_po_id
        ON runs (po_id);
      CREATE INDEX IF NOT EXISTS idx_runs_vendor_id
        ON runs (vendor_id);
      CREATE INDEX IF NOT EXISTS idx_runs_vendor_name_norm
        ON runs (vendor_name_norm);
      CREATE INDEX IF NOT EXISTS idx_runs_invoice_number_norm
        ON runs (invoice_number_norm);
      CREATE INDEX IF NOT EXISTS idx_runs_created_at
        ON runs (created_at DESC);

      CREATE TABLE IF NOT EXISTS stage_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
        stage TEXT NOT NULL CHECK (
          stage IN (
            'intake',
            'extraction',
            'normalisation',
            'vendor_check',
            'po_match',
            'rules',
            'decision',
            'explanation'
          )
        ),
        status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed', 'skipped')),
        input TEXT,
        output TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
        UNIQUE (run_id, stage)
      );

      CREATE INDEX IF NOT EXISTS idx_stage_logs_run_id
        ON stage_logs (run_id, id);

      CREATE TABLE IF NOT EXISTS extraction_cache (
        file_hash TEXT NOT NULL,
        extraction_version TEXT NOT NULL,
        model TEXT NOT NULL,
        extracted_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (file_hash, extraction_version)
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '002_vendor_ids_without_hyphen',
    sql: `
      PRAGMA defer_foreign_keys = ON;

      UPDATE purchase_orders
      SET vendor_id = REPLACE(vendor_id, 'VND-', 'VND')
      WHERE vendor_id LIKE 'VND-%'
        AND NOT EXISTS (
          SELECT 1 FROM vendors existing
          WHERE existing.id = REPLACE(purchase_orders.vendor_id, 'VND-', 'VND')
        );

      UPDATE runs
      SET vendor_id = REPLACE(vendor_id, 'VND-', 'VND')
      WHERE vendor_id LIKE 'VND-%'
        AND NOT EXISTS (
          SELECT 1 FROM vendors existing
          WHERE existing.id = REPLACE(runs.vendor_id, 'VND-', 'VND')
        );

      UPDATE vendors
      SET id = REPLACE(id, 'VND-', 'VND')
      WHERE id LIKE 'VND-%'
        AND NOT EXISTS (
          SELECT 1 FROM vendors existing
          WHERE existing.id = REPLACE(vendors.id, 'VND-', 'VND')
        );
    `,
  },
  {
    id: '003_merge_duplicate_legacy_vendor_ids',
    sql: `
      PRAGMA defer_foreign_keys = ON;

      UPDATE purchase_orders
      SET vendor_id = REPLACE(vendor_id, 'VND-', 'VND')
      WHERE vendor_id LIKE 'VND-%';

      UPDATE runs
      SET vendor_id = REPLACE(vendor_id, 'VND-', 'VND')
      WHERE vendor_id LIKE 'VND-%';

      DELETE FROM vendors
      WHERE id LIKE 'VND-%'
        AND EXISTS (
          SELECT 1 FROM vendors existing
          WHERE existing.id = REPLACE(vendors.id, 'VND-', 'VND')
        );

      UPDATE vendors
      SET id = REPLACE(id, 'VND-', 'VND')
      WHERE id LIKE 'VND-%';
    `,
  },
];

/**
 * Apply pending schema migrations transactionally and idempotently.
 */
export function runMigrations(db: SqliteDb): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const existingRows = db
    .prepare('SELECT id FROM _migrations')
    .all() as Array<{ id: string }>;
  const applied = new Set(existingRows.map((row) => row.id));
  const newlyApplied: string[] = [];

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) {
      continue;
    }

    const applyOne = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO _migrations (id, applied_at) VALUES (?, ?)').run(
        migration.id,
        new Date().toISOString(),
      );
    });

    applyOne();
    newlyApplied.push(migration.id);
  }

  return newlyApplied;
}
