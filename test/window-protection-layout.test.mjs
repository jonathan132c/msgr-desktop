// MSGR-16.3-DESKTOP AC2 (measured layout), as a gate in `npm run check`. The withheld states (the locked chat's card, a locked preview column's note and
// emptied log, the call window's note) are MEASURED in the real Electron window by test/layout/window-protection.mjs (inside test/layout/probe.mjs,
// `npm run layout`) at 900, 1280 and 1600 px over the production screenshot-lock.js / call-window.js, markup and style files; this file reads the retained
// report of the CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the
// clause. It judges boxes and measured heights (a layout change), not element presence. The copy, the policy and the dispatcher are
// test/window-protection*.test.mjs. No reference artboard exists (named gap: Desktop.dc.html has no screenshot or unsupported-state screen).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { callNoteVerdict, columnVerdict, lockCardVerdict, probeWidths, unverifiedTitle, windowProtectionChecks, withheldNote } from './layout/window-protection.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));
const within = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;

test('MSGR-16.3 AC2 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
for (const { name, report } of reports) {
  const m = report.measurements.windowProtection ?? {};
  test(`MSGR-16.3 AC2 ${name}: the report is for these sources and ran the three withheld checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => windowProtectionChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...windowProtectionChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
    assert.deepEqual(Object.keys(m.perWidth ?? {}).map(Number), [...probeWidths], 'measured at every probe width');
  });
  for (const w of probeWidths) {
    const p = m.perWidth?.[w], call = m.callNote?.[w];
    test(`MSGR-16.3 AC2 ${name} @${w}: the locked chat's card is a real box inside the conversation with the unverified title, and the transcript and composer measure to nothing where they were boxes`, () => {
      assert.ok(p, 'the measurement was retained');
      assert.ok(p.before.transcript.shown && p.before.transcript.scrollHeight > 0 && p.before.composer.shown && p.before.card.shown === false, 'the unlocked control: content shown, no card');
      const c = p.locked.card;
      assert.ok(c.shown && c.w > 0 && c.h > 0 && within(c, p.locked.conversation), JSON.stringify(c));
      assert.deepEqual([p.locked.title, p.locked.titleShown, p.locked.role, p.locked.state], [unverifiedTitle, true, 'group', 'locked']);
      assert.deepEqual([p.locked.transcript.shown, p.locked.transcript.h, p.locked.composer.shown], [false, 0, false]);
      assert.ok(lockCardVerdict({ before: p.before, locked: p.locked }).ok);
    });
    test(`MSGR-16.3 AC2 ${name} @${w}: the locked preview column holds ONE note box under its head, no kept child and a shorter log; the sibling keeps its three rows`, () => {
      const col = p.locked.column, note = p.locked.note, head = p.locked.head;
      assert.deepEqual([p.before.locked.children, p.before.sibling.children, p.before.locked.noteCount], [3, 3, 0]);
      assert.ok(note.shown && note.w > 0 && note.h > 0 && within(note, col) && note.y >= head.bottom - 1, JSON.stringify({ note, head }));
      assert.deepEqual([p.locked.noteCount, p.locked.text, p.locked.role2, p.locked.label, p.locked.dataLocked], [1, unverifiedTitle, 'group', unverifiedTitle, 'true']);
      assert.equal(p.locked.log.children, 0); assert.ok(p.locked.log.scrollHeight < p.before.locked.scrollHeight, `${p.locked.log.scrollHeight} vs ${p.before.locked.scrollHeight}`);
      assert.deepEqual([p.locked.sibling.children, p.locked.sibling.dataLocked, p.locked.sibling.noteCount], [3, 'false', 0]);
      assert.ok(p.locked.sibling.scrollHeight > 0);
      assert.ok(columnVerdict({ before: { locked: p.before.locked, sibling: p.before.sibling, noteCount: p.before.locked.noteCount },
        locked: { column: col, head, note, noteCount: p.locked.noteCount, text: p.locked.text, role: p.locked.role2, label: p.locked.label, dataLocked: p.locked.dataLocked, log: p.locked.log, sibling: p.locked.sibling } }).ok);
    });
    test(`MSGR-16.3 AC2 ${name} @${w}: the call window's note is a role=status box under #call-note inside the window with the closed copy, then a zero box`, () => {
      assert.ok(call, 'the measurement was retained');
      const s = call.shown, n = s.note;
      assert.ok(n.shown && n.w > 0 && n.h > 0 && n.x >= 0 && n.right <= s.win.w && n.bottom <= s.win.h && n.y >= s.above.bottom - 1, JSON.stringify(n));
      assert.deepEqual([s.text, s.role, s.polite, s.win.w], [withheldNote, 'status', 'polite', w]);
      assert.deepEqual([call.cleared.note.shown, call.cleared.text, call.cleared.hidden], [false, '', true]);
      assert.ok(callNoteVerdict(call).ok);
    });
  }
}
