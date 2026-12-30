-- FoodTrace AI — Raw Material & Traceability Foundation Migration (G3-D.3B)
-- Establishes tenant-scoped tables for suppliers, raw materials, incoming material lots,
-- and batch material consumption relationships with exact decimal and timestamp compliance.

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name_ar TEXT NOT NULL CHECK (btrim(name_ar) <> ''),
  name_en TEXT NOT NULL CHECK (btrim(name_en) <> ''),
  contact_info TEXT,
  address TEXT,
  country TEXT NOT NULL CHECK (btrim(country) <> ''),
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_suppliers_tenant_lifecycle
  ON suppliers (tenant_id, lifecycle_state);

CREATE TABLE IF NOT EXISTS raw_materials (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  supplier_id TEXT NOT NULL,
  name_ar TEXT NOT NULL CHECK (btrim(name_ar) <> ''),
  name_en TEXT NOT NULL CHECK (btrim(name_en) <> ''),
  category TEXT NOT NULL CHECK (btrim(category) <> ''),
  unit TEXT NOT NULL CHECK (unit IN ('mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons')),
  storage_conditions TEXT NOT NULL DEFAULT '',
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_raw_materials_tenant_supplier
    FOREIGN KEY (tenant_id, supplier_id)
    REFERENCES suppliers(tenant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_raw_materials_tenant_supplier
  ON raw_materials (tenant_id, supplier_id);

CREATE TABLE IF NOT EXISTS material_lots (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  material_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  lot_number TEXT NOT NULL CHECK (btrim(lot_number) <> ''),
  receipt_date DATE NOT NULL,
  expiration_date DATE,
  quantity_received NUMERIC(18, 6) NOT NULL
    CHECK (quantity_received > 0 AND quantity_received <= 100000000),
  quantity_received_raw TEXT NOT NULL CHECK (btrim(quantity_received_raw) <> ''),
  quantity_received_canonical TEXT NOT NULL CHECK (btrim(quantity_received_canonical) <> ''),
  quantity_received_scale SMALLINT NOT NULL
    CHECK (quantity_received_scale >= 0 AND quantity_received_scale <= 6),
  quantity_received_atomic BIGINT NOT NULL CHECK (quantity_received_atomic > 0),
  quantity_remaining NUMERIC(18, 6) NOT NULL
    CHECK (quantity_remaining >= 0 AND quantity_remaining <= 100000000),
  quantity_remaining_raw TEXT NOT NULL CHECK (btrim(quantity_remaining_raw) <> ''),
  quantity_remaining_canonical TEXT NOT NULL CHECK (btrim(quantity_remaining_canonical) <> ''),
  quantity_remaining_scale SMALLINT NOT NULL
    CHECK (quantity_remaining_scale >= 0 AND quantity_remaining_scale <= 6),
  quantity_remaining_atomic BIGINT NOT NULL CHECK (quantity_remaining_atomic >= 0),
  unit TEXT NOT NULL CHECK (unit IN ('mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons')),
  storage_location TEXT NOT NULL CHECK (btrim(storage_location) <> ''),
  quality_status TEXT NOT NULL
    CHECK (quality_status IN ('pending_review', 'passed', 'conditional', 'failed', 'missing_data')),
  notes TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'archived', 'depleted')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT uq_material_lots_tenant_lot_number UNIQUE (tenant_id, lot_number),
  CONSTRAINT fk_material_lots_tenant_material
    FOREIGN KEY (tenant_id, material_id)
    REFERENCES raw_materials(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_material_lots_tenant_supplier
    FOREIGN KEY (tenant_id, supplier_id)
    REFERENCES suppliers(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_material_lots_date_sequence
    CHECK (expiration_date IS NULL OR expiration_date >= receipt_date),
  CONSTRAINT chk_material_lots_remaining_le_received
    CHECK (quantity_remaining <= quantity_received)
);

CREATE INDEX IF NOT EXISTS idx_material_lots_tenant_material
  ON material_lots (tenant_id, material_id);

CREATE INDEX IF NOT EXISTS idx_material_lots_tenant_supplier
  ON material_lots (tenant_id, supplier_id);

CREATE TABLE IF NOT EXISTS batch_material_consumptions (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  batch_id TEXT NOT NULL,
  material_lot_id TEXT NOT NULL,
  quantity_consumed NUMERIC(18, 6) NOT NULL
    CHECK (quantity_consumed > 0 AND quantity_consumed <= 100000000),
  quantity_consumed_raw TEXT NOT NULL CHECK (btrim(quantity_consumed_raw) <> ''),
  quantity_consumed_canonical TEXT NOT NULL CHECK (btrim(quantity_consumed_canonical) <> ''),
  quantity_consumed_scale SMALLINT NOT NULL
    CHECK (quantity_consumed_scale >= 0 AND quantity_consumed_scale <= 6),
  quantity_consumed_atomic BIGINT NOT NULL CHECK (quantity_consumed_atomic > 0),
  unit TEXT NOT NULL CHECK (unit IN ('mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons')),
  consumption_date DATE NOT NULL,
  notes TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'voided')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_consumptions_tenant_batch
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES batches(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_consumptions_tenant_lot
    FOREIGN KEY (tenant_id, material_lot_id)
    REFERENCES material_lots(tenant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_consumptions_tenant_batch
  ON batch_material_consumptions (tenant_id, batch_id);

CREATE INDEX IF NOT EXISTS idx_consumptions_tenant_lot
  ON batch_material_consumptions (tenant_id, material_lot_id);
