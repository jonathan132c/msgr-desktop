// MSGR-11.290-DESKTOP (review nits of MSGR-13.9): nit 1 test/layout/shortcuts.mjs leaves no production before-input-event binding on the window
// it measured (N1, driven through the real exported probeShortcuts over a fake EventEmitter webContents and the REAL dist/main/shortcut-keys.js
// binding), nit 2 the member menu's Escape returns focus to the action button that opened it by keyboard (N2, the PRODUCTION groups-members.js in
// the node fake DOM; element focus, not a measured Electron layout: a named gap). R1 (the binding is held through the Cmd/Ctrl+W and Cmd/Ctrl+R
// strokes: the layout window has Electron's DEFAULT menu, whose Reload would run on R otherwise), R2 (a right-click still returns to the first
// action) and R3 (every close that does not restore clears the opener) are PRESERVATION controls: green before and after the fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { probeShortcuts } from './layout/shortcuts.mjs';
import { bindWorkspaceShortcuts } from '../dist/main/shortcut-keys.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadMembersUi } from './fixtures/groups/groups-members-ui.mjs';

const menuKey = [{ key: 'ContextMenu', isTrusted: true }, { key: 'F10', shiftKey: true, isTrusted: true }];

/** Runs the real probe over a fake window; `at` snapshots / drives the page at a named step. */
async function probe() {
  const wc = new EventEmitter(), ignored = [], seen = { held: null, listeners: 0 };
  Object.assign(wc, { sendInputEvent() {}, setIgnoreMenuShortcuts: (v) => { ignored.push(v); }, capturePage: async () => ({ toBitmap: () => Buffer.alloc(4), toPNG: () => Buffer.alloc(8) }) });
  const win = { webContents: wc, show() {}, focus() {}, isDestroyed: () => false };
  const answers = { 'count before': 2, 'count after': 1, 'the sent text': 'a\nb' };
  const run = async (_code, label) => (Object.hasOwn(answers, label) ? answers[label] : true);
  const chord = { type: 'keyDown', key: 'w', meta: process.platform === 'darwin', control: process.platform !== 'darwin' };
  const until = async (_code, label) => {
    if (label === 'the real Cmd/Ctrl+W closed the active column') wc.emit('before-input-event', { preventDefault() {} }, chord);
    if (label === 'the real Cmd/Ctrl+R quoted a message') seen.held = wc.listenerCount('before-input-event');
  };
  const report = { platform: process.platform, arch: process.arch, measurements: {} };
  const before = wc.listenerCount('before-input-event');
  await probeShortcuts({ win, run, until, check() {}, report, resize: async () => {}, widths: [1280], reportsDir: new URL('file:///tmp/msgr-11-290/'), bindWorkspaceShortcuts,
    writeEvidence: async () => {} });
  return { wc, ignored, seen, before, after: wc.listenerCount('before-input-event'), report };
}

test('MSGR-11.290 N1: the shortcut probe removes its production before-input-event binding: the listener count after it is the count before it', async () => {
  const r = await probe();
  assert.equal(r.before, 0);
  assert.equal(r.after, r.before, 'no binding is left on the window the probe measured');
});

test('MSGR-11.290 R1: the production binding is held while Cmd/Ctrl+W and Cmd/Ctrl+R are pressed (the default menu would Reload / Close otherwise)', async () => {
  const r = await probe();
  assert.equal(r.seen.held, 1, 'exactly one production listener while R is pressed');
  assert.deepEqual(r.ignored, [true], 'the W chord reached setIgnoreMenuShortcuts(true)');
});

/** The Book club as an admin: the non-own member's row li (Make admin = children[2], Remove = children[3]). */
async function members() {
  const x = await groupsFixture();
  const listed = async () => { const s = await x.f.call('chats.status'), rows = []; for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); } return rows; };
  const ui = await loadMembersUi(x.handlers);
  ui.setRows(await listed()); ui.open('Book club'); await ui.idle('members shown');
  const list = ui.by('group-members-list'), menu = ui.by('member-menu');
  const li = list.children[ui.roster().findIndex((r) => r[0] !== 'You')];
  return { x, ui, menu, li, active: () => ui.dom.document.activeElement };
}

test('MSGR-11.290 N2: Escape in the member menu returns focus to the action button that opened it by keyboard (the row\'s second action), for ContextMenu and Shift+F10', async () => {
  const { x, ui, menu, li, active } = await members();
  try {
    const remove = li.children[3];
    assert.equal(remove.dataset.action, 'remove');
    for (const opener of menuKey) {
      remove.focus();
      ui.keyed(remove, opener);
      assert.equal(menu.hidden, false, opener.key);
      ui.key(menu.children[0], 'Escape');
      assert.deepEqual([menu.hidden, active()], [true, remove], `${opener.key}: focus is back on Remove`);
    }
  } finally { await x.cleanup(); }
});

test('MSGR-11.290 R2: a right-click falls back to the row\'s first action, and a keyboard open from the first action returns to it', async () => {
  const { x, ui, menu, li, active } = await members();
  try {
    ui.contextmenu(li); ui.key(menu.children[0], 'Escape');
    assert.deepEqual([menu.hidden, active()], [true, li.children[2]]);
    for (const opener of menuKey) { li.children[2].focus(); ui.keyed(li.children[2], opener); ui.key(menu.children[0], 'Escape'); assert.equal(active(), li.children[2], opener.key); }
  } finally { await x.cleanup(); }
});

test('MSGR-11.290 R3: a close that does not restore focus (Tab, an outside click, a redraw, an item click) clears the opener, so a right-click then Escape focuses the first action', async () => {
  const { x, ui, menu, li, active } = await members();
  try {
    const remove = li.children[3], rightClickThenEscape = (row, why) => { ui.contextmenu(row); ui.key(menu.children[0], 'Escape'); assert.equal(active(), row.children[2], why); };
    const open = () => { remove.focus(); ui.keyed(remove, menuKey[0]); assert.equal(menu.hidden, false); };
    open(); ui.key(menu.children[0], 'Tab'); assert.equal(menu.hidden, true); rightClickThenEscape(li, 'after Tab');
    open(); ui.documentClick(ui.by('group-live')); assert.equal(menu.hidden, true); rightClickThenEscape(li, 'after an outside click');
    // A redraw (the roster stamp moved): the menu closes with no focus move and the opener is gone.
    open();
    await x.addPending('00000000-0000-4000-8000-000000000042', 'pending');
    ui.tick(); await ui.idle('roster re-read');
    assert.equal(menu.hidden, true, 'the redraw closed the menu');
    const again = ui.by('group-members-list').children.find((c) => c.dataset.ref === li.dataset.ref);
    assert.notEqual(again, li, 'the row was redrawn');
    rightClickThenEscape(again, 'after a redraw');
    // A trusted item click: ONE call, and act()'s own refocus rule (not the opener) decides the focus.
    const row = ui.by('group-members-list').children.find((c) => c.dataset.ref === li.dataset.ref), take = row.children[3];
    take.focus(); ui.keyed(take, menuKey[1]); assert.equal(menu.hidden, false);
    ui.click(menu.children[0]); await ui.idle('promoted from the menu');
    assert.deepEqual(ui.calls.filter((c) => ['groups.setRole', 'groups.remove'].includes(c.channel)).map((c) => c.channel), ['groups.setRole']);
    const next = ui.by('group-members-list').children.find((c) => c.dataset.ref === li.dataset.ref);
    rightClickThenEscape(next, 'after an item click');
  } finally { await x.cleanup(); }
});
