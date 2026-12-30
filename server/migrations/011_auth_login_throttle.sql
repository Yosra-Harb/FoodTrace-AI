-- G4-A2.4: persistent admission limits; no user lockout or public endpoints.
-- Scope keys are HMAC digests (global uses a fixed sentinel). No plaintext identities.
CREATE TABLE auth_login_limits (
  scope TEXT NOT NULL CHECK (scope IN ('global', 'source', 'account')),
  key_digest TEXT NOT NULL CHECK (key_digest ~ '^[0-9a-f]{64}$'),
  window_start TIMESTAMPTZ NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count BETWEEN 1 AND 60),
  PRIMARY KEY (scope, key_digest),
  CHECK (scope <> 'global' OR key_digest = repeat('0', 64)),
  CHECK (scope <> 'source' OR attempt_count <= 20),
  CHECK (scope <> 'account' OR attempt_count <= 5)
);
CREATE INDEX idx_auth_login_limits_window ON auth_login_limits (window_start);
