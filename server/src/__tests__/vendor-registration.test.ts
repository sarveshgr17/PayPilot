import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { seedReferenceData } from '../db/seed.js';
import { listVendors } from '../db/vendors.repo.js';
import { loadEnv } from '../config/env.js';
import { PipelineEventBus } from '../pipeline/event-bus.js';
import { PipelineQueue } from '../pipeline/queue.js';
import { createApp, type CreateAppOptions } from '../app.js';

interface TestHttpServer {
  baseUrl: string;
  db: ReturnType<typeof openDatabase>;
  dbPath: string;
  close: () => Promise<void>;
}

const openServers: TestHttpServer[] = [];
const tempDirs: string[] = [];

async function startTestApp(options: CreateAppOptions = {}): Promise<TestHttpServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-vendor-test-'));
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

  const instance: TestHttpServer = {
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

describe('V1.1 Vendor registration (POST /api/vendors)', () => {
  it('creates approved and blocked vendors, normalises fields/aliases, ignores client-supplied server fields, and persists cleanly', async () => {
    const srv = await startTestApp();

    // Approved vendor with punctuation-heavy tax ID, aliases including duplicate + own name
    const res1 = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'VND-999',
        normalized_name: 'hijack',
        created_at: '1999-01-01T00:00:00.000Z',
        name: '  Kestrel Robotics Manufacturing, Inc.  ',
        aliases: [
          'Kestrel Robotics',
          'kestrel robotics ltd',
          'Kestrel Robotics Manufacturing Co',
        ],
        tax_id: '84-2910475',
        status: 'approved',
      }),
    });

    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as {
      vendor: {
        id: string;
        name: string;
        normalized_name: string;
        aliases: string[];
        tax_id: string | null;
        status: string;
        created_at: string;
      };
    };
    expect(body1.vendor.id).toBe('VND-105');
    expect(body1.vendor.name).toBe('Kestrel Robotics Manufacturing, Inc.');
    expect(body1.vendor.normalized_name).toBe('kestrel robotics manufacturing');
    // Strips own-name equivalent alias and deduplicates 'kestrel robotics' variants
    expect(body1.vendor.aliases).toEqual(['Kestrel Robotics']);
    expect(body1.vendor.tax_id).toBe('842910475');
    expect(body1.vendor.status).toBe('approved');
    expect(body1.vendor.created_at).not.toBe('1999-01-01T00:00:00.000Z');

    // Blocked vendor with blank tax_id -> null
    const res2 = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Suspended Shell Logistics LLC',
        tax_id: '   ',
        status: 'blocked',
      }),
    });
    expect(res2.status).toBe(201);
    const body2 = (await res2.json()) as typeof body1;
    expect(body2.vendor.id).toBe('VND-106');
    expect(body2.vendor.tax_id).toBeNull();
    expect(body2.vendor.status).toBe('blocked');

    // Immediately visible through GET /api/vendors
    const listRes = await fetch(`${srv.baseUrl}/api/vendors`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((v) => v.id)).toContain('VND-105');
    expect(listBody.items.map((v) => v.id)).toContain('VND-106');

    // Reopen SQLite file from disk -> persisted
    const reopened = openDatabase(srv.dbPath);
    try {
      const persisted = listVendors(reopened).map((v) => v.id);
      expect(persisted).toContain('VND-105');
      expect(persisted).toContain('VND-106');
    } finally {
      reopened.close();
    }
  });

  it('validates approved tax ID requirement, tax ID length, name length, and alias limits', async () => {
    const srv = await startTestApp();

    // Missing tax ID for approved
    const missingTax = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Valiant Steel Corp', status: 'approved' }),
    });
    expect(missingTax.status).toBe(400);

    // Too-short normalized tax ID
    const shortTax = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Valiant Steel Corp',
        tax_id: '12-34',
        status: 'approved',
      }),
    });
    expect(shortTax.status).toBe(400);

    // Too-long tax ID (>20 alnum)
    const longTax = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Valiant Steel Corp',
        tax_id: 'A'.repeat(21),
        status: 'approved',
      }),
    });
    expect(longTax.status).toBe(400);

    // Name out of bounds
    const shortName = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'X',
        tax_id: '123456789',
        status: 'approved',
      }),
    });
    expect(shortName.status).toBe(400);

    // > 10 aliases rejected
    const tooManyAliases = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Valiant Steel Corp',
        aliases: Array.from({ length: 11 }, (_, i) => `Alias ${String(i + 1)}`),
        tax_id: '123456789',
        status: 'approved',
      }),
    });
    expect(tooManyAliases.status).toBe(400);
  });

  it('rejects exact name conflicts, alias conflicts, and duplicate tax IDs with HTTP 409 even when confirm_similar is true', async () => {
    const srv = await startTestApp();

    // 1. Exact normalized name conflict against VND-001 ('Northstar Industrial Supply Inc')
    const dupName = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Northstar Industrial Supply Co',
        tax_id: '998877665',
        status: 'approved',
        confirm_similar: true,
      }),
    });
    expect(dupName.status).toBe(409);
    const dupNameBody = (await dupName.json()) as { error: { code: string } };
    expect(dupNameBody.error.code).toBe('VENDOR_CONFLICT');

    // 2. Submitted name matching an existing vendor's alias ('Northstar Industrial')
    const nameVsAlias = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Northstar Industrial Ltd',
        tax_id: '998877664',
        status: 'approved',
      }),
    });
    expect(nameVsAlias.status).toBe(409);
    expect(((await nameVsAlias.json()) as { error: { code: string } }).error.code).toBe(
      'VENDOR_CONFLICT',
    );

    // 3. Submitted alias conflicting with another vendor's alias ('Cascade Precision')
    const aliasConflict = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Totally Distinct Robotics Inc',
        aliases: ['Cascade Precision Corp'],
        tax_id: '998877663',
        status: 'approved',
        confirm_similar: true,
      }),
    });
    expect(aliasConflict.status).toBe(409);
    expect(((await aliasConflict.json()) as { error: { code: string } }).error.code).toBe(
      'VENDOR_CONFLICT',
    );

    // 4. Duplicate normalized tax ID (against VND-001 '943827104')
    const dupTax = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Totally Distinct Tax Collision LLC',
        tax_id: '94-3827104',
        status: 'approved',
        confirm_similar: true,
      }),
    });
    expect(dupTax.status).toBe(409);
    expect(((await dupTax.json()) as { error: { code: string } }).error.code).toBe(
      'VENDOR_CONFLICT',
    );
  });

  it('flags similar approved and blocked vendor names with HTTP 409 SIMILAR_VENDOR and allows explicit confirm_similar', async () => {
    const srv = await startTestApp();

    // Very similar to blocked VND-008 ('Apex Counterfeit Trading LLC')
    const similarBlocked = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Apex Counterfit Trading Co',
        tax_id: '551199220',
        status: 'approved',
      }),
    });
    expect(similarBlocked.status).toBe(409);
    const simBody = (await similarBlocked.json()) as {
      error: {
        code: string;
        details: { closest_vendor: { id: string; status: string }; score: number };
      };
    };
    expect(simBody.error.code).toBe('SIMILAR_VENDOR');
    expect(simBody.error.details.closest_vendor.id).toBe('VND-008');
    expect(simBody.error.details.closest_vendor.status).toBe('blocked');
    expect(simBody.error.details.score).toBeGreaterThan(0.8);

    // Retry with explicit confirmation succeeds
    const confirmed = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Apex Counterfit Trading Co',
        tax_id: '551199220',
        status: 'approved',
        confirm_similar: true,
      }),
    });
    expect(confirmed.status).toBe(201);
  });

  it('generates distinct sequential IDs under concurrent requests and rejects repeated identical submissions', async () => {
    const srv = await startTestApp();

    const responses = await Promise.all([
      fetch(`${srv.baseUrl}/api/vendors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Alpha Optics Supply Co',
          tax_id: '111222333',
          status: 'approved',
        }),
      }),
      fetch(`${srv.baseUrl}/api/vendors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Beta Pneumatics Supply Co',
          tax_id: '444555666',
          status: 'approved',
        }),
      }),
      fetch(`${srv.baseUrl}/api/vendors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Gamma Ceramics Supply Co',
          tax_id: '777888999',
          status: 'approved',
        }),
      }),
    ]);

    expect(responses.every((r) => r.status === 201)).toBe(true);
    const createdIds = (
      await Promise.all(
        responses.map((r) => r.json() as Promise<{ vendor: { id: string } }>),
      )
    )
      .map((b) => b.vendor.id)
      .sort();
    expect(createdIds).toEqual(['VND-105', 'VND-106', 'VND-107']);

    // Concurrent identical requests produce one 201 and one 409
    const dupRace = await Promise.all([
      fetch(`${srv.baseUrl}/api/vendors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Delta Robotics Systems',
          tax_id: '102938475',
          status: 'approved',
        }),
      }),
      fetch(`${srv.baseUrl}/api/vendors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Delta Robotics Systems',
          tax_id: '102938475',
          status: 'approved',
        }),
      }),
    ]);
    const statuses = dupRace.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('enforces IP rate limiting on POST /api/vendors', async () => {
    const srv = await startTestApp({
      rateLimits: {
        createVendor: { maxRequests: 1, windowMs: 60_000, nowMs: () => 5_000 },
      },
    });

    const first = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'First Limited Vendor',
        tax_id: '121212121',
        status: 'approved',
      }),
    });
    expect(first.status).toBe(201);

    const second = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Second Limited Vendor',
        tax_id: '343434343',
        status: 'approved',
      }),
    });
    expect(second.status).toBe(429);
  });
});
