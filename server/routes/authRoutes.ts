import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { Queryable } from '../database/pool';
import { AuthenticationBusyError, AuthenticationService } from '../security/authenticationService';
import { GuardedAuthenticationService, LoginRateLimitedError } from '../security/loginThrottle';
import { digestSessionToken } from '../security/authSecrets';
import type { LocalAuthHttpOptions } from '../security/authHttpConfig';

const COOKIE = 'foodtrace_local_session';
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, path: '/api/v1', secure: false };
// A session cookie (no client-side expiry); PostgreSQL enforces absolute expiry.
// Never accept credentials from URL, body token, or Authorization header.
function readToken(req: Request): string | undefined | null {
  const matches = (req.headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s.split('=')[0] === COOKIE);
  if (!matches.length) return undefined;
  if (matches.length !== 1) return null;
  const token = matches[0].slice(COOKIE.length + 1);
  return digestSessionToken(token) ? token : null;
}
function fail(res: Response, status: number, code: string): void { res.status(status).json({ error: code }); }
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function createLocalAuthRouter(db: Queryable, options: LocalAuthHttpOptions): Router {
  const origin = new URL(options.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.origin !== options.origin)
    throw new Error('Auth HTTP origin must be an exact local loopback origin');
  const auth = new AuthenticationService(db);
  const guarded = new GuardedAuthenticationService(db, options.throttleKey);
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    // Direct loopback only. Forwarded headers never establish client identity.
    if (req.socket.localAddress !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1'
        || req.socket.localPort !== Number(origin.port || 80) || req.headers.host !== origin.host) {
      return fail(res, 403, 'FORBIDDEN');
    }
    const requestOrigin = req.get('Origin');
    if ((req.method !== 'GET' && requestOrigin !== origin.origin)
        || (requestOrigin !== undefined && requestOrigin !== origin.origin)
        || req.get('Sec-Fetch-Site') === 'cross-site') return fail(res, 403, 'FORBIDDEN');
    if (req.method === 'POST' && !req.is('application/json')) return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE');
    if (readToken(req) === null) return fail(res, 400, 'INVALID_REQUEST');
    next();
  });
  router.use(express.json({ limit: '4kb', strict: true }));
  router.post('/login', async (req, res) => {
    const b: unknown = req.body;
    if (!isObject(b) || Object.keys(b).length !== 3 || typeof b.email !== 'string'
        || typeof b.password !== 'string' || typeof b.tenantId !== 'string') return fail(res, 400, 'INVALID_REQUEST');
    try {
      const session = await guarded.login(b.email, b.password, b.tenantId, req.socket.remoteAddress);
      if (!session) return fail(res, 401, 'INVALID_CREDENTIALS');
      // Rotate: revoke old presented session before delivering the fresh one.
      const old = readToken(req);
      if (old) await auth.revokeSession(old);
      res.cookie(COOKIE, session.token, cookieOptions);
      res.status(200).json({ userId: session.userId, tenantId: session.tenantId, expiresAt: session.expiresAt });
    } catch (err) {
      if (err instanceof LoginRateLimitedError) return fail(res, 429, 'LOGIN_RATE_LIMITED');
      if (err instanceof AuthenticationBusyError) return fail(res, 503, 'AUTH_UNAVAILABLE');
      return fail(res, 503, 'AUTH_UNAVAILABLE');
    }
  });
  router.get('/session', async (req, res) => {
    try {
      const session = await auth.validateSession(readToken(req));
      if (!session) return fail(res, 401, 'UNAUTHENTICATED');
      res.status(200).json(session);
    } catch { return fail(res, 503, 'AUTH_UNAVAILABLE'); }
  });
  router.post('/logout', async (req, res) => {
    if (!isObject(req.body) || Object.keys(req.body).length !== 0) return fail(res, 400, 'INVALID_REQUEST');
    try {
      await auth.revokeSession(readToken(req));
      res.clearCookie(COOKIE, cookieOptions);
      res.status(204).end();
    } catch { return fail(res, 503, 'AUTH_UNAVAILABLE'); }
  });
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as {status?: unknown} | null)?.status;
    if (status === 413) return fail(res, 413, 'REQUEST_TOO_LARGE');
    if (status === 400 || status === 415) return fail(res, Number(status), 'INVALID_REQUEST');
    return fail(res, 500, 'INTERNAL_SERVER_ERROR');
  });
  return router;
}
