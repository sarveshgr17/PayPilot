import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { sendApiError } from '../routes/api-error.js';

export interface RateLimitRuleOptions {
  /** Maximum requests allowed within `windowMs` per client IP address. */
  maxRequests?: number;
  /** Sliding window size in milliseconds. */
  windowMs?: number;
  /** Maximum distinct IP buckets retained in memory per limiter instance. */
  maxTrackedIps?: number;
  /** Injectable clock for deterministic tests (defaults to Date.now). */
  nowMs?: () => number;
  /** Human-readable error message returned on HTTP 429. */
  message?: string;
}

export const DEFAULT_RUN_CREATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_BATCH_RUN_CREATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_RUN_RERUN_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_DEMO_RESET_RATE_LIMIT = {
  maxRequests: 10,
  windowMs: 60_000,
} as const;

export const DEFAULT_VENDOR_CREATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_VENDOR_UPDATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_VENDOR_DELETE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_PO_EXTRACT_RATE_LIMIT = {
  maxRequests: 20,
  windowMs: 60_000,
} as const;

export const DEFAULT_PO_CREATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_PO_UPDATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_SETTINGS_UPDATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_AUTH_LOGIN_RATE_LIMIT = {
  maxRequests: 10,
  windowMs: 60_000,
} as const;

export const DEFAULT_MAX_TRACKED_IPS = 2048;

function normalizeIpString(raw: string): string {
  if (raw.startsWith('::ffff:')) {
    return raw.slice(7);
  }
  return raw;
}

/**
 * Resolve the actual TCP socket IP address, intentionally ignoring client-supplied
 * forwarding headers (e.g. X-Forwarded-For / Forwarded) unless Express trust proxy is enabled.
 */
export function extractDirectSocketIp(req: Request): string {
  const raw = req.socket?.remoteAddress ?? 'unknown';
  return normalizeIpString(raw);
}

/**
 * Resolve client IP safely: honors req.ip only when Express 'trust proxy' is explicitly configured;
 * otherwise relies strictly on the direct TCP socket peer address.
 */
export function extractClientIp(req: Request): string {
  const trustProxy: unknown = req.app?.get?.('trust proxy');
  if (trustProxy && req.ip) {
    return normalizeIpString(req.ip);
  }
  return extractDirectSocketIp(req);
}

/**
 * Dependency-free in-memory sliding-window rate limiter keyed by client IP with bounded storage.
 * Intended for single-instance deployment; counters reset on process restart.
 */
export function createIpRateLimiter(
  rule: Required<Pick<RateLimitRuleOptions, 'maxRequests' | 'windowMs'>> &
    Omit<RateLimitRuleOptions, 'maxRequests' | 'windowMs'>,
): RequestHandler {
  const hitsByIp = new Map<string, number[]>();
  const nowFn = rule.nowMs ?? (() => Date.now());
  const windowMs = Math.max(1, rule.windowMs);
  const maxRequests = Math.max(1, rule.maxRequests);
  const maxTrackedIps = Math.max(1, rule.maxTrackedIps ?? DEFAULT_MAX_TRACKED_IPS);
  let lastSweepMs = Number.NEGATIVE_INFINITY;
  const baseMessage =
    rule.message ?? 'Too many requests from this IP address; please wait before retrying';

  const pruneStaleEntries = (cutoffMs: number): void => {
    for (const [ip, timestamps] of hitsByIp.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoffMs);
      if (fresh.length === 0) {
        hitsByIp.delete(ip);
      } else if (fresh.length !== timestamps.length) {
        hitsByIp.set(ip, fresh);
      }
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = nowFn();
    const cutoff = now - windowMs;
    const clientIp = extractClientIp(req);

    if (hitsByIp.size >= maxTrackedIps || (hitsByIp.size > 0 && now - lastSweepMs >= windowMs)) {
      pruneStaleEntries(cutoff);
      lastSweepMs = now;
    }

    while (!hitsByIp.has(clientIp) && hitsByIp.size >= maxTrackedIps) {
      const oldestIp = hitsByIp.keys().next().value;
      if (oldestIp === undefined) break;
      hitsByIp.delete(oldestIp);
    }

    const existingHits = hitsByIp.get(clientIp);
    const recentHits = existingHits ? existingHits.filter((ts) => ts > cutoff) : [];
    if (recentHits.length >= maxRequests) {
      const oldestHit = recentHits[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestHit + windowMs - now) / 1000));
      hitsByIp.delete(clientIp);
      hitsByIp.set(clientIp, recentHits);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      sendApiError(res, 429, 'RATE_LIMIT_EXCEEDED', baseMessage, {
        retry_after_seconds: retryAfterSeconds,
        limit: maxRequests,
        window_ms: windowMs,
      });
      return;
    }

    recentHits.push(now);
    hitsByIp.delete(clientIp);
    hitsByIp.set(clientIp, recentHits);
    next();
  };
}
