-- FoodTrace AI — G3 Final Closure Migration (V33: FT-102, FT-103, FT-104, FT-105)
-- Preserves migrations 001-006 untouched and adds:
--   1. Persisted consumption occurrence timestamps, explicit timezone policy, and
--      approval inspection provenance on `batch_material_consumptions` (NULL preserved
--      for legacy historical records; never backfilled or fabricated).
--   2. Distribution mode (`operational` vs `historical_documentation`), verified
--      quality clearance state, and tenant-scoped `approval_inspection_id` FK on
--      `distributions`.

ALTER TABLE batch_material_consumptions
  ADD COLUMN IF NOT EXISTS consumption_occurred_at TIMESTAMPTZ NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS consumption_timezone TEXT NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS approval_inspection_id TEXT NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS approval_recorded_at TIMESTAMPTZ NULL DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_consumptions_tenant_approval_inspection'
      AND conrelid = 'batch_material_consumptions'::regclass
  ) THEN
    ALTER TABLE batch_material_consumptions
      ADD CONSTRAINT fk_consumptions_tenant_approval_inspection
      FOREIGN KEY (tenant_id, approval_inspection_id)
      REFERENCES material_lot_inspections(tenant_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_consumptions_chronology_after_approval'
      AND conrelid = 'batch_material_consumptions'::regclass
  ) THEN
    ALTER TABLE batch_material_consumptions
      ADD CONSTRAINT chk_consumptions_chronology_after_approval
      CHECK (
        consumption_occurred_at IS NULL
        OR approval_recorded_at IS NULL
        OR consumption_occurred_at >= approval_recorded_at
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_consumptions_timezone_non_empty'
      AND conrelid = 'batch_material_consumptions'::regclass
  ) THEN
    ALTER TABLE batch_material_consumptions
      ADD CONSTRAINT chk_consumptions_timezone_non_empty
      CHECK (
        consumption_timezone IS NULL
        OR btrim(consumption_timezone) <> ''
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_consumptions_tenant_approval_inspection
  ON batch_material_consumptions (tenant_id, approval_inspection_id)
  WHERE approval_inspection_id IS NOT NULL;

ALTER TABLE distributions
  ADD COLUMN IF NOT EXISTS distribution_mode TEXT NOT NULL DEFAULT 'operational',
  ADD COLUMN IF NOT EXISTS quality_clearance_status TEXT NOT NULL DEFAULT 'unapproved_historical_risk_review',
  ADD COLUMN IF NOT EXISTS approval_inspection_id TEXT NULL DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_distributions_distribution_mode'
      AND conrelid = 'distributions'::regclass
  ) THEN
    ALTER TABLE distributions
      ADD CONSTRAINT chk_distributions_distribution_mode
      CHECK (distribution_mode IN ('operational', 'historical_documentation'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_distributions_quality_clearance_status'
      AND conrelid = 'distributions'::regclass
  ) THEN
    ALTER TABLE distributions
      ADD CONSTRAINT chk_distributions_quality_clearance_status
      CHECK (quality_clearance_status IN ('verified_approved', 'unapproved_historical_risk_review'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_distributions_tenant_approval_inspection'
      AND conrelid = 'distributions'::regclass
  ) THEN
    ALTER TABLE distributions
      ADD CONSTRAINT fk_distributions_tenant_approval_inspection
      FOREIGN KEY (tenant_id, approval_inspection_id)
      REFERENCES quality_inspections(tenant_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_distributions_approval_reference_consistent'
      AND conrelid = 'distributions'::regclass
  ) THEN
    ALTER TABLE distributions
      ADD CONSTRAINT chk_distributions_approval_reference_consistent
      CHECK (
        quality_clearance_status = 'unapproved_historical_risk_review'
        OR approval_inspection_id IS NOT NULL
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_distributions_tenant_clearance
  ON distributions (tenant_id, distribution_mode, quality_clearance_status);
