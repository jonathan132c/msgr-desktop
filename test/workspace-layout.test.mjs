// Gate side of the workspace layout evidence (MSGR-13.1-DESKTOP): `npm run check` cannot boot Electron, so it verifies
// the RETAINED report `npm run layout` (test/layout/probe.mjs) measured in the production-sandboxed window. A report
// counts only if every required check passed AND its source digest matches the code being gated; the gate also
// re-derives the story's proportions from the retained measurements instead of trusting the pass flags alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir, repoRoot, requiredChecks, shotName, ticket, tolerance, widths } from './layout/evidence.mjs';

const pkg = JSON.parse(await readFile(new URL('package.json', repoRoot), 'utf8'));
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));
const digest = await layoutDigest();
const near = (value, want, tol) => typeof value === 'number' && Math.abs(value - want) <= tol;

test('at least one retained workspace layout report exists', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/: run `npm run layout` on a host with a window server');
});
for (const { name, report } of reports) {
  test(`${name}: a passing layout run of the pinned Electron for this ticket`, () => {
    assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.electron, pkg.devDependencies.electron); assert.equal(report.result, 'pass');
  });
  test(`${name}: every required layout check ran and passed`, () => {
    assert.deepEqual(report.checks.map((c) => c.name), [...requiredChecks]);
    assert.deepEqual(report.checks.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`${name}: the report proves the current layout sources (re-run \`npm run layout\` after changing them)`, () => {
    assert.equal(report.sourceDigest, digest);
  });
  test(`${name}: >= 900 px the rail is 72 px, the list about 320 px, details about 300 px, the conversation the rest`, () => {
    const m = report.measurements['1280'];
    assert.ok(near(m.rail.w, 72, tolerance.rail), JSON.stringify(m.rail));
    assert.ok(near(m.list.w, 320, tolerance.column)); assert.ok(near(m.details.w, 300, tolerance.column));
    assert.ok(near(m.rail.w + m.list.w + m.conversation.w + m.details.w, 1280, tolerance.edge));
    const collapsed = report.measurements['1280-collapsed'];
    assert.equal(collapsed.details.shown, false); assert.ok(near(collapsed.conversation.w, m.conversation.w + m.details.w, tolerance.edge));
  });
  test(`${name}: below 900 px details overlay the conversation without reflowing it`, () => {
    const open = report.measurements['800'], closed = report.measurements['800-closed'];
    assert.ok(open.details.shown && open.details.x < open.conversation.right && open.details.right > open.conversation.x);
    assert.deepEqual(closed.conversation, open.conversation);
  });
  test(`${name}: below 640 px list and conversation stack, one at a time, full width beside the rail`, () => {
    const conv = report.measurements['600'], list = report.measurements['600-list'];
    assert.ok(conv.conversation.shown && !conv.list.shown && near(conv.conversation.w, 600 - conv.rail.w, tolerance.edge));
    assert.ok(list.list.shown && !list.conversation.shown && near(list.list.w, 600 - list.rail.w, tolerance.edge));
    const uncovered = report.measurements['600-back-details'];
    assert.ok(uncovered.list.shown && !uncovered.details.shown && !uncovered.conversation.shown, 'Back with the details open leaves no slide-over over the list');
  });
  // MSGR-13.8-DESKTOP AC1/AC2, re-derived from the MEASURED boxes and computed styles, not from element presence.
  test(`${name}: multi-chat: 4 columns at 1600 px and 3 below it, every column at least 320 px, side by side`, () => {
    const wide = report.measurements['1600-multi'], narrow = report.measurements['1599-multi'];
    assert.equal(wide.cols.length, 4); assert.equal(narrow.cols.length, 3);
    for (const m of [wide, narrow]) {
      for (const [i, c] of m.cols.entries()) {
        assert.ok(c.box.shown && c.box.w >= 320, JSON.stringify(c.box));
        if (i > 0) assert.ok(m.cols[i - 1].box.right <= c.box.x, 'columns are disjoint, in order');
      }
    }
    assert.deepEqual(narrow.cols.map((c) => c.name), ['Window 1: Note to Self', 'Window 2: Tenants Union', 'Window 3: Dad'], 'the rightmost non-active column closed');
  });
  test(`${name}: multi-chat: exactly the active column carries the 3 px accent inset and the accent-filled number`, () => {
    for (const m of [report.measurements['1600-multi'], report.measurements['1599-multi']]) {
      assert.equal(m.cols.filter((c) => c.active).length, 1);
      for (const c of m.cols) {
        const line = /inset/.test(c.shadow) && c.shadow.includes('0px 3px 0px') && c.shadow.includes(m.accent);
        assert.equal(line, c.active, c.shadow);
        assert.ok(c.slot.box.shown && c.slot.box.w >= 26 && c.slot.box.h === 26, JSON.stringify(c.slot.box));
        assert.equal(c.slot.bg, c.active ? m.accent : m.raised); if (c.active) assert.equal(c.slot.ink, m.onAccent);
      }
    }
  });
  test(`${name}: multi-chat: at the limit no +N badge shows and the hint names the limit`, () => {
    const wide = report.measurements['1600-multi'], narrow = report.measurements['1599-multi'];
    for (const [m, n] of [[wide, 4], [narrow, 3]]) {
      assert.equal(m.badges.filter((b) => b.shown && b.state === 'add').length, 0);
      assert.equal(m.hint, `All ${n} windows are open. Close one to add another, or click a chat to replace the active window.`);
    }
  });
  test(`${name}: one retained PNG screenshot per measured width`, async () => {
    assert.deepEqual(report.screenshots, widths.map((w) => shotName(report.platform, report.arch, w)));
    for (const file of report.screenshots) {
      const bytes = await readFile(new URL(file, reportsDir));
      assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], file);
    }
  });
  test(`${name}: the report carries no host-absolute path`, async () => {
    const text = await readFile(new URL(name, reportsDir), 'utf8');
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
  });
}
