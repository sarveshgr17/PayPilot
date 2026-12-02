import {
  BilledLineSchema,
  DecisionReasonSchema,
  ExtractedInvoiceSchema,
  NormalisedInvoiceSchema,
  RuleResultSchema,
  RunDetailSchema,
  RunRecordSchema,
  RunStatsSchema,
  SettingsMapSchema,
  type BilledLine,
  type Decision,
  type DecisionReason,
  type ExtractedInvoice,
  type NormalisedInvoice,
  type ReviewerDecision,
  type RuleResult,
  type RunDecisionFilter,
  type RunDetail,
  type RunOrigin,
  type RunRecord,
  type RunSortField,
  type RunStats,
  type RunStatus,
  type SettingsMap,
  type SortDirection,
} from '@volt/shared';
import type { SqliteDb } from './connection.js';
import { getAllSettings } from './settings.repo.js';
import { listStageLogsByRunId } from './stage-logs.repo.js';

interface RunRow {
  id: string;
  status: string;
  origin: string;
  file_name: string;
  file_path: string;
  file_hash: string | null;
  vendor_id: string | null;
  vendor_name_norm: string | null;
  po_id: string | null;
  invoice_number_norm: string | null;
  invoice_date: string | null;
  invoice_total_cents: number | null;
  decision: string | null;
  risk_score: number | null;
  decision_reasons: string | null;
  billed_lines: string | null;
  explanation: string | null;
  vendor_email_draft: string | null;
  reviewer_decision: string | null;
  reviewer_note: string | null;
  reviewed_at: string | null;
  settings_snapshot: string;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface CreateRunInput {
  id: string;
  status?: RunStatus;
  origin: RunOrigin;
  file_name: string;
  file_path: string;
  file_hash?: string | null;
  settings_snapshot: SettingsMap;
  created_at?: string;
}

export interface UpdateRunInput {
  status?: RunStatus;
  file_hash?: string | null;
  vendor_id?: string | null;
  vendor_name_norm?: string | null;
  po_id?: string | null;
  invoice_number_norm?: string | null;
  invoice_date?: string | null;
  invoice_total_cents?: number | null;
  decision?: Decision | null;
  risk_score?: number | null;
  decision_reasons?: DecisionReason[] | null;
  billed_lines?: BilledLine[] | null;
  explanation?: string | null;
  vendor_email_draft?: string | null;
  reviewer_decision?: ReviewerDecision | null;
  reviewer_note?: string | null;
  reviewed_at?: string | null;
  error_message?: string | null;
  completed_at?: string | null;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

export interface ListRunsFilters {
  decision?: RunDecisionFilter;
  status?: RunStatus | 'all';
  vendor?: string;
  vendorId?: string;
  poId?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  q?: string;
  sortBy?: RunSortField;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export interface RunExportRow {
  run_id: string;
  status: string;
  decision: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  po_number: string | null;
  currency: string | null;
  subtotal_cents: number | null;
  tax_cents: number | null;
  total_cents: number | null;
  risk_score: number | null;
  reviewer_decision: string | null;
  completed_at: string | null;
}

const SORT_COLUMN_SQL: Record<
  RunSortField,
  { expr: string; collate?: 'NOCASE' }
> = {
  created_at: { expr: 'runs.created_at' },
  invoice_number: {
    expr: "NULLIF(runs.invoice_number_norm, '')",
    collate: 'NOCASE',
  },
  vendor: {
    expr: "COALESCE(NULLIF(v.name, ''), NULLIF(runs.vendor_name_norm, ''))",
    collate: 'NOCASE',
  },
  invoice_total_cents: { expr: 'runs.invoice_total_cents' },
  invoice_date: { expr: 'runs.invoice_date' },
  decision: { expr: 'runs.decision' },
  risk_score: { expr: 'runs.risk_score' },
};

function buildRunsOrderBySql(
  sortBy: RunSortField = 'created_at',
  sortDir: SortDirection = 'desc',
): string {
  const column = SORT_COLUMN_SQL[sortBy];
  const directionSql = sortDir === 'asc' ? 'ASC' : 'DESC';
  const collateSql = column.collate ? ` COLLATE ${column.collate}` : '';
  return `ORDER BY CASE WHEN ${column.expr} IS NULL THEN 1 ELSE 0 END ASC, ${column.expr}${collateSql} ${directionSql}, runs.created_at DESC, runs.id ASC`;
}

function buildRunsWhereClause(filters: ListRunsFilters): {
  whereSql: string;
  params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.decision === 'needs_attention') {
    clauses.push("runs.decision IN ('Flag for review', 'Request info')");
  } else if (filters.decision && filters.decision !== 'all') {
    clauses.push('runs.decision = ?');
    params.push(filters.decision);
  }
  if (filters.status && filters.status !== 'all') {
    clauses.push('runs.status = ?');
    params.push(filters.status);
  }
  if (filters.vendorId) {
    clauses.push('runs.vendor_id = ?');
    params.push(filters.vendorId);
  }
  if (filters.poId) {
    clauses.push('runs.po_id = ?');
    params.push(filters.poId);
  }
  if (filters.vendor) {
    const pattern = `%${escapeLikePattern(filters.vendor.toLowerCase())}%`;
    clauses.push(
      `(runs.vendor_id = ? OR LOWER(COALESCE(v.name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(runs.vendor_name_norm, '')) LIKE ? ESCAPE '\\')`,
    );
    params.push(filters.vendor, pattern, pattern);
  }
  if (filters.dateFrom) {
    clauses.push('runs.created_at >= ?');
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    clauses.push('runs.created_at <= ?');
    params.push(filters.dateTo);
  }
  const searchTerm = filters.search ?? filters.q;
  if (searchTerm) {
    const pattern = `%${escapeLikePattern(searchTerm.toLowerCase())}%`;
    clauses.push(
      `(LOWER(runs.id) LIKE ? ESCAPE '\\' OR LOWER(runs.file_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(runs.invoice_number_norm, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(v.name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(runs.vendor_name_norm, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(runs.po_id, '')) LIKE ? ESCAPE '\\')`,
    );
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export interface ListRunsResult {
  items: RunRecord[];
  total: number;
  page: number;
  pageSize: number;
}

function mapRunRow(row: RunRow): RunRecord {
  return RunRecordSchema.parse({
    ...row,
    decision_reasons:
      row.decision_reasons !== null
        ? DecisionReasonSchema.array().parse(JSON.parse(row.decision_reasons))
        : null,
    billed_lines:
      row.billed_lines !== null
        ? BilledLineSchema.array().parse(JSON.parse(row.billed_lines))
        : null,
    settings_snapshot: SettingsMapSchema.parse(JSON.parse(row.settings_snapshot)),
  });
}

function extractNestedPayload(
  output: Record<string, unknown> | null,
  preferredKey: string,
): unknown {
  if (output === null) return null;
  if (preferredKey in output) {
    return output[preferredKey];
  }
  return output;
}

function insertRunRow(db: SqliteDb, input: CreateRunInput): RunRecord {
  const status = input.status ?? 'queued';
  const createdAt = input.created_at ?? new Date().toISOString();
  const settings = SettingsMapSchema.parse(input.settings_snapshot);

  db.prepare(
    `INSERT INTO runs (
       id, status, origin, file_name, file_path, file_hash,
       settings_snapshot, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    status,
    input.origin,
    input.file_name,
    input.file_path,
    input.file_hash ?? null,
    JSON.stringify(settings),
    createdAt,
  );

  const created = getRunById(db, input.id);
  if (!created) {
    throw new Error(`Run missing immediately after insert (${input.id})`);
  }
  return created;
}

/**
 * Create a new run record (initially queued unless status is specified).
 */
export function createRun(db: SqliteDb, input: CreateRunInput): RunRecord {
  return insertRunRow(db, input);
}

/**
 * Atomically insert multiple run records inside one IMMEDIATE SQLite transaction.
 */
export function createRunsBatch(
  db: SqliteDb,
  inputs: ReadonlyArray<CreateRunInput>,
): RunRecord[] {
  const tx = db.transaction((): RunRecord[] =>
    inputs.map((input) => insertRunRow(db, input)),
  );
  return tx.immediate();
}

export function getRunById(db: SqliteDb, id: string): RunRecord | null {
  const row = db
    .prepare('SELECT * FROM runs WHERE id = ?')
    .get(id) as RunRow | undefined;
  return row ? mapRunRow(row) : null;
}

/**
 * Fetch a run together with its stage logs and parsed audit/extracted payloads.
 */
export function getRunDetailById(db: SqliteDb, id: string): RunDetail | null {
  const run = getRunById(db, id);
  if (!run) {
    return null;
  }

  const stageLogs = listStageLogsByRunId(db, id);

  let extracted: ExtractedInvoice | null = null;
  let normalised: NormalisedInvoice | null = null;
  let vendorMatch: Record<string, unknown> | null = null;
  let poMatch: Record<string, unknown> | null = null;
  let rules: RuleResult[] | null = null;

  for (const log of stageLogs) {
    if (log.status !== 'success' || log.output === null) {
      continue;
    }

    switch (log.stage) {
      case 'extraction': {
        const raw = extractNestedPayload(log.output, 'invoice');
        extracted = ExtractedInvoiceSchema.parse(raw);
        break;
      }
      case 'normalisation': {
        const raw = extractNestedPayload(log.output, 'normalised');
        normalised = NormalisedInvoiceSchema.parse(raw);
        break;
      }
      case 'vendor_check': {
        vendorMatch = log.output;
        break;
      }
      case 'po_match': {
        poMatch = log.output;
        break;
      }
      case 'rules': {
        const raw = extractNestedPayload(log.output, 'rules');
        rules = RuleResultSchema.array().parse(raw);
        break;
      }
      default:
        break;
    }
  }

  return RunDetailSchema.parse({
    run,
    stage_logs: stageLogs,
    extracted,
    normalised,
    vendor_match: vendorMatch,
    po_match: poMatch,
    rules,
  });
}

/**
 * Update mutable fields on a run row inside a parameterized statement.
 */
export function updateRun(
  db: SqliteDb,
  id: string,
  patch: UpdateRunInput,
): RunRecord {
  const assignments: string[] = [];
  const params: unknown[] = [];

  const pushField = (column: string, value: unknown): void => {
    assignments.push(`${column} = ?`);
    params.push(value);
  };

  if (patch.status !== undefined) pushField('status', patch.status);
  if (patch.file_hash !== undefined) pushField('file_hash', patch.file_hash);
  if (patch.vendor_id !== undefined) pushField('vendor_id', patch.vendor_id);
  if (patch.vendor_name_norm !== undefined) pushField('vendor_name_norm', patch.vendor_name_norm);
  if (patch.po_id !== undefined) pushField('po_id', patch.po_id);
  if (patch.invoice_number_norm !== undefined) {
    pushField('invoice_number_norm', patch.invoice_number_norm);
  }
  if (patch.invoice_date !== undefined) pushField('invoice_date', patch.invoice_date);
  if (patch.invoice_total_cents !== undefined) {
    pushField('invoice_total_cents', patch.invoice_total_cents);
  }
  if (patch.decision !== undefined) pushField('decision', patch.decision);
  if (patch.risk_score !== undefined) pushField('risk_score', patch.risk_score);
  if (patch.decision_reasons !== undefined) {
    pushField(
      'decision_reasons',
      patch.decision_reasons !== null
        ? JSON.stringify(DecisionReasonSchema.array().parse(patch.decision_reasons))
        : null,
    );
  }
  if (patch.billed_lines !== undefined) {
    pushField(
      'billed_lines',
      patch.billed_lines !== null
        ? JSON.stringify(BilledLineSchema.array().parse(patch.billed_lines))
        : null,
    );
  }
  if (patch.explanation !== undefined) pushField('explanation', patch.explanation);
  if (patch.vendor_email_draft !== undefined) {
    pushField('vendor_email_draft', patch.vendor_email_draft);
  }
  if (patch.reviewer_decision !== undefined) {
    pushField('reviewer_decision', patch.reviewer_decision);
  }
  if (patch.reviewer_note !== undefined) pushField('reviewer_note', patch.reviewer_note);
  if (patch.reviewed_at !== undefined) pushField('reviewed_at', patch.reviewed_at);
  if (patch.error_message !== undefined) pushField('error_message', patch.error_message);
  if (patch.completed_at !== undefined) pushField('completed_at', patch.completed_at);

  if (assignments.length === 0) {
    const existing = getRunById(db, id);
    if (!existing) {
      throw new Error(`Run not found (${id})`);
    }
    return existing;
  }

  params.push(id);
  const info = db
    .prepare(`UPDATE runs SET ${assignments.join(', ')} WHERE id = ?`)
    .run(...params);

  if (info.changes === 0) {
    throw new Error(`Run not found (${id})`);
  }

  const updated = getRunById(db, id);
  if (!updated) {
    throw new Error(`Run missing after update (${id})`);
  }
  return updated;
}

/**
 * List runs with optional filters and pagination.
 */
export function listRuns(
  db: SqliteDb,
  filters: ListRunsFilters = {},
): ListRunsResult {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const { whereSql, params } = buildRunsWhereClause(filters);
  const orderBySql = buildRunsOrderBySql(filters.sortBy, filters.sortDir);

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM runs
       LEFT JOIN vendors v ON runs.vendor_id = v.id
       ${whereSql}`,
    )
    .get(...params) as { total: number };

  const rows = db
    .prepare(
      `SELECT runs.*
       FROM runs
       LEFT JOIN vendors v ON runs.vendor_id = v.id
       ${whereSql}
       ${orderBySql}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset) as RunRow[];

  return {
    items: rows.map(mapRunRow),
    total: countRow.total,
    page,
    pageSize,
  };
}

interface ExportSqlRow {
  run_id: string;
  status: string;
  decision: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  invoice_number_norm: string | null;
  invoice_date: string | null;
  po_id: string | null;
  po_currency: string | null;
  invoice_total_cents: number | null;
  risk_score: number | null;
  reviewer_decision: string | null;
  completed_at: string | null;
  normalisation_output: string | null;
}

function parseNormalisationOutput(rawOutput: string | null): {
  subtotalCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  currencyIso: string | null;
  invoiceNumber: string | null;
  poNumber: string | null;
} {
  const empty = {
    subtotalCents: null,
    taxCents: null,
    totalCents: null,
    currencyIso: null,
    invoiceNumber: null,
    poNumber: null,
  };
  if (!rawOutput) {
    return empty;
  }
  try {
    const parsed: unknown = JSON.parse(rawOutput);
    if (!parsed || typeof parsed !== 'object') {
      return empty;
    }
    const obj = parsed as Record<string, unknown>;
    return {
      subtotalCents:
        typeof obj.subtotal_cents === 'number' && Number.isFinite(obj.subtotal_cents)
          ? obj.subtotal_cents
          : null,
      taxCents:
        typeof obj.tax_cents === 'number' && Number.isFinite(obj.tax_cents)
          ? obj.tax_cents
          : null,
      totalCents:
        typeof obj.total_cents === 'number' && Number.isFinite(obj.total_cents)
          ? obj.total_cents
          : null,
      currencyIso:
        typeof obj.currency_iso === 'string' && obj.currency_iso.trim().length > 0
          ? obj.currency_iso.trim()
          : null,
      invoiceNumber:
        typeof obj.invoice_number === 'string' && obj.invoice_number.trim().length > 0
          ? obj.invoice_number.trim()
          : null,
      poNumber:
        typeof obj.po_number === 'string' && obj.po_number.trim().length > 0
          ? obj.po_number.trim()
          : null,
    };
  } catch {
    return empty;
  }
}

/**
 * Retrieve filtered and sorted runs for ERP CSV export in a single joined query.
 */
export function getRunsForExport(
  db: SqliteDb,
  filters: ListRunsFilters = {},
  maxRows = 10_000,
): RunExportRow[] {
  const { whereSql, params } = buildRunsWhereClause(filters);
  const orderBySql = buildRunsOrderBySql(filters.sortBy, filters.sortDir);
  const safeLimit = Math.max(1, Math.min(10_000, maxRows));

  const rows = db
    .prepare(
      `SELECT
         runs.id AS run_id,
         runs.status AS status,
         runs.decision AS decision,
         runs.vendor_id AS vendor_id,
         COALESCE(NULLIF(v.name, ''), NULLIF(runs.vendor_name_norm, '')) AS vendor_name,
         runs.invoice_number_norm AS invoice_number_norm,
         runs.invoice_date AS invoice_date,
         runs.po_id AS po_id,
         po.currency AS po_currency,
         runs.invoice_total_cents AS invoice_total_cents,
         runs.risk_score AS risk_score,
         runs.reviewer_decision AS reviewer_decision,
         runs.completed_at AS completed_at,
         sl.output AS normalisation_output
       FROM runs
       LEFT JOIN vendors v ON runs.vendor_id = v.id
       LEFT JOIN purchase_orders po ON runs.po_id = po.id
       LEFT JOIN stage_logs sl
         ON sl.run_id = runs.id
         AND sl.stage = 'normalisation'
         AND sl.status = 'success'
       ${whereSql}
       ${orderBySql}
       LIMIT ?`,
    )
    .all(...params, safeLimit) as ExportSqlRow[];

  return rows.map((row) => {
    const norm = parseNormalisationOutput(row.normalisation_output);
    return {
      run_id: row.run_id,
      status: row.status,
      decision: row.decision,
      vendor_id: row.vendor_id,
      vendor_name: row.vendor_name,
      invoice_number: row.invoice_number_norm ?? norm.invoiceNumber,
      invoice_date: row.invoice_date,
      po_number: row.po_id ?? norm.poNumber,
      currency: norm.currencyIso ?? row.po_currency,
      subtotal_cents: norm.subtotalCents,
      tax_cents: norm.taxCents,
      total_cents: row.invoice_total_cents ?? norm.totalCents,
      risk_score: row.risk_score,
      reviewer_decision: row.reviewer_decision,
      completed_at: row.completed_at,
    };
  });
}

/**
 * Retrieve candidate prior runs for duplicate detection per spec.md:
 * - Include completed runs with decision in ('Approve', 'Flag for review', 'Reject').
 * - Include any prior run with reviewer_decision = 'rejected'.
 * - Exclude Request info and Failed runs unless explicitly reviewer-rejected.
 */
export function findDuplicateCandidates(
  db: SqliteDb,
  excludeRunId: string,
): RunRecord[] {
  const rows = db
    .prepare(
      `SELECT *
       FROM runs
       WHERE id != ?
         AND (
           (status = 'completed' AND decision IN ('Approve', 'Flag for review', 'Reject'))
           OR reviewer_decision = 'rejected'
         )
       ORDER BY created_at DESC, id DESC`,
    )
    .all(excludeRunId) as RunRow[];

  return rows.map(mapRunRow);
}

export type PrepareRerunResult =
  | { ok: true; run: RunRecord }
  | { ok: false; reason: 'not_found' | 'in_progress' };

/**
 * Atomically reset derived fields, clear stage logs, refresh settings_snapshot,
 * and re-queue an existing completed/failed run inside an IMMEDIATE transaction.
 */
export function prepareRunForRerunTransactionally(
  db: SqliteDb,
  runId: string,
): PrepareRerunResult {
  const tx = db.transaction((): PrepareRerunResult => {
    const existing = getRunById(db, runId);
    if (!existing) {
      return { ok: false, reason: 'not_found' };
    }
    if (existing.status === 'queued' || existing.status === 'running') {
      return { ok: false, reason: 'in_progress' };
    }

    const freshSettings = getAllSettings(db);

    db.prepare(
      `UPDATE runs
       SET status = 'queued',
           settings_snapshot = ?,
           vendor_id = NULL,
           vendor_name_norm = NULL,
           po_id = NULL,
           invoice_number_norm = NULL,
           invoice_date = NULL,
           invoice_total_cents = NULL,
           decision = NULL,
           risk_score = NULL,
           decision_reasons = NULL,
           billed_lines = NULL,
           explanation = NULL,
           vendor_email_draft = NULL,
           reviewer_decision = NULL,
           reviewer_note = NULL,
           reviewed_at = NULL,
           error_message = NULL,
           completed_at = NULL
       WHERE id = ?`,
    ).run(JSON.stringify(freshSettings), runId);

    db.prepare('DELETE FROM stage_logs WHERE run_id = ?').run(runId);

    const updated = getRunById(db, runId);
    if (!updated) {
      throw new Error(`Run missing immediately after rerun reset (${runId})`);
    }
    return { ok: true, run: updated };
  });

  return tx.immediate();
}

export function countRuns(db: SqliteDb): number {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM runs')
    .get() as { count: number };
  return row.count;
}

/**
 * Aggregate dashboard summary counts from runs.
 */
export function getRunStats(db: SqliteDb): RunStats {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total_runs,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_runs,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
         SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END) AS active_runs,
         SUM(CASE WHEN status = 'completed' AND decision = 'Approve' THEN 1 ELSE 0 END) AS approve_count,
         SUM(CASE WHEN status = 'completed' AND decision = 'Flag for review' THEN 1 ELSE 0 END) AS flag_count,
         SUM(CASE WHEN status = 'completed' AND decision = 'Reject' THEN 1 ELSE 0 END) AS reject_count,
         SUM(CASE WHEN status = 'completed' AND decision = 'Request info' THEN 1 ELSE 0 END) AS request_info_count
       FROM runs`,
    )
    .get() as {
    total_runs: number;
    completed_runs: number | null;
    failed_runs: number | null;
    active_runs: number | null;
    approve_count: number | null;
    flag_count: number | null;
    reject_count: number | null;
    request_info_count: number | null;
  };

  return RunStatsSchema.parse({
    total_runs: row.total_runs,
    completed_runs: row.completed_runs ?? 0,
    failed_runs: row.failed_runs ?? 0,
    active_runs: row.active_runs ?? 0,
    by_decision: {
      Approve: row.approve_count ?? 0,
      'Flag for review': row.flag_count ?? 0,
      Reject: row.reject_count ?? 0,
      'Request info': row.request_info_count ?? 0,
    },
  });
}
