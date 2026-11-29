import {
  StageLogRecordSchema,
  type StageLogRecord,
  type StageName,
} from '@paypilot/shared';
import type { SqliteDb } from './connection.js';

interface StageLogRow {
  id: number;
  run_id: string;
  stage: string;
  status: string;
  input: string | null;
  output: string | null;
  error: string | null;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
}

function mapStageLogRow(row: StageLogRow): StageLogRecord {
  return StageLogRecordSchema.parse({
    id: row.id,
    run_id: row.run_id,
    stage: row.stage,
    status: row.status,
    input: row.input !== null ? (JSON.parse(row.input) as Record<string, unknown>) : null,
    output: row.output !== null ? (JSON.parse(row.output) as Record<string, unknown>) : null,
    error: row.error,
    started_at: row.started_at,
    ended_at: row.ended_at,
    duration_ms: row.duration_ms,
  });
}

/**
 * Record a stage transitioning to running state.
 */
export function upsertStageRunning(
  db: SqliteDb,
  runId: string,
  stage: StageName,
  inputSnapshot: Record<string, unknown> | null,
  startedAt: string,
): StageLogRecord {
  db.prepare(
    `INSERT INTO stage_logs (run_id, stage, status, input, output, error, started_at, ended_at, duration_ms)
     VALUES (?, ?, 'running', ?, NULL, NULL, ?, NULL, NULL)
     ON CONFLICT(run_id, stage) DO UPDATE SET
       status = 'running',
       input = excluded.input,
       output = NULL,
       error = NULL,
       started_at = excluded.started_at,
       ended_at = NULL,
       duration_ms = NULL`,
  ).run(
    runId,
    stage,
    inputSnapshot !== null ? JSON.stringify(inputSnapshot) : null,
    startedAt,
  );

  const row = db
    .prepare('SELECT * FROM stage_logs WHERE run_id = ? AND stage = ?')
    .get(runId, stage) as StageLogRow | undefined;

  if (!row) {
    throw new Error(`Stage log missing after upsert (${runId}, ${stage})`);
  }

  return mapStageLogRow(row);
}

export interface CompleteStageLogParams {
  runId: string;
  stage: StageName;
  status: 'success' | 'failed' | 'skipped';
  output: Record<string, unknown> | null;
  error: string | null;
  endedAt: string;
  durationMs: number;
}

/**
 * Finalize a running stage log row with output, error, and timing.
 */
export function completeStageLog(
  db: SqliteDb,
  params: CompleteStageLogParams,
): StageLogRecord {
  const info = db
    .prepare(
      `UPDATE stage_logs
       SET status = ?,
           output = ?,
           error = ?,
           ended_at = ?,
           duration_ms = ?
       WHERE run_id = ? AND stage = ?`,
    )
    .run(
      params.status,
      params.output !== null ? JSON.stringify(params.output) : null,
      params.error,
      params.endedAt,
      params.durationMs,
      params.runId,
      params.stage,
    );

  if (info.changes === 0) {
    throw new Error(`Cannot complete missing stage log (${params.runId}, ${params.stage})`);
  }

  const row = db
    .prepare('SELECT * FROM stage_logs WHERE run_id = ? AND stage = ?')
    .get(params.runId, params.stage) as StageLogRow | undefined;

  if (!row) {
    throw new Error(`Stage log missing after completion (${params.runId}, ${params.stage})`);
  }

  return mapStageLogRow(row);
}

/**
 * Insert skipped stage logs for remaining stages after a system failure.
 */
export function markRemainingStagesSkipped(
  db: SqliteDb,
  runId: string,
  stages: ReadonlyArray<StageName>,
  timestamp: string,
): StageLogRecord[] {
  const tx = db.transaction(() => {
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO stage_logs (
         run_id, stage, status, input, output, error, started_at, ended_at, duration_ms
       ) VALUES (?, ?, 'skipped', NULL, NULL, NULL, ?, ?, 0)`,
    );

    for (const stage of stages) {
      insertStmt.run(runId, stage, timestamp, timestamp);
    }

    return listStageLogsByRunId(db, runId);
  });

  return tx();
}

/**
 * List all stage logs for a run in execution order.
 */
export function listStageLogsByRunId(
  db: SqliteDb,
  runId: string,
): StageLogRecord[] {
  const rows = db
    .prepare('SELECT * FROM stage_logs WHERE run_id = ? ORDER BY id ASC')
    .all(runId) as StageLogRow[];

  return rows.map(mapStageLogRow);
}
