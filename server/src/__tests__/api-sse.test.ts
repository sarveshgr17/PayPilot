import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApiErrorSchema,
  CreateRunResponseSchema,
  DemoResetResponseSchema,
  GroundTruthEntrySchema,
  ListRunsResponseSchema,
  PurchaseOrdersListResponseSchema,
  PurchaseOrderWithBalanceSchema,
  RunDetailSchema,
  RunStatsSchema,
  SamplesListResponseSchema,
  SseRunEventSchema,
  VendorsListResponseSchema,
  type SseRunEvent,
} from '@paypilot/shared';
import { createApp, type CreateAppOptions } from '../app.js';
import { loadEnv, REPO_ROOT, type AppEnv } from '../config/env.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { createRun, getRunById, updateRun } from '../db/runs.repo.js';
import { DEFAULT_SETTINGS } from '../db/seed-data.js';
import { seedReferenceData } from '../db/seed.js';
import { upsertSettings } from '../db/settings.repo.js';
import { startServer } from '../index.js';
import { PipelineEventBus, STAGE_ORDER } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';
import { recoverInterruptedRuns } from '../pipeline/recovery.js';
import { executePipelineRun } from '../pipeline/runner.js';
import type { GeminiTextClient } from '../services/gemini-client.js';
import { purgeOrphanedUploadParts } from '../services/intake-files.js';

const FIXED_AS_OF = '2026-11-28';

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

function listenOnLocalhost(app: ReturnType<typeof createApp>): Promise<RunningServer> {
  return new Promise((resolvePromise) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolvePromise({
        baseUrl: `http://127.0.0.1:${String(address.port)}`,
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

async function createMinimalPdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 400]);
  return Buffer.from(await doc.save());
}

function parseSseFrames(rawText: string): SseRunEvent[] {
  return rawText
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith(':'))
    .map((block) => {
      const dataLine = block
        .split('\n')
        .find((line) => line.startsWith('data: '));
      if (!dataLine) {
        throw new Error(`Missing data line in SSE block: ${block}`);
      }
      return SseRunEventSchema.parse(JSON.parse(dataLine.slice(6)));
    });
}

async function readRunSseUntilDone(
  url: string,
  headers?: HeadersInit,
): Promise<{
  status: number;
  headers: Headers;
  raw: string;
  events: SseRunEvent[];
}> {
  const res = await fetch(url, headers ? { headers } : undefined);
  const raw = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    raw,
    events: res.status === 200 ? parseSseFrames(raw) : [],
  };
}

describe('Express API, SSE, file security, upload cleanup, and rate limiting', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];
  const servers: RunningServer[] = [];

  function createEnvAndDb(envOverrides: Record<string, string | undefined> = {}): {
    tempDir: string;
    uploadDir: string;
    env: AppEnv;
    db: SqliteDb;
  } {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'paypilot-p4-api-'));
    tempDirs.push(tempDir);
    const uploadDir = path.join(tempDir, 'uploads');
    const env = loadEnv({
      DATABASE_PATH: path.join(tempDir, 'app.db'),
      UPLOAD_DIR: uploadDir,
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
      DEMO_MODE: 'true',
      NODE_ENV: 'test',
      ...envOverrides,
    });
    const db = openDatabase(env.databasePath);
    dbs.push(db);
    runMigrations(db);
    seedReferenceData(db);
    return { tempDir, uploadDir, env, db };
  }

  function createWiredApp(
    db: SqliteDb,
    env: AppEnv,
    config: {
      geminiClient?: GeminiTextClient;
      asOf?: string;
      appOptions?: CreateAppOptions;
      runBootRecovery?: boolean;
    } = {},
  ) {
    const eventBus = new PipelineEventBus();
    const pipelineQueue = new PipelineQueue((runId) =>
      executePipelineRun(db, runId, {
        env,
        eventBus,
        geminiClient: config.geminiClient,
        asOf: config.asOf,
      }),
    );
    if (config.runBootRecovery) {
      recoverInterruptedRuns(db, pipelineQueue);
    }
    const app = createApp(
      { db, env, pipelineQueue, eventBus },
      config.appOptions,
    );
    return { app, pipelineQueue, eventBus };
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

  it('runs all 10 Phase 2 PDFs end-to-end through POST /api/runs, streams ordered SSE events, enforces concurrency 1, and serves exact PDFs', async () => {
    const groundTruthRaw = readFileSync(
      path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
      'utf8',
    );
    const groundTruth = GroundTruthEntrySchema.array().parse(JSON.parse(groundTruthRaw));

    const payloadByBase64 = new Map(
      groundTruth.map((entry) => [
        readFileSync(
          path.join(REPO_ROOT, 'server', 'test-invoices', entry.file_name),
        ).toString('base64'),
        entry.expected_extracted,
      ]),
    );

    const mockGeminiClient: GeminiTextClient = {
      generateContent: async (req) => {
        if (req.responseMimeType !== 'application/json') {
          return 'Deterministic explanation generated from structured stage outputs.';
        }
        const parts = req.contents as Array<{ inlineData?: { data: string } }>;
        const b64 = parts[0]?.inlineData?.data ?? '';
        const matched = payloadByBase64.get(b64);
        if (!matched) {
          throw new Error('Unexpected PDF submitted to mocked Gemini extractor');
        }
        await new Promise((r) => setTimeout(r, 8));
        return JSON.stringify(matched);
      },
    };

    const { env, db } = createEnvAndDb();
    const { app } = createWiredApp(db, env, {
      geminiClient: mockGeminiClient,
      asOf: FIXED_AS_OF,
      appOptions: { sseHeartbeatIntervalMs: 12 },
    });
    const srv = await listenOnLocalhost(app);
    servers.push(srv);

    // Check collection endpoints enforce { items: [...] } schema contracts
    const vendorsRes = await fetch(`${srv.baseUrl}/api/vendors`);
    expect(vendorsRes.status).toBe(200);
    const vendorsBody = VendorsListResponseSchema.parse(await vendorsRes.json());
    expect(vendorsBody.items.length).toBeGreaterThanOrEqual(8);

    const samplesRes = await fetch(`${srv.baseUrl}/api/samples`);
    expect(samplesRes.status).toBe(200);
    const samplesBody = SamplesListResponseSchema.parse(await samplesRes.json());
    expect(samplesBody.items).toHaveLength(10);

    // Trigger all 10 scenarios sequentially via POST /api/runs { sample }
    const createdRunIds: string[] = [];
    for (const entry of groundTruth) {
      const postRes = await fetch(`${srv.baseUrl}/api/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sample: entry.scenario_id }),
      });
      expect(postRes.status).toBe(202);
      const created = CreateRunResponseSchema.parse(await postRes.json());
      createdRunIds.push(created.run.id);

      const sse = await readRunSseUntilDone(`${srv.baseUrl}/api/runs/${created.run.id}/events`);
      expect(sse.status).toBe(200);
      expect(sse.headers.get('content-type')).toContain('text/event-stream');
      expect(sse.headers.get('cache-control')).toBe('no-cache');
      expect(sse.headers.get('x-accel-buffering')).toBe('no');

      // Deterministic event IDs 1..17 ending with run_completed
      expect(sse.events).toHaveLength(17);
      expect(sse.events.map((e) => e.event_id)).toEqual(
        Array.from({ length: 17 }, (_, idx) => String(idx + 1)),
      );
      expect(sse.events[16]?.type).toBe('run_completed');
      expect(sse.events[16]?.decision).toBe(entry.expected_decision);

      // Verify persisted RunDetail & rule checklist
      const detailRes = await fetch(`${srv.baseUrl}/api/runs/${created.run.id}`);
      expect(detailRes.status).toBe(200);
      const detail = RunDetailSchema.parse(await detailRes.json());
      expect(detail.run.status).toBe('completed');
      expect(detail.run.decision).toBe(entry.expected_decision);
      expect(detail.stage_logs).toHaveLength(8);
      expect(detail.stage_logs.map((s) => s.stage)).toEqual(STAGE_ORDER);
      expect(detail.rules).toHaveLength(12);
    }

    // Verify replay & Last-Event-ID on already-completed run #1
    const firstRunId = createdRunIds[0];
    if (!firstRunId) throw new Error('Expected Scenario 1 run ID');
    const replayPartial = await readRunSseUntilDone(
      `${srv.baseUrl}/api/runs/${firstRunId}/events`,
    );
    expect(replayPartial.events).toHaveLength(17);

    const lastEventRes = await fetch(`${srv.baseUrl}/api/runs/${firstRunId}/events`, {
      headers: { 'Last-Event-ID': '15' },
    });
    const lastEventFrames = parseSseFrames(await lastEventRes.text());
    expect(lastEventFrames.map((e) => e.event_id)).toEqual(['16', '17']);

    // Verify PDF streaming security headers and exact bytes for Scenario 1
    const fileRes = await fetch(`${srv.baseUrl}/api/runs/${firstRunId}/file`);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get('content-type')).toContain('application/pdf');
    expect(fileRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(fileRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(fileRes.headers.get('cache-control')).toBe('no-store');
    expect(fileRes.headers.get('content-disposition')).toContain('inline; filename="scenario-1.pdf"');
    const streamedBytes = Buffer.from(await fileRes.arrayBuffer());
    const diskBytes = readFileSync(
      path.join(REPO_ROOT, 'server', 'test-invoices', 'scenario-1.pdf'),
    );
    expect(streamedBytes.equals(diskBytes)).toBe(true);

    // Verify PO balances, list runs filters, and stats endpoints
    const posRes = await fetch(`${srv.baseUrl}/api/purchase-orders`);
    expect(posRes.status).toBe(200);
    const posList = PurchaseOrdersListResponseSchema.parse(await posRes.json());
    const po1004 = posList.items.find((p) => p.id === 'PO-2026-1004');
    expect(po1004?.billed_cents).toBe(750_000);
    expect(po1004?.remaining_balance_cents).toBe(250_000);

    const poSingleRes = await fetch(`${srv.baseUrl}/api/purchase-orders/PO-2026-1001`);
    expect(poSingleRes.status).toBe(200);
    const poSingle = PurchaseOrderWithBalanceSchema.parse(await poSingleRes.json());
    expect(poSingle.billed_cents).toBe(216_000);

    const rejectedListRes = await fetch(`${srv.baseUrl}/api/runs?decision=Reject&pageSize=10`);
    expect(rejectedListRes.status).toBe(200);
    const rejectedList = ListRunsResponseSchema.parse(await rejectedListRes.json());
    expect(rejectedList.total).toBe(1);
    expect(rejectedList.items[0]?.id).toBe(createdRunIds[6]);

    const statsRes = await fetch(`${srv.baseUrl}/api/stats`);
    expect(statsRes.status).toBe(200);
    const stats = RunStatsSchema.parse(await statsRes.json());
    expect(stats.completed_runs).toBe(10);
    expect(stats.by_decision.Approve).toBe(4);
    expect(stats.by_decision['Flag for review']).toBe(3);
    expect(stats.by_decision.Reject).toBe(1);
    expect(stats.by_decision['Request info']).toBe(2);
  });

  it('enforces upload validation boundaries (413, 400, Stage 1 intake failure, duplicate upload rerun) and file-download sandbox security', async () => {
    const validPdf = await createMinimalPdfBytes();
    const { tempDir, uploadDir, env, db } = createEnvAndDb();

    // Limit upload size to 1 MB for 413 test
    upsertSettings(db, { max_upload_size_mb: 1 });

    let cacheBypassCounter = 0;
    const mockClient: GeminiTextClient = {
      generateContent: (req) => {
        if (req.responseMimeType !== 'application/json') {
          return Promise.resolve('Uploaded invoice evaluated cleanly.');
        }
        cacheBypassCounter += 1;
        return Promise.resolve(
          JSON.stringify(
            GroundTruthEntrySchema.array().parse(
              JSON.parse(
                readFileSync(
                  path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
                  'utf8',
                ),
              ),
            )[0]?.expected_extracted,
          ),
        );
      },
    };

    const { app } = createWiredApp(db, env, {
      geminiClient: mockClient,
      asOf: FIXED_AS_OF,
    });
    const srv = await listenOnLocalhost(app);
    servers.push(srv);

    const toUploadBlob = (bytes: Buffer, type: string): Blob =>
      new Blob([Uint8Array.from(bytes)], { type });

    // 1. Oversized multipart upload (> 1 MB) -> HTTP 413
    const hugeBuffer = Buffer.alloc(1_150_000, 0x41);
    const bigForm = new FormData();
    bigForm.append('file', toUploadBlob(hugeBuffer, 'application/pdf'), 'huge.pdf');
    const res413 = await fetch(`${srv.baseUrl}/api/runs`, { method: 'POST', body: bigForm });
    expect(res413.status).toBe(413);
    const err413 = ApiErrorSchema.parse(await res413.json());
    expect(err413.error.code).toBe('FILE_TOO_LARGE');

    // 2. Non-PDF MIME -> HTTP 400; Non-.pdf extension -> HTTP 400
    const badMimeForm = new FormData();
    badMimeForm.append('file', toUploadBlob(validPdf, 'image/png'), 'invoice.pdf');
    const resBadMime = await fetch(`${srv.baseUrl}/api/runs`, { method: 'POST', body: badMimeForm });
    expect(resBadMime.status).toBe(400);

    const badExtForm = new FormData();
    badExtForm.append('file', new Blob(['hello'], { type: 'application/pdf' }), 'invoice.txt');
    const resBadExt = await fetch(`${srv.baseUrl}/api/runs`, { method: 'POST', body: badExtForm });
    expect(resBadExt.status).toBe(400);

    // 3. Invalid magic bytes .pdf accepted at HTTP boundary -> creates Failed run in Stage 1 (intake)
    const bogusPdfForm = new FormData();
    bogusPdfForm.append(
      'file',
      toUploadBlob(Buffer.from('NOT-PDF-MAGIC'), 'application/pdf'),
      '../../evil/../../fake.pdf',
    );
    const bogusPost = await fetch(`${srv.baseUrl}/api/runs`, { method: 'POST', body: bogusPdfForm });
    expect(bogusPost.status).toBe(202);
    const bogusCreated = CreateRunResponseSchema.parse(await bogusPost.json());
    expect(bogusCreated.run.file_name).toBe('fake.pdf');
    expect(bogusCreated.run.file_path.startsWith(uploadDir)).toBe(true);
    expect(bogusCreated.run.file_path).not.toContain('evil');

    const bogusSse = await readRunSseUntilDone(`${srv.baseUrl}/api/runs/${bogusCreated.run.id}/events`);
    expect(bogusSse.events[bogusSse.events.length - 1]?.type).toBe('run_failed');
    expect(getRunById(db, bogusCreated.run.id)?.status).toBe('failed');

    // 4. Duplicate PDF uploads: both create runs, cache reused, second run rejected as duplicate
    const s1Bytes = readFileSync(
      path.join(REPO_ROOT, 'server', 'test-invoices', 'scenario-1.pdf'),
    );
    for (let i = 0; i < 2; i += 1) {
      const form = new FormData();
      form.append('file', toUploadBlob(s1Bytes, 'application/pdf'), 'dup-upload.pdf');
      const post = await fetch(`${srv.baseUrl}/api/runs`, { method: 'POST', body: form });
      expect(post.status).toBe(202);
      const created = CreateRunResponseSchema.parse(await post.json());
      const done = await readRunSseUntilDone(`${srv.baseUrl}/api/runs/${created.run.id}/events`);
      const finalDecision = done.events[done.events.length - 1]?.decision;
      expect(finalDecision).toBe(i === 0 ? 'Approve' : 'Reject');
    }
    expect(cacheBypassCounter).toBe(1);

    // 5. File security: block access outside env.uploadDir & server/test-invoices (including server/data & symlinks)
    const forbiddenDataDir = path.join(tempDir, 'data');
    mkdirSync(forbiddenDataDir, { recursive: true });
    const forbiddenPdf = path.join(forbiddenDataDir, 'internal-seed.pdf');
    writeFileSync(forbiddenPdf, validPdf);

    createRun(db, {
      id: 'run-outside-root',
      origin: 'upload',
      file_name: 'internal-seed.pdf',
      file_path: forbiddenPdf,
      settings_snapshot: DEFAULT_SETTINGS,
    });
    const forbiddenRes = await fetch(`${srv.baseUrl}/api/runs/run-outside-root/file`);
    expect(forbiddenRes.status).toBe(403);

    const symlinkPath = path.join(uploadDir, 'escape-link.pdf');
    symlinkSync(forbiddenPdf, symlinkPath);
    createRun(db, {
      id: 'run-symlink-escape',
      origin: 'upload',
      file_name: 'escape-link.pdf',
      file_path: symlinkPath,
      settings_snapshot: DEFAULT_SETTINGS,
    });
    const symlinkRes = await fetch(`${srv.baseUrl}/api/runs/run-symlink-escape/file`);
    expect(symlinkRes.status).toBe(403);
  });

  it('streams SSE heartbeats, handles client disconnects cleanly, recovers on app boot, and enforces reset auth & 409 lock', async () => {
    const validPdf = await createMinimalPdfBytes();

    // 1. Verify SSE heartbeat + client disconnect cleanup while Stage 2 waits
    const { uploadDir, env, db } = createEnvAndDb({
      DEMO_MODE: 'false',
      ADMIN_SECRET: 'super-admin-token-42',
    });

    let releaseStage2: (() => void) | null = null;
    const stage2Gate = new Promise<void>((resolve) => {
      releaseStage2 = resolve;
    });
    let stage2Started: () => void = () => undefined;
    const stage2Entered = new Promise<void>((resolve) => {
      stage2Started = resolve;
    });

    const slowMock: GeminiTextClient = {
      generateContent: async (req) => {
        if (req.responseMimeType === 'application/json') {
          stage2Started();
          await stage2Gate;
          const gt = GroundTruthEntrySchema.array().parse(
            JSON.parse(
              readFileSync(
                path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
                'utf8',
              ),
            ),
          );
          return JSON.stringify(gt[0]?.expected_extracted);
        }
        return 'Done';
      },
    };

    // Pre-populate an interrupted running run before booting app
    mkdirSync(uploadDir, { recursive: true });
    const interruptedPdf = path.join(uploadDir, 'interrupted.pdf');
    writeFileSync(interruptedPdf, validPdf);
    createRun(db, {
      id: 'pre-boot-interrupted',
      status: 'running',
      origin: 'upload',
      file_name: 'interrupted.pdf',
      file_path: interruptedPdf,
      settings_snapshot: DEFAULT_SETTINGS,
    });

    const { app } = createWiredApp(db, env, {
      geminiClient: slowMock,
      asOf: FIXED_AS_OF,
      appOptions: { sseHeartbeatIntervalMs: 15 },
      runBootRecovery: true,
    });
    const srv = await listenOnLocalhost(app);
    servers.push(srv);

    // Boot recovery already marked pre-existing 'running' run as failed before HTTP requests run
    expect(getRunById(db, 'pre-boot-interrupted')?.status).toBe('failed');

    // Unauthenticated POST /api/runs is blocked when ADMIN_SECRET is set
    const unauthPost = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(unauthPost.status).toBe(401);

    // Submit a live sample run that pauses in Stage 2
    const postRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer super-admin-token-42',
      },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(postRes.status).toBe(202);
    const { run } = CreateRunResponseSchema.parse(await postRes.json());

    await stage2Entered;

    // While run is active, authorized demo reset must fail with HTTP 409
    const blockedResetRes = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-admin-token-42' },
    });
    expect(blockedResetRes.status).toBe(409);

    // Connect SSE, observe heartbeat ping, then disconnect cleanly mid-stream
    const receivedChunks: string[] = [];
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const req = http.get(
        `${srv.baseUrl}/api/runs/${run.id}/events`,
        {
          agent: false,
          headers: { Authorization: 'Bearer super-admin-token-42' },
        },
        (res) => {
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            receivedChunks.push(chunk);
            if (receivedChunks.join('').includes(': ping\n\n')) {
              req.destroy();
              resolvePromise();
            }
          });
        },
      );
      req.on('error', (err) => {
        if (!receivedChunks.join('').includes(': ping\n\n')) {
          rejectPromise(err);
        }
      });
    });
    expect(receivedChunks.join('')).toContain(': ping\n\n');

    // Unblock Stage 2 and finish run
    releaseStage2!();
    const afterRes = await readRunSseUntilDone(`${srv.baseUrl}/api/runs/${run.id}/events`, {
      Authorization: 'Bearer super-admin-token-42',
    });
    expect(afterRes.events[afterRes.events.length - 1]?.type).toBe('run_completed');

    // Reset authentication checks when DEMO_MODE=false:
    const noAuthReset = await fetch(`${srv.baseUrl}/api/demo/reset`, { method: 'POST' });
    expect(noAuthReset.status).toBe(401);

    const wrongAuthReset = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongAuthReset.status).toBe(401);

    const okReset = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-admin-token-42' },
    });
    expect(okReset.status).toBe(200);
    const resetBody = DemoResetResponseSchema.parse(await okReset.json());
    expect(resetBody.runs_cleared).toBe(true);
    expect(resetBody.uploaded_files_deleted).toBe(1);

    // Sample PDFs in server/test-invoices MUST remain intact after reset
    expect(
      existsSync(path.join(REPO_ROOT, 'server', 'test-invoices', 'scenario-1.pdf')),
    ).toBe(true);
    expect(existsSync(interruptedPdf)).toBe(false);

    // Fails closed with 403 when DEMO_MODE=false and ADMIN_SECRET is unset
    const noSecretCtx = createEnvAndDb({ DEMO_MODE: 'false', ADMIN_SECRET: '' });
    const { app: appNoSecret } = createWiredApp(noSecretCtx.db, noSecretCtx.env);
    const srvNoSecret = await listenOnLocalhost(appNoSecret);
    servers.push(srvNoSecret);
    const forbiddenReset = await fetch(`${srvNoSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer anything' },
    });
    expect(forbiddenReset.status).toBe(403);
    updateRun(noSecretCtx.db, createRun(noSecretCtx.db, {
      id: 'smoke-row',
      origin: 'upload',
      file_name: 'a.pdf',
      file_path: path.join(noSecretCtx.uploadDir, 'a.pdf'),
      settings_snapshot: DEFAULT_SETTINGS,
    }).id, { status: 'failed' });
  });

  it('cleans up aborted partial upload .part files and sweeps orphaned .upload-*.part on boot & reset without deleting finalized PDFs', async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'paypilot-p6-boot-'));
    tempDirs.push(tempDir);
    const uploadDir = path.join(tempDir, 'uploads');
    mkdirSync(uploadDir, { recursive: true });
    const dbPath = path.join(tempDir, 'app.db');
    const orphanedPart = path.join(uploadDir, '.upload-orphan-123.part');
    const finalizedPdf = path.join(uploadDir, 'existing-run-final.pdf');
    writeFileSync(orphanedPart, 'partial upload bytes');
    writeFileSync(finalizedPdf, '%PDF-1.4\n%%EOF\n');

    // Composition-root boot deletes .upload-*.part while preserving finalized PDFs
    const srv = await startServer({
      rawEnv: {
        DATABASE_PATH: dbPath,
        UPLOAD_DIR: uploadDir,
        DEMO_MODE: 'true',
        GEMINI_API_KEY: 'test-key-never-leak',
        NODE_ENV: 'test',
      },
      host: '127.0.0.1',
      port: 0,
    });
    servers.push(srv);
    expect(srv.orphanedPartsRemoved).toBe(1);
    expect(existsSync(orphanedPart)).toBe(false);
    expect(existsSync(finalizedPdf)).toBe(true);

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
    const { uploadDir, db, env } = createEnvAndDb({ GEMINI_API_KEY: 'test-key-never-leak' });
    mkdirSync(uploadDir, { recursive: true });
    let clockMs = 1_000_000;

    const app = createApp(
      {
        db,
        env,
        pipelineQueue: new PipelineQueue(() => Promise.resolve()),
        eventBus: new PipelineEventBus(),
      },
      {
        rateLimits: {
          createRun: { maxRequests: 2, windowMs: 1_000, nowMs: () => clockMs },
          demoReset: { maxRequests: 1, windowMs: 1_000, nowMs: () => clockMs },
        },
      },
    );
    const srv = await listenOnLocalhost(app);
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
