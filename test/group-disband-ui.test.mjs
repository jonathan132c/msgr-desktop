// MSGR-33.5-DESKTOP (renderer): Disband group through the PRODUCTION groups-members.js (beside groups.js) over the shipped index.html
// markup (fixtures/groups/groups-members-ui.mjs, which also loads the page-level #group-disband-confirm), every bridge call answered by the
// production dispatcher over the production member and disband services (fixtures/groups/state.mjs). AC1: the button for an admin with a ready
// roster only; AC2: the confirm (the group's title, the warning copy, Cancel focused, a destructive Disband) and that Cancel, Escape and an
// untrusted Disband make no network call; AC4: the ticket's refusal copy for a 403 and a network failure, nothing else changing. The node DOM
// does no layout: element presence, text, hidden and focus are asserted; layout is not claimed. Every wait is bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { loadMembersUi } from './fixtures/groups/groups-members-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const WARNING = "This deletes the group and all of its messages and media from every member's devices. This can't be undone.";
async function listed(x) {
  const s = await x.f.call('chats.status'), rows = [];
  for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); }
  return rows;
}
async function opened(x, handlers = x.handlers) {
  const ui = await loadMembersUi(handlers);
  ui.setRows(await listed(x)); ui.open('Book club');
  await ui.idle('members shown');
  return ui;
}
const shown = (ui) => ({ disband: !ui.by('group-disband').hidden, leave: !ui.by('group-leave').hidden, state: ui.by('group-members').dataset.state, manage: ui.by('group-members').dataset.manage,
  roster: ui.roster(), rules: ui.rules(), dialog: ui.by('group-disband-confirm').hidden });
const focused = (ui) => ui.dom.document.activeElement?.id;

test('switching chats while confirming never disbands the newly selected group', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x);
    const rows = await listed(x);
    ui.click('group-disband');
    assert.equal(ui.by('group-disband-title').textContent, 'Disband Book club?');
    ui.setRows([...rows, { ref: 'a'.repeat(32), title: 'Another group', kind: 'group' }]);
    ui.open('Another group');
    ui.click('group-disband-ok');
    await ui.idle('switched before confirmation');
    assert.equal(ui.used('groups.disband').length, 0);
    assert.equal(ui.by('group-disband-confirm').hidden, true);
    assert.equal(x.relay.used('DELETE').length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC1 (UI): an admin sees Disband group below Leave group, destructive, never as a second Leave', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), leave = ui.by('group-leave'), disband = ui.by('group-disband'), siblings = leave.parentNode.children;
    assert.equal(disband.hidden, false);
    assert.equal(disband.textContent, 'Disband group');
    assert.equal(siblings[siblings.indexOf(leave) + 1], disband, 'directly below Leave group');
    assert.ok(disband.className.split(' ').includes('unlink-confirm'), 'the destructive button style');
    assert.deepEqual([disband.getAttribute('aria-haspopup'), disband.getAttribute('aria-controls')], ['dialog', 'group-disband-confirm']);
    assert.equal(leave.textContent, 'Leave group');
    assert.equal(ui.by('group-members').dataset.manage, 'true');
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC1 (UI): a member, and any roster not ready (loading, failed), never shows Disband group, and a trusted click on the hidden button is inert', async () => {
  const member = await groupsFixture();
  try {
    await member.bookClubRole('member');
    const ui = await opened(member);
    assert.deepEqual([ui.by('group-members').dataset.manage, ui.by('group-disband').hidden, ui.by('group-leave').hidden], ['false', true, false], 'a member may leave but not disband');
    ui.click('group-disband');
    assert.deepEqual([ui.by('group-disband-confirm').hidden, ui.used('groups.disband').length], [true, 0]);
  } finally { await member.cleanup(); }
  const x = await groupsFixture();
  try {
    let down = true, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const handlers = { ...x.handlers, 'groups.members': async (req) => { await gate; if (down) throw new Error('ipc down'); return x.handlers['groups.members'](req); } };
    const ui = await loadMembersUi(handlers);
    ui.setRows(await listed(x)); ui.open('Book club');
    assert.deepEqual([ui.by('group-members').dataset.state, ui.by('group-disband').hidden], ['loading', true], 'not offered while loading');
    ui.click('group-disband');
    assert.deepEqual([ui.by('group-disband-confirm').hidden, ui.used('groups.disband').length], [true, 0]);
    release(); await ui.idle('failed read');
    assert.deepEqual([ui.by('group-members').dataset.state, ui.by('group-disband').hidden], ['failed', true], 'nor after a failed first read');
    down = false; ui.tick(); await ui.idle('next poll');
    assert.deepEqual([ui.by('group-members').dataset.state, ui.by('group-disband').hidden], ['ready', false], 'offered once the admin\'s roster is ready');
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC2 (UI): Disband group opens the confirm with the group name, the fixed warning, Cancel focused and a destructive Disband; Cancel, Escape and an untrusted Disband send nothing and make no network call', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), dialog = ui.by('group-disband-confirm'), disband = ui.by('group-disband'), net = x.f.h.requests.length, calls = ui.calls.length;
    ui.click(disband, { untrusted: true });
    assert.equal(dialog.hidden, true, 'a script-made click opens nothing');
    ui.click(disband);
    assert.deepEqual([dialog.hidden, dialog.dataset.state, focused(ui)], [false, 'open', 'group-disband-cancel'], 'opened with the focus on Cancel');
    assert.equal(ui.by('group-disband-title').textContent, 'Disband Book club?', 'the group\'s name from its chat row, as text');
    assert.equal(ui.by('group-disband-copy').textContent, WARNING, 'the warning text, byte for byte');
    assert.deepEqual([ui.by('group-disband-cancel').textContent, ui.by('group-disband-ok').textContent], ['Cancel', 'Disband']);
    assert.ok(ui.by('group-disband-ok').className.split(' ').includes('unlink-confirm'), 'Disband is the destructive style');
    assert.equal(dialog.getAttribute('role'), 'alertdialog');
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.deepEqual([dialog.getAttribute('aria-labelledby'), dialog.getAttribute('aria-describedby')], ['group-disband-title', 'group-disband-copy']);
    assert.ok((await read('src/renderer/link.css')).includes('.unlink-confirm { border-color: var(--color-warn-2); background: var(--color-warn-fade); color: var(--color-on-warn); }'),
      'the shipped rule that makes it destructive (rule presence; no colour is measured)');
    ui.key('group-disband-cancel', 'Tab');
    assert.equal(focused(ui), 'group-disband-ok', 'Tab stays inside');
    ui.key('group-disband-ok', 'Tab');
    assert.equal(focused(ui), 'group-disband-cancel');
    ui.click('group-disband-cancel');
    assert.deepEqual([dialog.hidden, dialog.dataset.state, focused(ui)], [true, 'closed', 'group-disband'], 'Cancel closes and returns focus');
    ui.click(disband); ui.key('group-disband-cancel', 'Escape');
    assert.deepEqual([dialog.hidden, focused(ui)], [true, 'group-disband'], 'Escape closes and returns focus');
    ui.click(disband); ui.click('group-disband-ok', { untrusted: true });
    assert.deepEqual([dialog.hidden, focused(ui)], [true, 'group-disband'], 'an untrusted Disband disbands nothing');
    await ui.idle('cancelled');
    assert.equal(ui.used('groups.disband').length, 0, 'Cancel, Escape and the untrusted Disband sent nothing');
    assert.equal(ui.calls.length, calls, 'no bridge call at all');
    assert.equal(x.f.h.requests.length, net, 'no network call: not one HTTPS request');
    assert.equal(x.relay.used('DELETE').length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC2 (UI): the title is written as text, so a group name is never markup, and a trusted Disband sends ONE groups.disband {ref} however often it is clicked', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), row = ui.by('chat-rows').children.find((r) => r.dataset.title === 'Book club');
    row.dataset.title = 'Tea <b>& cake</b>'; // the selected row's title as chats.js writes it
    ui.click('group-disband');
    assert.equal(ui.by('group-disband-title').textContent, 'Disband Tea <b>& cake</b>?', 'the name is text, whatever characters it holds');
    assert.deepEqual(ui.by('group-disband-title').children, [], 'no element was created from it');
    ui.click('group-disband-ok'); ui.click('group-disband-ok');
    await ui.idle('disbanded');
    await x.settled('disbanded');
    const sent = ui.used('groups.disband');
    assert.equal(sent.length, 1, 'ONE call');
    assert.deepEqual(Object.keys(sent[0].payload), ['ref'], 'the opaque row ref only');
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC4 (UI): a 403 says Only admins can disband this group; a network failure says Couldn\'t disband the group. Try again.; nothing else changes', async () => {
  for (const [mode, copy] of [['forbidden', 'Only admins can disband this group'], ['down', "Couldn't disband the group. Try again."], ['lost', "Couldn't disband the group. Try again."]]) {
    const x = await groupsFixture();
    try {
      const ui = await opened(x), before = shown(ui), puts = x.f.h.sends().length;
      x.relay.mode.delete = mode;
      ui.click('group-disband'); ui.click('group-disband-ok');
      await ui.idle(`refused (${mode})`); await x.settled(`refused (${mode})`);
      assert.equal(ui.said.at(-1), copy, `${mode}: said once, exactly the ticket's string`);
      assert.equal(ui.said.length, 1);
      const note = ui.by('group-members-note');
      assert.deepEqual([note.textContent, note.hidden, note.dataset.warn], [copy, false, 'true'], 'and also shown until the next answer');
      assert.deepEqual([ui.by('group-members').dataset.answer, ui.by('group-disband-confirm').hidden, focused(ui)], [mode === 'forbidden' ? 'forbidden' : 'offline', true, 'group-disband'], 'the dialog closed, the focus back on Disband group');
      assert.deepEqual(shown(ui), before, 'the roster, the permissions and every control are exactly as they were');
      assert.equal(x.relay.used('DELETE').length, 1, 'ONE DELETE');
      assert.equal(x.f.h.sends().length, puts, 'no groupDisband was sent');
      assert.equal(ui.used('groups.disband').length, 1);
    } finally { await x.cleanup(); }
  }
});

test('MSGR-33.5 (UI): a disband that succeeds says so once and clears the group\'s panel (the main process wiped it); an already-disbanded group says it no longer exists', async () => {
  for (const already of [false, true]) {
    const x = await groupsFixture();
    try {
      const ui = await opened(x);
      if (already) x.relay.disband(bookClub);
      ui.click('group-disband'); ui.click('group-disband-ok');
      await ui.idle('answered'); await x.settled('answered');
      assert.equal(ui.said.at(-1), already ? 'This group no longer exists.' : 'You disbanded the group.');
      assert.equal(ui.said.length, 1);
      assert.deepEqual([ui.by('group-members').hidden, ui.by('group-members').dataset.state, ui.by('group-members-list').children.length, ui.by('group-disband').hidden], [true, 'none', 0, true],
        'no member name or role stays on screen, and Disband group is gone with it');
      assert.equal(ui.by('group-members-note').hidden, true, 'not an error: nothing is shown as a warning');
      assert.equal(x.relay.groups.has(bookClub), false);
    } finally { await x.cleanup(); }
  }
});
