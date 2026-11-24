// MSGR-13.4-DESKTOP through the VERBATIM renderer scripts (ui.js + chats.js + folders.js, fixtures/folders/folders-ui.mjs) over
// the production dispatcher, boundaries, folder service and account sync (real store, real libsignal phone):
//   AC1 (UI): the All | user folders | Unread strip, the filter (measured as the rows the list shows), every chat reachable in
//     All after a delete, Settings > Chat folders create / rename / drag and keyboard reorder, and the row's Move to folder;
//   AC2: right-click / press-and-hold / Shift+F10 on a USER tab opens exactly Edit, Reorder, Delete (the fixed tabs open
//     nothing), the menu's keyboard focus, Delete, and text entry never acting as a destructive shortcut.
// MSGR-13.5-DESKTOP (tests named MSGR-13.5): Delete asks first (Cancel / Escape / untrusted clicks send nothing), from the tab
// menu and Settings; focus and selection recover; the Undo toast before vs after expiry (its own timer vs the main clock); the
// fixed tabs write-proof by pointer, hold and keyboard.
// The named 13.2 gap holds: nothing calls the activity writer in production yet, so the Unread tab is fed by the production
// writer (chats.ts recordConversationActivity) here and is not claimed live.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { foldersUi } from './fixtures/folders/folders-ui.mjs';
import { refs } from './fixtures/folders/state.mjs';
import { events } from './fixtures/account-sync/phone.mjs';

const all = ['Alice Liddell', 'Note to Self', 'Book club'];
const folderNames = (u) => (accountView(u.f.h.store()).folders ?? []).map((x) => x.name);
/** Work holds Alice and Book club; written through the production dispatcher, then shown after one poll. */
async function withWork(u) {
  const work = (await u.f.call('chats.folderCreate', { name: 'Work' })).ref;
  for (const rowRef of [refs.alice, refs.group]) await u.f.call('chats.folderMove', { rowRef, folderRef: work });
  await u.poll(u.showsTabs(['All', 'Work', 'Unread']), 'Work tab shown');
  return work;
}
const openedBy = (u) => u.menu.dataset.state;
const menuItems = (u) => u.menu.children.map((b) => b.textContent);

test('AC1 the strip is All, the user folders in order, Unread; a user tab filters the rows, All shows every chat', async () => {
  const u = await foldersUi();
  try {
    await u.ready();
    assert.deepEqual(u.tabs(), [{ text: 'All', kind: 'all', selected: true, tabIndex: 0 }, { text: 'Unread', kind: 'unread', selected: false, tabIndex: -1 }]);
    assert.deepEqual(u.shown(), all);
    await withWork(u);
    u.tab('Work').click();
    assert.deepEqual(u.shown(), ['Alice Liddell', 'Book club'], 'Work shows only its chats');
    assert.deepEqual(u.tabs().map((t) => [t.text, t.selected]), [['All', false], ['Work', true], ['Unread', false]]);
    u.tab('All').click();
    const listed = (await u.f.call('chats.status')).rows;
    assert.deepEqual([u.shown(), u.shown().length], [all, listed], 'All: every listed chat is reachable');
    // Unread, fed through the production activity writer (named gap: no production caller yet).
    await u.f.h.chats.recordConversationActivity('conv-group', { at: u.f.h.clock.now, unreadCount: 4, mentioned: false });
    await u.poll(() => u.view.rows.children.some((r) => r.dataset.title === 'Book club' && r.getAttribute('aria-label').includes('4 unread')), 'unread badge');
    u.tab('Unread').click();
    assert.deepEqual(u.shown(), ['Book club']);
  } finally { await u.cleanup(); }
});

test('AC2 right-click on a user tab opens exactly Edit, Reorder, Delete with focus on Edit; on All or Unread nothing opens', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    for (const fixed of ['All', 'Unread']) {
      const e = u.tab(fixed).dispatch('contextmenu');
      assert.equal(u.menu.hidden, true, `${fixed}: no menu`); assert.equal(e.defaultPrevented, true, 'the platform menu is suppressed too');
    }
    u.tab('Work').dispatch('contextmenu');
    assert.deepEqual([u.menu.hidden, openedBy(u), menuItems(u)], [false, 'open-context', ['Edit', 'Reorder', 'Delete']]);
    assert.equal(u.view.focused(), u.by('folder-menu-edit'));
    assert.equal(u.tab('Work').getAttribute('aria-expanded'), 'true');
    u.by('workspace').click();
    assert.equal(u.menu.hidden, true, 'a press outside closes it');
  } finally { await u.cleanup(); }
});

test('AC2 press-and-hold opens the same menu only once the hold timer expires; a release before it opens nothing and the hold selects nothing', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    u.tab('Work').dispatch('pointerdown', { button: 0 }); u.tab('Work').dispatch('pointerup');
    await u.poll(() => u.strip.dataset.state === 'linked', 'poll after a short press');
    assert.equal(u.menu.hidden, true, 'released before the threshold: no menu');
    u.tab('Unread').dispatch('pointerdown', { button: 0 });
    await u.poll(() => u.strip.dataset.state === 'linked', 'hold on a fixed tab');
    assert.equal(u.menu.hidden, true, 'holding a fixed tab opens nothing');
    u.tab('Work').dispatch('pointerdown', { button: 0 });
    assert.equal(u.menu.hidden, true, 'not before the timer');
    await u.poll(() => u.menu.dataset.state === 'open-hold', 'hold timer expired');
    assert.deepEqual([menuItems(u), u.view.focused()], [['Edit', 'Reorder', 'Delete'], u.by('folder-menu-edit')]);
    u.tab('Work').dispatch('pointerup'); u.tab('Work').click();
    assert.deepEqual(u.tabs().map((t) => t.selected), [true, false, false], 'the release of the hold selected nothing');
    assert.equal(u.menu.hidden, false);
  } finally { await u.cleanup(); }
});

test('AC2 keyboard: roving focus across the tabs, Shift+F10 / ContextMenu on a user tab opens the menu, arrows move in it, Escape returns focus', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    u.view.key(u.tab('All'), 'ArrowRight');
    assert.equal(u.view.focused(), u.tab('Work'));
    assert.deepEqual(u.tabs().map((t) => t.tabIndex), [-1, 0, -1], 'one tab stop: the focused tab');
    u.view.key(u.tab('All'), 'ArrowLeft');
    assert.equal(u.view.focused(), u.tab('Unread'), 'wraps');
    u.view.key(u.tab('Unread'), 'ContextMenu'); u.tab('Unread').dispatch('keydown', { key: 'F10', shiftKey: true });
    assert.equal(u.menu.hidden, true, 'no menu on a fixed tab');
    u.tab('Work').dispatch('keydown', { key: 'F10', shiftKey: true });
    assert.deepEqual([openedBy(u), u.view.focused()], ['open-key', u.by('folder-menu-edit')]);
    u.view.key(u.by('folder-menu-edit'), 'ArrowDown'); assert.equal(u.view.focused(), u.by('folder-menu-reorder'));
    u.view.key(u.by('folder-menu-reorder'), 'End'); assert.equal(u.view.focused(), u.by('folder-menu-delete'));
    u.view.key(u.by('folder-menu-delete'), 'ArrowDown'); assert.equal(u.view.focused(), u.by('folder-menu-edit'), 'wraps');
    u.view.key(u.by('folder-menu-edit'), 'Escape');
    assert.deepEqual([u.menu.hidden, u.view.focused(), u.tab('Work').getAttribute('aria-expanded')], [true, u.tab('Work'), 'false']);
    u.view.key(u.tab('Work'), 'ContextMenu');
    assert.equal(openedBy(u), 'open-key', 'the ContextMenu key too');
  } finally { await u.cleanup(); }
});

// MSGR-13.5-DESKTOP (named regression: the 13.4 Delete above deleted at once, unconfirmed; it now asks first).
const deleteFromTab = (u, name) => { u.tab(name).dispatch('contextmenu'); u.by('folder-menu-delete').click(); };
const dialog = (u) => ({ open: !u.confirm.hidden, state: u.confirm.dataset.state, name: u.by('folder-delete-name').textContent });

test('MSGR-13.5 AC1 Delete from the tab menu asks first: Cancel or Escape sends nothing, keeps the folder and returns focus to the tab', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    deleteFromTab(u, 'Work');
    assert.deepEqual([dialog(u), u.menu.hidden, u.view.focused()], [{ open: true, state: 'open', name: 'Work' }, true, u.by('folder-delete-cancel')], 'focus on Cancel');
    u.by('folder-delete-cancel').click();
    assert.deepEqual([dialog(u).open, u.confirm.dataset.answer, u.view.focused()], [false, 'cancelled', u.tab('Work')]);
    deleteFromTab(u, 'Work');
    u.view.key(u.by('folder-delete-cancel'), 'Escape');
    assert.deepEqual([dialog(u).open, u.view.focused()], [false, u.tab('Work')], 'Escape is Cancel');
    deleteFromTab(u, 'Work');
    for (const k of ['Delete', 'Backspace', 'Enter']) u.view.key(u.by('folder-delete-cancel'), k);
    u.by('folder-delete-ok').click(); // a script-made (untrusted) click
    assert.equal(dialog(u).open, true, 'no key and no untrusted click deletes');
    u.view.key(u.by('folder-delete-cancel'), 'Tab');
    assert.equal(u.view.focused(), u.by('folder-delete-ok'), 'Tab stays inside the dialog');
    u.by('folder-delete-cancel').click();
    await u.poll(() => u.strip.dataset.state === 'linked', 'settle after Cancel');
    assert.deepEqual([u.calls('chats.folderDelete'), folderNames(u), u.tabs().map((t) => t.text), u.toast.hidden], [[], ['Work'], ['All', 'Work', 'Unread'], true]);
  } finally { await u.cleanup(); }
});

test('MSGR-13.5 AC1 keyboard Delete of the ACTIVE folder: one chats.folderDelete, its chats stay in All, selection and focus recover to All', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); const work = await withWork(u);
    u.tab('Work').click();
    assert.equal(u.shown().length, 2);
    u.tab('Work').dispatch('keydown', { key: 'F10', shiftKey: true });
    u.view.key(u.by('folder-menu-edit'), 'End');
    assert.equal(u.view.focused(), u.by('folder-menu-delete'));
    u.by('folder-menu-delete').click(); // Enter on the focused item
    u.view.key(u.by('folder-delete-cancel'), 'Tab');
    u.press(u.view.focused()); // Enter on the focused Delete: the platform's trusted click
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'delete answered');
    assert.deepEqual(u.calls('chats.folderDelete'), [{ ref: work }], 'exactly one delete, by the opaque ref');
    assert.deepEqual([u.tabs().map((t) => [t.text, t.selected, t.tabIndex]), u.strip.dataset.active], [[['All', true, 0], ['Unread', false, -1]], 'all']);
    assert.equal(u.view.focused(), u.tab('All'), 'focus is on the All tab (measured)');
    const listed = (await u.f.call('chats.status')).rows;
    assert.deepEqual([u.shown(), u.shown().length], [all, listed], 'measured: no row is hidden under All');
    assert.deepEqual(folderNames(u), [], 'deleted in the account state (and synced)');
    assert.deepEqual([u.toast.hidden, u.toast.dataset.state, u.by('folder-undo-text').textContent], [false, 'shown', 'Work deleted. Its chats are still in All.']);
    assert.deepEqual(u.heard(), ['Work deleted. Undo is available for 5 seconds: Control or Command Z.'], 'said once, through the polite status region');
  } finally { await u.cleanup(); }
});

test('MSGR-13.5 AC1 Settings > Chat folders has a labelled Delete per folder that asks through the same dialog; focus recovers into the list', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    await u.f.call('chats.folderCreate', { name: 'Home' });
    await u.poll(u.showsTabs(['All', 'Work', 'Home', 'Unread']), 'Home tab');
    const del = (name) => u.item(name).children[5];
    assert.deepEqual(u.by('folders-list').children.map((li) => [del(li.children[0].textContent).textContent, del(li.children[0].textContent).getAttribute('aria-label')]),
      [['Delete', 'Delete Work'], ['Delete', 'Delete Home']], 'one Delete per user folder, none for All or Unread');
    del('Work').click();
    assert.deepEqual(dialog(u), { open: true, state: 'open', name: 'Work' });
    u.by('folder-delete-cancel').click();
    assert.equal(u.view.focused(), del('Work'), 'Cancel returns focus to that Delete');
    del('Work').click(); u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'settings delete answered');
    assert.deepEqual([folderNames(u), u.tabs().map((t) => t.text)], [['Home'], ['All', 'Home', 'Unread']]);
    assert.equal(u.view.focused(), u.item('Home'), 'focus moves to the next folder in the list');
    assert.equal(u.toast.hidden, false);
  } finally { await u.cleanup(); }
});

test('MSGR-13.5 AC2 Undo in the toast before it expires restores the folder at its place with its chats; focus returns to it', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); const work = await withWork(u);
    await u.f.call('chats.folderCreate', { name: 'Home' });
    await u.poll(u.showsTabs(['All', 'Work', 'Home', 'Unread']), 'Home tab');
    deleteFromTab(u, 'Work'); u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'delete answered');
    u.f.h.clock.now += 4999; // the main process's clock, just inside its window
    u.by('folder-undo-button').click();
    await u.view.until(() => u.toast.dataset.state === 'restored', 'undo answered');
    assert.deepEqual(u.calls('chats.folderUndo'), [{}], 'one undo, naming nothing');
    assert.deepEqual([folderNames(u), u.tabs().map((t) => t.text), u.toast.hidden], [['Work', 'Home'], ['All', 'Work', 'Home', 'Unread'], true]);
    assert.deepEqual([u.tab('Work').dataset.ref, u.view.focused()], [work, u.tab('Work')], 'the same folder (same ref), focused');
    assert.deepEqual(u.heard().at(-1), 'Folder restored.');
    u.tab('Work').click();
    assert.deepEqual(u.shown(), ['Alice Liddell', 'Book club'], 'its chats came back with it');
    u.tab('All').click();
    assert.deepEqual(u.shown(), all, 'and every chat is still in All');
  } finally { await u.cleanup(); }
});

test('MSGR-13.5 AC2 expiry: the toast hides when its timer fires; a late Undo past the main clock\'s 5 s restores nothing and says so', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    await u.f.call('chats.folderCreate', { name: 'Home' });
    await u.poll(u.showsTabs(['All', 'Work', 'Home', 'Unread']), 'Home tab');
    deleteFromTab(u, 'Work'); u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'first delete answered');
    assert.equal(u.expireToast(), 1, 'one toast timer was armed');
    assert.deepEqual([u.toast.hidden, u.toast.dataset.state, u.calls('chats.folderUndo')], [true, 'expired', []], 'expired: no Undo to press, nothing sent');
    delete u.confirm.dataset.answer;
    deleteFromTab(u, 'Home'); u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'second delete answered');
    u.f.h.clock.now += 5000; // the main process's deadline passed while the toast still shows
    u.by('folder-undo-button').click();
    await u.view.until(() => u.toast.dataset.state === 'unavailable', 'late undo answered');
    assert.deepEqual([u.calls('chats.folderUndo').length, folderNames(u), u.tabs().map((t) => t.text)], [1, [], ['All', 'Unread']], 'nothing restored');
    assert.equal(u.heard().at(-1), 'Undo is no longer available.');
  } finally { await u.cleanup(); }
});

test('MSGR-13.5 AC2 All and Unread cannot be removed: no menu by pointer, hold or keyboard, no Settings Delete, no key writes, and the dispatcher refuses their refs', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    for (const fixed of ['All', 'Unread']) {
      u.tab(fixed).dispatch('contextmenu'); u.tab(fixed).click();
      assert.equal(u.menu.hidden, true, `${fixed}: pointer opens nothing`);
      u.tab(fixed).dispatch('pointerdown', { button: 0 });
      assert.equal(u.view.timers.filter((t) => t.ms === 500).length, 0, `${fixed}: no hold timer is armed`);
      for (const key of ['ContextMenu', 'Delete', 'Backspace']) u.view.key(u.tab(fixed), key);
      u.tab(fixed).dispatch('keydown', { key: 'F10', shiftKey: true });
      assert.deepEqual([u.menu.hidden, u.confirm.hidden], [true, true], `${fixed}: the keyboard opens nothing`);
    }
    await u.poll(() => u.strip.dataset.state === 'linked', 'a poll after the holds');
    assert.deepEqual([u.menu.hidden, u.confirm.hidden], [true, true], 'a hold past the threshold opened nothing');
    assert.deepEqual(u.by('folders-list').children.map((li) => li.children[0].textContent), ['Work'], 'Settings lists (and offers Delete for) user folders only');
    for (const ref of ['all', 'unread']) await assert.rejects(u.f.call('chats.folderDelete', { ref }), /capability refused/, `forged delete of ${ref}`);
    assert.deepEqual([u.calls('chats.folderDelete'), u.calls('chats.folderUndo'), u.tabs().map((t) => t.text)], [[], [], ['All', 'Work', 'Unread']]);
  } finally { await u.cleanup(); }
});

test('AC2 text entry is never a destructive shortcut: Delete/Backspace edit the rename field, Escape cancels, and Delete on a tab does nothing', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    u.view.key(u.tab('Work'), 'Delete'); u.view.key(u.tab('Work'), 'Backspace');
    assert.equal(u.menu.hidden, true);
    u.tab('Work').dispatch('contextmenu');
    u.view.key(u.by('folder-menu-edit'), 'Delete');
    assert.equal(u.menu.hidden, false, 'Delete on a menu item is not the Delete item');
    u.by('folder-menu-edit').click();
    const field = u.by('folders-rename-name');
    assert.deepEqual([u.view.body.dataset.view, u.settings.hidden, u.by('folders-rename').hidden, u.view.focused(), field.value],
      ['settings', false, false, field, 'Work'], 'Edit opens Settings > Chat folders with the name focused');
    // The platform edits the text on these keys; the scripts must not act on them.
    for (const [key, after] of [['Backspace', 'Wor'], ['Delete', 'Wo'], ['Backspace', 'W']]) {
      const e = field.dispatch('keydown', { key });
      assert.equal(e.defaultPrevented, false, `${key} is left to the text field`);
      field.value = after; field.dispatch('input');
    }
    assert.equal(field.value, 'W');
    field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([u.by('folders-rename').hidden, u.settings.dataset.state, u.view.focused()], [true, 'cancelled', u.item('Work').children[2]]);
    await u.poll(() => u.strip.dataset.state === 'linked', 'settle after the edits');
    assert.deepEqual([u.calls('chats.folderDelete'), u.calls('chats.folderRename')], [[], []], 'nothing was deleted or renamed');
    assert.deepEqual([folderNames(u), u.tabs().map((t) => t.text)], [['Work'], ['All', 'Work', 'Unread']]);
  } finally { await u.cleanup(); }
});

test('AC1 Settings > Chat folders: rename with Enter, create, keyboard and drag reorder, each persisted, synced and shown in the strip', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    assert.equal(u.settings.hidden, false, 'shown once linked');
    u.item('Work').children[2].click();
    const field = u.by('folders-rename-name');
    field.value = 'Office'; field.dispatch('keydown', { key: 'Enter' });
    await u.view.until(() => u.settings.dataset.state === 'renamed', 'rename answered');
    assert.deepEqual([folderNames(u), u.tabs().map((t) => t.text)], [['Office'], ['All', 'Office', 'Unread']]);
    u.by('folders-new-name').value = 'Home'; u.by('folders-create').click();
    await u.view.until(() => u.settings.dataset.state === 'created', 'create answered');
    u.by('folders-new-name').value = 'Trips'; u.by('folders-new-name').dispatch('keydown', { key: 'Enter' });
    await u.view.until(() => folderNames(u).length === 3 && u.by('folders-list').children.length === 3, 'second create shown');
    assert.deepEqual(u.tabs().map((t) => t.text), ['All', 'Office', 'Home', 'Trips', 'Unread']);
    assert.deepEqual(u.by('folders-list').children.map((li) => [li.children[0].textContent, li.children[1].textContent]), [['Office', '2 chats'], ['Home', '0 chats'], ['Trips', '0 chats']]);
    // Keyboard reorder on the focused folder.
    u.item('Trips').dispatch('keydown', { key: 'ArrowUp', altKey: true });
    await u.view.until(() => folderNames(u).join() === 'Office,Trips,Home', 'keyboard reorder persisted');
    await u.view.until(() => u.settings.dataset.state === 'reordered' && u.view.focused() === u.item('Trips'), 'keyboard reorder shown');
    // Drag Home onto Office.
    u.item('Home').dispatch('dragstart');
    const over = u.item('Office').dispatch('dragover');
    assert.equal(over.defaultPrevented, true, 'a folder is a drop target');
    u.item('Office').dispatch('drop');
    await u.view.until(() => folderNames(u).join() === 'Home,Office,Trips' && u.tabs().map((t) => t.text).join() === 'All,Home,Office,Trips,Unread', 'drag reorder');
    u.item('Home').children[4].click(); // Move down
    await u.view.until(() => folderNames(u).join() === 'Office,Home,Trips', 'button reorder');
    // A refused name says why and changes nothing.
    u.by('folders-new-name').value = 'home'; u.by('folders-create').click();
    await u.view.until(() => u.settings.dataset.state === 'refused', 'duplicate refused');
    assert.match(u.by('folders-status').textContent, /no other folder has/);
    await u.f.settled();
    const docs = (await u.f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(docs.at(-1).folders.map((x) => x.name), ['Office', 'Home', 'Trips'], 'the phone got every change, the last is the converged list');
  } finally { await u.cleanup(); }
});

test('AC1 a chat row\'s right-click (or Shift+F10) offers Move to folder; a choice moves it into exactly that folder', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    await u.f.call('chats.folderCreate', { name: 'Home' });
    await u.poll(u.showsTabs(['All', 'Work', 'Home', 'Unread']), 'Home tab');
    const row = u.view.row('Alice Liddell'), entries = () => u.by('row-menu-items').children.map((b) => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-checked')]);
    row.dispatch('contextmenu');
    assert.deepEqual([u.rowMenu.hidden, u.rowMenu.dataset.state], [false, 'open-context']);
    assert.deepEqual(entries(), [['Work', 'menuitemradio', 'true'], ['Home', 'menuitemradio', 'false'], ['Remove from folder', 'menuitem', null]]);
    // MSGR-13.7-DESKTOP: the chat's own actions come first in the same menu (Pin / Unpin ... Delete), then Move to folder.
    assert.equal(u.view.focused(), u.by('row-menu-pin'));
    u.view.key(u.by('row-menu-pin'), 'End');
    assert.equal(u.view.focused(), u.by('row-menu-items').children[2], 'one menu: End reaches the last Move to folder item');
    u.by('row-menu-items').children[1].click();
    await u.view.until(() => u.rowMenu.dataset.moved === 'done', 'move answered');
    const folders = accountView(u.f.h.store()).folders;
    assert.deepEqual(folders.map((x) => [x.name, x.memberAcis.length]), [['Work', 0], ['Home', 1]], 'out of Work, into Home');
    assert.equal(u.view.focused(), row, 'focus back on the row');
    u.tab('Home').click();
    assert.deepEqual(u.shown(), ['Alice Liddell']);
    u.tab('All').click();
    u.view.row('Note to Self').dispatch('keydown', { key: 'F10', shiftKey: true });
    assert.deepEqual([u.rowMenu.dataset.state, entries().map((e) => e[0])], ['open-key', ['Work', 'Home']], 'not in a folder: no Remove');
    u.view.key(u.by('row-menu-items').children[0], 'Escape');
    assert.deepEqual([u.rowMenu.hidden, u.view.focused()], [true, u.view.row('Note to Self')]);
    assert.deepEqual(u.calls('chats.folderMove').map((c) => [Object.keys(c), /^[0-9a-f]{32}$/.test(c.rowRef), /^[0-9a-f]{32}$/.test(c.folderRef)]),
      [[['rowRef', 'folderRef'], true, true]], 'one move, relayed as opaque refs only');
  } finally { await u.cleanup(); }
});

// MSGR-11.98-DESKTOP (tests named MSGR-11.98): the MSGR-13.5 review nits, each a named regression red on the pre-fix base
// (fixtures/folders/prefix-red.mjs --ticket MSGR-11.98). The platform's focusin / focusout / pointerenter / pointerleave are
// dispatched explicitly (the fixture's focus() moves focus only). Toast TIMER expiry ('expired'), an explicit hide
// ('replaced' / 'asked' / 'unlinked') and the MAIN clock's expiry ('unavailable') are asserted apart.
const deleted = async (u, name, from = 'tab') => {
  delete u.confirm.dataset.answer;
  if (from === 'tab') deleteFromTab(u, name); else u.item(name).children[5].click();
  u.press(u.by('folder-delete-ok'));
  await u.view.until(() => u.confirm.dataset.answer === 'done' && u.toast.dataset.state === 'shown', `${name} deleted, toast shown`);
};
const withHome = async (u) => { await u.f.call('chats.folderCreate', { name: 'Home' }); await u.poll(u.showsTabs(['All', 'Work', 'Home', 'Unread']), 'Home tab'); };
/** The focused node by a short name (a tab by its label, a Settings folder by its name, else #id or the tag), so a failed
 * assertion prints a name instead of rendering the whole fake document. */
const focus = (u) => { const n = u.view.focused();
  return !n ? null : n.getAttribute('role') === 'tab' ? `tab ${n.textContent}` : n.tagName === 'LI' ? `item ${n.children[0].textContent}` : n.id ? `#${n.id}` : n.tagName; };

test('MSGR-11.98 R2 (nit 5) opening the delete confirm hides a showing Undo toast, so it can neither cover nor act through the modal', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    await deleted(u, 'Work');
    deleteFromTab(u, 'Home');
    assert.deepEqual([dialog(u).open, u.toast.hidden, u.toast.dataset.state, focus(u)], [true, true, 'replaced', '#folder-delete-cancel']);
    u.by('folder-undo-button').click();
    assert.deepEqual([u.expireToast(), u.calls('chats.folderUndo')], [0, []], 'no toast timer left, and its Undo acts on nothing');
    u.by('folder-delete-cancel').click();
    assert.deepEqual([u.toast.hidden, focus(u)], [true, 'tab Home'], 'Cancel does not bring the old toast back');
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R3 (nit 3) the toast hidden while its Undo has focus moves focus to where the delete left it, never into a hidden node', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    // Settings origin, explicit hide by the Undo click itself ('asked'): focus leaves the hidden toast at once.
    await deleted(u, 'Work', 'settings');
    assert.equal(focus(u), 'item Home', 'the delete left focus on the next folder');
    const undo = u.by('folder-undo-button');
    undo.focus(); undo.dispatch('focusin');
    u.f.h.clock.now += 5000;
    undo.click();
    const atClick = [u.toast.hidden, focus(u)]; // read synchronously, before the answer
    await u.view.until(() => u.toast.dataset.state === 'unavailable', 'late undo answered');
    assert.deepEqual(atClick, [true, 'item Home'], 'focus left the hidden toast at once, onto the next folder');
    // Strip origin, hidden because this computer was unlinked ('unlinked').
    await u.f.call('chats.folderCreate', { name: 'Trips' });
    await u.poll(u.showsTabs(['All', 'Home', 'Trips', 'Unread']), 'Trips tab');
    await deleted(u, 'Trips');
    undo.focus(); undo.dispatch('focusin');
    u.f.link.linked = false;
    await u.poll(() => u.strip.dataset.state === 'unlinked', 'unlinked answer');
    assert.deepEqual([u.toast.hidden, u.toast.dataset.state, focus(u)], [true, 'unlinked', 'tab All'], 'focus on the All tab, not the hidden Undo');
    u.f.link.linked = true;
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R4 (nit 4) a press inside the confirm off its buttons keeps Escape and Tab working; nothing is sent', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    const panel = u.confirm.children[0];
    for (const target of [panel, u.confirm, u.by('folder-delete-copy')]) {
      deleteFromTab(u, 'Work');
      u.view.body.focus(); target.dispatch('click'); // the platform's press on a non-focusable node: focus left the buttons
      u.view.key(u.view.focused(), 'Tab');
      assert.equal(focus(u), '#folder-delete-ok', 'Tab stays inside the dialog');
      u.view.body.focus(); target.dispatch('click');
      u.view.key(u.view.focused(), 'Escape');
      assert.deepEqual([dialog(u).open, u.confirm.dataset.answer, focus(u)], [false, 'cancelled', 'tab Work'], 'Escape is Cancel');
    }
    await u.poll(() => u.strip.dataset.state === 'linked', 'settle');
    assert.deepEqual([u.calls('chats.folderDelete'), folderNames(u)], [[], ['Work']]);
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R5 (nit 2) keyboard focus or the pointer on the toast pauses its timer; leaving re-arms it and it then expires', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    await deleted(u, 'Work');
    const undo = u.by('folder-undo-button');
    undo.focus(); undo.dispatch('focusin');
    assert.deepEqual([u.expireToast(), u.toast.hidden, u.toast.dataset.state], [0, false, 'shown'], 'focused: no timer runs, the toast stays');
    u.toast.dispatch('pointerenter');
    u.tab('All').focus(); undo.dispatch('focusout');
    assert.deepEqual([u.expireToast(), u.toast.hidden], [0, false], 'still under the pointer');
    u.toast.dispatch('pointerleave');
    assert.deepEqual([u.expireToast(), u.toast.hidden, u.toast.dataset.state], [1, true, 'expired'], 'timer EXPIRY after both left');
    assert.deepEqual(u.calls('chats.folderUndo'), []);
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R5 positive control: a paused toast never extends the main window; Undo past the main clock\'s 5 s is unavailable', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    await deleted(u, 'Work');
    const undo = u.by('folder-undo-button');
    undo.focus(); undo.dispatch('focusin');
    u.f.h.clock.now += 5000;
    undo.click();
    await u.view.until(() => u.toast.dataset.state === 'unavailable', 'late undo answered');
    assert.deepEqual([u.calls('chats.folderUndo').length, folderNames(u), u.heard().at(-1)], [1, [], 'Undo is no longer available.']);
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R7 (nit 2) while the toast shows, a trusted Ctrl/Cmd+Z where focus already is restores the folder; a text field, a modal or a script-made key does not', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    const z = (node, init) => node.dispatch('keydown', { key: 'z', isTrusted: true, ...init });
    await deleted(u, 'Work');
    assert.equal(focus(u), 'tab All', 'focus stays where the delete left it, far from the toast');
    // No-ops: a script-made key, Shift (redo) and a text field's own undo.
    for (const [node, init] of [[u.view.focused(), { ctrlKey: true, isTrusted: false }], [u.view.focused(), { metaKey: true, shiftKey: true }], [u.by('folders-new-name'), { ctrlKey: true }]]) {
      const e = z(node, init);
      assert.deepEqual([e.defaultPrevented, u.toast.hidden, u.calls('chats.folderUndo')], [false, false, []]);
    }
    const e = z(u.view.focused(), { metaKey: true });
    assert.equal(e.defaultPrevented, true);
    await u.view.until(() => u.toast.dataset.state === 'restored', 'shortcut undo answered');
    assert.deepEqual([u.calls('chats.folderUndo').length, folderNames(u).sort(), u.heard().at(-1), focus(u)], [1, ['Home', 'Work'], 'Folder restored.', 'tab Work']);
    // A modal open: the confirm hid the toast, so the key acts on nothing.
    await deleted(u, 'Home');
    deleteFromTab(u, 'Work');
    z(u.view.focused(), { ctrlKey: true });
    assert.deepEqual([dialog(u).open, u.calls('chats.folderUndo').length], [true, 1]);
  } finally { await u.cleanup(); }
});

test('MSGR-11.98 R6 (nit 6) a refused delete or Undo is also SHOWN in #folder-note (not a live region) until the next confirm or a success', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    const note = () => { const n = u.by('folder-note'); return n ? { shown: !n.hidden, text: n.textContent } : null; };
    assert.deepEqual(note(), { shown: false, text: '' }, 'the markup carries it, hidden');
    // Refused delete: the phone removed Work while the confirm was open.
    deleteFromTab(u, 'Work');
    await u.f.h.phoneSends([events.folderSync(u.f.h.clock.now + 1000, (accountView(u.f.h.store()).folders ?? []).filter((x) => x.name !== 'Work'))]);
    u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'refused', 'refused delete answered');
    assert.deepEqual([note(), u.toast.hidden], [{ shown: true, text: 'Couldn\'t delete Work.' }, true]);
    assert.deepEqual([u.heard().filter((t) => t === 'Couldn\'t delete Work.').length, u.view.announced.filter((a) => a.region === 'folder-note')], [1, []],
      'said once, through #folder-undo-live only');
    // The next confirm clears it; a successful delete keeps it clear.
    deleteFromTab(u, 'Home');
    assert.equal(note().shown, false, 'cleared by the next confirm');
    u.press(u.by('folder-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'second delete answered');
    // Refused Undo: past the main clock's window.
    u.f.h.clock.now += 5000;
    u.by('folder-undo-button').click();
    await u.view.until(() => u.toast.dataset.state === 'unavailable', 'late undo answered');
    assert.deepEqual(note(), { shown: true, text: 'Undo is no longer available.' });
    assert.deepEqual(u.view.announced.filter((a) => a.region === 'folder-note'), [], 'never a second live region');
  } finally { await u.cleanup(); }
});

test('AC1 with Multi on, a folder tab also hides the "+N" slots of the rows it filters out', async () => {
  const u = await foldersUi({ multichat: true });
  try {
    await u.ready(); await withWork(u);
    const slots = () => u.by('chat-row-adds').children.map((s) => [s.dataset.row, s.hidden]);
    await u.view.until(() => u.by('chat-row-adds').children.length === 3, 'slots built');
    u.tab('Work').click();
    assert.deepEqual(slots().filter(([, hidden]) => hidden).map(([ref]) => ref), [refs.self]);
    u.tab('All').click();
    assert.deepEqual(slots().filter(([, hidden]) => hidden), []);
  } finally { await u.cleanup(); }
});

// MSGR-11.77-DESKTOP (tests named MSGR-11.77): the MSGR-13.4 review nits on the renderer side, each red on the pre-fix base
// (fixtures/folders/prefix-red.mjs <base> MSGR-11.77) unless named a positive control. N6 / N7 are also MEASURED in the
// production window by the layout probe (test/layout/probe.mjs; workspace-layout.test.mjs re-derives them); the fixture DOM
// computes no CSS, so here they are pinned on the shipped stylesheet and markup text.
const shipped = (file) => readFile(new URL(`../src/renderer/${file}`, import.meta.url), 'utf8');

test('MSGR-11.77 N1 no chats.folders poll while the window is hidden; shown again it re-derives once at once, then polls every 1 s', async () => {
  const u = await foldersUi();
  try {
    await u.ready();
    const polls = () => u.calls('chats.folders').length, listPolls = () => u.calls('chats.status').length;
    u.view.setHidden(true);
    const [hidden, listed] = [polls(), listPolls()];
    await u.view.advance(10_000);
    assert.equal(polls(), hidden, '10 s hidden: no folder poll (pre-fix: one per second)');
    assert.ok(listPolls() >= listed + 2, 'control: the clock ran (chats.js kept its own hidden 5 s poll, MSGR-11.71)');
    u.view.setHidden(false);
    assert.equal(polls(), hidden + 1, 'one re-derive the moment the window shows');
    await u.view.idle();
    await u.view.advance(1000);
    assert.equal(polls(), hidden + 2, 'then the 1 s cadence again');
  } finally { await u.cleanup(); }
});

test('MSGR-11.77 N4 positive control (declined: holds since MSGR-13.7): with no folders the row menu still takes focus and closes by keyboard, and its placeholder sends nothing', async () => {
  const u = await foldersUi();
  try {
    await u.ready();
    const row = u.view.row('Alice Liddell');
    row.dispatch('keydown', { key: 'F10', shiftKey: true });
    const placeholder = u.by('row-menu-items').children;
    assert.deepEqual([u.rowMenu.hidden, placeholder.map((b) => [b.textContent, b.disabled])], [false, [['No folders yet. Create one in Settings > Chat folders.', true]]]);
    assert.equal(u.view.focused(), u.by('row-menu-pin'), 'focus is in the menu, on its first action');
    u.view.key(u.by('row-menu-pin'), 'End');
    assert.equal(u.view.focused(), u.by('row-menu-delete'), 'the disabled placeholder is never a focus stop');
    placeholder[0].dispatch('click');
    u.view.key(u.by('row-menu-delete'), 'Escape');
    assert.deepEqual([u.rowMenu.hidden, u.view.focused(), u.calls('chats.folderMove')], [true, row, []]);
  } finally { await u.cleanup(); }
});

test('MSGR-11.77 N5 move: a refused chats.folderMove is said once in #folder-undo-live and shown in #folder-note; a later move that lands clears it', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    const note = () => ({ shown: !u.by('folder-note').hidden, text: u.by('folder-note').textContent });
    u.view.row('Note to Self').dispatch('contextmenu');
    // The phone removes Home while the menu is open, so the relayed folder ref names nothing.
    await u.f.h.phoneSends([events.folderSync(u.f.h.clock.now + 1000, (accountView(u.f.h.store()).folders ?? []).filter((x) => x.name !== 'Home'))]);
    u.by('row-menu-items').children.find((b) => b.textContent === 'Home').click();
    await u.view.until(() => u.rowMenu.dataset.moved === 'refused', 'refused move answered');
    assert.deepEqual([u.heard().filter((t) => t === 'Couldn\'t move Note to Self.').length, note(), u.view.focused()],
      [1, { shown: true, text: 'Couldn\'t move Note to Self.' }, u.view.row('Note to Self')], 'said and shown; focus back on the row');
    assert.deepEqual(u.view.announced.filter((a) => a.region === 'folder-note'), [], 'the note is not a second live region');
    delete u.rowMenu.dataset.moved;
    u.view.row('Note to Self').dispatch('contextmenu');
    u.by('row-menu-items').children.find((b) => b.textContent === 'Work').click();
    await u.view.until(() => u.rowMenu.dataset.moved === 'done', 'move answered');
    assert.deepEqual(note(), { shown: false, text: '' });
  } finally { await u.cleanup(); }
});

test('MSGR-11.77 N5 reorder: a refused chats.folderReorder is said in #folders-status, as a refused rename or create is', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u); await withHome(u);
    await u.f.h.phoneSends([events.folderSync(u.f.h.clock.now + 1000, (accountView(u.f.h.store()).folders ?? []).filter((x) => x.name !== 'Home'))]);
    u.item('Work').children[4].click(); // Move down, over the list the phone has since changed
    await u.view.until(() => u.settings.dataset.state === 'refused', 'refused reorder answered');
    assert.equal(u.by('folders-status').textContent, 'Couldn\'t reorder the folders.');
    assert.deepEqual([u.calls('chats.folderReorder').length, folderNames(u)], [1, ['Work']]);
  } finally { await u.cleanup(); }
});

test('MSGR-11.77 N5 delete positive control (declined: holds since MSGR-11.98 R6, above): a refused delete is already said and shown', async () => {
  const source = await shipped('folders.js');
  assert.match(source, /if \(!ok\) \{ announce\(`Couldn't delete \$\{name\}\.`\); showNote\(`Couldn't delete \$\{name\}\.`\); return; \}/);
});

test('MSGR-11.77 N6 a 256-character folder name: the pill is cut to one line by the stylesheet and still carries the whole name', async () => {
  const u = await foldersUi();
  try {
    await u.ready();
    const long = `${'Long folder name '.repeat(16)}`.slice(0, 256);
    assert.equal(long.length, 256);
    await u.f.call('chats.folderCreate', { name: long });
    await u.poll(u.showsTabs(['All', long, 'Unread']), 'long tab shown');
    assert.deepEqual([u.tab(long).textContent, u.tab(long).title], [long, long], 'the accessible name and the hover title are the whole name');
    assert.deepEqual([u.tab('All').title, u.tab('Unread').title], ['', ''], 'the fixed tabs get no title');
    const css = await shipped('workspace.css');
    assert.match(css, /\n {2}--ws-chip-max: [^;]+;/, 'a named --ws-* value, not a literal in the rule');
    assert.match(css, /\n\.chip \{[^}]*max-width: var\(--ws-chip-max\); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  } finally { await u.cleanup(); }
});

test('MSGR-11.77 N7 the row menu shares the rows\' grid cell above them, so opening it pushes no row down; the folder menu is unchanged', async () => {
  const [html, css] = await Promise.all([shipped('index.html'), shipped('workspace.css')]);
  assert.match(html, /<div class="chat-rows-wrap"><div id="row-menu" class="folder-menu" role="menu" aria-label="Chat" hidden>/);
  assert.match(html, /<\/div>\n<div id="folder-menu" class="folder-menu" role="menu" aria-label="Folder" hidden>/, '#folder-menu stays in flow under the tabs');
  assert.match(css, /\n\.chat-rows-wrap > \.folder-menu \{ grid-area: 1 \/ 1; align-self: start; min-width: 0; position: relative; z-index: 1; \}/);
  assert.match(css, /\n\.chat-rows-wrap \{ display: grid; \}/);
});
