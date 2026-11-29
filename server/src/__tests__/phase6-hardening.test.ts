import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiError } from '@google/genai';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApiErrorSchema,
  type ExtractedInvoice,
} from '@paypilot/shared';
import { createApp } from '../app.js';
import { loadEnv, REPO_ROOT } from '../config/env.js';
import { buildExtractionJsonSchema } from '../config/extraction-prompt.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { getPurchaseOrderBillingLedger } from '../db/purchase-orders.repo.js';
import { createRun, getRunById, getRunStats, listRuns, updateRun } from '../db/runs.repo.js';
import { DEFAULT_SETTINGS, SEED_PURCHASE_ORDERS, SEED_VENDORS } from '../db/seed-data.js';
import { seedReferenceData } from '../db/seed.js';
import { completeStageLog, listStageLogsByRunId, upsertStageRunning } from '../db/stage-logs.repo.js';
import { PipelineQueue } from '../pipeline/queue.js';
import { INTERRUPTED_RUN_ERROR, recoverInterruptedRuns } from '../pipeline/recovery.js';
import {
  evaluateInvoiceDeterministic,
  normaliseInvoice,
  parseDeterministicDate,
} from '../rules/index.js';
import {
  classifyGeminiError,
  computeGeminiRetryDelayMs,
  type GeminiTextClient,
} from '../services/gemini-client.js';
import { generateRunExplanation } from '../services/gemini-explanation.js';
import {
  ExtractionError,
  extractInvoiceWithGemini,
} from '../services/gemini-extraction.js';
import { purgeOrphanedUploadParts } from '../services/intake-files.js';

const FIXED_AS_OF = '2026-11-28';

function makeBaseExtracted(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendor_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
    vendor_address: { value: '420 Industrial Pkwy, Chicago, IL', found: true, confidence: 0.95 },
    vendor_tax_id: { value: '94-3827104', found: true, confidence: 0.99 },
    invoice_number: { value: 'NS-2026-990', found: true, confidence: 0.99 },
    invoice_date: { value: '2026-11-10', found: true, confidence: 0.99 },
    due_date: { value: '2026-12-10', found: true, confidence: 0.99 },
    currency: { value: 'USD', found: true, confidence: 0.99 },
    subtotal: { value: 2000, found: true, confidence: 0.99 },
    tax_amount: { value: 160, found: true, confidence: 0.99 },
    tax_rate: { value: 8, found: true, confidence: 0.99 },
    total: { value: 2160, found: true, confidence: 0.99 },
    po_references: ['PO-2026-1001'],
    line_items: [
      {
        description: 'Heavy-Duty Torque Wrench Set',
        quantity: 10,
        unit_price: 120,
        amount: 1200,
      },
      {
        description: 'Stainless Fastener Assortment Kit',
        quantity: 20,
        unit_price: 40,
        amount: 800,
      },
    ],
    consistency_evidence: [],
    ...overrides,
  };
}

describe('Phase 6 Milestone 1: rules, normalisation, failed-run cleanup, and DB search', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];

  function setupDb(): SqliteDb {
    const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-p6-m1-'));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, 'test.db'));
    dbs.push(db);
    runMigrations(db);
    seedReferenceData(db);
    return db;
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects negative unit prices and zero/negative quantities on ordinary PO line matches', () => {
    const negPriceResult = evaluateInvoiceDeterministic(
      makeBaseExtracted({
        line_items: [
          {
            description: 'Heavy-Duty Torque Wrench Set',
            quantity: 2,
            unit_price: -120,
            amount: 1200,
          },
          {
            description: 'Stainless Fastener Assortment Kit',
            quantity: 20,
            unit_price: 40,
            amount: 800,
          },
        ],
      }),
      {
        vendors: SEED_VENDORS,
        purchaseOrders: SEED_PURCHASE_ORDERS,
        settings: DEFAULT_SETTINGS,
        asOf: FIXED_AS_OF,
      },
    );
    const negPriceRule = negPriceResult.rules.find((r) => r.id === 'line_items_vs_po');
    expect(negPriceRule?.status).toBe('fail');
    expect(JSON.stringify(negPriceRule?.evidence)).toContain('unit price must be a finite non-negative amount');
    expect(negPriceResult.decision).toBe('Flag for review');

    for (const badQty of [0, -3]) {
      const badQtyResult = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          line_items: [
            {
              description: 'Heavy-Duty Torque Wrench Set',
              quantity: badQty,
              unit_price: 120,
              amount: 1200,
            },
            {
              description: 'Stainless Fastener Assortment Kit',
              quantity: 20,
              unit_price: 40,
              amount: 800,
            },
          ],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      const qtyRule = badQtyResult.rules.find((r) => r.id === 'line_items_vs_po');
      expect(qtyRule?.status).toBe('fail');
      expect(JSON.stringify(qtyRule?.evidence)).toContain('quantity must be a finite positive number');
      expect(badQtyResult.decision).toBe('Flag for review');
    }
  });

  it('skips line_items_sum when total and line/subtotal are both absent, while warning or evaluating when data exists', () => {
    const emptyAllMissing = evaluateInvoiceDeterministic(
      makeBaseExtracted({
        subtotal: { value: null, found: false, confidence: 0 },
        tax_amount: { value: null, found: false, confidence: 0 },
        total: { value: null, found: false, confidence: 0 },
        line_items: [],
      }),
      {
        vendors: SEED_VENDORS,
        purchaseOrders: SEED_PURCHASE_ORDERS,
        settings: DEFAULT_SETTINGS,
        asOf: FIXED_AS_OF,
      },
    );
    const skippedSumRule = emptyAllMissing.rules.find((r) => r.id === 'line_items_sum');
    expect(skippedSumRule?.status).toBe('warn');
    expect(skippedSumRule?.evidence?.skipped).toBe(true);

    // When total is present but lines/subtotal missing, line_items_sum warns cleanly (not skipped)
    const missingLinesWithTotal = evaluateInvoiceDeterministic(
      makeBaseExtracted({
        subtotal: { value: null, found: false, confidence: 0 },
        line_items: [],
      }),
      {
        vendors: SEED_VENDORS,
        purchaseOrders: SEED_PURCHASE_ORDERS,
        settings: DEFAULT_SETTINGS,
        asOf: FIXED_AS_OF,
      },
    );
    const warnSumRule = missingLinesWithTotal.rules.find((r) => r.id === 'line_items_sum');
    expect(warnSumRule?.status).toBe('warn');
    expect(warnSumRule?.evidence?.skipped).not.toBe(true);

    // When lines and subtotal exist (even if total missing), line_items_sum evaluates pass/fail
    const linesPresentMissingTotal = evaluateInvoiceDeterministic(
      makeBaseExtracted({
        total: { value: null, found: false, confidence: 0 },
      }),
      {
        vendors: SEED_VENDORS,
        purchaseOrders: SEED_PURCHASE_ORDERS,
        settings: DEFAULT_SETTINGS,
        asOf: FIXED_AS_OF,
      },
    );
    expect(linesPresentMissingTotal.rules.find((r) => r.id === 'line_items_sum')?.status).toBe('pass');
  });

  it('parses YYYY/MM/DD and named-month ordinals cleanly while keeping ambiguous numeric dates rejected, and strips ISO 4217 currency tokens from money strings', () => {
    expect(parseDeterministicDate('2026/05/04', true)).toEqual({
      iso: '2026-05-04',
      ambiguous: false,
    });
    expect(parseDeterministicDate('Nov 10th, 2026', true)).toEqual({
      iso: '2026-11-10',
      ambiguous: false,
    });
    expect(parseDeterministicDate('1st Nov 2026', true)).toEqual({
      iso: '2026-11-01',
      ambiguous: false,
    });
    expect(parseDeterministicDate('2026 Nov 22nd', true)).toEqual({
      iso: '2026-11-22',
      ambiguous: false,
    });
    // Numeric ambiguous dates must remain ambiguous
    expect(parseDeterministicDate('04/05/2026', true)).toEqual({
      iso: null,
      ambiguous: true,
    });
    expect(parseDeterministicDate('05/05/2026', true)).toEqual({
      iso: null,
      ambiguous: true,
    });

    const norm = normaliseInvoice(
      makeBaseExtracted({
        consistency_evidence: [
          {
            type: 'conflicting_totals',
            printed_values: ['USD 2,160.00', '2,500.00 EUR'],
            excerpts: ['Total: USD 2,160.00', 'Balance: 2,500.00 EUR'],
          },
          {
            type: 'written_vs_numeric_total',
            printed_values: ['USD100.50', 'Two thousand one hundred sixty dollars'],
            excerpts: ['USD100.50 vs Two thousand one hundred sixty dollars'],
          },
          {
            type: 'conflicting_totals',
            printed_values: ['XYZ 100.00', '200.00'],
            excerpts: ['Invalid XYZ currency token'],
          },
        ],
      }),
    );
    expect(norm.consistency_findings[0]?.verified).toBe(true);
    expect(norm.consistency_findings[1]?.verified).toBe(true);
    expect(norm.consistency_findings[2]?.verified).toBe(false);
  });

  it('clears partial decision fields on recovered failed runs while preserving completed stage logs, PO budget, and stats counts', () => {
    const db = setupDb();
    const run = createRun(db, {
      id: 'run-interrupted-midway',
      status: 'running',
      origin: 'upload',
      file_name: 'interrupted.pdf',
      file_path: 'uploads/interrupted.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
      created_at: '2026-11-28T10:00:00.000Z',
    });

    upsertStageRunning(db, run.id, 'extraction', { file: 'interrupted.pdf' }, '2026-11-28T10:00:01.000Z');
    completeStageLog(db, {
      runId: run.id,
      stage: 'extraction',
      status: 'success',
      output: { invoice: makeBaseExtracted() },
      error: null,
      endedAt: '2026-11-28T10:00:02.000Z',
      durationMs: 1000,
    });
    upsertStageRunning(db, run.id, 'explanation', { decision: 'Approve' }, '2026-11-28T10:00:03.000Z');

    // Simulate partial decision/billed_lines written before Stage 7/8 interruption
    updateRun(db, run.id, {
      po_id: 'PO-2026-1001',
      invoice_total_cents: 216_000,
      decision: 'Approve',
      risk_score: 0,
      decision_reasons: [{ signal_id: 'ok', tier: 4, severity: 'low', summary: 'Partial approve' }],
      billed_lines: [{ po_line_number: 1, quantity: 10, amount_cents: 120_000 }],
    });

    const queue = new PipelineQueue(() => Promise.resolve());
    const recovery = recoverInterruptedRuns(db, queue, () => '2026-11-28T10:01:00.000Z');
    expect(recovery.failedRunningRunIds).toEqual([run.id]);

    const updated = getRunById(db, run.id);
    expect(updated?.status).toBe('failed');
    expect(updated?.error_message).toBe(INTERRUPTED_RUN_ERROR);
    expect(updated?.decision).toBeNull();
    expect(updated?.risk_score).toBeNull();
    expect(updated?.decision_reasons).toBeNull();
    expect(updated?.billed_lines).toBeNull();

    // Extracted stage log remains preserved
    const logs = listStageLogsByRunId(db, run.id);
    expect(logs.find((l) => l.stage === 'extraction')?.status).toBe('success');
    expect(logs.find((l) => l.stage === 'explanation')?.status).toBe('failed');

    // Failed run does not consume PO budget
    const ledger = getPurchaseOrderBillingLedger(db, 'PO-2026-1001');
    expect(ledger.billed_total_cents).toBe(0);
    expect(ledger.billed_quantity_by_line).toEqual({});

    // Completed stats only count completed runs
    const stats = getRunStats(db);
    expect(stats.failed_runs).toBe(1);
    expect(stats.completed_runs).toBe(0);
    expect(stats.by_decision.Approve).toBe(0);

    // Even if a broken row manually had status='failed' with a stale decision, stats exclude it
    db.prepare(
      `UPDATE runs SET decision = 'Reject' WHERE id = ?`,
    ).run(run.id);
    expect(getRunStats(db).by_decision.Reject).toBe(0);
  });

  it('escapes %, _, and \\ literally in SQLite LIKE vendor and search filters', () => {
    const db = setupDb();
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
});

interface RunningTestServer {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

function listenApp(app: ReturnType<typeof createApp>): Promise<RunningTestServer> {
  return new Promise((resolvePromise) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolvePromise({
        baseUrl: `http://127.0.0.1:${String(address.port)}`,
        port: address.port,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.closeAllConnections();
            server.close((err) => {
              if (err) closeReject(err);
              else closeResolve();
            });
          }),
      });
    });
  });
}

describe('Phase 6 Milestone 2: Gemini retry/backoff, upload cleanup, and rate limiting', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];
  const servers: RunningTestServer[] = [];

  function setupServerDb(envOverrides: Record<string, string> = {}) {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'paypilot-p6-m2-'));
    tempDirs.push(tempDir);
    const uploadDir = path.join(tempDir, 'uploads');
    mkdirSync(uploadDir, { recursive: true });
    const dbPath = path.join(tempDir, 'app.db');
    const db = openDatabase(dbPath);
    dbs.push(db);
    runMigrations(db);
    seedReferenceData(db);
    const env = loadEnv({
      DATABASE_PATH: dbPath,
      UPLOAD_DIR: uploadDir,
      DEMO_MODE: 'true',
      GEMINI_API_KEY: 'test-key-never-leak',
      ...envOverrides,
    });
    return { tempDir, uploadDir, db, env };
  }

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const db of dbs.splice(0)) {
      db.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips nested schema defaults recursively and parses markdown-fenced JSON extraction responses', async () => {
    const schemaJson = buildExtractionJsonSchema();
    const serializedSchema = JSON.stringify(schemaJson);
    expect(schemaJson.$schema).toBeUndefined();
    expect(serializedSchema).not.toContain('"$schema"');
    expect(serializedSchema).not.toContain('"default"');

    const { db, env } = setupServerDb();
    const expected = makeBaseExtracted();
    const client: GeminiTextClient = {
      generateContent: () =>
        Promise.resolve(`\`\`\`json\n${JSON.stringify(expected)}\n\`\`\``),
    };

    const res = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 fenced'),
      'hash-fenced',
      env,
      { geminiClient: client },
    );
    expect(res.attempts).toBe(1);
    expect(res.extracted).toEqual(expected);
  });

  it('honours Retry-After headers, uses bounded exponential backoff with jitter, distinguishes identical-model retries, and skips retries on non-retryable errors', async () => {
    const nowMs = Date.parse('2026-11-29T12:00:00.000Z');
    const numericRetryErr = Object.assign(
      new ApiError({ status: 429, message: 'Rate limited' }),
      { responseHeaders: { 'Retry-After': '3' } },
    );
    expect(classifyGeminiError(numericRetryErr, nowMs).retryAfterMs).toBe(3000);

    const httpDateRetryErr = Object.assign(
      new Error('Service temporarily busy'),
      {
        status: 503,
        headers: new Headers({ 'Retry-After': 'Sun, 29 Nov 2026 12:00:05 GMT' }),
      },
    );
    expect(classifyGeminiError(httpDateRetryErr, nowMs).retryAfterMs).toBe(5000);

    // Bounded exponential backoff with jitter
    const d0Min = computeGeminiRetryDelayMs({ retryAfterMs: null }, 0, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 0,
    });
    const d0Max = computeGeminiRetryDelayMs({ retryAfterMs: null }, 0, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 1,
    });
    const d4Bounded = computeGeminiRetryDelayMs({ retryAfterMs: null }, 4, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 1,
    });
    expect(d0Min).toBe(250);
    expect(d0Max).toBe(500);
    expect(d4Bounded).toBe(2_000);

    // Retry-After caps safely at maxDelayMs
    expect(
      computeGeminiRetryDelayMs({ retryAfterMs: 30_000 }, 0, {
        baseDelayMs: 500,
        maxDelayMs: 4_000,
      }),
    ).toBe(4_000);

    // Identical primary and fallback models -> delayed retry rather than fallback label
    const { db, env } = setupServerDb({
      GEMINI_MODEL: 'gemini-shared-model',
      GEMINI_FALLBACK_MODEL: 'gemini-shared-model',
    });
    const recordedDelays: number[] = [];
    const expected = makeBaseExtracted();
    let callNum = 0;

    const sameModelRecoverClient: GeminiTextClient = {
      generateContent: () => {
        callNum += 1;
        if (callNum === 1) {
          return Promise.reject(
            Object.assign(new ApiError({ status: 429, message: 'Slow down' }), {
              responseHeaders: { 'Retry-After': '2' },
            }),
          );
        }
        return Promise.resolve(JSON.stringify(expected));
      },
    };
    const delayedRes = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 delayed-retry'),
      'hash-delayed-retry',
      env,
      {
        geminiClient: sameModelRecoverClient,
        retry: {
          baseDelayMs: 100,
          maxDelayMs: 5_000,
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      },
    );
    expect(recordedDelays).toEqual([2_000]);
    expect(delayedRes.retryMode).toBe('delayed_retry');
    expect(delayedRes.model).toBe('gemini-shared-model');

    // When identical-model delayed retry also fails, error message reports delayed retry (not fallback)
    const always503Client: GeminiTextClient = {
      generateContent: () => Promise.reject(new ApiError({ status: 503, message: 'Overloaded' })),
    };
    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 fail-both'), 'hash-fail-both', env, {
        geminiClient: always503Client,
        retry: {
          baseDelayMs: 400,
          maxDelayMs: 2_000,
          random: () => 1,
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      }),
    ).rejects.toThrowError(/after delayed retry/i);
    expect(recordedDelays).toEqual([2_000, 400]);

    // Non-retryable 400 produces zero sleeps and zero second attempt in both extraction and explanation
    const nonRetrySleeps: number[] = [];
    const nonRetryCalls: string[] = [];
    const nonRetryClient: GeminiTextClient = {
      generateContent: (req) => {
        nonRetryCalls.push(req.model);
        return Promise.reject(new ApiError({ status: 400, message: 'Bad schema request' }));
      },
    };
    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 400'), 'hash-non-retry', env, {
        geminiClient: nonRetryClient,
        retry: {
          baseDelayMs: 500,
          sleep: (ms) => {
            nonRetrySleeps.push(ms);
            return Promise.resolve();
          },
        },
      }),
    ).rejects.toThrowError(ExtractionError);
    expect(nonRetryCalls).toHaveLength(1);
    expect(nonRetrySleeps).toEqual([]);

    const expNonRetry = await generateRunExplanation(
      {
        decision: 'Approve',
        risk_score: 0,
        decision_reasons: [],
        vendor_match: { outcome: 'exact_or_alias_match', matched_vendor: SEED_VENDORS[0] ?? null, score: 1, candidates: [], notes: [] },
        po_match: { outcome: 'found', po: SEED_PURCHASE_ORDERS[0] ?? null, references: ['PO-2026-1001'], notes: [] },
        normalised: normaliseInvoice(expected),
        rules: [],
        billed_lines: [],
      },
      env,
      {
        geminiClient: nonRetryClient,
        retry: {
          baseDelayMs: 500,
          sleep: (ms) => {
            nonRetrySleeps.push(ms);
            return Promise.resolve();
          },
        },
      },
    );
    expect(expNonRetry.source).toBe('fallback');
    expect(nonRetryCalls).toHaveLength(2); // 1 from extraction + 1 from explanation, zero retries
    expect(nonRetrySleeps).toEqual([]);
  });

  it('cleans up aborted partial upload .part files and sweeps orphaned .upload-*.part on boot & reset without deleting finalized PDFs', async () => {
    const { uploadDir, db, env } = setupServerDb();
    const orphanedPart = path.join(uploadDir, '.upload-orphan-123.part');
    const finalizedPdf = path.join(uploadDir, 'existing-run-final.pdf');
    writeFileSync(orphanedPart, 'partial upload bytes');
    writeFileSync(finalizedPdf, '%PDF-1.4\n%%EOF\n');

    // Boot sweep deletes .upload-*.part while preserving finalized PDFs
    const app = createApp(db, env, { recoverOnBoot: true });
    expect(existsSync(orphanedPart)).toBe(false);
    expect(existsSync(finalizedPdf)).toBe(true);

    const srv = await listenApp(app);
    servers.push(srv);

    // Abort a multipart upload mid-stream before final boundary arrives
    await new Promise<void>((resolveAbort) => {
      const boundary = '----PayPilotAbortBoundary';
      const req = http.request(
        {
          host: '127.0.0.1',
          port: srv.port,
          path: '/api/runs',
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': '65536',
          },
        },
        () => resolveAbort(),
      );
      req.on('error', () => resolveAbort());
      req.write(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="aborted.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n` +
          'A'.repeat(2048),
      );
      setTimeout(() => {
        req.destroy(new Error('client aborted upload'));
        resolveAbort();
      }, 30);
    });

    // Allow Multer/Busboy close callback to flush briefly, then confirm zero .upload-*.part survive
    let survivingParts: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      survivingParts = readdirSync(uploadDir).filter((name) => name.startsWith('.upload-') && name.endsWith('.part'));
      if (survivingParts.length === 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(survivingParts).toEqual([]);

    // Recreate another orphan .part and verify demo reset clears it AND finalized uploads cleanly while preserving test-invoices samples
    const orphan2 = path.join(uploadDir, '.upload-orphan-reset.part');
    writeFileSync(orphan2, 'stale part');
    const resetRes = await fetch(`${srv.baseUrl}/api/demo/reset`, { method: 'POST' });
    expect(resetRes.status).toBe(200);
    expect(existsSync(orphan2)).toBe(false);
    expect(existsSync(finalizedPdf)).toBe(false);
    expect(purgeOrphanedUploadParts(path.join(tempDirs[0] ?? '', 'missing-dir'))).toBe(0);
    expect(existsSync(path.join(REPO_ROOT, 'server', 'test-invoices', 'scenario-1.pdf'))).toBe(true);
  });

  it('enforces separate IP-based sliding-window rate limits for POST /api/runs and POST /api/demo/reset ignoring spoofed X-Forwarded-For headers', async () => {
    const { db, env } = setupServerDb();
    let clockMs = 1_000_000;

    const app = createApp(db, env, {
      pipelineQueue: new PipelineQueue(() => Promise.resolve()),
      rateLimits: {
        createRun: { maxRequests: 2, windowMs: 1_000, nowMs: () => clockMs },
        demoReset: { maxRequests: 1, windowMs: 1_000, nowMs: () => clockMs },
      },
    });
    const srv = await listenApp(app);
    servers.push(srv);

    // Exhaust POST /api/runs limit of 2 (second with spoofed X-Forwarded-For!)
    const run1 = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(run1.status).toBe(202);

    const run2 = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(run2.status).toBe(202);

    // Third attempt from a third spoofed X-Forwarded-For MUST still hit 429 on real socket IP
    const run429 = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.99' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(run429.status).toBe(429);
    expect(Number(run429.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    const err429 = ApiErrorSchema.parse(await run429.json());
    expect(err429.error.code).toBe('RATE_LIMIT_EXCEEDED');

    // Separate bucket: POST /api/demo/reset still allowed while POST /api/runs is rate-limited
    const reset1 = await fetch(`${srv.baseUrl}/api/demo/reset`, { method: 'POST' });
    expect(reset1.status).toBe(200);

    // Second POST /api/demo/reset inside window hits 429
    const reset429 = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '192.0.2.55' },
    });
    expect(reset429.status).toBe(429);
    ApiErrorSchema.parse(await reset429.json());

    // Advance sliding window past 1_000ms -> both endpoints recover cleanly
    clockMs += 1_001;
    const runAfterWindow = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(runAfterWindow.status).toBe(202);

    const resetAfterWindow = await fetch(`${srv.baseUrl}/api/demo/reset`, { method: 'POST' });
    expect(resetAfterWindow.status).toBe(200);
  });
});

