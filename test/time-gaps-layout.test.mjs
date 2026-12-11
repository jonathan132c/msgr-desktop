// MSGR-34.3-DESKTOP AC3 (measured layout), as a gate in `npm run check`. The gaps between transcript rows, the separator's computed style and
// its centring are MEASURED in the real Electron window by test/layout/time-gaps.mjs (inside test/layout/probe.mjs, `npm run layout`), over rows
// placed by the PRODUCTION time-gaps.js with the tiers and labels of the PRODUCTION dist/main/time-gaps.js; this file reads the retained report of
// the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the
// clause. test/time-gaps-ui.test.mjs proves the placement and the regressions in the fake DOM; no CSS engine runs there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { timeGapsChecks, timeGapsExpected, timeGapsShots, timeGapsVerdict } from './layout/time-gaps.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-34.3 AC3 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  test(`MSGR-34.3 AC3 ${name}: the report is for these sources and ran every time-gaps check, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => timeGapsChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...timeGapsChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  for (const theme of ['dark', 'light']) {
    const m = report.measurements.timeGaps?.[theme], verdict = timeGapsVerdict(theme, m);
    test(`MSGR-34.3 AC3 ${name} ${theme}: the transcript's row gap is the default 12 px`, () => {
      assert.equal(m?.theme, theme); assert.equal(m.rowGap, '12px');
    });
    test(`MSGR-34.3 AC3 ${name} ${theme}: rows 1 minute and 25 minutes apart are 12 px apart; 20 px above the separator of a pause; 12 px below it`, () => {
      assert.deepEqual(m.children.map((c) => c.kind), ['separator', 'row', 'row', 'row', 'separator', 'row'], 'separator, three rows, separator, row');
      assert.deepEqual(m.children.map((c) => c.gap), [null, 'pause', null, 'wide', null, 'pause'], 'the tiers the production module answered, placed by time-gaps.js');
      assert.equal(m.gaps.length, 5);
      for (const [i, want] of [12, 12, 12, 20, 12].entries()) assert.ok(Math.abs(m.gaps[i] - want) <= 0.5, `gap ${i}: ${m.gaps[i]} vs ${want}`);
      assert.ok(verdict.order && verdict.tiers && verdict.spacing, JSON.stringify(verdict));
    });
    test(`MSGR-34.3 AC3 ${name} ${theme}: every separator is centred 12 px / 600 text in the muted colour, centred in the transcript, role separator, aria-label = text`, () => {
      const seps = m.children.filter((c) => c.kind === 'separator');
      assert.equal(seps.length, 2);
      for (const s of seps) {
        assert.deepEqual([s.style.textAlign, s.style.fontSize, s.style.fontWeight, s.style.color], ['center', '12px', '600', timeGapsExpected[theme].muted]);
        assert.ok(Math.abs(s.centre - m.contentCentre) <= 1, `centre ${s.centre} vs ${m.contentCentre}`);
        assert.deepEqual([s.role, s.aria === s.label, s.label !== '', s.noRef, s.elements], ['separator', true, true, true, 0]);
      }
      assert.deepEqual(seps.map((s) => s.label), m.labels, 'the labels are the production formatter\'s');
      assert.match(seps[0].label, /^Today · 13:40$/);
      assert.ok(verdict.style && verdict.named && verdict.ok, JSON.stringify(verdict));
    });
  }
  test(`MSGR-34.3 AC3 ${name}: both theme screenshots exist and are PNGs`, async () => {
    assert.deepEqual(report.timeGapsScreenshots, timeGapsShots(report.platform, report.arch));
    const shots = await Promise.all(report.timeGapsScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light screenshots are different frames');
  });
}
