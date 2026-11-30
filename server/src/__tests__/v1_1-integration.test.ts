import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  V11GroundTruthSchema,
  type PurchaseOrderWithBalance,
  type Vendor,
} from '@paypilot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../config/env.js';
import { getPurchaseOrderWithBalanceById, listPurchaseOrders } from '../db/purchase-orders.repo.js';
import { countRuns, getRunDetailById } from '../db/runs.repo.js';
import { listVendors } from '../db/vendors.repo.js';
import { startServer, type StartedServer } from '../index.js';
import type { GeminiTextClient } from '../services/gemini-client.js';

const runningServers: StartedServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('V1.1 End-to-End onboarding, pipeline matching, persistence, and demo reset', () => {
  it('completes vendor creation -> PO extraction & save -> real invoice pipeline approval -> restart persistence -> clean demo reset', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-v11-e2e-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'app.db');
    const uploadDir = path.join(dir, 'uploads');

    const v11Dir = path.join(REPO_ROOT, 'server', 'test-invoices', 'v1_1');
    const groundTruth = V11GroundTruthSchema.parse(
      JSON.parse(readFileSync(path.join(v11Dir, 'v1_1_ground_truth.json'), 'utf8')),
    );
    const v1GroundTruth = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'), 'utf8'),
    ) as Array<{ scenario_id: string; expected_extracted: unknown }>;
    const scenario1Expected = v1GroundTruth.find((g) => g.scenario_id === '1')?.expected_extracted;
    expect(scenario1Expected).toBeDefined();

    // Shared mock Gemini returning PO extraction for PO prompt and invoice extraction for invoice prompt
    const mockInvoiceGemini: GeminiTextClient = {
      generateContent: (req) => {
        if (req.systemInstruction?.includes('explanation')) {
          return Promise.resolve(
            JSON.stringify({
              explanation: 'Invoice matches the newly registered vendor and purchase order.',
              vendor_email_draft: null,
            }),
          );
        }
        return Promise.resolve(JSON.stringify(groundTruth.invoice.expected_extracted));
      },
    };
    const mockPoGemini: GeminiTextClient = {
      generateContent: () => Promise.resolve(JSON.stringify(groundTruth.po_clean.expected_extracted)),
    };

    const boot1 = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: dbPath,
        UPLOAD_DIR: uploadDir,
        GEMINI_API_KEY: 'mock-test-key',
        DEMO_MODE: 'true',
      },
      appOptions: { poExtractionGeminiClient: mockPoGemini },
      runnerOptions: { geminiClient: mockInvoiceGemini, asOf: '2026-11-30' },
    });
    runningServers.push(boot1);

    // 1. Register new approved vendor via POST /api/vendors
    const vendorRes = await fetch(`${boot1.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(groundTruth.vendor_setup),
    });
    expect(vendorRes.status).toBe(201);
    const { vendor } = (await vendorRes.json()) as { vendor: Vendor };
    expect(vendor.id).toBe('VND-105');

    // 2. Upload synthetic po-clean.pdf to POST /api/purchase-orders/extract
    const poBytes = readFileSync(path.join(v11Dir, groundTruth.po_clean.file_name));
    const poForm = new FormData();
    poForm.append('file', new Blob([new Uint8Array(poBytes)], { type: 'application/pdf' }), 'po-clean.pdf');
    const extractRes = await fetch(`${boot1.baseUrl}/api/purchase-orders/extract`, {
      method: 'POST',
      body: poForm,
    });
    expect(extractRes.status).toBe(200);
    expect(countRuns(boot1.db)).toBe(0);

    // 3. Save reviewed PO linking VND-105
    const poSaveRes = await fetch(`${boot1.baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        po_reference: 'po 2026 3501',
        vendor_id: vendor.id,
        currency: 'USD',
        valid_from: '2026-06-01',
        valid_until: '2027-12-31',
        status: 'open',
        tax_amount: '528.00',
        confirm_tax: true,
        printed_subtotal: '6600.00',
        printed_tax: '528.00',
        printed_total: '7128.00',
        line_items: [
          {
            description: 'Autonomous Pallet Scanner Unit',
            quantity: '4',
            unit_price: '1250.00',
            printed_amount: '5000.00',
          },
          {
            description: 'Industrial LiDAR Calibration Kit',
            quantity: '5',
            unit_price: '320.00',
            printed_amount: '1600.00',
          },
        ],
      }),
    });
    expect(poSaveRes.status).toBe(201);
    const { purchase_order: savedPo } = (await poSaveRes.json()) as {
      purchase_order: PurchaseOrderWithBalance;
    };
    expect(savedPo.id).toBe('PO-2026-3501');

    // 4. Process synthetic invoice-for-new-po.pdf through REAL pipeline without restart
    const invBytes = readFileSync(path.join(v11Dir, groundTruth.invoice.file_name));
    const invForm = new FormData();
    invForm.append(
      'file',
      new Blob([new Uint8Array(invBytes)], { type: 'application/pdf' }),
      'invoice-for-new-po.pdf',
    );
    const createRunRes = await fetch(`${boot1.baseUrl}/api/runs`, {
      method: 'POST',
      body: invForm,
    });
    expect(createRunRes.status).toBe(202);
    const { run: queuedRun } = (await createRunRes.json()) as { run: { id: string } };
    await boot1.pipelineQueue.waitForIdle();

    const detail = getRunDetailById(boot1.db, queuedRun.id);
    expect(detail?.run.status).toBe('completed');
    expect(detail?.run.vendor_id).toBe('VND-105');
    expect(detail?.run.po_id).toBe('PO-2026-3501');
    expect(detail?.run.decision).toBe('Approve');
    expect(detail?.run.risk_score).toBe(0);

    // PO ledger immediately reflects consumption ($7,128.00 billed, $0.00 remaining)
    const livePo = getPurchaseOrderWithBalanceById(boot1.db, 'PO-2026-3501');
    expect(livePo?.billed_cents).toBe(712_800);
    expect(livePo?.remaining_balance_cents).toBe(0);

    // 5. Ordinary restart preserves user-created vendor, PO, and invoice run
    await boot1.close();
    runningServers.pop();

    const scenario1Gemini: GeminiTextClient = {
      generateContent: (req) => {
        if (req.systemInstruction?.includes('explanation')) {
          return Promise.resolve(
            JSON.stringify({
              explanation: 'Clean match.',
              vendor_email_draft: null,
            }),
          );
        }
        return Promise.resolve(JSON.stringify(scenario1Expected));
      },
    };

    const boot2 = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: dbPath,
        UPLOAD_DIR: uploadDir,
        GEMINI_API_KEY: 'mock-test-key',
        DEMO_MODE: 'true',
      },
      appOptions: { poExtractionGeminiClient: mockPoGemini },
      runnerOptions: { geminiClient: scenario1Gemini, asOf: '2026-11-30' },
    });
    runningServers.push(boot2);

    expect(listVendors(boot2.db).some((v) => v.id === 'VND-105')).toBe(true);
    expect(listPurchaseOrders(boot2.db).some((po) => po.id === 'PO-2026-3501')).toBe(true);

    // 6. Demo reset removes user-created PO and vendor (in FK-safe order) while preserving seed records
    const resetRes = await fetch(`${boot2.baseUrl}/api/demo/reset`, { method: 'POST' });
    expect(resetRes.status).toBe(200);
    expect(listVendors(boot2.db)).toHaveLength(13);
    expect(listPurchaseOrders(boot2.db)).toHaveLength(13);
    expect(listVendors(boot2.db).some((v) => v.id === 'VND-105')).toBe(false);
    expect(listPurchaseOrders(boot2.db).some((po) => po.id === 'PO-2026-3501')).toBe(false);

    // 7. V1 Scenario 1 still approves cleanly after reset
    const s1Res = await fetch(`${boot2.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(s1Res.status).toBe(202);
    const { run: s1Run } = (await s1Res.json()) as { run: { id: string } };
    await boot2.pipelineQueue.waitForIdle();
    const s1Detail = getRunDetailById(boot2.db, s1Run.id);
    expect(s1Detail?.run.decision).toBe('Approve');
  });
});
