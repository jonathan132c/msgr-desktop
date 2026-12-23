// MSGR-15.6-DESKTOP: the Add members dialog through the SHIPPED renderer scripts (groups.js, groups-members.js, groups-add.js verbatim over
// fixtures/settings/dom.mjs and index.html's markup) with every bridge call answered by the PRODUCTION dispatcher over the production
// group services (fixtures/groups/state.mjs; only msgr-server's group routes faked). AC1: one selection across both tabs, existing
// members disabled, Cancel / Close / Escape change nothing, Confirm adds each person once and the done panel quotes the system row.
// AC2: the button is hidden without add permission, and a revocation while the dialog is open closes it and sends nothing. These are DOM
// state claims (hidden, aria-*, data-*), not measured layout. Waits are on the bridge's own settled signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { GROUP, addDora, candidates, dora, noticeRows, setStored } from './fixtures/groups/add-helpers.mjs';
import { loadAddUi } from './fixtures/groups/groups-add-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const notAllowed = 'Only admins can add members now';

/** The fixture, the page over it, the group listed and opened, the dialog open on Recent chats. */
async function opened({ dora = true, role = null, pending = false } = {}) {
  const x = await groupsFixture();
  if (role) await x.bookClubRole(role);
  if (dora) await addDora(x);
  if (pending) await setStored(x, (g) => ({ members: [...g.members, { aci: '77777777-7777-4777-8777-777777777777', role: 'pending' }] }));
  const ui = await loadAddUi(x.handlers);
  await ui.openGroup(GROUP, await x.ref(GROUP));
  await x.settled('group opened'); // the details panel's own relay read (groups.info's refresh) has landed
  return { x, ui };
}
const openDialog = async (ui) => { ui.click(ui.addButton()); await ui.idle('candidates'); };

test('MSGR-15.6 AC1: tab switches preserve one selected set; Confirm sends ONE groups.addMembers with each person once; the done panel quotes the system row', async () => {
  const { x, ui } = await opened();
  try {
    const ref = await x.ref(GROUP);
    assert.equal(ui.addButton().hidden, false, 'an admin is offered Add members');
    await openDialog(ui);
    assert.deepEqual([ui.state(), ui.dialog.dataset.tab, ui.dialog.dataset.selected, ui.by('group-add-confirm').textContent, ui.by('group-add-confirm').disabled], ['open', 'recent', '0', 'Select people to add', true]);
    assert.equal(ui.by('group-add-subtitle').textContent, 'Book club · 2 members');
    assert.deepEqual(ui.rows().map((r) => [r.name, r.line, r.checked, r.disabled]), [['Alice Liddell', 'Messaged a while ago', 'false', 'false'], ['Dora Vance', 'Messaged a while ago', 'false', 'false']]);
    ui.click(ui.row('Alice Liddell').node);
    ui.click('group-add-tab-contacts'); // Alice is on Contacts too, under the SAME ref: her tick is still there
    assert.deepEqual([ui.dialog.dataset.tab, ui.by('group-add-tab-contacts').getAttribute('aria-selected'), ui.by('group-add-tab-recent').getAttribute('aria-selected')], ['contacts', 'true', 'false']);
    assert.equal(ui.by('group-add-footnote').hidden, false, 'the contacts footnote shows on Contacts only');
    assert.equal(ui.row('Alice Liddell', 'In your contacts').checked, 'true', 'the selection survived the tab switch');
    ui.click(ui.rows().find((r) => r.line === 'In your contacts' && r.name !== 'Alice Liddell').node);
    ui.click('group-add-tab-recent');
    assert.equal(ui.by('group-add-footnote').hidden, true);
    assert.deepEqual([ui.by('group-add-count').textContent, ui.dialog.dataset.selected, ui.by('group-add-confirm').textContent, ui.by('group-add-confirm').disabled], ['2', '2', 'Add 2 people', false]);
    assert.deepEqual(ui.chips().map((c) => c[1]), ['Remove Alice', 'Remove Dora'], 'a chip and a Remove button per pick, named by first name');
    assert.equal(ui.by('group-add-hint').hidden, true);
    ui.click('group-add-confirm'); await ui.idle('confirmed'); await x.settled('added');
    const sent = ui.used('groups.addMembers');
    assert.equal(sent.length, 1, 'exactly ONE groups.addMembers');
    const offered = await candidates(x, ref), refs = sent[0].payload.refs.split(' ');
    assert.deepEqual(refs, [offered.rows.find((r) => r.name === 'Alice Liddell' && r.tab === 'recent').ref, offered.rows.find((r) => r.name === 'Dora Vance' && r.tab === 'recent').ref], 'each person once, by person ref');
    assert.deepEqual([ui.state(), ui.dialog.dataset.answer, ui.by('group-add-done').hidden, ui.by('group-add-picking').hidden], ['done', 'added', false, true]);
    assert.equal(ui.by('group-add-done-title').textContent, '2 people added');
    assert.equal(ui.by('group-add-done-copy').textContent, 'The group now shows "You added Alice and Dora".');
    assert.deepEqual(ui.said.filter((s) => s === '2 people added'), ['2 people added'], 'said once');
    assert.deepEqual(noticeRows(x).map((n) => n.id).length, 1, 'ONE system row in the history');
    assert.deepEqual(x.group(bookClub).members.slice(-2), [{ aci: alice, role: 'member' }, { aci: dora, role: 'member' }]);
    // Add more people: back to the picking view, the new members are now disabled.
    ui.click('group-add-more'); await ui.idle('reloaded');
    assert.deepEqual([ui.state(), ui.dialog.dataset.selected], ['open', '0']);
    assert.deepEqual(ui.rows().map((r) => [r.name, r.disabled, r.checked]), [['Alice Liddell', 'true', 'true'], ['Dora Vance', 'true', 'true']]);
    ui.click('group-add-back');
    assert.deepEqual([ui.state(), ui.dialog.hidden, ui.focused() === ui.addButton()], ['closed', true, true], 'Back to group closes and returns focus to Add members');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 (UI): an existing member\'s row is disabled and checked, its click changes nothing; search filters locally; a chip\'s Remove unticks', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    ui.click('group-add-tab-contacts');
    const bobRow = ui.rows().find((r) => r.line === 'Already in this group');
    assert.deepEqual([bobRow.disabled, bobRow.checked], ['true', 'true']);
    ui.click(bobRow.node);
    assert.deepEqual([ui.dialog.dataset.selected, ui.by('group-add-confirm').textContent], ['0', 'Select people to add'], 'an inert row');
    ui.type('group-add-filter', 'dora');
    assert.equal(ui.rows().length, 1, 'only the matching name is shown');
    assert.match(ui.rows()[0].name, /dora/i);
    ui.type('group-add-filter', 'zzz');
    assert.equal(ui.by('group-add-nomatch').hidden, false); assert.equal(ui.by('group-add-nomatch').textContent, 'No one matches "zzz"');
    ui.type('group-add-filter', '');
    assert.equal(ui.by('group-add-nomatch').hidden, true);
    ui.click(ui.rows().find((r) => r.line === 'In your contacts').node);
    assert.equal(ui.dialog.dataset.selected, '1');
    ui.click(ui.by('group-add-chips').children[0].children[2]);
    assert.deepEqual([ui.dialog.dataset.selected, ui.by('group-add-hint').hidden], ['0', false], 'Remove unticks and the hint returns');
    assert.equal(ui.rows().filter((r) => r.checked === 'true' && r.disabled === 'false').length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-33.8 (UI): Add members marks the avatar of a person who allows screenshots on both tabs and on the selected chip, and nobody else', async () => {
  const { x, ui } = await opened();
  try {
    x.dialog.shots = { allowsShots: () => new Set([dora]) };
    await openDialog(ui);
    const dots = (tile) => tile.children.filter((c) => c.getAttribute('data-shots-dot') !== null).length;
    const marked = () => ui.rows().map((r) => [r.name, r.node.children[0].dataset.shots, dots(r.node.children[0])]);
    assert.deepEqual(marked(), [['Alice Liddell', 'false', 0], ['Dora Vance', 'true', 1]], 'Recent chats: only Dora wears the dot');
    const doraRow = ui.row('Dora Vance');
    assert.equal(doraRow.node.getAttribute('aria-label'), 'Dora Vance, Messaged a while ago, allows screenshots', 'the row says it');
    assert.equal(ui.row('Alice Liddell').node.getAttribute('aria-label'), null, 'an unmarked row keeps its content name');
    ui.click(doraRow.node);
    const chipTile = ui.by('group-add-chips').children[0].children[0];
    assert.deepEqual([chipTile.className, chipTile.dataset.shots, dots(chipTile)], ['group-add-chip-tile', 'true', 1], 'the selected chip wears it too');
    assert.deepEqual([chipTile.getAttribute('aria-label'), ui.by('group-add-chips').children[0].children[1].getAttribute('aria-hidden')], ['Dora Vance', 'true'], 'the chip names Dora once');
    ui.click('group-add-tab-contacts');
    for (const r of ui.rows()) assert.equal(r.node.children[0].dataset.shots, String(r.name === 'Dora Vance'), `Contacts: ${r.name}`);
    assert.ok(ui.rows().some((r) => r.name === 'Dora Vance'), 'Dora is listed on Contacts');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 (UI): Cancel, Close and Escape send nothing, clear the selection and return focus to Add members; an untrusted Confirm only closes', async () => {
  const { x, ui } = await opened();
  try {
    const before = x.group(bookClub), net = x.f.h.requests.length;
    const attempts = [['Cancel', () => ui.click('group-add-cancel')], ['Close', () => ui.click('group-add-close')], ['Escape', () => ui.key('group-add-filter', 'Escape')],
      ['untrusted Confirm', () => ui.click('group-add-confirm', { untrusted: true })]];
    for (const [name, leave] of attempts) {
      await openDialog(ui);
      assert.equal(ui.state(), 'open', name);
      ui.click(ui.row('Alice Liddell').node);
      assert.equal(ui.dialog.dataset.selected, '1', name);
      leave();
      assert.deepEqual([ui.state(), ui.dialog.hidden, ui.focused() === ui.addButton()], ['closed', true, true], `${name}: closed, focus back on Add members`);
      await ui.idle(name);
    }
    assert.equal(ui.used('groups.addMembers').length, 0, 'nothing was ever sent');
    await openDialog(ui);
    assert.deepEqual([ui.dialog.dataset.selected, ui.by('group-add-count').textContent], ['0', '0'], 'the selection never leaks into the next open');
    ui.click('group-add-cancel');
    assert.deepEqual(x.group(bookClub), before, 'the stored roster is unchanged');
    assert.deepEqual([x.relay.used('PATCH').length, noticeRows(x).length], [0, 0]);
    assert.equal(x.f.h.requests.length, net, 'no network call from Cancel / Close / Escape');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 (UI): focus is trapped inside the dialog and Escape works from any control', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    assert.equal(ui.focused(), ui.by('group-add-filter'), 'focus moves into the dialog');
    ui.click(ui.row('Alice Liddell').node);
    const order = [];
    for (let i = 0; i < 40; i++) {
      const before = ui.focused(); ui.key(ui.dialog, 'Tab'); order.push(ui.focused());
      if (ui.focused() === before) break;
    }
    const names = order.map((n) => n.id || n.dataset.ref || n.className);
    assert.ok(names.includes('group-add-confirm') && names.includes('group-add-close') && names.includes('group-add-filter'), 'every control is reachable');
    for (const n of order) assert.ok(ui.dialog.contains(n), 'focus never leaves the dialog');
    ui.key(ui.dialog, 'Tab', { shiftKey: true });
    assert.ok(ui.dialog.contains(ui.focused()));
    ui.key(ui.by('group-add-confirm'), 'Escape');
    assert.equal(ui.state(), 'closed');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 (UI) failures: offline, forbidden and stale are said once and SHOWN in #group-add-note, the picks stay, nothing is added', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    ui.click(ui.row('Alice Liddell').node);
    x.relay.mode.patch = 'lost';
    ui.click('group-add-confirm'); await ui.idle('offline'); await x.settled('offline');
    const note = ui.by('group-add-note');
    assert.deepEqual([ui.dialog.dataset.answer, note.hidden, note.textContent, note.dataset.warn], ['offline', false, 'Could not add people. Check your connection and try again.', 'true']);
    assert.deepEqual([ui.state(), ui.dialog.dataset.selected, ui.by('group-add-confirm').disabled], ['open', '1', false], 'the pick stays and Confirm is available again');
    assert.equal(x.group(bookClub).members.some((m) => m.aci === alice), false);
    // The relay revoked adding without this computer knowing: a 403 says so.
    x.relay.mode.patch = 'forbidden';
    ui.click('group-add-confirm'); await ui.idle('forbidden'); await x.settled('forbidden');
    assert.deepEqual([ui.dialog.dataset.answer, note.textContent], ['forbidden', notAllowed]);
    assert.ok(ui.said.includes(notAllowed));
    // Someone changed the group first: the people are re-read and the failure says so.
    x.relay.mode.patch = 'ok';
    x.relay.groups.get(bookClub).revision += 1;
    ui.click('group-add-confirm'); await ui.idle('stale'); await x.settled('stale');
    assert.deepEqual([ui.dialog.dataset.answer, note.textContent], ['stale', 'Someone changed this group first. The latest members are shown; try again.']);
    assert.equal(ui.used('groups.addCandidates').length, 2, 'the people were read again after a stale answer');
    assert.equal(ui.used('groups.addMembers').length, 3);
    assert.equal(noticeRows(x).length, 0, 'no failure writes a row');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2 (UI): Add members is hidden without add permission (loading, failed, a member under admins-only, a non-group chat); a hidden or untrusted click opens nothing', async () => {
  // Admin: shown (the first test); a member while addMembers is `members`: shown too.
  const member = await opened({ role: 'member' });
  try {
    assert.equal(member.ui.addButton().hidden, false, 'a member at level members');
    assert.equal(member.ui.by('group-members').dataset.add, 'true');
    member.ui.click(member.ui.addButton(), { untrusted: true }); await member.ui.idle('untrusted');
    assert.deepEqual([member.ui.state(), member.ui.used('groups.addCandidates').length], ['closed', 0], 'a script-made click opens nothing');
    await setStored(member.x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    member.ui.tick(); await member.ui.idle('poll');
    assert.deepEqual([member.ui.addButton().hidden, member.ui.by('group-members').dataset.add], [true, 'false'], 'a member under admins-only');
    member.ui.click(member.ui.addButton()); await member.ui.idle('hidden click');
    assert.deepEqual([member.ui.state(), member.ui.used('groups.addCandidates').length], ['closed', 0], 'a click on the hidden button opens nothing');
  } finally { await member.x.cleanup(); }
  const x = await groupsFixture();
  try {
    // Loading: the button is hidden until the first roster answer; failed: the read was refused.
    const held = { ...x.handlers, 'groups.members': () => { throw new Error('relay down'); } };
    const ui = await loadAddUi(held);
    const ref = await x.ref(GROUP);
    ui.setRows([{ ref, title: GROUP, kind: 'group' }]); ui.open(GROUP);
    assert.deepEqual([ui.by('group-members').dataset.state, ui.addButton().hidden], ['loading', true], 'loading: hidden');
    await ui.idle('failed read');
    assert.deepEqual([ui.by('group-members').dataset.state, ui.addButton().hidden], ['failed', true], 'failed: hidden');
    // A direct chat selected: no group region at all.
    const direct = await loadAddUi(x.handlers);
    direct.setRows([{ ref: await x.ref('Alice Liddell'), title: 'Alice Liddell', kind: 'direct' }]); direct.open('Alice Liddell'); await direct.idle('direct');
    assert.deepEqual([direct.by('group-members').hidden, direct.addButton().hidden], [true, true], 'a direct chat');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2 (UI): a revocation while the dialog is open closes it, says so and a later Confirm sends no groups.addMembers; so does a switch to another chat', async () => {
  const { x, ui } = await opened({ role: 'member' });
  try {
    await openDialog(ui);
    ui.click(ui.row('Alice Liddell').node);
    assert.equal(ui.dialog.dataset.selected, '1');
    // Another admin (or this account's demotion) changes who may add; the page's roster poll learns it.
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    ui.tick(); await ui.idle('poll');
    assert.deepEqual([ui.state(), ui.dialog.hidden, ui.dialog.dataset.answer], ['closed', true, 'forbidden'], 'closed by the poll');
    assert.ok(ui.said.includes(notAllowed), 'and said');
    // Review round 1: SHOWN outside the hidden dialog, and focus lands on a visible, stable target (the add button is hidden now).
    assert.deepEqual([ui.by('group-members-note').hidden, ui.by('group-members-note').textContent], [false, notAllowed], 'shown in the members note');
    assert.equal(ui.focused(), ui.by('group-members-title'), 'focus on the Members heading, not dropped');
    ui.click('group-add-confirm'); await ui.idle('late confirm');
    assert.equal(ui.used('groups.addMembers').length, 0, 'a Confirm after the revocation sends nothing');
    assert.equal(x.relay.used('PATCH').length, 0);
    // Permission back: open again, then the chat selection moves to another group row: the dialog closes without a word.
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'members' } }));
    ui.tick(); await ui.idle('poll back');
    await openDialog(ui);
    assert.equal(ui.state(), 'open');
    ui.setRows([{ ref: 'e'.repeat(32), title: 'Other', kind: 'group' }]); ui.open('Other'); await ui.idle('switched');
    assert.equal(ui.state(), 'closed');
    assert.equal(ui.said.filter((s) => s === notAllowed).length, 1, 'no second revocation message for a switch');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2 (UI): an answer saying allowed false closes the dialog with the not-allowed message and shows no names', async () => {
  const { x, ui } = await opened({ role: 'member' });
  try {
    // The stored permission changed before the page's poll noticed: the dialog's own read says allowed false.
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    assert.equal((await candidates(x, await x.ref(GROUP))).allowed, false);
    await openDialog(ui);
    assert.deepEqual([ui.state(), ui.dialog.dataset.answer, ui.rows().length], ['closed', 'forbidden', 0]);
    assert.ok(ui.said.includes(notAllowed));
    assert.deepEqual([ui.by('group-members-note').hidden, ui.by('group-members-note').textContent], [false, notAllowed], 'shown, not only said');
    assert.ok([ui.addButton(), ui.by('group-members-title')].includes(ui.focused()), 'focus on a visible target');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 control: with no pending member the subtitle still reads "Book club · 2 members"', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    assert.equal(ui.by('group-add-subtitle').textContent, 'Book club · 2 members');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 N3: the subtitle counts members as groups.info does, a pending member excluded', async () => {
  const { x, ui } = await opened({ pending: true });
  try {
    assert.equal(ui.by('group-members-list').children.length, 3, 'the roster lists the pending member too');
    await openDialog(ui);
    const info = await x.call('groups.info', { ref: await x.ref(GROUP) });
    assert.equal(info.membersLabel, '2 members', 'groups.info does not count the pending member');
    assert.equal(ui.by('group-add-subtitle').textContent, `${GROUP} · ${info.membersLabel}`, 'the subtitle agrees with groups.info');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 N4: the tablist follows the ARIA tabs pattern: roving tabindex, arrows wrap, Home / End, the selection persists, Tab skips the unselected tab', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    const recent = ui.by('group-add-tab-recent'), contacts = ui.by('group-add-tab-contacts');
    const tabindex = () => [recent.getAttribute('tabindex'), contacts.getAttribute('tabindex')];
    assert.deepEqual(tabindex(), ['0', '-1'], 'only the selected tab is in the Tab order');
    ui.click(ui.row('Alice Liddell').node);
    const first = ui.key(recent, 'ArrowRight');
    assert.deepEqual([ui.dialog.dataset.tab, contacts.getAttribute('aria-selected'), recent.getAttribute('aria-selected'), ui.focused() === contacts, tabindex()], ['contacts', 'true', 'false', true, ['-1', '0']]);
    assert.equal(first.defaultPrevented, true, 'a handled key is prevented');
    assert.equal(ui.row('Alice Liddell', 'In your contacts').checked, 'true', 'the pick survived');
    ui.key(contacts, 'ArrowRight');
    assert.deepEqual([ui.dialog.dataset.tab, ui.focused() === recent, tabindex()], ['recent', true, ['0', '-1']], 'wraps to the first tab');
    ui.key(recent, 'ArrowLeft');
    assert.deepEqual([ui.dialog.dataset.tab, ui.focused() === contacts], ['contacts', true], 'wraps backwards');
    assert.equal(ui.key(contacts, 'Home').defaultPrevented, true);
    assert.deepEqual([ui.dialog.dataset.tab, ui.focused() === recent], ['recent', true], 'Home');
    assert.equal(ui.key(recent, 'End').defaultPrevented, true);
    assert.deepEqual([ui.dialog.dataset.tab, ui.focused() === contacts, tabindex()], ['contacts', true, ['-1', '0']], 'End');
    assert.equal(ui.key(contacts, 'ArrowDown').defaultPrevented, false);
    assert.equal(ui.dialog.dataset.tab, 'contacts', 'other keys leave the tab alone');
    // Tab never lands on the unselected tab.
    ui.key(contacts, 'Home');
    assert.deepEqual(tabindex(), ['0', '-1']);
    ui.by('group-add-filter').focus();
    const visited = new Set();
    for (let i = 0; i < 40; i++) { ui.key(ui.dialog, 'Tab'); visited.add(ui.focused()); }
    assert.ok(visited.has(recent) && !visited.has(contacts), 'Tab reaches the selected tab and skips the other');
    for (const id of ['group-add-close', 'group-add-confirm', 'group-add-filter']) assert.ok(visited.has(ui.by(id)), `${id} stays reachable`);
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 N6: the dialog\'s accessible name names the group ("Add members to <group>") with no aria-labelledby left to override it, on every open', async () => {
  const { x, ui } = await opened();
  try {
    await openDialog(ui);
    assert.deepEqual([ui.dialog.getAttribute('aria-label'), ui.dialog.getAttribute('aria-labelledby')], [`Add members to ${GROUP}`, null]);
    ui.click('group-add-cancel');
    await openDialog(ui);
    assert.deepEqual([ui.dialog.getAttribute('aria-label'), ui.dialog.getAttribute('aria-labelledby')], [`Add members to ${GROUP}`, null], 'a reopen keeps it');
  } finally { await x.cleanup(); }
});

test('the shipped markup, script order and styles: the dialog is an aria-modal dialog with a tablist, group rows and live-free note; the CSP is unchanged', async () => {
  const html = await read('src/renderer/index.html'), css = await read('src/renderer/groups.css');
  assert.match(html, /<section id="group-add-dialog" class="group-add-dialog" role="dialog" aria-modal="true" aria-labelledby="group-add-title" data-state="closed" hidden>/);
  assert.match(html, /<div class="group-add-tabs" role="tablist" aria-label="Where to pick people from">/);
  assert.match(html, /<div id="group-add-list" class="group-people group-add-list" role="group" aria-label="People">/);
  assert.match(html, /<button id="group-add" class="group-add" type="button" aria-haspopup="dialog" aria-controls="group-add-dialog" hidden>/);
  assert.match(html, /<p id="group-add-note" class="group-note group-add-note" hidden><\/p>/, 'a non-live failure line');
  assert.doesNotMatch(html, /id="group-add-note"[^>]*aria-live/);
  assert.match(html, /<script src="\.\/groups-members\.js" defer><\/script><script src="\.\/groups-add\.js" defer><\/script>(<script src="\.\/group-invite\.js" defer><\/script>)?(<script src="\.\/call\.js" defer><\/script>)?(<script src="\.\/call-settings\.js" defer><\/script>)?(<script src="\.\/screenshot-lock\.js" defer><\/script>)?(<script src="\.\/view-once\.js" defer><\/script>)?(<script src="\.\/app-lock\.js" defer><\/script>)?<\/body>/, 'loaded after groups-members.js, deferred, from self (MSGR-15.5-DESKTOP\'s group-invite.js, then MSGR-15.9-DESKTOP\'s call.js, and MSGR-16.2-DESKTOP\'s app-lock.js last, may follow)');
  assert.match(html, /http-equiv="Content-Security-Policy"[^>]*script-src 'self'/);
  assert.doesNotMatch(html.slice(html.indexOf('<script src="./groups-add.js"')), /<script src="https?:/);
  for (const rule of ['.group-add[hidden]', '.group-add-dialog[hidden]', '.group-add-person[aria-disabled="true"]']) assert.ok(css.includes(rule), rule);
  // Review round 1: a member's row (checked AND disabled) never takes the picked background; the selector outranks .group-person[aria-checked="true"].
  assert.match(css, /\.group-person\.group-add-person\[aria-disabled="true"\] \{ background: transparent; \}/);
  assert.match(css, /\.group-add-tab\[aria-selected="true"\] \{ background: var\(--color-raised\)/);
});
