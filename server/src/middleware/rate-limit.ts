import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface RateLimitRuleOptions {
  /** Maximum requests allowed within `windowMs` per direct socket IP address. */
  maxRequests?: number;
  /** Sliding window size in milliseconds. */
  windowMs?: number;
  /** Injectable clock for deterministic tests (defaults to Date.now). */
  nowMs?: () => number;
  /** Human-readable error message returned on HTTP 429. */
  message?: string;
}

export interface RateLimiterDependencies {
  sendError: (
    res: Response,
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) => void;
}

export const DEFAULT_RUN_CREATE_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 60_000,
} as const;

export const DEFAULT_DEMO_RESET_RATE_LIMIT = {
  maxRequests: 10,
  windowMs: 60_000,
} as const;

/**
 * Resolve the actual TCP socket IP address, intentionally ignoring client-supplied
 * forwarding headers (e.g. X-Forwarded-For / Forwarded) in this single-instance setup.
 */
export function extractDirectSocketIp(req: Request): string {
  const raw = req.socket?.remoteAddress ?? 'unknown';
  if (raw.startsWith('::ffff:')) {
    return raw.slice(7);
  }
  return raw;
}

/**
 * Dependency-free in-memory sliding-window rate limiter keyed by actual socket IP.
 * Intended for the current single-instance deployment; counters reset on process restart.
 */
export function createIpRateLimiter(
  rule: Required<Pick<RateLimitRuleOptions, 'maxRequests' | 'windowMs'>> &
    Omit<RateLimitRuleOptions, 'maxRequests' | 'windowMs'>,
  deps: RateLimiterDependencies,
): RequestHandler {
  const hitsByIp = new Map<string, number[]>();
  const nowFn = rule.nowMs ?? (() => Date.now());
  const windowMs = Math.max(1, rule.windowMs);
  const maxRequests = Math.max(1, rule.maxRequests);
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
    const clientIp = extractDirectSocketIp(req);

    if (hitsByIp.size > 512) {
      pruneStaleEntries(cutoff);
    }

    const recentHits = (hitsByIp.get(clientIp) ?? []).filter((ts) => ts > cutoff);
    if (recentHits.length >= maxRequests) {
      const oldestHit = recentHits[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestHit + windowMs - now) / 1000));
      hitsByIp.set(clientIp, recentHits);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      deps.sendError(res, 429, 'RATE_LIMIT_EXCEEDED', baseMessage, {
        retry_after_seconds: retryAfterSeconds,
        limit: maxRequests,
        window_ms: windowMs,
      });
      return;
    }

    recentHits.push(now);
    hitsByIp.set(clientIp, recentHits);
    next();
  };
}
