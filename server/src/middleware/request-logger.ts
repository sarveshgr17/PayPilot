import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const requestIdByRequest = new WeakMap<Request, string>();

export type StructuredLogger = (entry: Record<string, unknown>) => void;

/**
 * Resolve the correlation ID attached to the current HTTP request (or "unknown" if uninitialized).
 */
export function getRequestId(req: Request): string {
  return requestIdByRequest.get(req) ?? 'unknown';
}

/**
 * Return the full HTTP request pathname without query strings.
 */
export function extractPathWithoutQuery(req: Request): string {
  const raw = req.originalUrl || req.url || req.path;
  const queryIndex = raw.indexOf('?');
  const cleaned = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
  return cleaned.length > 0 ? cleaned : req.path;
}

/**
 * Resolve the structured log sink: use custom logger if injected, remain silent in 'test' by default,
 * or emit single-line JSON to stdout via console.info.
 */
export function resolveStructuredLogSink(options: {
  nodeEnv?: string;
  logger?: StructuredLogger;
  fallbackConsole?: 'info' | 'error';
}): StructuredLogger {
  if (options.logger) {
    return options.logger;
  }
  if (options.nodeEnv === 'test') {
    return () => undefined;
  }
  if (options.fallbackConsole === 'error') {
    return (entry: Record<string, unknown>) => {
      console.error(JSON.stringify(entry));
    };
  }
  return (entry: Record<string, unknown>) => {
    console.info(JSON.stringify(entry));
  };
}

/**
 * Assign/propagate X-Request-Id correlation headers and emit single-line structured JSON request logs.
 */
export function createRequestLoggerMiddleware(options: {
  nodeEnv?: string;
  logger?: StructuredLogger;
} = {}): RequestHandler {
  const log = resolveStructuredLogSink({
    nodeEnv: options.nodeEnv,
    logger: options.logger,
    fallbackConsole: 'info',
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header('x-request-id')?.trim();
    const requestId =
      incoming && VALID_REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();

    requestIdByRequest.set(req, requestId);
    res.setHeader('X-Request-Id', requestId);

    const cleanPath = extractPathWithoutQuery(req);
    const startedAtNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Math.max(
        0,
        Math.round(Number(process.hrtime.bigint() - startedAtNs) / 1_000_000),
      );
      log({
        level: 'info',
        event: 'http_request',
        request_id: requestId,
        method: req.method,
        path: cleanPath,
        status: res.statusCode,
        duration_ms: durationMs,
        timestamp: new Date().toISOString(),
      });
    });

    next();
  };
}
