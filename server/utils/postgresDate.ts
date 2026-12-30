import { isValidDateOnly, parseIsoTimestampWithTimezone } from '../../src/utils/date';

export class DateIntegrityError extends Error {
  readonly code = 'INVALID_DATE_VALUE';

  constructor(message: string) {
    super(message);
    this.name = 'DateIntegrityError';
  }
}

/**
 * Type parser for PostgreSQL DATE (OID 1082).
 * Preserves calendar dates strictly as YYYY-MM-DD strings without constructing
 * a JavaScript Date or converting to UTC timestamps.
 */
export function parsePgDateOidValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!isValidDateOnly(trimmed)) {
    throw new DateIntegrityError(
      `Invalid PostgreSQL DATE value encountered: "${rawValue}". Expected strict YYYY-MM-DD calendar date.`
    );
  }
  return trimmed;
}

/**
 * Normalizes a PostgreSQL DATE value (YYYY-MM-DD string, or a driver-constructed local Date)
 * to a strict YYYY-MM-DD calendar date string without UTC conversion.
 * Rejects ISO-8601 timestamp strings so UTC timestamps are never silently truncated into calendar dates.
 */
export function toDateOnlyString(val: string | Date, fieldName: string = 'date'): string {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!isValidDateOnly(trimmed)) {
      throw new DateIntegrityError(
        `Calendar date field "${fieldName}" must be a valid YYYY-MM-DD string (received "${val}").`
      );
    }
    return trimmed;
  }

  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) {
      throw new DateIntegrityError(`Calendar date field "${fieldName}" received an invalid Date object.`);
    }
    // pg's default DATE parser constructs local-time Date(year, monthIndex, day).
    // Reading local calendar getters preserves the calendar date across UTC, Asia/Hebron, and all offsets,
    // whereas toISOString() would shift positive-offset midnight dates backward by one day.
    const year = String(val.getFullYear()).padStart(4, '0');
    const month = String(val.getMonth() + 1).padStart(2, '0');
    const day = String(val.getDate()).padStart(2, '0');
    const formatted = `${year}-${month}-${day}`;
    if (!isValidDateOnly(formatted)) {
      throw new DateIntegrityError(
        `Calendar date field "${fieldName}" produced an invalid calendar date "${formatted}".`
      );
    }
    return formatted;
  }

  throw new DateIntegrityError(`Calendar date field "${fieldName}" has unsupported value type.`);
}

export function toOptionalDateOnlyString(
  val: string | Date | null | undefined,
  fieldName: string = 'date'
): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  return toDateOnlyString(val, fieldName);
}

/**
 * Formats TIMESTAMPTZ database values separately from calendar DATE values.
 */
export function toTimestamptzIsoString(val: string | Date, fieldName: string = 'timestamp'): string {
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) {
      throw new DateIntegrityError(`TIMESTAMPTZ field "${fieldName}" received an invalid Date object.`);
    }
    return val.toISOString();
  }
  if (typeof val === 'string') {
    const parsed = parseIsoTimestampWithTimezone(val.trim());
    if (parsed.ok) {
      return val.trim();
    }
    // PostgreSQL text representations like "2026-06-01 12:00:00+00" can still be parsed if valid Date
    const fallback = new Date(val);
    if (!Number.isNaN(fallback.getTime())) {
      return fallback.toISOString();
    }
  }
  throw new DateIntegrityError(`TIMESTAMPTZ field "${fieldName}" has an invalid timestamp value.`);
}

export function toOptionalTimestamptzIsoString(
  val: string | Date | null | undefined,
  fieldName: string = 'timestamp'
): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  return toTimestamptzIsoString(val, fieldName);
}
