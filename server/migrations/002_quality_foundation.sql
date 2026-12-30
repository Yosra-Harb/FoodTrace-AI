-- FoodTrace AI — Quality Database Foundation Migration (G3-C.1)
-- Introduces tenant-scoped tables:
--   standards, standard_requirements, quality_inspections, corrective_actions, audit_events
-- Enforces composite (tenant_id, ...) foreign keys, batch/product consistency on inspections,
-- same-tenant and entity consistency on corrective action reinspection references,
-- lifecycle/closure/correction metadata, and strict DATE vs TIMESTAMPTZ separation.
-- Does not alter 001_initial_traceability.sql or invent authenticated actors.

-- Allow quality_inspections to enforce (tenant_id, batch_id, product_id) integrity
-- natively via a composite foreign key against batches.
ALTER TABLE batches
  ADD CONSTRAINT uq_batches_tenant_id_product UNIQUE (tenant_id, id, product_id);

CREATE TABLE IF NOT EXISTS standards (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (btrim(title) <> ''),
  issuing_organization TEXT NOT NULL
    CHECK (issuing_organization IN ('PSI', 'Codex', 'FAO', 'WHO', 'Manufacturer', 'Other')),
  reference_number TEXT NOT NULL CHECK (btrim(reference_number) <> ''),
  category TEXT NOT NULL
    CHECK (category IN ('olive_oil', 'dairy', 'juices', 'canned_food', 'grains_legumes', 'bakery', 'agricultural', 'other')),
  source_url TEXT NOT NULL DEFAULT ''
    CHECK (source_url = '' OR source_url ~* '^https?://'),
  publication_date DATE,
  verification_status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (verification_status IN ('verified', 'pending_review', 'unverified')),
  notes TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  archived_at TIMESTAMPTZ,
  archive_reason TEXT,
  correction_history JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(correction_history) = 'array'),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_standards_tenant_lifecycle
  ON standards (tenant_id, lifecycle_state);

CREATE INDEX IF NOT EXISTS idx_standards_tenant_category
  ON standards (tenant_id, category);

CREATE TABLE IF NOT EXISTS standard_requirements (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  standard_id TEXT NOT NULL CHECK (btrim(standard_id) <> ''),
  title_ar TEXT NOT NULL CHECK (btrim(title_ar) <> ''),
  title_en TEXT NOT NULL DEFAULT '',
  requirement TEXT NOT NULL CHECK (btrim(requirement) <> ''),
  is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, standard_id, id),
  CONSTRAINT fk_standard_requirements_tenant_standard
    FOREIGN KEY (tenant_id, standard_id)
    REFERENCES standards(tenant_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS quality_inspections (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  batch_id TEXT,
  product_id TEXT NOT NULL CHECK (btrim(product_id) <> ''),
  standard_reference_id TEXT,
  inspection_date DATE NOT NULL,
  inspector_name TEXT NOT NULL CHECK (btrim(inspector_name) <> ''),
  hygiene_check TEXT NOT NULL CHECK (hygiene_check IN ('pass', 'fail', 'not_checked', 'na')),
  packaging_check TEXT NOT NULL CHECK (packaging_check IN ('pass', 'fail', 'not_checked', 'na')),
  storage_observation TEXT NOT NULL CHECK (storage_observation IN ('pass', 'fail', 'not_checked', 'na')),
  label_completeness TEXT NOT NULL CHECK (label_completeness IN ('pass', 'fail', 'not_checked', 'na')),
  traceability_completeness TEXT NOT NULL CHECK (traceability_completeness IN ('pass', 'fail', 'not_checked', 'na')),
  lab_test_summary TEXT NOT NULL DEFAULT '',
  overall_status TEXT NOT NULL
    CHECK (overall_status IN ('pending_review', 'passed', 'conditional', 'failed', 'missing_data')),
  verification_state TEXT NOT NULL
    CHECK (verification_state IN ('user_recorded', 'missing_evidence', 'verified_reference', 'pending_professional_review')),
  notes TEXT NOT NULL DEFAULT '',
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'voided', 'superseded')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  superseded_by_inspection_id TEXT,
  correction_reason TEXT,
  corrected_at TIMESTAMPTZ,
  correction_history JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(correction_history) = 'array'),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_quality_inspections_tenant_product
    FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_quality_inspections_tenant_batch_product
    FOREIGN KEY (tenant_id, batch_id, product_id)
    REFERENCES batches(tenant_id, id, product_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_quality_inspections_tenant_standard
    FOREIGN KEY (tenant_id, standard_reference_id)
    REFERENCES standards(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_quality_inspections_tenant_superseding
    FOREIGN KEY (tenant_id, superseded_by_inspection_id)
    REFERENCES quality_inspections(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_quality_inspections_no_self_supersede
    CHECK (superseded_by_inspection_id IS NULL OR superseded_by_inspection_id <> id),
  CONSTRAINT chk_quality_inspections_lifecycle_links
    CHECK (
      (lifecycle_state = 'voided' AND voided_at IS NOT NULL AND superseded_by_inspection_id IS NULL)
      OR (lifecycle_state = 'superseded' AND superseded_by_inspection_id IS NOT NULL AND voided_at IS NULL)
      OR (lifecycle_state = 'active' AND voided_at IS NULL AND superseded_by_inspection_id IS NULL)
    ),
  CONSTRAINT chk_quality_inspections_verified_ref_has_standard
    CHECK (verification_state <> 'verified_reference' OR standard_reference_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_quality_inspections_tenant_batch
  ON quality_inspections (tenant_id, batch_id, inspection_date DESC);

CREATE INDEX IF NOT EXISTS idx_quality_inspections_tenant_product
  ON quality_inspections (tenant_id, product_id);

CREATE INDEX IF NOT EXISTS idx_quality_inspections_tenant_standard
  ON quality_inspections (tenant_id, standard_reference_id);

CREATE INDEX IF NOT EXISTS idx_quality_inspections_tenant_lifecycle
  ON quality_inspections (tenant_id, lifecycle_state);

CREATE TABLE IF NOT EXISTS corrective_actions (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  inspection_id TEXT NOT NULL CHECK (btrim(inspection_id) <> ''),
  description TEXT NOT NULL CHECK (btrim(description) <> ''),
  owner TEXT NOT NULL CHECK (btrim(owner) <> ''),
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'closed')),
  notes TEXT,
  closure_evidence TEXT,
  closed_at TIMESTAMPTZ,
  closed_by TEXT,
  verified_reinspection_id TEXT,
  resolution_reference TEXT,
  correction_reason TEXT,
  corrected_at TIMESTAMPTZ,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_corrective_actions_tenant_inspection
    FOREIGN KEY (tenant_id, inspection_id)
    REFERENCES quality_inspections(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_corrective_actions_tenant_reinspection
    FOREIGN KEY (tenant_id, verified_reinspection_id)
    REFERENCES quality_inspections(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_corrective_actions_no_self_reinspection
    CHECK (verified_reinspection_id IS NULL OR verified_reinspection_id <> inspection_id),
  CONSTRAINT chk_corrective_actions_closure_fields
    CHECK (
      status <> 'closed'
      OR (
        closure_evidence IS NOT NULL
        AND btrim(closure_evidence) <> ''
        AND closed_at IS NOT NULL
        AND closed_by IS NOT NULL
        AND btrim(closed_by) <> ''
      )
    )
);

CREATE OR REPLACE FUNCTION validate_corrective_action_reinspection()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_product_id TEXT;
  parent_batch_id TEXT;
  parent_inspection_date DATE;
  reins_product_id TEXT;
  reins_batch_id TEXT;
  reins_inspection_date DATE;
  reins_lifecycle_state TEXT;
  reins_overall_status TEXT;
BEGIN
  IF NEW.verified_reinspection_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT product_id, batch_id, inspection_date
    INTO parent_product_id, parent_batch_id, parent_inspection_date
    FROM quality_inspections
   WHERE tenant_id = NEW.tenant_id AND id = NEW.inspection_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent quality inspection "%" not found for tenant "%".', NEW.inspection_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;

  SELECT product_id, batch_id, inspection_date, lifecycle_state, overall_status
    INTO reins_product_id, reins_batch_id, reins_inspection_date, reins_lifecycle_state, reins_overall_status
    FROM quality_inspections
   WHERE tenant_id = NEW.tenant_id AND id = NEW.verified_reinspection_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verified reinspection "%" not found for tenant "%".', NEW.verified_reinspection_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;

  IF reins_product_id <> parent_product_id THEN
    RAISE EXCEPTION 'Verified reinspection "%" product does not match parent inspection "%" product.',
      NEW.verified_reinspection_id, NEW.inspection_id
      USING ERRCODE = '23514';
  END IF;

  IF reins_batch_id IS DISTINCT FROM parent_batch_id THEN
    RAISE EXCEPTION 'Verified reinspection "%" batch does not match parent inspection "%" batch.',
      NEW.verified_reinspection_id, NEW.inspection_id
      USING ERRCODE = '23514';
  END IF;

  IF reins_lifecycle_state <> 'active' OR reins_overall_status <> 'passed' THEN
    RAISE EXCEPTION 'Verified reinspection "%" must be active and passed (got lifecycle_state=%, overall_status=%).',
      NEW.verified_reinspection_id, reins_lifecycle_state, reins_overall_status
      USING ERRCODE = '23514';
  END IF;

  IF reins_inspection_date < parent_inspection_date THEN
    RAISE EXCEPTION 'Verified reinspection "%" date (%) cannot precede parent inspection date (%).',
      NEW.verified_reinspection_id, reins_inspection_date, parent_inspection_date
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_validate_corrective_action_reinspection
  BEFORE INSERT OR UPDATE OF tenant_id, inspection_id, verified_reinspection_id
  ON corrective_actions
  FOR EACH ROW
  EXECUTE FUNCTION validate_corrective_action_reinspection();

CREATE INDEX IF NOT EXISTS idx_corrective_actions_tenant_inspection
  ON corrective_actions (tenant_id, inspection_id);

CREATE INDEX IF NOT EXISTS idx_corrective_actions_tenant_status
  ON corrective_actions (tenant_id, status);

CREATE INDEX IF NOT EXISTS idx_corrective_actions_tenant_reinspection
  ON corrective_actions (tenant_id, verified_reinspection_id)
  WHERE verified_reinspection_id IS NOT NULL;

-- Structured for future append-only application access (no update/lifecycle mutation columns).
-- Note: Database-level row immutability triggers/permissions are not yet applied in this migration.
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entity_type TEXT NOT NULL
    CHECK (entity_type IN (
      'product',
      'batch',
      'distribution',
      'inspection',
      'corrective_action',
      'standard',
      'storage_instruction',
      'settings',
      'database'
    )),
  entity_id TEXT NOT NULL CHECK (btrim(entity_id) <> ''),
  operation_type TEXT NOT NULL
    CHECK (operation_type IN (
      'create',
      'correct',
      'archive',
      'restore',
      'void',
      'supersede',
      'ca_update',
      'settings_update',
      'demo_load',
      'demo_clear',
      'backup_import',
      'reset_blocked',
      'recovery_reset',
      'recovery_replace'
    )),
  actor_status TEXT NOT NULL DEFAULT 'local_unverified'
    CHECK (actor_status IN ('local_unverified')),
  actor_label TEXT NOT NULL CHECK (btrim(actor_label) <> ''),
  reason TEXT,
  changes JSONB
    CHECK (changes IS NULL OR jsonb_typeof(changes) = 'array'),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_entity
  ON audit_events (tenant_id, entity_type, entity_id, occurred_at ASC);

CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_occurred
  ON audit_events (tenant_id, occurred_at DESC);
