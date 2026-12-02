import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ApiErrorSchema,
  DeleteVendorResponseSchema,
  type PurchaseOrderWithBalance,
  type RunDetail,
  type RunRecord,
  type SettingsMap,
  type Vendor,
} from '@volt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../config/env.js';
import { createRun, updateRun } from '../db/runs.repo.js';
import { DEFAULT_SETTINGS, SEED_PURCHASE_ORDERS, SEED_VENDORS } from '../db/seed-data.js';
import { startServer, type StartedServer } from '../index.js';
import type { GeminiTextClient } from '../services/gemini-client.js';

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

async function startTestServer(options: {
  rawEnv?: NodeJS.ProcessEnv;
  geminiClient?: GeminiTextClient;
  asOf?: string;
} = {}): Promise<StartedServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'volt-phase2-'));
  tempDirs.push(dir);

  const srv = await startServer({
    port: 0,
    host: '127.0.0.1',
    rawEnv: {
      NODE_ENV: 'test',
      DATABASE_PATH: path.join(dir, 'test.db'),
      UPLOAD_DIR: path.join(dir, 'uploads'),
      DEMO_MODE: 'true',
      ...options.rawEnv,
    },
    runnerOptions:
      options.geminiClient || options.asOf
        ? {
            geminiClient: options.geminiClient,
            asOf: options.asOf ?? '2026-11-28',
          }
        : undefined,
  });
  runningServers.push(srv);
  return srv;
}

describe('Phase 2 reference mutations, live settings, demo reset, and run re-evaluation', () => {
  it('supports PATCH /api/vendors/:id with invariant, normalization, and conflict enforcement', async () => {
    const srv = await startTestServer();
    const seedVendor = SEED_VENDORS[0];
    const otherVendor = SEED_VENDORS[1];
    expect(seedVendor).toBeDefined();
    expect(otherVendor).toBeDefined();
    if (!seedVendor || !otherVendor) return;

    // 1. Block an approved vendor (both with tax_id and with null tax_id)
    const blockRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'blocked' }),
    });
    expect(blockRes.status).toBe(200);
    const blockedBody = (await blockRes.json()) as { vendor: Vendor };
    expect(blockedBody.vendor.status).toBe('blocked');

    const nullTaxVendor = SEED_VENDORS.find((v) => v.tax_id === null && v.status === 'approved');
    expect(nullTaxVendor).toBeDefined();
    if (nullTaxVendor) {
      const blockNullTaxRes = await fetch(`${srv.baseUrl}/api/vendors/${nullTaxVendor.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'blocked' }),
      });
      expect(blockNullTaxRes.status).toBe(200);
      expect(((await blockNullTaxRes.json()) as { vendor: Vendor }).vendor.status).toBe('blocked');
    }

    // 2. Reject approving a vendor when tax_id is cleared to whitespace/null
    const clearTaxApproveRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved', tax_id: '   ' }),
    });
    expect(clearTaxApproveRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await clearTaxApproveRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    // 3. Reject empty patch body
    const emptyPatchRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(emptyPatchRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await emptyPatchRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    // 4. Approve vendor while normalizing name, tax_id, and deduplicating aliases (stripping own name)
    const approveRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Apex Industrial Renamed',
        aliases: [
          'Apex Industrial Renamed',
          '  Apex Ren Alias ',
          'apex ren alias',
        ],
        tax_id: 'us-tax-998877',
        status: 'approved',
      }),
    });
    expect(approveRes.status).toBe(200);
    const updatedBody = (await approveRes.json()) as { vendor: Vendor };
    expect(updatedBody.vendor.name).toBe('Apex Industrial Renamed');
    expect(updatedBody.vendor.normalized_name).toBe('apex industrial renamed');
    expect(updatedBody.vendor.aliases).toEqual(['Apex Ren Alias']);
    expect(updatedBody.vendor.tax_id).toBe('USTAX998877');
    expect(updatedBody.vendor.status).toBe('approved');

    // 5. Return 409 VENDOR_CONFLICT when colliding with another vendor's name or tax_id
    const dupNameRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: otherVendor.name }),
    });
    expect(dupNameRes.status).toBe(409);
    expect(ApiErrorSchema.parse(await dupNameRes.json()).error.code).toBe(
      'VENDOR_CONFLICT',
    );

    if (otherVendor.tax_id) {
      const dupTaxRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tax_id: otherVendor.tax_id }),
      });
      expect(dupTaxRes.status).toBe(409);
      expect(ApiErrorSchema.parse(await dupTaxRes.json()).error.code).toBe(
        'VENDOR_CONFLICT',
      );
    }

    // 6. Return 404 VENDOR_NOT_FOUND for unknown vendor ID
    const missingRes = await fetch(`${srv.baseUrl}/api/vendors/VND-DOES-NOT-EXIST`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'blocked' }),
    });
    expect(missingRes.status).toBe(404);
    expect(ApiErrorSchema.parse(await missingRes.json()).error.code).toBe(
      'VENDOR_NOT_FOUND',
    );
  });

  it('supports DELETE /api/vendors/:id for unreferenced vendors and rejects referenced vendors with 409', async () => {
    const srv = await startTestServer();
    const seedVendor = SEED_VENDORS[0];
    expect(seedVendor).toBeDefined();
    if (!seedVendor) return;

    // 1. Register a brand-new unreferenced vendor and remove it cleanly
    const createRes = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Temporary Calibration Vendor LLC',
        aliases: [],
        tax_id: '77-9901234',
        status: 'approved',
        confirm_similar: false,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { vendor: Vendor };

    const deleteOkRes = await fetch(`${srv.baseUrl}/api/vendors/${createdBody.vendor.id}`, {
      method: 'DELETE',
    });
    expect(deleteOkRes.status).toBe(200);
    const deleteOkBody = DeleteVendorResponseSchema.parse(await deleteOkRes.json());
    expect(deleteOkBody).toEqual({ ok: true, id: createdBody.vendor.id });

    // Confirm removed from directory and subsequent DELETE returns 404
    const listAfterDelete = (await (await fetch(`${srv.baseUrl}/api/vendors`)).json()) as {
      items: Vendor[];
    };
    expect(listAfterDelete.items.some((v) => v.id === createdBody.vendor.id)).toBe(false);

    const missingDeleteRes = await fetch(`${srv.baseUrl}/api/vendors/${createdBody.vendor.id}`, {
      method: 'DELETE',
    });
    expect(missingDeleteRes.status).toBe(404);
    expect(ApiErrorSchema.parse(await missingDeleteRes.json()).error.code).toBe(
      'VENDOR_NOT_FOUND',
    );

    // 2. Seed vendor referenced by POs must be rejected with 409 VENDOR_IN_USE
    const poInUseRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'DELETE',
    });
    expect(poInUseRes.status).toBe(409);
    const poInUseErr = ApiErrorSchema.parse(await poInUseRes.json());
    expect(poInUseErr.error.code).toBe('VENDOR_IN_USE');
    expect(poInUseErr.error.message).toBe(
      'Cannot remove vendor because it is linked to existing purchase orders or invoice runs; block the vendor instead',
    );

    // 3. Vendor with zero POs but linked to a historical run must also return 409 VENDOR_IN_USE
    const runVendorCreate = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Audit Linked Supplier Corp',
        aliases: [],
        tax_id: '88-4412345',
        status: 'approved',
        confirm_similar: false,
      }),
    });
    expect(runVendorCreate.status).toBe(201);
    const runLinkedVendor = ((await runVendorCreate.json()) as { vendor: Vendor }).vendor;

    createRun(srv.db, {
      id: 'run-vendor-fk-check',
      status: 'completed',
      origin: 'sample',
      file_name: 'scenario-1.pdf',
      file_path: 'server/test-invoices/scenario-1.pdf',
      settings_snapshot: DEFAULT_SETTINGS,
    });
    updateRun(srv.db, 'run-vendor-fk-check', { vendor_id: runLinkedVendor.id });

    const runInUseRes = await fetch(`${srv.baseUrl}/api/vendors/${runLinkedVendor.id}`, {
      method: 'DELETE',
    });
    expect(runInUseRes.status).toBe(409);
    const runInUseErr = ApiErrorSchema.parse(await runInUseRes.json());
    expect(runInUseErr.error.code).toBe('VENDOR_IN_USE');
    expect(runInUseErr.error.message).toBe(
      'Cannot remove vendor because it is linked to existing purchase orders or invoice runs; block the vendor instead',
    );
  });

  it('supports PATCH /api/purchase-orders/:id with date validation and balance enrichment', async () => {
    const srv = await startTestServer();
    const seedPo = SEED_PURCHASE_ORDERS[0];
    expect(seedPo).toBeDefined();
    if (!seedPo) return;

    // 1. Close PO
    const closeRes = await fetch(`${srv.baseUrl}/api/purchase-orders/${seedPo.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    });
    expect(closeRes.status).toBe(200);
    const closedBody = (await closeRes.json()) as {
      purchase_order: PurchaseOrderWithBalance;
    };
    expect(closedBody.purchase_order.status).toBe('closed');
    expect(closedBody.purchase_order.vendor_name.length).toBeGreaterThan(0);

    // 2. Reopen PO and extend valid_until
    const reopenRes = await fetch(`${srv.baseUrl}/api/purchase-orders/${seedPo.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'open', valid_until: '2027-06-30' }),
    });
    expect(reopenRes.status).toBe(200);
    const reopenedBody = (await reopenRes.json()) as {
      purchase_order: PurchaseOrderWithBalance;
    };
    expect(reopenedBody.purchase_order.status).toBe('open');
    expect(reopenedBody.purchase_order.valid_until).toBe('2027-06-30');

    // 3. Reject valid_until earlier than valid_from with 400 INVALID_REQUEST
    const badRangeRes = await fetch(`${srv.baseUrl}/api/purchase-orders/${seedPo.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ valid_until: '1999-01-01' }),
    });
    expect(badRangeRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badRangeRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    // 4. Reject impossible calendar date with 400 INVALID_REQUEST
    const badCalendarRes = await fetch(
      `${srv.baseUrl}/api/purchase-orders/${seedPo.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ valid_until: '2027-02-30' }),
      },
    );
    expect(badCalendarRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badCalendarRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    // 5. Return 404 PO_NOT_FOUND for unknown PO ID
    const missingRes = await fetch(
      `${srv.baseUrl}/api/purchase-orders/PO-NONEXISTENT`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'closed' }),
      },
    );
    expect(missingRes.status).toBe(404);
    expect(ApiErrorSchema.parse(await missingRes.json()).error.code).toBe(
      'PO_NOT_FOUND',
    );
  });

  it('supports GET/PATCH /api/settings validation and restores edited seed records + defaults on /api/demo/reset', async () => {
    const srv = await startTestServer();
    const seedVendor = SEED_VENDORS[0];
    const seedPo = SEED_PURCHASE_ORDERS[0];
    expect(seedVendor).toBeDefined();
    expect(seedPo).toBeDefined();
    if (!seedVendor || !seedPo) return;

    // 1. GET initial settings
    const getRes = await fetch(`${srv.baseUrl}/api/settings`);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { settings: SettingsMap };
    expect(getBody.settings).toEqual(DEFAULT_SETTINGS);

    // 2. Reject out-of-range bounds or lookalike >= probable threshold with 400 INVALID_REQUEST
    const badBoundsRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tolerance_bps: 5001 }),
    });
    expect(badBoundsRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badBoundsRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    const badThresholdRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendor_match_probable_threshold: 0.7,
        vendor_match_lookalike_threshold: 0.75,
      }),
    });
    expect(badThresholdRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badThresholdRes.json()).error.code).toBe(
      'INVALID_REQUEST',
    );

    // 3. Valid PATCH /api/settings update
    const patchSettingsRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tolerance_bps: 750,
        vendor_match_probable_threshold: 0.9,
        vendor_match_lookalike_threshold: 0.6,
      }),
    });
    expect(patchSettingsRes.status).toBe(200);
    const patchedSettings = (await patchSettingsRes.json()) as { settings: SettingsMap };
    expect(patchedSettings.settings.tolerance_bps).toBe(750);
    expect(patchedSettings.settings.vendor_match_probable_threshold).toBe(0.9);
    expect(patchedSettings.settings.vendor_match_lookalike_threshold).toBe(0.6);

    // 4. Mutate a seeded vendor, a seeded PO, and create a custom vendor
    await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'blocked', name: 'Temporarily Modified Seed Vendor' }),
    });
    await fetch(`${srv.baseUrl}/api/purchase-orders/${seedPo.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'closed', valid_until: '2029-12-31' }),
    });
    const customVendorRes = await fetch(`${srv.baseUrl}/api/vendors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Temporary Demo Vendor LLC',
        status: 'approved',
        tax_id: 'TEMP99881',
      }),
    });
    expect(customVendorRes.status).toBe(201);

    // 5. POST /api/demo/reset restores seed vendor, seed PO, default settings, and removes custom vendor
    const resetRes = await fetch(`${srv.baseUrl}/api/demo/reset`, {
      method: 'POST',
    });
    expect(resetRes.status).toBe(200);

    const restoredSettingsRes = await fetch(`${srv.baseUrl}/api/settings`);
    expect(restoredSettingsRes.status).toBe(200);
    expect(((await restoredSettingsRes.json()) as { settings: SettingsMap }).settings).toEqual(
      DEFAULT_SETTINGS,
    );

    const vendorsRes = await fetch(`${srv.baseUrl}/api/vendors`);
    const vendorsList = ((await vendorsRes.json()) as { items: Vendor[] }).items;
    expect(vendorsList).toHaveLength(SEED_VENDORS.length);
    const restoredVendor = vendorsList.find((v) => v.id === seedVendor.id);
    expect(restoredVendor).toEqual(seedVendor);

    const poRes = await fetch(`${srv.baseUrl}/api/purchase-orders/${seedPo.id}`);
    expect(poRes.status).toBe(200);
    const restoredPo = (await poRes.json()) as PurchaseOrderWithBalance;
    expect(restoredPo.status).toBe(seedPo.status);
    expect(restoredPo.valid_until).toBe(seedPo.valid_until);
  });

  it('re-evaluates an existing run cleanly via POST /api/runs/:id/rerun using cached extraction and updated settings', async () => {
    const v1GroundTruth = JSON.parse(
      readFileSync(
        path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
        'utf8',
      ),
    ) as Array<{ scenario_id: string; expected_extracted: unknown }>;
    const scenario1Expected = v1GroundTruth.find((g) => g.scenario_id === '1')?.expected_extracted;
    expect(scenario1Expected).toBeDefined();

    let extractionCalls = 0;
    let holdSecondExplanation = false;
    let notifyExplanationEntered: () => void = () => undefined;
    const secondExplanationEntered = new Promise<void>((resolve) => {
      notifyExplanationEntered = resolve;
    });
    let releaseSecondExplanation: () => void = () => undefined;
    const secondExplanationGate = new Promise<void>((resolve) => {
      releaseSecondExplanation = resolve;
    });

    const mockGemini: GeminiTextClient = {
      generateContent: async (req) => {
        if (!JSON.stringify(req.contents).includes('application/pdf')) {
          if (holdSecondExplanation) {
            holdSecondExplanation = false;
            notifyExplanationEntered();
            await secondExplanationGate;
          }
          return JSON.stringify({
            explanation: 'Automated lifecycle test explanation.',
            vendor_email_draft: null,
          });
        }
        extractionCalls += 1;
        return JSON.stringify(scenario1Expected);
      },
    };

    const srv = await startTestServer({
      rawEnv: { GEMINI_API_KEY: 'mock-test-key' },
      geminiClient: mockGemini,
      asOf: '2026-11-28',
    });

    const seedVendor = SEED_VENDORS[0];
    expect(seedVendor).toBeDefined();
    if (!seedVendor) return;

    // 1. Block VND001 first so Scenario 1 fails vendor validation initially
    const blockRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'blocked' }),
    });
    expect(blockRes.status).toBe(200);

    // Discover bundled sample 1 ID and submit run
    const samplesRes = await fetch(`${srv.baseUrl}/api/samples`);
    expect(samplesRes.status).toBe(200);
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
    const { run: initialRun } = (await createRes.json()) as { run: RunRecord };

    await srv.pipelineQueue.waitForIdle();
    expect(extractionCalls).toBe(1);

    const afterFirstRunRes = await fetch(`${srv.baseUrl}/api/runs/${initialRun.id}`);
    expect(afterFirstRunRes.status).toBe(200);
    const afterFirstDetail = (await afterFirstRunRes.json()) as RunDetail;
    expect(afterFirstDetail.run.status).toBe('completed');
    expect(afterFirstDetail.run.decision).toBe('Reject');
    expect(afterFirstDetail.run.settings_snapshot.tolerance_bps).toBe(
      DEFAULT_SETTINGS.tolerance_bps,
    );

    // 2. Update tolerance_bps via PATCH /api/settings and confirm existing completed run keeps its snapshot
    const settingsRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tolerance_bps: 350 }),
    });
    expect(settingsRes.status).toBe(200);

    const unchangedDetailRes = await fetch(`${srv.baseUrl}/api/runs/${initialRun.id}`);
    const unchangedDetail = (await unchangedDetailRes.json()) as RunDetail;
    expect(unchangedDetail.run.settings_snapshot.tolerance_bps).toBe(
      DEFAULT_SETTINGS.tolerance_bps,
    );

    // 3. Re-approve VND001, then trigger POST /api/runs/:id/rerun
    const unblockRes = await fetch(`${srv.baseUrl}/api/vendors/${seedVendor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });
    expect(unblockRes.status).toBe(200);

    holdSecondExplanation = true;
    const rerunRes = await fetch(`${srv.baseUrl}/api/runs/${initialRun.id}/rerun`, {
      method: 'POST',
    });
    expect(rerunRes.status).toBe(202);
    const { run: queuedRerun } = (await rerunRes.json()) as { run: RunRecord };
    expect(queuedRerun.status).toBe('queued');
    expect(queuedRerun.decision).toBeNull();
    expect(queuedRerun.completed_at).toBeNull();
    expect(queuedRerun.settings_snapshot.tolerance_bps).toBe(350);

    // Hold rerun inside Stage 8 so the concurrent rerun request deterministically hits RUN_IN_PROGRESS
    await secondExplanationEntered;
    const concurrentRerunRes = await fetch(
      `${srv.baseUrl}/api/runs/${initialRun.id}/rerun`,
      { method: 'POST' },
    );
    expect(concurrentRerunRes.status).toBe(409);
    expect(ApiErrorSchema.parse(await concurrentRerunRes.json()).error.code).toBe(
      'RUN_IN_PROGRESS',
    );

    releaseSecondExplanation();
    await srv.pipelineQueue.waitForIdle();

    // 4. Verify Approve outcome using cached extraction (0 extra Gemini extraction calls)
    expect(extractionCalls).toBe(1);

    const finalDetailRes = await fetch(`${srv.baseUrl}/api/runs/${initialRun.id}`);
    expect(finalDetailRes.status).toBe(200);
    const finalDetail = (await finalDetailRes.json()) as RunDetail;
    expect(finalDetail.run.status).toBe('completed');
    expect(finalDetail.run.decision).toBe('Approve');
    expect(finalDetail.run.settings_snapshot.tolerance_bps).toBe(350);
    expect(finalDetail.stage_logs).toHaveLength(8);
    const extractionLog = finalDetail.stage_logs.find((l) => l.stage === 'extraction');
    expect(extractionLog?.output?.cache_hit).toBe(true);

    // 5. Calling rerun on missing run returns 404 RUN_NOT_FOUND
    const missingRerunRes = await fetch(
      `${srv.baseUrl}/api/runs/missing-run-id/rerun`,
      { method: 'POST' },
    );
    expect(missingRerunRes.status).toBe(404);
    expect(ApiErrorSchema.parse(await missingRerunRes.json()).error.code).toBe(
      'RUN_NOT_FOUND',
    );
  });

  it('enforces site auth middleware on new mutating endpoints when ADMIN_SECRET is set', async () => {
    const srv = await startTestServer({
      rawEnv: {
        ADMIN_SECRET: 'phase2-admin-secret',
        APP_ACCESS_PASSWORD_ENABLED: 'true',
      },
    });

    const seedVendor = SEED_VENDORS[0];
    const seedPo = SEED_PURCHASE_ORDERS[0];
    expect(seedVendor).toBeDefined();
    expect(seedPo).toBeDefined();
    if (!seedVendor || !seedPo) return;

    const endpoints: Array<{ url: string; method: 'PATCH' | 'POST'; body?: unknown }> = [
      { url: `${srv.baseUrl}/api/vendors/${seedVendor.id}`, method: 'PATCH', body: { status: 'blocked' } },
      { url: `${srv.baseUrl}/api/purchase-orders/${seedPo.id}`, method: 'PATCH', body: { status: 'closed' } },
      { url: `${srv.baseUrl}/api/settings`, method: 'PATCH', body: { tolerance_bps: 200 } },
      { url: `${srv.baseUrl}/api/runs/some-id/rerun`, method: 'POST' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(ep.url, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      expect(res.status).toBe(401);
    }
  });
});
