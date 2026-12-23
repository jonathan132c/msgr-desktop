// MSGR-15.11-DESKTOP (measured), as a gate in `npm run check`. The call's own window is MEASURED in real Electron by test/layout/call-window.mjs (inside
// test/layout/probe.mjs, `npm run layout`): the production controller over the production factory counting BrowserWindow.getAllWindows() through open,
// a repeated open, minimize, restore, close, an ended call and an unlink; the computed fill and ink of Leave and the pressed Mute microphone in dark and
// light; the real accessibility tree; the control bar at 1440 x 900 and at the minimum size; and the workspace's return banner. This file reads the retained
// report of the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives every clause from the raw measurements: no
// `pass` flag is trusted. test/call-window.test.mjs proves the same rules over fake windows and the real call; no real window manager, peer or camera is claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { callWindowChecks, callWindowMin, callWindowShots, callWindowVerdict } from './layout/call-window.mjs';
import { accentFadeExpected } from './layout/accent-fade.mjs';
import { callWindowSize } from '../dist/main/call-window-electron.js';

test('MSGR-15.11 the measured minimum size is the window\'s own (call-window-electron.ts callWindowSize)', () => {
  assert.deepEqual(callWindowMin, { width: callWindowSize.minWidth, height: callWindowSize.minHeight });
});

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-15.11 AC1 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const m = report.measurements.callWindow, v = callWindowVerdict(m);
  test(`MSGR-15.11 ${name}: the report is for these sources and ran every call window check, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => callWindowChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...callWindowChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-15.11 AC1 ${name}: ONE window opened and a repeated open added none; minimize kept the call and Return to call restored it; close ended it once`, () => {
    const f = m.flow;
    assert.deepEqual([f.afterOpen - f.before, f.afterSecondOpen - f.before], [1, 1], 'BrowserWindow.getAllWindows() grew by exactly one');
    assert.match(f.url, /\/dist\/renderer\/call-window\.html$/);
    assert.deepEqual([f.minimized.word, f.minimized.isMinimized, f.minimized.ends], ['minimized', true, 0], 'minimized, and the call was not ended');
    assert.ok(f.minimized.protects >= 1, 'the window\'s own protection stopped the camera');
    assert.deepEqual([f.restored.word, f.restored.ends], ['shown', 0]);
    assert.deepEqual([f.closed.word, f.closed.ends, f.closed.count], ['none', 1, f.before], 'closing ended it exactly once and left no window');
    assert.deepEqual([f.endedStays.word, f.endedStays.ends], ['shown', 0], 'a timer-ended call keeps its window and ends nothing more');
    assert.deepEqual([f.unlinkClosed.word, f.unlinkClosed.ends, f.unlinkClosed.count], ['none', 0, f.before], 'an unlink destroys it silently');
    assert.ok(v.flow, JSON.stringify(v));
  });
  for (const theme of ['dark', 'light']) {
    test(`MSGR-15.11 AC2 ${name} ${theme}: Leave and the pressed Mute microphone compute the warn fade with white ink, never the flat warn; resting controls and the ended Close are neutral`, () => {
      const s = m.styles[theme];
      assert.match(s.leave.bg, /^linear-gradient\(135deg, rgb\(222, 45, 53\) 0%, rgb\(176, 24, 32\) 100%\)$/, 'warn-1 to warn-2 at 135 degrees');
      assert.equal(s.mutePressed.bg, s.leave.bg);
      assert.deepEqual([s.leave.color, s.mutePressed.color], ['rgb(255, 255, 255)', 'rgb(255, 255, 255)']);
      assert.match(s.muteRest.bg, /^linear-gradient\(135deg/);
      assert.notEqual(s.muteRest.bg, s.leave.bg);
      assert.equal(s.ended.bg, s.muteRest.bg, 'the ended window\'s Close rests on the neutral fade');
      assert.notEqual(s.share.bg, s.muteRest.bg, 'a disabled control stays flat, not a fade');
      assert.deepEqual([s.leave.h, s.mutePressed.w, s.mutePressed.h], [56, 56, 56]);
    });
    test(`MSGR-15.11 AC2 ${name} ${theme}: the real accessibility tree names every control, and Share screen and Raise hand are disabled`, () => {
      const { ax } = m.styles[theme];
      assert.deepEqual(Object.fromEntries(Object.entries(ax).map(([k, n]) => [k, n.name])), { back: 'Back to chat', mute: 'Mute microphone', share: 'Share screen', hand: 'Raise hand', leave: 'Leave call' });
      assert.deepEqual([ax.share.disabled, ax.hand.disabled, ax.mute.disabled, ax.leave.disabled, ax.back.disabled], [true, true, false, false, false]);
    });
    test(`MSGR-11.285 N4/N5 ${name} ${theme}: Leave is icon-only (a glyph, no visible text, 88 x 56); an off camera paints the accent fade with on-accent ink, an on camera the neutral fade`, () => {
      const s = m.styles[theme], want = accentFadeExpected[theme];
      assert.deepEqual([s.leaveInfo.text, s.leaveInfo.textW], ['', 0], 'no visible text while live');
      assert.ok(s.leaveInfo.glyphW > 0, 'the glyph is drawn');
      assert.ok(s.leave.w >= 88 && s.leave.h === 56, 'still 88 x 56');
      assert.equal(s.cameraOff.bg, want.image, 'an off camera fills with the accent fade');
      assert.equal(s.cameraOff.color, want.ink, 'with on-accent ink');
      assert.equal(s.cameraOn.bg, s.muteRest.bg, 'an on camera rests on the neutral fade');
      assert.notEqual(s.cameraOff.bg, s.cameraOn.bg);
      assert.ok(v.icon, JSON.stringify(v));
    });
  }
  test(`MSGR-15.11 AC1 ${name}: the control bar and Leave stay inside the window at 1440 x 900 and at its minimum size, Leave hit at its centre`, () => {
    for (const key of ['wide', 'min']) {
      const z = m.styles.sizes[key];
      assert.ok(z.bar.x >= 0 && z.bar.right <= z.width && z.bar.bottom <= z.height, `${key}: the bar is inside ${z.width} x ${z.height}`);
      assert.ok(z.leave.x >= z.bar.x && z.leave.right <= z.bar.right && z.hit === true, `${key}: Leave is inside the bar and hit`);
    }
    assert.deepEqual([m.styles.sizes.wide.width, m.styles.sizes.wide.height], [1440, 900]);
    assert.ok(v.fits, JSON.stringify(v));
  });
  test(`MSGR-15.11 AC1 ${name}: the return banner is a non-zero Return to call button inside the viewport, hit at its centre, with no Mute, camera or video area rendered`, () => {
    const b = m.banner;
    assert.equal(b.text, 'Return to call');
    assert.ok(b.ret.w > 0 && b.ret.h >= 44 && b.ret.right <= b.viewport.width && b.ret.bottom <= b.viewport.height && b.hit === true);
    for (const id of ['mute', 'camera', 'area']) assert.deepEqual([b[id].w, b[id].h], [0, 0], `${id} is not rendered`);
    assert.deepEqual([b.minHeight, b.radius], ['44px', '14px'], 'the board\'s pinned banner vocabulary');
    assert.ok(v.banner && v.ok, JSON.stringify(v));
  });
  test(`MSGR-15.12 AC1 ${name}: a video call's share state is MEASURED: the sharing bar, Stop sharing (hit at its centre), the source listbox with rows of at least 44 px and the control bar are non-zero boxes inside the window at 1440 x 900 and at its minimum size; the accessibility tree names Stop sharing`, () => {
    for (const key of ['wide', 'min']) {
      const z = m.share[key];
      assert.ok(z.bar.w > 0 && z.bar.h > 0 && z.bar.x >= 0 && z.bar.right <= z.width && z.bar.bottom <= z.height, `${key}: the sharing bar is inside ${z.width} x ${z.height}`);
      assert.ok(z.stop.w > 0 && z.stop.h >= 44 && z.stop.x >= z.bar.x && z.stop.right <= z.bar.right && z.stopHit === true, `${key}: Stop sharing is inside the bar, 44 px tall and hit at its centre`);
      assert.ok(z.list.w > 0 && z.list.bottom <= z.height && z.list.right <= z.width, `${key}: the listbox is inside the window`);
      assert.equal(z.rows.length, 3);
      for (const row of z.rows) assert.ok(row.h >= 44 && row.w > 0 && row.y >= z.list.y && row.bottom <= z.list.bottom + 1, `${key}: a row is at least 44 px and inside the listbox`);
      assert.ok(z.cancel.h >= 44 && z.cancel.right <= z.width, `${key}: Cancel is inside the window`);
      assert.ok(z.controlBar.bottom <= z.height && z.leave.bottom <= z.height && z.leave.right <= z.width, `${key}: the share UI pushed nothing of the control bar out of the window`);
    }
    assert.deepEqual([m.share.ax.stop.name, m.share.ax.share.name, m.share.ax.share.pressed, m.share.ax.list.name], ['Stop sharing', 'Stop sharing', 'true', 'Screen or window to share']);
    assert.ok(v.share, JSON.stringify(v));
  });
  test(`MSGR-15.11 ${name}: both theme screenshots exist and are different PNGs`, async () => {
    assert.deepEqual(report.callWindowScreenshots, callWindowShots(report.platform, report.arch));
    const shots = await Promise.all(report.callWindowScreenshots.map((file) => readFile(new URL(file, reportsDir))));
    for (const bytes of shots) assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(!shots[0].equals(shots[1]), 'the dark and light screenshots are different frames');
  });
}
