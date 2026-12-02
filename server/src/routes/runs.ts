import { randomUUID } from 'node:crypto';
import { createReadStream, openSync, closeSync, readSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  BatchCreateRunsResponseSchema,
  CreateRunResponseSchema,
  CreateSampleRunRequestSchema,
  ExportRunsQuerySchema,
  ListRunsQuerySchema,
  ListRunsResponseSchema,
  MAX_BATCH_UPLOAD_FILES,
  type SseRunEvent,
} from '@volt/shared';
import type { AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import {
  createRun,
  createRunsBatch,
  getRunById,
  getRunDetailById,
  getRunsForExport,
  listRuns,
  prepareRunForRerunTransactionally,
  type CreateRunInput,
  type RunExportRow,
} from '../db/runs.repo.js';
import { getAllSettings } from '../db/settings.repo.js';
import {
  buildReplayEventsFromDbState,
  parseNumericEventId,
  PipelineEventBus,
} from '../pipeline/event-bus.js';
import type { PipelineQueue } from '../pipeline/queue.js';
import { listStageLogsByRunId } from '../db/stage-logs.repo.js';
import {
  createIpRateLimiter,
  DEFAULT_BATCH_RUN_CREATE_RATE_LIMIT,
  DEFAULT_RUN_CREATE_RATE_LIMIT,
  DEFAULT_RUN_RERUN_RATE_LIMIT,
  type RateLimitRuleOptions,
} from '../middleware/rate-limit.js';
import {
  createBatchPdfUploadMiddleware,
  createPdfUploadMiddleware,
  DEFAULT_TEST_INVOICES_DIR,
  finalizeUploadedPdfPath,
  IntakeError,
  markUploadFinalized,
  resolveAllowedPdfPath,
  resolveSampleEntry,
  safeUnlink,
  sanitizeDisplayFilename,
  UploadRejectedError,
  validatePdfBuffer,
} from '../services/intake-files.js';
import { sendApiError } from './api-error.js';
import { SSE_HEARTBEAT_INTERVAL_MS } from './smoke-sse.js';

export interface RunsRouterOptions {
  db: SqliteDb;
  env: Pick<AppEnv, 'uploadDir'>;
  queue: PipelineQueue;
  eventBus: PipelineEventBus;
  testInvoicesDir?: string;
  heartbeatIntervalMs?: number;
  createRunRateLimit?: RateLimitRuleOptions;
  createBatchRunRateLimit?: RateLimitRuleOptions;
  rerunRunRateLimit?: RateLimitRuleOptions;
}

function writeSseEvent(res: Response, event: SseRunEvent): void {
  res.write(`id: ${event.event_id}\n`);
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function readLeadingBytes(filePath: string, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const fd = openSync(filePath, 'r');
  try {
    const readCount = readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, readCount);
  } finally {
    closeSync(fd);
  }
}

const EXPORT_CSV_HEADERS = [
  'run_id',
  'status',
  'decision',
  'vendor_id',
  'vendor_name',
  'invoice_number',
  'invoice_date',
  'po_number',
  'currency',
  'subtotal',
  'tax',
  'total',
  'risk_score',
  'reviewer_decision',
  'completed_at',
] as const;

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const SIGNED_NUMERIC_RE = /^-?\d+(\.\d+)?$/;

function formatCentsAsDollars(cents: number | null): string {
  if (cents === null) {
    return '';
  }
  return (cents / 100).toFixed(2);
}

function escapeCsvCell(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  let safe = value;
  if (FORMULA_PREFIX_RE.test(safe) && !SIGNED_NUMERIC_RE.test(safe)) {
    safe = `'${safe}`;
  }
  if (/[,"\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function serializeRunsExportCsv(rows: ReadonlyArray<RunExportRow>): string {
  const lines: string[] = [EXPORT_CSV_HEADERS.join(',')];

  for (const row of rows) {
    const cells = [
      row.run_id,
      row.status,
      row.decision ?? '',
      row.vendor_id ?? '',
      row.vendor_name ?? '',
      row.invoice_number ?? '',
      row.invoice_date ?? '',
      row.po_number ?? '',
      row.currency ?? '',
      formatCentsAsDollars(row.subtotal_cents),
      formatCentsAsDollars(row.tax_cents),
      formatCentsAsDollars(row.total_cents),
      row.risk_score !== null ? String(row.risk_score) : '',
      row.reviewer_decision ?? '',
      row.completed_at ?? '',
    ];
    lines.push(cells.map((cell) => escapeCsvCell(cell)).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

function normalizeDateToFilter(dateTo: string | undefined): string | undefined {
  if (!dateTo) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    return `${dateTo}T23:59:59.999Z`;
  }
  return dateTo;
}

export function createRunsRouter(options: RunsRouterOptions): Router {
  const { db, env, queue, eventBus } = options;
  const testInvoicesDir = options.testInvoicesDir ?? DEFAULT_TEST_INVOICES_DIR;
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS;
  const router = Router();

  const uploadMiddleware = createPdfUploadMiddleware({
    uploadDir: env.uploadDir,
    getMaxUploadSizeMb: () => getAllSettings(db).max_upload_size_mb,
  });

  const batchUploadMiddleware = createBatchPdfUploadMiddleware({
    uploadDir: env.uploadDir,
    getMaxUploadSizeMb: () => getAllSettings(db).max_upload_size_mb,
    maxFiles: MAX_BATCH_UPLOAD_FILES,
  });

  const createRunRateLimiter = createIpRateLimiter({
    maxRequests:
      options.createRunRateLimit?.maxRequests ?? DEFAULT_RUN_CREATE_RATE_LIMIT.maxRequests,
    windowMs:
      options.createRunRateLimit?.windowMs ?? DEFAULT_RUN_CREATE_RATE_LIMIT.windowMs,
    nowMs: options.createRunRateLimit?.nowMs,
    message:
      options.createRunRateLimit?.message ??
      'Too many invoice run submissions from this IP address; please wait before submitting more',
  });

  const createBatchRunRateLimiter = createIpRateLimiter({
    maxRequests:
      options.createBatchRunRateLimit?.maxRequests ??
      DEFAULT_BATCH_RUN_CREATE_RATE_LIMIT.maxRequests,
    windowMs:
      options.createBatchRunRateLimit?.windowMs ??
      DEFAULT_BATCH_RUN_CREATE_RATE_LIMIT.windowMs,
    nowMs: options.createBatchRunRateLimit?.nowMs,
    message:
      options.createBatchRunRateLimit?.message ??
      'Too many batch upload submissions from this IP address; please wait before submitting more',
  });

  const rerunRunRateLimiter = createIpRateLimiter({
    maxRequests:
      options.rerunRunRateLimit?.maxRequests ?? DEFAULT_RUN_RERUN_RATE_LIMIT.maxRequests,
    windowMs:
      options.rerunRunRateLimit?.windowMs ?? DEFAULT_RUN_RERUN_RATE_LIMIT.windowMs,
    nowMs: options.rerunRunRateLimit?.nowMs,
    message:
      options.rerunRunRateLimit?.message ??
      'Too many invoice rerun requests from this IP address; please wait before retrying',
  });

  const handleMultipartOrJson = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    const contentType = req.headers['content-type'] ?? '';
    if (contentType.toLowerCase().includes('multipart/form-data')) {
      const maxBytes = getAllSettings(db).max_upload_size_mb * 1024 * 1024;
      const rawContentLength = req.headers['content-length'];
      if (typeof rawContentLength === 'string') {
        const declaredLength = Number.parseInt(rawContentLength, 10);
        // Reject egregiously oversized multipart payloads before reading the body stream.
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes + 1_048_576) {
          next(
            new UploadRejectedError(
              413,
              'FILE_TOO_LARGE',
              `Uploaded payload exceeds the ${String(getAllSettings(db).max_upload_size_mb)} MB limit`,
            ),
          );
          return;
        }
      }
      uploadMiddleware(req, res, next);
      return;
    }
    next();
  };

  router.post('/runs', createRunRateLimiter, handleMultipartOrJson, (req, res, next) => {
    const uploadedTempPath = req.file?.path;
    let finalizedFilePath: string | undefined;

    try {
      const settingsSnapshot = getAllSettings(db);
      const runId = randomUUID();

      if (req.file) {
        finalizedFilePath = finalizeUploadedPdfPath(
          req.file.path,
          env.uploadDir,
          runId,
        );
        markUploadFinalized(req);
        const displayName = sanitizeDisplayFilename(req.file.originalname, 'invoice.pdf');
        const created = createRun(db, {
          id: runId,
          origin: 'upload',
          file_name: displayName,
          file_path: finalizedFilePath,
          settings_snapshot: settingsSnapshot,
        });

        queue.enqueue(created.id);
        res.setHeader('Cache-Control', 'no-store');
        res.status(202).json(CreateRunResponseSchema.parse({ run: created }));
        return;
      }

      const bodyParsed = CreateSampleRunRequestSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        sendApiError(
          res,
          400,
          'INVALID_REQUEST',
          'Provide a multipart PDF upload ("file") or a JSON payload { "sample": "..." }',
          bodyParsed.error.issues,
        );
        return;
      }

      const sampleMatch = resolveSampleEntry(bodyParsed.data.sample, testInvoicesDir);
      if (!sampleMatch) {
        sendApiError(
          res,
          404,
          'SAMPLE_NOT_FOUND',
          `Bundled sample "${bodyParsed.data.sample}" does not exist`,
        );
        return;
      }

      const created = createRun(db, {
        id: runId,
        origin: 'sample',
        file_name: sampleMatch.entry.file_name,
        file_path: sampleMatch.relativePath,
        settings_snapshot: settingsSnapshot,
      });

      queue.enqueue(created.id);
      res.setHeader('Cache-Control', 'no-store');
      res.status(202).json(CreateRunResponseSchema.parse({ run: created }));
    } catch (err) {
      safeUnlink(uploadedTempPath);
      safeUnlink(finalizedFilePath);
      next(err);
    }
  });

  router.post(
    '/runs/batch',
    createBatchRunRateLimiter,
    (req: Request, res: Response, next: NextFunction) => {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.toLowerCase().includes('multipart/form-data')) {
        sendApiError(
          res,
          400,
          'INVALID_REQUEST',
          `Upload 1 to ${String(MAX_BATCH_UPLOAD_FILES)} PDF files using multipart/form-data ("files")`,
        );
        return;
      }

      const maxBytesPerFile = getAllSettings(db).max_upload_size_mb * 1024 * 1024;
      const rawContentLength = req.headers['content-length'];
      if (typeof rawContentLength === 'string') {
        const declaredLength = Number.parseInt(rawContentLength, 10);
        if (
          Number.isFinite(declaredLength) &&
          declaredLength > MAX_BATCH_UPLOAD_FILES * maxBytesPerFile + 2_097_152
        ) {
          next(
            new UploadRejectedError(
              413,
              'FILE_TOO_LARGE',
              `Batch payload exceeds the ${String(getAllSettings(db).max_upload_size_mb)} MB per-file limit`,
            ),
          );
          return;
        }
      }

      batchUploadMiddleware(req, res, next);
    },
    (req: Request, res: Response, next: NextFunction) => {
      const uploadedFiles = Array.isArray(req.files) ? req.files : [];
      const tempPaths = uploadedFiles.map((file) => file.path);
      const finalizedPaths: string[] = [];

      const cleanupAllBatchFiles = (): void => {
        for (const p of tempPaths) {
          safeUnlink(p);
        }
        for (const p of finalizedPaths) {
          safeUnlink(p);
        }
      };

      if (uploadedFiles.length === 0) {
        cleanupAllBatchFiles();
        sendApiError(
          res,
          400,
          'INVALID_REQUEST',
          'Attach at least 1 PDF file under field "files"',
        );
        return;
      }

      if (uploadedFiles.length > MAX_BATCH_UPLOAD_FILES) {
        cleanupAllBatchFiles();
        sendApiError(
          res,
          400,
          'INVALID_REQUEST',
          `Batch upload supports at most ${String(MAX_BATCH_UPLOAD_FILES)} files per request`,
        );
        return;
      }

      const settingsSnapshot = getAllSettings(db);

      void (async () => {
        try {
          for (const file of uploadedFiles) {
            const buffer = await readFile(file.path);
            try {
              await validatePdfBuffer(buffer, {
                maxUploadSizeMb: settingsSnapshot.max_upload_size_mb,
                maxPages: settingsSnapshot.max_pages,
              });
            } catch (err) {
              cleanupAllBatchFiles();
              if (err instanceof IntakeError) {
                if (err.code === 'FILE_TOO_LARGE') {
                  sendApiError(res, 413, 'FILE_TOO_LARGE', err.message);
                  return;
                }
                if (
                  err.code === 'INVALID_PDF_MAGIC' ||
                  err.code === 'CORRUPT_PDF' ||
                  err.code === 'ENCRYPTED_PDF'
                ) {
                  sendApiError(res, 400, 'INVALID_FILE_TYPE', err.message);
                  return;
                }
                sendApiError(res, 400, 'INVALID_REQUEST', err.message);
                return;
              }
              throw err;
            }
          }

          const runInputs: CreateRunInput[] = [];
          for (const file of uploadedFiles) {
            const runId = randomUUID();
            const finalizedPath = finalizeUploadedPdfPath(
              file.path,
              env.uploadDir,
              runId,
            );
            finalizedPaths.push(finalizedPath);
            runInputs.push({
              id: runId,
              origin: 'upload',
              file_name: sanitizeDisplayFilename(file.originalname, 'invoice.pdf'),
              file_path: finalizedPath,
              settings_snapshot: settingsSnapshot,
            });
          }

          const createdRuns = createRunsBatch(db, runInputs);
          markUploadFinalized(req);

          for (const created of createdRuns) {
            queue.enqueue(created.id);
          }

          res.setHeader('Cache-Control', 'no-store');
          res.status(202).json(BatchCreateRunsResponseSchema.parse({ runs: createdRuns }));
        } catch (err) {
          cleanupAllBatchFiles();
          next(err);
        }
      })();
    },
  );

  router.get('/runs', (req, res) => {
    const parsedQuery = ListRunsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      sendApiError(
        res,
        400,
        'INVALID_REQUEST',
        'Invalid query parameters for runs listing',
        parsedQuery.error.issues,
      );
      return;
    }

    const q = parsedQuery.data;
    const result = listRuns(db, {
      decision: q.decision,
      status: q.status,
      vendor: q.vendor,
      vendorId: q.vendorId,
      poId: q.poId,
      dateFrom: q.dateFrom,
      dateTo: normalizeDateToFilter(q.dateTo),
      search: q.search ?? q.q,
      sortBy: q.sortBy,
      sortDir: q.sortDir,
      page: q.page,
      pageSize: q.pageSize,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(ListRunsResponseSchema.parse(result));
  });

  router.get('/runs/export', (req, res) => {
    const parsedQuery = ExportRunsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      sendApiError(
        res,
        400,
        'INVALID_REQUEST',
        'Invalid query parameters for runs export',
        parsedQuery.error.issues,
      );
      return;
    }

    const q = parsedQuery.data;
    const rows = getRunsForExport(db, {
      decision: q.decision,
      status: q.status,
      vendor: q.vendor,
      vendorId: q.vendorId,
      poId: q.poId,
      dateFrom: q.dateFrom,
      dateTo: normalizeDateToFilter(q.dateTo),
      search: q.search ?? q.q,
      sortBy: q.sortBy,
      sortDir: q.sortDir,
    });

    const csvBody = serializeRunsExportCsv(rows);
    const exportDate = new Date().toISOString().slice(0, 10);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="volt-runs-export-${exportDate}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(csvBody);
  });

  router.get('/runs/:id', (req, res) => {
    const runId = req.params.id ?? '';
    const detail = getRunDetailById(db, runId);
    if (!detail) {
      sendApiError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(detail);
  });

  router.post('/runs/:id/rerun', rerunRunRateLimiter, (req, res) => {
    const runId = typeof req.params.id === 'string' ? req.params.id : '';
    if (queue.hasRun(runId)) {
      sendApiError(
        res,
        409,
        'RUN_IN_PROGRESS',
        `Run "${runId}" is already queued or running`,
      );
      return;
    }

    const prepared = prepareRunForRerunTransactionally(db, runId);
    if (!prepared.ok) {
      if (prepared.reason === 'not_found') {
        sendApiError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
        return;
      }
      sendApiError(
        res,
        409,
        'RUN_IN_PROGRESS',
        `Run "${runId}" is already queued or running`,
      );
      return;
    }

    queue.enqueue(prepared.run.id);
    res.setHeader('Cache-Control', 'no-store');
    res.status(202).json(CreateRunResponseSchema.parse({ run: prepared.run }));
  });

  router.get('/runs/:id/events', (req, res) => {
    const runId = req.params.id ?? '';
    const initialRun = getRunById(db, runId);
    if (!initialRun) {
      sendApiError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
      return;
    }

    const lastEventId = parseNumericEventId(req.header('last-event-id'));
    let lastSentSeq = lastEventId;
    let closed = false;
    let replayFinished = false;
    const bufferedLiveEvents: SseRunEvent[] = [];
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let unsubscribe: (() => void) | null = null;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };

    const emitIfNew = (event: SseRunEvent): boolean => {
      if (closed || res.writableEnded) return false;
      const seq = parseNumericEventId(event.event_id);
      if (seq <= lastSentSeq) return false;
      lastSentSeq = seq;
      writeSseEvent(res, event);
      if (event.type === 'run_completed' || event.type === 'run_failed') {
        cleanup();
        res.end();
        return true;
      }
      return false;
    };

    // Subscribe before synchronous DB snapshot so no live event is missed during handoff.
    unsubscribe = eventBus.subscribe(runId, (liveEvent) => {
      if (closed) return;
      if (!replayFinished) {
        bufferedLiveEvents.push(liveEvent);
        return;
      }
      emitIfNew(liveEvent);
    });

    req.on('close', cleanup);
    res.on('close', cleanup);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const snapshotRun = getRunById(db, runId) ?? initialRun;
    const stageLogs = listStageLogsByRunId(db, runId);
    const replayEvents = buildReplayEventsFromDbState(snapshotRun, stageLogs);

    for (const ev of replayEvents) {
      if (emitIfNew(ev)) {
        return;
      }
    }

    if (snapshotRun.status === 'completed' || snapshotRun.status === 'failed') {
      cleanup();
      res.end();
      return;
    }

    replayFinished = true;
    for (const buffered of bufferedLiveEvents) {
      if (emitIfNew(buffered)) {
        return;
      }
    }
    bufferedLiveEvents.length = 0;

    heartbeatTimer = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, heartbeatIntervalMs);
  });

  router.get('/runs/:id/file', (req, res, next) => {
    const runId = req.params.id ?? '';
    const run = getRunById(db, runId);
    if (!run) {
      sendApiError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
      return;
    }

    let resolvedPath: string;
    try {
      resolvedPath = resolveAllowedPdfPath(run.file_path, {
        uploadDir: env.uploadDir,
        testInvoicesDir,
      });
    } catch (err) {
      if (err instanceof IntakeError) {
        if (err.code === 'PDF_NOT_FOUND') {
          sendApiError(res, 404, 'FILE_NOT_FOUND', 'Invoice PDF file is unavailable on disk');
          return;
        }
        sendApiError(res, 403, 'FORBIDDEN_FILE_PATH', 'Invoice PDF path is not permitted');
        return;
      }
      next(err);
      return;
    }

    const header = readLeadingBytes(resolvedPath, 5);
    if (header.toString('ascii') !== '%PDF-') {
      sendApiError(res, 400, 'INVALID_PDF', 'Stored file is not a valid PDF document');
      return;
    }

    const safeDownloadName = sanitizeDisplayFilename(run.file_name, 'invoice.pdf');

    // TODO(security): spec.md Section 9 requires same-origin PDF framing in Run Detail;
    // inline disposition is restricted strictly to verified %PDF- files under SAMEORIGIN + nosniff + CSP frame-ancestors 'self'.
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cache-Control', 'no-store');

    const stream = createReadStream(resolvedPath);
    stream.on('error', (streamErr) => {
      if (!res.headersSent) {
        next(streamErr);
      } else {
        res.destroy(streamErr);
      }
    });
    res.on('close', () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  });

  return router;
}
