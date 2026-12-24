// MSGR-16.8-DESKTOP (measured layout), as a gate in `npm run check`. Settings > Notifications' "When the window is closed" card is MEASURED in the real
// Electron window by test/layout/background.mjs (inside test/layout/probe.mjs, `npm run layout`): the switches are enabled by the PRODUCTION background.js
// from a controlled layout-only bridge, a REAL mouse click toggles one and a REAL Tab moves focus. This file reads the retained report of the CURRENT layout
// sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the clause: the switch height against
// the control-size TOKEN (read from the page), no overlap, containment, growth past the placeholder, the toggle and the focus ring. ELEMENT PRESENCE and
// behaviour are test/background-ui.test.mjs's. No reference artboard exists (named gap).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase, widths } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { backgroundChecks, interactionVerdict, switchesVerdict } from './layout/background.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-16.8 AC1 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
test('MSGR-16.8 AC1 the control token the switches are judged against is the shared one, and the gate\'s sources include the script and its measurement', async () => {
  const css = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  assert.match(css, /--size-control: 44px;/, 'the Privacy card\'s switch hit-target token');
  const evidence = await readFile(new URL('./layout/evidence.mjs', import.meta.url), 'utf8');
  for (const source of ['src/renderer/background.js', 'test/layout/background.mjs']) assert.ok(evidence.includes(`'${source}'`), `${source} is a layout source`);
});
for (const { name, report } of reports) {
  const m = report.measurements.background ?? {};
  test(`MSGR-16.8 AC1 ${name}: the report is for these sources and ran both background checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => backgroundChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...backgroundChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-16.8 AC1 ${name}: at every probe width each switch is at least the control-size token tall, each row at least the switch-row token tall, the rows do not overlap and all sit inside the section`, () => {
    assert.deepEqual(Object.keys(m.perWidth).map(Number).sort((a, b) => a - b), [...widths].sort((a, b) => a - b), 'every probe width');
    for (const w of widths) {
      const { placeholder, ready } = m.perWidth[w];
      assert.equal(ready.state, 'ready', `${w}: the production script reached ready`); assert.equal(ready.switches.length, 2, `${w}: two switches`);
      assert.equal(ready.token, '44px', `${w}: the token read from the page`);
      for (const s of ready.switches) assert.ok(s.h >= 44 - 0.5 && s.w > 0, `${w}: a switch is ${s.w} x ${s.h}`);
      assert.equal(ready.rowToken, '56px', `${w}: the switch-row token read from the page`);
      for (const r of ready.rows) assert.ok(r.h >= 56 - 0.5, `${w}: a row is ${r.h} tall`);
      assert.equal(placeholder.state, 'unavailable', `${w}: the placeholder was measured before main answered`); assert.ok(placeholder.shown && ready.shown, `${w}: shown in both states`);
      assert.ok(switchesVerdict(placeholder, ready).ok, `${w}: ${JSON.stringify(switchesVerdict(placeholder, ready))}`);
    }
  });
  test(`MSGR-16.8 AC1 ${name}: a real click toggled the first switch through main's answer and a real Tab moved focus to the second with a visible focus ring`, () => {
    const k = m.interaction;
    assert.notEqual(k.clicked.before, k.clicked.after); assert.equal(k.clicked.sets, 1, 'ONE background.set for the one click');
    assert.equal(k.tab.focus, 1); assert.equal(k.tab.focusVisible, true); assert.notEqual(k.tab.outlineStyle, 'none'); assert.ok(parseFloat(k.tab.outlineWidth) > 0);
    assert.ok(interactionVerdict(k).ok);
  });
}
