// MSGR-34.4-DESKTOP: calendar-days.ts, the ONE owner of the local-calendar cutoffs (today / yesterday / 2-6 days / 7+ days, and
// "another year"), and chats-boundary.ts timeLabel built on it. The zone is America/New_York, NOT UTC, so a UTC-getter
// implementation, a 24-hour "yesterday" and a missing DST rounding all fail here (chats.test.mjs covers the UTC zone).
// The zone is set before any import; node:test runs each file in its own process, so it never leaks into a UTC suite.
process.env.TZ = 'America/New_York';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { calendarBucket } from '../dist/main/calendar-days.js';
import { timeLabel } from '../dist/main/chats-boundary.js';

const local = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const now = local(2026, 12, 10, 15, 0); // Thursday
const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');

test('MSGR-34.4 AC2 buckets: today, yesterday by calendar day, 2-6 days, 7+ days, and another year', () => {
  assert.equal(calendarBucket(local(2026, 12, 10, 0, 0), now).bucket, 'today');
  assert.equal(calendarBucket(now + 3_600_000, now).bucket, 'today', 'a clock ahead of ours reads as today');
  const lateYesterday = local(2026, 12, 9, 23, 30);
  assert.ok(now - lateYesterday < 24 * 3_600_000, 'under 24 hours ago');
  assert.equal(new Date(lateYesterday).toISOString().slice(0, 10), '2026-12-10', 'and on the 10th in UTC, so only local-day logic reads yesterday');
  assert.equal(calendarBucket(lateYesterday, now).bucket, 'yesterday');
  assert.equal(calendarBucket(local(2026, 12, 9, 0, 0), now).bucket, 'yesterday');
  assert.equal(calendarBucket(local(2026, 12, 8, 14, 2), now).bucket, 'days2to6');
  assert.equal(calendarBucket(local(2026, 12, 4, 14, 2), now).bucket, 'days2to6');
  assert.equal(calendarBucket(local(2026, 12, 3, 14, 2), now).bucket, 'days7plus');
  assert.deepEqual({ ...calendarBucket(local(2026, 12, 3, 14, 2), now) }, { bucket: 'days7plus', otherYear: false });
  assert.deepEqual({ ...calendarBucket(local(2025, 12, 6, 14, 2), now) }, { bucket: 'days7plus', otherYear: true });
  assert.equal(calendarBucket(local(2026, 1, 2, 9, 0), now).otherYear, false, 'January of this year is this year');
  assert.ok(Object.isFrozen(calendarBucket(now, now)), 'the answer is frozen');
});

test('MSGR-34.4 AC1 timeLabel in the same zone: 14:02, Yesterday, Mon, Fri, Dec 3, Dec 6, 2025', () => {
  assert.equal(timeLabel(null, now), '');
  assert.equal(timeLabel(local(2026, 12, 10, 14, 2), now), '14:02');
  assert.equal(timeLabel(local(2026, 12, 9, 23, 30), now), 'Yesterday');
  assert.equal(timeLabel(local(2026, 12, 7, 14, 2), now), 'Mon');
  assert.equal(timeLabel(local(2026, 12, 4, 14, 2), now), 'Fri');
  assert.equal(timeLabel(local(2026, 12, 3, 14, 2), now), 'Dec 3');
  assert.equal(timeLabel(local(2025, 12, 6, 14, 2), now), 'Dec 6, 2025');
});

test('MSGR-34.4 DST: a spring-forward (23 h) or fall-back (25 h) day still counts as one calendar day', () => {
  const afterFallBack = local(2026, 11, 2, 12, 0); // 2026-11-01 was the 25-hour day
  assert.equal(calendarBucket(local(2026, 11, 1, 12, 0), afterFallBack).bucket, 'yesterday', 'a 25 h midnight gap is still ONE day');
  assert.equal(calendarBucket(local(2026, 10, 27, 12, 0), afterFallBack).bucket, 'days2to6');
  assert.equal(calendarBucket(local(2026, 10, 26, 12, 0), afterFallBack).bucket, 'days7plus');
  const afterSpringForward = local(2026, 3, 9, 12, 0); // 2026-03-08 was the 23-hour day
  assert.equal(calendarBucket(local(2026, 3, 8, 12, 0), afterSpringForward).bucket, 'yesterday', 'a 23 h midnight gap is still ONE day');
  assert.equal(calendarBucket(local(2026, 3, 2, 12, 0), afterSpringForward).bucket, 'days7plus');
});

test('MSGR-34.4 AC2 the module is import-free and DOM-free, and runs in a bare realm (as a sandboxed renderer would load it)', async () => {
  const source = await read('../src/main/calendar-days.ts');
  assert.doesNotMatch(source, /^\s*import[\s{*'"]/m, 'no import statement');
  assert.doesNotMatch(source, /\bimport\s*\(|require\(|document|window|electron|node:|\bprocess\b|Date\.now/);
  const compiled = await read('../dist/main/calendar-days.js');
  const exports = compiled.match(/^export .*/gm) ?? [];
  assert.ok(exports.length > 0 && exports.every((line) => /^export (function|const) /.test(line)), 'only export function / export const forms');
  assert.doesNotMatch(compiled, /^\s*import\b|\brequire\(/m, 'the compiled module imports nothing');
  const script = compiled.replace(/^export /gm, '');
  for (const at of [local(2026, 12, 10, 14, 2), local(2026, 12, 9, 23, 30), local(2026, 12, 5, 9, 0), local(2026, 12, 3, 14, 2), local(2025, 12, 6, 14, 2)]) {
    const bare = runInNewContext(`${script}\ncalendarBucket(at, now)`, { at, now });
    const direct = calendarBucket(at, now);
    assert.deepEqual([bare.bucket, bare.otherYear], [direct.bucket, direct.otherYear], new Date(at).toISOString());
  }
});

test('MSGR-34.4 the cutoffs have ONE owner: chats-boundary.ts holds no day math of its own and calls calendarBucket', async () => {
  const boundary = await read('../src/main/chats-boundary.ts');
  assert.doesNotMatch(boundary, /86_400_000|midnight\(/);
  assert.match(boundary, /import \{ calendarBucket \} from '\.\/calendar-days\.js'/);
});

test('MSGR-34.4 calendar-days.ts logs nothing and reaches no diagnostics, native or key-adjacent seam', async () => {
  assert.doesNotMatch(await read('../src/main/calendar-days.ts'), /console\.|diagnostics|native-boundary|link-native|electron/);
});
