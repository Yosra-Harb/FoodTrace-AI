-- FoodTrace AI — Product Evidence Metadata Migration (G3-D.3A V27)
-- Explicitly distinguishes unknown/unrecorded ingredients, declared allergens,
-- and nutritional profiles from explicitly empty or allergen-free declarations
-- while preserving existing product records conservatively as 'unknown'.

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS ingredients_evidence_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (ingredients_evidence_status IN ('unknown', 'explicitly_empty', 'recorded')),
  ADD COLUMN IF NOT EXISTS allergens_evidence_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (allergens_evidence_status IN ('unknown', 'declared_none', 'declared_present')),
  ADD COLUMN IF NOT EXISTS nutrition_evidence_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (nutrition_evidence_status IN ('unknown', 'recorded'));
