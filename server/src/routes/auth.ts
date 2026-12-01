import { Router } from 'express';
import {
  AuthLoginRequestSchema,
  AuthLogoutResponseSchema,
  AuthSessionResponseSchema,
} from '@paypilot/shared';
import {
  clearAuthCookies,
  generateRandomTokenHex,
  getConfiguredAdminSecret,
  hasValidPreLoginCsrf,
  hasValidSessionCsrf,
  isSiteLockEnabled,
  readCsrfCookie,
  readSessionCookie,
  resolveRequestAuth,
  setPreLoginCsrfCookie,
  setSessionCookies,
  timingSafeSecretEquals,
  type AdminSessionStore,
  type SiteAuthEnv,
} from '../middleware/auth.js';
import {
  createIpRateLimiter,
  DEFAULT_AUTH_LOGIN_RATE_LIMIT,
  type RateLimitRuleOptions,
} from '../middleware/rate-limit.js';
import { sendApiError } from './api-error.js';

export interface AuthRouterOptions {
  env: SiteAuthEnv;
  sessionStore: AdminSessionStore;
  loginRateLimit?: RateLimitRuleOptions;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const { env, sessionStore } = options;
  const router = Router();

  const loginRateLimiter = createIpRateLimiter({
    maxRequests:
      options.loginRateLimit?.maxRequests ?? DEFAULT_AUTH_LOGIN_RATE_LIMIT.maxRequests,
    windowMs: options.loginRateLimit?.windowMs ?? DEFAULT_AUTH_LOGIN_RATE_LIMIT.windowMs,
    nowMs: options.loginRateLimit?.nowMs,
    message:
      options.loginRateLimit?.message ??
      'Too many unlock attempts from this IP address; please wait before trying again',
  });

  router.get('/auth/session', (req, res) => {
    const auth = resolveRequestAuth(req, env, sessionStore);
    const configuredSecret = getConfiguredAdminSecret(env);
    const secretConfigured = configuredSecret.length > 0;

    res.setHeader('Cache-Control', 'no-store');

    if (!auth.lockEnabled) {
      res.status(200).json(
        AuthSessionResponseSchema.parse({
          locked: false,
          authenticated: true,
          requires_secret: false,
          secret_configured: false,
          csrf_token: null,
          session_expires_at: null,
        }),
      );
      return;
    }

    if (auth.authenticated && auth.session) {
      if (readCsrfCookie(req) !== auth.session.csrfToken) {
        setPreLoginCsrfCookie(req, res, auth.session.csrfToken);
      }
      res.status(200).json(
        AuthSessionResponseSchema.parse({
          locked: false,
          authenticated: true,
          requires_secret: true,
          secret_configured: secretConfigured,
          csrf_token: auth.session.csrfToken,
          session_expires_at: new Date(auth.session.expiresAtMs).toISOString(),
        }),
      );
      return;
    }

    if (auth.authenticated && auth.authMethod === 'bearer') {
      res.status(200).json(
        AuthSessionResponseSchema.parse({
          locked: false,
          authenticated: true,
          requires_secret: true,
          secret_configured: secretConfigured,
          csrf_token: null,
          session_expires_at: null,
        }),
      );
      return;
    }

    const existingCsrf = readCsrfCookie(req);
    const csrfToken = existingCsrf ?? generateRandomTokenHex(32);
    if (!existingCsrf) {
      setPreLoginCsrfCookie(req, res, csrfToken);
    }

    res.status(200).json(
      AuthSessionResponseSchema.parse({
        locked: true,
        authenticated: false,
        requires_secret: true,
        secret_configured: secretConfigured,
        csrf_token: csrfToken,
        session_expires_at: null,
      }),
    );
  });

  router.post('/auth/login', loginRateLimiter, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (!hasValidPreLoginCsrf(req)) {
      sendApiError(
        res,
        403,
        'CSRF_TOKEN_INVALID',
        'Missing or invalid CSRF token; refresh and try again',
      );
      return;
    }

    if (!isSiteLockEnabled(env)) {
      res.status(200).json(
        AuthSessionResponseSchema.parse({
          locked: false,
          authenticated: true,
          requires_secret: false,
          secret_configured: false,
          csrf_token: readCsrfCookie(req),
          session_expires_at: null,
        }),
      );
      return;
    }

    const configuredSecret = getConfiguredAdminSecret(env);
    if (configuredSecret.length === 0) {
      if (env.nodeEnv === 'production') {
        sendApiError(
          res,
          503,
          'AUTH_NOT_CONFIGURED',
          'ADMIN_SECRET is not configured on this production server',
        );
        return;
      }

      const preLoginCsrf = readCsrfCookie(req);
      res.status(200).json(
        AuthSessionResponseSchema.parse({
          locked: false,
          authenticated: true,
          requires_secret: false,
          secret_configured: false,
          csrf_token: preLoginCsrf,
          session_expires_at: null,
        }),
      );
      return;
    }

    const parsed = AuthLoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendApiError(res, 400, 'INVALID_REQUEST', 'Enter the access secret to unlock PayPilot');
      return;
    }

    if (!timingSafeSecretEquals(parsed.data.secret.trim(), configuredSecret)) {
      sendApiError(res, 401, 'INVALID_CREDENTIALS', 'Invalid access secret');
      return;
    }

    // Rotate any prior session ID cleanly to prevent session fixation.
    sessionStore.revokeSession(readSessionCookie(req));
    const session = sessionStore.createSession();
    setSessionCookies(req, res, session, sessionStore.absoluteTtlMs);

    res.status(200).json(
      AuthSessionResponseSchema.parse({
        locked: false,
        authenticated: true,
        requires_secret: true,
        secret_configured: true,
        csrf_token: session.csrfToken,
        session_expires_at: new Date(session.expiresAtMs).toISOString(),
      }),
    );
  });

  router.post('/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = resolveRequestAuth(req, env, sessionStore);

    if (auth.authMethod === 'session' && auth.session) {
      if (!hasValidSessionCsrf(req, auth.session)) {
        sendApiError(res, 403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF verification token');
        return;
      }
      sessionStore.revokeSession(auth.session.id);
    } else if (readCsrfCookie(req) && !hasValidPreLoginCsrf(req)) {
      sendApiError(res, 403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF verification token');
      return;
    }

    clearAuthCookies(res);
    res.status(200).json(AuthLogoutResponseSchema.parse({ ok: true }));
  });

  return router;
}
