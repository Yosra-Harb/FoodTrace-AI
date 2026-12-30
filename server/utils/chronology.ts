import {
  parseDateOnlyToDayNumber,
  parseIsoTimestampWithTimezone,
  resolveTimestampCalendarDate,
  type ResolvedTimestampCalendarDateResult,
} from '../../src/utils/date';

/** FT-106. Strictly resolve a single, verified database clock response. */
export function resolveVerifiedDatabaseCalendar(
  result: { command: string; rowCount: number | null; rows: readonly { db_now?: unknown }[] },
  timezonePolicy: string
): ResolvedTimestampCalendarDateResult {
  if (result.command !== 'SELECT' || result.rowCount !== 1 || result.rows.length !== 1) {
    return { ok: false, reason: 'Expected exactly one database clock row.' };
  }
  const clock = result.rows[0]?.db_now;
  const iso = clock instanceof Date && Number.isFinite(clock.getTime())
    ? clock.toISOString()
    : typeof clock === 'string' ? clock : null;
  return resolveTimestampCalendarDate(iso, timezonePolicy);
}

/** FT-107. DATE-only dispatch requires the complete evidence set to predate the UTC day. */
export function evidenceStrictlyPrecedesDispatchDay(
  dispatchDate: string,
  evidenceTimes: readonly (string | null | undefined)[],
  observationDates: readonly string[]
): boolean {
  const dispatchDay = parseDateOnlyToDayNumber(dispatchDate);
  if (dispatchDay === null || evidenceTimes.length === 0 || observationDates.length === 0) return false;
  return evidenceTimes.every((time) => {
    const parsed = parseIsoTimestampWithTimezone(time);
    return parsed.ok && parsed.utcDayNumber < dispatchDay;
  }) && observationDates.every((date) => {
    const day = parseDateOnlyToDayNumber(date);
    return day !== null && day < dispatchDay;
  });
}
