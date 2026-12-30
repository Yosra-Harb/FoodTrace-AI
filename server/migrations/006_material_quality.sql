-- FoodTrace AI — Raw Material Quality Inspection & Evidence History Migration (V28)
-- Stores tenant-scoped incoming raw material lot inspection evidence, documented internal
-- inspection requirements, computed quality status, and full re-inspection history without
-- modifying migrations 001-005.

CREATE TABLE IF NOT EXISTS material_lot_inspections (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  material_lot_id TEXT NOT NULL,
  material_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  inspection_date DATE NOT NULL,
  reviewer_label TEXT NOT NULL CHECK (char_length(btrim(reviewer_label)) >= 2),
  actor_status TEXT NOT NULL DEFAULT 'local_unverified'
    CHECK (actor_status IN ('local_unverified')),
  source_provenance TEXT NOT NULL CHECK (char_length(btrim(source_provenance)) >= 3),
  verification_state TEXT NOT NULL
    CHECK (verification_state IN ('user_recorded', 'missing_evidence', 'pending_professional_review')),
  is_official_regulatory_standard BOOLEAN NOT NULL DEFAULT FALSE
    CHECK (is_official_regulatory_standard = FALSE),
  documented_requirements JSONB NOT NULL
    CHECK (
      jsonb_typeof(documented_requirements) = 'array'
      AND jsonb_array_length(documented_requirements) >= 1
    ),
  visual_and_physical_check TEXT NOT NULL
    CHECK (visual_and_physical_check IN ('pass', 'fail', 'not_checked', 'na')),
  packaging_and_seal_check TEXT NOT NULL
    CHECK (packaging_and_seal_check IN ('pass', 'fail', 'not_checked', 'na')),
  storage_and_temperature_check TEXT NOT NULL
    CHECK (storage_and_temperature_check IN ('pass', 'fail', 'not_checked', 'na')),
  documentation_and_coa_check TEXT NOT NULL
    CHECK (documentation_and_coa_check IN ('pass', 'fail', 'not_checked', 'na')),
  traceability_label_check TEXT NOT NULL
    CHECK (traceability_label_check IN ('pass', 'fail', 'not_checked', 'na')),
  evidence_summary TEXT NOT NULL CHECK (char_length(btrim(evidence_summary)) >= 3),
  notes TEXT NOT NULL DEFAULT '',
  computed_quality_status TEXT NOT NULL
    CHECK (computed_quality_status IN ('pending_review', 'passed', 'conditional', 'failed', 'missing_data')),
  reinspection_of_inspection_id TEXT,
  corrective_resolution_evidence TEXT,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_material_lot_inspections_tenant_lot
    FOREIGN KEY (tenant_id, material_lot_id)
    REFERENCES material_lots(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_material_lot_inspections_tenant_material
    FOREIGN KEY (tenant_id, material_id)
    REFERENCES raw_materials(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_material_lot_inspections_tenant_supplier
    FOREIGN KEY (tenant_id, supplier_id)
    REFERENCES suppliers(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_material_lot_inspections_tenant_reinspection
    FOREIGN KEY (tenant_id, reinspection_of_inspection_id)
    REFERENCES material_lot_inspections(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_material_lot_inspections_no_self_reinspection
    CHECK (reinspection_of_inspection_id IS NULL OR reinspection_of_inspection_id <> id),
  CONSTRAINT chk_material_lot_inspections_reinspection_evidence
    CHECK (
      reinspection_of_inspection_id IS NULL
      OR (
        corrective_resolution_evidence IS NOT NULL
        AND char_length(btrim(corrective_resolution_evidence)) >= 5
      )
    )
);

CREATE INDEX IF NOT EXISTS idx_material_lot_inspections_lot
  ON material_lot_inspections (tenant_id, material_lot_id, inspection_date ASC, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_material_lot_inspections_reinspection
  ON material_lot_inspections (tenant_id, reinspection_of_inspection_id)
  WHERE reinspection_of_inspection_id IS NOT NULL;

ALTER TABLE audit_events
  DROP CONSTRAINT IF EXISTS audit_events_entity_type_check;

ALTER TABLE audit_events
  ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN (
    'product',
    'batch',
    'distribution',
    'inspection',
    'corrective_action',
    'standard',
    'storage_instruction',
    'settings',
    'database',
    'material_lot',
    'material_inspection'
  ));
