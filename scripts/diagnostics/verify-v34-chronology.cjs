// Reproducible dependency-light diagnostics for the actual production date/chronology helpers.
// Requires Node and an available TypeScript compiler, not Vitest or PostgreSQL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'foodtrace-chronology-'));
let passed = 0, total = 0;
function test(name, fn) {
  total++;
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}
try {
  const local = path.join(root, 'node_modules/typescript/bin/tsc');
  const args = ['--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'commonjs', '--outDir', temp, 'src/utils/date.ts', 'server/utils/chronology.ts'];
  const build = fs.existsSync(local)
    ? spawnSync(process.execPath, [local, ...args], { cwd: root, stdio: 'inherit' })
    : spawnSync(process.platform === 'win32' ? 'tsc.cmd' : 'tsc', args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (build.error || build.status !== 0) throw new Error('TypeScript helper compilation not executed or failed; install or expose tsc.');
  const { parseIsoTimestampWithTimezone: parse, resolveTimestampCalendarDate: resolve } = require(path.join(temp, 'src/utils/date.js'));
  const { resolveVerifiedDatabaseCalendar: clock, evidenceStrictlyPrecedesDispatchDay: before } = require(path.join(temp, 'server/utils/chronology.js'));
  for (const [raw, normalized] of [
    ['2026-06-01T03:04:05.123456789+03:00', '2026-06-01T00:04:05.123456789Z'],
    ['2026-06-01T23:59:59.123456-02:00', '2026-06-02T01:59:59.123456Z'],
    ['2026-06-01T00:00:00.1Z', '2026-06-01T00:00:00.100Z'],
    ['2026-06-01T00:00:00.12Z', '2026-06-01T00:00:00.120Z'],
    ['2026-06-01T00:00:00Z', '2026-06-01T00:00:00.000Z'],
    ['1969-12-31T23:59:59.999999999Z', '1969-12-31T23:59:59.999999999Z'],
    ['2026-06-01T00:00:00.000000001Z', '2026-06-01T00:00:00.000000001Z'],
  ]) test('FT109 ' + raw, () => { const p = parse(raw); assert(p.ok); assert.equal(p.normalizedUtc, normalized); const q = parse(p.normalizedUtc); assert(q.ok); assert.equal(q.epochNs, p.epochNs); });
  test('FT109 negative epoch calendar', () => assert.equal(resolve('1969-12-31T23:59:59.999999999Z', 'UTC').localDate, '1969-12-31'));
  const r = x => ({ command: 'SELECT', rowCount: 1, rows: [{ db_now: x }] });
  for (const [x, tz, date] of [
    ['2026-06-05T23:30:00Z', 'UTC', '2026-06-05'], ['2026-06-05T23:30:00Z', 'Asia/Gaza', '2026-06-06'],
    ['2026-06-05T23:30:00Z', '+02:00', '2026-06-06'], ['2026-06-06T00:30:00Z', '-02:00', '2026-06-05'],
    [new Date('2026-06-05T23:30:00Z'), 'UTC', '2026-06-05'],
  ]) test('FT106 valid clock ' + tz, () => { const q = clock(r(x), tz); assert(q.ok); assert.equal(q.localDate, date); });
  for (const [name, result, tz] of [
    ['missing', { command: 'SELECT', rowCount: 0, rows: [] }, 'UTC'],
    ['multiple', { command: 'SELECT', rowCount: 2, rows: [{ db_now: '2026-06-05T23:30:00Z' }, { db_now: '2026-06-05T23:30:00Z' }] }, 'UTC'],
    ['tag', { ...r('2026-06-05T23:30:00Z'), command: 'UPDATE' }, 'UTC'],
    ['rowcount', { ...r('2026-06-05T23:30:00Z'), rowCount: 0 }, 'UTC'],
    ['malformed', r('2026-02-30T00:00:00Z'), 'UTC'], ['zoneless', r('2026-06-05T23:30:00'), 'UTC'],
    ['invalid date', r(new Date(NaN)), 'UTC'], ['bad timezone', r('2026-06-05T23:30:00Z'), 'BAD/ZONE'], ['null', r(null), 'UTC'],
  ]) test('FT106 reject ' + name, () => assert.equal(clock(result, tz).ok, false));
  for (const [name, dates, obs, expected] of [
    ['prior day', ['2026-06-02T23:59:59.999999999Z'], ['2026-06-02'], true],
    ['same day', ['2026-06-03T00:00:00Z'], ['2026-06-02'], false],
    ['later recorded', ['2026-06-01T08:00:00Z', '2026-06-04T09:00:00Z'], ['2026-06-01'], false],
    ['missing time', [undefined], ['2026-06-02'], false],
    ['invalid observation', ['2026-06-02T00:00:00Z'], ['2026-02-30'], false],
    ['later observation', ['2026-06-02T00:00:00Z'], ['2026-06-03'], false],
    ['offset boundary', ['2026-06-02T23:00:00-02:00'], ['2026-06-02'], false],
    ['no evidence', [], ['2026-06-02'], false], ['no observations', ['2026-06-02T00:00:00Z'], [], false],
  ]) test('FT107 ' + name, () => assert.equal(before('2026-06-03', dates, obs), expected));
  console.log(`${passed}/${total} diagnostic tests passed (helpers only; not full service/DB tests).`);
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { fs.rmSync(temp, { recursive: true, force: true }); }
