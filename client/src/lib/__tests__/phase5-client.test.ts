import { describe, expect, it } from 'vitest';
import type {
  PurchaseOrderWithBalance,
  RunRecord,
  SseRunEvent,
  StageLogRecord,
  Vendor,
} from '@paypilot/shared';
import {
  buildRunsListUrl,
  parseApiErrorPayload,
  parseRunDetailPayload,
} from '../api';
import {
  PurchaseOrdersListResponseSchema,
  RunStatsSchema,
  SamplesListResponseSchema,
  VendorsListResponseSchema,
} from '@paypilot/shared';
import {
  canPreviewRunPdf,
  formatBytes,
  formatCents,
  formatConfidence,
  formatDurationMs,
  formatUnitPriceE4,
  getSecondaryRequestInfoSignals,
  resolveRunVendorDisplay,
  summarizeOpenPoExposure,
} from '../format';
import { sortRunsOnPage } from '../history-sort';
import {
  applySseEventToState,
  createInitialLiveStreamState,
  mergeStageLogsIntoLiveState,
  PIPELINE_STAGES,
} from '../sse';

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    status: 'completed',
    origin: 'sample',
    file_name: 'scenario-1.pdf',
    file_path: 'server/test-invoices/scenario-1.pdf',
    file_hash: 'hash-1',
    vendor_id: 'VND-001',
    vendor_name_norm: 'northstar industrial supply',
    po_id: 'PO-2026-1001',
    invoice_number_norm: 'NS20261001',
    invoice_date: '2026-10-15',
    invoice_total_cents: 216_000,
    decision: 'Approve',
    risk_score: 0,
    decision_reasons: [],
    billed_lines: [],
    explanation: 'Approved cleanly.',
    vendor_email_draft: null,
    reviewer_decision: null,
    reviewer_note: null,
    reviewed_at: null,
    settings_snapshot: {
      tolerance_bps: 200,
      tax_rounding_tolerance_cents: 1,
      duplicate_window_days: 7,
      low_confidence_threshold: 0.75,
      vendor_match_probable_threshold: 0.8,
      vendor_match_lookalike_threshold: 0.65,
      vendor_match_ambiguity_margin: 0.05,
      tax_id_warn_distance: 1,
      max_upload_size_mb: 10,
      max_pages: 10,
    },
    error_message: null,
    created_at: '2026-11-28T10:00:00.000Z',
    completed_at: '2026-11-28T10:00:05.000Z',
    ...overrides,
  };
}

describe('Phase 5 client lib utilities', () => {
  it('formats cents, e4 unit prices, durations, confidence, bytes, and vendor display labels', () => {
    expect(formatCents(216_000)).toBe('$2,160.00');
    expect(formatCents(-50_000)).toBe('-$500.00');
    expect(formatCents(null)).toBe('—');
    expect(formatUnitPriceE4(1_200_000)).toBe('$120.00');
    expect(formatUnitPriceE4(125)).toBe('$0.0125');
    expect(formatDurationMs(450)).toBe('450 ms');
    expect(formatDurationMs(2_345)).toBe('2.35 s');
    expect(formatConfidence(0.823)).toBe('82%');
    expect(formatBytes(1_536)).toBe('1.5 KB');

    const vendorMap = new Map<string, Vendor>([
      [
        'VND-001',
        {
          id: 'VND-001',
          name: 'Northstar Industrial Supply Inc',
          normalized_name: 'northstar industrial supply',
          aliases: [],
          tax_id: '943827104',
          status: 'approved',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    ]);
    expect(resolveRunVendorDisplay(makeRun(), vendorMap)).toBe(
      'Northstar Industrial Supply Inc',
    );
    expect(
      resolveRunVendorDisplay(
        makeRun({ vendor_id: null, vendor_name_norm: 'horison semicon supply' }),
        vendorMap,
      ),
    ).toBe('horison semicon supply');
  });

  it('parses API errors, typed RunDetail match payloads, and filter query URLs cleanly', () => {
    const err = parseApiErrorPayload(
      413,
      JSON.stringify({
        error: { code: 'FILE_TOO_LARGE', message: 'Exceeds 10 MB limit' },
      }),
    );
    expect(err.status).toBe(413);
    expect(err.code).toBe('FILE_TOO_LARGE');
    expect(err.message).toBe('Exceeds 10 MB limit');

    const fallbackErr = parseApiErrorPayload(502, 'Bad Gateway');
    expect(fallbackErr.status).toBe(502);
    expect(fallbackErr.code).toBe('HTTP_502');

    const url = buildRunsListUrl({
      decision: 'Flag for review',
      status: 'completed',
      search: 'PO-2026',
      page: 2,
      pageSize: 50,
    });
    expect(url).toContain('decision=Flag+for+review');
    expect(url).toContain('page=2');
    expect(url).toContain('pageSize=50');

    const parsedDetail = parseRunDetailPayload({
      run: makeRun(),
      stage_logs: [],
      extracted: null,
      normalised: null,
      vendor_match: {
        outcome: 'exact_or_alias_match',
        matched_vendor: {
          id: 'VND-001',
          name: 'Northstar Industrial Supply Inc',
          normalized_name: 'northstar industrial supply',
          aliases: [],
          tax_id: '943827104',
          status: 'approved',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'missing',
        po: null,
        references: [],
        notes: ['No PO printed'],
      },
      rules: null,
    });

    expect(parsedDetail.vendorMatch?.outcome).toBe('exact_or_alias_match');
    expect(parsedDetail.poMatch?.outcome).toBe('missing');
  });

  it('applies SSE stage events idempotently using numeric event IDs and merges DB timings', () => {
    let state = createInitialLiveStreamState();
    expect(Object.keys(state.stages)).toEqual(PIPELINE_STAGES);
    expect(state.stages.intake.status).toBe('pending');

    const e1: SseRunEvent = {
      event_id: '1',
      run_id: 'run-1',
      type: 'stage_started',
      stage: 'intake',
      status: 'running',
      timestamp: '2026-11-28T10:00:00.000Z',
    };
    const e2: SseRunEvent = {
      event_id: '2',
      run_id: 'run-1',
      type: 'stage_completed',
      stage: 'intake',
      status: 'success',
      timestamp: '2026-11-28T10:00:01.000Z',
    };
    const e17: SseRunEvent = {
      event_id: '17',
      run_id: 'run-1',
      type: 'run_completed',
      decision: 'Approve',
      timestamp: '2026-11-28T10:00:05.000Z',
    };

    const r1 = applySseEventToState(state, e1);
    expect(r1.applied).toBe(true);
    state = r1.nextState;
    expect(state.stages.intake.status).toBe('running');

    // Duplicate replay of event_id '1' must be ignored
    const rDup = applySseEventToState(state, e1);
    expect(rDup.applied).toBe(false);

    const r2 = applySseEventToState(state, e2);
    expect(r2.applied).toBe(true);
    state = r2.nextState;
    expect(state.stages.intake.status).toBe('success');

    // Out-of-order replay event_id '1' after '2' must also be ignored
    const rStale = applySseEventToState(state, e1);
    expect(rStale.applied).toBe(false);

    const rDone = applySseEventToState(state, e17);
    expect(rDone.applied).toBe(true);
    state = rDone.nextState;
    expect(state.terminalEvent?.type).toBe('run_completed');
    expect(state.terminalEvent?.decision).toBe('Approve');

    const dbLogs: StageLogRecord[] = [
      {
        id: 1,
        run_id: 'run-1',
        stage: 'intake',
        status: 'success',
        input: null,
        output: { byte_size: 1200 },
        error: null,
        started_at: '2026-11-28T10:00:00.000Z',
        ended_at: '2026-11-28T10:00:01.000Z',
        duration_ms: 1000,
      },
    ];
    const merged = mergeStageLogsIntoLiveState(state, dbLogs);
    expect(merged.stages.intake.duration_ms).toBe(1000);
  });

  it('sorts runs on the current page cleanly with null-safe comparisons', () => {
    const items = [
      makeRun({
        id: 'r1',
        invoice_number_norm: 'INV200',
        invoice_total_cents: 50_000,
        risk_score: 40,
        created_at: '2026-11-28T10:00:00.000Z',
      }),
      makeRun({
        id: 'r2',
        invoice_number_norm: null,
        invoice_total_cents: null,
        risk_score: null,
        created_at: '2026-11-28T11:00:00.000Z',
      }),
      makeRun({
        id: 'r3',
        invoice_number_norm: 'INV100',
        invoice_total_cents: 250_000,
        risk_score: 10,
        created_at: '2026-11-28T09:00:00.000Z',
      }),
    ];

    const byAmountDesc = sortRunsOnPage(items, 'invoice_total_cents', 'desc');
    expect(byAmountDesc.map((r) => r.id)).toEqual(['r3', 'r1', 'r2']);

    const byAmountAsc = sortRunsOnPage(items, 'invoice_total_cents', 'asc');
    expect(byAmountAsc.map((r) => r.id)).toEqual(['r1', 'r3', 'r2']);

    const byInvAsc = sortRunsOnPage(items, 'invoice_number', 'asc');
    expect(byInvAsc.map((r) => r.id)).toEqual(['r3', 'r1', 'r2']);

    const byRiskDesc = sortRunsOnPage(items, 'risk_score', 'desc');
    expect(byRiskDesc.map((r) => r.id)).toEqual(['r1', 'r3', 'r2']);

    const byDecisionAsc = sortRunsOnPage(
      [
        makeRun({ id: 'd1', decision: 'Reject' }),
        makeRun({ id: 'd2', decision: null, status: 'failed' }),
        makeRun({ id: 'd3', decision: 'Approve' }),
      ],
      'decision',
      'asc',
    );
    expect(byDecisionAsc.map((r) => r.id)).toEqual(['d3', 'd1', 'd2']);
  });

  it('validates collection contracts and SSE failure/skip stage sequences cleanly', () => {
    const stats = RunStatsSchema.parse({
      total_runs: 10,
      completed_runs: 9,
      failed_runs: 1,
      active_runs: 0,
      by_decision: {
        Approve: 4,
        'Flag for review': 3,
        Reject: 1,
        'Request info': 1,
      },
    });
    expect(stats.total_runs).toBe(10);

    const vendors = VendorsListResponseSchema.parse({ items: [] });
    const pos = PurchaseOrdersListResponseSchema.parse({ items: [] });
    const samples = SamplesListResponseSchema.parse({ items: [] });
    expect(vendors.items).toEqual([]);
    expect(pos.items).toEqual([]);
    expect(samples.items).toEqual([]);

    // Trace failure during Stage 1 (intake) followed by skipped downstream stages and run_failed
    let failState = createInitialLiveStreamState();
    const events: SseRunEvent[] = [
      {
        event_id: '1',
        run_id: 'run-fail',
        type: 'stage_started',
        stage: 'intake',
        status: 'running',
        timestamp: '2026-11-28T10:00:00.000Z',
      },
      {
        event_id: '2',
        run_id: 'run-fail',
        type: 'stage_completed',
        stage: 'intake',
        status: 'failed',
        error: 'Encrypted PDFs are not supported',
        timestamp: '2026-11-28T10:00:01.000Z',
      },
      {
        event_id: '4',
        run_id: 'run-fail',
        type: 'stage_completed',
        stage: 'extraction',
        status: 'skipped',
        timestamp: '2026-11-28T10:00:01.000Z',
      },
      {
        event_id: '17',
        run_id: 'run-fail',
        type: 'run_failed',
        error: 'Encrypted PDFs are not supported',
        timestamp: '2026-11-28T10:00:01.000Z',
      },
    ];

    for (const ev of events) {
      failState = applySseEventToState(failState, ev).nextState;
    }
    expect(failState.stages.intake.status).toBe('failed');
    expect(failState.stages.intake.error).toBe('Encrypted PDFs are not supported');
    expect(failState.stages.extraction.status).toBe('skipped');
    expect(failState.terminalEvent?.type).toBe('run_failed');
  });

  it('aggregates active open PO exposure excluding closed and expired POs with signed remaining balances, guards failed-intake previews, and identifies Tier 3 secondary alerts', () => {
    const basePo = (
      overrides: Partial<PurchaseOrderWithBalance>,
    ): PurchaseOrderWithBalance => ({
      id: 'PO-1',
      vendor_id: 'VND-001',
      vendor_name: 'Northstar',
      currency: 'USD',
      line_items: [],
      subtotal_cents: 100_000,
      tax_cents: 8_000,
      total_cents: 108_000,
      valid_from: '2026-01-01',
      valid_until: '2026-12-31',
      status: 'open',
      created_at: '2026-01-01T00:00:00.000Z',
      billed_cents: 0,
      remaining_balance_cents: 108_000,
      line_balances: [],
      ...overrides,
    });

    const summary = summarizeOpenPoExposure(
      [
        basePo({
          id: 'PO-OPEN-OK',
          total_cents: 100_000,
          billed_cents: 40_000,
          remaining_balance_cents: 60_000,
        }),
        basePo({
          id: 'PO-OPEN-OVERRUN',
          total_cents: 50_000,
          billed_cents: 75_000,
          remaining_balance_cents: -25_000,
        }),
        basePo({
          id: 'PO-EXPIRED-OPEN',
          status: 'open',
          valid_until: '2026-11-27',
          total_cents: 999_000,
          billed_cents: 0,
          remaining_balance_cents: 999_000,
        }),
        basePo({
          id: 'PO-CLOSED',
          status: 'closed',
          valid_until: '2026-12-31',
          total_cents: 500_000,
          billed_cents: 0,
          remaining_balance_cents: 500_000,
        }),
      ],
      '2026-11-28',
    );

    expect(summary.openActivePos.map((p) => p.id)).toEqual(['PO-OPEN-OK', 'PO-OPEN-OVERRUN']);
    expect(summary.expiredOpenCount).toBe(1);
    expect(summary.closedCount).toBe(1);
    expect(summary.byCurrency).toEqual([
      {
        currency: 'USD',
        count: 2,
        poTotalCents: 150_000,
        billedCents: 115_000,
        remainingCents: 35_000,
      },
    ]);

    // If all active open POs are overrun, signed net remaining remains negative
    const overrunOnly = summarizeOpenPoExposure(
      [
        basePo({
          id: 'PO-NEG',
          total_cents: 50_000,
          billed_cents: 75_000,
          remaining_balance_cents: -25_000,
        }),
      ],
      '2026-11-28',
    );
    expect(overrunOnly.byCurrency[0]?.remainingCents).toBe(-25_000);

    // Inline PDF preview guard when intake failed vs extraction failed
    expect(
      canPreviewRunPdf(
        { status: 'failed' },
        [{ stage: 'intake', status: 'failed' }, { stage: 'extraction', status: 'skipped' }],
      ),
    ).toBe(false);
    expect(
      canPreviewRunPdf(
        { status: 'failed' },
        [{ stage: 'intake', status: 'success' }, { stage: 'extraction', status: 'failed' }],
      ),
    ).toBe(true);

    // Secondary Tier 3 alerts under Request info
    const alerts = getSecondaryRequestInfoSignals('Request info', [
      { signal_id: 'required_fields_missing', tier: 2, severity: 'high', summary: 'Missing inv #' },
      { signal_id: 'vendor_lookalike', tier: 3, severity: 'high', summary: 'Lookalike detected' },
      { signal_id: 'cumulative_billing_exceeded', tier: 3, severity: 'high', summary: 'PO overrun' },
    ]);
    expect(alerts.map((a) => a.signal_id)).toEqual([
      'vendor_lookalike',
      'cumulative_billing_exceeded',
    ]);
    expect(
      getSecondaryRequestInfoSignals('Flag for review', [
        { signal_id: 'vendor_lookalike', tier: 3, severity: 'high', summary: 'Lookalike' },
      ]),
    ).toEqual([]);
  });
});
