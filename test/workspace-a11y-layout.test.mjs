// MSGR-13.11-DESKTOP AC1 / AC2 (measured), as a gate in `npm run check`. The OS text scales (16, 24 and 36 px rem bases at 1280 and 800 px),
// the hit targets (32 px, 44 px for the touch controls), the reduced-motion stops (with a no-preference positive control) and the modal Tab
// trap (REAL Tab and Shift+Tab through webContents.sendInputEvent) and the whole-workspace Tab traversal (every rail, chat-list, column and
// composer control in document order with a painted ring, each numbered column reached and named "Window N: <title>") are MEASURED in the real Electron window by test/layout/a11y.mjs (inside
// test/layout/probe.mjs, `npm run layout`). This file reads the retained report of the CURRENT layout sources
// (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause in its own test, so a red names the clause. The verdict
// functions are also pinned against hand-built negatives that need no host. Only the host platform's report exists: Windows and Linux
// reports, the real OS text-size and reduced-motion controls, screen readers and touch hardware are PENDING in docs/manual-tests.md
// (MSGR-13.11), never claimed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { a11yChecks, a11yScales, a11yWidths, movingVerdict, overflowVerdict, overlapVerdict, scaleVerdict, stoppedVerdict, targetVerdict, touchIds, trapVerdict, traversalVerdict } from './layout/a11y.mjs';

const region = (x, right) => ({ x, right, y: 0, bottom: 800, w: right - x, h: 800, scrollW: right - x, clientW: right - x });
const sane = { workspace: region(0, 1280), regions: { rail: region(0, 72), list: region(72, 392), conversation: region(392, 1280), details: null, composer: region(392, 1280) }, clipped: [] };

test('MSGR-13.11 AC2 the overlap verdict names two regions that intersect and accepts side-by-side ones', () => {
  assert.equal(overlapVerdict(sane).ok, true);
  const bad = overlapVerdict({ ...sane, regions: { ...sane.regions, list: region(72, 500) } });
  assert.deepEqual([bad.ok, bad.overlaps], [false, ['list x conversation']]);
  assert.equal(overlapVerdict({ ...sane, regions: { ...sane.regions, list: null } }).ok, false, 'a missing region is not a pass');
});
test('MSGR-13.11 AC2 the overflow verdict fails a region wider than its box and a nowrap label with no ellipsis', () => {
  assert.equal(overflowVerdict(sane).ok, true);
  assert.equal(overflowVerdict({ ...sane, regions: { ...sane.regions, list: { ...region(72, 392), scrollW: 500 } } }).ok, false);
  assert.equal(overflowVerdict({ ...sane, clipped: ['span.chat-row-name'] }).ok, false);
});
test('MSGR-13.11 AC2 the target verdict fails a 31 px desktop control and a 43 px touch control, and a probe that found no touch control', () => {
  const touch = touchIds.map((id) => ({ id, w: 44, h: 44, touch: true }));
  assert.equal(targetVerdict({ controls: [...touch, { id: 'chip', w: 80, h: 32, touch: false }] }).ok, true);
  const small = targetVerdict({ controls: [...touch, { id: 'chip', w: 80, h: 31, touch: false }] });
  assert.deepEqual([small.ok, small.small], [false, ['chip: 80x31']]);
  assert.equal(targetVerdict({ controls: [{ ...touch[0], h: 43 }, ...touch.slice(1)] }).ok, false);
  assert.equal(targetVerdict({ controls: [{ id: 'chip', w: 80, h: 40, touch: false }] }).ok, false, 'touch controls not found');
});
test('MSGR-13.11 AC2 the scale verdict requires the root base and the type scaled by exactly size / 16', () => {
  const at = (size, field) => ({ root: size, field });
  const measured = Object.fromEntries(a11yWidths.flatMap((w) => a11yScales.map((s) => [`${s}-${w}`, at(s, 15 * s / 16)])));
  assert.equal(scaleVerdict(measured).ok, true);
  assert.equal(scaleVerdict({ ...measured, '24-1280': at(24, 15) }).ok, false, 'the type did not scale');
  assert.equal(scaleVerdict({ ...measured, '36-800': { root: 16, field: 15 * 36 / 16 } }).ok, false, 'the root is not the base');
});
test('MSGR-13.11 AC2 the motion verdicts: reduce must stop every element (a hidden-row `none` of the exit is not enough), no preference must move them', () => {
  const still = { name: 'none', running: 0 }, moving = (name) => ({ name, running: 1 });
  const three = (x) => [x, x, x];
  const reduce = { reduced: true, shimmer: still, dots: three(still), rowDots: three(still), out: { ...still, transform: 'none', opacity: '0' } };
  const none = { reduced: false, shimmer: moving('typing-shimmer'), shimmerMoved: true, dots: three(moving('typing-bounce')), rowDots: three(moving('typing-bounce')), out: moving('typing-out') };
  assert.deepEqual([stoppedVerdict(reduce), movingVerdict(none)], [true, true]);
  assert.equal(stoppedVerdict({ ...reduce, out: { name: 'typing-out', running: 1, transform: 'matrix(1, 0, 0, 1, 0, -6)', opacity: '0' } }), false, 'the pre-fix exit still slides');
  assert.equal(stoppedVerdict({ ...reduce, reduced: false }), false, 'reduce was not emulated');
  assert.equal(movingVerdict({ ...none, shimmerMoved: false }), false, 'the positive control: the shimmer never moved');
  assert.equal(movingVerdict({ ...none, reduced: true }), false);
});
test('MSGR-13.11 AC1 the trap verdict fails a Tab that left the dialog and a wrap that landed elsewhere', () => {
  const stop = (id, inside = true) => ({ id, inside });
  const good = { shown: true, first: 'a', last: 'b', stops: [stop('b'), stop('a'), stop('b'), stop('a')], wrapBack: 'b', wrapForward: 'a' };
  assert.equal(trapVerdict(good).ok, true);
  assert.equal(trapVerdict({ ...good, stops: [stop('b'), stop('outside', false), stop('b'), stop('a')] }).ok, false);
  assert.equal(trapVerdict({ ...good, wrapForward: 'outside' }).ok, false);
  assert.equal(trapVerdict({ ...good, shown: false }).ok, false);
});

test('MSGR-13.11 AC1 the traversal verdict fails a skipped, reordered or unringed control, a region out of order and an unnamed or unreached column', () => {
  const regions = ['rail', 'rail', 'rail', 'list', 'list', 'list', 'column', 'column', 'composer', 'column', 'composer', 'column'];
  const cols = [-1, -1, -1, -1, -1, -1, 0, 0, 0, 1, 1, 1];
  const expected = regions.map((region, k) => ({ name: `C${k}`, region, column: cols[k] }));
  const stops = expected.map((e, k) => ({ ...e, k, ring: 'self', visible: true }));
  const good = { expected, stops: [{ k: -1, region: 'other', column: -1, name: 'Notifications', ring: null }, ...stops], columns: [{ name: 'Window 1: Tenants Union' }, { name: 'Window 2: Dad' }] };
  assert.equal(traversalVerdict(good).ok, true, JSON.stringify(traversalVerdict(good)));
  assert.equal(traversalVerdict({ ...good, stops: stops.filter((s) => s.k !== 4) }).ok, false, 'a chat-list control Tab never reached');
  assert.equal(traversalVerdict({ ...good, stops: [stops[1], stops[0], ...stops.slice(2)] }).ok, false, 'two rail controls out of order');
  assert.equal(traversalVerdict({ ...good, stops: stops.map((s) => (s.k === 8 ? { ...s, ring: null } : s)) }).ok, false, 'a composer control with no painted ring');
  assert.equal(traversalVerdict({ ...good, stops: [...stops, { ...stops[0], k: -1 }] }).ok, false, 'an in-region stop the scan did not list');
  assert.equal(traversalVerdict({ ...good, columns: [{ name: 'Window 1: Tenants Union' }, { name: 'Conversation' }] }).ok, false, 'a column not named Window N');
  assert.equal(traversalVerdict({ ...good, columns: [...good.columns, { name: 'Window 3: Mara' }] }).ok, false, 'a numbered column Tab never reached');
  const swapped = stops.map((s) => (s.k === 3 ? { ...s, region: 'rail' } : s.k === 2 ? { ...s, region: 'list' } : s));
  assert.equal(traversalVerdict({ ...good, stops: swapped }).ok, false, 'the list reached before the end of the rail');
});

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-13.11 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const m = report.measurements;
  test(`MSGR-13.11 ${name}: the report is for these sources and ran the five accessibility checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => a11yChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...a11yChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-13.11 AC2 ${name}: at 16, 24 and 36 px and 1280 and 800 px the regions do not overlap, nothing overflows horizontally and the type scaled by size / 16`, () => {
    assert.deepEqual(Object.keys(m.a11yScale).sort(), a11yScales.flatMap((s) => a11yWidths.map((w) => `${s}-${w}`)).sort());
    for (const [key, scan] of Object.entries(m.a11yScale)) {
      assert.ok(overlapVerdict(scan).ok, `${key}: ${JSON.stringify(overlapVerdict(scan))}`);
      assert.ok(overflowVerdict(scan).ok, `${key}: ${JSON.stringify(overflowVerdict(scan))}`);
    }
    assert.ok(scaleVerdict(m.a11yScale).ok, JSON.stringify(scaleVerdict(m.a11yScale).rows));
  });
  test(`MSGR-13.11 AC2 ${name}: every shown interactive control is at least 32 x 32 CSS px and the touch controls at least 44 x 44 at every text size`, () => {
    for (const [key, scan] of Object.entries(m.a11yScale)) {
      assert.ok(scan.controls.length > 5, `${key}: ${scan.controls.length} controls measured`);
      assert.ok(targetVerdict(scan).ok, `${key}: ${JSON.stringify(targetVerdict(scan))}`);
    }
  });
  test(`MSGR-13.11 AC2 ${name}: reduce stops the typing shimmer, dots and exit at once, and the same elements animate with no preference (the positive control)`, () => {
    assert.ok(stoppedVerdict(m.a11yMotion.reduce), JSON.stringify(m.a11yMotion.reduce));
    assert.ok(movingVerdict(m.a11yMotion.none), JSON.stringify(m.a11yMotion.none));
  });
  test(`MSGR-13.11 AC1 ${name}: REAL Tab presses never left the open modal dialog and wrapped between its first and last control`, () => {
    assert.ok(trapVerdict(m.a11yTrap).ok, JSON.stringify([m.a11yTrap, trapVerdict(m.a11yTrap)]));
  });
  test(`MSGR-13.11 AC1 ${name}: REAL Tab presses reached every rail, chat-list, column and composer control in order with a painted ring, and each numbered column by its "Window N" name`, () => {
    const t = m.a11yTraversal;
    assert.equal(t.started, true, 'the walk started from the start point before the rail');
    assert.ok(traversalVerdict(t).ok, JSON.stringify(traversalVerdict(t)));
    for (const region of ['rail', 'list', 'column', 'composer']) assert.ok(t.expected.some((e) => e.region === region), `the scan holds a ${region} control`);
    assert.ok(t.stops.filter((s) => s.k >= 0).every((s) => s.visible === true), 'every in-region stop matched :focus-visible');
  });
}
