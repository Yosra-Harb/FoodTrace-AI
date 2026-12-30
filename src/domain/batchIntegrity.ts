import type { Batch, BatchUnit, ExactDecimalQuantity, Language } from '../types';
import { parseDateOnlyToDayNumber } from '../utils/date';

export type UnitDimension = 'mass' | 'volume' | 'units' | 'cartons';

export type BatchIntegrityIssueCode =
  | 'INVALID_PRODUCED_QUANTITY'
  | 'INVALID_DISTRIBUTION_QUANTITY'
  | 'QUANTITY_EXCEEDS_MAX'
  | 'QUANTITY_BELOW_MIN'
  | 'DECIMAL_PRECISION_EXCEEDED'
  | 'FRACTIONAL_COUNT_QUANTITY'
  | 'EXCEEDS_PRODUCED_QUANTITY'
  | 'INCOMPATIBLE_UNIT_DIMENSION'
  | 'UNSUPPORTED_CARTON_UNIT_CONVERSION'
  | 'UNSUPPORTED_MASS_VOLUME_CONVERSION'
  | 'DISPATCH_BEFORE_PRODUCTION'
  | 'DISPATCH_AFTER_EXPIRATION'
  | 'DUPLICATE_DISTRIBUTION_ID'
  | 'EXPIRATION_BEFORE_PRODUCTION'
  | 'INVALID_DATE_SEQUENCE';

export interface BatchIntegrityIssue {
  code: BatchIntegrityIssueCode;
  path: (string | number)[];
  messageAr: string;
  messageEn: string;
}

export interface BatchQuantitySummary {
  valid: boolean;
  unit: BatchUnit;
  produced: number;
  distributed: number | null;
  remaining: number | null;
  producedText: string;
  distributedText: string | null;
  remainingText: string | null;
  issues: BatchIntegrityIssue[];
}

export interface UnitPrecisionRule {
  dimension: UnitDimension;
  /**
   * Power of 10 converting 1 unit into exact dimension atomic ticks:
   * - mass: 0.001 mg (1e-3 mg)
   * - volume: 0.001 ml (1e-3 ml)
   * - count (units / cartons): 1
   */
  powerOfTenToAtomic: number;
  maxDecimals: number;
  minQuantity: number;
  maxQuantity: number;
  integerOnly: boolean;
}

/**
 * Explicit Quantity Precision Policy (G1-A.1):
 * - Maximum supported quantity per record: 100,000,000 (1e8).
 * - Continuous units:
 *   - mg: max 3 decimal places, min 0.001 mg
 *   - g:  max 3 decimal places, min 0.001 g
 *   - kg: max 6 decimal places, min 0.000001 kg
 *   - ml: max 3 decimal places, min 0.001 ml
 *   - l:  max 6 decimal places, min 0.000001 l
 * - Count-based units (units, cartons): integer-only (0 decimal places), min 1.
 *
 * Every valid value converts to a non-negative integer count of atomic dimension ticks
 * using pure BigInt multiplication (zero rounding, zero truncation, zero division).
 */
export const MAX_SUPPORTED_QUANTITY = 100_000_000;

export const UNIT_PRECISION_POLICY: Record<BatchUnit, UnitPrecisionRule> = {
  mg: {
    dimension: 'mass',
    powerOfTenToAtomic: 3,
    maxDecimals: 3,
    minQuantity: 0.001,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: false,
  },
  g: {
    dimension: 'mass',
    powerOfTenToAtomic: 6,
    maxDecimals: 3,
    minQuantity: 0.001,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: false,
  },
  kg: {
    dimension: 'mass',
    powerOfTenToAtomic: 9,
    maxDecimals: 6,
    minQuantity: 0.000001,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: false,
  },
  ml: {
    dimension: 'volume',
    powerOfTenToAtomic: 3,
    maxDecimals: 3,
    minQuantity: 0.001,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: false,
  },
  l: {
    dimension: 'volume',
    powerOfTenToAtomic: 6,
    maxDecimals: 6,
    minQuantity: 0.000001,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: false,
  },
  units: {
    dimension: 'units',
    powerOfTenToAtomic: 0,
    maxDecimals: 0,
    minQuantity: 1,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: true,
  },
  cartons: {
    dimension: 'cartons',
    powerOfTenToAtomic: 0,
    maxDecimals: 0,
    minQuantity: 1,
    maxQuantity: MAX_SUPPORTED_QUANTITY,
    integerOnly: true,
  },
};

export function getUnitPrecisionPolicy(unit: BatchUnit): UnitPrecisionRule {
  return UNIT_PRECISION_POLICY[unit];
}

export function getBatchUnitDimension(unit: BatchUnit): UnitDimension {
  return UNIT_PRECISION_POLICY[unit].dimension;
}

export type QuantityValidationResult =
  | { ok: true; atomic: bigint; exactText: string }
  | {
      ok: false;
      code:
        | 'INVALID_PRODUCED_QUANTITY'
        | 'INVALID_DISTRIBUTION_QUANTITY'
        | 'QUANTITY_EXCEEDS_MAX'
        | 'QUANTITY_BELOW_MIN'
        | 'DECIMAL_PRECISION_EXCEEDED'
        | 'FRACTIONAL_COUNT_QUANTITY';
      messageAr: string;
      messageEn: string;
    };

/**
 * Formats an exact atomic BigInt quantity in the target unit without floating-point rounding.
 */
export function formatAtomicBigIntToDecimalString(
  atomicValue: bigint,
  powerOfTenToAtomic: number
): string {
  const negative = atomicValue < 0n;
  const absVal = negative ? -atomicValue : atomicValue;
  const sign = negative ? '-' : '';

  if (powerOfTenToAtomic === 0) {
    return `${sign}${absVal.toString()}`;
  }

  const unitScale = 10n ** BigInt(powerOfTenToAtomic);
  const whole = absVal / unitScale;
  const remainder = absVal % unitScale;

  if (remainder === 0n) {
    return `${sign}${whole.toString()}`;
  }

  const fracPadded = remainder.toString().padStart(powerOfTenToAtomic, '0');
  const fracTrimmed = fracPadded.replace(/0+$/, '');
  return `${sign}${whole.toString()}.${fracTrimmed}`;
}

/**
 * Formats a finite numeric value without silent `.toFixed(6)` rounding.
 */
export function formatBatchQuantityValue(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value.toString();
}

/**
 * Validates a numeric or raw decimal string quantity strictly against UNIT_PRECISION_POLICY
 * and converts it to exact atomic BigInt ticks BEFORE any binary floating-point conversion.
 */
export function validateAndScaleQuantity(
  value: number | string,
  unit: BatchUnit,
  role: 'produced' | 'distribution' = 'distribution'
): QuantityValidationResult {
  const invalidCode =
    role === 'produced' ? 'INVALID_PRODUCED_QUANTITY' : 'INVALID_DISTRIBUTION_QUANTITY';

  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return {
        ok: false,
        code: invalidCode,
        messageAr:
          role === 'produced'
            ? 'الكمية المنتجة يجب أن تكون رقمًا موجبًا ومحدودًا.'
            : 'الكمية الموزعة يجب أن تكون رقمًا موجبًا ومحدودًا.',
        messageEn:
          role === 'produced'
            ? 'Produced quantity must be a finite positive number.'
            : 'Distributed quantity must be a finite positive number.',
      };
    }
    raw = value.toString().trim();
  } else if (typeof value === 'string') {
    raw = value.trim();
    if (!raw) {
      return {
        ok: false,
        code: invalidCode,
        messageAr:
          role === 'produced'
            ? 'الكمية المنتجة مطلوبة ويجب أن تكون رقمًا موجبًا.'
            : 'الكمية الموزعة مطلوبة ويجب أن تكون رقمًا موجبًا.',
        messageEn:
          role === 'produced'
            ? 'Produced quantity is required and must be positive.'
            : 'Distributed quantity is required and must be positive.',
      };
    }
  } else {
    return {
      ok: false,
      code: invalidCode,
      messageAr: 'تنسيق الكمية غير صالح.',
      messageEn: 'Invalid quantity type.',
    };
  }

  const rule = UNIT_PRECISION_POLICY[unit];
  if (!rule) {
    return {
      ok: false,
      code: invalidCode,
      messageAr: `وحدة القياس "${String(unit)}" غير مدعومة.`,
      messageEn: `Measurement unit "${String(unit)}" is not supported.`,
    };
  }

  const match = /^([+-]?)(?:(\d+)(?:\.(\d+))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match || match[1] === '-') {
    return {
      ok: false,
      code: invalidCode,
      messageAr:
        role === 'produced'
          ? 'تنسيق الكمية المنتجة غير صالح أو غير موجب.'
          : 'تنسيق الكمية الموزعة غير صالح أو غير موجب.',
      messageEn:
        role === 'produced'
          ? 'Produced quantity format is invalid or non-positive.'
          : 'Distributed quantity format is invalid or non-positive.',
    };
  }

  const intPart = match[2] ?? '0';
  const fracPart = match[3] ?? match[4] ?? '';
  const expRaw = match[5];
  if (expRaw && expRaw.replace(/^[+-]/, '').length > 6) {
    return {
      ok: false,
      code: expRaw.startsWith('-') ? 'QUANTITY_BELOW_MIN' : 'QUANTITY_EXCEEDS_MAX',
      messageAr: `الكمية (${raw} ${unit}) خارج النطاق المدعوم.`,
      messageEn: `Quantity (${raw} ${unit}) is out of supported range.`,
    };
  }
  const exp = expRaw ? Number.parseInt(expRaw, 10) : 0;

  const combined = `${intPart}${fracPart}`;
  const strippedLeading = combined.replace(/^0+/, '');
  if (!strippedLeading) {
    return {
      ok: false,
      code: invalidCode,
      messageAr: 'الكمية يجب أن تكون أكبر من صفر.',
      messageEn: 'Quantity must be greater than zero.',
    };
  }

  const baseExp = exp - fracPart.length;
  const trailingZeroMatch = /0+$/.exec(strippedLeading);
  const trailingZeroCount = trailingZeroMatch ? trailingZeroMatch[0].length : 0;
  const sigDigits =
    trailingZeroCount > 0
      ? strippedLeading.slice(0, strippedLeading.length - trailingZeroCount)
      : strippedLeading;
  const sigExp = baseExp + trailingZeroCount;

  // Reject any fractional count quantity (e.g. "1.00000000000000001" units) BEFORE Number conversion
  if (rule.integerOnly && (sigExp < 0 || (typeof value === 'string' && fracPart.length > 0))) {
    return {
      ok: false,
      code: 'FRACTIONAL_COUNT_QUANTITY',
      messageAr: `الوحدة "${unit}" تقبل أعدادًا صحيحة فقط ولا تدعم الكسور العشرية (${raw}).`,
      messageEn: `Count-based unit "${unit}" requires whole integers only; fractional quantity (${raw}) is rejected.`,
    };
  }

  // Exact BigInt range comparison against MAX_SUPPORTED_QUANTITY (no binary float conversion)
  const sigBig = BigInt(sigDigits);
  const maxBig = BigInt(rule.maxQuantity);
  let exceedsMax = false;
  if (sigExp >= 0) {
    if (sigExp > 20 || sigDigits.length + sigExp > 20) {
      exceedsMax = true;
    } else {
      exceedsMax = sigBig * (10n ** BigInt(sigExp)) > maxBig;
    }
  } else {
    const dec = -sigExp;
    const approxIntDigits = sigDigits.length - dec;
    if (approxIntDigits > 9) {
      exceedsMax = true;
    } else if (dec <= 100) {
      exceedsMax = sigBig > maxBig * (10n ** BigInt(dec));
    } else {
      exceedsMax = approxIntDigits > 9;
    }
  }

  if (exceedsMax) {
    return {
      ok: false,
      code: 'QUANTITY_EXCEEDS_MAX',
      messageAr: `الكمية (${raw} ${unit}) تتجاوز الحد الأقصى المدعوم (${rule.maxQuantity.toLocaleString('en-US')} ${unit}).`,
      messageEn: `Quantity (${raw} ${unit}) exceeds the maximum supported limit (${rule.maxQuantity.toLocaleString('en-US')} ${unit}).`,
    };
  }

  // Exact BigInt range comparison against minQuantity (10^(-rule.maxDecimals))
  const minExp = -rule.maxDecimals;
  let belowMin = false;
  if (sigExp < minExp) {
    const shift = minExp - sigExp;
    if (shift > 100 || sigDigits.length <= shift) {
      if (shift > 100) {
        belowMin = sigDigits.length - shift < 1;
      } else {
        belowMin = sigBig < 10n ** BigInt(shift);
      }
    } else {
      belowMin = sigBig < 10n ** BigInt(shift);
    }
  }

  if (belowMin) {
    return {
      ok: false,
      code: 'QUANTITY_BELOW_MIN',
      messageAr: `الكمية (${raw} ${unit}) أقل من الحد الأدنى المدعوم (${rule.minQuantity} ${unit}).`,
      messageEn: `Quantity (${raw} ${unit}) is below the minimum supported positive quantity (${rule.minQuantity} ${unit}).`,
    };
  }

  const decimalPlaces = sigExp < 0 ? -sigExp : 0;
  if (decimalPlaces > rule.maxDecimals) {
    return {
      ok: false,
      code: 'DECIMAL_PRECISION_EXCEEDED',
      messageAr: `الدقة العشرية للكمية (${raw} ${unit}) تتجاوز الحد المدعوم لوحدة ${unit} (${rule.maxDecimals} خانات عشرية كحد أقصى).`,
      messageEn: `Decimal precision of quantity (${raw} ${unit}) exceeds the supported limit for ${unit} (maximum ${rule.maxDecimals} decimal places).`,
    };
  }

  const atomicShift = rule.powerOfTenToAtomic + sigExp;
  if (atomicShift < 0) {
    return {
      ok: false,
      code: 'DECIMAL_PRECISION_EXCEEDED',
      messageAr: `الدقة العشرية للكمية (${raw} ${unit}) تتجاوز الحد المدعوم.`,
      messageEn: `Decimal precision of quantity (${raw} ${unit}) exceeds supported resolution.`,
    };
  }

  const atomic = sigBig * (10n ** BigInt(atomicShift));
  return {
    ok: true,
    atomic,
    exactText: formatAtomicBigIntToDecimalString(atomic, rule.powerOfTenToAtomic),
  };
}

export type CanonicalQuantityParseResult =
  | {
      ok: true;
      atomic: bigint;
      exactText: string;
      numericProjection: number;
      contract: ExactDecimalQuantity;
    }
  | Exclude<QuantityValidationResult, { ok: true }>;

/**
 * Parses and validates raw user decimal input BEFORE any Number() projection,
 * producing an authoritative ExactDecimalQuantity contract (PostgreSQL NUMERIC(18, 6) compatible).
 */
export function parseCanonicalDecimalQuantity(
  rawInput: string | number,
  unit: BatchUnit,
  role: 'produced' | 'distribution' = 'distribution'
): CanonicalQuantityParseResult {
  const scaled = validateAndScaleQuantity(rawInput, unit, role);
  if (!scaled.ok) {
    return scaled;
  }
  const dotIdx = scaled.exactText.indexOf('.');
  const decimalScale = dotIdx >= 0 ? scaled.exactText.length - dotIdx - 1 : 0;
  const rawStr = typeof rawInput === 'string' ? rawInput.trim() : scaled.exactText;

  return {
    ok: true,
    atomic: scaled.atomic,
    exactText: scaled.exactText,
    numericProjection: Number(scaled.exactText),
    contract: {
      raw: rawStr,
      canonicalText: scaled.exactText,
      unit,
      decimalScale,
      atomicValue: scaled.atomic.toString(),
    },
  };
}

/**
 * Compatibility adapter resolving authoritative ExactDecimalQuantity when present,
 * or falling back safely to legacy numeric quantities for historical records.
 */
export function resolveBatchQuantityInput(
  numericValue: number,
  exactContract: ExactDecimalQuantity | undefined,
  unit: BatchUnit,
  role: 'produced' | 'distribution' = 'distribution'
): QuantityValidationResult {
  const invalidCode =
    role === 'produced' ? 'INVALID_PRODUCED_QUANTITY' : 'INVALID_DISTRIBUTION_QUANTITY';

  if (exactContract !== undefined) {
    if (
      typeof exactContract !== 'object' ||
      exactContract === null ||
      typeof exactContract.raw !== 'string' ||
      typeof exactContract.canonicalText !== 'string' ||
      typeof exactContract.atomicValue !== 'string' ||
      typeof exactContract.decimalScale !== 'number' ||
      !Number.isInteger(exactContract.decimalScale) ||
      exactContract.decimalScale < 0
    ) {
      return {
        ok: false,
        code: invalidCode,
        messageAr: 'بيانات العقد العشري للكمية غير مكتملة أو غير صالحة.',
        messageEn: 'Exact decimal quantity contract metadata is incomplete or invalid.',
      };
    }

    if (exactContract.unit !== unit) {
      return {
        ok: false,
        code: invalidCode,
        messageAr: 'وحدة العقد العشري لا تطابق وحدة السجل.',
        messageEn: 'Canonical decimal quantity unit does not match record unit.',
      };
    }

    const rawCheck = validateAndScaleQuantity(exactContract.raw, unit, role);
    if (!rawCheck.ok) return rawCheck;

    const canonicalCheck = validateAndScaleQuantity(exactContract.canonicalText, unit, role);
    if (!canonicalCheck.ok) return canonicalCheck;

    const dotIdx = canonicalCheck.exactText.indexOf('.');
    const expectedScale = dotIdx >= 0 ? canonicalCheck.exactText.length - dotIdx - 1 : 0;

    if (
      exactContract.canonicalText !== canonicalCheck.exactText ||
      exactContract.decimalScale !== expectedScale ||
      !/^\d+$/.test(exactContract.atomicValue) ||
      exactContract.atomicValue !== canonicalCheck.atomic.toString() ||
      rawCheck.atomic !== canonicalCheck.atomic ||
      rawCheck.exactText !== canonicalCheck.exactText ||
      typeof numericValue !== 'number' ||
      !Number.isFinite(numericValue) ||
      numericValue !== Number(canonicalCheck.exactText)
    ) {
      return {
        ok: false,
        code: invalidCode,
        messageAr: 'عدم اتساق بيانات العقد العشري للكمية.',
        messageEn: 'Inconsistent canonical decimal quantity contract metadata.',
      };
    }
    return canonicalCheck;
  }

  return validateAndScaleQuantity(numericValue, unit, role);
}

export function convertBatchQuantity(
  quantity: number,
  fromUnit: BatchUnit,
  toUnit: BatchUnit
):
  | { ok: true; value: number; exactText: string }
  | {
      ok: false;
      code:
        | 'INVALID_DISTRIBUTION_QUANTITY'
        | 'QUANTITY_EXCEEDS_MAX'
        | 'QUANTITY_BELOW_MIN'
        | 'DECIMAL_PRECISION_EXCEEDED'
        | 'FRACTIONAL_COUNT_QUANTITY'
        | 'UNSUPPORTED_CARTON_UNIT_CONVERSION'
        | 'UNSUPPORTED_MASS_VOLUME_CONVERSION'
        | 'INCOMPATIBLE_UNIT_DIMENSION';
    } {
  const parsed = validateAndScaleQuantity(quantity, fromUnit, 'distribution');
  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.code === 'INVALID_PRODUCED_QUANTITY' ? 'INVALID_DISTRIBUTION_QUANTITY' : parsed.code,
    };
  }

  const fromRule = UNIT_PRECISION_POLICY[fromUnit];
  const toRule = UNIT_PRECISION_POLICY[toUnit];

  if (fromRule.dimension !== toRule.dimension) {
    if (
      (fromRule.dimension === 'cartons' && toRule.dimension === 'units') ||
      (fromRule.dimension === 'units' && toRule.dimension === 'cartons')
    ) {
      return { ok: false, code: 'UNSUPPORTED_CARTON_UNIT_CONVERSION' };
    }
    if (
      (fromRule.dimension === 'mass' && toRule.dimension === 'volume') ||
      (fromRule.dimension === 'volume' && toRule.dimension === 'mass')
    ) {
      return { ok: false, code: 'UNSUPPORTED_MASS_VOLUME_CONVERSION' };
    }
    return { ok: false, code: 'INCOMPATIBLE_UNIT_DIMENSION' };
  }

  const exactText = formatAtomicBigIntToDecimalString(parsed.atomic, toRule.powerOfTenToAtomic);
  return {
    ok: true,
    value: Number(exactText),
    exactText,
  };
}

export function isActiveDistributionRecord(dist: {
  lifecycleState?: 'active' | 'voided' | 'superseded';
}): boolean {
  return dist.lifecycleState !== 'voided' && dist.lifecycleState !== 'superseded';
}

/**
 * Evaluates all batch and distribution business invariants deterministically.
 * Used as the single source of truth across BatchSchema, databaseOperations,
 * backup imports, legacy data review, and the Batches UI.
 */
export function auditBatchIntegrity(batch: Batch): BatchIntegrityIssue[] {
  const issues: BatchIntegrityIssue[] = [];

  const producedScaled = resolveBatchQuantityInput(
    batch.quantityProduced,
    batch.quantityProducedExact,
    batch.unit,
    'produced'
  );
  if (!producedScaled.ok) {
    issues.push({
      code: producedScaled.code,
      path: ['quantityProduced'],
      messageAr: producedScaled.messageAr,
      messageEn: producedScaled.messageEn,
    });
  }

  const prodDay = parseDateOnlyToDayNumber(batch.productionDate);
  const expDay = batch.expirationDate ? parseDateOnlyToDayNumber(batch.expirationDate) : null;

  if (prodDay === null || (batch.expirationDate !== null && expDay === null)) {
    issues.push({
      code: 'INVALID_DATE_SEQUENCE',
      path: ['productionDate'],
      messageAr: 'تنسيق تاريخ الإنتاج أو الانتهاء غير صالح.',
      messageEn: 'Production or expiration date format is invalid.',
    });
  } else if (expDay !== null && expDay < prodDay) {
    issues.push({
      code: 'EXPIRATION_BEFORE_PRODUCTION',
      path: ['expirationDate'],
      messageAr: 'تاريخ الانتهاء لا يمكن أن يكون أقدم من تاريخ الإنتاج.',
      messageEn: 'Expiration date cannot precede production date.',
    });
  }

  const batchRule = UNIT_PRECISION_POLICY[batch.unit];
  const seenDistIds = new Set<string>();
  let totalDistributedAtomic = 0n;
  let allDistQuantitiesValidAndCompatible = producedScaled.ok && Boolean(batchRule);

  batch.distributionRecords.forEach((dist, index) => {
    const idKey = dist.id.trim().toLowerCase();
    if (!idKey || seenDistIds.has(idKey)) {
      issues.push({
        code: 'DUPLICATE_DISTRIBUTION_ID',
        path: ['distributionRecords', index, 'id'],
        messageAr: `معرف سجل التوزيع "${dist.id}" مكرر داخل نفس الدفعة.`,
        messageEn: `Duplicate distribution record ID "${dist.id}" within batch.`,
      });
    } else {
      seenDistIds.add(idKey);
    }

    const isActiveDist = isActiveDistributionRecord(dist);

    const distScaled = resolveBatchQuantityInput(
      dist.quantityDistributed,
      dist.quantityDistributedExact,
      dist.unit,
      'distribution'
    );

    if (!distScaled.ok) {
      if (isActiveDist) {
        allDistQuantitiesValidAndCompatible = false;
        issues.push({
          code: distScaled.code,
          path: ['distributionRecords', index, 'quantityDistributed'],
          messageAr: `${dist.destination || dist.id}: ${distScaled.messageAr}`,
          messageEn: `${dist.destination || dist.id}: ${distScaled.messageEn}`,
        });
      }
    } else if (isActiveDist) {
      const distRule = UNIT_PRECISION_POLICY[dist.unit];
      if (!batchRule || distRule.dimension !== batchRule.dimension) {
        allDistQuantitiesValidAndCompatible = false;
        if (
          batchRule &&
          ((distRule.dimension === 'cartons' && batchRule.dimension === 'units') ||
            (distRule.dimension === 'units' && batchRule.dimension === 'cartons'))
        ) {
          issues.push({
            code: 'UNSUPPORTED_CARTON_UNIT_CONVERSION',
            path: ['distributionRecords', index, 'unit'],
            messageAr: 'لا يمكن التحويل بين الكرتون (cartons) والوحدة (units) دون معامل تعبئة محدد.',
            messageEn: 'Cannot convert between cartons and units without explicit packaging conversion data.',
          });
        } else if (
          batchRule &&
          ((distRule.dimension === 'mass' && batchRule.dimension === 'volume') ||
            (distRule.dimension === 'volume' && batchRule.dimension === 'mass'))
        ) {
          issues.push({
            code: 'UNSUPPORTED_MASS_VOLUME_CONVERSION',
            path: ['distributionRecords', index, 'unit'],
            messageAr: 'لا يمكن التحويل بين الكتلة والحجم في سجلات التوزيع دون بيانات تحويل موثقة.',
            messageEn: 'Cannot convert between mass and volume without verified conversion data.',
          });
        } else {
          issues.push({
            code: 'INCOMPATIBLE_UNIT_DIMENSION',
            path: ['distributionRecords', index, 'unit'],
            messageAr: `وحدة التوزيع (${dist.unit}) غير متوافقة مع وحدة الإنتاج (${batch.unit}).`,
            messageEn: `Distribution unit (${dist.unit}) is incompatible with production unit (${batch.unit}).`,
          });
        }
      } else {
        totalDistributedAtomic += distScaled.atomic;
      }
    }

    const dispatchDay = parseDateOnlyToDayNumber(dist.dispatchDate);
    if (dispatchDay === null) {
      if (isActiveDist) {
        issues.push({
          code: 'INVALID_DATE_SEQUENCE',
          path: ['distributionRecords', index, 'dispatchDate'],
          messageAr: 'تاريخ الإرسال في سجل التوزيع غير صالح.',
          messageEn: 'Dispatch date in distribution record is invalid.',
        });
      }
    } else if (isActiveDist) {
      if (prodDay !== null && dispatchDay < prodDay) {
        issues.push({
          code: 'DISPATCH_BEFORE_PRODUCTION',
          path: ['distributionRecords', index, 'dispatchDate'],
          messageAr: `تاريخ الإرسال (${dist.dispatchDate}) لا يمكن أن يسبق تاريخ الإنتاج (${batch.productionDate}).`,
          messageEn: `Dispatch date (${dist.dispatchDate}) cannot precede production date (${batch.productionDate}).`,
        });
      }
      if (expDay !== null && dispatchDay > expDay) {
        issues.push({
          code: 'DISPATCH_AFTER_EXPIRATION',
          path: ['distributionRecords', index, 'dispatchDate'],
          messageAr: `تاريخ الإرسال (${dist.dispatchDate}) يتجاوز تاريخ انتهاء الصلاحية (${batch.expirationDate}).`,
          messageEn: `Dispatch date (${dist.dispatchDate}) cannot be after expiration date (${batch.expirationDate}).`,
        });
      }
    }
  });

  if (allDistQuantitiesValidAndCompatible && producedScaled.ok && batchRule) {
    if (totalDistributedAtomic > producedScaled.atomic) {
      const distributedText = formatAtomicBigIntToDecimalString(
        totalDistributedAtomic,
        batchRule.powerOfTenToAtomic
      );
      const producedText = producedScaled.exactText;
      issues.push({
        code: 'EXCEEDS_PRODUCED_QUANTITY',
        path: ['distributionRecords'],
        messageAr: `إجمالي الكمية الموزعة (${distributedText} ${batch.unit}) يتجاوز الكمية المنتجة (${producedText} ${batch.unit}).`,
        messageEn: `Total distributed quantity (${distributedText} ${batch.unit}) exceeds produced quantity (${producedText} ${batch.unit}).`,
      });
    }
  }

  return issues;
}

export function formatBatchIntegrityIssue(issue: BatchIntegrityIssue, language: Language): string {
  return language === 'ar' ? issue.messageAr : issue.messageEn;
}

/**
 * Computes consistent Produced / Distributed / Remaining quantities in the batch's production unit
 * without silent rounding or truncation. Returns `null` for distributed/remaining whenever any
 * active quantity violates the precision policy or uses an incompatible unit dimension.
 */
export function summarizeBatchQuantities(batch: Batch): BatchQuantitySummary {
  const issues = auditBatchIntegrity(batch);
  const batchRule = UNIT_PRECISION_POLICY[batch.unit];
  const producedScaled = resolveBatchQuantityInput(
    batch.quantityProduced,
    batch.quantityProducedExact,
    batch.unit,
    'produced'
  );

  let totalDistributedAtomic = 0n;
  let canAggregate = producedScaled.ok && Boolean(batchRule);

  if (canAggregate) {
    for (const dist of batch.distributionRecords) {
      if (!isActiveDistributionRecord(dist)) {
        continue;
      }
      const distScaled = resolveBatchQuantityInput(
        dist.quantityDistributed,
        dist.quantityDistributedExact,
        dist.unit,
        'distribution'
      );
      if (!distScaled.ok) {
        canAggregate = false;
        break;
      }
      const distRule = UNIT_PRECISION_POLICY[dist.unit];
      if (!distRule || distRule.dimension !== batchRule.dimension) {
        canAggregate = false;
        break;
      }
      totalDistributedAtomic += distScaled.atomic;
    }
  }

  if (!canAggregate || !producedScaled.ok || !batchRule) {
    const rawProduced = Number.isFinite(batch.quantityProduced) ? batch.quantityProduced : 0;
    return {
      valid: issues.length === 0,
      unit: batch.unit,
      produced: rawProduced,
      distributed: null,
      remaining: null,
      producedText:
        batch.quantityProducedExact?.raw ??
        (Number.isFinite(batch.quantityProduced) ? batch.quantityProduced.toString() : '—'),
      distributedText: null,
      remainingText: null,
      issues,
    };
  }

  const distributedText = formatAtomicBigIntToDecimalString(
    totalDistributedAtomic,
    batchRule.powerOfTenToAtomic
  );
  const remainingAtomic = producedScaled.atomic - totalDistributedAtomic;
  const remainingText = formatAtomicBigIntToDecimalString(
    remainingAtomic,
    batchRule.powerOfTenToAtomic
  );

  return {
    valid: issues.length === 0,
    unit: batch.unit,
    produced: Number(producedScaled.exactText),
    distributed: Number(distributedText),
    remaining: Number(remainingText),
    producedText: producedScaled.exactText,
    distributedText,
    remainingText,
    issues,
  };
}

export interface DraftDistributionInput {
  id: string;
  destination: string;
  quantityRaw: string;
  unit: BatchUnit;
  dispatchDate: string;
  lifecycleState?: 'active' | 'voided' | 'superseded';
}

export interface DraftBatchSummaryInput {
  id?: string;
  batchNumber?: string;
  productId?: string;
  productionDate: string;
  expirationDate: string | null;
  quantityProducedRaw: string;
  unit: BatchUnit;
  productionLocation?: string;
  qualityStatus?: Batch['qualityStatus'];
  distributions: DraftDistributionInput[];
}

/**
 * Evaluates draft batch form inputs directly from raw decimal strings BEFORE any Number() conversion.
 */
export function summarizeDraftBatchQuantities(
  input: DraftBatchSummaryInput
): BatchQuantitySummary {
  const producedParsed = parseCanonicalDecimalQuantity(
    input.quantityProducedRaw,
    input.unit,
    'produced'
  );

  const rawIssues: BatchIntegrityIssue[] = [];
  if (!producedParsed.ok) {
    rawIssues.push({
      code: producedParsed.code,
      path: ['quantityProduced'],
      messageAr: producedParsed.messageAr,
      messageEn: producedParsed.messageEn,
    });
  }

  const validDistributions: Batch['distributionRecords'] = [];
  for (let i = 0; i < input.distributions.length; i += 1) {
    const row = input.distributions[i];
    const isActive = row.lifecycleState !== 'voided' && row.lifecycleState !== 'superseded';
    const distParsed = parseCanonicalDecimalQuantity(row.quantityRaw, row.unit, 'distribution');
    if (!distParsed.ok) {
      if (isActive) {
        rawIssues.push({
          code: distParsed.code,
          path: ['distributionRecords', i, 'quantityDistributed'],
          messageAr: `${row.destination.trim() || row.id}: ${distParsed.messageAr}`,
          messageEn: `${row.destination.trim() || row.id}: ${distParsed.messageEn}`,
        });
      }
      continue;
    }
    validDistributions.push({
      id: row.id,
      destination: row.destination.trim() || row.id,
      quantityDistributed: distParsed.numericProjection,
      quantityDistributedExact: distParsed.contract,
      unit: row.unit,
      dispatchDate: row.dispatchDate || input.productionDate,
      lifecycleState: row.lifecycleState ?? 'active',
    });
  }

  if (rawIssues.length > 0 || !producedParsed.ok) {
    const trimmedProduced = input.quantityProducedRaw.trim();
    return {
      valid: false,
      unit: input.unit,
      produced: producedParsed.ok ? producedParsed.numericProjection : 0,
      distributed: null,
      remaining: null,
      producedText: producedParsed.ok ? producedParsed.exactText : trimmedProduced || '—',
      distributedText: null,
      remainingText: null,
      issues: rawIssues,
    };
  }

  const draftBatch: Batch = {
    id: input.id ?? 'DRAFT-BATCH',
    batchNumber: input.batchNumber?.trim() || 'DRAFT',
    productId: input.productId || 'DRAFT',
    productionDate: input.productionDate,
    expirationDate: input.expirationDate,
    quantityProduced: producedParsed.numericProjection,
    quantityProducedExact: producedParsed.contract,
    unit: input.unit,
    rawMaterialLots: [],
    productionLocation: input.productionLocation?.trim() || 'Draft',
    qualityStatus: input.qualityStatus ?? 'pending_review',
    distributionRecords: validDistributions,
    createdAt: '',
    updatedAt: '',
  };

  return summarizeBatchQuantities(draftBatch);
}
