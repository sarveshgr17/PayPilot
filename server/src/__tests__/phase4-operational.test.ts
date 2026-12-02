import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type CreateRunResponse } from '@volt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../config/env.js';
import { openDatabase } from '../db/connection.js';
import { getRunById } from '../db/runs.repo.js';
import { listStageLogsByRunId } from '../db/stage-logs.repo.js';
import { startServer, type StartedServer } from '../index.js';
import type { GeminiTextClient } from '../services/gemini-client.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

describe('Phase 4 X-Request-Id correlation, structured JSON logging, and graceful shutdown', () => {
  it('propagates/generates X-Request-Id on 2xx/4xx responses and logs structured JSON without query strings', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase4-log-'));
    tempDirs.push(dir);
    const logs: Array<Record<string, unknown>> = [];

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: path.join(dir, 'test.db'),
        UPLOAD_DIR: path.join(dir, 'uploads'),
        DEMO_MODE: 'true',
      },
      appOptions: {
        requestLogger: (entry) => {
          logs.push(entry);
        },
      },
    });
    runningServers.push(srv);

    // 1. No X-Request-Id header -> generated UUID, query string stripped from path log
    const res1 = await fetch(`${srv.baseUrl}/api/runs?search=secret_query_token`);
    expect(res1.status).toBe(200);
    const generatedId = res1.headers.get('x-request-id');
    expect(generatedId).toMatch(UUID_RE);

    // 2. Valid incoming X-Request-Id -> echoed on response & logged
    const res2 = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { 'X-Request-Id': 'req-trace-001' },
    });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-request-id')).toBe('req-trace-001');

    // 3. Invalid incoming X-Request-Id -> replaced by fresh UUID
    const res3 = await fetch(`${srv.baseUrl}/api/runs?sortBy=invalid_col`, {
      headers: { 'X-Request-Id': 'bad header with spaces & $invalid' },
    });
    expect(res3.status).toBe(400);
    const replacedId = res3.headers.get('x-request-id');
    expect(replacedId).toMatch(UUID_RE);
    expect(replacedId).not.toBe('bad header with spaces & $invalid');

    // 4. 404 route still carries X-Request-Id and emits structured JSON log
    const res4 = await fetch(`${srv.baseUrl}/api/nonexistent-endpoint`, {
      headers: { 'X-Request-Id': 'req-404-trace' },
    });
    expect(res4.status).toBe(404);
    expect(res4.headers.get('x-request-id')).toBe('req-404-trace');

    // 5. Malformed JSON triggers global error handler with request_id logging
    const res5 = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Request-Id': 'req-bad-json',
      },
      body: '{bad json',
    });
    expect(res5.status).toBe(400);
    expect(res5.headers.get('x-request-id')).toBe('req-bad-json');

    const httpRequests = logs.filter((entry) => entry.event === 'http_request');
    expect(httpRequests).toHaveLength(5);

    expect(httpRequests[0]).toMatchObject({
      level: 'info',
      event: 'http_request',
      request_id: generatedId,
      method: 'GET',
      path: '/api/runs',
      status: 200,
    });
    expect(typeof httpRequests[0]?.duration_ms).toBe('number');
    expect(JSON.stringify(logs)).not.toContain('secret_query_token');

    expect(httpRequests[1]).toMatchObject({
      request_id: 'req-trace-001',
      method: 'GET',
      path: '/api/health',
      status: 200,
    });
    expect(httpRequests[2]).toMatchObject({
      request_id: replacedId,
      method: 'GET',
      path: '/api/runs',
      status: 400,
    });
    expect(httpRequests[3]).toMatchObject({
      request_id: 'req-404-trace',
      method: 'GET',
      path: '/api/nonexistent-endpoint',
      status: 404,
    });

    const httpErrors = logs.filter((entry) => entry.event === 'http_error');
    expect(httpErrors.some((entry) => entry.request_id === 'req-bad-json')).toBe(true);
  });

  it('waits for in-flight runs during graceful close(), checkpoints SQLite WAL, and cleans up signal listeners idempotently', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase4-shutdown-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'graceful.db');

    const v1GroundTruth = JSON.parse(
      readFileSync(
        path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
        'utf8',
      ),
    ) as Array<{ scenario_id: string; expected_extracted: unknown }>;
    const scenario1Expected = v1GroundTruth.find((g) => g.scenario_id === '1')?.expected_extracted;
    expect(scenario1Expected).toBeDefined();

    let notifyExtractionStarted: () => void = () => undefined;
    const extractionStarted = new Promise<void>((resolve) => {
      notifyExtractionStarted = resolve;
    });

    const mockGemini: GeminiTextClient = {
      generateContent: async (req) => {
        if (req.responseMimeType === 'application/json' && req.contents && JSON.stringify(req.contents).includes('application/pdf')) {
          notifyExtractionStarted();
          await new Promise((resolve) => setTimeout(resolve, 90));
          return JSON.stringify(scenario1Expected);
        }
        return JSON.stringify({
          explanation: 'Graceful shutdown drained run cleanly.',
          vendor_email_draft: null,
        });
      },
    };

    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      installSignalHandlers: true,
      shutdownTimeoutMs: 5_000,
      rawEnv: {
        NODE_ENV: 'test',
        DATABASE_PATH: dbPath,
        UPLOAD_DIR: path.join(dir, 'uploads'),
        GEMINI_API_KEY: 'mock-test-key',
        DEMO_MODE: 'true',
      },
      runnerOptions: {
        geminiClient: mockGemini,
        asOf: '2026-11-28',
      },
    });
    runningServers.push(srv);

    expect(process.listenerCount('SIGINT')).toBe(sigintBefore + 1);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore + 1);

    // Fetch sample 1 and start an invoice run
    const samplesRes = await fetch(`${srv.baseUrl}/api/samples`);
    const { items: samples } = (await samplesRes.json()) as {
      items: Array<{ scenario_id: string }>;
    };
    const sample1Id = samples[0]?.scenario_id;
    expect(sample1Id).toBeDefined();
    if (!sample1Id) return;

    const createRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sample: sample1Id }),
    });
    expect(createRes.status).toBe(202);
    const { run: submittedRun } = (await createRes.json()) as CreateRunResponse;

    // Wait until Gemini extraction is actively in progress, then call close() concurrently multiple times
    await extractionStarted;
    await Promise.all([srv.close(), srv.close(), srv.close()]);
    // Subsequent sequential call after completion should also be idempotent
    await srv.close();

    expect(srv.db.open).toBe(false);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);

    // WAL should be truncated (either absent or 0 bytes after clean checkpoint + close)
    const walPath = `${dbPath}-wal`;
    if (existsSync(walPath)) {
      expect(statSync(walPath).size).toBe(0);
    }

    // Reopen database and confirm the in-flight run finished cleanly before DB closed
    const reopened = openDatabase(dbPath);
    try {
      const persisted = getRunById(reopened, submittedRun.id);
      expect(persisted?.status).toBe('completed');
      expect(persisted?.decision).toBe('Approve');
      expect(listStageLogsByRunId(reopened, submittedRun.id)).toHaveLength(8);
    } finally {
      reopened.close();
    }
  });
});
