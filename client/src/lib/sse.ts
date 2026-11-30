import {
  BilledLineSchema,
  DecisionReasonSchema,
  DecisionSchema,
  ExtractedInvoiceSchema,
  NormalisedInvoiceSchema,
  PIPELINE_STAGES,
  PoMatchResultSchema,
  RuleResultSchema,
  SseRunEventSchema,
  VendorMatchResultSchema,
  type Decision,
  type SseRunEvent,
  type StageLogRecord,
  type StageName,
  type StageStatus,
} from '@paypilot/shared';
import type { ParsedRunDetail } from './api';

export { PIPELINE_STAGES };

export type UiStageStatus = 'pending' | StageStatus;

export interface UiStageState {
  stage: StageName;
  status: UiStageStatus;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  error: string | null;
}

export type StreamConnectionState =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'closed'
  | 'error';

export interface LiveStreamState {
  stages: Record<StageName, UiStageState>;
  appliedEventIds: Set<string>;
  highestEventSeq: number;
  terminalEvent: {
    type: 'run_completed' | 'run_failed';
    decision?: Decision;
    error?: string;
    timestamp: string;
  } | null;
}

export function parseSseEventNumber(eventId: string): number {
  const parsed = Number.parseInt(eventId.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function createInitialStageStates(): Record<StageName, UiStageState> {
  const map = {} as Record<StageName, UiStageState>;
  for (const stage of PIPELINE_STAGES) {
    map[stage] = {
      stage,
      status: 'pending',
      started_at: null,
      ended_at: null,
      duration_ms: null,
      error: null,
    };
  }
  return map;
}

export function createInitialLiveStreamState(
  stageLogs: ReadonlyArray<StageLogRecord> = [],
): LiveStreamState {
  const stages = createInitialStageStates();
  for (const log of stageLogs) {
    stages[log.stage] = {
      stage: log.stage,
      status: log.status,
      started_at: log.started_at,
      ended_at: log.ended_at,
      duration_ms: log.duration_ms,
      error: log.error,
    };
  }
  return {
    stages,
    appliedEventIds: new Set<string>(),
    highestEventSeq: 0,
    terminalEvent: null,
  };
}

export function parseRawSseEventData(rawData: string): SseRunEvent {
  const json: unknown = JSON.parse(rawData);
  return SseRunEventSchema.parse(json);
}

/**
 * Idempotently fold one validated SSE event into LiveStreamState using its numeric event_id.
 */
export function applySseEventToState(
  state: LiveStreamState,
  event: SseRunEvent,
): { nextState: LiveStreamState; applied: boolean } {
  const seq = parseSseEventNumber(event.event_id);
  if (state.appliedEventIds.has(event.event_id) || (seq > 0 && seq <= state.highestEventSeq)) {
    return { nextState: state, applied: false };
  }

  const nextIds = new Set(state.appliedEventIds);
  nextIds.add(event.event_id);
  const nextHighest = Math.max(state.highestEventSeq, seq);
  const nextStages = { ...state.stages };

  if (event.type === 'stage_started' && event.stage) {
    const existing = nextStages[event.stage];
    // Preserve terminal status if stage_logs snapshot already captured completion
    if (existing.status === 'pending' || existing.status === 'running') {
      nextStages[event.stage] = {
        ...existing,
        status: 'running',
        started_at: existing.started_at ?? event.timestamp,
      };
    }
  } else if (event.type === 'stage_completed' && event.stage) {
    const existing = nextStages[event.stage];
    nextStages[event.stage] = {
      ...existing,
      status: event.status ?? 'success',
      started_at: existing.started_at ?? event.timestamp,
      ended_at: event.timestamp,
      error: event.error ?? existing.error,
    };
  }

  const terminalEvent =
    event.type === 'run_completed' || event.type === 'run_failed'
      ? {
          type: event.type,
          decision: event.decision,
          error: event.error,
          timestamp: event.timestamp,
        }
      : state.terminalEvent;

  return {
    applied: true,
    nextState: {
      stages: nextStages,
      appliedEventIds: nextIds,
      highestEventSeq: nextHighest,
      terminalEvent,
    },
  };
}

/**
 * Hydrate missing timing fields from authoritative GET /api/runs/:id stage logs
 * without regressing already-observed live states.
 */
export function mergeStageLogsIntoLiveState(
  state: LiveStreamState,
  stageLogs: ReadonlyArray<StageLogRecord>,
): LiveStreamState {
  const nextStages = { ...state.stages };
  for (const log of stageLogs) {
    nextStages[log.stage] = {
      stage: log.stage,
      status: log.status,
      started_at: log.started_at,
      ended_at: log.ended_at,
      duration_ms: log.duration_ms,
      error: log.error,
    };
  }
  return {
    ...state,
    stages: nextStages,
  };
}

/**
 * Extract the matched PO ID from a `po_match` stage completion event when valid.
 */
export function extractPoIdFromSseEvent(event: SseRunEvent): string | null {
  if (event.type !== 'stage_completed' || event.stage !== 'po_match' || !event.data) {
    return null;
  }
  const parsed = PoMatchResultSchema.safeParse(event.data);
  return parsed.success ? (parsed.data.po?.id ?? null) : null;
}

/**
 * Fold intermediate `stage_completed` and terminal SSE payloads directly into `ParsedRunDetail`
 * so live progress updates render immediately without issuing intermediate GET requests per stage.
 */
export function applySseEventToRunDetail(
  detail: ParsedRunDetail,
  event: SseRunEvent,
): ParsedRunDetail {
  let nextRaw = detail.raw;
  let nextRun = detail.raw.run;
  let nextVendorMatch = detail.vendorMatch;
  let nextPoMatch = detail.poMatch;

  if (event.type === 'stage_started' && event.stage && nextRun.status === 'queued') {
    nextRun = { ...nextRun, status: 'running' };
  }

  if (event.type === 'stage_completed' && event.stage && event.status === 'success' && event.data) {
    switch (event.stage) {
      case 'intake': {
        if (typeof event.data.sha256 === 'string') {
          nextRun = { ...nextRun, file_hash: event.data.sha256 };
        }
        break;
      }
      case 'extraction': {
        if (event.data.invoice !== undefined) {
          const parsed = ExtractedInvoiceSchema.safeParse(event.data.invoice);
          if (parsed.success) {
            nextRaw = { ...nextRaw, extracted: parsed.data };
          }
        }
        break;
      }
      case 'normalisation': {
        if (event.data.normalised !== undefined) {
          const parsed = NormalisedInvoiceSchema.safeParse(event.data.normalised);
          if (parsed.success) {
            nextRaw = { ...nextRaw, normalised: parsed.data };
            nextRun = {
              ...nextRun,
              vendor_name_norm: parsed.data.vendor_name_norm,
              invoice_number_norm: parsed.data.invoice_number_norm,
              invoice_date: parsed.data.invoice_date_iso,
              invoice_total_cents: parsed.data.total_cents,
            };
          }
        }
        break;
      }
      case 'vendor_check': {
        const parsed = VendorMatchResultSchema.safeParse(event.data);
        if (parsed.success) {
          nextVendorMatch = parsed.data;
          nextRaw = { ...nextRaw, vendor_match: event.data };
          nextRun = { ...nextRun, vendor_id: parsed.data.matched_vendor?.id ?? null };
        }
        break;
      }
      case 'po_match': {
        const parsed = PoMatchResultSchema.safeParse(event.data);
        if (parsed.success) {
          nextPoMatch = parsed.data;
          nextRaw = { ...nextRaw, po_match: event.data };
          nextRun = { ...nextRun, po_id: parsed.data.po?.id ?? null };
        }
        break;
      }
      case 'rules': {
        if (event.data.rules !== undefined) {
          const parsedRules = RuleResultSchema.array().safeParse(event.data.rules);
          if (parsedRules.success) {
            nextRaw = { ...nextRaw, rules: parsedRules.data };
          }
        }
        if (event.data.billed_lines !== undefined) {
          const parsedLines = BilledLineSchema.array().safeParse(event.data.billed_lines);
          if (parsedLines.success) {
            nextRun = { ...nextRun, billed_lines: parsedLines.data };
          }
        }
        break;
      }
      case 'decision': {
        const parsedDecision =
          event.data.decision !== undefined ? DecisionSchema.safeParse(event.data.decision) : null;
        const parsedReasons =
          event.data.decision_reasons !== undefined
            ? DecisionReasonSchema.array().safeParse(event.data.decision_reasons)
            : null;
        const parsedLines =
          event.data.billed_lines !== undefined
            ? BilledLineSchema.array().safeParse(event.data.billed_lines)
            : null;
        const riskScore =
          typeof event.data.risk_score === 'number' &&
          Number.isInteger(event.data.risk_score) &&
          event.data.risk_score >= 0 &&
          event.data.risk_score <= 100
            ? event.data.risk_score
            : null;

        nextRun = {
          ...nextRun,
          ...(parsedDecision?.success ? { decision: parsedDecision.data } : {}),
          ...(riskScore !== null ? { risk_score: riskScore } : {}),
          ...(parsedReasons?.success ? { decision_reasons: parsedReasons.data } : {}),
          ...(parsedLines?.success ? { billed_lines: parsedLines.data } : {}),
        };
        break;
      }
      case 'explanation': {
        if (typeof event.data.explanation === 'string') {
          nextRun = {
            ...nextRun,
            explanation: event.data.explanation,
            status: 'completed',
            completed_at: event.timestamp,
          };
        }
        break;
      }
    }
  } else if (event.type === 'run_completed') {
    const parsedDecision = event.decision ? DecisionSchema.safeParse(event.decision) : null;
    nextRun = {
      ...nextRun,
      status: 'completed',
      completed_at: event.timestamp,
      ...(parsedDecision?.success ? { decision: parsedDecision.data } : {}),
    };
  } else if (event.type === 'run_failed') {
    nextRun = {
      ...nextRun,
      status: 'failed',
      error_message: event.error ?? nextRun.error_message,
      completed_at: event.timestamp,
    };
  }

  if (nextRun !== nextRaw.run) {
    nextRaw = { ...nextRaw, run: nextRun };
  }

  if (
    nextRaw === detail.raw &&
    nextVendorMatch === detail.vendorMatch &&
    nextPoMatch === detail.poMatch
  ) {
    return detail;
  }

  return {
    raw: nextRaw,
    vendorMatch: nextVendorMatch,
    poMatch: nextPoMatch,
  };
}
