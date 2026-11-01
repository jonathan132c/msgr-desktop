// MSGR-13.4-DESKTOP through the VERBATIM renderer scripts (ui.js + chats.js + folders.js, fixtures/folders/folders-ui.mjs) over
// the production dispatcher, boundaries, folder service and account sync (real store, real libsignal phone):
//   AC1 (UI): the All | user folders | Unread strip, the filter (measured as the rows the list shows), every chat reachable in
//     All after a delete, Settings > Chat folders create / rename / drag and keyboard reorder, and the row's Move to folder;
//   AC2: right-click / press-and-hold / Shift+F10 on a USER tab opens exactly Edit, Reorder, Delete (the fixed tabs open
//     nothing), the menu's keyboard focus, Delete, and text entry never acting as a destructive shortcut.
// The named 13.2 gap holds: nothing calls the activity writer in production yet, so the Unread tab is fed by the production
// writer (chats.ts recordConversationActivity) here and is not claimed live.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { foldersUi } from './fixtures/folders/folders-ui.mjs';
import { refs } from './fixtures/folders/state.mjs';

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

test('AC2 Delete in the menu deletes that folder; its chats stay reachable in All, which becomes the selected, focused tab', async () => {
  const u = await foldersUi();
  try {
    await u.ready(); await withWork(u);
    u.tab('Work').click();
    assert.equal(u.shown().length, 2);
    u.tab('Work').dispatch('contextmenu');
    u.by('folder-menu-delete').click();
    await u.view.until(() => u.menu.dataset.deleted === 'done', 'delete answered');
    assert.equal(u.calls('chats.folderDelete').length, 1);
    assert.deepEqual(u.tabs().map((t) => [t.text, t.selected]), [['All', true], ['Unread', false]]);
    const listed = (await u.f.call('chats.status')).rows;
    assert.deepEqual([u.shown(), u.shown().length], [all, listed], 'measured: every row is shown again');
    assert.equal(u.view.focused(), u.tab('All'));
    assert.deepEqual(folderNames(u), [], 'deleted in the account state (and synced)');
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
    assert.equal(u.view.focused(), u.by('row-menu-items').children[0]);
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
