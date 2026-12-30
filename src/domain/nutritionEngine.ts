import { KCAL_TO_KJ_FACTOR } from '../config/constants';
import type {
  NutrientBreakdown,
  NutrientProfile,
  NutritionCalculation,
  NutritionCalculationItemInput,
  WeightUnit,
} from '../types';

const MASS_TO_GRAMS: Record<'mg' | 'g' | 'kg', number> = {
  mg: 0.001,
  g: 1,
  kg: 1000,
};

const VOLUME_TO_ML: Record<'ml' | 'l', number> = {
  ml: 1,
  l: 1000,
};

export function isMassUnit(unit: WeightUnit): unit is 'mg' | 'g' | 'kg' {
  return unit === 'mg' || unit === 'g' || unit === 'kg';
}

export function isVolumeUnit(unit: WeightUnit): unit is 'ml' | 'l' {
  return unit === 'ml' || unit === 'l';
}

/**
 * Converts a serving quantity & unit into the normalized basis quantity (grams for 100g, ml for 100ml).
 * Strictly prohibits mass <-> volume conversion unless a positive verifiedDensityGPerMl is explicitly provided.
 */
export function convertToBasisAmount(
  quantity: number,
  unit: WeightUnit,
  nutrition: NutrientProfile
): { ok: true; basisAmount: number } | { ok: false; reason: 'INVALID_QTY' | 'NEED_DENSITY' } {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, reason: 'INVALID_QTY' };
  }

  if (nutrition.basis === '100g') {
    if (isMassUnit(unit)) {
      return { ok: true, basisAmount: quantity * MASS_TO_GRAMS[unit] };
    }
    const density = nutrition.verifiedDensityGPerMl;
    if (typeof density === 'number' && Number.isFinite(density) && density > 0) {
      const ml = quantity * VOLUME_TO_ML[unit];
      return { ok: true, basisAmount: ml * density };
    }
    return { ok: false, reason: 'NEED_DENSITY' };
  }

  // basis === '100ml'
  if (isVolumeUnit(unit)) {
    return { ok: true, basisAmount: quantity * VOLUME_TO_ML[unit] };
  }
  const density = nutrition.verifiedDensityGPerMl;
  if (typeof density === 'number' && Number.isFinite(density) && density > 0) {
    const grams = quantity * MASS_TO_GRAMS[unit];
    return { ok: true, basisAmount: grams / density };
  }
  return { ok: false, reason: 'NEED_DENSITY' };
}

const NUTRIENT_KEYS: (keyof NutrientBreakdown)[] = [
  'energyKcal',
  'energyKj',
  'proteinG',
  'carbohydratesG',
  'totalFatG',
  'saturatedFatG',
  'sugarG',
  'dietaryFiberG',
  'sodiumMg',
];

function createEmptyBreakdown(): NutrientBreakdown {
  return {
    energyKcal: null,
    energyKj: null,
    proteinG: null,
    carbohydratesG: null,
    totalFatG: null,
    saturatedFatG: null,
    sugarG: null,
    dietaryFiberG: null,
    sodiumMg: null,
  };
}

/**
 * Computes nutritional values for a single product serving.
 * Preserves full floating-point precision internally; rounding happens only at presentation time.
 * Missing nutrient fields remain `null` and are never coerced to 0.
 */
export function calculateSingleProductNutrition(
  item: NutritionCalculationItemInput
): NutritionCalculation {
  return calculateRecipeNutrition([item], 1);
}

/**
 * Computes nutritional values across one or more ingredients in a recipe.
 * If ANY ingredient lacks a specific nutrient (`null`), the aggregate for that nutrient
 * is marked `null` (unknown/incomplete) rather than falsely treating missing values as zero.
 */
export function calculateRecipeNutrition(
  items: NutritionCalculationItemInput[],
  servingsCount: number = 1
): NutritionCalculation {
  if (items.length === 0) {
    return {
      ok: false,
      errorCode: 'EMPTY_RECIPE',
      errorMessageAr: 'أضف منتجًا واحدًا على الأقل لإجراء الحساب الغذائي.',
      errorMessageEn: 'Add at least one product to calculate nutrition.',
      total: createEmptyBreakdown(),
      perServing: createEmptyBreakdown(),
      servingsCount: 1,
      missingFields: [...NUTRIENT_KEYS],
      dataSources: [],
      hasEstimatedOrPartialData: false,
    };
  }

  if (!Number.isFinite(servingsCount) || servingsCount <= 0) {
    return {
      ok: false,
      errorCode: 'NEGATIVE_OR_ZERO_QUANTITY',
      errorMessageAr: 'عدد الحصص يجب أن يكون أكبر من صفر.',
      errorMessageEn: 'Servings count must be greater than zero.',
      total: createEmptyBreakdown(),
      perServing: createEmptyBreakdown(),
      servingsCount: 1,
      missingFields: [...NUTRIENT_KEYS],
      dataSources: [],
      hasEstimatedOrPartialData: false,
    };
  }

  const total = createEmptyBreakdown();
  const missingSet = new Set<keyof NutrientBreakdown>();
  const dataSources = new Set<string>();
  let initializedAccumulator = false;
  let derivedKjUsed = false;

  for (const item of items) {
    const conversion = convertToBasisAmount(item.quantity, item.unit, item.product.nutrition);
    if (!conversion.ok) {
      if (conversion.reason === 'INVALID_QTY') {
        return {
          ok: false,
          errorCode: 'NEGATIVE_OR_ZERO_QUANTITY',
          errorMessageAr: `الكمية المدخلة للمنتج "${item.product.nameAr}" يجب أن تكون أكبر من صفر.`,
          errorMessageEn: `Quantity for "${item.product.nameEn}" must be greater than zero.`,
          total: createEmptyBreakdown(),
          perServing: createEmptyBreakdown(),
          servingsCount,
          missingFields: [...NUTRIENT_KEYS],
          dataSources: [],
          hasEstimatedOrPartialData: false,
        };
      }
      return {
        ok: false,
        errorCode: 'INCOMPATIBLE_UNIT_WITHOUT_DENSITY',
        errorMessageAr: `لا يمكن التحويل بين الكتلة والحجم للمنتج "${item.product.nameAr}" بدون قيمة كثافة موثقة.`,
        errorMessageEn: `Cannot convert between mass and volume for "${item.product.nameEn}" without a verified density value.`,
        total: createEmptyBreakdown(),
        perServing: createEmptyBreakdown(),
        servingsCount,
        missingFields: [...NUTRIENT_KEYS],
        dataSources: [],
        hasEstimatedOrPartialData: false,
      };
    }

    const factor = conversion.basisAmount / 100;
    const profile = item.product.nutrition;
    dataSources.add(item.product.dataSource);

    // Derive kJ from kcal using exact 4.184 factor only when kcal exists and kJ is null
    const effectiveKjPer100 =
      profile.energyKj !== null
        ? profile.energyKj
        : profile.energyKcal !== null
          ? profile.energyKcal * KCAL_TO_KJ_FACTOR
          : null;

    if (profile.energyKj === null && profile.energyKcal !== null) {
      derivedKjUsed = true;
    }

    for (const key of NUTRIENT_KEYS) {
      const valuePer100 = key === 'energyKj' ? effectiveKjPer100 : profile[key];

      if (valuePer100 === null || valuePer100 === undefined || !Number.isFinite(valuePer100) || valuePer100 < 0) {
        missingSet.add(key);
        total[key] = null;
      } else if (!missingSet.has(key)) {
        const current = initializedAccumulator && total[key] !== null ? (total[key] as number) : 0;
        total[key] = current + valuePer100 * factor;
      }
    }

    initializedAccumulator = true;
  }

  const perServing = createEmptyBreakdown();
  for (const key of NUTRIENT_KEYS) {
    const t = total[key];
    perServing[key] = t !== null ? t / servingsCount : null;
  }

  const missingFields = NUTRIENT_KEYS.filter((k) => missingSet.has(k));

  return {
    ok: true,
    total,
    perServing,
    servingsCount,
    missingFields,
    dataSources: Array.from(dataSources),
    hasEstimatedOrPartialData: missingFields.length > 0 || derivedKjUsed,
  };
}

/**
 * Formats a nutrient value strictly for UI presentation without mutating internal precision.
 */
export function formatNutrientDisplay(
  value: number | null | undefined,
  decimals: number = 1,
  missingLabel: string = 'غير متوفر'
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return missingLabel;
  }
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return rounded.toFixed(decimals).replace(/\.0+$/, '');
}

export function hasMissingNutritionFields(nutrition: NutrientProfile): boolean {
  return (
    nutrition.energyKcal === null ||
    nutrition.proteinG === null ||
    nutrition.carbohydratesG === null ||
    nutrition.totalFatG === null ||
    nutrition.sodiumMg === null
  );
}
