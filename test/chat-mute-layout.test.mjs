// MSGR-16.7-DESKTOP (measured layout), as a gate in `npm run check`. Group details' Notifications row and the mute menu are MEASURED in the real Electron
// window by test/layout/chat-mute.mjs (inside test/layout/probe.mjs, `npm run layout`): the PRODUCTION chat-mute.js paints them from a controlled
// layout-only bridge, a REAL mouse click opens the menu, a real ArrowDown moves focus and a real Escape closes it. This file reads the retained report of the
// CURRENT layout sources (test/layout/reports/<digest16>/<platform>-<arch>.json) and re-derives each clause separately, so a red names the clause: the first
// row of the card above Who can send, its 44 px height, the label / value at the two ends on one line, the muted value colour, the menu inside the window under
// its opener, 44 px items and the keyboard. Presence and behaviour are test/chat-mute-ui.test.mjs's. Named gap: the artboard's 14 px row padding is the shared
// .details-row's --space-4 here (no new token value), and the mute menu has no artboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { layoutDigest, reportName, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { chatMuteChecks, keyboardVerdict, menuVerdict, rowVerdict } from './layout/chat-mute.mjs';

const digest = await layoutDigest(), reportsDir = digestDir(reportsBase, digest);
const names = (await readdir(reportsDir).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, report: JSON.parse(await readFile(new URL(name, reportsDir), 'utf8')) })));

test('MSGR-16.7 AC2 a retained layout report exists for the current layout sources', () => {
  assert.ok(reports.length > 0, 'no report under test/layout/reports/ for the current layout sources: run `node scripts/source-evidence.mjs` on a host with a window server');
});
test('MSGR-16.7 AC2 the gate\'s sources include the script, its theme file and its measurement; the verdicts reject a row that is not the card\'s first, or a menu outside the window', async () => {
  const evidence = await readFile(new URL('./layout/evidence.mjs', import.meta.url), 'utf8');
  for (const source of ['src/renderer/chat-mute.js', 'src/renderer/chat-mute.css', 'test/layout/chat-mute.mjs']) assert.ok(evidence.includes(`'${source}'`), `${source} is a layout source`);
  const row = { row: { x: 0, y: 0, w: 280, h: 44, tag: 'BUTTON' }, firstChild: true, outsideRules: true, label: { x: 16, y: 13, w: 80, h: 18, color: 'rgb(1, 1, 1)' }, value: { x: 160, y: 13, w: 104, h: 18, color: 'rgb(9, 9, 9)' },
    minHeight: '44px', token: '44px', padLeft: 16, padRight: 16, justify: 'space-between', display: 'flex', mutedColor: 'rgb(9, 9, 9)', haspopup: 'menu', valueText: 'Mentions only',
    next: { x: 0, y: 44, w: 280, h: 44, padLeft: 16, padRight: 16 } };
  assert.equal(rowVerdict(row).ok, true, 'a conforming synthetic row passes (the control)');
  for (const bad of [{ ...row, firstChild: false }, { ...row, outsideRules: false },{ ...row, row: { ...row.row, h: 40 } }, { ...row, justify: 'flex-start' }, { ...row, value: { ...row.value, color: 'rgb(1, 1, 1)' } },
    { ...row, padLeft: 14 }, { ...row, value: { ...row.value, y: 30 } }]) assert.equal(rowVerdict(bad).ok, false, JSON.stringify(rowVerdict(bad)));
  const menu = { menu: { x: 100, y: 44, w: 180, h: 330 }, row: row.row, viewport: { w: 1280, h: 800 }, items: Array.from({ length: 7 }, () => ({ x: 100, y: 44, w: 180, h: 44 })),
    roles: [...Array(6).fill('menuitemradio'), 'menuitemcheckbox'], checked: ['true', 'false', 'false', 'false', 'false', 'false', 'false'], focus: 0 };
  assert.equal(menuVerdict(menu).ok, true, 'a conforming synthetic menu passes (the control)');
  assert.equal(menuVerdict({ ...menu, menu: { ...menu.menu, x: 1200 } }).ok, false);
});
for (const { name, report } of reports) {
  const m = report.measurements.chatMute ?? {};
  test(`MSGR-16.7 AC2 ${name}: the report is for these sources and ran both chat-mute checks, passing`, () => {
    assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.sourceDigest, digest, 'the measured sources are the current ones');
    const ran = report.checks.filter((c) => chatMuteChecks.includes(c.name));
    assert.deepEqual(ran.map((c) => c.name), [...chatMuteChecks]);
    assert.deepEqual(ran.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`MSGR-16.7 AC2 ${name}: the Notifications row is the card's first row, 44 px tall, label and value at the two ends in the muted colour, padded as the rows beside it`, () => {
    const r = m.row;
    assert.equal(r.firstChild, true); assert.equal(r.outsideRules, true, 'outside the Permissions group'); assert.equal(r.row.tag, 'BUTTON');
    assert.ok(r.row.h >= 44 - 0.5, `${r.row.h} px tall`); assert.equal(r.minHeight, r.token);
    assert.ok(r.label.x < r.value.x, 'the label before the value'); assert.equal(r.justify, 'space-between');
    assert.equal(r.value.color, r.mutedColor); assert.notEqual(r.label.color, r.mutedColor);
    assert.deepEqual([r.padLeft, r.padRight], [r.next.padLeft, r.next.padRight], 'the same padding as Who can send');
    assert.ok(r.row.y + r.row.h <= r.next.y + 1, 'above Who can send');
    assert.equal(rowVerdict(r).ok, true, JSON.stringify(rowVerdict(r)));
  });
  test(`MSGR-16.7 AC2 ${name}: the real click opened the menu inside the window under the row, items at least 44 px tall, Mentions only last; a real ArrowDown moved focus and Escape closed it`, () => {
    const { menu, keyboard } = m;
    assert.equal(menu.items.length, 7); assert.ok(menu.items.every((i) => i.h >= 43.5), 'every item at least 44 px');
    assert.deepEqual(menu.roles, [...Array(6).fill('menuitemradio'), 'menuitemcheckbox']);
    assert.equal(menuVerdict(menu).ok, true, JSON.stringify(menuVerdict(menu)));
    assert.equal(keyboard.afterArrow.focus, 1); assert.equal(keyboard.afterArrow.ring, true);
    assert.deepEqual([keyboard.afterEscape.menuHidden, keyboard.afterEscape.focusOnRow, keyboard.afterEscape.expanded], [true, true, 'false']);
    assert.equal(m.sends, 0, 'opening, moving and closing sent no request');
  });
}
