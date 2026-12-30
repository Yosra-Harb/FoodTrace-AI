-- FoodTrace AI — Product Details & Nutrition Migration (G3-D.3A)
-- Adds tenant-scoped tables for product ingredients, declared allergens,
-- nutritional profiles, quality reference links, and image references.

CREATE TABLE IF NOT EXISTS product_ingredients (
  id TEXT NOT NULL CHECK (btrim(id) <> ''),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL,
  name_ar TEXT NOT NULL CHECK (btrim(name_ar) <> ''),
  name_en TEXT NOT NULL CHECK (btrim(name_en) <> ''),
  percentage NUMERIC(5, 2) CHECK (percentage IS NULL OR (percentage >= 0 AND percentage <= 100)),
  origin TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT fk_product_ingredients_tenant_product
    FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_product_ingredients_tenant_product
  ON product_ingredients (tenant_id, product_id);

CREATE TABLE IF NOT EXISTS product_allergens (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL,
  allergen_name TEXT NOT NULL CHECK (btrim(allergen_name) <> ''),
  PRIMARY KEY (tenant_id, product_id, allergen_name),
  CONSTRAINT fk_product_allergens_tenant_product
    FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS product_nutritional_profiles (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('100g', '100ml')),
  energy_kcal NUMERIC(10, 2),
  energy_kj NUMERIC(10, 2),
  protein_g NUMERIC(10, 2),
  carbohydrates_g NUMERIC(10, 2),
  total_fat_g NUMERIC(10, 2),
  saturated_fat_g NUMERIC(10, 2),
  sugar_g NUMERIC(10, 2),
  dietary_fiber_g NUMERIC(10, 2),
  sodium_mg NUMERIC(10, 2),
  verified_density_g_per_ml NUMERIC(6, 3) CHECK (verified_density_g_per_ml IS NULL OR (verified_density_g_per_ml > 0 AND verified_density_g_per_ml <= 5)),
  PRIMARY KEY (tenant_id, product_id),
  CONSTRAINT fk_product_nutritional_tenant_product
    FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id)
    ON DELETE CASCADE
);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS quality_reference_id TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD CONSTRAINT fk_products_tenant_quality_standard
    FOREIGN KEY (tenant_id, quality_reference_id)
    REFERENCES standards(tenant_id, id)
    ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_tenant_quality_ref
  ON products (tenant_id, quality_reference_id);
