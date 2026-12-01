import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiErrorSchema, AuthSessionResponseSchema } from '@paypilot/shared';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type CreateAppOptions } from '../app.js';
import { loadEnv, REPO_ROOT, type AppEnv } from '../config/env.js';
import { bootstrapServer } from '../index.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { seedReferenceData } from '../db/seed.js';
import { AdminSessionStore } from '../middleware/auth.js';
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
  it('fails closed in production when ADMIN_SECRET is missing and requires secret across APIs when configured', async () => {
    // 1. NODE_ENV=production + no ADMIN_SECRET -> site stays locked across data & reset routes
    const prodNoSecret = await startTestApp({
      NODE_ENV: 'production',
      DEMO_MODE: 'true',
      ALLOW_UNSAFE_PRODUCTION_DEMO_MODE: 'true',
      ADMIN_SECRET: '',
    });

    const sessionRes = await fetch(`${prodNoSecret.baseUrl}/api/auth/session`);
    expect(sessionRes.status).toBe(200);
    const sessionBody = AuthSessionResponseSchema.parse(await sessionRes.json());
    expect(sessionBody.locked).toBe(true);
    expect(sessionBody.authenticated).toBe(false);
    expect(sessionBody.requires_secret).toBe(true);
    expect(sessionBody.secret_configured).toBe(false);

    const setCookieHeaders = sessionRes.headers.getSetCookie();
    const csrfCookieHeader = setCookieHeaders
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    const loginNoSecret = await fetch(`${prodNoSecret.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: csrfCookieHeader,
        'X-CSRF-Token': sessionBody.csrf_token ?? '',
      },
      body: JSON.stringify({ secret: 'anything' }),
    });
    expect(loginNoSecret.status).toBe(503);

    const runs401 = await fetch(`${prodNoSecret.baseUrl}/api/runs`);
    expect(runs401.status).toBe(401);
    const reset401 = await fetch(`${prodNoSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(reset401.status).toBe(401);

    // 2. NODE_ENV=production + ADMIN_SECRET -> /api/health stays open; APIs & reset require valid auth
    const prodWithSecret = await startTestApp({
      NODE_ENV: 'production',
      DEMO_MODE: 'true',
      ADMIN_SECRET: 'prod-secret-token-value',
    });
    expect((await fetch(`${prodWithSecret.baseUrl}/api/health`)).status).toBe(200);
    expect((await fetch(`${prodWithSecret.baseUrl}/api/vendors`)).status).toBe(401);
    expect((await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, { method: 'POST' })).status).toBe(
      401,
    );

    const wrongToken = await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongToken.status).toBe(401);

    const okRuns = await fetch(`${prodWithSecret.baseUrl}/api/runs`, {
      headers: { Authorization: 'Bearer prod-secret-token-value' },
    });
    expect(okRuns.status).toBe(200);

    const okReset = await fetch(`${prodWithSecret.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer prod-secret-token-value' },
    });
    expect(okReset.status).toBe(200);

    // /api/smoke/sse is disabled in production even when authenticated
    const prodSmoke = await fetch(`${prodWithSecret.baseUrl}/api/smoke/sse`, {
      headers: { Authorization: 'Bearer prod-secret-token-value' },
    });
    expect(prodSmoke.status).toBe(404);
  });

  it('enforces site-wide ADMIN_SECRET cookie sessions, CSRF tokens, brute-force limits, expiration, and logout', async () => {
    let nowMs = 1_700_000_000_000;
    const sessionStore = new AdminSessionStore({
      idleTtlMs: 30_000,
      absoluteTtlMs: 60_000,
      nowMs: () => nowMs,
    });

    const srv = await startTestApp(
      {
        NODE_ENV: 'development',
        DEMO_MODE: 'false',
        TRUST_PROXY: '1',
        ADMIN_SECRET: 'super-lock-secret-999',
      },
      {
        sessionStore,
        rateLimits: {
          authLogin: { maxRequests: 4, windowMs: 60_000, nowMs: () => nowMs },
        },
      },
    );

    // Locked initially: /api/health works, business endpoints reject
    expect((await fetch(`${srv.baseUrl}/api/health`)).status).toBe(200);
    expect((await fetch(`${srv.baseUrl}/api/vendors`)).status).toBe(401);
    expect((await fetch(`${srv.baseUrl}/api/runs/seed-missing/file`)).status).toBe(401);

    const initSessionRes = await fetch(`${srv.baseUrl}/api/auth/session`);
    expect(initSessionRes.status).toBe(200);
    const initSession = AuthSessionResponseSchema.parse(await initSessionRes.json());
    expect(initSession.locked).toBe(true);
    expect(initSession.requires_secret).toBe(true);
    expect(initSession.secret_configured).toBe(true);
    expect(initSession.csrf_token).toBeTruthy();

    const preLoginCookies = initSessionRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    // Login without CSRF header fails with 403 CSRF_TOKEN_INVALID
    const missingCsrfLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: preLoginCookies },
      body: JSON.stringify({ secret: 'super-lock-secret-999' }),
    });
    expect(missingCsrfLogin.status).toBe(403);
    expect(ApiErrorSchema.parse(await missingCsrfLogin.json()).error.code).toBe('CSRF_TOKEN_INVALID');

    // Wrong secret returns 401 INVALID_CREDENTIALS (attempt 2 & 3 hit limit on 4th)
    for (let i = 0; i < 2; i += 1) {
      const badLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: preLoginCookies,
          'X-CSRF-Token': initSession.csrf_token ?? '',
        },
        body: JSON.stringify({ secret: 'wrong-password' }),
      });
      expect(badLogin.status).toBe(401);
    }

    // Valid login under forwarded HTTPS sets hardened __Host- + Secure + HttpOnly cookies
    const okHttpsLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        Cookie: preLoginCookies,
        'X-CSRF-Token': initSession.csrf_token ?? '',
      },
      body: JSON.stringify({ secret: 'super-lock-secret-999' }),
    });
    expect(okHttpsLogin.status).toBe(200);
    const okBody = AuthSessionResponseSchema.parse(await okHttpsLogin.json());
    expect(okBody.locked).toBe(false);
    expect(okBody.authenticated).toBe(true);
    expect(okBody.csrf_token).toBeTruthy();
    expect(okBody.csrf_token).not.toBe(initSession.csrf_token);

    const setCookiesHttps = okHttpsLogin.headers.getSetCookie();
    const sessionSetCookie = setCookiesHttps.find((c) => c.startsWith('__Host-paypilot_session='));
    expect(sessionSetCookie).toBeDefined();
    expect(sessionSetCookie).toContain('HttpOnly');
    expect(sessionSetCookie).toContain('Secure');
    expect(sessionSetCookie).toContain('SameSite=Lax');

    // 5th attempt hits IP brute-force rate limit (429)
    const rateLimitedLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: preLoginCookies,
        'X-CSRF-Token': initSession.csrf_token ?? '',
      },
      body: JSON.stringify({ secret: 'super-lock-secret-999' }),
    });
    expect(rateLimitedLogin.status).toBe(429);

    const authedCookies = setCookiesHttps
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    // Cookie unlocks protected GETs
    const vendorsRes = await fetch(`${srv.baseUrl}/api/vendors`, {
      headers: { Cookie: authedCookies },
    });
    expect(vendorsRes.status).toBe(200);

    // Cookie mutations require matching rotated X-CSRF-Token
    const resetMissingCsrf = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Cookie: authedCookies },
    });
    expect(resetMissingCsrf.status).toBe(403);

    const resetValid = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: {
        Cookie: authedCookies,
        'X-CSRF-Token': okBody.csrf_token ?? '',
      },
    });
    expect(resetValid.status).toBe(200);

    // Idle timeout invalidates session after 30s of inactivity
    nowMs += 31_000;
    const expiredRes = await fetch(`${srv.baseUrl}/api/vendors`, {
      headers: { Cookie: authedCookies },
    });
    expect(expiredRes.status).toBe(401);

    // Re-login (after window expires) and verify logout revokes session
    nowMs += 61_000;
    const reloginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: preLoginCookies,
        'X-CSRF-Token': initSession.csrf_token ?? '',
      },
      body: JSON.stringify({ secret: 'super-lock-secret-999' }),
    });
    expect(reloginRes.status).toBe(200);
    const reloginBody = AuthSessionResponseSchema.parse(await reloginRes.json());
    const reloginCookies = reloginRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: reloginCookies,
        'X-CSRF-Token': reloginBody.csrf_token ?? '',
      },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await fetch(`${srv.baseUrl}/api/vendors`, {
      headers: { Cookie: reloginCookies },
    });
    expect(afterLogoutRes.status).toBe(401);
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
      ADMIN_SECRET: 'prod-secret',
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

  it('supports configurable APP_ACCESS_PASSWORD_ENABLED (Private vs Recruitment demo) while independently enforcing ADMIN_RESET_SECRET and frontend secret isolation', async () => {
    const siteSecret = 'private-site-secret-111';
    const resetSecret = 'independent-reset-secret-222';
    const geminiSecret = 'AIzaSyFakeSecretValueNeverExpose987654';

    // Invalid boolean value fails closed at startup config validation
    expect(() => loadEnv({ APP_ACCESS_PASSWORD_ENABLED: 'maybe' })).toThrow();

    // 1. Private mode explicitly enabled in development even without ADMIN_SECRET fails closed
    const lockedDevNoSecret = await startTestApp({
      NODE_ENV: 'development',
      APP_ACCESS_PASSWORD_ENABLED: 'true',
      ADMIN_SECRET: '',
    });
    const lockedDevSession = AuthSessionResponseSchema.parse(
      await (await fetch(`${lockedDevNoSecret.baseUrl}/api/auth/session`)).json(),
    );
    expect(lockedDevSession.locked).toBe(true);
    expect(lockedDevSession.requires_secret).toBe(true);
    expect(lockedDevSession.secret_configured).toBe(false);
    expect((await fetch(`${lockedDevNoSecret.baseUrl}/api/runs`)).status).toBe(401);
    expect((await fetch(`${lockedDevNoSecret.baseUrl}/api/vendors`)).status).toBe(401);
    expect((await fetch(`${lockedDevNoSecret.baseUrl}/api/stats`)).status).toBe(401);
    expect((await fetch(`${lockedDevNoSecret.baseUrl}/api/purchase-orders`)).status).toBe(401);
    expect(
      (await fetch(`${lockedDevNoSecret.baseUrl}/api/demo/reset`, { method: 'POST' })).status,
    ).toBe(401);

    // 2. Private mode enabled in production with distinct ADMIN_SECRET + ADMIN_RESET_SECRET:
    //    site login unlocks business routes, yet /api/demo/reset still requires ADMIN_RESET_SECRET
    const prodPrivateSeparate = await startTestApp({
      NODE_ENV: 'production',
      APP_ACCESS_PASSWORD_ENABLED: 'true',
      DEMO_MODE: 'false',
      ADMIN_SECRET: siteSecret,
      ADMIN_RESET_SECRET: resetSecret,
      GEMINI_API_KEY: geminiSecret,
    });

    expect((await fetch(`${prodPrivateSeparate.baseUrl}/api/vendors`)).status).toBe(401);
    const privInitRes = await fetch(`${prodPrivateSeparate.baseUrl}/api/auth/session`);
    const privInitBody = AuthSessionResponseSchema.parse(await privInitRes.json());
    expect(privInitBody.locked).toBe(true);
    expect(privInitBody.requires_secret).toBe(true);
    expect(privInitBody.secret_configured).toBe(true);

    const privInitCookies = privInitRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    const privLoginRes = await fetch(`${prodPrivateSeparate.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: privInitCookies,
        'X-CSRF-Token': privInitBody.csrf_token ?? '',
      },
      body: JSON.stringify({ secret: siteSecret }),
    });
    expect(privLoginRes.status).toBe(200);
    const privLoginBody = AuthSessionResponseSchema.parse(await privLoginRes.json());
    const privAuthCookies = privLoginRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0] ?? '')
      .filter(Boolean)
      .join('; ');

    expect(
      (
        await fetch(`${prodPrivateSeparate.baseUrl}/api/runs`, {
          headers: { Cookie: privAuthCookies },
        })
      ).status,
    ).toBe(200);

    // Site session alone cannot trigger /api/demo/reset when separate ADMIN_RESET_SECRET is set
    const resetWithSiteSessionOnly = await fetch(
      `${prodPrivateSeparate.baseUrl}/api/demo/reset`,
      {
        method: 'POST',
        headers: {
          Cookie: privAuthCookies,
          'X-CSRF-Token': privLoginBody.csrf_token ?? '',
        },
      },
    );
    expect(resetWithSiteSessionOnly.status).toBe(401);

    const resetWithSiteBearerOnly = await fetch(
      `${prodPrivateSeparate.baseUrl}/api/demo/reset`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${siteSecret}`,
        },
      },
    );
    expect(resetWithSiteBearerOnly.status).toBe(401);

    // ADMIN_RESET_SECRET Bearer token must NOT unlock general application routes
    expect(
      (
        await fetch(`${prodPrivateSeparate.baseUrl}/api/runs`, {
          headers: { Authorization: `Bearer ${resetSecret}` },
        })
      ).status,
    ).toBe(401);

    const resetWithSeparateBearer = await fetch(
      `${prodPrivateSeparate.baseUrl}/api/demo/reset`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resetSecret}`,
        },
      },
    );
    expect(resetWithSeparateBearer.status).toBe(200);

    // 3. Recruitment demo mode in production (APP_ACCESS_PASSWORD_ENABLED=false, DEMO_MODE=false):
    //    app is publicly accessible without login while ADMIN_RESET_SECRET remains enforced,
    //    rate limits/CSRF/CSP stay active, and no secrets are leaked.
    const recruitmentSrv = await startTestApp(
      {
        NODE_ENV: 'production',
        APP_ACCESS_PASSWORD_ENABLED: 'false',
        DEMO_MODE: 'false',
        ADMIN_SECRET: siteSecret,
        ADMIN_RESET_SECRET: resetSecret,
        GEMINI_API_KEY: geminiSecret,
      },
      {
        rateLimits: {
          demoReset: { maxRequests: 3, windowMs: 60_000, nowMs: () => 100_000 },
        },
      },
    );

    const openSessionRes = await fetch(`${recruitmentSrv.baseUrl}/api/auth/session`);
    expect(openSessionRes.status).toBe(200);
    const openSessionRaw = await openSessionRes.text();
    const openSession = AuthSessionResponseSchema.parse(JSON.parse(openSessionRaw));
    expect(openSession).toEqual({
      locked: false,
      authenticated: true,
      requires_secret: false,
      secret_configured: false,
      csrf_token: null,
      session_expires_at: null,
    });
    expect(openSessionRaw).not.toContain(siteSecret);
    expect(openSessionRaw).not.toContain(resetSecret);
    expect(openSessionRaw).not.toContain(geminiSecret);

    // Core app APIs open cleanly without auth
    for (const route of [
      '/api/health',
      '/api/stats',
      '/api/runs',
      '/api/vendors',
      '/api/purchase-orders',
      '/api/samples',
    ]) {
      const res = await fetch(`${recruitmentSrv.baseUrl}${route}`);
      expect(res.status, `Expected HTTP 200 on ${route}`).toBe(200);
      const bodyText = await res.text();
      expect(bodyText).not.toContain(siteSecret);
      expect(bodyText).not.toContain(resetSecret);
      expect(bodyText).not.toContain(geminiSecret);
      expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }

    // Even calling POST /api/auth/login directly in open mode must never mint a session cookie
    const openLoginRes = await fetch(`${recruitmentSrv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'paypilot_csrf=testcsrf123',
        'X-CSRF-Token': 'testcsrf123',
      },
      body: JSON.stringify({ secret: siteSecret }),
    });
    expect(openLoginRes.status).toBe(200);
    expect(openLoginRes.headers.getSetCookie()).toEqual([]);

    // CSRF/Origin protection remains active in open recruitment mode
    const openCrossOrigin = await fetch(`${recruitmentSrv.baseUrl}/api/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ sample: '1' }),
    });
    expect(openCrossOrigin.status).toBe(403);

    // /api/demo/reset rejects missing auth, siteSecret as reset token, and stale cookies
    const resetNoAuth = await fetch(`${recruitmentSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(resetNoAuth.status).toBe(401);
    expect(await resetNoAuth.text()).not.toContain(resetSecret);

    const resetWrongBearer = await fetch(`${recruitmentSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${siteSecret}` },
    });
    expect(resetWrongBearer.status).toBe(401);

    const resetValidBearer = await fetch(`${recruitmentSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${resetSecret}` },
    });
    expect(resetValidBearer.status).toBe(200);

    // Rate limiting remains active on /api/demo/reset in open mode (maxRequests=3 -> 4th returns 429)
    const resetRateLimited = await fetch(`${recruitmentSrv.baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${resetSecret}` },
    });
    expect(resetRateLimited.status).toBe(429);

    // 4. Even if DEMO_MODE=true and ADMIN_SECRET is unset in production recruitment mode,
    //    ADMIN_RESET_SECRET remains independently enforced for /api/demo/reset.
    const resetOnlyProd = await startTestApp({
      NODE_ENV: 'production',
      APP_ACCESS_PASSWORD_ENABLED: 'false',
      DEMO_MODE: 'true',
      ADMIN_SECRET: '',
      ADMIN_RESET_SECRET: resetSecret,
    });
    expect((await fetch(`${resetOnlyProd.baseUrl}/api/vendors`)).status).toBe(200);
    expect((await fetch(`${resetOnlyProd.baseUrl}/api/demo/reset`, { method: 'POST' })).status).toBe(
      401,
    );
    expect(
      (
        await fetch(`${resetOnlyProd.baseUrl}/api/demo/reset`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${resetSecret}` },
        })
      ).status,
    ).toBe(200);

    // 5. Fallback behavior: if ADMIN_RESET_SECRET is unset, ADMIN_SECRET still protects /api/demo/reset
    //    when APP_ACCESS_PASSWORD_ENABLED=false and DEMO_MODE=false.
    const sharedSecretRecruitment = await startTestApp({
      NODE_ENV: 'production',
      APP_ACCESS_PASSWORD_ENABLED: 'false',
      DEMO_MODE: 'false',
      ADMIN_SECRET: siteSecret,
      ADMIN_RESET_SECRET: '',
    });
    expect((await fetch(`${sharedSecretRecruitment.baseUrl}/api/vendors`)).status).toBe(200);
    expect(
      (await fetch(`${sharedSecretRecruitment.baseUrl}/api/demo/reset`, { method: 'POST' })).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${sharedSecretRecruitment.baseUrl}/api/demo/reset`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${siteSecret}` },
        })
      ).status,
    ).toBe(200);

    // 6. Fail-closed reset when both DEMO_MODE=false and both secrets are unset in open recruitment mode
    const noResetSecretProd = await startTestApp({
      NODE_ENV: 'production',
      APP_ACCESS_PASSWORD_ENABLED: 'false',
      DEMO_MODE: 'false',
      ADMIN_SECRET: '',
      ADMIN_RESET_SECRET: '',
    });
    expect((await fetch(`${noResetSecretProd.baseUrl}/api/vendors`)).status).toBe(200);
    const forbiddenResetRes = await fetch(`${noResetSecretProd.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(forbiddenResetRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await forbiddenResetRes.json()).error.code).toBe('RESET_FORBIDDEN');

    // 7. Server startup logs never emit secret values, and client/src never reads env/storage secrets
    const bootDir = mkdtempSync(path.join(tmpdir(), 'paypilot-boot-'));
    tempDirs.push(bootDir);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let bootedDbClose: (() => void) | null = null;
    try {
      const booted = bootstrapServer({
        rawEnv: {
          NODE_ENV: 'production',
          APP_ACCESS_PASSWORD_ENABLED: 'false',
          DEMO_MODE: 'false',
          DATABASE_PATH: path.join(bootDir, 'app.db'),
          UPLOAD_DIR: path.join(bootDir, 'uploads'),
          ADMIN_SECRET: siteSecret,
          ADMIN_RESET_SECRET: resetSecret,
          GEMINI_API_KEY: geminiSecret,
        },
      });
      bootedDbClose = () => booted.db.close();
      const loggedText = infoSpy.mock.calls.flat().map(String).join('\n');
      expect(loggedText).toContain('sitePasswordEnabled=false');
      expect(loggedText).not.toContain(siteSecret);
      expect(loggedText).not.toContain(resetSecret);
      expect(loggedText).not.toContain(geminiSecret);
    } finally {
      infoSpy.mockRestore();
      bootedDbClose?.();
    }

    const collectFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectFiles(full));
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          out.push(full);
        }
      }
      return out;
    };
    const clientSrcFiles = collectFiles(path.join(REPO_ROOT, 'client', 'src'));
    expect(clientSrcFiles.length).toBeGreaterThan(5);
    for (const filePath of clientSrcFiles) {
      const content = readFileSync(filePath, 'utf8');
      expect(content, `Forbidden client env/storage usage in ${filePath}`).not.toMatch(
        /import\.meta\.env|process\.env|localStorage|sessionStorage/,
      );
      expect(content).not.toMatch(/ADMIN_RESET_SECRET|GEMINI_API_KEY/);
    }
  });
});
