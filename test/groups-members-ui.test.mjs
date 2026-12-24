// MSGR-15.4-DESKTOP (renderer): the group's members, permissions and Leave group through the PRODUCTION groups-members.js (beside
// groups.js) over the shipped index.html markup (fixtures/groups/groups-members-ui.mjs), every bridge call answered by the
// production dispatcher over the production member service (fixtures/groups/state.mjs). Admin controls shown only for an admin
// (hidden for a member, while the forged call is refused in main: groups-members-capability.test.mjs), trusted-only sends, ONE
// call in flight, the Leave confirm (Cancel / Escape / an untrusted Leave send nothing and return focus), each answer said once
// in the one polite region and a failure also shown, the members region emptied after leaving, nothing asked while hidden, and
// the shipped groups.css rules. The node DOM does no layout: element presence, text and focus are asserted; layout is not claimed.
// MSGR-11.235-DESKTOP (review nits 3, 4 and 5): a chat switch the poll notices reads the new roster once, the member action buttons
// carry their visible text first in their accessible name, and the Permissions card and Leave group are not offered (nor armed)
// until the roster is ready (pre-fix red run: fixtures/groups/prefix-red-msgr-11-235.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { loadMembersUi } from './fixtures/groups/groups-members-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
async function listed(x) {
  const s = await x.f.call('chats.status'), rows = [];
  for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); }
  return rows;
}
async function opened(x) {
  const ui = await loadMembersUi(x.handlers);
  ui.setRows(await listed(x)); ui.open('Book club');
  await ui.idle('members shown');
  return ui;
}
const memberCalls = (ui) => ui.calls.filter((c) => ['groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband'].includes(c.channel));

test('MSGR-15.4 AC1 (UI): an admin sees the roster, role / remove controls and the permission rows; only a trusted click sends, ONE at a time, and the change is shown', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), region = ui.by('group-members');
    assert.deepEqual([region.hidden, region.dataset.state, region.dataset.manage], [false, 'ready', 'true']);
    const roster = ui.roster();
    assert.equal(roster.length, x.group(bookClub).members.length);
    assert.deepEqual(roster.find((r) => r[0] === 'You'), ['You', 'Admin', []], 'no controls on this account\'s own row (Leave group is below)');
    const other = roster.findIndex((r) => r[0] !== 'You');
    assert.deepEqual(roster[other].slice(1), ['Member', ['Make admin', 'Remove']]);
    assert.deepEqual(ui.rules(), [['sendMessages', 'All members', true], ['addMembers', 'All members', true], ['editInfo', 'Only admins', true], ['pinMessages', 'Only admins', true]],
      'the artboard\'s "Who can send" / "All members" row first');
    const promote = () => ui.by('group-members-list').children[other].children[2];
    ui.click(promote(), { untrusted: true });
    assert.equal(memberCalls(ui).length, 0, 'a script-made click sends nothing');
    ui.click(promote()); ui.click(promote());
    await ui.idle('promoted');
    assert.equal(ui.used('groups.setRole').length, 1, 'ONE call while the first is in flight');
    assert.deepEqual(Object.keys(ui.used('groups.setRole')[0].payload), ['ref', 'memberRef', 'role']);
    assert.equal(ui.used('groups.setRole')[0].payload.role, 'admin');
    assert.deepEqual([ui.said, region.dataset.answer, ui.by('group-members-note').hidden], [['Done. Everyone in the group sees the change.'], 'saved', true]);
    assert.deepEqual(ui.roster()[other].slice(1), ['Admin', ['Remove as admin', 'Remove']], 'reflected from the re-read');
    // MSGR-16.7-DESKTOP: the card's FIRST row is now Notifications (chat-mute.js), so the permission rows are found by their data-permission.
    const sendRow = ui.by('group-rules').children.find((r) => r.dataset.permission === 'sendMessages'), change = sendRow.children.find((c) => c.className.includes('group-rule-change'));
    ui.click(change); await ui.idle('permission');
    assert.deepEqual(ui.used('groups.setPermission').map((c) => c.payload.level), ['admins']);
    assert.deepEqual(ui.rules()[0], ['sendMessages', 'Only admins', true]);
    assert.equal(ui.said.length, 2, 'each answer said once');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 (UI): a member sees the roster and the permissions as text only; no role, remove or permission control is offered', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ui = await opened(x);
    assert.equal(ui.by('group-members').dataset.manage, 'false');
    for (const [, , actions] of ui.roster()) assert.deepEqual(actions, []);
    for (const [, text, changeable] of ui.rules()) { assert.equal(changeable, false); assert.ok(['All members', 'Only admins'].includes(text)); }
    assert.equal(ui.by('group-leave').hidden, false, 'any role may leave');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 (UI): Leave group confirms first; Cancel, Escape and an untrusted Leave send nothing and return focus; a trusted Leave sends ONE groups.leave', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), dialog = ui.by('group-leave-confirm'), leave = ui.by('group-leave');
    ui.click(leave, { untrusted: true });
    assert.equal(dialog.hidden, true, 'a script-made click opens nothing');
    ui.click(leave);
    assert.deepEqual([dialog.hidden, dialog.dataset.state, ui.dom.document.activeElement?.id], [false, 'open', 'group-leave-cancel'], 'opened with focus on Cancel; nothing sent');
    ui.key('group-leave-cancel', 'Tab');
    assert.equal(ui.dom.document.activeElement?.id, 'group-leave-ok', 'Tab stays inside');
    ui.key('group-leave-ok', 'Tab');
    assert.equal(ui.dom.document.activeElement?.id, 'group-leave-cancel');
    ui.click('group-leave-cancel');
    assert.deepEqual([dialog.hidden, ui.dom.document.activeElement?.id], [true, 'group-leave']);
    ui.click(leave); ui.key('group-leave-cancel', 'Escape');
    assert.deepEqual([dialog.hidden, ui.dom.document.activeElement?.id], [true, 'group-leave']);
    ui.click(leave); ui.click('group-leave-ok', { untrusted: true });
    assert.deepEqual([dialog.hidden, ui.dom.document.activeElement?.id], [true, 'group-leave'], 'an untrusted Leave leaves nothing');
    await ui.idle('cancelled');
    assert.equal(ui.used('groups.leave').length, 0, 'Cancel, Escape and the untrusted Leave sent nothing');
    // The sole admin is told before anything is sent; the failure is said once and SHOWN.
    ui.click(leave); ui.click('group-leave-ok'); await ui.idle('admins');
    assert.equal(ui.used('groups.leave').length, 1);
    assert.equal(ui.said.at(-1), 'Make someone else an admin before you leave. A group with members needs at least one admin.');
    assert.deepEqual([ui.by('group-members-note').hidden, ui.by('group-members-note').dataset.warn], [false, 'true']);
    assert.equal(x.relay.used('PATCH').length, 0);
    // With a second admin, a trusted Leave leaves: one call, said once, the region emptied and hidden.
    const other = ui.roster().findIndex((r) => r[0] !== 'You');
    ui.click(ui.by('group-members-list').children[other].children[2]); await ui.idle('second admin');
    ui.click(leave); ui.click('group-leave-ok'); ui.click('group-leave-ok');
    await ui.idle('left');
    assert.equal(ui.used('groups.leave').length, 2, 'ONE more groups.leave');
    assert.equal(ui.said.at(-1), 'You left the group.');
    assert.deepEqual([ui.by('group-members').hidden, ui.by('group-members').dataset.state, ui.by('group-members-list').children.length], [true, 'none', 0],
      'no member name or role stays on screen');
    assert.equal(x.relay.groups.get(bookClub).members.some((m) => m.aci === x.own), false);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 (UI): nothing is asked while the page is hidden; a rejected read keeps what is shown', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), before = ui.used('groups.members').length, shown = ui.roster();
    ui.setHidden(true); ui.tick(); await ui.idle('hidden tick');
    assert.equal(ui.used('groups.members').length, before, 'nothing asked while hidden');
    ui.setHidden(false); ui.tick(); await ui.idle('visible tick');
    assert.ok(ui.used('groups.members').length > before, 'asked again once visible');
    assert.deepEqual(ui.roster(), shown);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (UI): the roster is ONE groups.members call per read, sent with the shown stamp; an unchanged answer redraws nothing and an action\'s answer re-reads once', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), reads = () => ui.used('groups.members');
    assert.deepEqual(reads().map((c) => c.payload), [{ ref: reads()[0].payload.ref, stamp: '' }], 'the first read: one call, no stamp held');
    const list = ui.by('group-members-list'), firstRow = list.children[0];
    ui.tick(); await ui.idle('idle poll');
    assert.equal(reads().length, 2);
    assert.match(reads()[1].payload.stamp, /^[0-9a-f]{16}$/, 'the poll carries the shown stamp');
    assert.equal(list.children[0], firstRow, 'unchanged: the rows are not rebuilt');
    x.relay.mode.patch = 'forbidden';
    ui.click(ui.by('group-rules').children.find((r) => r.dataset.permission === 'sendMessages').children.find((c) => c.className.includes('group-rule-change'))); await ui.idle('refused');
    assert.deepEqual([reads().length, reads()[2].payload.stamp, list.children[0]], [3, reads()[1].payload.stamp, firstRow], 'a refused change re-reads ONCE and redraws nothing');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (UI): until the first answer the region says it is loading; a failed first read is shown, then the next poll draws the roster', async () => {
  const x = await groupsFixture();
  try {
    let down = true, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const handlers = { ...x.handlers, 'groups.members': async (req) => { await gate; if (down) throw new Error('ipc down'); return x.handlers['groups.members'](req); } };
    const ui = await loadMembersUi(handlers), region = ui.by('group-members'), note = ui.by('group-members-note');
    ui.setRows(await listed(x)); ui.open('Book club');
    assert.deepEqual([region.hidden, region.dataset.state, ui.by('group-members-list').getAttribute('aria-busy'), note.textContent, note.dataset.warn],
      [false, 'loading', 'true', 'Loading members…', undefined]);
    release(); await ui.idle('failed read');
    assert.deepEqual([region.hidden, region.dataset.state, note.hidden, note.textContent, note.dataset.warn], [false, 'failed', false, 'Couldn’t load the members. Trying again…', 'true']);
    assert.equal(ui.roster().length, 0);
    down = false; ui.tick(); await ui.idle('next poll');
    assert.deepEqual([region.dataset.state, note.hidden, ui.roster().length], ['ready', true, x.group(bookClub).members.length]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (UI): after a member action redraws the list, focus returns to that member\'s first button, or Leave group once the member is gone', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), list = ui.by('group-members-list');
    const other = ui.roster().findIndex((r) => r[0] !== 'You'), ref = list.children[other].dataset.ref;
    ui.click(list.children[other].children[2]); await ui.idle('promoted');
    const again = list.children.find((li) => li.dataset.ref === ref);
    assert.equal(ui.dom.document.activeElement, again.children[2], 'the same member\'s first button (now Remove as admin)');
    ui.click(again.children[3]); await ui.idle('removed');
    assert.equal(list.children.some((li) => li.dataset.ref === ref), false);
    assert.equal(ui.dom.document.activeElement?.id, 'group-leave', 'the member is gone: Leave group');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 (UI): the shipped markup and groups.css: the region, the four permission rows, the leave confirm and the script tag', async () => {
  const html = await read('src/renderer/index.html'), css = await read('src/renderer/groups.css');
  assert.match(html, /<span>Who can send<\/span><span class="details-value"><\/span>/, 'the artboard row\'s label verbatim');
  // MSGR-15.5-DESKTOP renders the artboard's Invite link row after the four permission rows (group-invite.js fills it; groups-invite-ui.test.mjs).
  assert.match(html.slice(html.indexOf('id="group-members"'), html.indexOf('</section>', html.indexOf('id="group-members"'))), /<span>Invite link<\/span><span id="group-invite-value"/, 'MSGR-15.5\'s row follows the permission rows');
  assert.match(html, /<div id="group-leave-confirm" class="folder-confirm" role="alertdialog" aria-modal="true"/);
  assert.match(html, /<script src="\.\/groups\.js" defer><\/script><script src="\.\/groups-members\.js" defer><\/script><script src="\.\/groups-add\.js" defer><\/script><script src="\.\/group-invite\.js" defer><\/script>(<script src="\.\/call\.js" defer><\/script>)?(<script src="\.\/call-settings\.js" defer><\/script>)?(<script src="\.\/screenshot-lock\.js" defer><\/script>)?(<script src="\.\/view-once\.js" defer><\/script>)?(<script src="\.\/app-lock\.js" defer><\/script>)?<\/body>/); // MSGR-16.2-DESKTOP's app-lock.js last; MSGR-15.5-DESKTOP's group-invite.js, MSGR-15.9-DESKTOP's call.js, MSGR-15.14-DESKTOP's call-settings.js, then MSGR-33.11-DESKTOP's screenshot-lock.js, last
  assert.match(css, /\.group-members\[hidden\], \.group-member-list:empty \{ display: none; \}/);
  assert.match(css, /\.group-member \{\n {2}flex-shrink: 0; min-height: var\(--gr-row-height\);/, 'the Add members row height, a named reference value');
  assert.doesNotMatch(css.slice(css.indexOf('MSGR-15.4-DESKTOP'), css.indexOf('.group-live {')), /#[0-9a-fA-F]{3,8}\b|\d+px/, 'no new literal colour or length: tokens and named values only');
});

// ---- MSGR-11.235-DESKTOP ------------------------------------------------------------------------------------------------------
test('MSGR-11.235 N3: a chat switch the poll notices reads the new roster ONCE (one groups.members call, one chain), not once for the switch and again for the poll', async () => {
  const x = await groupsFixture();
  try {
    const contacts = await x.contacts();
    assert.equal((await x.call('groups.create', { refs: [contacts.find((c) => c.name === 'Alice Liddell').ref, contacts.find((c) => c.name === '').ref].join(' '), name: 'Reading circle' })).state, 'created');
    await x.settled('second group created');
    const rows = await listed(x), second = rows.find((r) => r.title === 'Reading circle').ref;
    const ui = await loadMembersUi(x.handlers);
    ui.setRows(rows); ui.open('Book club');
    await ui.idle('first group shown');
    const before = ui.used('groups.members').length;
    // chats.js / ui.js move the selection (aria-selected) with no click or keydown reaching #chat-rows: only the poll can notice.
    for (const row of ui.by('chat-rows').children) row.setAttribute('aria-selected', String(row.dataset.title === 'Reading circle'));
    ui.tick(); await ui.idle('switch noticed');
    assert.deepEqual(ui.used('groups.members').slice(before).map((c) => c.payload), [{ ref: second, stamp: '' }], 'ONE call for the switch');
    const created = x.group([...x.relay.groups.keys()].find((id) => id !== bookClub));
    assert.deepEqual([ui.by('group-members').dataset.state, ui.roster().length], ['ready', created.members.length], 'the new group\'s roster is shown');
    ui.tick(); await ui.idle('next poll');
    const polls = ui.used('groups.members').slice(before + 1);
    assert.equal(polls.length, 1, 'then one call per poll: a single chain');
    assert.match(polls[0].payload.stamp, /^[0-9a-f]{16}$/);
  } finally { await x.cleanup(); }
});

test('MSGR-11.235 N4: every member action button names itself with its visible text first and its member second (WCAG 2.5.3 Label in Name)', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), list = ui.by('group-members-list');
    const actions = () => list.children.flatMap((li) => li.children.slice(2).map((b) => ({ text: b.textContent, label: b.getAttribute('aria-label'), name: li.children[0].textContent })));
    const named = (shown) => { for (const a of shown) { assert.ok(a.label.startsWith(a.text), `"${a.label}" starts with its visible text "${a.text}"`); assert.ok(a.label.includes(a.name), `"${a.label}" names "${a.name}"`); } };
    assert.deepEqual(actions().map((a) => a.label), ['Make admin: Unknown', 'Remove Unknown from the group']);
    named(actions());
    ui.click(list.children[ui.roster().findIndex((r) => r[0] !== 'You')].children[2]); await ui.idle('promoted');
    assert.deepEqual(actions().map((a) => a.label), ['Remove as admin: Unknown', 'Remove Unknown from the group']);
    named(actions());
  } finally { await x.cleanup(); }
});

test('MSGR-11.235 N5: the Permissions card and Leave group are hidden, and a trusted Leave click is inert, while the roster is loading or failed; all are shown once it is ready', async () => {
  const x = await groupsFixture();
  try {
    let down = true, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const handlers = { ...x.handlers, 'groups.members': async (req) => { await gate; if (down) throw new Error('ipc down'); return x.handlers['groups.members'](req); } };
    const ui = await loadMembersUi(handlers), region = ui.by('group-members'), dialog = ui.by('group-leave-confirm');
    const offered = () => ['group-rules-title', 'group-rules', 'group-leave'].map((id) => !ui.by(id).hidden);
    ui.setRows(await listed(x)); ui.open('Book club');
    assert.deepEqual([region.dataset.state, offered()], ['loading', [false, false, false]], 'nothing of the card is offered while loading');
    ui.click('group-leave');
    assert.deepEqual([dialog.hidden, ui.used('groups.leave').length], [true, 0], 'a trusted Leave click while loading opens nothing');
    release(); await ui.idle('failed read');
    assert.deepEqual([region.dataset.state, offered()], ['failed', [false, false, false]], 'nor after a failed first read');
    ui.click('group-leave');
    assert.deepEqual([dialog.hidden, ui.used('groups.leave').length], [true, 0], 'a trusted Leave click after a failed read opens nothing');
    down = false; ui.tick(); await ui.idle('next poll');
    assert.deepEqual([region.dataset.state, offered()], ['ready', [true, true, true]]);
    assert.deepEqual(ui.rules().map((r) => r[1] !== ''), [true, true, true, true], 'the four permission values are not blank');
    ui.click('group-leave');
    assert.equal(dialog.hidden, false, 'ready: Leave group opens its confirm');
  } finally { await x.cleanup(); }
});

test('MSGR-11.235 control: the shipped .workspace [hidden] rule takes the hidden Permissions card and Leave group out of layout (rule presence; no layout is measured)', async () => {
  const html = await read('src/renderer/index.html'), css = await read('src/renderer/workspace.css');
  assert.ok(css.includes('.workspace [hidden] { display: none !important; }'), 'the rule that outranks every display value');
  const workspace = html.slice(html.indexOf('<div id="workspace"'), html.indexOf('<section id="stories"'));
  for (const id of ['group-rules-title', 'group-rules', 'group-leave']) assert.ok(workspace.includes(`id="${id}"`), `#${id} sits inside #workspace`);
});
