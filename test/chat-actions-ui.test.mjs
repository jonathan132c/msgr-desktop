// MSGR-13.7-DESKTOP AC1/AC2 (renderer): the chat row menu's Pin / Unpin, Mark as read, Open in new window and Delete (this
// device only) through the VERBATIM ui.js + chats.js + multichat.js + folders.js (fixtures/chats/chats-ui.mjs, `folders` +
// `multichat`), every bridge call answered by the production dispatcher over fixtures/chat-actions/state.mjs (real store, real
// account sync, real libsignal phone). Assertions are MEASURED: the rows' DOM order and node identity, the badges the rows
// show, the columns multichat.js lays out, what was invoked; never mere element presence. Every wait is on a signal the
// scripts write (#chat-rows data-state per poll, #row-menu data-acted per action, #chat-delete-confirm data-state /
// data-answer, #columns data-saved), bounded and named. Named regression (R1): keyboard activation after the rows reordered
// while the menu was open must still act on the chat the menu was opened on (an index-based target would hit the chat that
// moved into its place).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { actionsFixture, alice, refs } from './fixtures/chat-actions/state.mjs';

async function actionsUi({ max4 = false, bob = false, disbandSend } = {}) {
  const f = await actionsFixture(disbandSend);
  // Every chats.setLayout a renderer sent must land before the store's directory goes (multichat.js saves coalesce).
  const pending = new Set();
  const answer = (channel, payload) => { const p = f.call(channel, JSON.parse(JSON.stringify(payload))); if (channel === 'chats.setLayout') { const q = p.catch(() => null); pending.add(q); void q.then(() => pending.delete(q)); } return p; };
  let view;
  try {
    if (bob) { const c = f.h.chats.contacts().find((x) => x.name !== 'Alice Liddell'); await f.h.chats.start(c.ref); await f.h.chats.settled(); }
    view = await loadChatsUi(answer, { folders: true, multichat: true, max4 });
  } catch (error) { await f.cleanup(); throw error; }
  const by = view.by, rowMenu = by('row-menu'), confirm = by('chat-delete-confirm');
  view.by('sync').hidden = false;
  const titles = () => view.rows.children.filter((r) => !r.hidden).map((r) => r.dataset.title);
  await view.until(() => view.rows.dataset.state === 'linked' && view.rows.children.length === (bob ? 4 : 3) && by('folder-tabs').dataset.state === 'linked', 'rows and tabs rendered');
  /** One poll of the pollers (chats.js + folders.js), then `ok` on the next rows answer. */
  const poll = async (ok, name) => {
    await view.until(() => view.timers.length >= 2, `${name}: pollers armed`);
    const n = view.signals.rows.length;
    view.tick();
    await view.until(() => view.signals.rows.length > n && ok(), name);
  };
  const acted = () => Number(rowMenu.dataset.acted ?? 0);
  /** The user's own activation of a menu item / button (a click, or Enter / Space on it, which the platform makes a trusted click). */
  const press = (node) => node.dispatch('click', { isTrusted: true });
  const item = (id) => by(id);
  const openByKey = (title) => { const row = view.row(title); row.focus(); row.dispatch('keydown', { key: 'F10', shiftKey: true }); return row; };
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const columns = () => view.columns.children.filter((c) => c.dataset.ref !== undefined).map((c) => view.rows.children.find((r) => r.dataset.ref === c.dataset.ref)?.dataset.title ?? null);
  const cleanup = async () => {
    for (;;) { await Promise.allSettled([...pending]); await new Promise((resolve) => setImmediate(resolve)); if (pending.size === 0) break; }
    await f.layout.settled(); await f.settled('ui actions synced'); await f.cleanup();
  };
  return { f, view, by, rowMenu, confirm, titles, poll, acted, press, item, openByKey, calls, columns, cleanup };
}

test('AC1 the row menu (right-click or Shift+F10) offers Pin or Unpin from the row\'s own state, Mark as read, Open in new window, Delete (this device only)', async () => {
  const u = await actionsUi();
  try {
    const shown = () => u.by('row-menu-actions').children.filter((b) => !b.hidden).map((b) => b.textContent);
    u.view.row('Alice Liddell').dispatch('contextmenu', { isTrusted: true });
    assert.equal(u.rowMenu.hidden, false);
    assert.deepEqual(shown(), ['Unpin', 'Mark as read', 'Open in new window', 'Delete for me'], 'Alice is pinned by the phone');
    u.rowMenu.dispatch('keydown', { key: 'Escape' });
    const row = u.openByKey('Book club');
    assert.deepEqual(shown(), ['Pin', 'Mark as read', 'Open in new window', 'Delete for me']);
    assert.equal(u.view.focused(), u.item('row-menu-pin'), 'focus moves into the menu, on its first item');
    u.view.focused().dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(u.view.focused(), u.item('row-menu-read'));
    u.view.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([u.rowMenu.hidden, u.view.focused()], [true, row], 'Escape closes and returns focus to the row');
  } finally { await u.cleanup(); }
});

test('a confirmed direct disband immediately closes the selected conversation and removes its row', async () => {
  const calls = [];
  const u = await actionsUi({ disbandSend: async (method, path, _auth, body) => {
    calls.push([method, path]);
    if (method === 'DELETE') return { status: 204, body: Buffer.alloc(0) };
    assert.deepEqual(JSON.parse(body), { peer: alice });
    return { status: 200, body: Buffer.from(JSON.stringify({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', target: alice, kind: 'direct', cutoff: u.f.h.clock.now,
    })) };
  } });
  try {
    u.view.row('Alice Liddell').click();
    assert.equal(u.view.workspace.dataset.selected, 'true');
    u.openByKey('Alice Liddell');
    const action = u.item('row-menu-disband');
    await u.view.idle();
    assert.equal(action.hidden, false, 'direct disband is offered');
    u.press(action);
    assert.deepEqual(calls, []);
    u.press(u.by('chat-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'confirmed disband');
    await u.view.until(() => !u.titles().includes('Alice Liddell') && u.view.workspace.dataset.selected === undefined,
      'the disbanded row and selected conversation close before the next poll');
    assert.equal(u.view.workspace.dataset.pane, 'list');
    assert.deepEqual(calls, [['POST', '/v1/conversation-disbands/direct'], ['DELETE', '/v1/conversation-disbands/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']]);
  } finally { await u.cleanup(); }
});

test('AC1 Pin from the menu moves the row into the pinned block in place (measured DOM order, same node) and syncs once', async () => {
  const u = await actionsUi();
  try {
    assert.deepEqual(u.titles(), ['Alice Liddell', 'Note to Self', 'Book club']);
    const node = u.view.row('Book club'), sends = u.f.h.sends().length;
    u.openByKey('Book club'); u.press(u.item('row-menu-pin'));
    await u.view.until(() => u.acted() === 1, 'pin answered');
    assert.equal(u.rowMenu.dataset.action, 'pin-done');
    await u.poll(() => u.titles().join('|') === 'Alice Liddell|Book club|Note to Self', 'the pinned row moved up');
    assert.equal(u.view.rows.children[1], node, 'the same row node moved (never rebuilt)');
    assert.deepEqual(u.calls('chats.pin'), [{ ref: refs.group, onTop: true }]);
    await u.f.settled();
    assert.equal(u.f.h.sends().length - sends, 1, 'one own-device send');
    assert.deepEqual((await u.f.phoneGets()).map((d) => [d.kind, d.pinned]), [['convPinSync', true]]);
    u.openByKey('Book club');
    assert.equal(u.item('row-menu-pin').textContent, 'Unpin', 'the label follows the converged state');
  } finally { await u.cleanup(); }
});

test('AC1 regression (R1): keyboard activation after the rows reorder while the menu is open targets the chat it was opened on', async () => {
  const u = await actionsUi();
  try {
    const target = u.openByKey('Book club');
    assert.equal(u.view.rows.children.indexOf(target), 2);
    // Another device unpins Note to Self while the menu is open: Book club moves to index 1, Note to Self takes index 2.
    await u.f.call('chats.pin', { ref: refs.note, onTop: false }); await u.f.settled('reorder');
    await u.poll(() => u.titles().join('|') === 'Alice Liddell|Book club|Note to Self', 'rows reordered under the open menu');
    assert.equal(u.rowMenu.hidden, false, 'the menu stayed open');
    assert.equal(u.view.rows.children[2].dataset.title, 'Note to Self', 'the menu\'s original row position now holds another chat');
    u.press(u.view.focused()); // Enter on the focused Pin item
    await u.view.until(() => u.acted() === 1, 'pin answered');
    assert.deepEqual(u.calls('chats.pin').at(-1), { ref: refs.group, onTop: true }, 'the ref the menu was opened on, not the row now at its index');
    await u.poll(() => u.titles().join('|') === 'Alice Liddell|Book club|Note to Self', 'settled');
    assert.deepEqual((await u.f.rows()).filter((r) => r.onTop).map((r) => r.ref), [refs.alice, refs.group], 'Book club pinned; Note to Self untouched');
  } finally { await u.cleanup(); }
});

test('AC1 Mark as read clears the row\'s unread badge through the existing messages.read, and syncs one readSync', async () => {
  const u = await actionsUi();
  try {
    const at = u.f.h.clock.now - 1000;
    await u.f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: `${alice}:${at}`, at, outgoing: false, text: 'ping', expiresAt: null }]);
    await u.f.h.chats.recordConversationActivity('conv-alice', { at, unreadCount: 1, mentioned: false });
    const badge = () => u.view.showRows().rows.find((r) => r.title === 'Alice Liddell').unread;
    await u.poll(() => badge() === '1', 'the unread badge shows');
    u.openByKey('Alice Liddell'); u.press(u.item('row-menu-read'));
    await u.view.until(() => u.acted() === 1, 'read answered');
    assert.equal(u.rowMenu.dataset.action, 'read-done');
    assert.deepEqual(u.calls('messages.read'), [{ chatRef: refs.alice }], 'one call, the existing channel');
    await u.poll(() => badge() === null, 'the badge is gone');
    await u.f.settled();
    assert.deepEqual((await u.f.phoneGets()).map((d) => d.kind), ['readSync']);
  } finally { await u.cleanup(); }
});

test('AC2 Delete confirms first: Escape, Cancel and a script-made click send nothing; only a trusted Delete sends chats.delete once', async () => {
  const u = await actionsUi();
  try {
    const outbox = JSON.stringify(u.f.h.store().get('session', 'outbox')), net = u.f.h.requests.length;
    const ask = () => { const row = u.openByKey('Book club'); u.press(u.item('row-menu-delete')); return row; };
    let row = ask();
    assert.deepEqual([u.confirm.hidden, u.confirm.dataset.state, u.by('chat-delete-name').textContent], [false, 'open', 'Book club']);
    assert.equal(u.view.focused(), u.by('chat-delete-cancel'), 'focus on Cancel');
    u.view.focused().dispatch('keydown', { key: 'Tab' });
    assert.equal(u.view.focused(), u.by('chat-delete-ok'), 'Tab stays inside');
    u.view.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([u.confirm.hidden, u.confirm.dataset.answer, u.view.focused()], [true, 'cancelled', row]);
    row = ask(); u.press(u.by('chat-delete-cancel'));
    assert.deepEqual([u.confirm.hidden, u.view.focused()], [true, row]);
    ask(); u.by('chat-delete-ok').dispatch('click'); // untrusted: a script, not the user
    assert.equal(u.confirm.hidden, false, 'a script-made click does nothing');
    assert.deepEqual(u.calls('chats.delete'), []);
    u.press(u.by('chat-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'delete answered');
    assert.deepEqual(u.calls('chats.delete'), [{ ref: refs.group }], 'exactly once');
    await u.poll(() => u.titles().join('|') === 'Alice Liddell|Note to Self', 'the row left the list');
    await u.f.settled();
    assert.equal(JSON.stringify(u.f.h.store().get('session', 'outbox')), outbox, 'nothing queued');
    assert.deepEqual(u.f.h.requests.slice(net).filter((r) => r.method !== 'GET'), [], 'nothing sent');
    assert.ok(u.view.announced.some((a) => a.text === 'Book club deleted on this computer.'), 'said in the polite status region');
  } finally { await u.cleanup(); }
});

/** Focus is on a node the user can see: under <body> with no hidden ancestor (a hidden menu item would drop to body). */
const shownIn = (u, n) => { for (let e = n; e; e = e.parentNode) { if (e === u.view.body) return true; if (e.hidden) return false; } return false; };
/** Node identity as a boolean (assert.equal on two fixture nodes would inspect the whole cyclic DOM), named in the message. */
const label = (n) => (n ? n.id || n.dataset?.title || n.textContent || n.tagName : 'nothing');
const focusIs = (u, node, what) => { const at = u.view.focused(); assert.ok(at === node, `${what}: focus is on ${label(at)}, expected ${label(node)}`); };

test('MSGR-11.99 N3 Open in new window leaves keyboard focus on the chat\'s row for every outcome, never on the hidden menu item', async () => {
  const u = await actionsUi({ bob: true });
  try {
    u.view.row('Alice Liddell').click();
    for (const [title, n, outcome] of [['Book club', 1, 'window-opened'], ['Note to Self', 2, 'window-opened'], ['Unknown', 3, 'window-full'], ['Book club', 4, 'window-focused']]) {
      u.openByKey(title); u.press(u.item('row-menu-window'));
      await u.view.until(() => u.acted() === n, `${title} answered`);
      assert.equal(u.rowMenu.dataset.action, outcome);
      assert.equal(u.rowMenu.hidden, true, 'the menu closed');
      assert.equal(u.rowMenu.contains(u.view.focused()), false, `${outcome}: focus is not left inside the hidden menu`);
      focusIs(u, u.view.row(title), `${outcome}: ${title}'s row`);
      assert.ok(shownIn(u, u.view.focused()), `${outcome}: the focused node is shown`);
    }
  } finally { await u.cleanup(); }
});

test('MSGR-11.99 N4 deleting the only visible chat moves focus to the active folder tab; a refused delete keeps it on the row', async () => {
  const u = await actionsUi();
  try {
    const strip = u.by('folder-tabs'), tab = (text) => strip.children.find((b) => b.textContent === text) ?? null;
    const home = (await u.f.call('chats.folderCreate', { name: 'Home' })).ref;
    await u.f.call('chats.folderMove', { rowRef: refs.note, folderRef: home });
    await u.poll(() => tab('Home') !== null, 'Home tab shown');
    tab('Home').click();
    assert.deepEqual(u.titles(), ['Note to Self'], 'the only chat visible in Home');
    // Control: a refused delete (the bridge answers done: false) keeps focus on the row it was asked for.
    const row = u.openByKey('Note to Self'); u.press(u.item('row-menu-delete'));
    u.f.link.linked = false;
    u.press(u.by('chat-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'refused', 'refused delete answered');
    focusIs(u, row, 'refused: back on the row');
    u.f.link.linked = true;
    u.openByKey('Note to Self'); u.press(u.item('row-menu-delete')); u.press(u.by('chat-delete-ok'));
    await u.view.until(() => u.confirm.dataset.answer === 'done', 'delete answered');
    focusIs(u, tab('Home'), 'the last chat in Home: the active Home tab');
    assert.ok(shownIn(u, u.view.focused()), 'the focused tab is shown');
    assert.ok(u.view.announced.some((a) => a.text === 'Note to Self deleted on this computer.'), 'the announcement is unchanged');
    // The only chat left anywhere: deleting it from All lands on the All tab.
    tab('All').click();
    await u.poll(() => u.titles().join('|') === 'Alice Liddell|Book club', 'Note to Self left the list');
    for (const title of ['Book club', 'Alice Liddell']) {
      u.openByKey(title); u.press(u.item('row-menu-delete'));
      u.press(u.by('chat-delete-ok'));
      await u.view.until(() => u.view.announced.some((a) => a.text === `${title} deleted on this computer.`), `${title} delete answered`);
      await u.poll(() => !u.titles().includes(title), `${title} left the list`);
    }
    focusIs(u, tab('All'), 'the only chat deleted: the active All tab');
    assert.ok(shownIn(u, u.view.focused()));
  } finally { await u.cleanup(); }
});

test('AC2 Open in new window delegates to multi-chat: next column (Multi turned on), 3 columns below 1600 px, a 4th only at 1600 px', async () => {
  const u = await actionsUi({ bob: true });
  try {
    u.view.row('Alice Liddell').click();
    const open = async (title, n) => { u.openByKey(title); u.press(u.item('row-menu-window')); await u.view.until(() => u.acted() === n, `${title} opened`); return u.rowMenu.dataset.action; };
    assert.equal(await open('Book club', 1), 'window-opened');
    assert.equal(u.by('multi-toggle').getAttribute('aria-pressed'), 'true', 'Multi turned on');
    assert.deepEqual(u.columns(), ['Alice Liddell', 'Book club'], 'the next column; it becomes the active one');
    assert.equal(u.view.columns.children.find((c) => c.dataset.active === 'true'), u.view.conversation, 'the active column is the one conversation section');
    assert.equal(await open('Note to Self', 2), 'window-opened');
    assert.deepEqual(u.columns(), ['Alice Liddell', 'Book club', 'Note to Self']);
    assert.equal(await open('Unknown', 3), 'window-full', 'at 1599 px the limit is 3: nothing opens, nothing is replaced');
    assert.deepEqual(u.columns(), ['Alice Liddell', 'Book club', 'Note to Self']);
    assert.equal(u.by('multi-hint').dataset.full, 'true', 'multichat.js says the windows are full');
    assert.equal(await open('Book club', 4), 'window-focused', 'an already open chat focuses its column, never a second copy');
    assert.equal(u.columns().filter((t) => t === 'Book club').length, 1);
    u.view.setMedia('(min-width: 1600px)', true);
    assert.equal(await open('Unknown', 5), 'window-opened', 'at 1600 px a 4th column opens');
    assert.deepEqual(u.columns(), ['Alice Liddell', 'Book club', 'Note to Self', 'Unknown']);
    await u.view.until(() => u.calls('chats.setLayout').at(-1)?.refs.split(' ').length === 4, 'the layout saved through chats.setLayout');
  } finally { await u.cleanup(); }
});
