import { z } from 'zod';
import {
  BatchQualityStatusSchema,
  BatchUnitSchema,
  DateOnlySchema,
  IngredientSchema,
  NutrientProfileSchema,
  ProductCategorySchema,
  ProductSchema,
  ProductStatusSchema,
  WeightUnitSchema,
} from '../../src/domain/validation';
import { isSafeAssetPathOrUrl } from '../../src/utils/security';
import type {
  BatchQualityStatus,
  BatchUnit,
  Ingredient,
  NutrientProfile,
  Product,
  ProductCategory,
  ProductStatus,
  WeightUnit,
} from '../../src/types';
import {
  classifyDatabaseError,
  type DatabaseConnection,
  type Queryable,
} from '../database/pool';
import {
  resolveWriteBoundary,
  runManagedQualityTransaction,
  type QualityTransactionContext,
} from './qualityRepository';
import {
  assertBatchCreationQualityStatus,
  BatchDistributionIntegrityError,
  BatchTransactionService,
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  mapBatchSqlRow,
  mapDistributionSqlRow,
  QualityStateProtectionError,
  TraceabilityIdentifierSchema,
  UncertainCommitOutcomeError,
  type CorrectDistributionInput,
  type CorrectDistributionResult,
  type CreateDistributionInput,
  type DistributionMode,
  type DistributionQualityClearanceStatus,
  type PersistedBatchRecord,
  type PersistedDistributionRecord,
  type RecordDistributionResult,
} from '../services/batchTransactionService';
import { prepareQuantityForPostgres } from '../services/decimalValidationService';
import {
  toOptionalDateOnlyString,
  toTimestamptzIsoString,
} from '../utils/postgresDate';

export {
  BatchDistributionIntegrityError,
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  QualityStateProtectionError,
  UncertainCommitOutcomeError,
  type CorrectDistributionInput,
  type CorrectDistributionResult,
  type CreateDistributionInput,
  type DistributionMode,
  type DistributionQualityClearanceStatus,
  type PersistedBatchRecord,
  type PersistedDistributionRecord,
  type RecordDistributionResult,
};

export type ProductIngredientsEvidenceStatus = 'unknown' | 'explicitly_empty' | 'recorded';
export type ProductAllergensEvidenceStatus = 'unknown' | 'declared_none' | 'declared_present';
export type ProductNutritionEvidenceStatus = 'unknown' | 'recorded';

export interface TenantRecord {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  lifecycleState: 'active' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTenantInput {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
}

export interface CreateProductInput {
  id: string;
  tenantId: string;
  productCode?: string | null;
  nameAr: string;
  nameEn: string;
  category: ProductCategory;
  manufacturer: string;
  countryOfOrigin: string;
  description?: string;
  ingredients?: Ingredient[];
  declaredAllergens?: string[];
  netWeight: string | number;
  netWeightUnit: WeightUnit;
  storageInstructions?: string;
  nutrition?: NutrientProfile;
  qualityReferenceId?: string | null;
  dataSource: string;
  lastVerifiedDate?: string | null;
  imageUrl?: string | null;
  status?: ProductStatus;
}

export interface PersistedProductRecord extends Product {
  tenantId: string;
  ingredientsEvidenceStatus: ProductIngredientsEvidenceStatus;
  allergensEvidenceStatus: ProductAllergensEvidenceStatus;
  nutritionEvidenceStatus: ProductNutritionEvidenceStatus;
  recordedIngredients: Ingredient[] | null;
  recordedAllergens: string[] | null;
  recordedNutrition: NutrientProfile | null;
  isConfirmedAllergenFree: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBatchInput {
  id: string;
  tenantId: string;
  batchNumber: string;
  productId: string;
  productionDate: string;
  expirationDate: string | null;
  quantityProduced: string | number;
  unit: BatchUnit;
  productionLocation: string;
  /**
   * FT-045: New batches must initialize as `pending_review`.
   * Passing `passed` or any other non-pending status is rejected.
   */
  qualityStatus?: BatchQualityStatus;
  inspectionNotes?: string | null;
}

const CreateTenantSchema = z.object({
  id: TraceabilityIdentifierSchema,
  slug: z.string().trim().min(2).max(64).regex(/^[a-z0-9-]+$/),
  nameAr: z.string().trim().min(2),
  nameEn: z.string().trim().min(2),
});

function countDecimalPlacesFromNumber(value: number): number {
  const str = value.toString();
  const match = /^-?\d+(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(str);
  if (!match) return Number.POSITIVE_INFINITY;
  const fracDigits = match[1] ?? '';
  const exp = match[2] ? Number.parseInt(match[2], 10) : 0;
  const trimmedFrac = fracDigits.replace(/0+$/, '');
  const shift = trimmedFrac.length - exp;
  return shift > 0 ? shift : 0;
}

function assertPostgresNumericPrecision(
  value: number | null | undefined,
  maxScale: number,
  fieldPath: (string | number)[],
  ctx: z.RefinementCtx,
  label: string
): void {
  if (value === null || value === undefined) {
    return;
  }
  if (!Number.isFinite(value)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} must be a finite number.`,
      path: fieldPath,
    });
    return;
  }
  if (countDecimalPlacesFromNumber(value) > maxScale) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} (${value}) exceeds supported PostgreSQL NUMERIC scale (${maxScale} decimal places) and would suffer silent rounding.`,
      path: fieldPath,
    });
  }
}

const PersistedIngredientInputSchema = IngredientSchema.extend({
  id: TraceabilityIdentifierSchema,
  nameEn: z.string().trim().min(1, 'Ingredient English name is required'),
});

const CreateProductSchema = z
  .object({
    id: TraceabilityIdentifierSchema,
    tenantId: TraceabilityIdentifierSchema,
    productCode: z.string().trim().max(64).nullable().optional(),
    nameAr: z.string().trim().min(2),
    nameEn: z.string().trim().min(2),
    category: ProductCategorySchema,
    manufacturer: z.string().trim().min(2),
    countryOfOrigin: z.string().trim().min(2),
    description: z.string().trim().optional(),
    netWeightUnit: WeightUnitSchema,
    storageInstructions: z.string().trim().optional(),
    dataSource: z.string().trim().min(2),
    lastVerifiedDate: DateOnlySchema.nullable().optional(),
    status: ProductStatusSchema.optional(),
    ingredients: z.array(PersistedIngredientInputSchema).optional(),
    declaredAllergens: z.array(z.string().trim().min(1)).optional(),
    nutrition: NutrientProfileSchema.optional(),
    qualityReferenceId: TraceabilityIdentifierSchema.nullable().optional(),
    imageUrl: z
      .string()
      .refine((val) => isSafeAssetPathOrUrl(val), {
        message: 'Product image URL or asset path is invalid or unsafe.',
      })
      .nullable()
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.ingredients) {
      const seenIngIds = new Set<string>();
      let totalPercentageHundredths = 0;

      data.ingredients.forEach((ing, idx) => {
        const key = ing.id.toLowerCase();
        if (seenIngIds.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate ingredient ID "${ing.id}" within product.`,
            path: ['ingredients', idx, 'id'],
          });
        }
        seenIngIds.add(key);

        if (ing.percentage !== null && ing.percentage !== undefined) {
          assertPostgresNumericPrecision(
            ing.percentage,
            2,
            ['ingredients', idx, 'percentage'],
            ctx,
            'Ingredient percentage'
          );
          if (countDecimalPlacesFromNumber(ing.percentage) <= 2) {
            totalPercentageHundredths += Math.round(ing.percentage * 100);
          }
        }
      });

      if (totalPercentageHundredths > 10000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Total ingredient percentages cannot exceed 100%.',
          path: ['ingredients'],
        });
      }
    }

    if (data.nutrition) {
      const n = data.nutrition;
      assertPostgresNumericPrecision(n.energyKcal, 2, ['nutrition', 'energyKcal'], ctx, 'energyKcal');
      assertPostgresNumericPrecision(n.energyKj, 2, ['nutrition', 'energyKj'], ctx, 'energyKj');
      assertPostgresNumericPrecision(n.proteinG, 2, ['nutrition', 'proteinG'], ctx, 'proteinG');
      assertPostgresNumericPrecision(
        n.carbohydratesG,
        2,
        ['nutrition', 'carbohydratesG'],
        ctx,
        'carbohydratesG'
      );
      assertPostgresNumericPrecision(n.totalFatG, 2, ['nutrition', 'totalFatG'], ctx, 'totalFatG');
      assertPostgresNumericPrecision(
        n.saturatedFatG,
        2,
        ['nutrition', 'saturatedFatG'],
        ctx,
        'saturatedFatG'
      );
      assertPostgresNumericPrecision(n.sugarG, 2, ['nutrition', 'sugarG'], ctx, 'sugarG');
      assertPostgresNumericPrecision(
        n.dietaryFiberG,
        2,
        ['nutrition', 'dietaryFiberG'],
        ctx,
        'dietaryFiberG'
      );
      assertPostgresNumericPrecision(n.sodiumMg, 2, ['nutrition', 'sodiumMg'], ctx, 'sodiumMg');
      assertPostgresNumericPrecision(
        n.verifiedDensityGPerMl,
        3,
        ['nutrition', 'verifiedDensityGPerMl'],
        ctx,
        'verifiedDensityGPerMl'
      );
    }
  });

const CreateBatchSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  batchNumber: TraceabilityIdentifierSchema,
  productId: TraceabilityIdentifierSchema,
  productionDate: DateOnlySchema,
  expirationDate: DateOnlySchema.nullable(),
  unit: BatchUnitSchema,
  productionLocation: z.string().trim().min(2),
  qualityStatus: BatchQualityStatusSchema.optional(),
  inspectionNotes: z.string().nullable().optional(),
});

interface ProductSqlRow {
  id: string;
  tenant_id: string;
  product_code: string | null;
  name_ar: string;
  name_en: string;
  category: ProductCategory;
  manufacturer: string;
  country_of_origin: string;
  description: string;
  net_weight: string;
  net_weight_unit: WeightUnit;
  storage_instructions: string;
  data_source: string;
  last_verified_date: string | Date | null;
  status: ProductStatus;
  lifecycle_state: 'active' | 'archived';
  quality_reference_id: string | null;
  image_url: string | null;
  ingredients_evidence_status?: ProductIngredientsEvidenceStatus;
  allergens_evidence_status?: ProductAllergensEvidenceStatus;
  nutrition_evidence_status?: ProductNutritionEvidenceStatus;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ProductIngredientSqlRow {
  id: string;
  name_ar: string;
  name_en: string;
  percentage: string | null;
  origin: string | null;
  display_order: number;
}

interface ProductNutritionSqlRow {
  basis: '100g' | '100ml';
  energy_kcal: string | null;
  energy_kj: string | null;
  protein_g: string | null;
  carbohydrates_g: string | null;
  total_fat_g: string | null;
  saturated_fat_g: string | null;
  sugar_g: string | null;
  dietary_fiber_g: string | null;
  sodium_mg: string | null;
  verified_density_g_per_ml: string | null;
}

function buildAllNullNutritionProfile(unit: WeightUnit): NutrientProfile {
  return {
    basis: unit === 'ml' || unit === 'l' ? '100ml' : '100g',
    energyKcal: null,
    energyKj: null,
    proteinG: null,
    carbohydratesG: null,
    totalFatG: null,
    saturatedFatG: null,
    sugarG: null,
    dietaryFiberG: null,
    sodiumMg: null,
    verifiedDensityGPerMl: null,
  };
}

function mapProductNutritionSqlRow(nutRow: ProductNutritionSqlRow): NutrientProfile {
  return {
    basis: nutRow.basis,
    energyKcal: nutRow.energy_kcal !== null ? Number(nutRow.energy_kcal) : null,
    energyKj: nutRow.energy_kj !== null ? Number(nutRow.energy_kj) : null,
    proteinG: nutRow.protein_g !== null ? Number(nutRow.protein_g) : null,
    carbohydratesG: nutRow.carbohydrates_g !== null ? Number(nutRow.carbohydrates_g) : null,
    totalFatG: nutRow.total_fat_g !== null ? Number(nutRow.total_fat_g) : null,
    saturatedFatG: nutRow.saturated_fat_g !== null ? Number(nutRow.saturated_fat_g) : null,
    sugarG: nutRow.sugar_g !== null ? Number(nutRow.sugar_g) : null,
    dietaryFiberG: nutRow.dietary_fiber_g !== null ? Number(nutRow.dietary_fiber_g) : null,
    sodiumMg: nutRow.sodium_mg !== null ? Number(nutRow.sodium_mg) : null,
    verifiedDensityGPerMl:
      nutRow.verified_density_g_per_ml !== null
        ? Number(nutRow.verified_density_g_per_ml)
        : null,
  };
}

function parseNullablePostgresNumberEqual(
  expected: number | null | undefined,
  actual: number | null | undefined,
  fieldLabel: string
): void {
  const normExpected = expected === undefined ? null : expected;
  const normActual = actual === undefined ? null : actual;
  if (normExpected === null && normActual === null) return;
  if (normExpected === null || normActual === null || normExpected !== normActual) {
    throw new ConfirmedTransactionFailureError(
      `PostgreSQL returned mismatched nutritional field "${fieldLabel}": expected ${String(
        normExpected
      )}, got ${String(normActual)}.`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }
}

function mapAndValidatePersistedProduct(
  row: ProductSqlRow,
  ingRows: ProductIngredientSqlRow[],
  allergenRows: Array<{ allergen_name: string }>,
  nutRow: ProductNutritionSqlRow | undefined
): PersistedProductRecord {
  const createdAt = toTimestamptzIsoString(row.created_at, 'products.created_at');
  const updatedAt = toTimestamptzIsoString(row.updated_at, 'products.updated_at');
  const lastVerifiedDate = toOptionalDateOnlyString(row.last_verified_date, 'last_verified_date');
  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new ConfirmedTransactionFailureError(
      `Invalid product revision "${String(row.revision)}" returned from PostgreSQL.`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }

  const ingredients: Ingredient[] = ingRows.map((r) => ({
    id: r.id,
    nameAr: r.name_ar,
    nameEn: r.name_en,
    percentage: r.percentage !== null ? Number(r.percentage) : null,
    origin: r.origin ?? undefined,
  }));

  const declaredAllergens = allergenRows.map((r) => r.allergen_name);
  const mappedNutrition = nutRow ? mapProductNutritionSqlRow(nutRow) : null;

  let ingredientsEvidenceStatus: ProductIngredientsEvidenceStatus;
  if (row.ingredients_evidence_status === undefined) {
    ingredientsEvidenceStatus = ingredients.length > 0 ? 'recorded' : 'unknown';
  } else {
    if (
      row.ingredients_evidence_status !== 'unknown' &&
      row.ingredients_evidence_status !== 'explicitly_empty' &&
      row.ingredients_evidence_status !== 'recorded'
    ) {
      throw new ConfirmedTransactionFailureError(
        `Invalid ingredients_evidence_status "${String(row.ingredients_evidence_status)}" on product "${row.id}".`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (
      (row.ingredients_evidence_status === 'unknown' ||
        row.ingredients_evidence_status === 'explicitly_empty') &&
      ingredients.length > 0
    ) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": ingredients_evidence_status="${row.ingredients_evidence_status}" cannot coexist with ${ingredients.length} persisted ingredient row(s).`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (row.ingredients_evidence_status === 'recorded' && ingredients.length === 0) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": ingredients_evidence_status="recorded" requires at least 1 persisted ingredient row.`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    ingredientsEvidenceStatus = row.ingredients_evidence_status;
  }

  let allergensEvidenceStatus: ProductAllergensEvidenceStatus;
  if (row.allergens_evidence_status === undefined) {
    allergensEvidenceStatus = declaredAllergens.length > 0 ? 'declared_present' : 'unknown';
  } else {
    if (
      row.allergens_evidence_status !== 'unknown' &&
      row.allergens_evidence_status !== 'declared_none' &&
      row.allergens_evidence_status !== 'declared_present'
    ) {
      throw new ConfirmedTransactionFailureError(
        `Invalid allergens_evidence_status "${String(row.allergens_evidence_status)}" on product "${row.id}".`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (
      (row.allergens_evidence_status === 'unknown' ||
        row.allergens_evidence_status === 'declared_none') &&
      declaredAllergens.length > 0
    ) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": allergens_evidence_status="${row.allergens_evidence_status}" cannot coexist with ${declaredAllergens.length} persisted allergen row(s).`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (
      row.allergens_evidence_status === 'declared_present' &&
      declaredAllergens.length === 0
    ) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": allergens_evidence_status="declared_present" requires at least 1 persisted allergen row.`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    allergensEvidenceStatus = row.allergens_evidence_status;
  }

  let nutritionEvidenceStatus: ProductNutritionEvidenceStatus;
  if (row.nutrition_evidence_status === undefined) {
    nutritionEvidenceStatus = mappedNutrition ? 'recorded' : 'unknown';
  } else {
    if (
      row.nutrition_evidence_status !== 'unknown' &&
      row.nutrition_evidence_status !== 'recorded'
    ) {
      throw new ConfirmedTransactionFailureError(
        `Invalid nutrition_evidence_status "${String(row.nutrition_evidence_status)}" on product "${row.id}".`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (row.nutrition_evidence_status === 'unknown' && mappedNutrition !== null) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": nutrition_evidence_status="unknown" cannot coexist with a persisted nutritional profile row.`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    if (row.nutrition_evidence_status === 'recorded' && mappedNutrition === null) {
      throw new ConfirmedTransactionFailureError(
        `Contradictory product state on "${row.id}": nutrition_evidence_status="recorded" requires a persisted nutritional profile row.`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    nutritionEvidenceStatus = row.nutrition_evidence_status;
  }

  const product: PersistedProductRecord = {
    id: row.id,
    tenantId: row.tenant_id,
    ...(row.product_code !== null && row.product_code !== undefined
      ? { productCode: row.product_code }
      : {}),
    nameAr: row.name_ar,
    nameEn: row.name_en,
    category: row.category,
    manufacturer: row.manufacturer,
    countryOfOrigin: row.country_of_origin,
    description: row.description,
    ingredients,
    declaredAllergens,
    netWeight: Number(row.net_weight),
    netWeightUnit: row.net_weight_unit,
    storageInstructions: row.storage_instructions,
    nutrition: mappedNutrition ?? buildAllNullNutritionProfile(row.net_weight_unit),
    qualityReferenceId: row.quality_reference_id ?? null,
    dataSource: row.data_source,
    lastVerifiedDate,
    imageUrl: row.image_url ?? null,
    status: row.status,
    lifecycleState: row.lifecycle_state,
    ingredientsEvidenceStatus,
    allergensEvidenceStatus,
    nutritionEvidenceStatus,
    recordedIngredients: ingredientsEvidenceStatus === 'unknown' ? null : ingredients,
    recordedAllergens: allergensEvidenceStatus === 'unknown' ? null : declaredAllergens,
    recordedNutrition: nutritionEvidenceStatus === 'unknown' ? null : mappedNutrition,
    isConfirmedAllergenFree:
      allergensEvidenceStatus === 'declared_none' && declaredAllergens.length === 0,
    revision,
    createdAt,
    updatedAt,
  };

  const schemaCheck = ProductSchema.safeParse(product);
  if (!schemaCheck.success) {
    throw new ConfirmedTransactionFailureError(
      `Persisted product "${row.id}" failed post-insert ProductSchema verification: ${
        schemaCheck.error.issues[0]?.message ?? 'invalid schema'
      }`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }

  return product;
}

function hasTransactionalClientSupport(
  db: Queryable | DatabaseConnection
): db is DatabaseConnection {
  return (
    'connectClient' in db &&
    typeof (db as Partial<DatabaseConnection>).connectClient === 'function'
  );
}

export class PostgresTraceabilityRepository {
  private readonly db: Queryable | DatabaseConnection;

  constructor(db: Queryable | DatabaseConnection) {
    this.db = db;
  }

  private getExecutor(client?: Queryable): Queryable {
    return client ?? this.db;
  }

  async createTenant(input: CreateTenantInput): Promise<TenantRecord> {
    const parsed = CreateTenantSchema.parse(input);
    const res = await this.db.query<{
      id: string;
      slug: string;
      name_ar: string;
      name_en: string;
      lifecycle_state: 'active' | 'archived';
      revision: string;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `INSERT INTO tenants (id, slug, name_ar, name_en)
       VALUES ($1, $2, $3, $4)
       RETURNING id, slug, name_ar, name_en, lifecycle_state, revision::text, created_at, updated_at`,
      [parsed.id, parsed.slug, parsed.nameAr, parsed.nameEn]
    );
    if (res.rows.length !== 1) {
      throw new ConfirmedTransactionFailureError(
        `Failed to create tenant "${parsed.id}": expected 1 returned row, got ${res.rows.length}.`,
        false
      );
    }
    const row = res.rows[0];
    return {
      id: row.id,
      slug: row.slug,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'tenants.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'tenants.updated_at'),
    };
  }

  async createProduct(
    input: CreateProductInput,
    txContext?: QualityTransactionContext
  ): Promise<PersistedProductRecord> {
    const boundary = resolveWriteBoundary(txContext, 'createProduct', this.db);
    const parsed = CreateProductSchema.parse(input);
    const weightCheck = prepareQuantityForPostgres(
      input.netWeight,
      parsed.netWeightUnit,
      'produced'
    );

    const ingredientsEvidenceStatus: ProductIngredientsEvidenceStatus =
      parsed.ingredients === undefined
        ? 'unknown'
        : parsed.ingredients.length === 0
          ? 'explicitly_empty'
          : 'recorded';

    const deduplicatedAllergens =
      parsed.declaredAllergens === undefined
        ? undefined
        : Array.from(new Set(parsed.declaredAllergens.map((a) => a.trim())));

    const allergensEvidenceStatus: ProductAllergensEvidenceStatus =
      deduplicatedAllergens === undefined
        ? 'unknown'
        : deduplicatedAllergens.length === 0
          ? 'declared_none'
          : 'declared_present';

    const nutritionEvidenceStatus: ProductNutritionEvidenceStatus =
      parsed.nutrition === undefined ? 'unknown' : 'recorded';

    const runWork = async (exec: Queryable): Promise<PersistedProductRecord> => {
      if (parsed.qualityReferenceId) {
        const stdCheck = await exec.query<{ id: string; category: string }>(
          'SELECT id, category FROM standards WHERE tenant_id = $1 AND id = $2 FOR SHARE',
          [parsed.tenantId, parsed.qualityReferenceId]
        );
        if (stdCheck.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Quality reference standard "${parsed.qualityReferenceId}" does not exist within tenant "${parsed.tenantId}".`
          );
        }
        if (stdCheck.rows[0].category !== parsed.category) {
          throw new QualityStateProtectionError(
            `تصنيف المواصفة القياسية لا يتطابق مع تصنيف المنتج.`,
            `Standard category "${stdCheck.rows[0].category}" does not match product category "${parsed.category}".`
          );
        }
      }

      const insRes = await exec.query<ProductSqlRow>(
        `INSERT INTO products (
           id, tenant_id, product_code, name_ar, name_en, category,
           manufacturer, country_of_origin, description,
           net_weight, net_weight_unit, storage_instructions,
           data_source, last_verified_date, status, quality_reference_id, image_url,
           ingredients_evidence_status, allergens_evidence_status, nutrition_evidence_status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
         RETURNING
           id, tenant_id, product_code, name_ar, name_en, category,
           manufacturer, country_of_origin, description,
           net_weight::text, net_weight_unit, storage_instructions,
           data_source, last_verified_date::text AS last_verified_date,
           status, lifecycle_state, quality_reference_id, image_url,
           ingredients_evidence_status, allergens_evidence_status, nutrition_evidence_status,
           revision::text, created_at, updated_at`,
        [
          parsed.id,
          parsed.tenantId,
          parsed.productCode ?? null,
          parsed.nameAr,
          parsed.nameEn,
          parsed.category,
          parsed.manufacturer,
          parsed.countryOfOrigin,
          parsed.description ?? '',
          weightCheck.contract.canonicalText,
          parsed.netWeightUnit,
          parsed.storageInstructions ?? '',
          parsed.dataSource,
          parsed.lastVerifiedDate ?? null,
          parsed.status ?? 'active',
          parsed.qualityReferenceId ?? null,
          parsed.imageUrl ?? null,
          ingredientsEvidenceStatus,
          allergensEvidenceStatus,
          nutritionEvidenceStatus,
        ]
      );

      if (insRes.rows.length !== 1) {
        throw new ConfirmedTransactionFailureError(
          `Failed to create product "${parsed.id}": expected exactly 1 confirmed inserted row, got ${insRes.rows.length}.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }
      const insertedProductRow = insRes.rows[0];

      const insertedIngredients: ProductIngredientSqlRow[] = [];
      const ingredients = parsed.ingredients ?? [];
      for (let i = 0; i < ingredients.length; i += 1) {
        const ing = ingredients[i];
        const ingRes = await exec.query<ProductIngredientSqlRow>(
          `INSERT INTO product_ingredients (id, tenant_id, product_id, name_ar, name_en, percentage, origin, display_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, name_ar, name_en, percentage::text, origin, display_order`,
          [
            ing.id,
            parsed.tenantId,
            parsed.id,
            ing.nameAr,
            ing.nameEn,
            ing.percentage ?? null,
            ing.origin ?? null,
            i,
          ]
        );
        if (ingRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert product ingredient "${ing.id}": expected 1 returned row, got ${ingRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        insertedIngredients.push(ingRes.rows[0]);
      }

      const insertedAllergens: Array<{ allergen_name: string }> = [];
      const allergens = deduplicatedAllergens ?? [];
      for (const allergen of allergens) {
        const allerRes = await exec.query<{ allergen_name: string }>(
          `INSERT INTO product_allergens (tenant_id, product_id, allergen_name)
           VALUES ($1, $2, $3)
           RETURNING allergen_name`,
          [parsed.tenantId, parsed.id, allergen]
        );
        if (allerRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert product allergen "${allergen}": expected 1 returned row, got ${allerRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        insertedAllergens.push(allerRes.rows[0]);
      }

      let insertedNutritionRow: ProductNutritionSqlRow | undefined;
      if (parsed.nutrition) {
        const nut = parsed.nutrition;
        const nutRes = await exec.query<ProductNutritionSqlRow>(
          `INSERT INTO product_nutritional_profiles (
             tenant_id, product_id, basis,
             energy_kcal, energy_kj, protein_g, carbohydrates_g,
             total_fat_g, saturated_fat_g, sugar_g, dietary_fiber_g,
             sodium_mg, verified_density_g_per_ml
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING
             basis,
             energy_kcal::text, energy_kj::text, protein_g::text, carbohydrates_g::text,
             total_fat_g::text, saturated_fat_g::text, sugar_g::text, dietary_fiber_g::text,
             sodium_mg::text, verified_density_g_per_ml::text`,
          [
            parsed.tenantId,
            parsed.id,
            nut.basis,
            nut.energyKcal ?? null,
            nut.energyKj ?? null,
            nut.proteinG ?? null,
            nut.carbohydratesG ?? null,
            nut.totalFatG ?? null,
            nut.saturatedFatG ?? null,
            nut.sugarG ?? null,
            nut.dietaryFiberG ?? null,
            nut.sodiumMg ?? null,
            nut.verifiedDensityGPerMl ?? null,
          ]
        );
        if (nutRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert nutritional profile for product "${parsed.id}": expected 1 returned row, got ${nutRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        insertedNutritionRow = nutRes.rows[0];
      }

      // Validate returned persisted data, evidence statuses, ingredient identities,
      // allergen declarations, and nutrition basis BEFORE COMMIT
      const product = mapAndValidatePersistedProduct(
        insertedProductRow,
        insertedIngredients,
        insertedAllergens,
        insertedNutritionRow
      );

      if (
        product.ingredientsEvidenceStatus !== ingredientsEvidenceStatus ||
        product.allergensEvidenceStatus !== allergensEvidenceStatus ||
        product.nutritionEvidenceStatus !== nutritionEvidenceStatus ||
        product.isConfirmedAllergenFree !== (allergensEvidenceStatus === 'declared_none')
      ) {
        throw new ConfirmedTransactionFailureError(
          `Product "${parsed.id}" returned mismatched evidence status metadata before COMMIT.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }

      parseNullablePostgresNumberEqual(
        weightCheck.numericProjection,
        product.netWeight,
        'netWeight'
      );

      if (parsed.ingredients === undefined) {
        if (product.recordedIngredients !== null || product.ingredients.length !== 0) {
          throw new ConfirmedTransactionFailureError(
            `Product "${parsed.id}" returned unexpected ingredients for unknown ingredients_evidence_status before COMMIT.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
      } else {
        if (
          product.recordedIngredients === null ||
          product.recordedIngredients.length !== ingredients.length
        ) {
          throw new ConfirmedTransactionFailureError(
            `Product "${parsed.id}" ingredient count mismatch before COMMIT: expected ${ingredients.length}, got ${
              product.recordedIngredients?.length ?? 0
            }.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        for (let i = 0; i < ingredients.length; i += 1) {
          const expectedIng = ingredients[i];
          const actualIng = product.ingredients[i];
          if (
            !actualIng ||
            actualIng.id !== expectedIng.id ||
            actualIng.nameAr !== expectedIng.nameAr.trim() ||
            actualIng.nameEn !== expectedIng.nameEn.trim() ||
            (actualIng.origin ?? null) !== (expectedIng.origin ? expectedIng.origin.trim() : null)
          ) {
            throw new ConfirmedTransactionFailureError(
              `Product "${parsed.id}" returned mismatched ingredient identity/fields before COMMIT at index ${i}.`,
              false,
              undefined,
              { reconciliationRequired: false, canAutoRetry: false }
            );
          }
          parseNullablePostgresNumberEqual(
            expectedIng.percentage ?? null,
            actualIng.percentage ?? null,
            `ingredients[${i}].percentage`
          );
        }
      }

      if (deduplicatedAllergens === undefined) {
        if (
          product.recordedAllergens !== null ||
          product.declaredAllergens.length !== 0 ||
          product.isConfirmedAllergenFree
        ) {
          throw new ConfirmedTransactionFailureError(
            `Product "${parsed.id}" returned unexpected allergen declaration for unknown allergens_evidence_status before COMMIT.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
      } else {
        if (
          product.recordedAllergens === null ||
          product.recordedAllergens.length !== deduplicatedAllergens.length ||
          deduplicatedAllergens.some((expected, idx) => product.recordedAllergens?.[idx] !== expected)
        ) {
          throw new ConfirmedTransactionFailureError(
            `Product "${parsed.id}" returned mismatched allergen declarations before COMMIT.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
      }

      if (parsed.nutrition === undefined) {
        if (product.recordedNutrition !== null) {
          throw new ConfirmedTransactionFailureError(
            `Product "${parsed.id}" returned unexpected nutrition profile for unknown nutrition_evidence_status before COMMIT.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
      } else {
        const stored = product.recordedNutrition;
        if (!stored) {
          throw new ConfirmedTransactionFailureError(
            'Nutritional profile was provided on createProduct but missing from validated output before COMMIT.',
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        if (stored.basis !== parsed.nutrition.basis) {
          throw new ConfirmedTransactionFailureError(
            `Nutritional profile basis mismatch before COMMIT: expected "${parsed.nutrition.basis}", got "${stored.basis}".`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        parseNullablePostgresNumberEqual(parsed.nutrition.energyKcal, stored.energyKcal, 'energyKcal');
        parseNullablePostgresNumberEqual(parsed.nutrition.energyKj, stored.energyKj, 'energyKj');
        parseNullablePostgresNumberEqual(parsed.nutrition.proteinG, stored.proteinG, 'proteinG');
        parseNullablePostgresNumberEqual(
          parsed.nutrition.carbohydratesG,
          stored.carbohydratesG,
          'carbohydratesG'
        );
        parseNullablePostgresNumberEqual(parsed.nutrition.totalFatG, stored.totalFatG, 'totalFatG');
        parseNullablePostgresNumberEqual(
          parsed.nutrition.saturatedFatG,
          stored.saturatedFatG,
          'saturatedFatG'
        );
        parseNullablePostgresNumberEqual(parsed.nutrition.sugarG, stored.sugarG, 'sugarG');
        parseNullablePostgresNumberEqual(
          parsed.nutrition.dietaryFiberG,
          stored.dietaryFiberG,
          'dietaryFiberG'
        );
        parseNullablePostgresNumberEqual(parsed.nutrition.sodiumMg, stored.sodiumMg, 'sodiumMg');
        parseNullablePostgresNumberEqual(
          parsed.nutrition.verifiedDensityGPerMl,
          stored.verifiedDensityGPerMl,
          'verifiedDensityGPerMl'
        );
      }

      return product;
    };

    if (boundary.mode === 'external_client') {
      try {
        return await runWork(boundary.exec);
      } catch (err) {
        if (
          err instanceof CrossTenantReferenceError ||
          err instanceof QualityStateProtectionError ||
          err instanceof ConfirmedTransactionFailureError
        ) {
          throw err;
        }
        const classified = classifyDatabaseError(err);
        if (classified.pgCode === '23503') {
          throw new CrossTenantReferenceError(
            'Database rejected product insert due to missing or cross-tenant reference.'
          );
        }
        throw classified;
      }
    }

    return runManagedQualityTransaction(
      boundary.conn,
      'Product creation',
      runWork,
      {
        passthroughError: (err) =>
          err instanceof CrossTenantReferenceError ||
          err instanceof QualityStateProtectionError ||
          err instanceof z.ZodError,
        wrapUnrecognizedPreCommitError: false,
        mapPreCommitError: (err) => {
          const classified = classifyDatabaseError(err);
          if (classified.pgCode === '23503') {
            return new CrossTenantReferenceError(
              'Database rejected product insert due to missing or cross-tenant reference.'
            );
          }
          return classified;
        },
      }
    );
  }

  async getProductById(
    tenantId: string,
    productId: string,
    client?: Queryable
  ): Promise<PersistedProductRecord | null> {
    const exec = this.getExecutor(client);
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeProduct = TraceabilityIdentifierSchema.parse(productId);

    const res = await exec.query<ProductSqlRow>(
      `SELECT
         id, tenant_id, product_code, name_ar, name_en, category,
         manufacturer, country_of_origin, description,
         net_weight::text, net_weight_unit, storage_instructions,
         data_source, last_verified_date::text AS last_verified_date,
         status, lifecycle_state, quality_reference_id, image_url,
         ingredients_evidence_status, allergens_evidence_status, nutrition_evidence_status,
         revision::text, created_at, updated_at
       FROM products
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeProduct]
    );
    if (res.rows.length === 0) return null;

    const row = res.rows[0];

    const ingRes = await exec.query<ProductIngredientSqlRow>(
      `SELECT id, name_ar, name_en, percentage::text, origin, display_order
       FROM product_ingredients
       WHERE tenant_id = $1 AND product_id = $2
       ORDER BY display_order ASC, id ASC`,
      [safeTenant, safeProduct]
    );

    const allerRes = await exec.query<{ allergen_name: string }>(
      `SELECT allergen_name
       FROM product_allergens
       WHERE tenant_id = $1 AND product_id = $2
       ORDER BY allergen_name ASC`,
      [safeTenant, safeProduct]
    );

    const nutRes = await exec.query<ProductNutritionSqlRow>(
      `SELECT
         basis,
         energy_kcal::text, energy_kj::text, protein_g::text, carbohydrates_g::text,
         total_fat_g::text, saturated_fat_g::text, sugar_g::text, dietary_fiber_g::text,
         sodium_mg::text, verified_density_g_per_ml::text
       FROM product_nutritional_profiles
       WHERE tenant_id = $1 AND product_id = $2`,
      [safeTenant, safeProduct]
    );

    return mapAndValidatePersistedProduct(row, ingRes.rows, allerRes.rows, nutRes.rows[0]);
  }

  async createBatch(input: CreateBatchInput): Promise<PersistedBatchRecord> {
    const parsed = CreateBatchSchema.parse(input);
    // FT-045: Enforce quality state protection before any SQL write.
    const initialQualityStatus = assertBatchCreationQualityStatus(parsed.qualityStatus);
    const validatedQty = prepareQuantityForPostgres(
      input.quantityProduced,
      parsed.unit,
      'produced'
    );

    // Tenant-scoped verification prior to insert (composite FK also enforces at DB level)
    const prodCheck = await this.db.query<{ id: string }>(
      'SELECT id FROM products WHERE tenant_id = $1 AND id = $2',
      [parsed.tenantId, parsed.productId]
    );
    if (prodCheck.rows.length === 0) {
      throw new CrossTenantReferenceError(
        `Product "${parsed.productId}" does not exist within tenant "${parsed.tenantId}".`
      );
    }

    try {
      const res = await this.db.query<{
        id: string;
        tenant_id: string;
        batch_number: string;
        product_id: string;
        production_date: string | Date;
        expiration_date: string | Date | null;
        quantity_produced: string;
        quantity_produced_raw: string;
        quantity_produced_canonical: string;
        quantity_produced_scale: number;
        quantity_produced_atomic: string;
        unit: BatchUnit;
        production_location: string;
        quality_status: BatchQualityStatus;
        inspection_notes: string | null;
        lifecycle_state: 'active' | 'archived';
        revision: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `INSERT INTO batches (
           id, tenant_id, batch_number, product_id,
           production_date, expiration_date,
           quantity_produced, quantity_produced_raw,
           quantity_produced_canonical, quantity_produced_scale,
           quantity_produced_atomic, unit,
           production_location, quality_status, inspection_notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING
           id, tenant_id, batch_number, product_id,
           production_date::text AS production_date,
           expiration_date::text AS expiration_date,
           quantity_produced::text, quantity_produced_raw,
           quantity_produced_canonical, quantity_produced_scale,
           quantity_produced_atomic::text, unit,
           production_location, quality_status, inspection_notes,
           lifecycle_state, revision::text, created_at, updated_at`,
        [
          parsed.id,
          parsed.tenantId,
          parsed.batchNumber,
          parsed.productId,
          parsed.productionDate,
          parsed.expirationDate,
          validatedQty.contract.canonicalText,
          validatedQty.contract.raw,
          validatedQty.contract.canonicalText,
          validatedQty.contract.decimalScale,
          validatedQty.contract.atomicValue,
          parsed.unit,
          parsed.productionLocation,
          initialQualityStatus,
          parsed.inspectionNotes ?? null,
        ]
      );
      return mapBatchSqlRow(res.rows[0]);
    } catch (err) {
      const classified = classifyDatabaseError(err);
      if (classified.pgCode === '23503') {
        throw new CrossTenantReferenceError(
          `Database rejected batch insert due to missing or cross-tenant product reference (${parsed.productId}).`
        );
      }
      throw classified;
    }
  }

  async getBatchById(tenantId: string, batchId: string): Promise<PersistedBatchRecord | null> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatch = TraceabilityIdentifierSchema.parse(batchId);
    const res = await this.db.query<{
      id: string;
      tenant_id: string;
      batch_number: string;
      product_id: string;
      production_date: string | Date;
      expiration_date: string | Date | null;
      quantity_produced: string;
      quantity_produced_raw: string;
      quantity_produced_canonical: string;
      quantity_produced_scale: number;
      quantity_produced_atomic: string;
      unit: BatchUnit;
      production_location: string;
      quality_status: BatchQualityStatus;
      inspection_notes: string | null;
      lifecycle_state: 'active' | 'archived';
      revision: string;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT
         id, tenant_id, batch_number, product_id,
         production_date::text AS production_date,
         expiration_date::text AS expiration_date,
         quantity_produced::text, quantity_produced_raw,
         quantity_produced_canonical, quantity_produced_scale,
         quantity_produced_atomic::text, unit,
         production_location, quality_status, inspection_notes,
         lifecycle_state, revision::text, created_at, updated_at
       FROM batches
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeBatch]
    );
    if (res.rows.length === 0) return null;
    return mapBatchSqlRow(res.rows[0]);
  }

  async getDistributionsForBatch(
    tenantId: string,
    batchId: string
  ): Promise<PersistedDistributionRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatch = TraceabilityIdentifierSchema.parse(batchId);
    const res = await this.db.query<{
      id: string;
      tenant_id: string;
      batch_id: string;
      destination: string;
      quantity_distributed: string;
      quantity_distributed_raw: string;
      quantity_distributed_canonical: string;
      quantity_distributed_scale: number;
      quantity_distributed_atomic: string;
      unit: BatchUnit;
      dispatch_date: string | Date;
      notes: string | null;
      distribution_mode: DistributionMode;
      quality_clearance_status: DistributionQualityClearanceStatus;
      approval_inspection_id: string | null;
      lifecycle_state: 'active' | 'voided' | 'superseded';
      superseded_by_distribution_id: string | null;
      voided_at: Date | string | null;
      void_reason: string | null;
      correction_reason: string | null;
      corrected_at: Date | string | null;
      revision: string;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT
         id, tenant_id, batch_id, destination,
         quantity_distributed::text, quantity_distributed_raw,
         quantity_distributed_canonical, quantity_distributed_scale,
         quantity_distributed_atomic::text, unit,
         dispatch_date::text AS dispatch_date,
         notes, distribution_mode, quality_clearance_status, approval_inspection_id,
         lifecycle_state, superseded_by_distribution_id,
         voided_at, void_reason, correction_reason, corrected_at,
         revision::text, created_at, updated_at
       FROM distributions
       WHERE tenant_id = $1 AND batch_id = $2
       ORDER BY created_at ASC, id ASC`,
      [safeTenant, safeBatch]
    );
    return res.rows.map((row) => mapDistributionSqlRow(row));
  }

  /**
   * FT-044: Delegates all distribution creation strictly through the transactional
   * batch locking service (`SELECT ... FOR UPDATE`). Unlocked inserts are prohibited.
   */
  async createDistribution(input: CreateDistributionInput): Promise<PersistedDistributionRecord> {
    if (!hasTransactionalClientSupport(this.db)) {
      throw new ConfirmedTransactionFailureError(
        'Distribution writes require a transactional DatabaseConnection supporting connectClient() and row-level locking.',
        false
      );
    }
    const txService = new BatchTransactionService(this.db);
    const result = await txService.recordDistribution(input);
    return result.distribution;
  }

}
