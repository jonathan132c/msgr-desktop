// MSGR-15.3-DESKTOP (renderer): New group and the details panel's group info through the PRODUCTION groups.js over the shipped
// index.html markup (fixtures/groups/groups-ui.mjs), every bridge call answered by the production dispatcher over the production
// group service (fixtures/groups/state.mjs). Trusted-only sends (script-made clicks send nothing), one Create in flight, Edit
// shown only for canEdit AND a forged edit still refused in main (hidden vs refused, both proven), each answer said once in the
// one polite region, refresh paused while the page is hidden, and the shipped groups.css against the design's reference values.
// The node DOM does no layout: element presence and text are asserted here; measured layout is not claimed.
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

test('MSGR-15.3 AC1 (UI): New group creates ONE group of the picked contacts, only on trusted clicks and one Create at a time', async () => {
  const x = await groupsFixture();
  try {
    const ui = await loadGroupsUi(x.handlers), panel = ui.by('group-create'), submit = ui.by('group-create-submit');
    ui.click('group-new', { untrusted: true });
    assert.equal(panel.hidden, true, 'a script-made click opens nothing');
    ui.click('group-new'); await ui.idle('contacts listed');
    assert.deepEqual([panel.hidden, panel.dataset.state], [false, 'open']);
    const people = ui.by('group-create-list').children;
    // chats.ts's picker order (by name): the untitled Bob ('' -> "Unknown", the chat list's word) first, then Alice.
    assert.deepEqual(people.map((p) => [p.textContent, p.getAttribute('role'), p.getAttribute('aria-checked')]), [['Unknown', 'checkbox', 'false'], ['Alice Liddell', 'checkbox', 'false']]);
    assert.deepEqual([submit.disabled, submit.textContent], [true, 'Select people to add']);
    ui.click(people[0], { untrusted: true });
    assert.equal(people[0].getAttribute('aria-checked'), 'false', 'a script-made click picks nobody');
    ui.click(people[0]); ui.click(people[1]);
    assert.deepEqual([ui.by('group-create-count').textContent, submit.disabled, submit.textContent], ['2', true, 'Name the group']);
    ui.type('group-create-filter', 'ali');
    assert.deepEqual(people.map((p) => p.hidden), [true, false], 'the local filter hides, never unpicks');
    ui.type('group-create-name', 'Tenants Union');
    assert.deepEqual([submit.disabled, submit.textContent], [false, 'Create group']);
    ui.click(submit, { untrusted: true });
    assert.equal(ui.used('groups.create').length, 0, 'a script-made Create sends nothing');
    ui.click(submit); ui.click(submit);
    await ui.idle('created');
    assert.equal(ui.used('groups.create').length, 1, 'ONE groups.create while the first is in flight');
    assert.deepEqual(ui.used('groups.create')[0].payload, { refs: people.map((p) => p.dataset.ref).join(' '), name: 'Tenants Union' });
    assert.deepEqual([panel.hidden, panel.dataset.answer, ui.said], [true, 'created', ['Group created.']]);
    assert.equal(x.relay.groups.size, 2, 'the Book club and ONE new group');
    // Reopened: Escape / Cancel / Close send nothing.
    ui.click('group-new'); await ui.idle('reopened');
    ui.dom.dispatch(ui.by('group-create-name'), 'keydown', { key: 'Escape' });
    assert.deepEqual([panel.hidden, panel.dataset.answer], [true, 'cancelled']);
    assert.equal(ui.used('groups.create').length, 1);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC1 (UI): an offline Create keeps the panel and says so; pressing Create again retries the same group', async () => {
  const x = await groupsFixture();
  try {
    const ui = await loadGroupsUi(x.handlers);
    ui.click('group-new'); await ui.idle('listed');
    for (const p of ui.by('group-create-list').children) ui.click(p);
    ui.type('group-create-name', 'Tenants Union');
    x.relay.mode.create = 'down';
    ui.click('group-create-submit'); await ui.idle('offline');
    assert.deepEqual([ui.by('group-create').hidden, ui.said], [false, ['Can’t reach the server. The group wasn’t created yet. Press Create again to retry.']]);
    x.relay.mode.create = 'ok';
    ui.click('group-create-submit'); await ui.idle('retried');
    assert.equal(ui.said.at(-1), 'Group created.');
    assert.equal(x.relay.groups.size, 2, 'still ONE new group');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC1-b / AC2 (UI): the details panel shows the group; an admin edits on a trusted Save; a member sees no Edit and a forged edit is still refused in main', async () => {
  const x = await groupsFixture();
  try {
    const ui = await loadGroupsUi(x.handlers), section = ui.by('group-info');
    ui.setRows(await listed(x));
    ui.open('Alice Liddell'); await ui.idle('a direct chat');
    assert.deepEqual([section.hidden, ui.used('groups.info').length], [true, 0], 'no group info for a direct chat');
    ui.open('Book club'); await ui.idle('group info');
    assert.deepEqual([section.hidden, section.dataset.state, ui.by('group-info-members').textContent, ui.by('group-info-role').textContent],
      [false, 'ready', '2 members', 'Admin']);
    assert.notEqual(ui.by('group-info-timer').textContent, '', 'the group timer\'s label (disappearing.ts timerLabel)');
    assert.deepEqual([ui.by('group-edit').hidden, ui.by('group-info-readonly').hidden], [false, true], 'Edit offered to an admin');
    assert.deepEqual([ui.by('group-edit-name').value, ui.by('group-edit-about').value], ['Book club', 'Tuesdays']);
    ui.type('group-edit-name', 'Readers');
    ui.click('group-edit-save', { untrusted: true });
    assert.equal(ui.used('groups.edit').length, 0, 'a script-made Save sends nothing');
    ui.click('group-edit-save'); await ui.idle('saved');
    assert.deepEqual(ui.used('groups.edit').map((c) => c.payload), [{ ref: (await listed(x)).find((r) => r.kind === 'group').ref, name: 'Readers', about: 'Tuesdays', picture: 'keep' }]);
    assert.deepEqual([section.dataset.answer, ui.said.at(-1)], ['saved', 'Saved. Everyone in the group sees the change.']);
    assert.equal(x.group(bookClub).name, 'Readers');
    // Demoted on the phone: the next refresh hides Edit; the renderer's hiding is no authority.
    await x.bookClubRole('member', 5);
    ui.tick(); await ui.idle('refreshed');
    assert.deepEqual([ui.by('group-edit').hidden, ui.by('group-info-readonly').hidden, ui.by('group-info-role').textContent], [true, false, 'Member'], 'Edit hidden for canEdit false');
    await x.settled('refresh settled');
    const net = x.f.h.requests.length;
    const forged = await ui.invoke('groups.edit', { ref: (await listed(x)).find((r) => r.kind === 'group').ref, name: 'Hijacked', about: '', picture: 'keep' });
    assert.deepEqual(forged, { schemaVersion: 1, state: 'forbidden' }, 'and refused in main even so');
    assert.equal(x.f.h.requests.length, net, 'with zero network calls');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 (UI): the refresh is paused while the page is hidden; a remove / photo choice is said once', async () => {
  const x = await groupsFixture();
  try {
    const ui = await loadGroupsUi(x.handlers);
    ui.setRows(await listed(x)); ui.open('Book club'); await ui.idle('shown');
    const asked = ui.used('groups.info').length;
    ui.setHidden(true); ui.tick(); await ui.idle('hidden tick');
    assert.equal(ui.used('groups.info').length, asked, 'nothing asked while hidden');
    ui.setHidden(false); ui.tick(); await ui.idle('visible tick');
    assert.equal(ui.used('groups.info').length, asked + 1);
    ui.click('group-edit-remove', { untrusted: true }); assert.deepEqual(ui.said, []);
    ui.click('group-edit-remove'); await ui.idle('remove chosen');
    assert.deepEqual([ui.said, ui.by('group-info-picture').textContent], [['The photo is removed when you save.'], 'Removed when you save']);
    x.dialog.next = null;
    ui.click('group-edit-photo'); await ui.idle('picker cancelled');
    assert.deepEqual([x.dialog.opened, ui.said.length], [1, 1], 'a cancelled picker says nothing');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3: groups.css is the feature\'s ONE theme file with DesktopAddMembers.dc.html\'s reference values, and the markup loads it', async () => {
  const [css, html, artboard] = await Promise.all([read('src/renderer/groups.css'), read('src/renderer/index.html'), read('design/exports/DesktopAddMembers.dc.html')]);
  assert.match(html, /<link rel="stylesheet" href="\.\/groups\.css">/);
  assert.match(html, /<script src="\.\/groups\.js" defer><\/script><\/body>/);
  for (const [name, value] of [['--gr-row-height', '56px'], ['--gr-row-radius', 'var(--radius-2)'], ['--gr-check', '22px'], ['--gr-check-radius', '7px'],
    ['--gr-check-border', '2px'], ['--gr-field-height', 'var(--size-control)'], ['--gr-field-radius', 'var(--radius-2)']]) assert.match(css, new RegExp(`${name}: ${value.replace(/[()]/g, '\\$&')};`), name);
  // The values are the artboard's own: 56 px rows at 14 px radius, a 22 px box at 7 px radius with a 2 px border, a 44 px / 14 px field.
  for (const fact of ['min-height: 56px', 'border-radius: 14px', 'width: 22px; height: 22px', 'border-radius: 7px', 'height: 44px']) assert.ok(artboard.includes(fact), fact);
  assert.match(css, /\.group-create\[hidden\], \.group-info\[hidden\], \.group-edit\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.group-person\[aria-checked="true"\] \{ background: var\(--color-accent-soft\); \}/, 'the picked row is the artboard\'s accent-soft');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no colour outside tokens.css');
  const ui = await read('src/renderer/groups.js');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|fetch\(|XMLHttpRequest|WebSocket|console\./);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
