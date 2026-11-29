import { randomUUID } from 'node:crypto';
import { createReadStream, openSync, closeSync, readSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  CreateRunResponseSchema,
  CreateSampleRunRequestSchema,
  ListRunsQuerySchema,
  ListRunsResponseSchema,
  type SseRunEvent,
} from '@paypilot/shared';
import type { AppEnv } from '../config/env.js';
import type { SqliteDb } from '../db/connection.js';
import {
  createRun,
  getRunById,
  getRunDetailById,
  listRuns,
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
  DEFAULT_RUN_CREATE_RATE_LIMIT,
  type RateLimitRuleOptions,
} from '../middleware/rate-limit.js';
import {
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
} from '../services/intake-files.js';
import { SSE_HEARTBEAT_INTERVAL_MS } from './smoke-sse.js';

export interface RunsRouterOptions {
  db: SqliteDb;
  env: Pick<AppEnv, 'uploadDir'>;
  queue: PipelineQueue;
  eventBus: PipelineEventBus;
  testInvoicesDir?: string;
  heartbeatIntervalMs?: number;
  createRunRateLimit?: RateLimitRuleOptions;
  sendError: (
    res: Response,
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) => void;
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

function normalizeDateToFilter(dateTo: string | undefined): string | undefined {
  if (!dateTo) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    return `${dateTo}T23:59:59.999Z`;
  }
  return dateTo;
}

export function createRunsRouter(options: RunsRouterOptions): Router {
  const { db, env, queue, eventBus, sendError } = options;
  const testInvoicesDir = options.testInvoicesDir ?? DEFAULT_TEST_INVOICES_DIR;
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS;
  const router = Router();

  const uploadMiddleware = createPdfUploadMiddleware({
    uploadDir: env.uploadDir,
    getMaxUploadSizeMb: () => getAllSettings(db).max_upload_size_mb,
  });

  const createRunRateLimiter = createIpRateLimiter(
    {
      maxRequests:
        options.createRunRateLimit?.maxRequests ?? DEFAULT_RUN_CREATE_RATE_LIMIT.maxRequests,
      windowMs:
        options.createRunRateLimit?.windowMs ?? DEFAULT_RUN_CREATE_RATE_LIMIT.windowMs,
      nowMs: options.createRunRateLimit?.nowMs,
      message:
        options.createRunRateLimit?.message ??
        'Too many invoice run submissions from this IP address; please wait before submitting more',
    },
    { sendError },
  );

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
        sendError(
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
        sendError(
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

  router.get('/runs', (req, res) => {
    const parsedQuery = ListRunsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      sendError(
        res,
        400,
        'INVALID_QUERY',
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
      dateFrom: q.dateFrom,
      dateTo: normalizeDateToFilter(q.dateTo),
      search: q.search,
      page: q.page,
      pageSize: q.pageSize,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(ListRunsResponseSchema.parse(result));
  });

  router.get('/runs/:id', (req, res) => {
    const runId = req.params.id ?? '';
    const detail = getRunDetailById(db, runId);
    if (!detail) {
      sendError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(detail);
  });

  router.get('/runs/:id/events', (req, res) => {
    const runId = req.params.id ?? '';
    const initialRun = getRunById(db, runId);
    if (!initialRun) {
      sendError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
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
      sendError(res, 404, 'RUN_NOT_FOUND', `Run "${runId}" was not found`);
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
          sendError(res, 404, 'FILE_NOT_FOUND', 'Invoice PDF file is unavailable on disk');
          return;
        }
        sendError(res, 403, 'FORBIDDEN_FILE_PATH', 'Invoice PDF path is not permitted');
        return;
      }
      next(err);
      return;
    }

    const header = readLeadingBytes(resolvedPath, 5);
    if (header.toString('ascii') !== '%PDF-') {
      sendError(res, 400, 'INVALID_PDF', 'Stored file is not a valid PDF document');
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
