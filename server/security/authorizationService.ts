import type { Queryable } from '../database/pool';
import { ACTIVE_SESSION_SQL, type SessionIdentity } from './authenticationService';
import { digestSessionToken } from './authSecrets';

interface AuthorizedRow { user_id: string; tenant_id: string; expires_at: string }
const PERMISSION = /^[a-z][a-z0-9_]{0,31}\.[a-z][a-z0-9_]{0,31}$/u;

/** Internal, read-only decision. Never trust identity or permission supplied by a browser.
 * Route code must select the required permission itself. This is a point-in-time
 * check, NOT a transactional authorization guard for future business writes.
 * Database failures propagate; callers must not treat them as authorization.
 */
export class AuthorizationService {
  constructor(private readonly db: Queryable) {}

  async authorize(token: unknown, tenantId: unknown, permission: unknown): Promise<SessionIdentity | null> {
    const digest = digestSessionToken(token);
    if (!digest || typeof tenantId !== 'string' || tenantId.length < 1 || tenantId.length > 256
        || tenantId.trim() !== tenantId || typeof permission !== 'string' || permission.length > 65
        || !PERMISSION.test(permission)) return null;
    const result = await this.db.query<AuthorizedRow>(`
      SELECT live.user_id, live.tenant_id, live.expires_at
      FROM (${ACTIVE_SESSION_SQL}) AS live
      WHERE live.tenant_id = $2 AND EXISTS (
        SELECT 1 FROM tenant_membership_roles mr
        JOIN authz_role_permissions rp ON rp.role_key = mr.role_key
        WHERE mr.tenant_id = live.tenant_id AND mr.user_id = live.user_id
          AND rp.permission_key = $3
      )`, [digest, tenantId, permission]);
    if (result.rows.length !== 1) return null;
    const row = result.rows[0];
    return { userId: row.user_id, tenantId: row.tenant_id, expiresAt: row.expires_at };
  }
}
