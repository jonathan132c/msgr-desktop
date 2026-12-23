// MSGR-13.9-DESKTOP AC1 / AC2 (measured), as a gate in `npm run check`. The keyboard focus rings and the keys are MEASURED in the real Electron
// window by test/layout/shortcuts.mjs (inside test/layout/probe.mjs, `npm run layout`): a REAL Tab key (sendInputEvent) focuses each target
// in both themes and the CAPTURED PIXELS of the four ring bands change (a ring drawn and not clipped: a measured visual change, not element
// presence); a REAL Shift+Enter inserts a newline in the production composer and a REAL Enter sends once; a REAL Cmd/Ctrl+W closes only the
// active Multi column with the production binding having told Electron to ignore its menu shortcut; a REAL Cmd/Ctrl+R shows the reply chip
// and reloads nothing. This file reads the retained report of the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json)
// and re-derives each clause separately, so a red names the clause. Only the host platform's report exists: Windows and Linux reports, and a
// human's keyboard through the OS menu, are PENDING in docs/manual-tests.md (MSGR-13.9), never claimed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { bindingVerdict, closeVerdict, newlineVerdict, replyVerdict, ringBands, ringMin, ringTargets, ringVerdict, shortcutChecks, themes } from './layout/shortcuts.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-13.9 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const m = report.measurements;
  test(`MSGR-13.9 ${name}: the report is for these sources and ran all four shortcut checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => shortcutChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...shortcutChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-13.9 AC2 ${name}: every target drew a solid ring of at least ${ringMin}px in the accent (on-accent in an own bubble) on a REAL Tab focus, in both themes, and the pixels of all four bands changed`, () => {
    for (const theme of themes) {
      assert.deepEqual(m.shortcutRings[theme].map((c) => c.name), ringTargets.map((t) => t.name), `${theme}: every target measured`);
      for (const c of m.shortcutRings[theme]) {
        const label = `${theme} ${c.name}`;
        assert.deepEqual([c.primed, c.focused, c.focusVisible], [true, true, true], `${label}: focused by a real Tab (${c.tabs} key presses)`);
        assert.ok(c.tabs >= 1 && c.tabs <= 12, `${label}: ${c.tabs} Tabs`);
        assert.equal(c.style.outlineStyle, 'solid', label); assert.ok(parseFloat(c.style.outlineWidth) >= ringMin, `${label}: ${c.style.outlineWidth}`);
        assert.deepEqual(c.bands.map((b) => b.side), [...ringBands], `${label}: the four bands`);
        for (const b of c.bands) assert.ok(b.pixels > 0 && b.changed > 0, `${label} ${b.side}: ${b.changed} of ${b.pixels} pixels changed`);
        assert.deepEqual(c.after, c.rect, `${label}: the ring moved nothing`);
      }
    }
    for (const theme of themes) for (const c of m.shortcutRings[theme]) {
      const want = m.shortcutTokens[theme][c.ink];
      assert.match(want, /^rgb/, `${theme}: the resolved token`);
      assert.equal(c.style.outlineColor, want, `${theme} ${c.name}: the ring is the ${c.ink} token`);
      assert.ok(ringVerdict(c, want).ok, `${theme} ${c.name}: ${JSON.stringify(ringVerdict(c, want))}`);
    }
  });
  test(`MSGR-13.9 AC1 ${name}: a REAL Shift+Enter put a newline in the production composer and sent nothing; the REAL Enter sent exactly once`, () => {
    const n = m.shortcutNewline;
    assert.deepEqual([n.afterShiftEnter, n.sendsAfterShiftEnter, n.afterEnter, n.sendsAfterEnter, n.sentText], ['a\nb', 0, '', 1, 'a\nb']);
    assert.ok(newlineVerdict(n).ok);
  });
  test(`MSGR-13.9 AC1 ${name}: a REAL Cmd/Ctrl+W closed one of two Multi columns, the window stayed, nothing reloaded and the production binding ignored the menu shortcut`, () => {
    const c = m.shortcutClose;
    assert.deepEqual([c.before, c.after, c.windowAlive, c.loads, c.chordSeen], [2, 1, true, 0, true]);
    assert.ok(c.ignored.includes(true), JSON.stringify(c.ignored)); assert.ok(closeVerdict(c).ok);
  });
  test(`MSGR-13.9 AC1 ${name}: a REAL Cmd/Ctrl+R showed the reply chip for the newest quotable message and the page did not reload; the focus-ring screenshot is retained`, async () => {
    const r = m.shortcutReply;
    assert.deepEqual([r.control.shown, r.chip.shown, r.chip.state, r.chip.via, r.chip.text, r.loads], [false, true, 'quoting', 'keyboard', 'Own fixture text', 0]);
    assert.ok(replyVerdict(r).ok);
    assert.deepEqual(m.shortcutFiles, [`shortcuts-${report.platform}-${report.arch}-focus-ring.png`]);
    const png = await readFile(new URL(m.shortcutFiles[0], reportsDir));
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  });
  test(`MSGR-11.290 N1 ${name}: the probe's production before-input-event binding was held through Cmd/Ctrl+W and Cmd/Ctrl+R and removed after, leaving the listener count as found`, () => {
    const b = m.shortcutBinding;
    assert.deepEqual(Object.keys(b), ['before', 'bound', 'held', 'after']);
    assert.ok(bindingVerdict(b).ok, JSON.stringify([b, bindingVerdict(b)]));
  });
}
