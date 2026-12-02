import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BatchCreateRunsResponseSchema,
  GroundTruthEntrySchema,
  MAX_BATCH_UPLOAD_FILES,
  type ExtractedInvoice,
} from '@volt/shared';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../config/env.js';
import { getPurchaseOrderWithBalanceById } from '../db/purchase-orders.repo.js';
import { countRuns, getRunById } from '../db/runs.repo.js';
import { startServer, type StartedServer } from '../index.js';
import type { GeminiTextClient } from '../services/gemini-client.js';

const FIXED_AS_OF = '2026-11-28';
const runningServers: StartedServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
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

async function createUniqueSyntheticPdf(label: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 400]);
  const base = Buffer.from(await doc.save());
  return Buffer.concat([base, Buffer.from(`\n% ${label}\n`)]);
}

function makeCleanExtracted(invoiceNumber: string): ExtractedInvoice {
  return {
    vendor_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
    vendor_address: { value: '420 Industrial Pkwy, Chicago, IL', found: true, confidence: 0.95 },
    vendor_tax_id: { value: '94-3827104', found: true, confidence: 0.99 },
    invoice_number: { value: invoiceNumber, found: true, confidence: 0.99 },
    invoice_date: { value: '2026-11-10', found: true, confidence: 0.99 },
    due_date: { value: '2026-12-10', found: true, confidence: 0.99 },
    currency: { value: 'USD', found: true, confidence: 0.99 },
    subtotal: { value: 1200, found: true, confidence: 0.99 },
    tax_amount: { value: 96, found: true, confidence: 0.99 },
    tax_rate: { value: 8, found: true, confidence: 0.99 },
    total: { value: 1296, found: true, confidence: 0.99 },
    po_references: ['PO-2026-1001'],
    line_items: [
      {
        description: 'Heavy-Duty Torque Wrench Set',
        quantity: 10,
        unit_price: 120,
        amount: 1200,
      },
    ],
    consistency_evidence: [],
  };
}

function extractInlinePdfBase64(contents: unknown): string | null {
  if (!Array.isArray(contents)) return null;
  for (const part of contents) {
    if (!part || typeof part !== 'object') continue;
    const inlineData = (part as Record<string, unknown>).inlineData;
    if (inlineData && typeof inlineData === 'object') {
      const data = (inlineData as Record<string, unknown>).data;
      if (typeof data === 'string') {
        return data;
      }
    }
  }
  return null;
}

describe('Phase 3 two-lane pipeline concurrency and batch invoice upload', () => {
  it('executes extraction calls concurrently across parallel workers on POST /api/runs/batch', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase3-parallel-'));
    tempDirs.push(dir);
    const uploadDir = path.join(dir, 'uploads');

    const pdfA = await createUniqueSyntheticPdf('batch-a');
    const pdfB = await createUniqueSyntheticPdf('batch-b');
    const pdfC = await createUniqueSyntheticPdf('batch-c');
    const payloadByBase64 = new Map<string, ExtractedInvoice>([
      [pdfA.toString('base64'), makeCleanExtracted('INV-PAR-A')],
      [pdfB.toString('base64'), makeCleanExtracted('INV-PAR-B')],
      [pdfC.toString('base64'), makeCleanExtracted('INV-PAR-C')],
    ]);

    let inFlight = 0;
    let maxObservedInFlight = 0;

    const mockGemini: GeminiTextClient = {
      generateContent: async (req) => {
        const pdfBase64 = extractInlinePdfBase64(req.contents);
        if (!pdfBase64) {
          return JSON.stringify({
            explanation: 'Parallel batch test explanation.',
            vendor_email_draft: null,
          });
        }

        inFlight += 1;
        maxObservedInFlight = Math.max(maxObservedInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 45));
          const extracted = payloadByBase64.get(pdfBase64) ?? makeCleanExtracted('INV-FALLBACK');
          return JSON.stringify(extracted);
        } finally {
          inFlight -= 1;
        }
      },
    };

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: path.join(dir, 'test.db'),
        UPLOAD_DIR: uploadDir,
        GEMINI_API_KEY: 'mock-test-key',
        DEMO_MODE: 'true',
      },
      runnerOptions: {
        geminiClient: mockGemini,
        asOf: FIXED_AS_OF,
      },
    });
    runningServers.push(srv);

    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(pdfA)], { type: 'application/pdf' }), 'a.pdf');
    form.append('files', new Blob([new Uint8Array(pdfB)], { type: 'application/pdf' }), 'b.pdf');
    form.append('files', new Blob([new Uint8Array(pdfC)], { type: 'application/pdf' }), 'c.pdf');

    const res = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(202);
    const body = BatchCreateRunsResponseSchema.parse(await res.json());
    expect(body.runs).toHaveLength(3);

    await srv.pipelineQueue.waitForIdle();

    expect(maxObservedInFlight).toBeGreaterThanOrEqual(2);
    for (const run of body.runs) {
      const completed = getRunById(srv.db, run.id);
      expect(completed?.status).toBe('completed');
    }
  });

  it('serializes PO ledger mutations atomically across concurrent runs for Scenarios 4a, 4b, 4c', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase3-ledger-'));
    tempDirs.push(dir);
    const uploadDir = path.join(dir, 'uploads');

    const groundTruth = GroundTruthEntrySchema.array().parse(
      JSON.parse(
        readFileSync(
          path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
          'utf8',
        ),
      ),
    );
    const scenarioById = new Map(groundTruth.map((g) => [g.scenario_id, g]));

    let release4aExtraction!: () => void;
    const gate4aExtraction = new Promise<void>((resolve) => {
      release4aExtraction = resolve;
    });
    let release4cExtraction!: () => void;
    const gate4cExtraction = new Promise<void>((resolve) => {
      release4cExtraction = resolve;
    });

    const byBase64 = new Map<
      string,
      { id: '4a' | '4b' | '4c'; bytes: Buffer; extracted: ExtractedInvoice }
    >();
    const pdfsByScenario: Record<string, { fileName: string; bytes: Buffer }> = {};

    for (const sid of ['4a', '4b', '4c'] as const) {
      const entry = scenarioById.get(sid);
      expect(entry).toBeDefined();
      if (!entry) return;
      const bytes = readFileSync(
        path.join(REPO_ROOT, 'server', 'test-invoices', entry.file_name),
      );
      pdfsByScenario[sid] = { fileName: entry.file_name, bytes };
      byBase64.set(bytes.toString('base64'), {
        id: sid,
        bytes,
        extracted: entry.expected_extracted,
      });
    }

    const mockGemini: GeminiTextClient = {
      generateContent: async (req) => {
        const pdfBase64 = extractInlinePdfBase64(req.contents);
        if (!pdfBase64) {
          return JSON.stringify({
            explanation: 'Cumulative PO ledger check completed cleanly.',
            vendor_email_draft: null,
          });
        }
        const match = byBase64.get(pdfBase64);
        expect(match).toBeDefined();
        if (match?.id === '4a') {
          await gate4aExtraction;
        } else if (match?.id === '4c') {
          await gate4cExtraction;
        }
        return JSON.stringify(match?.extracted);
      },
    };

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: path.join(dir, 'test.db'),
        UPLOAD_DIR: uploadDir,
        GEMINI_API_KEY: 'mock-test-key',
        DEMO_MODE: 'true',
      },
      runnerOptions: {
        geminiClient: mockGemini,
        asOf: FIXED_AS_OF,
      },
    });
    runningServers.push(srv);

    const waitUntilRunCompleted = (runId: string): Promise<void> => {
      if (getRunById(srv.db, runId)?.status === 'completed') {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const unsubscribe = srv.eventBus.subscribe(runId, (ev) => {
          if (ev.type === 'run_completed' || getRunById(srv.db, runId)?.status === 'completed') {
            unsubscribe();
            resolve();
          }
        });
        if (getRunById(srv.db, runId)?.status === 'completed') {
          unsubscribe();
          resolve();
        }
      });
    };

    const form = new FormData();
    for (const sid of ['4a', '4b', '4c'] as const) {
      const item = pdfsByScenario[sid];
      if (!item) return;
      form.append(
        'files',
        new Blob([new Uint8Array(item.bytes)], { type: 'application/pdf' }),
        item.fileName,
      );
    }

    const res = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(202);
    const body = BatchCreateRunsResponseSchema.parse(await res.json());
    expect(body.runs).toHaveLength(3);

    const queued4a = body.runs.find((r) => r.file_name === pdfsByScenario['4a']?.fileName);
    const queued4b = body.runs.find((r) => r.file_name === pdfsByScenario['4b']?.fileName);
    expect(queued4a).toBeDefined();
    expect(queued4b).toBeDefined();

    try {
      // Wait for 4b ($3,500) to commit completed status & billed_lines before releasing 4a ($4,000)
      if (queued4b) {
        await waitUntilRunCompleted(queued4b.id);
      }
      release4aExtraction();

      // Wait for 4a ($4,000, cumulative $7,500) to commit completed status before releasing 4c ($3,000)
      if (queued4a) {
        await waitUntilRunCompleted(queued4a.id);
      }
      release4cExtraction();

      await srv.pipelineQueue.waitForIdle();
    } finally {
      release4aExtraction();
      release4cExtraction();
    }

    const finalRuns = body.runs.map((r) => getRunById(srv.db, r.id));
    for (const r of finalRuns) {
      expect(r?.status).toBe('completed');
    }

    const decisions = finalRuns.map((r) => r?.decision);
    expect(decisions.filter((d) => d === 'Approve')).toHaveLength(2);
    expect(decisions.filter((d) => d === 'Flag for review')).toHaveLength(1);

    // Fastest two (4b + 4a) Approved ($7,500); slowest extractor (4c) entered ledgerMutex last and Flagged
    const run4a = finalRuns.find((r) => r?.file_name === pdfsByScenario['4a']?.fileName);
    const run4b = finalRuns.find((r) => r?.file_name === pdfsByScenario['4b']?.fileName);
    const run4c = finalRuns.find((r) => r?.file_name === pdfsByScenario['4c']?.fileName);
    expect(run4b?.decision).toBe('Approve');
    expect(run4a?.decision).toBe('Approve');
    expect(run4c?.decision).toBe('Flag for review');

    const po1004 = getPurchaseOrderWithBalanceById(srv.db, 'PO-2026-1004');
    expect(po1004?.billed_cents).toBe(750_000);
    expect(po1004?.remaining_balance_cents).toBe(250_000);
  });

  it('rejects empty batches, >15 files, and mixed valid/invalid files atomically with zero orphan DB rows or disk files', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase3-validate-'));
    tempDirs.push(dir);
    const uploadDir = path.join(dir, 'uploads');

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: path.join(dir, 'test.db'),
        UPLOAD_DIR: uploadDir,
        DEMO_MODE: 'true',
      },
    });
    runningServers.push(srv);

    const validPdf = await createUniqueSyntheticPdf('valid-batch-file');
    const baselineRunsCount = countRuns(srv.db);

    // 1. 0 files -> 400
    const emptyForm = new FormData();
    const emptyRes = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: emptyForm,
    });
    expect(emptyRes.status).toBe(400);
    expect(countRuns(srv.db)).toBe(baselineRunsCount);
    expect(readdirSync(uploadDir)).toHaveLength(0);

    // 2. >15 files -> 400 with full temp cleanup
    const overLimitForm = new FormData();
    for (let i = 0; i < MAX_BATCH_UPLOAD_FILES + 1; i += 1) {
      overLimitForm.append(
        'files',
        new Blob([new Uint8Array(validPdf)], { type: 'application/pdf' }),
        `invoice-${String(i)}.pdf`,
      );
    }
    const overLimitRes = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: overLimitForm,
    });
    expect(overLimitRes.status).toBe(400);
    expect(countRuns(srv.db)).toBe(baselineRunsCount);
    expect(readdirSync(uploadDir)).toHaveLength(0);

    // 3. 2 valid PDFs + 1 disguised non-PDF (invalid %PDF- magic bytes) -> 400 and 0 leftover files
    const mixedMagicForm = new FormData();
    mixedMagicForm.append(
      'files',
      new Blob([new Uint8Array(validPdf)], { type: 'application/pdf' }),
      'ok1.pdf',
    );
    mixedMagicForm.append(
      'files',
      new Blob([new Uint8Array(validPdf)], { type: 'application/pdf' }),
      'ok2.pdf',
    );
    mixedMagicForm.append(
      'files',
      new Blob([Buffer.from('NOT_A_REAL_PDF_HEADER')], { type: 'application/pdf' }),
      'fake.pdf',
    );
    const mixedMagicRes = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: mixedMagicForm,
    });
    expect(mixedMagicRes.status).toBe(400);
    expect(countRuns(srv.db)).toBe(baselineRunsCount);
    expect(readdirSync(uploadDir)).toHaveLength(0);

    // 4. 2 valid PDFs + 1 wrong extension/MIME (.txt) -> 400 and 0 leftover files
    const mixedExtForm = new FormData();
    mixedExtForm.append(
      'files',
      new Blob([new Uint8Array(validPdf)], { type: 'application/pdf' }),
      'ok1.pdf',
    );
    mixedExtForm.append(
      'files',
      new Blob([Buffer.from('plain text')], { type: 'text/plain' }),
      'notes.txt',
    );
    const mixedExtRes = await fetch(`${srv.baseUrl}/api/runs/batch`, {
      method: 'POST',
      body: mixedExtForm,
    });
    expect(mixedExtRes.status).toBe(400);
    expect(countRuns(srv.db)).toBe(baselineRunsCount);
    expect(readdirSync(uploadDir)).toHaveLength(0);
  });
});
