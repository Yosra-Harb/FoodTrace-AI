import type { Queryable } from '../database/pool';
import { createSessionSecret, digestSessionToken, verifyPassword } from './authSecrets';

// No HTTP endpoint is exposed by this module. Identity is not authorization.
const DUMMY_HASH = `scrypt-v1$${'0'.repeat(32)}$${'0'.repeat(128)}`;
const EMAIL = /^[^\s@]+@[^\s@]+$/u;
const MAX_PARALLEL_LOGIN = 2;
let activeLoginChecks = 0;

export class AuthenticationBusyError extends Error {
  constructor() { super('Authentication temporarily unavailable'); this.name = 'AuthenticationBusyError'; }
}

export interface SessionIdentity {
  readonly userId: string;
  readonly tenantId: string;
  readonly expiresAt: string;
}
export interface LoginSession extends SessionIdentity {
  readonly token: string;
}
interface SessionRow { user_id: string; tenant_id: string; expires_at: string }
interface CandidateRow { user_id: string; password_hash: string; credential_version: string;
  user_epoch: string; membership_epoch: string; tenant_epoch: string; credential_epoch: string }

function identity(row: SessionRow): SessionIdentity {
  return { userId: row.user_id, tenantId: row.tenant_id, expiresAt: row.expires_at };
}

// Shared, parameterized live-session predicate for authentication and authorization.
export const ACTIVE_SESSION_SQL = `
      SELECT s.user_id, s.tenant_id, s.expires_at::text AS expires_at
      FROM auth_sessions s JOIN app_users u ON u.id = s.user_id
      JOIN user_password_credentials c ON c.user_id = s.user_id
      JOIN tenant_memberships m ON m.user_id = s.user_id AND m.tenant_id = s.tenant_id
      JOIN tenants t ON t.id = s.tenant_id
      WHERE s.token_digest = $1 AND s.revoked_at IS NULL
        AND s.issued_at <= statement_timestamp() AND s.expires_at > statement_timestamp()
        AND c.changed_at <= s.issued_at AND u.account_state = 'active'
        AND s.user_epoch = u.auth_epoch AND s.membership_epoch = m.auth_epoch
        AND s.tenant_epoch = t.auth_epoch AND s.credential_epoch = c.auth_epoch
        AND m.membership_state = 'active' AND t.lifecycle_state = 'active'`;

export class AuthenticationService {
  constructor(private readonly db: Queryable) {}

  async login(email: unknown, password: unknown, tenantId: unknown): Promise<LoginSession | null> {
    if (typeof email !== 'string' || email.length > 254 || typeof tenantId !== 'string'
      || !tenantId.length || tenantId.length > 256 || tenantId.trim() !== tenantId
      || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024) return null;
    const canonicalEmail = email.trim().toLowerCase();
    if (!EMAIL.test(canonicalEmail) || canonicalEmail.length > 254) return null;
    // Bounded per-process KDF concurrency; persistent rate limiting belongs at the HTTP boundary.
    if (activeLoginChecks >= MAX_PARALLEL_LOGIN) throw new AuthenticationBusyError();
    activeLoginChecks++;
    try {
      const candidate = await this.db.query<CandidateRow>(`
        SELECT u.id AS user_id, c.password_hash, c.changed_at::text AS credential_version,
          u.auth_epoch::text AS user_epoch, m.auth_epoch::text AS membership_epoch,
          t.auth_epoch::text AS tenant_epoch, c.auth_epoch::text AS credential_epoch
        FROM app_users u JOIN user_password_credentials c ON c.user_id = u.id
        JOIN tenant_memberships m ON m.user_id = u.id
        JOIN tenants t ON t.id = m.tenant_id
        WHERE u.email = $1 AND m.tenant_id = $2 AND u.account_state = 'active'
          AND m.membership_state = 'active' AND t.lifecycle_state = 'active'`, [canonicalEmail, tenantId]);
      const row = candidate.rows.length === 1 ? candidate.rows[0] : undefined;
      const matches = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
      if (!row || !matches) return null;
      const secret = createSessionSecret();
      // Recheck and lock all eligibility rows after the expensive KDF. Never issue on stale credentials.
      // Database clock only; no JavaScript wall-clock fallback. Single atomic insert, no retries.
      const result = await this.db.query<SessionRow>(`
        WITH eligible AS MATERIALIZED (
          SELECT u.id AS user_id, m.tenant_id, c.changed_at,
            u.auth_epoch AS user_epoch, m.auth_epoch AS membership_epoch,
            t.auth_epoch AS tenant_epoch, c.auth_epoch AS credential_epoch
          FROM app_users u JOIN user_password_credentials c ON c.user_id = u.id
          JOIN tenant_memberships m ON m.user_id = u.id JOIN tenants t ON t.id = m.tenant_id
          WHERE u.id = $1 AND u.email = $2 AND m.tenant_id = $3
            AND c.password_hash = $4 AND c.changed_at = $5::timestamptz
            AND u.auth_epoch = $7::bigint AND m.auth_epoch = $8::bigint
            AND t.auth_epoch = $9::bigint AND c.auth_epoch = $10::bigint
            AND u.account_state = 'active' AND m.membership_state = 'active' AND t.lifecycle_state = 'active'
          FOR UPDATE OF u, c, m, t
        ), timed AS MATERIALIZED (
          SELECT *, clock_timestamp() AS issued FROM eligible
        )
        INSERT INTO auth_sessions (token_digest, tenant_id, user_id, issued_at, expires_at,
          user_epoch, membership_epoch, tenant_epoch, credential_epoch)
        SELECT $6, tenant_id, user_id, issued, issued + INTERVAL '8 hours',
          user_epoch, membership_epoch, tenant_epoch, credential_epoch
        FROM timed WHERE changed_at <= issued
        RETURNING user_id, tenant_id, expires_at::text AS expires_at`,
        [row.user_id, canonicalEmail, tenantId, row.password_hash, row.credential_version, secret.digest,
         row.user_epoch, row.membership_epoch, row.tenant_epoch, row.credential_epoch]);
      if (result.rows.length !== 1) return null;
      return { ...identity(result.rows[0]), token: secret.token };
    } finally { activeLoginChecks--; }
  }

  async validateSession(token: unknown): Promise<SessionIdentity | null> {
    const digest = digestSessionToken(token);
    if (!digest) return null;
    const result = await this.db.query<SessionRow>(ACTIVE_SESSION_SQL, [digest]);
    return result.rows.length === 1 ? identity(result.rows[0]) : null;
  }

  async revokeSession(token: unknown): Promise<void> {
    const digest = digestSessionToken(token);
    if (!digest) return;
    // Idempotent. Does not reveal whether the token existed.
    await this.db.query(`UPDATE auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at)
      WHERE token_digest = $1 AND revoked_at IS NULL`, [digest]);
  }
}
