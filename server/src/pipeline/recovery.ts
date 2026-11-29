import type { RunRecord, StageName } from '@paypilot/shared';
import type { SqliteDb } from '../db/connection.js';
import { listRuns, updateRun } from '../db/runs.repo.js';
import {
  completeStageLog,
  listStageLogsByRunId,
  markRemainingStagesSkipped,
} from '../db/stage-logs.repo.js';
import { STAGE_ORDER } from './event-bus.js';
import type { PipelineQueue } from './queue.js';

export const INTERRUPTED_RUN_ERROR =
  'Server restarted while run was in progress; execution interrupted';

export interface RecoverySummary {
  failedRunningRunIds: string[];
  reenqueuedRunIds: string[];
}

function listAllRunsByStatus(
  db: SqliteDb,
  status: 'queued' | 'running',
): RunRecord[] {
  const collected: RunRecord[] = [];
  let page = 1;
  const pageSize = 100;

  while (true) {
    const result = listRuns(db, { status, page, pageSize });
    collected.push(...result.items);
    if (collected.length >= result.total || result.items.length === 0) {
      break;
    }
    page += 1;
  }

  return collected.sort((a, b) => {
    const cmp = a.created_at.localeCompare(b.created_at);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

function computeElapsedMs(startedAt: string, endedAt: string): number {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return 0;
  }
  return Math.max(0, endMs - startMs);
}

/**
 * Synchronously recover persisted interrupted state on startup before accepting HTTP traffic:
 * 1. Mark any 'running' runs as 'failed', finalizing open running stage_logs and skipping
 *    unstarted downstream stages while preserving completed stage logs.
 * 2. Re-enqueue any 'queued' runs in oldest-first FIFO order without duplicating entries.
 */
export function recoverInterruptedRuns(
  db: SqliteDb,
  queue: PipelineQueue,
  now: () => string = () => new Date().toISOString(),
): RecoverySummary {
  const timestamp = now();

  const tx = db.transaction((): RecoverySummary => {
    const runningRuns = listAllRunsByStatus(db, 'running');
    const failedRunningRunIds: string[] = [];

    for (const run of runningRuns) {
      const existingLogs = listStageLogsByRunId(db, run.id);
      const seenStages = new Set<StageName>();

      for (const log of existingLogs) {
        seenStages.add(log.stage);
        if (log.status === 'running') {
          completeStageLog(db, {
            runId: run.id,
            stage: log.stage,
            status: 'failed',
            output: null,
            error: INTERRUPTED_RUN_ERROR,
            endedAt: timestamp,
            durationMs: computeElapsedMs(log.started_at, timestamp),
          });
        }
      }

      const remainingStages = STAGE_ORDER.filter((stage) => !seenStages.has(stage));
      if (remainingStages.length > 0) {
        markRemainingStagesSkipped(db, run.id, remainingStages, timestamp);
      }

      updateRun(db, run.id, {
        status: 'failed',
        decision: null,
        risk_score: null,
        decision_reasons: null,
        billed_lines: null,
        error_message: INTERRUPTED_RUN_ERROR,
        completed_at: timestamp,
      });

      failedRunningRunIds.push(run.id);
    }

    const queuedRuns = listAllRunsByStatus(db, 'queued');
    const reenqueuedRunIds: string[] = [];
    for (const run of queuedRuns) {
      if (queue.enqueue(run.id)) {
        reenqueuedRunIds.push(run.id);
      }
    }

    return {
      failedRunningRunIds,
      reenqueuedRunIds,
    };
  });

  return tx();
}
