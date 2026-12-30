-- G4-A.2.1: credential and tenant-scoped session storage. No grants or routes.
CREATE TABLE user_password_credentials (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE RESTRICT,
  password_hash TEXT NOT NULL CHECK (
    password_hash ~ '^scrypt-v1[$][0-9a-f]{32}[$][0-9a-f]{128}$'
  ),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE auth_sessions (
  token_digest TEXT PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user_password_credentials(user_id) ON DELETE RESTRICT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + INTERVAL '12 hours'),
  CHECK (revoked_at IS NULL OR revoked_at >= issued_at)
);
CREATE INDEX idx_auth_sessions_user ON auth_sessions (user_id, tenant_id);
CREATE INDEX idx_auth_sessions_expiry ON auth_sessions (expires_at);
-- Storage constraints alone do not authorize a session. Login, state checks,
-- revocation, rate limits, cookie security and credential rotation follow.
