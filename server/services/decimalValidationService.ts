import {
  getUnitPrecisionPolicy,
  parseCanonicalDecimalQuantity,
  resolveBatchQuantityInput,
} from '../../src/domain/batchIntegrity';
import type { BatchUnit, ExactDecimalQuantity } from '../../src/types';

export class ExactQuantityValidationError extends Error {
  readonly code: string;
  readonly messageAr: string;
  readonly messageEn: string;

  constructor(code: string, messageAr: string, messageEn: string) {
    super(`${code}: ${messageEn}`);
    this.name = 'ExactQuantityValidationError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
  }
}

export interface ValidatedDatabaseQuantity {
  numericProjection: number;
  contract: ExactDecimalQuantity;
}

/**
 * Computes the canonical decimal scale (number of fractional digits after the decimal point)
 * from a canonical decimal string (e.g. "40" -> 0, "0.75" -> 2, "0" -> 0).
 */
export function computeCanonicalDecimalScale(canonicalText: string): number {
  const trimmed = canonicalText.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new ExactQuantityValidationError(
      'INVALID_CANONICAL_DECIMAL',
      'النص المعياري للكمية غير صالح لحساب المقياس العشري.',
      `Invalid canonical decimal text "${canonicalText}" when computing decimal scale.`
    );
  }
  const dotIdx = trimmed.indexOf('.');
  return dotIdx >= 0 ? trimmed.length - dotIdx - 1 : 0;
}

/**
 * Reuses the authoritative client/domain canonical decimal engine to validate
 * raw string or numeric quantities BEFORE PostgreSQL insertion.
 * Zero and negative quantities are strictly rejected for production, lot receipt,
 * distribution, and material consumption.
 * Never relies on PostgreSQL NUMERIC(18,6) rounding to enforce precision policy.
 */
export function prepareQuantityForPostgres(
  rawInput: string | number,
  unit: BatchUnit,
  role: 'produced' | 'distribution'
): ValidatedDatabaseQuantity {
  const parsed = parseCanonicalDecimalQuantity(rawInput, unit, role);
  if (!parsed.ok) {
    throw new ExactQuantityValidationError(parsed.code, parsed.messageAr, parsed.messageEn);
  }
  return {
    numericProjection: parsed.numericProjection,
    contract: parsed.contract,
  };
}

/**
 * Verifies an ExactDecimalQuantity contract read from PostgreSQL rows
 * (NUMERIC(18,6) string + BIGINT atomic string + stored raw/canonical/scale).
 *
 * When `allowZero` is explicitly true (only valid for remaining lot stock after
 * full consumption), verifies exact zero-stock contract integrity (`0`, scale `0`,
 * atomic `'0'`, valid policy-compliant zero rawText). Zero remains strictly
 * rejected whenever `allowZero` is false/omitted.
 */
export function reconstructAndVerifyPostgresQuantity(params: {
  numericColumnValue: string | number;
  rawText: string;
  canonicalText: string;
  decimalScale: number;
  atomicValue: string;
  unit: BatchUnit;
  role: 'produced' | 'distribution';
  allowZero?: boolean;
}): ValidatedDatabaseQuantity {
  const numericProjection =
    typeof params.numericColumnValue === 'number'
      ? params.numericColumnValue
      : params.numericColumnValue.trim() === ''
        ? Number.NaN
        : Number(params.numericColumnValue);

  const atomicStr = String(params.atomicValue);
  const contract: ExactDecimalQuantity = {
    raw: params.rawText,
    canonicalText: params.canonicalText,
    unit: params.unit,
    decimalScale: params.decimalScale,
    atomicValue: atomicStr,
  };

  if (params.allowZero === true && atomicStr === '0') {
    const policy = getUnitPrecisionPolicy(params.unit);
    if (!policy) {
      throw new ExactQuantityValidationError(
        'INVALID_REMAINING_QUANTITY',
        `وحدة القياس "${String(params.unit)}" غير مدعومة.`,
        `Measurement unit "${String(params.unit)}" is not supported.`
      );
    }

    const numericIsExactZero =
      typeof params.numericColumnValue === 'number'
        ? params.numericColumnValue === 0 && !Object.is(params.numericColumnValue, -0)
        : /^0+(?:\.0+)?$/.test(params.numericColumnValue.trim());

    const rawTrimmed = typeof params.rawText === 'string' ? params.rawText.trim() : '';
    const zeroRawMatch = /^(?:\+)?(?:0+(?:\.(0+))?|\.(0+))$/.exec(rawTrimmed);
    const rawFracLength = (zeroRawMatch?.[1] ?? zeroRawMatch?.[2] ?? '').length;
    const zeroRawValid =
      Boolean(zeroRawMatch) &&
      (!policy.integerOnly
        ? rawFracLength <= policy.maxDecimals
        : !rawTrimmed.includes('.'));

    if (
      !numericIsExactZero ||
      numericProjection !== 0 ||
      params.canonicalText !== '0' ||
      !Number.isInteger(params.decimalScale) ||
      params.decimalScale !== 0 ||
      !zeroRawValid
    ) {
      throw new ExactQuantityValidationError(
        'INVALID_REMAINING_QUANTITY',
        'عدم اتساق بيانات العقد العشري للمخزون المتبقي الصفري.',
        'Inconsistent zero remaining stock quantity contract metadata.'
      );
    }

    return {
      numericProjection: 0,
      contract,
    };
  }

  const resolved = resolveBatchQuantityInput(numericProjection, contract, params.unit, params.role);
  if (!resolved.ok) {
    throw new ExactQuantityValidationError(resolved.code, resolved.messageAr, resolved.messageEn);
  }

  return {
    numericProjection,
    contract,
  };
}
