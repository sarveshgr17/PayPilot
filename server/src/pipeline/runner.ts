import { SseRunEventSchema, type StageName } from '@volt/shared';
import type { AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import { getRunById, updateRun } from '../db/runs.repo.js';
import {
  completeStageLog,
  listStageLogsByRunId,
  markRemainingStagesSkipped,
  upsertStageRunning,
} from '../db/stage-logs.repo.js';
import { AsyncMutex } from './queue.js';
import {
  redactSecrets,
  type GeminiRetryDelayOptions,
  type GeminiTextClient,
} from '../services/gemini-client.js';
import type { AllowedPdfRoots } from '../services/intake-files.js';
import {
  getStageCompletedEventId,
  getStageIndex,
  getStageStartedEventId,
  PipelineEventBus,
  STAGE_ORDER,
  TERMINAL_RUN_EVENT_ID,
} from './event-bus.js';
import { runDecisionStage } from './stages/decision.js';
import { runExplanationStage } from './stages/explanation.js';
import { runExtractionStage } from './stages/extraction.js';
import { runIntakeStage } from './stages/intake.js';
import { runNormalisationStage } from './stages/normalisation.js';
import { runPoMatchStage } from './stages/po-match.js';
import { runRulesStage } from './stages/rules.js';
import { runVendorCheckStage } from './stages/vendor-check.js';

export interface PipelineRunnerDeps {
  env: Pick<
    AppEnv,
    'uploadDir' | 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'
  >;
  eventBus?: PipelineEventBus;
  ledgerMutex?: AsyncMutex;
  testInvoicesDir?: string;
  geminiClient?: GeminiTextClient;
  bypassExtractionCache?: boolean;
  geminiTimeoutMs?: number;
  geminiRetry?: GeminiRetryDelayOptions;
  asOf?: string;
  now?: () => string;
}

const DEFAULT_LEDGER_MUTEX = new AsyncMutex();

function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Unexpected pipeline failure';
  return redactSecrets(raw).slice(0, 1000);
}

/**
 * Execute all 8 sequential VOLT pipeline stages for one queued run ID.
 * Persists stage_logs and runs state in SQLite before publishing SSE events.
 */
export async function executePipelineRun(
  db: SqliteDb,
  runId: string,
  deps: PipelineRunnerDeps,
): Promise<void> {
  const run = getRunById(db, runId);
  if (!run || run.status !== 'queued') {
    return;
  }

  const nowFn = deps.now ?? (() => new Date().toISOString());
  const asOf = deps.asOf ?? new Date().toISOString().slice(0, 10);
  const eventBus = deps.eventBus;
  const ledgerMutex = deps.ledgerMutex ?? DEFAULT_LEDGER_MUTEX;
  const pdfRoots: AllowedPdfRoots = {
    uploadDir: deps.env.uploadDir,
    testInvoicesDir: deps.testInvoicesDir,
  };

  updateRun(db, run.id, { status: 'running' });

  type SseEventPayload = Omit<
    Parameters<typeof SseRunEventSchema.parse>[0],
    'run_id'
  >;

  const publish = (payload: SseEventPayload): void => {
    if (!eventBus) return;
    eventBus.publish(
      SseRunEventSchema.parse({
        run_id: run.id,
        ...payload,
      }),
    );
  };

  let activeStage: StageName | null = null;
  let activeStageStartedMs = Date.now();

  const runStage = async <T>(
    stage: StageName,
    inputSnapshot: Record<string, unknown>,
    fn: () => Promise<{ result: T; outputSnapshot: Record<string, unknown> }>,
  ): Promise<T> => {
    const startedAt = nowFn();
    activeStage = stage;
    activeStageStartedMs = Date.now();

    upsertStageRunning(db, run.id, stage, inputSnapshot, startedAt);
    publish({
      event_id: getStageStartedEventId(stage),
      type: 'stage_started',
      stage,
      status: 'running',
      timestamp: startedAt,
    });

    const { result, outputSnapshot } = await fn();
    const endedAt = nowFn();
    const durationMs = Math.max(0, Date.now() - activeStageStartedMs);

    completeStageLog(db, {
      runId: run.id,
      stage,
      status: 'success',
      output: outputSnapshot,
      error: null,
      endedAt,
      durationMs,
    });

    publish({
      event_id: getStageCompletedEventId(stage),
      type: 'stage_completed',
      stage,
      status: 'success',
      timestamp: endedAt,
      data: outputSnapshot,
    });

    activeStage = null;
    return result;
  };

  try {
    // Stage 1: intake
    const intake = await runStage(
      'intake',
      {
        file_name: run.file_name,
        origin: run.origin,
        max_upload_size_mb: run.settings_snapshot.max_upload_size_mb,
        max_pages: run.settings_snapshot.max_pages,
      },
      async () => {
        const res = await runIntakeStage(db, run, pdfRoots);
        return { result: res.validated, outputSnapshot: res.outputSnapshot };
      },
    );

    // Stage 2: extraction
    const extracted = await runStage(
      'extraction',
      {
        file_hash: intake.sha256,
        byte_size: intake.byteSize,
        page_count: intake.pageCount,
        bypass_cache: Boolean(deps.bypassExtractionCache),
      },
      async () => {
        const res = await runExtractionStage(db, {
          pdfBuffer: intake.buffer,
          fileHash: intake.sha256,
          env: deps.env,
          bypassCache: deps.bypassExtractionCache,
          geminiClient: deps.geminiClient,
          timeoutMs: deps.geminiTimeoutMs,
          geminiRetry: deps.geminiRetry,
        });
        return { result: res.extracted, outputSnapshot: res.outputSnapshot };
      },
    );

    // Stage 3: normalisation
    const normalised = await runStage(
      'normalisation',
      {
        vendor_name: extracted.vendor_name.value,
        invoice_number: extracted.invoice_number.value,
        po_references: extracted.po_references,
        currency: extracted.currency.value,
        total: extracted.total.value,
      },
      () => {
        const res = runNormalisationStage(extracted);
        return Promise.resolve({
          result: res.normalised,
          outputSnapshot: res.outputSnapshot,
        });
      },
    );

    // Lane 2 (Serialized Atomic Financial Ledger): Stages 4–7 run under ledgerMutex
    // inside a single IMMEDIATE SQLite transaction so PO budget & duplicate checks never race.
    const ledgerResult = await ledgerMutex.runExclusive(() => {
      const pendingLedgerEvents: SseEventPayload[] = [];

      const runLedgerStageInTx = <T>(
        stage: StageName,
        inputSnapshot: Record<string, unknown>,
        fn: () => { result: T; outputSnapshot: Record<string, unknown> },
      ): T => {
        const startedAt = nowFn();
        activeStage = stage;
        activeStageStartedMs = Date.now();

        upsertStageRunning(db, run.id, stage, inputSnapshot, startedAt);
        pendingLedgerEvents.push({
          event_id: getStageStartedEventId(stage),
          type: 'stage_started',
          stage,
          status: 'running',
          timestamp: startedAt,
        });

        const { result, outputSnapshot } = fn();
        const endedAt = nowFn();
        const durationMs = Math.max(0, Date.now() - activeStageStartedMs);

        completeStageLog(db, {
          runId: run.id,
          stage,
          status: 'success',
          output: outputSnapshot,
          error: null,
          endedAt,
          durationMs,
        });

        pendingLedgerEvents.push({
          event_id: getStageCompletedEventId(stage),
          type: 'stage_completed',
          stage,
          status: 'success',
          timestamp: endedAt,
          data: outputSnapshot,
        });

        activeStage = null;
        return result;
      };

      const tx = db.transaction(() => {
        // Stage 4: vendor_check
        const vendorMatch = runLedgerStageInTx(
          'vendor_check',
          {
            vendor_name_norm: normalised.vendor_name_norm,
            probable_threshold: run.settings_snapshot.vendor_match_probable_threshold,
            lookalike_threshold: run.settings_snapshot.vendor_match_lookalike_threshold,
            ambiguity_margin: run.settings_snapshot.vendor_match_ambiguity_margin,
          },
          () => {
            const res = runVendorCheckStage(db, normalised, run.settings_snapshot);
            return {
              result: res.vendorMatch,
              outputSnapshot: res.outputSnapshot,
            };
          },
        );

        // Stage 5: po_match
        const poMatch = runLedgerStageInTx(
          'po_match',
          {
            po_references_norm: normalised.po_references_norm,
            vendor_outcome: vendorMatch.outcome,
            matched_vendor_id: vendorMatch.matched_vendor?.id ?? null,
            as_of: asOf,
          },
          () => {
            const res = runPoMatchStage(db, normalised, vendorMatch, asOf);
            return {
              result: res.poMatch,
              outputSnapshot: res.outputSnapshot,
            };
          },
        );

        // Stage 6: rules
        const rulesOut = runLedgerStageInTx(
          'rules',
          {
            run_id: run.id,
            vendor_outcome: vendorMatch.outcome,
            po_outcome: poMatch.outcome,
            po_id: poMatch.po?.id ?? null,
            as_of: asOf,
          },
          () => {
            const res = runRulesStage(db, {
              runId: run.id,
              invoice: normalised,
              vendorMatch,
              poMatch,
              settings: run.settings_snapshot,
              asOf,
            });
            return {
              result: res,
              outputSnapshot: res.outputSnapshot,
            };
          },
        );

        // Stage 7: decision
        const decisionOutcome = runLedgerStageInTx(
          'decision',
          {
            vendor_outcome: vendorMatch.outcome,
            po_outcome: poMatch.outcome,
            rule_count: rulesOut.rules.length,
          },
          () => {
            const res = runDecisionStage(db, {
              runId: run.id,
              normalised,
              vendorMatch,
              poMatch,
              rules: rulesOut.rules,
              billedLines: rulesOut.billedLines,
            });
            return {
              result: res.outcome,
              outputSnapshot: res.outputSnapshot,
            };
          },
        );

        return {
          vendorMatch,
          poMatch,
          rulesOut,
          decisionOutcome,
          events: pendingLedgerEvents,
        };
      });

      return tx.immediate();
    });

    for (const ev of ledgerResult.events) {
      publish(ev);
    }

    const { vendorMatch, poMatch, rulesOut, decisionOutcome } = ledgerResult;

    // Lane 1 (Parallel Finalization): Stage 8 (explanation) runs outside ledgerMutex.
    const expStartedAt = nowFn();
    activeStage = 'explanation';
    activeStageStartedMs = Date.now();
    upsertStageRunning(
      db,
      run.id,
      'explanation',
      {
        decision: decisionOutcome.decision,
        risk_score: decisionOutcome.risk_score,
        signal_count: decisionOutcome.decision_reasons.length,
      },
      expStartedAt,
    );
    publish({
      event_id: getStageStartedEventId('explanation'),
      type: 'stage_started',
      stage: 'explanation',
      status: 'running',
      timestamp: expStartedAt,
    });

    const expStage = await runExplanationStage({
      normalised,
      vendorMatch,
      poMatch,
      rules: rulesOut.rules,
      outcome: decisionOutcome,
      env: deps.env,
      geminiClient: deps.geminiClient,
      timeoutMs: deps.geminiTimeoutMs,
      geminiRetry: deps.geminiRetry,
    });

    const expEndedAt = nowFn();
    const expDurationMs = Math.max(0, Date.now() - activeStageStartedMs);
    db.transaction(() => {
      updateRun(db, run.id, {
        explanation: expStage.result.explanation,
        status: 'completed',
        completed_at: expEndedAt,
      });
      completeStageLog(db, {
        runId: run.id,
        stage: 'explanation',
        status: 'success',
        output: expStage.outputSnapshot,
        error: null,
        endedAt: expEndedAt,
        durationMs: expDurationMs,
      });
    })();

    publish({
      event_id: getStageCompletedEventId('explanation'),
      type: 'stage_completed',
      stage: 'explanation',
      status: 'success',
      timestamp: expEndedAt,
      data: expStage.outputSnapshot,
    });
    publish({
      event_id: TERMINAL_RUN_EVENT_ID,
      type: 'run_completed',
      decision: decisionOutcome.decision,
      timestamp: expEndedAt,
      data: {
        risk_score: decisionOutcome.risk_score,
      },
    });
    activeStage = null;
  } catch (err) {
    const failedAt = nowFn();
    const message = safeErrorMessage(err);
    const failedStage: StageName = activeStage ?? 'intake';
    const failedIndex = getStageIndex(failedStage);
    const durationMs = Math.max(0, Date.now() - activeStageStartedMs);

    const hasExistingStageLog = listStageLogsByRunId(db, run.id).some(
      (log) => log.stage === failedStage,
    );
    if (!hasExistingStageLog) {
      upsertStageRunning(db, run.id, failedStage, null, failedAt);
    }

    completeStageLog(db, {
      runId: run.id,
      stage: failedStage,
      status: 'failed',
      output: null,
      error: message,
      endedAt: failedAt,
      durationMs,
    });

    const remainingStages = STAGE_ORDER.slice(failedIndex + 1);
    if (remainingStages.length > 0) {
      markRemainingStagesSkipped(db, run.id, remainingStages, failedAt);
    }

    updateRun(db, run.id, {
      status: 'failed',
      decision: null,
      risk_score: null,
      decision_reasons: null,
      billed_lines: null,
      error_message: message,
      completed_at: failedAt,
    });

    publish({
      event_id: getStageCompletedEventId(failedStage),
      type: 'stage_completed',
      stage: failedStage,
      status: 'failed',
      error: message,
      timestamp: failedAt,
    });

    for (const skippedStage of remainingStages) {
      publish({
        event_id: getStageCompletedEventId(skippedStage),
        type: 'stage_completed',
        stage: skippedStage,
        status: 'skipped',
        timestamp: failedAt,
      });
    }

    publish({
      event_id: TERMINAL_RUN_EVENT_ID,
      type: 'run_failed',
      error: message,
      timestamp: failedAt,
    });
  }
}
