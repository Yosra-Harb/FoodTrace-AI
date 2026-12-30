-- G4-A3.1: global role templates, explicit tenant membership assignments.
-- No implicit grants, no client-facing grant API, no change to existing memberships.
CREATE TABLE authz_roles (
  role_key TEXT PRIMARY KEY CHECK (role_key ~ '^[a-z][a-z0-9_]{0,63}$')
);
CREATE TABLE authz_permissions (
  permission_key TEXT PRIMARY KEY CHECK (permission_key ~ '^[a-z][a-z0-9_]{0,31}[.][a-z][a-z0-9_]{0,31}$')
);
CREATE TABLE authz_role_permissions (
  role_key TEXT NOT NULL REFERENCES authz_roles(role_key) ON DELETE RESTRICT,
  permission_key TEXT NOT NULL REFERENCES authz_permissions(permission_key) ON DELETE RESTRICT,
  PRIMARY KEY (role_key, permission_key)
);
CREATE TABLE tenant_membership_roles (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_key TEXT NOT NULL REFERENCES authz_roles(role_key) ON DELETE RESTRICT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, user_id, role_key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT
);
CREATE INDEX idx_membership_roles_role ON tenant_membership_roles (role_key);

INSERT INTO authz_roles (role_key) VALUES
  ('factory_admin'),
  ('quality_officer'),
  ('production_operator'),
  ('inventory_officer'),
  ('catalog_manager'),
  ('auditor');
INSERT INTO authz_permissions (permission_key) VALUES
  ('audit.read'),
  ('batches.manage'),
  ('batches.read'),
  ('distributions.correct'),
  ('distributions.read'),
  ('distributions.record'),
  ('materials.consume'),
  ('materials.inspect'),
  ('materials.manage'),
  ('materials.read'),
  ('memberships.manage'),
  ('products.manage'),
  ('products.read'),
  ('quality.correct'),
  ('quality.inspect'),
  ('quality.read'),
  ('traceability.read');
INSERT INTO authz_role_permissions (role_key, permission_key) VALUES
  ('factory_admin', 'memberships.manage'),
  ('factory_admin', 'products.read'),
  ('factory_admin', 'batches.read'),
  ('factory_admin', 'quality.read'),
  ('factory_admin', 'materials.read'),
  ('factory_admin', 'distributions.read'),
  ('factory_admin', 'traceability.read'),
  ('factory_admin', 'audit.read'),
  ('quality_officer', 'products.read'),
  ('quality_officer', 'batches.read'),
  ('quality_officer', 'quality.read'),
  ('quality_officer', 'quality.inspect'),
  ('quality_officer', 'quality.correct'),
  ('quality_officer', 'materials.read'),
  ('quality_officer', 'materials.inspect'),
  ('quality_officer', 'traceability.read'),
  ('production_operator', 'products.read'),
  ('production_operator', 'batches.read'),
  ('production_operator', 'batches.manage'),
  ('production_operator', 'materials.read'),
  ('production_operator', 'materials.consume'),
  ('production_operator', 'quality.read'),
  ('inventory_officer', 'products.read'),
  ('inventory_officer', 'batches.read'),
  ('inventory_officer', 'materials.read'),
  ('inventory_officer', 'materials.manage'),
  ('inventory_officer', 'distributions.read'),
  ('inventory_officer', 'distributions.record'),
  ('inventory_officer', 'distributions.correct'),
  ('inventory_officer', 'quality.read'),
  ('catalog_manager', 'products.read'),
  ('catalog_manager', 'products.manage'),
  ('auditor', 'products.read'),
  ('auditor', 'batches.read'),
  ('auditor', 'quality.read'),
  ('auditor', 'materials.read'),
  ('auditor', 'distributions.read'),
  ('auditor', 'traceability.read'),
  ('auditor', 'audit.read');
-- No assignments are created by this migration. Catalogue writes are trusted maintenance only.
