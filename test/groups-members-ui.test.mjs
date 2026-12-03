// MSGR-15.4-DESKTOP (renderer): the members list, admin actions, permissions and Leave group through the PRODUCTION groups.js over
// the shipped index.html markup (fixtures/groups/groups-ui.mjs), every bridge call answered by the production dispatcher over
// the production group service (fixtures/groups/state.mjs). Admin actions only for canManage AND a forged one still refused in main;
// trusted-only sends; Leave confirms (focus on Cancel, Tab kept inside; Cancel / Escape / a script-made click send nothing and
// return focus) and only a trusted Leave sends ONE groups.leave; after it no member row, ref or name remains in the details panel.
// The node DOM does no layout: element presence, focus and text are asserted, and the shipped groups.css against the design's
// reference values; no measured-layout claim is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { loadGroupsUi } from './fixtures/groups/groups-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
async function listed(x) {
  const s = await x.f.call('chats.status'), rows = [];
  for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); }
  return rows;
}
const memberRows = (ui) => ui.by('group-members-list').children.map((row) => ({ row, name: row.children[0].children[0].textContent,
  role: row.children[0].children[1].textContent, actions: row.children.slice(1).map((b) => b.textContent) }));
async function opened(x) {
  const ui = await loadGroupsUi(x.handlers);
  ui.setRows(await listed(x)); ui.open('Book club'); await ui.idle('group shown');
  return ui;
}

test('MSGR-15.4 AC1 (UI): an admin sees members with actions and the permission rows; a role change is ONE groups.setRole on a trusted click', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x);
    assert.equal(ui.by('group-members').hidden, false);
    const rows = memberRows(ui), other = rows.find((r) => r.name !== 'You');
    assert.deepEqual(rows.map((r) => [r.role, r.actions]), [['Admin', []], ['Member', ['Make admin', 'Remove']]], 'actions on the other member only');
    assert.deepEqual(ui.by('group-perms').children.map((r) => [r.children[0].textContent, r.children[1].textContent, r.children[2]?.textContent]),
      [['Who can add members', 'All members', 'Only admins'], ['Who can send', 'All members', 'Only admins'], ['Who can edit info', 'Only admins', 'All members'], ['Who can pin', 'Only admins', 'All members']],
      'the details card\'s "Who can send · All members" rows');
    const promote = other.row.children[1];
    ui.click(promote, { untrusted: true });
    assert.equal(ui.used('groups.setRole').length, 0, 'a script-made click sends nothing');
    ui.click(promote); ui.click(promote); await ui.idle('promoted');
    assert.equal(ui.used('groups.setRole').length, 1, 'ONE in flight');
    assert.deepEqual(ui.used('groups.setRole')[0].payload, { ref: ui.used('groups.members')[0].payload.ref, memberRef: other.row.dataset.memberRef, role: 'admin' });
    assert.deepEqual([ui.said.at(-1), ui.by('group-members').dataset.answer], ['Saved. Everyone in the group sees the change.', 'saved']);
    assert.deepEqual(memberRows(ui).map((r) => [r.role, r.actions]), [['Admin', []], ['Admin', ['Remove as admin', 'Remove']]], 're-read after the answer');
    ui.click(ui.by('group-perms').children[1].children[2]); await ui.idle('permission');
    assert.deepEqual(ui.used('groups.setPermission').map((c) => [c.payload.permission, c.payload.level]), [['sendMessages', 'admins']]);
    assert.equal(x.group(bookClub).permissions.sendMessages, 'admins');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 (UI): a member sees the list without admin actions, and a forged action is still refused in main with zero network calls', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ui = await opened(x);
    assert.deepEqual(memberRows(ui).map((r) => r.actions), [[], []], 'no admin action rendered');
    assert.ok(ui.by('group-perms').children.every((r) => r.children.length === 2), 'permissions shown read-only');
    assert.equal(ui.by('group-leave').hidden, false, 'any member may leave');
    await x.settled('panel read');
    const net = x.f.h.requests.length, ref = ui.used('groups.members')[0].payload.ref, other = memberRows(ui).find((r) => r.name !== 'You').row.dataset.memberRef;
    assert.deepEqual(await ui.invoke('groups.setRole', { ref, memberRef: other, role: 'admin' }), { schemaVersion: 1, state: 'forbidden' });
    assert.equal(x.f.h.requests.length, net, 'refused in main before any network call');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 (UI): Leave group confirms; Cancel / Escape / a script-made click send nothing and return focus; a trusted Leave sends ONE groups.leave and no member data remains', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), confirm = ui.by('group-leave-confirm'), leave = ui.by('group-leave');
    ui.click(memberRows(ui).find((r) => r.name !== 'You').row.children[1]); await ui.idle('another admin first');
    const names = memberRows(ui).map((r) => r.name).filter((n) => n !== 'You');
    ui.click(leave, { untrusted: true });
    assert.equal(confirm.hidden, true, 'a script-made click opens nothing');
    ui.click(leave);
    assert.deepEqual([confirm.hidden, confirm.dataset.state, ui.dom.document.activeElement?.id, ui.by('group-leave-name').textContent], [false, 'open', 'group-leave-cancel', 'Book club']);
    ui.key('group-leave-cancel', 'Tab'); assert.equal(ui.dom.document.activeElement?.id, 'group-leave-ok', 'Tab stays inside');
    ui.key('group-leave-ok', 'Tab'); assert.equal(ui.dom.document.activeElement?.id, 'group-leave-cancel');
    ui.key('group-leave-cancel', 'Escape');
    assert.deepEqual([confirm.hidden, confirm.dataset.answer, ui.dom.document.activeElement?.id], [true, 'cancelled', 'group-leave'], 'Escape: closed, focus back on Leave group');
    ui.click(leave); ui.click('group-leave-cancel');
    assert.deepEqual([confirm.hidden, ui.dom.document.activeElement?.id], [true, 'group-leave'], 'Cancel: closed, focus back');
    ui.click(leave); ui.click('group-leave-ok', { untrusted: true });
    assert.equal(confirm.hidden, false, 'a script-made Leave neither leaves nor closes');
    await ui.idle('nothing sent');
    assert.equal(ui.used('groups.leave').length, 0, 'Cancel, Escape and a script-made click sent nothing');
    ui.click('group-leave-ok'); ui.click('group-leave-ok'); await ui.idle('left');
    assert.equal(ui.used('groups.leave').length, 1, 'ONE groups.leave');
    assert.deepEqual([ui.said.at(-1), confirm.dataset.answer], ['You left the group.', 'confirmed']);
    assert.equal(ui.said.filter((s) => s === 'You left the group.').length, 1, 'said once');
    assert.deepEqual([ui.by('group-members').hidden, ui.by('group-members-list').children.length, ui.by('group-perms').children.length], [true, 0, 0]);
    assert.deepEqual(ui.dom.all(ui.dom.body).filter((n) => 'data-member-ref' in n.attrs && ui.dom.body.contains(n) && ui.by('group-members-list').contains(n)), []);
    const panel = ui.by('group-info').textContent;
    for (const name of names) assert.ok(!panel.includes(name), `${name} is no longer shown`);
    assert.equal(ui.by('group-info-role').textContent, 'Not a member');
    ui.tick(); await ui.idle('refreshed after leaving');
    assert.equal(ui.by('group-members-list').children.length, 0, 'a later refresh lists nobody either');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 (UI): a sole admin\'s Leave is said and SHOWN as sole-admin, and the members stay', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x);
    ui.click('group-leave'); ui.click('group-leave-ok'); await ui.idle('sole admin');
    const said = 'Make someone else an admin first. A group with members needs an admin.';
    assert.deepEqual([ui.said.at(-1), ui.by('group-members-note').hidden, ui.by('group-members-note').textContent], [said, false, said]);
    assert.equal(memberRows(ui).length, 2, 'still listed');
    assert.equal(x.relay.used('PATCH').length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4: groups.css carries the member row from DesktopAddMembers.dc.html and the markup the Leave confirm and permission card', async () => {
  // The permission rows' "Who can send · All members" is the board's design of record (boards/MSGR/design/msgr/Desktop.dc.html's
  // details aside), outside this repo; the repo's design/exports copy pins the member row.
  const [css, html, artboard] = await Promise.all([read('src/renderer/groups.css'), read('src/renderer/index.html'), read('design/exports/DesktopAddMembers.dc.html')]);
  for (const [name, value] of [['--gr-member-height', 'var(--gr-row-height)'], ['--gr-member-pad', '12px'], ['--gr-member-gap', '12px'], ['--gr-member-sub', '0.8125rem']]) {
    assert.match(css, new RegExp(`${name}: ${value.replace(/[()]/g, '\\$&')};`), name);
  }
  for (const fact of ['min-height: 56px; padding: 0 12px', 'border-radius: 14px', 'gap: 12px', 'font-size: 13px; color: var(--muted)']) assert.ok(artboard.includes(fact), fact);
  assert.match(css, /\.group-members\[hidden\], \.group-leave\[hidden\] \{ display: none; \}/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no colour outside tokens.css');
  assert.match(html, /<div id="group-leave-confirm" class="folder-confirm" role="alertdialog" aria-modal="true"/);
  const details = html.slice(html.indexOf('<aside id="details"'), html.indexOf('</aside>', html.indexOf('<aside id="details"')));
  assert.ok(!details.includes('id="group-leave-confirm"'), 'the confirm is page level, never inside #details');
  assert.ok(details.includes('id="group-members"') && details.includes('id="group-leave"'));
});
