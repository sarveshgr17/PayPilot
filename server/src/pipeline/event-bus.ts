import { EventEmitter } from 'node:events';
import {
  SseRunEventSchema,
  type RunRecord,
  type SseRunEvent,
  type StageLogRecord,
  type StageName,
} from '@paypilot/shared';

export const STAGE_ORDER: ReadonlyArray<StageName> = [
  'intake',
  'extraction',
  'normalisation',
  'vendor_check',
  'po_match',
  'rules',
  'decision',
  'explanation',
];

export const TERMINAL_RUN_EVENT_ID = String(STAGE_ORDER.length * 2 + 1);

export function getStageIndex(stage: StageName): number {
  const index = STAGE_ORDER.indexOf(stage);
  if (index === -1) {
    throw new Error(`Unknown stage name: ${stage}`);
  }
  return index;
}

export function getStageStartedEventId(stage: StageName): string {
  return String(getStageIndex(stage) * 2 + 1);
}

export function getStageCompletedEventId(stage: StageName): string {
  return String(getStageIndex(stage) * 2 + 2);
}

export function parseNumericEventId(raw: string | undefined): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

/**
 * Convert persisted run and stage_logs rows into an ordered deterministic sequence of SSE events
 * suitable for replay and Last-Event-ID resumption.
 */
export function buildReplayEventsFromDbState(
  run: RunRecord,
  stageLogs: ReadonlyArray<StageLogRecord>,
): SseRunEvent[] {
  const byStage = new Map<StageName, StageLogRecord>(
    stageLogs.map((log) => [log.stage, log]),
  );
  const events: SseRunEvent[] = [];

  for (const stage of STAGE_ORDER) {
    const log = byStage.get(stage);
    if (!log) continue;

    if (log.status === 'skipped') {
      events.push(
        SseRunEventSchema.parse({
          event_id: getStageCompletedEventId(stage),
          run_id: run.id,
          type: 'stage_completed',
          stage,
          status: 'skipped',
          timestamp: log.ended_at ?? log.started_at,
        }),
      );
      continue;
    }

    events.push(
      SseRunEventSchema.parse({
        event_id: getStageStartedEventId(stage),
        run_id: run.id,
        type: 'stage_started',
        stage,
        status: 'running',
        timestamp: log.started_at,
      }),
    );

    if (log.status === 'success' || log.status === 'failed') {
      events.push(
        SseRunEventSchema.parse({
          event_id: getStageCompletedEventId(stage),
          run_id: run.id,
          type: 'stage_completed',
          stage,
          status: log.status,
          error: log.error ?? undefined,
          timestamp: log.ended_at ?? log.started_at,
          data: log.output ?? undefined,
        }),
      );
    }
  }

  if (run.status === 'completed') {
    events.push(
      SseRunEventSchema.parse({
        event_id: TERMINAL_RUN_EVENT_ID,
        run_id: run.id,
        type: 'run_completed',
        decision: run.decision ?? undefined,
        timestamp: run.completed_at ?? run.created_at,
        data: {
          risk_score: run.risk_score,
        },
      }),
    );
  } else if (run.status === 'failed') {
    events.push(
      SseRunEventSchema.parse({
        event_id: TERMINAL_RUN_EVENT_ID,
        run_id: run.id,
        type: 'run_failed',
        error: run.error_message ?? 'Pipeline execution failed',
        timestamp: run.completed_at ?? run.created_at,
      }),
    );
  }

  return events;
}

export type RunEventListener = (event: SseRunEvent) => void;

/**
 * In-process per-run event bus broadcasting validated SSE run events.
 */
export class PipelineEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  publish(event: SseRunEvent): void {
    const validated = SseRunEventSchema.parse(event);
    this.emitter.emit(validated.run_id, validated);
  }

  subscribe(runId: string, listener: RunEventListener): () => void {
    this.emitter.on(runId, listener);
    return () => {
      this.emitter.off(runId, listener);
    };
  }
}
