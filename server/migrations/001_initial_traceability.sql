-- FoodTrace AI — Initial PostgreSQL Foundation Migration (G3-A)
-- Establishes tenant-scoped tables: tenants, products, batches, distributions.
-- Enforces composite (tenant_id, id) foreign keys so cross-tenant relationships
-- are rejected by PostgreSQL at the constraint layer, and stores exact canonical
-- decimal contracts alongside NUMERIC(18,6) and BIGINT atomic tick values.

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY CHECK (btrim(id) <> ''),
  slug TEXT NOT NULL UNIQUE CHECK (btrim(slug) <> ''),
  name_ar TEXT NOT NULL CHECK (btrim(name_ar) <> ''),
  name_en TEXT NOT NULL CHECK (btrim(name_en) <> ''),
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_code TEXT,
  name_ar TEXT NOT NULL CHECK (btrim(name_ar) <> ''),
  name_en TEXT NOT NULL CHECK (btrim(name_en) <> ''),
  category TEXT NOT NULL CHECK (btrim(category) <> ''),
  manufacturer TEXT NOT NULL CHECK (btrim(manufacturer) <> ''),
  country_of_origin TEXT NOT NULL CHECK (btrim(country_of_origin) <> ''),
  description TEXT NOT NULL DEFAULT '',
  net_weight NUMERIC(18, 6) NOT NULL CHECK (net_weight > 0),
  net_weight_unit TEXT NOT NULL CHECK (net_weight_unit IN ('mg', 'g', 'kg', 'ml', 'l')),
  storage_instructions TEXT NOT NULL DEFAULT '',
  data_source TEXT NOT NULL CHECK (btrim(data_source) <> ''),
  last_verified_date DATE,
  status TEXT NOT NULL CHECK (status IN ('active', 'draft', 'archived', 'needs_review')),
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_products_tenant_product_code
  ON products (tenant_id, lower(product_code))
  WHERE product_code IS NOT NULL AND btrim(product_code) <> '';

CREATE INDEX IF NOT EXISTS idx_products_tenant_lifecycle
  ON products (tenant_id, lifecycle_state);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  batch_number TEXT NOT NULL CHECK (btrim(batch_number) <> ''),
  product_id TEXT NOT NULL,
  production_date DATE NOT NULL,
  expiration_date DATE,
  quantity_produced NUMERIC(18, 6) NOT NULL
    CHECK (quantity_produced > 0 AND quantity_produced <= 100000000),
  quantity_produced_raw TEXT NOT NULL CHECK (btrim(quantity_produced_raw) <> ''),
  quantity_produced_canonical TEXT NOT NULL CHECK (btrim(quantity_produced_canonical) <> ''),
  quantity_produced_scale SMALLINT NOT NULL
    CHECK (quantity_produced_scale >= 0 AND quantity_produced_scale <= 6),
  quantity_produced_atomic BIGINT NOT NULL CHECK (quantity_produced_atomic > 0),
  unit TEXT NOT NULL CHECK (unit IN ('mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons')),
  production_location TEXT NOT NULL CHECK (btrim(production_location) <> ''),
  quality_status TEXT NOT NULL
    CHECK (quality_status IN ('pending_review', 'passed', 'conditional', 'failed', 'missing_data')),
  inspection_notes TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT uq_batches_tenant_batch_number UNIQUE (tenant_id, batch_number),
  CONSTRAINT fk_batches_tenant_product
    FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_batches_date_sequence
    CHECK (expiration_date IS NULL OR expiration_date >= production_date),
  CONSTRAINT chk_batches_count_unit_scale
    CHECK (unit NOT IN ('units', 'cartons') OR quantity_produced_scale = 0)
);

CREATE INDEX IF NOT EXISTS idx_batches_tenant_product
  ON batches (tenant_id, product_id);

CREATE TABLE IF NOT EXISTS distributions (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  batch_id TEXT NOT NULL,
  destination TEXT NOT NULL CHECK (btrim(destination) <> ''),
  quantity_distributed NUMERIC(18, 6) NOT NULL
    CHECK (quantity_distributed > 0 AND quantity_distributed <= 100000000),
  quantity_distributed_raw TEXT NOT NULL CHECK (btrim(quantity_distributed_raw) <> ''),
  quantity_distributed_canonical TEXT NOT NULL CHECK (btrim(quantity_distributed_canonical) <> ''),
  quantity_distributed_scale SMALLINT NOT NULL
    CHECK (quantity_distributed_scale >= 0 AND quantity_distributed_scale <= 6),
  quantity_distributed_atomic BIGINT NOT NULL CHECK (quantity_distributed_atomic > 0),
  unit TEXT NOT NULL CHECK (unit IN ('mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons')),
  dispatch_date DATE NOT NULL,
  notes TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'voided', 'superseded')),
  superseded_by_distribution_id TEXT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  correction_reason TEXT,
  corrected_at TIMESTAMPTZ,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_distributions_tenant_batch
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES batches(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_distributions_tenant_superseding
    FOREIGN KEY (tenant_id, superseded_by_distribution_id)
    REFERENCES distributions(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_distributions_count_unit_scale
    CHECK (unit NOT IN ('units', 'cartons') OR quantity_distributed_scale = 0)
);

CREATE INDEX IF NOT EXISTS idx_distributions_tenant_batch
  ON distributions (tenant_id, batch_id);
