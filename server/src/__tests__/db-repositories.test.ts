import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractedInvoice, NormalisedInvoice, RuleResult } from '@volt/shared';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { getCachedExtraction, putCachedExtraction } from '../db/extraction-cache.repo.js';
import { runMigrations } from '../db/migrations.js';
import {
  getPurchaseOrderBillingLedger,
  getPurchaseOrderById,
  getPurchaseOrderWithBalanceById,
  insertPurchaseOrderIfAbsent,
  listPurchaseOrders,
  listPurchaseOrdersWithBalances,
} from '../db/purchase-orders.repo.js';
import {
  countRuns,
  createRun,
  findDuplicateCandidates,
  getRunById,
  getRunDetailById,
  getRunStats,
  listRuns,
  updateRun,
} from '../db/runs.repo.js';
import { DEFAULT_SETTINGS } from '../db/seed-data.js';
import {
  resetDemoData,
  seedHistoryRunsIfEmpty,
  seedReferenceData,
} from '../db/seed.js';
import { getAllSettings, restoreDefaultSettings, upsertSettings } from '../db/settings.repo.js';
import {
  completeStageLog,
  listStageLogsByRunId,
  markRemainingStagesSkipped,
  upsertStageRunning,
} from '../db/stage-logs.repo.js';
import { getVendorById, listVendors } from '../db/vendors.repo.js';

function createSampleExtractedInvoice(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendor_name: { value: 'Summit Cloud Infrastructure Ltd', found: true, confidence: 0.98 },
    vendor_address: { value: '100 Market St, San Francisco, CA', found: true, confidence: 0.94 },
    vendor_tax_id: { value: '63-9184720', found: true, confidence: 0.97 },
    invoice_number: { value: 'INV-4001', found: true, confidence: 0.99 },
    invoice_date: { value: '2026-10-15', found: true, confidence: 0.99 },
    due_date: { value: '2026-11-14', found: true, confidence: 0.95 },
    currency: { value: 'USD', found: true, confidence: 0.99 },
    subtotal: { value: 4000, found: true, confidence: 0.99 },
    tax_amount: { value: 0, found: true, confidence: 0.99 },
    tax_rate: { value: 0, found: true, confidence: 0.99 },
    total: { value: 4000, found: true, confidence: 0.99 },
    po_references: ['PO-2026-1004'],
    line_items: [
      {
        description: 'Managed Compute Node Allocation',
        quantity: 40,
        unit_price: 100,
        amount: 4000,
      },
    ],
    consistency_evidence: [],
    ...overrides,
  };
}

function createSampleNormalisedInvoice(extracted: ExtractedInvoice): NormalisedInvoice {
  return {
    ...extracted,
    subtotal_cents: 400_000,
    tax_cents: 0,
    total_cents: 400_000,
    line_items: extracted.line_items.map((item) => ({
      ...item,
      description_norm: item.description.toLowerCase(),
      unit_price_e4: item.unit_price !== null ? Math.round(item.unit_price * 10_000) : null,
      amount_cents: Math.round(item.amount * 100),
    })),
    vendor_name_norm: 'summit cloud infrastructure',
    vendor_tax_id_norm: '639184720',
    invoice_number_norm: 'INV4001',
    po_reference_norm: 'PO-2026-1004',
    po_references_norm: ['PO-2026-1004'],
    currency_iso: 'USD',
    invoice_date_iso: '2026-10-15',
    invoice_date_ambiguous: false,
    due_date_iso: '2026-11-14',
    due_date_ambiguous: false,
    notes: [],
    consistency_findings: [],
  };
}

describe('Database migrations, repositories, and seed data', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];

  function createIsolatedDb(): { db: SqliteDb; tempDir: string } {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'volt-phase1-'));
    tempDirs.push(tempDir);
    const db = openDatabase(path.join(tempDir, 'test.db'));
    dbs.push(db);
    return { db, tempDir };
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs migrations idempotently and enforces schema constraints and foreign keys', () => {
    const { db } = createIsolatedDb();

    const first = runMigrations(db);
    expect(first).toEqual([
      '001_initial_schema',
      '002_vendor_ids_without_hyphen',
      '003_merge_duplicate_legacy_vendor_ids',
    ]);

    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    expect(tables).toEqual(
      expect.arrayContaining([
        '_migrations',
        'extraction_cache',
        'purchase_orders',
        'runs',
        'settings',
        'stage_logs',
        'vendors',
      ]),
    );

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    expect(indexes).toEqual([
      'idx_po_status',
      'idx_po_vendor_id',
      'idx_runs_created_at',
      'idx_runs_decision',
      'idx_runs_invoice_number_norm',
      'idx_runs_po_id',
      'idx_runs_status',
      'idx_runs_vendor_id',
      'idx_runs_vendor_name_norm',
      'idx_stage_logs_run_id',
      'idx_vendors_normalized_name',
      'idx_vendors_status',
    ]);

    const fkPragma = db.pragma('foreign_keys', { simple: true });
    expect(fkPragma).toBe(1);

    seedReferenceData(db);

    // Re-running migrations must be a no-op and preserve existing data.
    const second = runMigrations(db);
    expect(second).toEqual([]);

    // Verify 002_vendor_ids_without_hyphen migrates legacy VND-### IDs across vendors, POs, and runs
    db.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
      VALUES ('VND-888', 'Legacy Hyphen Supplier Inc', 'legacy hyphen supplier', '[]', '123456789', 'approved', '2026-01-01T00:00:00.000Z');
      INSERT INTO purchase_orders (id, vendor_id, currency, line_items, subtotal_cents, tax_cents, total_cents, valid_from, valid_until, status, created_at)
      VALUES ('PO-LEGACY-888', 'VND-888', 'USD', '[]', 1000, 0, 1000, '2026-01-01', '2027-01-01', 'open', '2026-01-01T00:00:00.000Z');
      DELETE FROM _migrations WHERE id = '002_vendor_ids_without_hyphen';
      PRAGMA foreign_keys = ON;
    `);
    db.prepare(
      `INSERT INTO runs (id, status, origin, file_name, file_path, vendor_id, settings_snapshot, created_at)
       VALUES ('run-legacy-888', 'completed', 'sample', 'legacy.pdf', 'legacy.pdf', ?, ?, '2026-01-01T00:00:00.000Z')`,
    ).run('VND-888', JSON.stringify(DEFAULT_SETTINGS));
    const migrated = runMigrations(db);
    expect(migrated).toEqual(['002_vendor_ids_without_hyphen']);
    expect(getVendorById(db, 'VND888')?.name).toBe('Legacy Hyphen Supplier Inc');
    expect(getVendorById(db, 'VND-888')).toBeNull();
    expect(getPurchaseOrderById(db, 'PO-LEGACY-888')?.vendor_id).toBe('VND888');
    expect(getRunById(db, 'run-legacy-888')?.vendor_id).toBe('VND888');
    db.exec(`
      DELETE FROM runs WHERE id = 'run-legacy-888';
      DELETE FROM purchase_orders WHERE id = 'PO-LEGACY-888';
      DELETE FROM vendors WHERE id = 'VND888';
    `);
    expect(listVendors(db)).toHaveLength(13);

    // Verify 003_merge_duplicate_legacy_vendor_ids heals colliding VND-### + VND### twins and uncolliding VND-### rows
    db.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
      VALUES
        ('VND777', 'Duplicate Twin Corp', 'duplicate twin', '[]', '777777777', 'approved', '2026-01-01T00:00:00.000Z'),
        ('VND-777', 'Duplicate Twin Corp', 'duplicate twin', '[]', '777777777', 'approved', '2026-01-01T00:00:00.000Z'),
        ('VND-776', 'Solo Legacy Corp', 'solo legacy', '[]', '776776776', 'approved', '2026-01-01T00:00:00.000Z');
      INSERT INTO purchase_orders (id, vendor_id, currency, line_items, subtotal_cents, tax_cents, total_cents, valid_from, valid_until, status, created_at)
      VALUES ('PO-DUP-777', 'VND-777', 'USD', '[]', 1000, 0, 1000, '2026-01-01', '2027-01-01', 'open', '2026-01-01T00:00:00.000Z');
      DELETE FROM _migrations WHERE id = '003_merge_duplicate_legacy_vendor_ids';
      PRAGMA foreign_keys = ON;
    `);
    db.prepare(
      `INSERT INTO runs (id, status, origin, file_name, file_path, vendor_id, settings_snapshot, created_at)
       VALUES ('run-dup-777', 'completed', 'sample', 'dup.pdf', 'dup.pdf', ?, ?, '2026-01-01T00:00:00.000Z')`,
    ).run('VND-777', JSON.stringify(DEFAULT_SETTINGS));
    const merged = runMigrations(db);
    expect(merged).toEqual(['003_merge_duplicate_legacy_vendor_ids']);
    expect(getVendorById(db, 'VND-777')).toBeNull();
    expect(getVendorById(db, 'VND777')?.name).toBe('Duplicate Twin Corp');
    expect(getVendorById(db, 'VND-776')).toBeNull();
    expect(getVendorById(db, 'VND776')?.name).toBe('Solo Legacy Corp');
    expect(getPurchaseOrderById(db, 'PO-DUP-777')?.vendor_id).toBe('VND777');
    expect(getRunById(db, 'run-dup-777')?.vendor_id).toBe('VND777');
    db.exec(`
      DELETE FROM runs WHERE id = 'run-dup-777';
      DELETE FROM purchase_orders WHERE id = 'PO-DUP-777';
      DELETE FROM vendors WHERE id IN ('VND777', 'VND776');
    `);
    expect(listVendors(db)).toHaveLength(13);

    // Constraint checks: invalid vendor status, negative PO amount, invalid FK.
    expect(() =>
      db
        .prepare(
          `INSERT INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
           VALUES ('VND-BAD', 'Bad', 'bad', '[]', NULL, 'suspended', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO purchase_orders (
             id, vendor_id, currency, line_items, subtotal_cents, tax_cents, total_cents,
             valid_from, valid_until, status, created_at
           ) VALUES ('PO-BAD', 'VND-MISSING', 'USD', '[]', 0, 0, 0, '2026-01-01', '2026-12-31', 'open', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO purchase_orders (
             id, vendor_id, currency, line_items, subtotal_cents, tax_cents, total_cents,
             valid_from, valid_until, status, created_at
           ) VALUES ('PO-DATE-BAD', 'VND001', 'USD', '[]', 100, 0, 100, '2026-12-31', '2026-01-01', 'open', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow();

    // Direct runs CHECK and foreign-key constraint checks.
    const settingsJson = JSON.stringify(DEFAULT_SETTINGS);
    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, settings_snapshot, created_at)
           VALUES ('run-bad-status', 'pending', 'upload', 'a.pdf', 'a.pdf', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, settings_snapshot, created_at)
           VALUES ('run-bad-origin', 'queued', 'email', 'a.pdf', 'a.pdf', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, decision, settings_snapshot, created_at)
           VALUES ('run-bad-decision', 'completed', 'upload', 'a.pdf', 'a.pdf', 'Maybe', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, risk_score, settings_snapshot, created_at)
           VALUES ('run-bad-risk', 'completed', 'upload', 'a.pdf', 'a.pdf', 101, ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, reviewer_decision, settings_snapshot, created_at)
           VALUES ('run-bad-review', 'completed', 'upload', 'a.pdf', 'a.pdf', 'pending', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, vendor_id, settings_snapshot, created_at)
           VALUES ('run-bad-vendor-fk', 'completed', 'upload', 'a.pdf', 'a.pdf', 'VND-NONEXISTENT', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    expect(() =>
      db
        .prepare(
          `INSERT INTO runs (id, status, origin, file_name, file_path, po_id, settings_snapshot, created_at)
           VALUES ('run-bad-po-fk', 'completed', 'upload', 'a.pdf', 'a.pdf', 'PO-NONEXISTENT', ?, '2026-11-01T00:00:00.000Z')`,
        )
        .run(settingsJson),
    ).toThrow();

    // stage_logs UNIQUE(run_id, stage) and ON DELETE CASCADE.
    createRun(db, {
      id: 'run-cascade-1',
      origin: 'upload',
      file_name: 'inv.pdf',
      file_path: 'uploads/inv.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
    });
    upsertStageRunning(db, 'run-cascade-1', 'intake', { file_name: 'inv.pdf' }, '2026-11-01T00:00:00.000Z');
    expect(() =>
      db
        .prepare(
          `INSERT INTO stage_logs (run_id, stage, status, started_at)
           VALUES ('run-cascade-1', 'intake', 'running', '2026-11-01T00:00:01.000Z')`,
        )
        .run(),
    ).toThrow();

    db.prepare('DELETE FROM runs WHERE id = ?').run('run-cascade-1');
    expect(listStageLogsByRunId(db, 'run-cascade-1')).toHaveLength(0);
  });

  it('seeds vendors, POs, and all 10 settings idempotently with spec scenario isolation', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);

    const firstSeed = seedReferenceData(db);
    expect(firstSeed).toEqual({
      vendorsInserted: 13,
      purchaseOrdersInserted: 13,
      settingsInserted: 10,
    });

    const secondSeed = seedReferenceData(db);
    expect(secondSeed).toEqual({
      vendorsInserted: 0,
      purchaseOrdersInserted: 0,
      settingsInserted: 0,
    });

    expect(listVendors(db)).toHaveLength(13);
    expect(listPurchaseOrders(db)).toHaveLength(13);
    expect(getAllSettings(db)).toEqual(DEFAULT_SETTINGS);

    // Cross-check key spec scenario and reference records.
    expect(getVendorById(db, 'VND008')?.status).toBe('blocked');
    expect(getVendorById(db, 'VND009')?.tax_id).toBeNull();
    expect(getPurchaseOrderById(db, 'PO-2026-1001')?.vendor_id).toBe('VND001');
    expect(getPurchaseOrderById(db, 'PO-2026-1004')).toMatchObject({
      vendor_id: 'VND004',
      total_cents: 1_000_000,
      tax_cents: 0,
      status: 'open',
    });
    expect(getPurchaseOrderById(db, 'PO-2026-1005')?.vendor_id).toBe('VND006'); // Scenario 6 Vendor F
    expect(getPurchaseOrderById(db, 'PO-2026-1006')?.vendor_id).toBe('VND005'); // Scenario 7 Vendor E
    expect(getPurchaseOrderById(db, 'PO-2026-1007')?.vendor_id).toBe('VND007'); // Scenario 8 Vendor G
    expect(getPurchaseOrderById(db, 'PO-2026-1008')?.status).toBe('closed');
    expect(getPurchaseOrderById(db, 'PO-2026-1009')?.valid_until).toBe('2025-12-31');
    expect(countRuns(db)).toBe(0);

    // Modifying an existing setting must survive re-seeding without duplicates.
    upsertSettings(db, { tolerance_bps: 450 });
    expect(seedReferenceData(db)).toEqual({
      vendorsInserted: 0,
      purchaseOrdersInserted: 0,
      settingsInserted: 0,
    });
    expect(getAllSettings(db).tolerance_bps).toBe(450);
    expect(listVendors(db)).toHaveLength(13);
    expect(listPurchaseOrders(db)).toHaveLength(13);
  });

  it('computes PO billing strictly from completed qualifying runs and preserves negative balances', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    const addRun = (
      id: string,
      opts: {
        status: 'queued' | 'running' | 'completed' | 'failed';
        decision: 'Approve' | 'Flag for review' | 'Reject' | 'Request info' | null;
        reviewerDecision: 'approved' | 'rejected' | null;
        amountCents: number;
        quantity: number;
      },
    ): void => {
      createRun(db, {
        id,
        origin: 'upload',
        file_name: `${id}.pdf`,
        file_path: `uploads/${id}.pdf`,
        settings_snapshot: DEFAULT_SETTINGS,
        created_at: `2026-11-01T00:00:0${id.slice(-1)}Z`,
      });
      updateRun(db, id, {
        status: opts.status,
        vendor_id: 'VND004',
        vendor_name_norm: 'summit cloud infrastructure',
        po_id: 'PO-2026-1004',
        invoice_number_norm: `INV-${id}`,
        invoice_date: '2026-11-01',
        invoice_total_cents: opts.amountCents,
        decision: opts.decision,
        reviewer_decision: opts.reviewerDecision,
        billed_lines: [
          { po_line_number: 1, quantity: opts.quantity, amount_cents: opts.amountCents },
        ],
        completed_at: opts.status === 'completed' ? '2026-11-01T00:01:00.000Z' : null,
      });
    };

    // Qualifies: completed Approve (unreviewed) -> +400_000, +40 units
    addRun('run-1', { status: 'completed', decision: 'Approve', reviewerDecision: null, amountCents: 400_000, quantity: 40 });
    // Qualifies: completed Approve + reviewer approved -> +350_000, +35 units
    addRun('run-2', { status: 'completed', decision: 'Approve', reviewerDecision: 'approved', amountCents: 350_000, quantity: 35 });
    // Excludes: completed Approve + reviewer rejected
    addRun('run-3', { status: 'completed', decision: 'Approve', reviewerDecision: 'rejected', amountCents: 100_000, quantity: 10 });
    // Excludes: completed Flag for review (unreviewed)
    addRun('run-4', { status: 'completed', decision: 'Flag for review', reviewerDecision: null, amountCents: 100_000, quantity: 10 });
    // Qualifies: completed Flag for review + reviewer approved -> +300_000, +30 units (pushes total to 1,050,000 -> -50,000 remaining!)
    addRun('run-5', { status: 'completed', decision: 'Flag for review', reviewerDecision: 'approved', amountCents: 300_000, quantity: 30 });
    // Excludes: Reject (even if reviewer_decision = 'approved')
    addRun('run-6', { status: 'completed', decision: 'Reject', reviewerDecision: 'approved', amountCents: 50_000, quantity: 5 });
    // Excludes: Request info (even if reviewer_decision = 'approved')
    addRun('run-7', { status: 'completed', decision: 'Request info', reviewerDecision: 'approved', amountCents: 50_000, quantity: 5 });
    // Excludes: failed / queued / running
    addRun('run-8', { status: 'failed', decision: 'Approve', reviewerDecision: null, amountCents: 50_000, quantity: 5 });
    addRun('run-9', { status: 'queued', decision: null, reviewerDecision: null, amountCents: 50_000, quantity: 5 });
    addRun('run-0', { status: 'running', decision: null, reviewerDecision: null, amountCents: 50_000, quantity: 5 });

    const ledger = getPurchaseOrderBillingLedger(db, 'PO-2026-1004');
    expect(ledger.entries.map((e) => e.run_id)).toEqual(['run-1', 'run-2', 'run-5']);
    expect(ledger.billed_total_cents).toBe(1_050_000);
    expect(ledger.billed_quantity_by_line).toEqual({ 1: 105 });

    const poWithBalance = getPurchaseOrderWithBalanceById(db, 'PO-2026-1004');
    expect(poWithBalance).not.toBeNull();
    expect(poWithBalance?.billed_cents).toBe(1_050_000);
    expect(poWithBalance?.remaining_balance_cents).toBe(-50_000);
    expect(poWithBalance?.line_balances[0]?.billed_quantity).toBe(105);
    expect(poWithBalance?.line_balances[0]?.remaining_quantity).toBe(-5);

    const allWithBalances = listPurchaseOrdersWithBalances(db);
    expect(allWithBalances).toHaveLength(13);
  });

  it('handles excludeRunId, Flag-for-review rejected, null line quantities, and Scenario 1+5 on PO-2026-1001', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    // Scenario 1 (Approve) on PO-2026-1001
    createRun(db, {
      id: 's1-run',
      origin: 'sample',
      file_name: 'scenario-1.pdf',
      file_path: 'samples/scenario-1.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-01T10:00:00.000Z',
    });
    updateRun(db, 's1-run', {
      status: 'completed',
      vendor_id: 'VND001',
      vendor_name_norm: 'northstar industrial supply',
      po_id: 'PO-2026-1001',
      invoice_number_norm: 'NS1001',
      invoice_date: '2026-10-15',
      invoice_total_cents: 216_000,
      decision: 'Approve',
      billed_lines: [
        { po_line_number: 1, quantity: 10, amount_cents: 120_000 },
        { po_line_number: 2, quantity: 20, amount_cents: 80_000 },
      ],
      completed_at: '2026-11-01T10:00:05.000Z',
    });

    // Scenario 5 (Reject duplicate resubmission) deliberately sharing Vendor A / PO-2026-1001
    createRun(db, {
      id: 's5-run',
      origin: 'sample',
      file_name: 'scenario-5.pdf',
      file_path: 'samples/scenario-5.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-01T10:05:00.000Z',
    });
    updateRun(db, 's5-run', {
      status: 'completed',
      vendor_id: 'VND001',
      vendor_name_norm: 'northstar industrial supply',
      po_id: 'PO-2026-1001',
      invoice_number_norm: 'NS1001',
      invoice_date: '2026-10-15',
      invoice_total_cents: 216_000,
      decision: 'Reject',
      billed_lines: [
        { po_line_number: 1, quantity: 10, amount_cents: 120_000 },
        { po_line_number: 2, quantity: 20, amount_cents: 80_000 },
      ],
      completed_at: '2026-11-01T10:05:05.000Z',
    });

    // Flag for review + reviewer_decision = 'rejected' on PO-2026-1001 must not consume budget
    createRun(db, {
      id: 'flag-rejected-run',
      origin: 'upload',
      file_name: 'flag-rejected.pdf',
      file_path: 'uploads/flag-rejected.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-01T10:10:00.000Z',
    });
    updateRun(db, 'flag-rejected-run', {
      status: 'completed',
      vendor_id: 'VND001',
      po_id: 'PO-2026-1001',
      invoice_number_norm: 'NS1002',
      invoice_total_cents: 50_000,
      decision: 'Flag for review',
      reviewer_decision: 'rejected',
      billed_lines: [{ po_line_number: 1, quantity: 5, amount_cents: 50_000 }],
      completed_at: '2026-11-01T10:10:05.000Z',
    });

    const po1001 = getPurchaseOrderWithBalanceById(db, 'PO-2026-1001');
    expect(po1001?.billed_cents).toBe(216_000);
    expect(po1001?.remaining_balance_cents).toBe(0);
    expect(po1001?.line_balances[0]?.billed_quantity).toBe(10);
    expect(po1001?.line_balances[1]?.billed_quantity).toBe(20);

    // excludeRunId excludes the current run when computing prior PO ledger
    const excludedLedger = getPurchaseOrderBillingLedger(db, 'PO-2026-1001', 's1-run');
    expect(excludedLedger.entries).toHaveLength(0);
    expect(excludedLedger.billed_total_cents).toBe(0);
    expect(excludedLedger.billed_quantity_by_line).toEqual({});

    // Qualifying run with billed_lines containing quantity: null sums amount_cents without altering quantity
    createRun(db, {
      id: 'null-qty-run',
      origin: 'upload',
      file_name: 'null-qty.pdf',
      file_path: 'uploads/null-qty.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-01T10:15:00.000Z',
    });
    updateRun(db, 'null-qty-run', {
      status: 'completed',
      vendor_id: 'VND004',
      po_id: 'PO-2026-1004',
      invoice_number_norm: 'SC400',
      invoice_total_cents: 25_000,
      decision: 'Approve',
      billed_lines: [{ po_line_number: 1, quantity: null, amount_cents: 25_000 }],
      completed_at: '2026-11-01T10:15:05.000Z',
    });

    const ledger1004 = getPurchaseOrderBillingLedger(db, 'PO-2026-1004');
    expect(ledger1004.billed_total_cents).toBe(25_000);
    expect(ledger1004.billed_quantity_by_line).toEqual({});
  });

  it('selects duplicate candidates according to spec.md Option 1', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    const makeRun = (
      id: string,
      status: 'queued' | 'running' | 'completed' | 'failed',
      decision: 'Approve' | 'Flag for review' | 'Reject' | 'Request info' | null,
      reviewerDecision: 'approved' | 'rejected' | null,
    ): void => {
      createRun(db, {
        id,
        origin: 'upload',
        file_name: `${id}.pdf`,
        file_path: `uploads/${id}.pdf`,
        settings_snapshot: DEFAULT_SETTINGS,
        created_at: `2026-11-02T00:00:0${id.slice(-1)}Z`,
      });
      updateRun(db, id, {
        status,
        decision,
        reviewer_decision: reviewerDecision,
        invoice_number_norm: `INV-${id}`,
      });
    };

    makeRun('dup-1', 'completed', 'Approve', null);
    makeRun('dup-2', 'completed', 'Flag for review', null);
    makeRun('dup-3', 'completed', 'Reject', null);
    makeRun('dup-4', 'completed', 'Request info', null);
    makeRun('dup-5', 'completed', 'Request info', 'rejected');
    makeRun('dup-6', 'failed', null, null);
    makeRun('dup-7', 'failed', null, 'rejected');
    makeRun('dup-8', 'queued', null, null);
    makeRun('dup-9', 'running', null, null);
    makeRun('dup-current', 'running', null, null);

    const candidates = findDuplicateCandidates(db, 'dup-current').map((r) => r.id);
    expect(new Set(candidates)).toEqual(
      new Set(['dup-1', 'dup-2', 'dup-3', 'dup-5', 'dup-7']),
    );
    expect(candidates).not.toContain('dup-4');
    expect(candidates).not.toContain('dup-6');
    expect(candidates).not.toContain('dup-8');
    expect(candidates).not.toContain('dup-9');
    expect(candidates).not.toContain('dup-current');
  });

  it('persists RunDetail with extracted/normalised/rules audit logs, extraction cache, and settings', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    const extracted = createSampleExtractedInvoice();
    const normalised = createSampleNormalisedInvoice(extracted);
    const rules: RuleResult[] = [
      {
        id: 'required_fields',
        name: 'Required Fields',
        status: 'pass',
        severity: 'low',
        detail: 'All required fields present',
      },
    ];

    putCachedExtraction(db, {
      file_hash: 'sha256-abc',
      extraction_version: 'v1',
      model: 'gemini-3.5-flash-lite',
      extracted_json: extracted,
      created_at: '2026-11-10T10:00:00.000Z',
    });
    expect(getCachedExtraction(db, 'sha256-abc', 'v1')?.extracted_json.invoice_number.value).toBe('INV-4001');
    expect(getCachedExtraction(db, 'sha256-abc', 'v2')).toBeNull();

    createRun(db, {
      id: 'run-detail-1',
      origin: 'sample',
      file_name: 'scenario-4a.pdf',
      file_path: 'samples/scenario-4a.pdf',
      file_hash: 'sha256-abc',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-10T10:00:00.000Z',
    });

    upsertStageRunning(db, 'run-detail-1', 'extraction', { file_hash: 'sha256-abc' }, '2026-11-10T10:00:01.000Z');
    completeStageLog(db, {
      runId: 'run-detail-1',
      stage: 'extraction',
      status: 'success',
      output: { invoice: extracted, cached: true },
      error: null,
      endedAt: '2026-11-10T10:00:02.000Z',
      durationMs: 1000,
    });

    upsertStageRunning(db, 'run-detail-1', 'normalisation', {}, '2026-11-10T10:00:02.000Z');
    completeStageLog(db, {
      runId: 'run-detail-1',
      stage: 'normalisation',
      status: 'success',
      output: { normalised },
      error: null,
      endedAt: '2026-11-10T10:00:02.100Z',
      durationMs: 100,
    });

    upsertStageRunning(db, 'run-detail-1', 'vendor_check', {}, '2026-11-10T10:00:02.100Z');
    completeStageLog(db, {
      runId: 'run-detail-1',
      stage: 'vendor_check',
      status: 'success',
      output: { outcome: 'exact_or_alias_match', vendor_id: 'VND004' },
      error: null,
      endedAt: '2026-11-10T10:00:02.200Z',
      durationMs: 100,
    });

    upsertStageRunning(db, 'run-detail-1', 'po_match', {}, '2026-11-10T10:00:02.200Z');
    completeStageLog(db, {
      runId: 'run-detail-1',
      stage: 'po_match',
      status: 'success',
      output: { outcome: 'found', po_id: 'PO-2026-1004' },
      error: null,
      endedAt: '2026-11-10T10:00:02.300Z',
      durationMs: 100,
    });

    upsertStageRunning(db, 'run-detail-1', 'rules', {}, '2026-11-10T10:00:02.300Z');
    completeStageLog(db, {
      runId: 'run-detail-1',
      stage: 'rules',
      status: 'success',
      output: { rules },
      error: null,
      endedAt: '2026-11-10T10:00:02.400Z',
      durationMs: 100,
    });

    markRemainingStagesSkipped(db, 'run-detail-1', ['explanation'], '2026-11-10T10:00:02.500Z');

    updateRun(db, 'run-detail-1', {
      status: 'completed',
      vendor_id: 'VND004',
      vendor_name_norm: 'summit cloud infrastructure',
      po_id: 'PO-2026-1004',
      invoice_number_norm: 'INV4001',
      invoice_date: '2026-10-15',
      invoice_total_cents: 400_000,
      decision: 'Approve',
      risk_score: 0,
      decision_reasons: [],
      billed_lines: [{ po_line_number: 1, quantity: 40, amount_cents: 400_000 }],
      explanation: 'Approved against PO-2026-1004.',
      completed_at: '2026-11-10T10:00:03.000Z',
    });

    const detail = getRunDetailById(db, 'run-detail-1');
    expect(detail).not.toBeNull();
    expect(detail?.extracted?.invoice_number.value).toBe('INV-4001');
    expect(detail?.normalised?.total_cents).toBe(400_000);
    expect(detail?.vendor_match?.vendor_id).toBe('VND004');
    expect(detail?.po_match?.po_id).toBe('PO-2026-1004');
    expect(detail?.rules).toHaveLength(1);
    expect(detail?.stage_logs.at(-1)?.status).toBe('skipped');

    const listed = listRuns(db, { decision: 'Approve', search: 'INV4001' });
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.id).toBe('run-detail-1');

    const stats = getRunStats(db);
    expect(stats.total_runs).toBe(1);
    expect(stats.by_decision.Approve).toBe(1);

    const updatedSettings = upsertSettings(db, { tolerance_bps: 350 });
    expect(updatedSettings.tolerance_bps).toBe(350);
    const restored = restoreDefaultSettings(db);
    expect(restored.tolerance_bps).toBe(200);
  });

  it('defers missing history files safely and executes resetDemoData cleanly when seed files exist', () => {
    const { db, tempDir } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    // 1. Missing seed_runs.json -> inserts nothing.
    expect(
      seedHistoryRunsIfEmpty(db, {
        seedRunsPath: path.join(tempDir, 'nonexistent.json'),
      }),
    ).toEqual({ inserted: 0, skippedReason: 'seed_file_missing' });

    // 2. seed_runs.json pointing to missing PDF -> inserts nothing.
    const seedJsonPath = path.join(tempDir, 'seed_runs.json');
    const historyPdfPath = path.join(tempDir, 'history-sample.pdf');
    writeFileSync(
      seedJsonPath,
      JSON.stringify([
        {
          id: 'seed-hist-1',
          status: 'completed',
          origin: 'seed',
          file_name: 'history-sample.pdf',
          file_path: historyPdfPath,
          file_hash: 'hash-hist-1',
          vendor_id: 'VND101',
          vendor_name_norm: 'meridian janitorial partners',
          po_id: 'PO-2026-2001',
          invoice_number_norm: 'HIST001',
          invoice_date: '2026-10-01',
          invoice_total_cents: 50_000,
          decision: 'Approve',
          risk_score: 0,
          decision_reasons: [],
          billed_lines: [{ po_line_number: 1, quantity: 2, amount_cents: 50_000 }],
          explanation: 'Pre-warmed history seed run.',
          vendor_email_draft: null,
          reviewer_decision: null,
          reviewer_note: null,
          reviewed_at: null,
          settings_snapshot: DEFAULT_SETTINGS,
          error_message: null,
          created_at: '2026-10-01T12:00:00.000Z',
          completed_at: '2026-10-01T12:00:05.000Z',
          stage_logs: [
            {
              stage: 'intake',
              status: 'success',
              input: { file_name: 'history-sample.pdf' },
              output: { ok: true },
              error: null,
              started_at: '2026-10-01T12:00:00.000Z',
              ended_at: '2026-10-01T12:00:01.000Z',
              duration_ms: 1000,
            },
          ],
        },
      ]),
      'utf8',
    );

    expect(seedHistoryRunsIfEmpty(db, { seedRunsPath: seedJsonPath })).toEqual({
      inserted: 0,
      skippedReason: 'missing_pdf_files',
    });
    expect(countRuns(db)).toBe(0);

    // 3. Once static PDF exists, seedHistoryRunsIfEmpty inserts transactionally and skips on non-empty runs.
    writeFileSync(historyPdfPath, '%PDF-1.4\n', 'utf8');
    expect(seedHistoryRunsIfEmpty(db, { seedRunsPath: seedJsonPath })).toEqual({
      inserted: 1,
      skippedReason: null,
    });
    expect(countRuns(db)).toBe(1);
    expect(listStageLogsByRunId(db, 'seed-hist-1')).toHaveLength(1);
    expect(seedHistoryRunsIfEmpty(db, { seedRunsPath: seedJsonPath })).toEqual({
      inserted: 0,
      skippedReason: 'runs_not_empty',
    });

    // 4. Add a user run with stage logs + extraction cache + modified setting, then verify resetDemoData.
    putCachedExtraction(db, {
      file_hash: 'keep-me',
      extraction_version: 'v1',
      model: 'gemini-3.5-flash-lite',
      extracted_json: createSampleExtractedInvoice(),
      created_at: '2026-11-10T00:00:00.000Z',
    });
    upsertSettings(db, { duplicate_window_days: 30 });
    createRun(db, {
      id: 'user-run-1',
      origin: 'upload',
      file_name: 'upload.pdf',
      file_path: 'uploads/upload.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
    });
    upsertStageRunning(db, 'user-run-1', 'intake', { file_name: 'upload.pdf' }, '2026-11-10T00:00:00.000Z');
    completeStageLog(db, {
      runId: 'user-run-1',
      stage: 'intake',
      status: 'success',
      output: { pages: 1 },
      error: null,
      endedAt: '2026-11-10T00:00:01.000Z',
      durationMs: 1000,
    });
    expect(countRuns(db)).toBe(2);
    expect(listStageLogsByRunId(db, 'user-run-1')).toHaveLength(1);

    const resetResult = resetDemoData(db, { seedRunsPath: seedJsonPath });
    expect(resetResult).toEqual({ inserted: 1, skippedReason: null });
    expect(countRuns(db)).toBe(1);
    expect(getRunById(db, 'user-run-1')).toBeNull();
    expect(listStageLogsByRunId(db, 'user-run-1')).toHaveLength(0);
    expect(listStageLogsByRunId(db, 'seed-hist-1')).toHaveLength(1);
    expect(getAllSettings(db).duplicate_window_days).toBe(7);
    expect(getCachedExtraction(db, 'keep-me', 'v1')).not.toBeNull();
    expect(listVendors(db)).toHaveLength(13);
    expect(listPurchaseOrders(db)).toHaveLength(13);
  });

  it('rolls back resetDemoData completely if history insertion fails mid-transaction', () => {
    const { db, tempDir } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    upsertSettings(db, { tolerance_bps: 375 });
    createRun(db, {
      id: 'existing-run-1',
      origin: 'upload',
      file_name: 'existing.pdf',
      file_path: 'uploads/existing.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-15T00:00:00.000Z',
    });
    upsertStageRunning(
      db,
      'existing-run-1',
      'intake',
      { file_name: 'existing.pdf' },
      '2026-11-15T00:00:01.000Z',
    );
    completeStageLog(db, {
      runId: 'existing-run-1',
      stage: 'intake',
      status: 'success',
      output: { pages: 2 },
      error: null,
      endedAt: '2026-11-15T00:00:02.000Z',
      durationMs: 1000,
    });

    const historyPdfPath = path.join(tempDir, 'history-sample.pdf');
    writeFileSync(historyPdfPath, '%PDF-1.4\n', 'utf8');

    const badSeedJsonPath = path.join(tempDir, 'bad_seed_runs.json');
    writeFileSync(
      badSeedJsonPath,
      JSON.stringify([
        {
          id: 'seed-ok-1',
          status: 'completed',
          origin: 'seed',
          file_name: 'history-sample.pdf',
          file_path: historyPdfPath,
          file_hash: 'hash-ok',
          vendor_id: 'VND101',
          vendor_name_norm: 'meridian janitorial partners',
          po_id: 'PO-2026-2001',
          invoice_number_norm: 'HIST001',
          invoice_date: '2026-10-01',
          invoice_total_cents: 50_000,
          decision: 'Approve',
          risk_score: 0,
          decision_reasons: [],
          billed_lines: [{ po_line_number: 1, quantity: 2, amount_cents: 50_000 }],
          explanation: 'First valid seed row.',
          vendor_email_draft: null,
          reviewer_decision: null,
          reviewer_note: null,
          reviewed_at: null,
          settings_snapshot: DEFAULT_SETTINGS,
          error_message: null,
          created_at: '2026-10-01T12:00:00.000Z',
          completed_at: '2026-10-01T12:00:05.000Z',
          stage_logs: [
            {
              stage: 'intake',
              status: 'success',
              input: {},
              output: {},
              error: null,
              started_at: '2026-10-01T12:00:00.000Z',
              ended_at: '2026-10-01T12:00:01.000Z',
              duration_ms: 1000,
            },
          ],
        },
        {
          id: 'seed-fail-fk',
          status: 'completed',
          origin: 'seed',
          file_name: 'history-sample.pdf',
          file_path: historyPdfPath,
          file_hash: 'hash-fail',
          vendor_id: 'VND-DOES-NOT-EXIST',
          vendor_name_norm: 'missing vendor',
          po_id: null,
          invoice_number_norm: 'HIST002',
          invoice_date: '2026-10-02',
          invoice_total_cents: 50_000,
          decision: 'Approve',
          risk_score: 0,
          decision_reasons: [],
          billed_lines: null,
          explanation: 'Triggers FK constraint failure mid-transaction.',
          vendor_email_draft: null,
          reviewer_decision: null,
          reviewer_note: null,
          reviewed_at: null,
          settings_snapshot: DEFAULT_SETTINGS,
          error_message: null,
          created_at: '2026-10-02T12:00:00.000Z',
          completed_at: '2026-10-02T12:00:05.000Z',
          stage_logs: [],
        },
      ]),
      'utf8',
    );

    expect(() => resetDemoData(db, { seedRunsPath: badSeedJsonPath })).toThrow();

    // Entire reset transaction must have rolled back atomically.
    expect(countRuns(db)).toBe(1);
    expect(getRunById(db, 'existing-run-1')).not.toBeNull();
    expect(listStageLogsByRunId(db, 'existing-run-1')).toHaveLength(1);
    expect(getRunById(db, 'seed-ok-1')).toBeNull();
    expect(listStageLogsByRunId(db, 'seed-ok-1')).toHaveLength(0);
    expect(getAllSettings(db).tolerance_bps).toBe(375);
  });

  it('escapes %, _, and \\ literally in SQLite LIKE vendor and search filters', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    createRun(db, {
      id: 'run-wildcard-match',
      origin: 'upload',
      file_name: '100%_final\\inv.pdf',
      file_path: 'uploads/100%_final\\inv.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-28T11:00:00.000Z',
    });
    updateRun(db, 'run-wildcard-match', {
      vendor_name_norm: 'northstar_100% supply',
      invoice_number_norm: 'INV_50%',
      po_id: 'PO-2026-1001',
    });

    createRun(db, {
      id: 'run-ordinary',
      origin: 'upload',
      file_name: 'ordinary.pdf',
      file_path: 'uploads/ordinary.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-28T11:01:00.000Z',
    });
    updateRun(db, 'run-ordinary', {
      vendor_name_norm: 'ordinary vendor',
      invoice_number_norm: 'INV999',
      po_id: 'PO-2026-1002',
    });

    // Searching '%' or '_' should match only literal wildcard entries, not every row
    expect(listRuns(db, { search: '100%' }).items.map((r) => r.id)).toEqual(['run-wildcard-match']);
    expect(listRuns(db, { search: 'inv_50%' }).items.map((r) => r.id)).toEqual(['run-wildcard-match']);
    expect(listRuns(db, { search: '\\inv' }).items.map((r) => r.id)).toEqual(['run-wildcard-match']);
    expect(listRuns(db, { search: '____' }).items).toHaveLength(0);
    expect(listRuns(db, { vendor: '100%' }).items.map((r) => r.id)).toEqual(['run-wildcard-match']);
    expect(listRuns(db, { vendor: '____' }).items).toHaveLength(0);
  });

  it('aggregates fractional PO billed and remaining quantities without IEEE-754 drift', () => {
    const { db } = createIsolatedDb();
    runMigrations(db);
    seedReferenceData(db);

    insertPurchaseOrderIfAbsent(db, {
      id: 'PO-2026-FRAC',
      vendor_id: 'VND001',
      currency: 'USD',
      line_items: [
        {
          line_number: 1,
          description: 'Precision foil',
          quantity: 0.3,
          unit_price_e4: 1_000_000,
          amount_cents: 3000,
        },
      ],
      subtotal_cents: 3000,
      tax_cents: 0,
      total_cents: 3000,
      valid_from: '2026-01-01',
      valid_until: '2026-12-31',
      status: 'open',
      created_at: '2026-11-29T10:00:00.000Z',
    });

    for (const runId of ['run-frac-1', 'run-frac-2', 'run-frac-3']) {
      createRun(db, {
        id: runId,
        origin: 'upload',
        file_name: `${runId}.pdf`,
        file_path: `uploads/${runId}.pdf`,
        settings_snapshot: DEFAULT_SETTINGS,
        created_at: '2026-11-29T11:00:00.000Z',
      });
      updateRun(db, runId, {
        status: 'completed',
        decision: 'Approve',
        po_id: 'PO-2026-FRAC',
        invoice_number_norm: runId.toUpperCase(),
        invoice_total_cents: 1000,
        billed_lines: [{ po_line_number: 1, quantity: 0.1, amount_cents: 1000 }],
        completed_at: '2026-11-29T11:01:00.000Z',
      });
    }

    const single = getPurchaseOrderWithBalanceById(db, 'PO-2026-FRAC');
    expect(single?.billed_cents).toBe(3000);
    expect(single?.remaining_balance_cents).toBe(0);
    expect(single?.line_balances[0]?.billed_quantity).toBe(0.3);
    expect(single?.line_balances[0]?.remaining_quantity).toBe(0);

    const listed = listPurchaseOrdersWithBalances(db).find((p) => p.id === 'PO-2026-FRAC');
    expect(listed?.billed_cents).toBe(3000);
    expect(listed?.remaining_balance_cents).toBe(0);
    expect(listed?.line_balances[0]?.billed_quantity).toBe(0.3);
    expect(listed?.line_balances[0]?.remaining_quantity).toBe(0);
  });
});
