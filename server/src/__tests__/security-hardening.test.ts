import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiErrorSchema } from '@paypilot/shared';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../app.js';
import { loadEnv, type AppEnv } from '../config/env.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { seedReferenceData } from '../db/seed.js';
import { createIpRateLimiter } from '../middleware/rate-limit.js';
import { PipelineEventBus } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';
import { redactSecrets, type GeminiTextClient } from '../services/gemini-client.js';
import {
  BoundedPoExtractionCache,
  extractPurchaseOrderFromPdfBuffer,
  PoExtractionError,
} from '../services/po-extraction.js';

interface RunningServer {
  baseUrl: string;
  db: SqliteDb;
  env: AppEnv;
  close: () => Promise<void>;
}

const openServers: RunningServer[] = [];
const tempDirs: string[] = [];

async function startTestApp(
  envOverrides: NodeJS.ProcessEnv = {},
  appOptions: CreateAppOptions = {},
): Promise<RunningServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-sec-'));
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
    DEMO_MODE: 'true',
    ...envOverrides,
  });

  const eventBus = new PipelineEventBus();
  const queue = new PipelineQueue(() => Promise.resolve());
  const app = createApp({ db, env, pipelineQueue: queue, eventBus }, appOptions);

  const server: http.Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;

  const instance: RunningServer = {
    baseUrl: `http://127.0.0.1:${String(addr.port)}`,
    db,
    env,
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

async function buildMinimalPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return Buffer.from(await doc.save());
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

describe('Security hardening checks', () => {
  it('fails closed on production POST /api/demo/reset even when DEMO_MODE=true unless explicitly opted in', async () => {
    // 1. NODE_ENV=production + DEMO_MODE=true + no ADMIN_RESET_SECRET -> 403 RESET_FORBIDDEN
    const prodNoSecret = await startTestApp({
      NODE_ENV: 'production',
      DEMO_MODE: 'true',
      ADMIN_RESET_SECRET: '',
    });
    const res403 = await fetch(`${prodNoSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(res403.status).toBe(403);
    const err403 = ApiErrorSchema.parse(await res403.json());
    expect(err403.error.code).toBe('RESET_FORBIDDEN');

    // 2. NODE_ENV=production + DEMO_MODE=true + ADMIN_RESET_SECRET -> requires Bearer auth
    const prodWithSecret = await startTestApp({
      NODE_ENV: 'production',
      DEMO_MODE: 'true',
      ADMIN_RESET_SECRET: 'prod-secret-token-value',
    });
    const unauth = await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(unauth.status).toBe(401);

    const wrongToken = await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongToken.status).toBe(401);

    const okAuth = await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer prod-secret-token-value' },
    });
    expect(okAuth.status).toBe(200);

    // 3. Explicit ALLOW_UNSAFE_PRODUCTION_DEMO_MODE=true enables unauthenticated reset
    const prodExplicitOptIn = await startTestApp({
      NODE_ENV: 'production',
      DEMO_MODE: 'true',
      ALLOW_UNSAFE_PRODUCTION_DEMO_MODE: 'true',
    });
    const okOptIn = await fetch(`${prodExplicitOptIn.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(okOptIn.status).toBe(200);
  });

  it('blocks cross-site/cross-origin state-changing API requests (CSRF guard) and sets strict security headers', async () => {
    const devSrv = await startTestApp({ NODE_ENV: 'development', DEMO_MODE: 'true' });

    const healthRes = await fetch(`${devSrv.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const csp = healthRes.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(healthRes.headers.get('x-permitted-cross-domain-policies')).toBe('none');
    expect(healthRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(healthRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');

    // Evil Origin rejected on mutating endpoints
    for (const [route, init] of [
      ['/api/demo/reset', { method: 'POST', headers: { Origin: 'https://evil.example' } }],
      [
        '/api/vendors',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
          body: JSON.stringify({
            name: 'Evil Corp',
            aliases: [],
            tax_id: '123456789',
            status: 'approved',
          }),
        },
      ],
      [
        '/api/runs',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'null' },
          body: JSON.stringify({ sample: '1' }),
        },
      ],
      [
        '/api/demo/reset',
        {
          method: 'POST',
          headers: { 'Sec-Fetch-Site': 'cross-site' },
        },
      ],
    ] as const) {
      const res = await fetch(`${devSrv.baseUrl}${route}`, init);
      expect(res.status).toBe(403);
      const body = ApiErrorSchema.parse(await res.json());
      expect(body.error.code).toBe('FORBIDDEN_ORIGIN');
    }

    // Same-origin works cleanly, and Vite dev loopback origin works only outside production
    const sameOriginRes = await fetch(`${devSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Origin: devSrv.baseUrl },
    });
    expect(sameOriginRes.status).toBe(200);

    const viteOriginRes = await fetch(`${devSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(viteOriginRes.status).toBe(200);

    const prodSrv = await startTestApp({
      NODE_ENV: 'production',
      ADMIN_RESET_SECRET: 'prod-secret',
    });
    const prodViteRejected = await fetch(`${prodSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Authorization: 'Bearer prod-secret',
      },
    });
    expect(prodViteRejected.status).toBe(403);
  });

  it('honors TRUST_PROXY for reverse-proxy IP isolation and bounds rate-limiter memory', async () => {
    const proxySrv = await startTestApp(
      { TRUST_PROXY: '1', DEMO_MODE: 'true' },
      {
        rateLimits: {
          demoReset: { maxRequests: 1, windowMs: 60_000, nowMs: () => 50_000 },
        },
      },
    );

    const ip1First = await fetch(`${proxySrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.10' },
    });
    expect(ip1First.status).toBe(200);

    // Distinct forwarded client IP gets its own bucket when TRUST_PROXY=1
    const ip2First = await fetch(`${proxySrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.20' },
    });
    expect(ip2First.status).toBe(200);

    // Same forwarded IP hits 429
    const ip1Second = await fetch(`${proxySrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.10' },
    });
    expect(ip1Second.status).toBe(429);

    // Direct bounded limiter unit test: evicts cleanly above maxTrackedIps without unbounded growth
    const app = express();
    app.set('trust proxy', 1);
    app.get(
      '/ping',
      createIpRateLimiter({
        maxRequests: 1,
        windowMs: 60_000,
        maxTrackedIps: 3,
        nowMs: () => 10_000,
      }),
      (_req, res) => res.status(200).json({ ok: true }),
    );
    const boundedServer: http.Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (boundedServer.address() as AddressInfo).port;
      for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4']) {
        const res = await fetch(`http://127.0.0.1:${String(port)}/ping`, {
          headers: { 'X-Forwarded-For': ip },
        });
        expect(res.status).toBe(200);
      }
      // 10.0.0.1 was evicted once capacity 3 was exceeded, while 10.0.0.4 remains tracked (429)
      const stillTracked = await fetch(`http://127.0.0.1:${String(port)}/ping`, {
        headers: { 'X-Forwarded-For': '10.0.0.4' },
      });
      expect(stillTracked.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => {
        boundedServer.closeAllConnections();
        boundedServer.close(() => resolve());
      });
    }
  });

  it('scrubs Google AIza keys, header secrets, JSON key fields, and known literals via redactSecrets', () => {
    const raw =
      'Failed calling endpoint key=Secret123 x-goog-api-key: AIzaSyDemoKeyValue1234567890abcd "api_key": "TopSecretVal" Bearer tok.abc.xyz custom=RawLiteralSecret';
    const cleaned = redactSecrets(raw, ['RawLiteralSecret']);
    expect(cleaned).not.toContain('Secret123');
    expect(cleaned).not.toContain('AIzaSyDemoKeyValue1234567890abcd');
    expect(cleaned).not.toContain('TopSecretVal');
    expect(cleaned).not.toContain('tok.abc.xyz');
    expect(cleaned).not.toContain('RawLiteralSecret');
    expect(cleaned).toContain('key=[REDACTED]');
    expect(cleaned).toContain('Bearer [REDACTED]');
  });

  it('propagates AbortSignal into Gemini client and cancels cleanly without fallback retry', async () => {
    const srv = await startTestApp({ GEMINI_API_KEY: 'test-key' });
    const pdf = await buildMinimalPdfBuffer();
    const controller = new AbortController();
    let calls = 0;

    const slowAbortAwareClient: GeminiTextClient = {
      generateContent: (req) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          expect(req.signal).toBeDefined();
          if (req.signal?.aborted) {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            return;
          }
          req.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      },
    };

    const extractPromise = extractPurchaseOrderFromPdfBuffer(
      srv.db,
      {
        buffer: pdf,
        originalFileName: 'po.pdf',
        env: {
          geminiApiKey: 'test-key',
          geminiModel: 'gemini-primary',
          geminiFallbackModel: 'gemini-fallback',
        },
      },
      {
        geminiClient: slowAbortAwareClient,
        cache: new BoundedPoExtractionCache(4),
        signal: controller.signal,
      },
    );

    setTimeout(() => controller.abort(), 15);
    await expect(extractPromise).rejects.toMatchObject({
      name: 'PoExtractionError',
      status: 499,
      code: 'EXTRACTION_CANCELLED',
    });
    expect(calls).toBe(1);
    expect(PoExtractionError).toBeDefined();
  });

  it('rejects multipart requests with excessive extra fields beyond bounded limits', async () => {
    const srv = await startTestApp({ GEMINI_API_KEY: 'test-key' });
    const pdf = await buildMinimalPdfBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), 'po.pdf');
    for (let i = 0; i < 8; i += 1) {
      form.append(`extra_${String(i)}`, 'noise');
    }

    const res = await fetch(`${srv.baseUrl}/api/purchase-orders/extract`, {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    const body = ApiErrorSchema.parse(await res.json());
    expect(body.error.code).toBe('INVALID_UPLOAD');
  });
});
