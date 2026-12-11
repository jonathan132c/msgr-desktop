// MSGR-34.3-DESKTOP: src/main/time-gaps.ts, the ONE owner of the transcript's time-gap rule and its day-and-time separator label,
// built on calendar-days.ts (MSGR-34.4). The zone is America/New_York, set before any import (node:test runs each file in its
// own process), so a UTC-getter implementation or a 24-hour "yesterday" fails here.
process.env.TZ = 'America/New_York';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { dayTimeLabel, gapPx, pauseAfterMs, spacingRule, timeGapRows, timeGapsResponseOk, wideAfterMs } from '../dist/main/time-gaps.js';

const local = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const now = local(2026, 12, 10, 15, 0);
const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');
const t = local(2026, 12, 10, 9, 0);

test('MSGR-34.3 AC1 the pinned now is a Thursday in a zone that is not UTC', () => {
  assert.equal(new Date(now).getDay(), 4);
  assert.equal(new Date(now).getTimezoneOffset(), 300);
});

test('MSGR-34.3 AC1 spacingRule: 19 min 59 s default, 20 min wide (12 px), exactly 2 h wide, 2 h 0 min 1 s pause (20 px, labelled), first message labelled', () => {
  assert.deepEqual({ ...spacingRule(t, t + 1_199_000) }, { gap: 'default', label: false });
  assert.deepEqual({ ...spacingRule(t, t + 1_200_000) }, { gap: 'wide', label: false });
  assert.deepEqual({ ...spacingRule(t, t + 7_200_000) }, { gap: 'wide', label: false }, 'the upper bound is strict: exactly 2 h is still wide');
  assert.deepEqual({ ...spacingRule(t, t + 7_201_000) }, { gap: 'pause', label: true });
  assert.deepEqual({ ...spacingRule(null, t) }, { gap: 'pause', label: true });
  assert.equal(wideAfterMs, 20 * 60_000);
  assert.equal(pauseAfterMs, 2 * 3_600_000);
  assert.deepEqual({ ...gapPx }, { wide: 12, pause: 20 });
  assert.equal(Object.isFrozen(gapPx), true);
  assert.equal(Object.isFrozen(spacingRule(t, t)), true);
});

test('MSGR-34.3 AC1 spacingRule: an equal or earlier timestamp (an out-of-order sender clock) is the default gap', () => {
  assert.equal(spacingRule(t, t).gap, 'default');
  assert.equal(spacingRule(t, t - 3 * 3_600_000).gap, 'default');
  assert.equal(spacingRule(t, t - 3 * 3_600_000).label, false);
});

test('MSGR-34.3 AC1 timeGapRows: row 0 follows `before`, every later row its predecessor', () => {
  const rows = timeGapRows([{ at: t }, { at: t + 60_000 }, { at: t + 60_000 + wideAfterMs }, { at: t + 60_000 + wideAfterMs + pauseAfterMs + 1 }], t - 60_000, now);
  assert.deepEqual(rows.map((r) => r.gapAbove), ['default', 'default', 'wide', 'pause']);
  assert.deepEqual(rows.map((r) => r.dayLabel !== ''), [false, false, false, true]);
  assert.equal(timeGapRows([{ at: t }], null, now)[0].gapAbove, 'pause', 'no message before the window: the conversation starts here');
  assert.equal(timeGapRows([{ at: t }], t - pauseAfterMs - 1, now)[0].gapAbove, 'pause', 'a window cut mid-conversation is labelled only past 2 h');
  assert.equal(timeGapRows([{ at: t }], t - pauseAfterMs, now)[0].gapAbove, 'wide');
  assert.equal(timeGapRows([{ at: t }], t - 60_000, now)[0].dayLabel, '');
  assert.deepEqual([...timeGapRows([], null, now)], []);
});

test('MSGR-34.3 AC2 dayTimeLabel on a pinned Thursday 2026-12-10 15:00: Today, Yesterday, weekday, weekday + date, with the year only in another year', () => {
  assert.equal(dayTimeLabel(local(2026, 12, 10, 14, 2), now), 'Today \u00b7 14:02');
  assert.equal(dayTimeLabel(local(2026, 12, 9, 23, 30), now), 'Yesterday \u00b7 23:30', 'under 24 h ago, but the previous calendar day');
  assert.equal(dayTimeLabel(local(2026, 12, 7, 14, 2), now), 'Monday \u00b7 14:02');
  assert.equal(dayTimeLabel(local(2026, 12, 4, 14, 2), now), 'Friday \u00b7 14:02', '6 days ago is still the weekday form');
  assert.equal(dayTimeLabel(local(2026, 12, 3, 14, 2), now), 'Thursday, Dec 3 \u00b7 14:02', '7 days ago: the date, no leading zero');
  assert.equal(dayTimeLabel(local(2025, 12, 6, 14, 2), now), 'Saturday, Dec 6, 2025 \u00b7 14:02');
  assert.equal(dayTimeLabel(local(2026, 1, 1, 9, 5), local(2026, 1, 2, 8, 0)), 'Yesterday \u00b7 09:05', 'a new year does not add the year to Yesterday');
  assert.equal(dayTimeLabel(local(2026, 12, 10, 0, 0), now), 'Today \u00b7 00:00', 'midnight is 00:00 (24-hour, two digits)');
  assert.deepEqual([...dayTimeLabel(local(2026, 12, 10, 14, 2), now).slice(5, 8)].map((c) => c.charCodeAt(0)), [0x20, 0xb7, 0x20], 'U+00B7 flanked by spaces');
});

test('MSGR-34.3 AC2 the label follows the local calendar across a DST change (a 23 h day is still one day)', () => {
  const after = local(2026, 3, 8, 15, 0); // US spring forward: 2026-03-08 has 23 hours
  assert.equal(dayTimeLabel(local(2026, 3, 7, 23, 30), after), 'Yesterday \u00b7 23:30');
  assert.equal(dayTimeLabel(local(2026, 3, 6, 10, 0), after), 'Friday \u00b7 10:00');
});

test('MSGR-34.3 AC2 every label the formatter makes passes the dispatcher grammar, and nothing else does', () => {
  const ok = (label, gapAbove = 'pause') => timeGapsResponseOk('messages.list', { found: true, gapAbove, dayLabel: label });
  for (const at of [local(2026, 12, 10, 14, 2), local(2026, 12, 9, 23, 30), local(2026, 12, 7, 14, 2), local(2026, 12, 3, 14, 2), local(2025, 12, 6, 14, 2)]) assert.equal(ok(dayTimeLabel(at, now)), true, dayTimeLabel(at, now));
  for (const bad of ['', 'Today', 'Today - 14:02', 'Someday \u00b7 14:02', 'Today \u00b7 14:2', 'Today \u00b7 14:02 ', 'Thursday, Dec 03 \u00b7 14:02', '1765000000000', 'Today \u00b7 14:02\n']) assert.equal(ok(bad), false, JSON.stringify(bad));
  assert.equal(ok('', 'default'), true);
  assert.equal(ok('', 'wide'), true);
  assert.equal(ok('Today \u00b7 14:02', 'wide'), false);
  assert.equal(timeGapsResponseOk('messages.list', { found: false, gapAbove: '', dayLabel: '' }), true);
  assert.equal(timeGapsResponseOk('messages.list', { found: false, gapAbove: 'pause', dayLabel: 'Today \u00b7 14:02' }), false);
  assert.equal(timeGapsResponseOk('messages.list', { found: true, gapAbove: undefined, dayLabel: '' }), false);
  assert.equal(timeGapsResponseOk('chats.list', { anything: 1 }), true, 'every other channel passes');
});

test('MSGR-34.3 AC2 time-gaps.ts builds on calendar-days.ts: it imports calendarBucket and does no day arithmetic of its own', async () => {
  const source = await read('../src/main/time-gaps.ts');
  assert.match(source, /import \{ calendarBucket \} from '\.\/calendar-days\.js';/);
  assert.equal([...source.matchAll(/^import /gm)].length, 1, 'its only import');
  assert.doesNotMatch(source, /86_?400_?000|864e5|setHours\(0|Date\.now|new Date\(\)|process\.|document|window/);
});

test('MSGR-34.3 AC2 the module loads in a bare realm (only calendar-days.js is imported): no DOM, electron or node: module', async () => {
  const compiled = await read('../dist/main/time-gaps.js');
  assert.deepEqual([...compiled.matchAll(/^import .* from '(.+)';$/gm)].map((m) => m[1]), ['./calendar-days.js']);
  const calendar = (await read('../dist/main/calendar-days.js')).replace(/^export /gm, '');
  const body = compiled.replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const sandbox = runInNewContext(`${calendar}\n${body}\n({ spacingRule, dayTimeLabel })`, {});
  assert.equal(sandbox.spacingRule(null, 1).gap, 'pause');
  assert.match(sandbox.dayTimeLabel(Date.now(), Date.now()), /^Today \u00b7 \d\d:\d\d$/);
});
