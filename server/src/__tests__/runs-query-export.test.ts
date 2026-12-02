import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiErrorSchema, ListRunsResponseSchema } from '@volt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { seedReferenceData } from '../db/seed.js';
import { getAllSettings } from '../db/settings.repo.js';
import { PipelineEventBus } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';

interface RunningServer {
  baseUrl: string;
  db: SqliteDb;
  close: () => Promise<void>;
}

interface SeedRunInput {
  id: string;
  status?: 'queued' | 'running' | 'completed' | 'failed';
  fileName?: string;
  vendorId?: string | null;
  vendorNameNorm?: string | null;
  poId?: string | null;
  invoiceNumberNorm?: string | null;
  invoiceDate?: string | null;
  invoiceTotalCents?: number | null;
  decision?: 'Approve' | 'Flag for review' | 'Reject' | 'Request info' | null;
  riskScore?: number | null;
  reviewerDecision?: 'approved' | 'rejected' | null;
  createdAt: string;
  completedAt?: string | null;
  normalisationOutput?: Record<string, unknown> | null;
}

const openServers: RunningServer[] = [];
const tempDirs: string[] = [];

async function startTestApp(): Promise<RunningServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'volt-runs-qe-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.db');
  const uploadDir = path.join(dir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });

  const db = openDatabase(dbPath);
  runMigrations(db);
  seedReferenceData(db);
  db.prepare('DELETE FROM runs').run();
  db.prepare('DELETE FROM purchase_orders').run();
  db.prepare('DELETE FROM vendors').run();

  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_PATH: dbPath,
    UPLOAD_DIR: uploadDir,
    DEMO_MODE: 'true',
  });

  const eventBus = new PipelineEventBus();
  const queue = new PipelineQueue(() => Promise.resolve());
  const app = createApp({ db, env, pipelineQueue: queue, eventBus });

  const server: http.Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;

  const instance: RunningServer = {
    baseUrl: `http://127.0.0.1:${String(addr.port)}`,
    db,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          db.close();
          resolve();
        });
      }),
  };
  openServers.push(instance);
  return instance;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function insertVendor(
  db: SqliteDb,
  id: string,
  name: string,
  status: 'approved' | 'blocked' = 'approved',
): void {
  db.prepare(
    `INSERT INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
     VALUES (?, ?, ?, '[]', NULL, ?, '2026-01-01T00:00:00.000Z')`,
  ).run(id, name, name.toLowerCase(), status);
}

function insertPurchaseOrder(
  db: SqliteDb,
  id: string,
  vendorId: string,
  currency = 'USD',
): void {
  db.prepare(
    `INSERT INTO purchase_orders (
       id, vendor_id, currency, line_items, subtotal_cents, tax_cents, total_cents,
       valid_from, valid_until, status, created_at
     ) VALUES (?, ?, ?, '[]', 10000, 1000, 11000, '2026-01-01', '2026-12-31', 'open', '2026-01-01T00:00:00.000Z')`,
  ).run(id, vendorId, currency);
}

function insertRun(db: SqliteDb, input: SeedRunInput): void {
  const settingsSnapshot = JSON.stringify(getAllSettings(db));

  db.prepare(
    `INSERT INTO runs (
       id, status, origin, file_name, file_path, file_hash,
       vendor_id, vendor_name_norm, po_id, invoice_number_norm,
       invoice_date, invoice_total_cents, decision, risk_score,
       reviewer_decision, settings_snapshot, created_at, completed_at
     ) VALUES (?, ?, 'upload', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.status ?? 'completed',
    input.fileName ?? `${input.id}.pdf`,
    `/tmp/${input.id}.pdf`,
    input.vendorId ?? null,
    input.vendorNameNorm ?? null,
    input.poId ?? null,
    input.invoiceNumberNorm ?? null,
    input.invoiceDate ?? null,
    input.invoiceTotalCents ?? null,
    input.decision ?? null,
    input.riskScore ?? null,
    input.reviewerDecision ?? null,
    settingsSnapshot,
    input.createdAt,
    input.completedAt ?? null,
  );

  if (input.normalisationOutput) {
    db.prepare(
      `INSERT INTO stage_logs (run_id, stage, status, input, output, error, started_at, ended_at, duration_ms)
       VALUES (?, 'normalisation', 'success', NULL, ?, NULL, ?, ?, 12)`,
    ).run(
      input.id,
      JSON.stringify(input.normalisationOutput),
      input.createdAt,
      input.createdAt,
    );
  }
}

async function fetchAllSortedRunIds(
  baseUrl: string,
  sortBy: string,
  sortDir: 'asc' | 'desc',
  pageSize = 2,
): Promise<string[]> {
  const collected: string[] = [];
  let page = 1;
  let total = Infinity;

  while (collected.length < total) {
    const res = await fetch(
      `${baseUrl}/api/runs?sortBy=${encodeURIComponent(sortBy)}&sortDir=${sortDir}&page=${String(page)}&pageSize=${String(pageSize)}`,
    );
    expect(res.status).toBe(200);
    const body = ListRunsResponseSchema.parse(await res.json());
    total = body.total;
    if (body.items.length === 0) break;
    collected.push(...body.items.map((item) => item.id));
    page += 1;
  }

  return collected;
}

function parseCsvRecords(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i] ?? '';
    const next = csvText[i + 1] ?? '';

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

describe('GET /api/runs sorting and GET /api/runs/export CSV export', () => {
  it('sorts across pages for all 7 sortBy fields in both asc and desc with NULLS LAST', async () => {
    const srv = await startTestApp();

    insertVendor(srv.db, 'V-BETA', 'Beta Logistics');
    insertVendor(srv.db, 'V-ALPHA', 'alpha Supplies');
    insertPurchaseOrder(srv.db, 'PO-1', 'V-ALPHA');
    insertPurchaseOrder(srv.db, 'PO-2', 'V-BETA');

    // r1: linked to V-BETA -> vendor 'Beta Logistics'
    insertRun(srv.db, {
      id: 'run-1',
      vendorId: 'V-BETA',
      vendorNameNorm: 'ignored-norm',
      poId: 'PO-2',
      invoiceNumberNorm: 'inv-200',
      invoiceDate: '2026-03-10',
      invoiceTotalCents: 30000,
      decision: 'Flag for review',
      riskScore: 45,
      createdAt: '2026-03-01T10:00:00.000Z',
    });

    // r2: linked to V-ALPHA -> vendor 'alpha Supplies'
    insertRun(srv.db, {
      id: 'run-2',
      vendorId: 'V-ALPHA',
      poId: 'PO-1',
      invoiceNumberNorm: 'INV-100',
      invoiceDate: '2026-01-15',
      invoiceTotalCents: 10000,
      decision: 'Approve',
      riskScore: 5,
      createdAt: '2026-03-03T10:00:00.000Z',
    });

    // r3: unlinked vendor, uses vendor_name_norm 'Gamma Freight'
    insertRun(srv.db, {
      id: 'run-3',
      vendorId: null,
      vendorNameNorm: 'Gamma Freight',
      invoiceNumberNorm: 'INV-300',
      invoiceDate: '2026-02-20',
      invoiceTotalCents: 20000,
      decision: 'Reject',
      riskScore: 90,
      createdAt: '2026-03-02T10:00:00.000Z',
    });

    // r4: nulls for vendor, invoice_number, invoice_date, invoice_total_cents, decision, risk_score
    insertRun(srv.db, {
      id: 'run-4',
      status: 'failed',
      vendorId: null,
      vendorNameNorm: null,
      invoiceNumberNorm: null,
      invoiceDate: null,
      invoiceTotalCents: null,
      decision: null,
      riskScore: null,
      createdAt: '2026-03-04T10:00:00.000Z',
    });

    // 1. created_at (multi-page with pageSize=2)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'created_at', 'asc')).toEqual([
      'run-1',
      'run-3',
      'run-2',
      'run-4',
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'created_at', 'desc')).toEqual([
      'run-4',
      'run-2',
      'run-3',
      'run-1',
    ]);

    // 2. invoice_number (case-insensitive, NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_number', 'asc')).toEqual([
      'run-2', // INV-100
      'run-1', // inv-200
      'run-3', // INV-300
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_number', 'desc')).toEqual([
      'run-3', // INV-300
      'run-1', // inv-200
      'run-2', // INV-100
      'run-4', // NULL
    ]);

    // 3. vendor (prefers vendors.name, fallback vendor_name_norm, NOCASE, NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'vendor', 'asc')).toEqual([
      'run-2', // alpha Supplies
      'run-1', // Beta Logistics
      'run-3', // Gamma Freight
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'vendor', 'desc')).toEqual([
      'run-3', // Gamma Freight
      'run-1', // Beta Logistics
      'run-2', // alpha Supplies
      'run-4', // NULL
    ]);

    // 4. invoice_total_cents (numeric, NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_total_cents', 'asc')).toEqual([
      'run-2', // 10000
      'run-3', // 20000
      'run-1', // 30000
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_total_cents', 'desc')).toEqual([
      'run-1', // 30000
      'run-3', // 20000
      'run-2', // 10000
      'run-4', // NULL
    ]);

    // 5. invoice_date (NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_date', 'asc')).toEqual([
      'run-2', // 2026-01-15
      'run-3', // 2026-02-20
      'run-1', // 2026-03-10
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'invoice_date', 'desc')).toEqual([
      'run-1', // 2026-03-10
      'run-3', // 2026-02-20
      'run-2', // 2026-01-15
      'run-4', // NULL
    ]);

    // 6. decision (alphabetical, NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'decision', 'asc')).toEqual([
      'run-2', // Approve
      'run-1', // Flag for review
      'run-3', // Reject
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'decision', 'desc')).toEqual([
      'run-3', // Reject
      'run-1', // Flag for review
      'run-2', // Approve
      'run-4', // NULL
    ]);

    // 7. risk_score (numeric, NULLS LAST)
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'risk_score', 'asc')).toEqual([
      'run-2', // 5
      'run-1', // 45
      'run-3', // 90
      'run-4', // NULL
    ]);
    expect(await fetchAllSortedRunIds(srv.baseUrl, 'risk_score', 'desc')).toEqual([
      'run-3', // 90
      'run-1', // 45
      'run-2', // 5
      'run-4', // NULL
    ]);
  });

  it('returns 400 INVALID_REQUEST for invalid sortBy, sortDir, or export filter params', async () => {
    const srv = await startTestApp();

    const badSortByRes = await fetch(`${srv.baseUrl}/api/runs?sortBy=nonexistent_col`);
    expect(badSortByRes.status).toBe(400);
    const badSortByBody = ApiErrorSchema.parse(await badSortByRes.json());
    expect(badSortByBody.error.code).toBe('INVALID_REQUEST');

    const badSortDirRes = await fetch(`${srv.baseUrl}/api/runs?sortDir=sideways`);
    expect(badSortDirRes.status).toBe(400);
    const badSortDirBody = ApiErrorSchema.parse(await badSortDirRes.json());
    expect(badSortDirBody.error.code).toBe('INVALID_REQUEST');

    const badExportDecisionRes = await fetch(
      `${srv.baseUrl}/api/runs/export?decision=NotARealDecision`,
    );
    expect(badExportDecisionRes.status).toBe(400);
    const badExportDecisionBody = ApiErrorSchema.parse(
      await badExportDecisionRes.json(),
    );
    expect(badExportDecisionBody.error.code).toBe('INVALID_REQUEST');

    const badExportStatusRes = await fetch(
      `${srv.baseUrl}/api/runs/export?status=archived`,
    );
    expect(badExportStatusRes.status).toBe(400);
    const badExportStatusBody = ApiErrorSchema.parse(await badExportStatusRes.json());
    expect(badExportStatusBody.error.code).toBe('INVALID_REQUEST');

    const badExportSortRes = await fetch(
      `${srv.baseUrl}/api/runs/export?sortBy=drop_table&sortDir=up`,
    );
    expect(badExportSortRes.status).toBe(400);
    const badExportSortBody = ApiErrorSchema.parse(await badExportSortRes.json());
    expect(badExportSortBody.error.code).toBe('INVALID_REQUEST');
  });

  it('exports default Approve/completed CSV with monetary formatting, escaping, and formula neutralization', async () => {
    const srv = await startTestApp();

    insertVendor(srv.db, 'V-ESC', 'Acme, "North" Supplies');
    insertVendor(srv.db, 'V-INJ', 'Safe Vendor');
    insertPurchaseOrder(srv.db, 'PO-ESC', 'V-ESC', 'EUR');

    // Completed Approve run with special CSV chars + subtotal/tax/currency from normalisation stage_log
    insertRun(srv.db, {
      id: 'run-approve-1',
      status: 'completed',
      vendorId: 'V-ESC',
      poId: 'PO-ESC',
      invoiceNumberNorm: 'INV-"100",A',
      invoiceDate: '2026-04-01',
      invoiceTotalCents: 12345,
      decision: 'Approve',
      riskScore: 10,
      reviewerDecision: 'approved',
      createdAt: '2026-04-01T10:00:00.000Z',
      completedAt: '2026-04-01T10:00:05.000Z',
      normalisationOutput: {
        currency_iso: 'EUR',
        subtotal_cents: 10000,
        tax_cents: 2345,
        total_cents: 12345,
      },
    });

    // Completed Approve run testing formula injection neutralization & valid negative monetary formatting
    insertRun(srv.db, {
      id: 'run-approve-2',
      status: 'completed',
      vendorId: null,
      vendorNameNorm: '=CMD("calc")',
      poId: null,
      invoiceNumberNorm: '+SUM(A1:A2)',
      invoiceDate: '2026-04-02',
      invoiceTotalCents: -5000,
      decision: 'Approve',
      riskScore: 0,
      reviewerDecision: null,
      createdAt: '2026-04-02T10:00:00.000Z',
      completedAt: '2026-04-02T10:00:05.000Z',
      normalisationOutput: {
        currency_iso: 'USD',
        subtotal_cents: -5000,
        tax_cents: 0,
        total_cents: -5000,
      },
    });

    // Non-Approve completed run (excluded from default export)
    insertRun(srv.db, {
      id: 'run-flag-1',
      status: 'completed',
      vendorId: 'V-INJ',
      vendorNameNorm: 'Safe Vendor',
      invoiceNumberNorm: '@ATTACK',
      invoiceDate: '2026-04-03',
      invoiceTotalCents: 50000,
      decision: 'Flag for review',
      riskScore: 65,
      createdAt: '2026-04-03T10:00:00.000Z',
      completedAt: '2026-04-03T10:00:05.000Z',
    });

    // Queued Approve run (excluded unless status=all or status=queued)
    insertRun(srv.db, {
      id: 'run-queued-1',
      status: 'queued',
      vendorId: 'V-INJ',
      decision: 'Approve',
      createdAt: '2026-04-04T10:00:00.000Z',
    });

    // 1. Default export: only completed + Approve
    const defaultRes = await fetch(`${srv.baseUrl}/api/runs/export`);
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(defaultRes.headers.get('content-disposition')).toMatch(
      /^attachment; filename="volt-runs-export-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(defaultRes.headers.get('cache-control')).toBe('no-store');

    const defaultCsv = await defaultRes.text();
    const defaultRows = parseCsvRecords(defaultCsv);
    expect(defaultRows).toHaveLength(3); // header + 2 Approve/completed rows

    expect(defaultRows[0]).toEqual([
      'run_id',
      'status',
      'decision',
      'vendor_id',
      'vendor_name',
      'invoice_number',
      'invoice_date',
      'po_number',
      'currency',
      'subtotal',
      'tax',
      'total',
      'risk_score',
      'reviewer_decision',
      'completed_at',
    ]);

    // Default sort is created_at DESC -> run-approve-2 first, run-approve-1 second
    expect(defaultRows[1]).toEqual([
      'run-approve-2',
      'completed',
      'Approve',
      '',
      '\'=CMD("calc")',
      '\'+SUM(A1:A2)',
      '2026-04-02',
      '',
      'USD',
      '-50.00',
      '0.00',
      '-50.00',
      '0',
      '',
      '2026-04-02T10:00:05.000Z',
    ]);

    expect(defaultRows[2]).toEqual([
      'run-approve-1',
      'completed',
      'Approve',
      'V-ESC',
      'Acme, "North" Supplies',
      'INV-"100",A',
      '2026-04-01',
      'PO-ESC',
      'EUR',
      '100.00',
      '23.45',
      '123.45',
      '10',
      'approved',
      '2026-04-01T10:00:05.000Z',
    ]);

    // Verify raw CSV RFC 4180 quoting on commas and doubled quotes
    expect(defaultCsv).toContain('"Acme, ""North"" Supplies"');
    expect(defaultCsv).toContain('"INV-""100"",A"');
    expect(defaultCsv).toContain('"\'=CMD(""calc"")"');

    // 2. Explicit filter: ?decision=all (completed runs across all decisions)
    const allCompletedRes = await fetch(`${srv.baseUrl}/api/runs/export?decision=all`);
    expect(allCompletedRes.status).toBe(200);
    const allCompletedRows = parseCsvRecords(await allCompletedRes.text());
    expect(allCompletedRows.slice(1).map((r) => r[0])).toEqual([
      'run-flag-1',
      'run-approve-2',
      'run-approve-1',
    ]);

    // 3. Explicit filter: ?decision=Flag%20for%20review and @ prefix formula neutralization
    const flaggedRes = await fetch(
      `${srv.baseUrl}/api/runs/export?decision=Flag%20for%20review`,
    );
    expect(flaggedRes.status).toBe(200);
    const flaggedRows = parseCsvRecords(await flaggedRes.text());
    expect(flaggedRows).toHaveLength(2);
    expect(flaggedRows[1]?.[0]).toBe('run-flag-1');
    expect(flaggedRows[1]?.[5]).toBe("'@ATTACK");
    // Missing normalisation stage log -> empty strings for subtotal/tax, total falls back to invoice_total_cents
    expect(flaggedRows[1]?.[9]).toBe('');
    expect(flaggedRows[1]?.[10]).toBe('');
    expect(flaggedRows[1]?.[11]).toBe('500.00');

    // 4. Filter by vendorId + status=all + sortBy=created_at&sortDir=asc
    const vendorFilteredRes = await fetch(
      `${srv.baseUrl}/api/runs/export?decision=all&status=all&vendorId=V-INJ&sortBy=created_at&sortDir=asc`,
    );
    expect(vendorFilteredRes.status).toBe(200);
    const vendorFilteredRows = parseCsvRecords(await vendorFilteredRes.text());
    expect(vendorFilteredRows.slice(1).map((r) => r[0])).toEqual([
      'run-flag-1',
      'run-queued-1',
    ]);
  });

  it('filters GET /api/runs and GET /api/runs/export by decision=needs_attention across Flag for review and Request info', async () => {
    const srv = await startTestApp();

    insertRun(srv.db, {
      id: 'run-approve',
      decision: 'Approve',
      createdAt: '2026-05-01T10:00:00.000Z',
    });
    insertRun(srv.db, {
      id: 'run-flag',
      decision: 'Flag for review',
      createdAt: '2026-05-02T10:00:00.000Z',
    });
    insertRun(srv.db, {
      id: 'run-info',
      decision: 'Request info',
      createdAt: '2026-05-03T10:00:00.000Z',
    });
    insertRun(srv.db, {
      id: 'run-reject',
      decision: 'Reject',
      createdAt: '2026-05-04T10:00:00.000Z',
    });
    insertRun(srv.db, {
      id: 'run-failed',
      status: 'failed',
      decision: null,
      createdAt: '2026-05-05T10:00:00.000Z',
    });

    const listRes = await fetch(
      `${srv.baseUrl}/api/runs?decision=needs_attention&sortBy=created_at&sortDir=asc`,
    );
    expect(listRes.status).toBe(200);
    const listBody = ListRunsResponseSchema.parse(await listRes.json());
    expect(listBody.total).toBe(2);
    expect(listBody.items.map((r) => r.id)).toEqual(['run-flag', 'run-info']);

    const exportRes = await fetch(
      `${srv.baseUrl}/api/runs/export?decision=needs_attention&sortBy=created_at&sortDir=asc`,
    );
    expect(exportRes.status).toBe(200);
    const exportRows = parseCsvRecords(await exportRes.text());
    expect(exportRows.slice(1).map((r) => r[0])).toEqual(['run-flag', 'run-info']);
  });
});
