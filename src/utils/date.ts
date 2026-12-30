import type { ExpiryStatus } from '../types';

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parses an ISO date-only string (YYYY-MM-DD) into numeric UTC epoch day index.
 * Using UTC integer day numbers eliminates timezone shift and DST off-by-one bugs.
 */
export function parseDateOnlyToDayNumber(dateStr: string | null | undefined): number | null {
  if (!dateStr || typeof dateStr !== 'string') {
    return null;
  }
  const match = DATE_ONLY_REGEX.exec(dateStr.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }

  return Math.floor(utcDate.getTime() / 86_400_000);
}

export function isValidDateOnly(dateStr: string | null | undefined): boolean {
  return parseDateOnlyToDayNumber(dateStr) !== null;
}

/**
 * Returns today's local calendar date formatted strictly as YYYY-MM-DD.
 */
export function getTodayDateOnly(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Computes exact calendar day difference: targetDate - baseDate.
 * Positive means targetDate is in the future relative to baseDate.
 * Zero means targetDate is today.
 * Negative means targetDate has passed.
 */
export function diffDaysDateOnly(targetDate: string, baseDate: string): number | null {
  const targetDay = parseDateOnlyToDayNumber(targetDate);
  const baseDay = parseDateOnlyToDayNumber(baseDate);
  if (targetDay === null || baseDay === null) {
    return null;
  }
  return targetDay - baseDay;
}

/**
 * Evaluates batch/product expiration status using strict date-only logic.
 * - If expirationDate is missing -> 'missing_expiry'
 * - If productionDate or expirationDate is malformed or expirationDate < productionDate -> 'invalid_dates'
 * - If remainingDays < 0 -> 'expired'
 * - If 0 <= remainingDays <= warningDays -> 'expiring_soon'
 * - If remainingDays > warningDays -> 'valid'
 */
export function evaluateExpiryStatus(
  productionDate: string,
  expirationDate: string | null | undefined,
  warningDays: number,
  referenceDate: string = getTodayDateOnly()
): { status: ExpiryStatus; daysRemaining: number | null } {
  if (!expirationDate) {
    return { status: 'missing_expiry', daysRemaining: null };
  }

  const prodDay = parseDateOnlyToDayNumber(productionDate);
  const expDay = parseDateOnlyToDayNumber(expirationDate);
  const refDay = parseDateOnlyToDayNumber(referenceDate);

  if (prodDay === null || expDay === null || refDay === null || expDay < prodDay) {
    return { status: 'invalid_dates', daysRemaining: null };
  }

  const daysRemaining = expDay - refDay;
  const threshold = Math.max(0, Math.floor(warningDays));

  if (daysRemaining < 0) {
    return { status: 'expired', daysRemaining };
  }
  if (daysRemaining <= threshold) {
    return { status: 'expiring_soon', daysRemaining };
  }
  return { status: 'valid', daysRemaining };
}

const ISO_TIMESTAMP_WITH_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const NS_PER_MS = 1_000_000n;
const NS_PER_DAY = 86_400_000n * NS_PER_MS;

export type ParsedIsoTimestampResult =
  | {
      ok: true;
      epochMs: number;
      epochNs: bigint;
      utcDayNumber: number;
      tzOffsetMinutes: number;
      tzLabel: string;
      normalizedUtc: string;
      raw: string;
    }
  | { ok: false; reason: string };

export function getUtcDayNumberFromEpochNs(epochNs: bigint): number {
  if (epochNs >= 0n) {
    return Number(epochNs / NS_PER_DAY);
  }
  return -Number((-epochNs + NS_PER_DAY - 1n) / NS_PER_DAY);
}

/**
 * Strictly validates an ISO-8601 timestamp with explicit timezone (`Z` or `±HH:MM`)
 * and real calendar/clock semantics, preserving full declared sub-second precision up to
 * 9 fractional digits (nanoseconds) via BigInt epochNs without silent millisecond truncation.
 * Never fabricates missing timezones or alters the caller's raw stored string.
 */
export function parseIsoTimestampWithTimezone(
  ts: string | null | undefined
): ParsedIsoTimestampResult {
  if (!ts || typeof ts !== 'string') {
    return { ok: false, reason: 'Timestamp must be a non-empty string.' };
  }
  const trimmed = ts.trim();
  const match = ISO_TIMESTAMP_WITH_TZ_REGEX.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      reason:
        'Timestamp must be valid ISO-8601 format with up to 9 fractional digits and explicit timezone (Z or ±HH:MM).',
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracRaw = match[7] ?? '';
  const tzToken = match[8];
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : 0;
  const tzMinute = match[11] ? Number(match[11]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, reason: 'Timestamp calendar month or day out of range.' };
  }
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return { ok: false, reason: 'Timestamp calendar date does not exist.' };
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return { ok: false, reason: 'Timestamp clock hour, minute, or second out of range.' };
  }
  if (tzSign && (tzHour > 23 || tzMinute > 59)) {
    return { ok: false, reason: 'Timestamp timezone offset out of range.' };
  }

  const baseEpochMs = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(baseEpochMs)) {
    return { ok: false, reason: 'Timestamp failed UTC epoch calculation.' };
  }
  const tzOffsetMinutes = tzSign
    ? (tzSign === '+' ? 1 : -1) * (tzHour * 60 + tzMinute)
    : 0;
  const utcWholeMs = baseEpochMs - tzOffsetMinutes * 60_000;
  const fracNs = fracRaw ? BigInt(fracRaw.padEnd(9, '0')) : 0n;
  const epochNs = BigInt(utcWholeMs) * NS_PER_MS + fracNs;
  const epochMs = utcWholeMs + Number(fracNs / NS_PER_MS);

  return {
    ok: true,
    epochMs,
    epochNs,
    utcDayNumber: getUtcDayNumberFromEpochNs(epochNs),
    tzOffsetMinutes,
    tzLabel: tzToken === 'Z' ? 'UTC' : tzToken,
    normalizedUtc: new Date(utcWholeMs).toISOString().replace(/\.000Z$/, `.${fracRaw.padEnd(3, '0')}Z`),
    raw: ts,
  };
}

export function isValidIsoTimestampWithTimezone(ts: string | null | undefined): boolean {
  return parseIsoTimestampWithTimezone(ts).ok;
}

const OFFSET_POLICY_REGEX = /^([+-])(\d{2}):(\d{2})$/;

function formatDateFromOffsetMs(utcWholeMs: number, offsetMinutes: number): string {
  const shifted = new Date(utcWholeMs + offsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export type ResolvedTimestampCalendarDateResult =
  | {
      ok: true;
      localDate: string;
      localDayNumber: number;
      epochNs: bigint;
      epochMs: number;
      timezonePolicy: string;
      normalizedUtc: string;
    }
  | {
      ok: false;
      reason: string;
    };

/**
 * Resolves the exact calendar date (YYYY-MM-DD) for an ISO-8601 timestamp using an explicit
 * timezone policy: either a caller-specified IANA timezone (e.g. 'Asia/Hebron', 'UTC') or
 * numeric offset ('Z', '±HH:MM'), or if omitted, the explicit offset embedded in `ts`.
 */
export function resolveTimestampCalendarDate(
  ts: string | null | undefined,
  timezonePolicy?: string | null
): ResolvedTimestampCalendarDateResult {
  const parsed = parseIsoTimestampWithTimezone(ts);
  if (!parsed.ok) {
    return parsed;
  }

  const utcWholeMs = parsed.epochMs;
  const explicitPolicy = timezonePolicy?.trim() || null;

  let localDate: string;
  let resolvedPolicy: string;

  if (explicitPolicy === null) {
    localDate = formatDateFromOffsetMs(utcWholeMs, parsed.tzOffsetMinutes);
    resolvedPolicy = parsed.tzLabel;
  } else if (explicitPolicy === 'Z' || explicitPolicy.toUpperCase() === 'UTC') {
    localDate = formatDateFromOffsetMs(utcWholeMs, 0);
    resolvedPolicy = 'UTC';
  } else {
    const offsetMatch = OFFSET_POLICY_REGEX.exec(explicitPolicy);
    if (offsetMatch) {
      const sign = offsetMatch[1] === '+' ? 1 : -1;
      const hours = Number(offsetMatch[2]);
      const mins = Number(offsetMatch[3]);
      if (hours > 23 || mins > 59) {
        return { ok: false, reason: `Timezone offset "${explicitPolicy}" is out of range.` };
      }
      localDate = formatDateFromOffsetMs(utcWholeMs, sign * (hours * 60 + mins));
      resolvedPolicy = explicitPolicy;
    } else {
      try {
        const dtf = new Intl.DateTimeFormat('en-CA', {
          timeZone: explicitPolicy,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        });
        const parts = dtf.formatToParts(new Date(utcWholeMs));
        const year = parts.find((p) => p.type === 'year')?.value;
        const month = parts.find((p) => p.type === 'month')?.value;
        const day = parts.find((p) => p.type === 'day')?.value;
        if (!year || !month || !day) {
          return {
            ok: false,
            reason: `Failed to format calendar date under timezone "${explicitPolicy}".`,
          };
        }
        localDate = `${year}-${month}-${day}`;
        resolvedPolicy = explicitPolicy;
      } catch {
        return {
          ok: false,
          reason: `Unsupported or invalid timezone policy "${explicitPolicy}".`,
        };
      }
    }
  }

  const localDayNumber = parseDateOnlyToDayNumber(localDate);
  if (localDayNumber === null) {
    return {
      ok: false,
      reason: `Resolved calendar date "${localDate}" is invalid under timezone "${resolvedPolicy}".`,
    };
  }

  return {
    ok: true,
    localDate,
    localDayNumber,
    epochNs: parsed.epochNs,
    epochMs: parsed.epochMs,
    timezonePolicy: resolvedPolicy,
    normalizedUtc: parsed.normalizedUtc,
  };
}

/**
 * Compares two ISO-8601 timestamps with explicit timezones by exact chronological nanosecond instant.
 * Never treats distinct fractional-second timestamps (up to 9 digits) as equivalent.
 * Returns null if either timestamp is invalid.
 */
export function compareIsoInstants(
  a: string | null | undefined,
  b: string | null | undefined
): number | null {
  const parsedA = parseIsoTimestampWithTimezone(a);
  const parsedB = parseIsoTimestampWithTimezone(b);
  if (!parsedA.ok || !parsedB.ok) {
    return null;
  }
  if (parsedA.epochNs < parsedB.epochNs) return -1;
  if (parsedA.epochNs > parsedB.epochNs) return 1;
  return 0;
}
