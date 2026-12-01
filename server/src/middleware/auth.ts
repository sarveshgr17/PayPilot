import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import { sendApiError } from '../routes/api-error.js';

export const DEFAULT_SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_SESSION_ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_ACTIVE_ADMIN_SESSIONS = 512;

export const HTTPS_SESSION_COOKIE_NAME = '__Host-paypilot_session';
export const HTTP_SESSION_COOKIE_NAME = 'paypilot_session';
export const HTTPS_CSRF_COOKIE_NAME = '__Host-paypilot_csrf';
export const HTTP_CSRF_COOKIE_NAME = 'paypilot_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export interface AdminSessionRecord {
  id: string;
  csrfToken: string;
  createdAtMs: number;
  lastSeenMs: number;
  expiresAtMs: number;
}

export interface AdminSessionStoreOptions {
  idleTtlMs?: number;
  absoluteTtlMs?: number;
  maxSessions?: number;
  nowMs?: () => number;
}

export interface AuthRequestContext {
  lockEnabled: boolean;
  authenticated: boolean;
  authMethod: 'session' | 'bearer' | 'open';
  session: AdminSessionRecord | null;
}

const requestAuthContextMap = new WeakMap<Request, AuthRequestContext>();

function sha256Bytes(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time string comparison via fixed-length SHA-256 digests so
 * differing lengths do not short-circuit timing checks.
 */
export function timingSafeSecretEquals(candidate: string, expected: string): boolean {
  return timingSafeEqual(sha256Bytes(candidate), sha256Bytes(expected));
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/.exec(authHeader.trim());
  const token = match?.[1]?.trim() ?? '';
  return token.length > 0 ? token : null;
}

export type SiteAuthEnv = Pick<AppEnv, 'nodeEnv' | 'adminSecret'> &
  Partial<Pick<AppEnv, 'appAccessPasswordEnabled' | 'adminResetSecret'>>;

export type ResetAuthEnv = Pick<AppEnv, 'adminSecret'> &
  Partial<Pick<AppEnv, 'adminResetSecret'>>;

export function getConfiguredAdminSecret(env: Pick<AppEnv, 'adminSecret'>): string {
  return env.adminSecret?.trim() ?? '';
}

export function getExplicitAdminResetSecret(
  env: Partial<Pick<AppEnv, 'adminResetSecret'>>,
): string {
  return env.adminResetSecret?.trim() ?? '';
}

/**
 * Resolve the administrator secret used to authorize POST /api/demo/reset.
 * Uses explicit ADMIN_RESET_SECRET when configured; otherwise falls back to ADMIN_SECRET.
 */
export function getConfiguredAdminResetSecret(env: ResetAuthEnv): string {
  const explicit = getExplicitAdminResetSecret(env);
  if (explicit.length > 0) {
    return explicit;
  }
  return getConfiguredAdminSecret(env);
}

/**
 * Determine whether website password protection (LockScreen + /api gate) is enabled.
 * Explicit APP_ACCESS_PASSWORD_ENABLED ("true" / "false") controls the site lock directly;
 * when unset, production fails closed (locked) and non-production locks when ADMIN_SECRET is set.
 */
export function isSiteLockEnabled(env: SiteAuthEnv): boolean {
  if (env.appAccessPasswordEnabled !== undefined) {
    return env.appAccessPasswordEnabled;
  }
  return env.nodeEnv === 'production' || getConfiguredAdminSecret(env).length > 0;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }
  const parts = cookieHeader.split(';');
  for (const rawPart of parts) {
    const eqIndex = rawPart.indexOf('=');
    if (eqIndex <= 0) continue;
    const rawName = rawPart.slice(0, eqIndex).trim();
    const rawVal = rawPart.slice(eqIndex + 1).trim();
    if (!rawName) continue;
    try {
      result[rawName] = decodeURIComponent(rawVal);
    } catch {
      result[rawName] = rawVal;
    }
  }
  return result;
}

export function readSessionCookie(req: Request): string | null {
  const cookies = parseCookies(req.header('cookie'));
  const value = cookies[HTTPS_SESSION_COOKIE_NAME] ?? cookies[HTTP_SESSION_COOKIE_NAME] ?? '';
  return value.length > 0 ? value : null;
}

export function readCsrfCookie(req: Request): string | null {
  const cookies = parseCookies(req.header('cookie'));
  const value = cookies[HTTPS_CSRF_COOKIE_NAME] ?? cookies[HTTP_CSRF_COOKIE_NAME] ?? '';
  return value.length > 0 ? value : null;
}

function serializeCookie(options: {
  name: string;
  value: string;
  maxAgeSeconds?: number;
  httpOnly: boolean;
  secure: boolean;
}): string {
  const parts = [
    `${options.name}=${encodeURIComponent(options.value)}`,
    'Path=/',
    'SameSite=Lax',
  ];
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${String(Math.max(0, Math.floor(options.maxAgeSeconds)))}`);
  }
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function setSessionCookies(
  req: Request,
  res: Response,
  session: AdminSessionRecord,
  ttlMs: number,
): void {
  const isHttps = req.secure;
  // TODO(security): HTTP localhost dev/tests cannot accept __Host- / Secure cookies;
  // production behind TLS reverse proxy (TRUST_PROXY=1) sets __Host- + Secure.
  const sessionCookieName = isHttps ? HTTPS_SESSION_COOKIE_NAME : HTTP_SESSION_COOKIE_NAME;
  const csrfCookieName = isHttps ? HTTPS_CSRF_COOKIE_NAME : HTTP_CSRF_COOKIE_NAME;
  const maxAgeSeconds = Math.max(60, Math.floor(ttlMs / 1000));

  res.append(
    'Set-Cookie',
    serializeCookie({
      name: sessionCookieName,
      value: session.id,
      maxAgeSeconds,
      httpOnly: true,
      secure: isHttps,
    }),
  );
  res.append(
    'Set-Cookie',
    serializeCookie({
      name: csrfCookieName,
      value: session.csrfToken,
      maxAgeSeconds,
      httpOnly: false,
      secure: isHttps,
    }),
  );
}

export function setPreLoginCsrfCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure;
  const csrfCookieName = isHttps ? HTTPS_CSRF_COOKIE_NAME : HTTP_CSRF_COOKIE_NAME;
  res.append(
    'Set-Cookie',
    serializeCookie({
      name: csrfCookieName,
      value: token,
      maxAgeSeconds: 3600,
      httpOnly: false,
      secure: isHttps,
    }),
  );
}

export function clearAuthCookies(res: Response): void {
  for (const [name, httpOnly, secure] of [
    [HTTPS_SESSION_COOKIE_NAME, true, true],
    [HTTP_SESSION_COOKIE_NAME, true, false],
    [HTTPS_CSRF_COOKIE_NAME, false, true],
    [HTTP_CSRF_COOKIE_NAME, false, false],
  ] as const) {
    res.append(
      'Set-Cookie',
      serializeCookie({
        name,
        value: '',
        maxAgeSeconds: 0,
        httpOnly,
        secure,
      }),
    );
  }
}

export function generateRandomTokenHex(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

/**
 * Bounded in-memory server session store with sliding idle timeout and absolute max lifetime.
 */
export class AdminSessionStore {
  readonly idleTtlMs: number;
  readonly absoluteTtlMs: number;
  readonly maxSessions: number;
  private readonly nowMs: () => number;
  private readonly sessions = new Map<string, AdminSessionRecord>();

  constructor(options: AdminSessionStoreOptions = {}) {
    this.idleTtlMs = Math.max(1000, options.idleTtlMs ?? DEFAULT_SESSION_IDLE_TTL_MS);
    this.absoluteTtlMs = Math.max(
      this.idleTtlMs,
      options.absoluteTtlMs ?? DEFAULT_SESSION_ABSOLUTE_TTL_MS,
    );
    this.maxSessions = Math.max(1, options.maxSessions ?? MAX_ACTIVE_ADMIN_SESSIONS);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private isExpired(record: AdminSessionRecord, now: number): boolean {
    return now >= record.expiresAtMs || now - record.lastSeenMs >= this.idleTtlMs;
  }

  private pruneExpired(now: number): void {
    for (const [id, record] of this.sessions.entries()) {
      if (this.isExpired(record, now)) {
        this.sessions.delete(id);
      }
    }
  }

  createSession(): AdminSessionRecord {
    const now = this.nowMs();
    this.pruneExpired(now);

    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }

    const record: AdminSessionRecord = {
      id: generateRandomTokenHex(32),
      csrfToken: generateRandomTokenHex(32),
      createdAtMs: now,
      lastSeenMs: now,
      expiresAtMs: now + this.absoluteTtlMs,
    };
    this.sessions.set(record.id, record);
    return record;
  }

  getValidSession(sessionId: string | null): AdminSessionRecord | null {
    if (!sessionId) return null;
    const record = this.sessions.get(sessionId);
    if (!record) return null;

    const now = this.nowMs();
    if (this.isExpired(record, now)) {
      this.sessions.delete(sessionId);
      return null;
    }

    record.lastSeenMs = now;
    return record;
  }

  revokeSession(sessionId: string | null): void {
    if (!sessionId) return;
    this.sessions.delete(sessionId);
  }
}

export function resolveRequestAuth(
  req: Request,
  env: SiteAuthEnv,
  sessionStore: AdminSessionStore,
): AuthRequestContext {
  const lockEnabled = isSiteLockEnabled(env);
  if (!lockEnabled) {
    return {
      lockEnabled: false,
      authenticated: true,
      authMethod: 'open',
      session: null,
    };
  }

  const configuredSecret = getConfiguredAdminSecret(env);
  if (configuredSecret.length > 0) {
    const sessionId = readSessionCookie(req);
    const session = sessionStore.getValidSession(sessionId);
    if (session) {
      return {
        lockEnabled,
        authenticated: true,
        authMethod: 'session',
        session,
      };
    }

    const bearer = extractBearerToken(req.header('authorization'));
    if (bearer && timingSafeSecretEquals(bearer, configuredSecret)) {
      return {
        lockEnabled,
        authenticated: true,
        authMethod: 'bearer',
        session: null,
      };
    }
  }

  return {
    lockEnabled: true,
    authenticated: false,
    authMethod: 'open',
    session: null,
  };
}

export function getAuthContext(req: Request): AuthRequestContext | undefined {
  return requestAuthContextMap.get(req);
}

export function setAuthContext(req: Request, ctx: AuthRequestContext): void {
  requestAuthContextMap.set(req, ctx);
}

export function hasValidPreLoginCsrf(req: Request): boolean {
  const cookieToken = readCsrfCookie(req);
  const headerToken = req.header(CSRF_HEADER_NAME)?.trim() ?? '';
  if (!cookieToken || !headerToken) return false;
  return timingSafeSecretEquals(headerToken, cookieToken);
}

export function hasValidSessionCsrf(req: Request, session: AdminSessionRecord): boolean {
  const headerToken = req.header(CSRF_HEADER_NAME)?.trim() ?? '';
  if (!headerToken || !timingSafeSecretEquals(headerToken, session.csrfToken)) {
    return false;
  }
  const cookieToken = readCsrfCookie(req);
  if (!cookieToken || !timingSafeSecretEquals(cookieToken, session.csrfToken)) {
    return false;
  }
  return true;
}

function isMutatingHttpMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
}

export function createSiteAuthMiddleware(options: {
  env: SiteAuthEnv;
  sessionStore: AdminSessionStore;
}): RequestHandler {
  const { env, sessionStore } = options;

  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = resolveRequestAuth(req, env, sessionStore);
    setAuthContext(req, auth);

    if (!auth.authenticated) {
      // Allow a dedicated ADMIN_RESET_SECRET Bearer token strictly on POST /api/demo/reset
      // so operational resets work even when site lock is enabled, without exposing other routes.
      const explicitResetSecret = getExplicitAdminResetSecret(env);
      const isResetPost = req.method.toUpperCase() === 'POST' && req.path === '/demo/reset';
      if (isResetPost && explicitResetSecret.length > 0) {
        const bearer = extractBearerToken(req.header('authorization'));
        if (bearer && timingSafeSecretEquals(bearer, explicitResetSecret)) {
          setAuthContext(req, {
            lockEnabled: auth.lockEnabled,
            authenticated: true,
            authMethod: 'bearer',
            session: null,
          });
          next();
          return;
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      sendApiError(
        res,
        401,
        'UNAUTHORIZED',
        getConfiguredAdminSecret(env).length === 0
          ? 'Site access secret is not configured on this server'
          : 'Authentication is required to access PayPilot',
      );
      return;
    }

    if (auth.authMethod === 'session' && auth.session && isMutatingHttpMethod(req.method)) {
      if (!hasValidSessionCsrf(req, auth.session)) {
        sendApiError(
          res,
          403,
          'CSRF_TOKEN_INVALID',
          'Missing or invalid CSRF verification token',
        );
        return;
      }
    }

    next();
  };
}
