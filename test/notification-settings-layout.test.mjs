// MSGR-16.6-DESKTOP (measured layout), as a gate in `npm run check`. Settings > Notifications is MEASURED in the real Electron window by
// test/layout/notification-settings.mjs (inside test/layout/probe.mjs, `npm run layout`): the radiogroup is built by the PRODUCTION
// notification-settings.js from a controlled layout-only bridge, and a REAL ArrowDown key event moves focus. This file reads the retained report
// of the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the
// clause: the option height against the settings TOKEN (read from the page), no overlap, containment, growth past the placeholder, one tab stop and
// the focus ring. Presence and behaviour are test/notification-settings-ui.test.mjs's. No reference artboard exists (named gap).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase, widths } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { keyboardVerdict, notificationSettingsChecks, optionsVerdict } from './layout/notification-settings.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-16.6 AC1 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
test('MSGR-16.6 AC1 the settings token the radios are judged against is the shared one, and the gate\'s sources include the script and its measurement', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(css, /--ws-timer-option-height: 48px;/, 'the Privacy card\'s option height token');
  const evidence = await readFile(new URL('./layout/evidence.mjs', import.meta.url), 'utf8');
  for (const source of ['src/renderer/notification-settings.js', 'test/layout/notification-settings.mjs']) assert.ok(evidence.includes(`'${source}'`), `${source} is a layout source`);
});
for (const { name, report } of reports) {
  const m = report.measurements.notificationSettings ?? {};
  test(`MSGR-16.6 AC1 ${name}: the report is for these sources and ran both notification-settings checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => notificationSettingsChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...notificationSettingsChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-16.6 AC1 ${name}: at every probe width the three radios are at least the option-height token tall, do not overlap, sit inside the section and the section grew past its placeholder`, () => {
    assert.deepEqual(Object.keys(m.perWidth).map(Number).sort((a, b) => a - b), [...widths].sort((a, b) => a - b), 'every probe width');
    for (const w of widths) {
      const { placeholder, ready } = m.perWidth[w];
      assert.equal(ready.state, 'ready', `${w}: the production script reached ready`); assert.equal(ready.radios.length, 3, `${w}: three radios`);
      assert.equal(ready.token, '48px', `${w}: the token read from the page`);
      for (const r of ready.radios) assert.ok(r.h >= 48 - 0.5 && r.w > 0, `${w}: ${r.text} is ${r.w} x ${r.h}`);
      assert.ok(ready.section.h > placeholder.h, `${w}: the section grew from ${placeholder.h} to ${ready.section.h}`);
      assert.ok(optionsVerdict(placeholder, ready).ok, `${w}: ${JSON.stringify(optionsVerdict(placeholder, ready))}`);
    }
  });
  test(`MSGR-16.6 AC1 ${name}: the checked radio is the only tab stop and a real ArrowDown moved focus to the next radio with a visible focus ring`, () => {
    const k = m.keyboard;
    assert.deepEqual(k.before.tabStops, [k.before.checked]);
    assert.equal(k.after.focus, (k.before.checked + 1) % 3);
    assert.equal(k.after.focusVisible, true); assert.notEqual(k.after.outlineStyle, 'none'); assert.ok(parseFloat(k.after.outlineWidth) > 0);
    assert.ok(keyboardVerdict(k).ok);
  });
}
