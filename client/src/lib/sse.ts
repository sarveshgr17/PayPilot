import {
  SseRunEventSchema,
  type Decision,
  type SseRunEvent,
  type StageLogRecord,
  type StageName,
  type StageStatus,
} from '@paypilot/shared';

export const PIPELINE_STAGES: ReadonlyArray<StageName> = [
  'intake',
  'extraction',
  'normalisation',
  'vendor_check',
  'po_match',
  'rules',
  'decision',
  'explanation',
];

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
