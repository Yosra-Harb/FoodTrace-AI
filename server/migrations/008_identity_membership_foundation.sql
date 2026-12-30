-- G4-A.1: identity and tenant membership foundation only.
-- No authentication, credentials, sessions, role grants or API exposure yet.
CREATE TABLE app_users (
  id TEXT PRIMARY KEY CHECK (id = btrim(id) AND id <> ''),
  email TEXT NOT NULL UNIQUE CHECK (
    email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254
    AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
  ),
  display_name TEXT NOT NULL CHECK (btrim(display_name) <> ''),
  account_state TEXT NOT NULL DEFAULT 'disabled'
    CHECK (account_state IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE tenant_memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  membership_state TEXT NOT NULL DEFAULT 'suspended'
    CHECK (membership_state IN ('active', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX idx_tenant_memberships_user ON tenant_memberships (user_id, tenant_id);

-- A membership is not an authorization grant. G4-A.2/A.3 must explicitly
-- enforce current user, membership and tenant states plus permissions.
