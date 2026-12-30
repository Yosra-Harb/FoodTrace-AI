import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { Queryable } from '../database/pool';
import { AuthenticationService, type LoginSession } from './authenticationService';

// Initial pilot limits, not a claim of production capacity. Count admissions, not just failures.
export const LOGIN_LIMITS = Object.freeze({ global: 60, source: 20, account: 5 });
const EMAIL = /^[^\s@]+@[^\s@]+$/u;

export class LoginRateLimitedError extends Error {
  constructor() { super('Authentication temporarily unavailable'); this.name = 'LoginRateLimitedError'; }
}

// Caller must derive the IP from a trusted transport/proxy configuration, never a request body.
// Normalize mapped IPv4 and group IPv6 by /64 to limit address rotation.
export function normalizeLoginSource(source: unknown): string {
  if (typeof source !== 'string' || source.length > 64 || source.includes('%')) throw new Error('Invalid trusted login source');
  const family = isIP(source);
  if (family === 4) return `ipv4:${source}`;
  if (family !== 6) throw new Error('Invalid trusted login source');
  const canonical = new URL(`http://[${source}]/`).hostname.slice(1, -1);
  const halves = canonical.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = (halves.length === 2 ? [...left, ...Array(8-left.length-right.length).fill('0'), ...right] : left)
    .map(x => parseInt(x,16));
  if (groups.length !== 8 || groups.some(x => !Number.isInteger(x) || x < 0 || x > 65535)) throw new Error('Invalid trusted login source');
  if (groups.slice(0,5).every(x => x === 0) && groups[5] === 65535) {
    return `ipv4:${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `ipv6:${groups.slice(0,4).map(x => x.toString(16).padStart(4,'0')).join(':')}/64`;
}

function canonicalAccount(email: unknown): string {
  if (typeof email !== 'string' || email.length > 254) return 'invalid';
  const value = email.trim().toLowerCase();
  return value.length <= 254 && EMAIL.test(value) ? `email:${value}` : 'invalid';
}

// Each writable CTE targets a distinct PK scope. RETURNING gates the next scope.
// A denied attempt never extends its own window. Concurrent requests serialize at global first.
const reserveSql = `WITH global_gate AS (
  INSERT INTO auth_login_limits AS l (scope,key_digest,window_start,attempt_count)
  VALUES ('global',repeat('0',64),statement_timestamp(),1)
  ON CONFLICT (scope,key_digest) DO UPDATE SET
    window_start = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '1 minute' THEN EXCLUDED.window_start ELSE l.window_start END,
    attempt_count = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '1 minute' THEN 1 ELSE l.attempt_count+1 END
  WHERE l.window_start <= EXCLUDED.window_start - INTERVAL '1 minute' OR l.attempt_count < 60
  RETURNING 1
), source_gate AS (
  INSERT INTO auth_login_limits AS l (scope,key_digest,window_start,attempt_count)
  SELECT 'source',$1,statement_timestamp(),1 FROM global_gate WHERE true
  ON CONFLICT (scope,key_digest) DO UPDATE SET
    window_start = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '5 minutes' THEN EXCLUDED.window_start ELSE l.window_start END,
    attempt_count = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '5 minutes' THEN 1 ELSE l.attempt_count+1 END
  WHERE l.window_start <= EXCLUDED.window_start - INTERVAL '5 minutes' OR l.attempt_count < 20
  RETURNING 1
), account_gate AS (
  INSERT INTO auth_login_limits AS l (scope,key_digest,window_start,attempt_count)
  SELECT 'account',$2,statement_timestamp(),1 FROM source_gate WHERE true
  ON CONFLICT (scope,key_digest) DO UPDATE SET
    window_start = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '15 minutes' THEN EXCLUDED.window_start ELSE l.window_start END,
    attempt_count = CASE WHEN l.window_start <= EXCLUDED.window_start - INTERVAL '15 minutes' THEN 1 ELSE l.attempt_count+1 END
  WHERE l.window_start <= EXCLUDED.window_start - INTERVAL '15 minutes' OR l.attempt_count < 5
  RETURNING 1
) SELECT EXISTS(SELECT 1 FROM account_gate) AS admitted`;

export class PersistentLoginThrottle {
  private readonly key: Buffer;
  constructor(private readonly db: Queryable, key: Buffer) {
    // Deployment must provide one cryptographically random stable key shared by all instances.
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Login throttle key must be 32 bytes');
    this.key = Buffer.from(key);
  }
  async reserve(email: unknown, trustedSource: unknown): Promise<boolean> {
    const source = normalizeLoginSource(trustedSource);
    const digest = (scope: string, value: string) => createHmac('sha256',this.key).update(scope+'\0'+value,'utf8').digest('hex');
    const result = await this.db.query<{admitted: boolean}>(reserveSql,[digest('source',source),digest('account',canonicalAccount(email))]);
    // Never fall back to local counters or retry an uncertain write.
    if (result.rows.length !== 1 || typeof result.rows[0].admitted !== 'boolean') throw new Error('Login admission unavailable');
    return result.rows[0].admitted;
  }
  // Maintenance only, bounded batch. No active window can be pruned by this operation.
  async pruneExpired(): Promise<number> {
    const result = await this.db.query(`WITH expired AS (
      SELECT scope,key_digest FROM auth_login_limits
      WHERE window_start < statement_timestamp() - INTERVAL '24 hours'
      ORDER BY window_start,scope,key_digest LIMIT 1000 FOR UPDATE SKIP LOCKED
    ) DELETE FROM auth_login_limits l USING expired e
      WHERE l.scope=e.scope AND l.key_digest=e.key_digest
        AND l.window_start < statement_timestamp() - INTERVAL '24 hours'`);
    return result.rowCount ?? 0;
  }
}

// Only this facade may be used by the future public login endpoint. The lower-level
// AuthenticationService.login remains internal, preserving its existing contract/tests.
export class GuardedAuthenticationService {
  private readonly auth: AuthenticationService;
  private readonly throttle: PersistentLoginThrottle;
  constructor(db: Queryable, key: Buffer) {
    this.auth = new AuthenticationService(db);
    this.throttle = new PersistentLoginThrottle(db,key);
  }
  async login(email: unknown,password: unknown,tenantId: unknown,trustedSource: unknown): Promise<LoginSession | null> {
    if (!await this.throttle.reserve(email,trustedSource)) throw new LoginRateLimitedError();
    return this.auth.login(email,password,tenantId);
  }
}
