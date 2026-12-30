import { Router, type Request, type Response } from 'express';
import type { DatabaseConnection, DatabaseClientLike } from '../database/pool';
import { AuthenticationService, type SessionIdentity } from '../security/authenticationService';
import { AuthorizationService } from '../security/authorizationService';
import { digestSessionToken } from '../security/authSecrets';
import type { LocalAuthHttpOptions } from '../security/authHttpConfig';
import { PostgresMaterialRepository } from '../repositories/materialRepository';
import { PostgresTraceabilityRepository } from '../repositories/traceabilityRepository';
import { PostgresQualityRepository } from '../repositories/qualityRepository';
import { MaterialQualityService } from '../services/materialQualityService';
import { TraceabilityQueryService } from '../services/traceabilityQueryService';

const COOKIE = 'foodtrace_local_session';
const ID = /^[A-Za-z0-9_-]{2,64}$/;
function fail(res: Response, status: number, error: string): void { res.status(status).json({error}); }
function tokenFrom(req: Request): string | null {
  const cookies = (req.headers.cookie ?? '').split(';').map(x => x.trim());
  const matches = cookies.filter(x => x.split('=')[0].trim() === COOKIE);
  if (matches.length !== 1 || !matches[0].startsWith(COOKIE + '=')) return null;
  const token = matches[0].slice(COOKIE.length + 1);
  return digestSessionToken(token) ? token : null;
}
type Reader = (tx: DatabaseClientLike, tenant: string, id: string) => Promise<unknown>;

/** Local pilot only. No write routes, external access or cross-tenant federation grants. */
export function createBusinessReadRouter(db: DatabaseConnection, options: LocalAuthHttpOptions): Router {
  const origin = new URL(options.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.origin !== options.origin)
    throw new Error('Business HTTP requires exact loopback origin');
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (req.socket.localAddress !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1'
        || req.socket.localPort !== Number(origin.port || 80) || req.headers.host !== origin.host
        || (req.get('Origin') !== undefined && req.get('Origin') !== origin.origin)
        || req.get('Sec-Fetch-Site') === 'cross-site') return fail(res, 403, 'FORBIDDEN');
    if (req.method !== 'GET') return fail(res, 405, 'METHOD_NOT_ALLOWED');
    if (req.originalUrl.includes('?') || req.headers.authorization !== undefined
        || req.headers['transfer-encoding'] !== undefined
        || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0'))
      return fail(res, 400, 'INVALID_REQUEST');
    next();
  });
  const auth = new AuthenticationService(db);
  const az = new AuthorizationService(db);
  async function permitted(token: string, identity: SessionIdentity, permissions: readonly string[]): Promise<boolean> {
    for (const permission of permissions) {
      const result = await az.authorize(token, identity.tenantId, permission);
      if (!result || result.userId !== identity.userId || result.tenantId !== identity.tenantId) return false;
    }
    return true;
  }
  function route(path: string, permissions: readonly string[], read: Reader): void {
    router.get(path, async (req, res) => {
      const token = tokenFrom(req);
      if (!token) return fail(res, 401, 'UNAUTHENTICATED');
      const id = req.params.id;
      if (!ID.test(id) || id.trim() !== id) return fail(res, 400, 'INVALID_REQUEST');
      let tx: DatabaseClientLike | undefined;
      let destroy = false;
      let begun = false;
      try {
        const identity = await auth.validateSession(token);
        if (!identity) return fail(res, 401, 'UNAUTHENTICATED');
        if (!ID.test(identity.tenantId) || identity.tenantId.trim() !== identity.tenantId || !(await permitted(token, identity, permissions)))
          return fail(res, 403, 'FORBIDDEN');
        tx = await db.connectClient();
        destroy = true;
        if ((await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')).command !== 'BEGIN')
          throw new Error('Read transaction not acknowledged');
        begun = true;
        await tx.query("SET LOCAL statement_timeout = '5s'");
        await tx.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
        const data = await read(tx, identity.tenantId, id);
        const payload = JSON.stringify({data});
        const oversized = Buffer.byteLength(payload, 'utf8') > 2 * 1024 * 1024;
        if ((await tx.query('COMMIT')).command !== 'COMMIT') throw new Error('Read commit not acknowledged');
        begun = false;
        destroy = false;
        tx.release();
        tx = undefined;
        // Fresh permission check before returning any business data (not a write authorization lock).
        if (!(await permitted(token, identity, permissions))) return fail(res, 403, 'FORBIDDEN');
        if (data === null) return fail(res, 404, 'NOT_FOUND');
        if (oversized) return fail(res, 422, 'RESULT_TOO_LARGE');
        res.type('application/json').send(payload);
      } catch {
        if (tx && begun) { try { await tx.query('ROLLBACK'); } catch { /* destroy client */ } }
        return fail(res, 503, 'BUSINESS_READ_UNAVAILABLE');
      } finally { if (tx) tx.release(destroy); }
    });
  }
  route('/materials/lots/:id', ['materials.read'], (tx,t,id) => new PostgresMaterialRepository(tx).getMaterialLotById(t,id));
  route('/materials/lots/:id/inspections', ['materials.read','quality.read'], async (tx,t,id) => {
    if (!(await new PostgresMaterialRepository(tx).getMaterialLotById(t,id))) return null;
    return new MaterialQualityService(db).listInspectionsForMaterialLot(t,id,tx);
  });
  route('/batches/:id/inspections', ['batches.read','quality.read'], async (tx,t,id) => {
    if (!(await new PostgresTraceabilityRepository(tx).getBatchById(t,id))) return null;
    return new PostgresQualityRepository(tx).listInspectionsForBatch(t,id);
  });
  route('/traceability/backward/:id', ['traceability.read','materials.read','batches.read'], async (tx,t,id) => {
    if (!(await new PostgresTraceabilityRepository(tx).getBatchById(t,id))) return null;
    return new TraceabilityQueryService(tx).getBackwardTraceability(t,id);
  });
  // Forward trace contains distribution records, so require the additional permission explicitly.
  route('/traceability/forward/:id', ['traceability.read','materials.read','batches.read','distributions.read'], async (tx,t,id) => {
    if (!(await new PostgresMaterialRepository(tx).getMaterialLotById(t,id))) return null;
    return new TraceabilityQueryService(tx).getForwardTraceability(t,id);
  });
  return router;
}
