import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PDFDocument } from 'pdf-lib';
import type { ExtractedPurchaseOrder, PurchaseOrderExtractionDraft } from '@paypilot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { countRuns } from '../db/runs.repo.js';
import { seedReferenceData } from '../db/seed.js';
import { upsertSettings } from '../db/settings.repo.js';
import { loadEnv } from '../config/env.js';
import { PipelineEventBus } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';
import type { GeminiTextClient } from '../services/gemini-client.js';
import {
  BoundedPoExtractionCache,
  extractPurchaseOrderFromPdfBuffer,
  PoExtractionError,
} from '../services/po-extraction.js';
import { createApp, type CreateAppOptions } from '../app.js';

interface TestServer {
  baseUrl: string;
  db: ReturnType<typeof openDatabase>;
  uploadDir: string;
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];
const tempDirs: string[] = [];

async function buildSamplePdf(pageCount = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    doc.addPage();
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

function makeValidExtractedPo(overrides: Partial<ExtractedPurchaseOrder> = {}): ExtractedPurchaseOrder {
  return {
    document_type: 'purchase_order',
    po_reference: { value: 'PO-2026-4401', found: true, confidence: 0.98 },
    supplier_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
    currency: { value: '$ USD', found: true, confidence: 0.99 },
    valid_from: { value: '2026-05-01', found: true, confidence: 0.98 },
    valid_until: { value: '2027-05-01', found: true, confidence: 0.98 },
    subtotal: { value: '$1,000.00', found: true, confidence: 0.99 },
    tax_amount: { value: '$80.00', found: true, confidence: 0.99 },
    total: { value: '$1,080.00', found: true, confidence: 0.99 },
    line_items: [
      {
        description: 'Heavy-Duty Wrench',
        quantity: '10',
        unit_price: '$100.00',
        amount: '$1,000.00',
      },
    ],
    ...overrides,
  };
}

async function uploadPdfToExtract(
  baseUrl: string,
  pdfBytes: Buffer,
  fileName = 'sample-po.pdf',
  mime = 'application/pdf',
): Promise<Response> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(pdfBytes)], { type: mime }), fileName);
  return fetch(`${baseUrl}/api/purchase-orders/extract`, {
    method: 'POST',
    body: form,
  });
}

async function startExtractApp(options: CreateAppOptions = {}): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-po-extract-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.db');
  const uploadDir = path.join(dir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });

  const db = openDatabase(dbPath);
  runMigrations(db);
  seedReferenceData(db);

  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_PATH: dbPath,
    UPLOAD_DIR: uploadDir,
    GEMINI_API_KEY: 'super-secret-api-key-123',
    GEMINI_MODEL: 'gemini-primary-test',
    GEMINI_FALLBACK_MODEL: 'gemini-fallback-test',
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
    uploadDir,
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

describe('V1.1 Purchase Order PDF extraction (POST /api/purchase-orders/extract)', () => {
  it('extracts valid PO draft, resolves suggestions cleanly, caches in memory, and leaves zero disk files or invoice DB rows', async () => {
    let calls = 0;
    const mockClient: GeminiTextClient = {
      generateContent: () => {
        calls += 1;
        return Promise.resolve(JSON.stringify(makeValidExtractedPo()));
      },
    };
    const srv = await startExtractApp({ poExtractionGeminiClient: mockClient });
    const pdf = await buildSamplePdf(1);

    const res1 = await uploadPdfToExtract(srv.baseUrl, pdf, 'kestrel-po.pdf');
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { draft: PurchaseOrderExtractionDraft };
    expect(body1.draft.cache_hit).toBe(false);
    expect(body1.draft.document_type).toBe('purchase_order');
    expect(body1.draft.suggestions.currency).toBe('USD');
    expect(body1.draft.suggestions.valid_from_iso).toBe('2026-05-01');
    expect(body1.draft.suggestions.valid_until_iso).toBe('2027-05-01');
    expect(body1.draft.suggestions.tax_amount).toBe('80.00');
    expect(body1.draft.suggestions.suggested_vendors[0]?.vendor_id).toBe('VND-001');
    expect(calls).toBe(1);

    // Repeat upload hits bounded in-memory cache without another Gemini call
    const res2 = await uploadPdfToExtract(srv.baseUrl, pdf, 'kestrel-po.pdf');
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { draft: PurchaseOrderExtractionDraft };
    expect(body2.draft.cache_hit).toBe(true);
    expect(calls).toBe(1);

    // Zero runs, stage_logs, or extraction_cache entries written; uploadDir untouched
    expect(countRuns(srv.db)).toBe(0);
    const stageRow = srv.db.prepare('SELECT COUNT(*) AS c FROM stage_logs').get() as { c: number };
    const cacheRow = srv.db
      .prepare('SELECT COUNT(*) AS c FROM extraction_cache')
      .get() as { c: number };
    expect(stageRow.c).toBe(0);
    expect(cacheRow.c).toBe(0);
    expect(readdirSync(srv.uploadDir)).toEqual([]);
  });

  it('keeps missing values null, ambiguous dates unprefilled, non-USD currency blank, and emits advisory warning for invoices', async () => {
    const mockClient: GeminiTextClient = {
      generateContent: () =>
        Promise.resolve(
          JSON.stringify(
            makeValidExtractedPo({
              document_type: 'invoice',
              currency: { value: 'EUR', found: true, confidence: 0.95 },
              valid_from: { value: '04/05/2026', found: true, confidence: 0.9 },
              valid_until: { value: null, found: false, confidence: 0 },
              tax_amount: { value: null, found: false, confidence: 0 },
            }),
          ),
        ),
    };
    const srv = await startExtractApp({ poExtractionGeminiClient: mockClient });
    const pdf = await buildSamplePdf(1);

    const res = await uploadPdfToExtract(srv.baseUrl, pdf, 'actually-an-invoice.pdf');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { draft: PurchaseOrderExtractionDraft };
    expect(body.draft.document_type).toBe('invoice');
    expect(body.draft.warnings.length).toBeGreaterThan(0);
    expect(body.draft.suggestions.currency).toBeNull();
    expect(body.draft.suggestions.valid_from_iso).toBeNull();
    expect(body.draft.suggestions.valid_from_ambiguous).toBe(true);
    expect(body.draft.suggestions.valid_until_iso).toBeNull();
    expect(body.draft.suggestions.tax_amount).toBeNull();
    expect(countRuns(srv.db)).toBe(0);
  });

  it('retries once on invalid JSON and maps unusable drafts (422), oversized/invalid PDFs (400/413/422), and Gemini outages (503) without leaking secrets', async () => {
    let attempt = 0;
    const retryThenSuccessClient: GeminiTextClient = {
      generateContent: () => {
        attempt += 1;
        if (attempt === 1) return Promise.resolve('{ not valid json');
        return Promise.resolve(JSON.stringify(makeValidExtractedPo()));
      },
    };
    const srvRetry = await startExtractApp({ poExtractionGeminiClient: retryThenSuccessClient });
    const pdf1 = await buildSamplePdf(1);
    const okAfterRetry = await uploadPdfToExtract(srvRetry.baseUrl, pdf1);
    expect(okAfterRetry.status).toBe(200);
    expect(attempt).toBe(2);

    // Double invalid JSON -> 422
    const alwaysBadJsonClient: GeminiTextClient = {
      generateContent: () => Promise.resolve('still invalid json'),
    };
    const srvBadJson = await startExtractApp({ poExtractionGeminiClient: alwaysBadJsonClient });
    const badJsonRes = await uploadPdfToExtract(srvBadJson.baseUrl, pdf1);
    expect(badJsonRes.status).toBe(422);

    // All empty extraction -> 422
    const emptyClient: GeminiTextClient = {
      generateContent: () =>
        Promise.resolve(
          JSON.stringify({
            document_type: 'unclear',
            po_reference: { value: null, found: false, confidence: 0 },
            supplier_name: { value: null, found: false, confidence: 0 },
            currency: { value: null, found: false, confidence: 0 },
            valid_from: { value: null, found: false, confidence: 0 },
            valid_until: { value: null, found: false, confidence: 0 },
            subtotal: { value: null, found: false, confidence: 0 },
            tax_amount: { value: null, found: false, confidence: 0 },
            total: { value: null, found: false, confidence: 0 },
            line_items: [],
          }),
        ),
    };
    const srvEmpty = await startExtractApp({ poExtractionGeminiClient: emptyClient });
    const emptyRes = await uploadPdfToExtract(srvEmpty.baseUrl, pdf1);
    expect(emptyRes.status).toBe(422);

    // 429 from primary & fallback -> 503 with redacted message
    const modelsCalled: string[] = [];
    const outageClient: GeminiTextClient = {
      generateContent: (req) => {
        modelsCalled.push(req.model);
        const err = Object.assign(
          new Error('Resource exhausted for key=super-secret-api-key-123'),
          { status: 429 },
        );
        return Promise.reject(err);
      },
    };
    const srvOutage = await startExtractApp({
      poExtractionGeminiClient: outageClient,
      poExtractionRetry: { baseDelayMs: 0, maxDelayMs: 0 },
    });
    const outageRes = await uploadPdfToExtract(srvOutage.baseUrl, pdf1);
    expect(outageRes.status).toBe(503);
    const outageText = await outageRes.text();
    expect(outageText).not.toContain('super-secret-api-key-123');
    expect(modelsCalled).toEqual(['gemini-primary-test', 'gemini-fallback-test']);

    // Non-PDF MIME / missing file -> 400; corrupt bytes -> 422; > max_pages -> 422; > max_upload_size_mb -> 413
    const nonPdfRes = await uploadPdfToExtract(
      srvOutage.baseUrl,
      Buffer.from('hello'),
      'notes.txt',
      'text/plain',
    );
    expect(nonPdfRes.status).toBe(400);

    const noFileRes = await fetch(`${srvOutage.baseUrl}/api/purchase-orders/extract`, {
      method: 'POST',
      body: new FormData(),
    });
    expect(noFileRes.status).toBe(400);

    const badMagicRes = await uploadPdfToExtract(srvOutage.baseUrl, Buffer.from('not-a-pdf'));
    expect(badMagicRes.status).toBe(422);

    upsertSettings(srvOutage.db, { max_pages: 1, max_upload_size_mb: 1 });
    const twoPagePdf = await buildSamplePdf(2);
    const overPagesRes = await uploadPdfToExtract(srvOutage.baseUrl, twoPagePdf);
    expect(overPagesRes.status).toBe(422);

    const bigBuffer = Buffer.alloc(1024 * 1024 + 500, 0x20);
    bigBuffer.write('%PDF-1.4\n', 0, 'ascii');
    const oversizedRes = await uploadPdfToExtract(srvOutage.baseUrl, bigBuffer);
    expect(oversizedRes.status).toBe(413);
  });

  it('enforces IP rate limiting on POST /api/purchase-orders/extract', async () => {
    const mockClient: GeminiTextClient = {
      generateContent: () => Promise.resolve(JSON.stringify(makeValidExtractedPo())),
    };
    const srv = await startExtractApp({
      poExtractionGeminiClient: mockClient,
      rateLimits: {
        extractPurchaseOrder: { maxRequests: 1, windowMs: 60_000, nowMs: () => 20_000 },
      },
    });
    const pdf = await buildSamplePdf(1);

    const first = await uploadPdfToExtract(srv.baseUrl, pdf);
    expect(first.status).toBe(200);

    const second = await uploadPdfToExtract(srv.baseUrl, pdf);
    expect(second.status).toBe(429);
  });

  it('enforces totalTimeoutMs overall extraction deadline with 504 EXTRACTION_TIMEOUT', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    seedReferenceData(db);

    const slowPrimaryThenFail: GeminiTextClient = {
      generateContent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        throw Object.assign(new Error('Service temporarily unavailable'), { status: 503 });
      },
    };

    try {
      await expect(
        extractPurchaseOrderFromPdfBuffer(
          db,
          {
            buffer: await buildSamplePdf(1),
            originalFileName: 'slow-po.pdf',
            env: {
              geminiApiKey: 'test-key',
              geminiModel: 'gemini-primary-test',
              geminiFallbackModel: 'gemini-fallback-test',
            },
          },
          {
            geminiClient: slowPrimaryThenFail,
            cache: new BoundedPoExtractionCache(4),
            timeoutMs: 100,
            totalTimeoutMs: 25,
            retry: { baseDelayMs: 0, maxDelayMs: 0 },
          },
        ),
      ).rejects.toMatchObject({
        name: 'PoExtractionError',
        status: 504,
        code: 'EXTRACTION_TIMEOUT',
      } satisfies Partial<PoExtractionError>);
    } finally {
      db.close();
    }
  });
});
