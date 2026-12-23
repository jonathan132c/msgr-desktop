// MSGR-16.2-DESKTOP AC1 (measured layout), as a gate in `npm run check`. The app-lock cover is MEASURED in the real Electron window by
// test/layout/app-lock.mjs (inside test/layout/probe.mjs, `npm run layout`): the lock is the PRODUCTION composition engaged by a REAL
// Cmd/Ctrl+L key event through the production bindLockShortcut, its signal the production fixed literal, the page script the shipped source.
// This file reads the retained report of the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives
// each clause separately, so a red names the clause: the cover's geometry, the hit tests, the hidden regions, the CAPTURED PIXELS (a measured
// change, not element presence), the Unlock target, the missing fields, the call window and the restore. No reference artboard exists (named gap).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase, widths } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { appLockChecks, callVerdict, controlsVerdict, coverVerdict, lockRegions, pixelsVerdict, restoredVerdict, shortcutVerdict } from './layout/app-lock.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

test('MSGR-16.2 AC1 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const m = report.measurements.appLock ?? {};
  test(`MSGR-16.2 AC1 ${name}: the report is for these sources and ran all six app-lock checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => appLockChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...appLockChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-16.2 AC1 ${name}: a real Cmd/Ctrl+L was consumed in the main process: the lock engaged, the page's keydown listener saw none of it, a plain L it saw`, () => {
    const s = m.shortcut;
    assert.ok(s, 'the measurement was retained');
    assert.deepEqual([s.plainSeen, s.plainLocked, s.lockedAfter, s.reason, s.beforeInputSeen, s.signal, s.chordKeys], [1, false, true, 'manual', true, true, 0]);
    assert.ok(s.protects >= 1, 'the protection ran'); assert.ok(shortcutVerdict(s).ok);
  });
  test(`MSGR-16.2 AC1 ${name}: at every probe width the cover fills the window on the page background and the composer, chat list and transcript hit the cover, hidden`, () => {
    assert.deepEqual(Object.keys(m.perWidth).map(Number).sort((a, b) => a - b), [...widths].sort((a, b) => a - b), 'every probe width');
    for (const w of widths) {
      const { before, locked } = m.perWidth[w], c = locked.cover;
      assert.deepEqual([c.state, c.position, c.z, c.hidden, locked.htmlWord], ['locked', 'fixed', '1000', false, 'locked'], `${w}: the cover`);
      assert.ok(near(c.x, 0, 0.5) && near(c.y, 0, 0.5) && near(c.w, locked.win.w, 1) && near(c.h, locked.win.h, 1), `${w}: ${c.w} x ${c.h} at ${c.x},${c.y} vs the window ${locked.win.w} x ${locked.win.h}`);
      assert.equal(c.bg, locked.pageBg, `${w}: opaque, the page background`); assert.match(c.bg, /^rgb\(/);
      const judged = lockRegions.filter((n) => before.regions[n].box.shown);
      assert.ok(judged.includes('composer') && judged.includes('transcript'), `${w}: the control measured the composer and the transcript showing`);
      for (const n of judged) {
        assert.deepEqual([before.regions[n].hit.inCover, before.regions[n].visibility], [false, 'visible'], `${w} ${n}: the unlocked control hits itself`);
        assert.deepEqual([locked.regions[n].hit.inCover, locked.regions[n].visibility], [true, 'hidden'], `${w} ${n}: locked, the cover is hit and the region is hidden`);
      }
      assert.ok(coverVerdict(before, locked).ok, `${w}: ${JSON.stringify(coverVerdict(before, locked))}`);
    }
  });
  test(`MSGR-16.2 AC1 ${name}: the composer rectangle's captured pixels are all the cover's colour while locked, and held more than one colour unlocked`, () => {
    const p = m.pixels;
    assert.ok(p.before.distinct > 1 && p.before.pixels > 0, 'the control: the unlocked composer has content');
    assert.ok(p.locked.pixels > 0 && p.locked.maxDelta <= 2 && p.locked.distinct <= 2, JSON.stringify(p.locked));
    assert.ok(pixelsVerdict(p).ok);
    assert.ok(m.perWidth[widths[0]].locked.cover.bg.includes(`${p.bg[0]}, ${p.bg[1]}, ${p.bg[2]}`), 'the compared colour is the cover\'s computed background');
  });
  test(`MSGR-16.2 AC2 ${name}: the Unlock button is at least 44 x 44 and focused, the cover holds no field and every other page child is inert`, () => {
    for (const w of widths) {
      const l = m.perWidth[w].locked;
      assert.ok(l.unlock.w >= 44 && l.unlock.h >= 44, `${w}: ${l.unlock.w} x ${l.unlock.h}`);
      assert.deepEqual([l.focus, l.fields, l.notInert, l.inertCount > 0], ['app-lock-unlock', 0, [], true], String(w));
      assert.ok(controlsVerdict(l).ok);
    }
  });
  test(`MSGR-16.2 AC1 ${name}: the call window's cover, raised by the fixed signal alone, covers its whole content rect and hides the call controls`, () => {
    const c = m.call;
    assert.ok(near(c.cover.w, c.win.w, 1) && near(c.cover.h, c.win.h, 1) && c.cover.x === 0 && c.cover.y === 0, JSON.stringify(c.cover));
    assert.deepEqual([c.cover.position, c.cover.display, c.cover.bg === c.token, c.footer.hit.inCover, c.footer.visibility, c.stage.visibility, c.fields], ['fixed', 'flex', true, true, 'hidden', 'hidden', 0]);
    assert.ok(callVerdict(c).ok);
  });
  test(`MSGR-16.2 AC1 ${name}: after a main-process unlock the cover is gone, nothing is inert and the composer is visible again; the locked screenshot is retained`, async () => {
    const r = m.restored;
    assert.deepEqual([r.cover.hidden, r.htmlWord, r.inertCount, r.regions.composer.hit.inCover, r.regions.composer.visibility], [true, 'unlocked', 0, false, 'visible']);
    assert.ok(restoredVerdict(r));
    assert.deepEqual(report.measurements.appLockFiles, [`app-lock-${report.platform}-${report.arch}-${widths[0]}.png`]);
    const png = await readFile(new URL(report.measurements.appLockFiles[0], reportsDir));
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  });
}
