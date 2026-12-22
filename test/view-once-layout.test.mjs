// MSGR-14.14-DESKTOP AC2.f (measured layout), as a gate in `npm run check`. The view-once dialog's geometry, focus and Open / Escape flow
// are MEASURED in the real Electron window by test/layout/view-once.mjs (inside test/layout/probe.mjs, `npm run layout`), driven by real
// input over the production view-once.js, markup and style file; this file reads the retained report of the CURRENT layout sources
// (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the clause. The dispatcher,
// consume and protection behaviour is test/view-once*.test.mjs; no CSS engine runs there. No reference artboard exists (named gap).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { viewOnceChecks, viewOnceClosedVerdict, viewOnceRefusedVerdict, viewOnceShape, viewOnceShownVerdict } from './layout/view-once.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

test('MSGR-14.14 AC2.f a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const { shown, closed, refused } = report.measurements.viewOnce ?? {};
  test(`MSGR-14.14 AC2.f ${name}: the report is for these sources and ran both view-once checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => viewOnceChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...viewOnceChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-14.14 AC2.f ${name}: the dialog fills the window, fixed above the workspace on the page background, as a modal dialog`, () => {
    assert.ok(shown, 'the measurement was retained');
    const d = shown.dialog;
    assert.deepEqual([d.state, d.position, d.z, d.role, d.modal], ['shown', 'fixed', '3', 'dialog', 'true']);
    assert.deepEqual([d.box.x, d.box.y], [0, 0]);
    assert.ok(near(d.box.w, shown.win.w, 1) && near(d.box.h, shown.win.h, 1), `${d.box.w} x ${d.box.h} vs the window ${shown.win.w} x ${shown.win.h}`);
    assert.equal(d.bg, shown.pageBg);
    assert.ok(viewOnceShownVerdict(shown).surface);
  });
  test(`MSGR-14.14 AC2.f ${name}: the head row: the uppercase 600 muted title in the meta size, the Close button at least 44 px square 24 px from the right edge, focus on Close`, () => {
    assert.equal(shown.head.y, 0); assert.ok(shown.head.h >= 44);
    assert.deepEqual([shown.title.text, shown.title.size === shown.meta, shown.title.weight, shown.title.transform, shown.title.color === shown.muted], ['View once', true, '600', 'uppercase', true]);
    assert.ok(shown.close.box.w >= 44 && shown.close.box.h >= 44, `${shown.close.box.w} x ${shown.close.box.h}`);
    assert.ok(near(shown.win.w - shown.close.box.right, 24, 1), `right gap ${shown.win.w - shown.close.box.right}`);
    assert.deepEqual([shown.close.name, shown.focus], ['Close view once', 'view-once-close']);
    assert.ok(viewOnceShownVerdict(shown).head && viewOnceShownVerdict(shown).close);
  });
  test(`MSGR-14.14 AC2.f ${name}: the stage fills under the head and the ${viewOnceShape.width} x ${viewOnceShape.height} picture sits at its own size, centred in it`, () => {
    const s = shown.stage, c = shown.canvas.box;
    assert.ok(near(s.y, shown.head.bottom, 1) && near(s.bottom, shown.win.h, 1) && s.h > 0, JSON.stringify(s));
    assert.deepEqual([shown.canvas.width, shown.canvas.height, c.w, c.h, shown.canvas.hidden, shown.note.hidden], [viewOnceShape.width, viewOnceShape.height, viewOnceShape.width, viewOnceShape.height, false, true]);
    assert.ok(near(c.x + c.w / 2, s.x + s.w / 2, 1) && near(c.y + c.h / 2, s.y + s.h / 2, 1), 'centred');
    assert.ok(viewOnceShownVerdict(shown).ok, JSON.stringify(viewOnceShownVerdict(shown)));
    assert.deepEqual(shown.asks, ['viewOnce.open'], 'a real click asked viewOnce.open exactly once');
  });
  test(`MSGR-14.14 AC2.f ${name}: a real Escape closes the dialog, zeroes the bitmap and the tile reads Opened`, () => {
    assert.deepEqual([closed.dialog.state, closed.dialog.box.shown, closed.canvas.width, closed.canvas.height, closed.canvas.hidden], ['closed', false, 0, 0, true]);
    assert.deepEqual([closed.tile.said, closed.tile.openHidden, closed.tile.boxState], ['Opened', true, 'opened']);
    assert.ok(viewOnceClosedVerdict(closed));
  });
  test(`MSGR-14.14 AC2.f ${name}: a refused answer shows the sentence centred in the muted meta-size line, no picture, no Try again, the tile unchanged`, () => {
    assert.equal(refused.dialog.state, 'refused');
    assert.deepEqual([refused.note.hidden, refused.note.text === refused.sentence, refused.note.size === refused.meta, refused.note.align, refused.note.color === refused.muted], [false, true, true, 'center', true]);
    assert.ok(near(refused.note.box.x + refused.note.box.w / 2, refused.win.w / 2, 1));
    assert.deepEqual([refused.canvas.box.shown, refused.retryHidden, refused.tile.said, refused.tile.openHidden], [false, true, 'View once', false]);
    assert.ok(viewOnceRefusedVerdict(refused));
  });
}
