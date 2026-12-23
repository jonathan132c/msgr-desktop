// MSGR-13.9-DESKTOP AC2: right-click has a keyboard twin on every target the spec names (chat rows, folders, bubbles, members, attachments).
// Each target is its own test over the PRODUCTION scripts and dispatcher: a (right-click) contextmenu AND Shift+F10 / the ContextMenu key from
// the focused control open the same menu, Escape returns focus, and only a TRUSTED item click acts. Chat rows and folder tabs
// (folders.js, MSGR-13.4 / 13.7) already had both openers: they are pinned here, no code changed. Bubbles gain the keyboard opener and
// attachments a Save item (quote.js); members gain the whole menu (groups-members.js, script-built #member-menu). No artboard shows any of
// these menus (named gap): they reuse the .folder-menu vocabulary. The node DOMs do no layout, so focus, visibility and calls are asserted,
// never a pixel; the focus RING is measured in Electron (test/layout/shortcuts.mjs).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { alice } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { foldersUi } from './fixtures/folders/folders-ui.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadMembersUi } from './fixtures/groups/groups-members-ui.mjs';

const ALICE = 'Alice Liddell', STALL_MS = 20_000;
const menuKey = [{ key: 'ContextMenu', isTrusted: true }, { key: 'F10', shiftKey: true, isTrusted: true }];

test('MSGR-13.9 AC2 chat rows and folder tabs: right-click, Shift+F10 and the ContextMenu key open the row / folder menu, Escape returns focus; the fixed tabs open nothing', async () => {
  const u = await foldersUi();
  try {
    await u.ready();
    await u.f.call('chats.folderCreate', { name: 'Work' });
    await u.poll(u.showsTabs(['All', 'Work', 'Unread']), 'Work tab shown');
    const row = u.view.row(ALICE);
    for (const opener of ['contextmenu', ...menuKey]) {
      if (opener === 'contextmenu') row.dispatch('contextmenu', { isTrusted: true }); else { row.focus(); row.dispatch('keydown', opener); }
      assert.equal(u.rowMenu.hidden, false, `the chat menu opens (${opener.key ?? opener})`);
      assert.equal(u.view.focused(), u.by('row-menu-pin'), 'focus moves into the menu');
      u.view.key(u.view.focused(), 'Escape');
      assert.deepEqual([u.rowMenu.hidden, u.view.focused()], [true, row], 'Escape closes it and focus returns to the row');
    }
    const work = u.tab('Work');
    for (const opener of ['contextmenu', ...menuKey]) {
      if (opener === 'contextmenu') work.dispatch('contextmenu', { isTrusted: true }); else { work.focus(); work.dispatch('keydown', opener); }
      assert.equal(u.menu.hidden, false, `the folder menu opens on a user tab (${opener.key ?? opener})`);
      u.view.key(u.by('folder-menu-edit'), 'Escape');
      assert.deepEqual([u.menu.hidden, u.view.focused()], [true, work], 'Escape returns focus to the tab');
    }
    for (const fixed of ['All', 'Unread']) {
      u.tab(fixed).dispatch('contextmenu', { isTrusted: true }); u.tab(fixed).focus();
      for (const opener of menuKey) u.tab(fixed).dispatch('keydown', opener);
      assert.equal(u.menu.hidden, true, `${fixed} is a fixed tab: no menu`);
    }
  } finally { await u.cleanup(); }
});

/** Alice's text, a captionless file, a captioned file and a view-once photo, received before the UI loads (the quote-ui attachment setup). */
async function filesFixture() {
  const a = await attachmentsFixture(), a1 = a.f.device(alice, 1), T = a.h.clock.now - 60_000;
  await a.f.pairWith(a1);
  await a.f.deliver([await a.f.frame(a1, textDoc(T, 'plain text from Alice'))]);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(Buffer.from('bare file bytes'), { timestamp: T + 1, fileName: 'bare.bin' }))]);
  const captioned = a.peerUpload(Buffer.from('captioned file bytes'), { timestamp: T + 2, fileName: 'notes.bin' }); captioned.body = 'the notes, captioned';
  await a.f.deliver([await a.f.frame(a1, captioned)]);
  const once = a.peerUpload(Buffer.from('view once photo bytes'), { timestamp: T + 3, fileName: 'photo.jpg', contentType: 'image/jpeg' });
  once.attachments[0].viewOnce = true; once.body = 'a view-once caption';
  await a.f.deliver([await a.f.frame(a1, once)]); await a.settled('files received');
  return a;
}
const finish = async (a) => { await a.f.settled('drained before cleanup').catch(() => {}); await a.cleanup(); };
const find = (node, test) => { for (const c of node.children) { if (test(c)) return c; const deeper = find(c, test); if (deeper) return deeper; } return null; };
const saveOf = (row) => find(row, (c) => c.dataset?.action === 'save');
const textOf = (row) => (row.className === 'msg-own' ? row : row.children[0]).children.find((p) => !['msg-author', 'msg-quote', 'msg-preview'].includes(p.className))?.textContent;

async function transcriptOf(a) {
  const view = await loadSearchUi(a, { composer: true, quotes: true, deletes: true }); // deletes: index.html's menu holds Delete for me
  await view.rendered(1);
  view.by('sync').hidden = false;
  const transcript = view.by('transcript'), menu = view.by('quote-menu');
  const loads = view.signals.transcript.length; view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, `${ALICE} opened`, STALL_MS);
  const rows = transcript.children.filter((n) => n.dataset.messageRef !== undefined);
  const byText = (text) => rows.find((n) => textOf(n) === text);
  const bare = rows.find((n) => n.dataset.kind === 'attachment' && textOf(n) === ''), once = rows.find((n) => n.dataset.kind === 'viewOnce');
  const shown = () => ['quote-menu-reply', 'quote-menu-save', 'quote-menu-delete'].filter((id) => !view.by(id).hidden);
  return { view, transcript, menu, rows, plain: byText('plain text from Alice'), bare, captioned: byText('the notes, captioned'), once, shown };
}

test('MSGR-13.9 AC2 incoming bubbles: right-click and Shift+F10 / ContextMenu from a focused control open the message menu with Reply; Escape returns focus to that control; an untrusted key does nothing', async () => {
  const a = await filesFixture();
  try {
    const t = await transcriptOf(a), reply = t.plain.children.find((n) => n.className === 'msg-reply');
    assert.ok(t.plain && reply, 'an incoming text row with its Reply action');
    t.plain.children[0].dispatch('contextmenu', { clientX: 1, clientY: 1, isTrusted: true });
    assert.deepEqual([t.menu.hidden, t.shown()], [false, ['quote-menu-reply', 'quote-menu-delete']], 'right-click: Reply and Delete for me; no Save on a text');
    t.view.key(t.view.focused(), 'Escape');
    assert.deepEqual([t.menu.hidden, t.view.focused()], [true, reply], 'Escape returns focus to the row\'s Reply action');
    for (const opener of menuKey) {
      reply.focus();
      const untrusted = reply.dispatch('keydown', { ...opener, isTrusted: false });
      assert.deepEqual([t.menu.hidden, untrusted.defaultPrevented], [true, false], 'a script-made key opens nothing');
      const e = reply.dispatch('keydown', opener);
      assert.deepEqual([t.menu.hidden, e.defaultPrevented, t.view.focused()], [false, true, t.view.by('quote-menu-reply')], `the keyboard opens it (${opener.key})`);
      t.view.key(t.view.focused(), 'Escape');
      assert.deepEqual([t.menu.hidden, t.view.focused()], [true, reply], 'focus returns to the control that opened it');
    }
    // Reply from the menu still quotes exactly that row.
    reply.focus(); reply.dispatch('keydown', menuKey[1]);
    t.view.by('quote-menu-reply').dispatch('click', { isTrusted: true });
    assert.equal(t.view.by('composer-quote').dataset.quoteRef, t.plain.dataset.messageRef);
  } finally { await finish(a); }
});

test('MSGR-13.9 AC2 attachments: a file without a caption opens the menu (Reply hidden, Save first); a trusted Save click makes ONE attachments.save, an untrusted one nothing; a view-once row offers no Save', async () => {
  const a = await filesFixture();
  try {
    const t = await transcriptOf(a), save = saveOf(t.bare);
    assert.ok(t.bare && save && !save.hidden, 'a stored, captionless file with its own Save button');
    assert.equal(t.bare.dataset.quotable, 'false', 'nothing to quote');
    a.dialogs.savePath = a.userFile('kept.bin');
    const saves = () => t.view.calls.filter((c) => c.channel === 'attachments.save');

    // Right-click: Save is the first item, Reply is hidden.
    const e = t.bare.children[0].children[0].dispatch('contextmenu', { clientX: 1, clientY: 1, isTrusted: true });
    assert.deepEqual([e.defaultPrevented, t.menu.hidden, t.shown(), t.view.focused()], [true, false, ['quote-menu-save', 'quote-menu-delete'], t.view.by('quote-menu-save')]);
    // An untrusted click forwards nothing and leaves the menu as it is.
    t.view.by('quote-menu-save').dispatch('click', { isTrusted: false });
    assert.deepEqual([saves().length, t.menu.hidden], [0, false]);
    // The trusted click forwards to the row's Save button: exactly ONE attachments.save (compose.js's handler), then the menu closes.
    t.view.by('quote-menu-save').dispatch('click', { isTrusted: true });
    await t.view.until(() => t.transcript.dataset.savesFiles === '1', 'save answered', STALL_MS);
    assert.deepEqual([saves().length, saves().map((c) => Object.keys(JSON.parse(c.payload))), t.menu.hidden], [1, [['messageRef']], true]);

    // The keyboard twin: Shift+F10 / ContextMenu on the row's focused Save button (and on a captioned file's Reply) opens the same menu.
    for (const opener of menuKey) {
      save.focus();
      save.dispatch('keydown', opener);
      assert.deepEqual([t.menu.hidden, t.shown(), t.view.focused()], [false, ['quote-menu-save', 'quote-menu-delete'], t.view.by('quote-menu-save')], `from the Save button (${opener.key})`);
      t.view.key(t.view.focused(), 'Escape');
      assert.deepEqual([t.menu.hidden, t.view.focused()], [true, save], 'Escape returns focus to the Save button');
    }
    const captionedReply = t.captioned.children.find((n) => n.className === 'msg-reply');
    captionedReply.focus(); captionedReply.dispatch('keydown', menuKey[0]);
    assert.deepEqual(t.shown(), ['quote-menu-reply', 'quote-menu-save', 'quote-menu-delete'], 'a captioned file: Reply, Save and Delete for me');
    t.view.key(t.view.focused(), 'Escape');
    assert.equal(t.view.focused(), captionedReply);

    // A view-once tile: no Save item, no menu (its one control is Open).
    assert.ok(t.once, 'the view-once row is listed');
    const o = t.once.children[0].children[0].dispatch('contextmenu', { clientX: 1, clientY: 1, isTrusted: true });
    assert.deepEqual([o.defaultPrevented, t.menu.hidden], [false, true]);
    const control = find(t.once, (c) => c.tagName === 'BUTTON');
    if (control) { control.focus(); control.dispatch('keydown', menuKey[1]); assert.equal(t.menu.hidden, true, 'no menu from its controls either'); }
    assert.equal(saves().length, 1, 'still the one save');
  } finally { await finish(a); }
});

test('MSGR-13.9 AC2 members: right-click or Shift+F10 on an admin\'s member row opens #member-menu with the row\'s own actions; ONE trusted call per item; your own row and a non-admin view open nothing', async () => {
  const x = await groupsFixture();
  try {
    const listed = async () => { const s = await x.f.call('chats.status'), rows = []; for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); } return rows; };
    const ui = await loadMembersUi(x.handlers);
    ui.setRows(await listed(x)); ui.open('Book club'); await ui.idle('members shown');
    const menu = ui.by('member-menu'), list = ui.by('group-members-list');
    assert.ok(menu, 'the menu is built by the script');
    assert.deepEqual([menu.hidden, menu.getAttribute('role'), menu.getAttribute('aria-label'), menu.className], [true, 'menu', 'Member', 'folder-menu member-menu']);
    const roster = ui.roster(), other = roster.findIndex((r) => r[0] !== 'You'), mine = roster.findIndex((r) => r[0] === 'You');
    const li = list.children[other], first = li.children[2];
    const items = () => menu.children.map((c) => [c.textContent, c.getAttribute('aria-label'), c.getAttribute('role')]);
    const labels = li.children.slice(2).map((b) => [b.textContent, b.getAttribute('aria-label'), 'menuitem']);
    const calls = () => ui.calls.filter((c) => ['groups.setRole', 'groups.remove', 'groups.approve', 'groups.refuse'].includes(c.channel));

    // Your own row has no actions: nothing opens and the right-click stays the browser's.
    const own = ui.contextmenu(list.children[mine]);
    assert.deepEqual([own.defaultPrevented, menu.hidden], [false, true], 'no menu on your own row');

    // Right-click: the row's actions, same labels, focus on the first item.
    const e = ui.contextmenu(li);
    assert.deepEqual([e.defaultPrevented, menu.hidden, items(), ui.dom.document.activeElement], [true, false, labels, menu.children[0]]);
    // Arrow / Home / End rove; Escape closes and returns focus to the row's first action.
    ui.key(menu.children[0], 'ArrowDown'); assert.equal(ui.dom.document.activeElement, menu.children[1]);
    ui.key(menu.children[1], 'ArrowDown'); assert.equal(ui.dom.document.activeElement, menu.children[0], 'wraps');
    ui.key(menu.children[0], 'End'); assert.equal(ui.dom.document.activeElement, menu.children[menu.children.length - 1]);
    ui.key(menu.children[1], 'Home'); assert.equal(ui.dom.document.activeElement, menu.children[0]);
    ui.key(menu.children[0], 'Escape');
    assert.deepEqual([menu.hidden, menu.children.length, ui.dom.document.activeElement], [true, 0, first]);
    // Tab and an outside click close it without acting.
    ui.contextmenu(li); ui.key(menu.children[0], 'Tab'); assert.equal(menu.hidden, true);
    ui.contextmenu(li); ui.documentClick(ui.by('group-live')); assert.equal(menu.hidden, true);
    ui.contextmenu(li); ui.documentClick(menu.children[0]); assert.equal(menu.hidden, false, 'a click inside the menu is not outside');
    ui.key(menu.children[0], 'Escape');
    assert.equal(calls().length, 0, 'nothing was sent');

    // The keyboard twin from a focused action button (Shift+F10, and the ContextMenu key); an untrusted key opens nothing.
    for (const opener of menuKey) {
      first.focus();
      const untrusted = ui.keyed(first, { ...opener, isTrusted: false });
      assert.deepEqual([menu.hidden, untrusted.defaultPrevented], [true, false]);
      const k = ui.keyed(first, opener);
      assert.deepEqual([k.defaultPrevented, menu.hidden, items()], [true, false, labels], opener.key);
      ui.key(menu.children[0], 'Escape'); assert.equal(menu.hidden, true);
    }

    // An untrusted item click sends nothing; the trusted one makes the SAME ONE call as the row's own button (Make admin).
    ui.contextmenu(li);
    ui.click(menu.children[0], { untrusted: true });
    assert.deepEqual([calls().length, menu.hidden], [0, false]);
    ui.click(menu.children[0]);
    await ui.idle('promoted from the menu');
    assert.deepEqual([calls().map((c) => [c.channel, c.payload.role]), menu.hidden], [[['groups.setRole', 'admin']], true]);
    assert.deepEqual(ui.roster()[other].slice(1), ['Admin', ['Remove as admin', 'Remove']], 'the roster re-read shows it');

    // A non-admin view: nobody has an action, so no row opens a menu.
    await x.bookClubRole('member');
    const member = await loadMembersUi(x.handlers);
    member.setRows(await listed(x)); member.open('Book club'); await member.idle('members shown');
    assert.equal(member.by('group-members').dataset.manage, 'false');
    for (const child of member.by('group-members-list').children) {
      const r = member.contextmenu(child);
      assert.deepEqual([r.defaultPrevented, member.by('member-menu').hidden], [false, true]);
    }
  } finally { await x.cleanup(); }
});
