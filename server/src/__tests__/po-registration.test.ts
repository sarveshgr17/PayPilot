import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NormalisedInvoiceSchema, type PurchaseOrderWithBalance } from '@paypilot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { listPurchaseOrders } from '../db/purchase-orders.repo.js';
import { countRuns } from '../db/runs.repo.js';
import { seedReferenceData } from '../db/seed.js';
import { loadEnv } from '../config/env.js';
import { PipelineEventBus } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';
import { matchPurchaseOrder } from '../rules/po-match.js';
import { normaliseInvoice } from '../rules/normalisation.js';
import { createApp, type CreateAppOptions } from '../app.js';

interface TestServer {
  baseUrl: string;
  db: ReturnType<typeof openDatabase>;
  dbPath: string;
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];
const tempDirs: string[] = [];

async function startTestApp(options: CreateAppOptions = {}): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-po-save-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.db');
  const uploadDir = path.join(dir, 'uploads');

  const db = openDatabase(dbPath);
  runMigrations(db);
  seedReferenceData(db);

  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_PATH: dbPath,
    UPLOAD_DIR: uploadDir,
    DEMO_MODE: 'true',
  });

  const eventBus = new PipelineEventBus();
  const queue = new PipelineQueue(async () => Promise.resolve());
  const app = createApp({ db, env, pipelineQueue: queue, eventBus }, options);

  const server: http.Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;

  const instance: TestServer = {
    baseUrl: `http://127.0.0.1:${String(addr.port)}`,
    db,
    dbPath,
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
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('V1.1 Purchase Order saving and validation (POST /api/purchase-orders)', () => {
  it('saves normalized PO reference, recalculates amounts ignoring client totals, resolves lookup against PO-2026-2501, and leaves zero runs/billing', async () => {
    const srv = await startTestApp();

    const res = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'po 2026 2501',
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2026-01-01',
        valid_until: '2027-12-31',
        status: 'open',
        tax_amount: '0.00',
        confirm_tax: true,
        // Client-sent bogus totals must be ignored
        subtotal_cents: 1,
        total_cents: 1,
        line_items: [
          {
            description: 'Custom Robotic Gripper',
            quantity: '3',
            unit_price: '125.505',
          },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { purchase_order: PurchaseOrderWithBalance };
    // 3 * $125.505 = $376.515 -> HALF UP to 37,652 cents
    expect(body.purchase_order.id).toBe('PO-2026-2501');
    expect(body.purchase_order.subtotal_cents).toBe(37_652);
    expect(body.purchase_order.tax_cents).toBe(0);
    expect(body.purchase_order.total_cents).toBe(37_652);
    expect(body.purchase_order.billed_cents).toBe(0);
    expect(body.purchase_order.remaining_balance_cents).toBe(37_652);
    expect(countRuns(srv.db)).toBe(0);

    // Immediately visible via GET /api/purchase-orders
    const listRes = await fetch(`${srv.baseUrl}/api/purchase-orders`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: PurchaseOrderWithBalance[] };
    expect(listBody.items.some((po) => po.id === 'PO-2026-2501')).toBe(true);

    // Proof that an invoice printing 'PO-2026-2501' resolves through protected po_match
    const normalised = normaliseInvoice({
      vendor_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
      vendor_address: { value: '123 Main', found: true, confidence: 0.99 },
      vendor_tax_id: { value: '943827104', found: true, confidence: 0.99 },
      invoice_number: { value: 'INV-2501', found: true, confidence: 0.99 },
      invoice_date: { value: '2026-11-20', found: true, confidence: 0.99 },
      due_date: { value: '2026-12-20', found: true, confidence: 0.99 },
      currency: { value: 'USD', found: true, confidence: 0.99 },
      subtotal: { value: 376.52, found: true, confidence: 0.99 },
      tax_amount: { value: 0, found: true, confidence: 0.99 },
      tax_rate: { value: 0, found: true, confidence: 0.99 },
      total: { value: 376.52, found: true, confidence: 0.99 },
      po_references: ['PO-2026-2501'],
      line_items: [
        { description: 'Custom Robotic Gripper', quantity: 3, unit_price: 125.51, amount: 376.52 },
      ],
      consistency_evidence: [],
    });
    const allPos = listPurchaseOrders(srv.db);
    const matchRes = matchPurchaseOrder(
      NormalisedInvoiceSchema.parse(normalised),
      {
        outcome: 'exact_or_alias_match',
        matched_vendor: {
          id: 'VND-001',
          name: 'Northstar Industrial Supply Inc',
          normalized_name: 'northstar industrial supply',
          aliases: [],
          tax_id: '943827104',
          status: 'approved',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        score: 1,
        candidates: [],
        notes: [],
      },
      allPos,
      '2026-11-20',
    );
    expect(matchRes.outcome).toBe('found');
    expect(matchRes.po?.id).toBe('PO-2026-2501');
  });

  it('allows expired valid_until when valid_from <= valid_until and persists across DB reopen', async () => {
    const srv = await startTestApp();
    const res = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2025-9999',
        vendor_id: 'VND-002',
        currency: 'USD',
        valid_from: '2025-01-01',
        valid_until: '2025-12-31',
        status: 'open',
        tax_amount: '5.00',
        confirm_tax: true,
        line_items: [{ description: 'Legacy Bracket', quantity: '2', unit_price: '50' }],
      }),
    });
    expect(res.status).toBe(201);

    const reopened = openDatabase(srv.dbPath);
    try {
      expect(listPurchaseOrders(reopened).some((po) => po.id === 'PO-2025-9999')).toBe(true);
    } finally {
      reopened.close();
    }
  });

  it('rejects duplicate PO spellings with HTTP 409 and rejects validation errors with 400 / 404', async () => {
    const srv = await startTestApp();

    // Missing vendor -> 404
    const missingVendor = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8801',
        vendor_id: 'VND-DOES-NOT-EXIST',
        currency: 'USD',
        valid_from: '2026-01-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0',
        confirm_tax: true,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(missingVendor.status).toBe(404);

    // Duplicate against seeded PO-2026-1001 in alternate spellings -> 409
    for (const altSpelling of ['po 2026 1001', 'PO20261001', 'PO#2026/1001']) {
      const dupRes = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          po_reference: altSpelling,
          vendor_id: 'VND-001',
          currency: 'USD',
          valid_from: '2026-01-01',
          valid_until: '2027-01-01',
          status: 'open',
          tax_amount: '0',
          confirm_tax: true,
          line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
        }),
      });
      expect(dupRes.status).toBe(409);
    }

    // Over 64 characters normalized reference -> 400
    const longRef = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: `PO-${'1'.repeat(65)}`,
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2026-01-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0',
        confirm_tax: true,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(longRef.status).toBe(400);

    // Unsupported currency -> 400
    const badCurrency = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8802',
        vendor_id: 'VND-001',
        currency: 'EUR',
        valid_from: '2026-01-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0',
        confirm_tax: true,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(badCurrency.status).toBe(400);

    // Invalid calendar date & reversed dates -> 400
    const badDate = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8803',
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2026-02-30',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0',
        confirm_tax: true,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(badDate.status).toBe(400);

    const reversedDates = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8804',
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2027-05-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0',
        confirm_tax: true,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(reversedDates.status).toBe(400);

    // Missing tax confirmation -> 400
    const noTaxConfirm = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8805',
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2026-01-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '0.00',
        confirm_tax: false,
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    });
    expect(noTaxConfirm.status).toBe(400);

    // Printed-value discrepancy blocks save with 400 PRINTED_DISCREPANCY
    const discrepancyRes = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'PO-2026-8806',
        vendor_id: 'VND-001',
        currency: 'USD',
        valid_from: '2026-01-01',
        valid_until: '2027-01-01',
        status: 'open',
        tax_amount: '10.00',
        confirm_tax: true,
        printed_total: '500.00',
        line_items: [{ description: 'Item', quantity: '2', unit_price: '100.00' }],
      }),
    });
    expect(discrepancyRes.status).toBe(400);
    const discBody = (await discrepancyRes.json()) as {
      error: { code: string; details: { discrepancies: unknown[] } };
    };
    expect(discBody.error.code).toBe('PRINTED_DISCREPANCY');
    expect(discBody.error.details.discrepancies.length).toBeGreaterThan(0);
  });

  it('enforces IP rate limiting on POST /api/purchase-orders', async () => {
    const srv = await startTestApp({
      rateLimits: {
        createPurchaseOrder: { maxRequests: 1, windowMs: 60_000, nowMs: () => 9_000 },
      },
    });

    const payload = {
      po_reference: 'PO-2026-9901',
      vendor_id: 'VND-001',
      currency: 'USD',
      valid_from: '2026-01-01',
      valid_until: '2027-01-01',
      status: 'open',
      tax_amount: '0',
      confirm_tax: true,
      line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
    };

    const res1 = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(res1.status).toBe(201);

    const res2 = await fetch(`${srv.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, po_reference: 'PO-2026-9902' }),
    });
    expect(res2.status).toBe(429);
  });
});
