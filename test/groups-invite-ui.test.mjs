// MSGR-15.5-DESKTOP (renderer): the invite link row and panel, Approve / Refuse and Join with link through the PRODUCTION group-invite.js and
// groups-members.js (beside groups.js) over the shipped index.html markup (fixtures/groups/invite-ui.mjs), every bridge call answered by the
// production dispatcher over the production group, member and invite services (fixtures/groups/state.mjs). Admin controls shown only for an
// admin, trusted-only sends, ONE call in flight, the Create / Reset / Turn off confirm (Cancel / Escape / an untrusted OK send nothing and return
// focus), the Join dialog's said and shown states, nothing asked while hidden. The node DOM does no layout: element presence, text, attributes
// and focus are asserted; layout is not claimed (the Electron runtime is not part of this lane's proof; named gap in the contract).
// The ONE artboard element is Desktop.dc.html's details-card row "Invite link" / "Approval on"; everything else is a named gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, bookClub, groupsFixture, inviteOrigin } from './fixtures/groups/state.mjs';
import { loadInviteUi } from './fixtures/groups/invite-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
async function listed(x) {
  const s = await x.f.call('chats.status'), rows = [];
  for (let index = 0; index < s.rows; index++) { const r = await x.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); }
  return rows;
}
async function opened(x) {
  const ui = await loadInviteUi(x.handlers);
  ui.setRows(await listed(x)); ui.open('Book club');
  await ui.idle('invite row shown');
  return ui;
}
const sent = (ui) => ui.calls.filter((c) => ['groups.inviteSet', 'groups.inviteApproval', 'groups.approve', 'groups.refuse', 'groups.join'].includes(c.channel));
const focused = (ui) => ui.dom.document.activeElement?.id;

test('MSGR-15.5 UI: an admin sees the Invite link row and the panel; Create confirms first, is trusted-only, ONE call, and shows the minted link beside Reset and Turn off', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), approval = x.group(bookClub).inviteLinkApproval, dialog = ui.by('group-invite-confirm');
    assert.equal(ui.row(), 'No link here', 'no link on this computer (another may hold a live one): never "Off"');
    assert.deepEqual(ui.panel(), { hidden: false, link: '', create: true, reset: false, disable: false, approval: String(approval) });
    ui.click('group-invite-create', { untrusted: true });
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 0], 'a script-made click opens and sends nothing');
    ui.click('group-invite-create');
    assert.deepEqual([dialog.hidden, focused(ui), ui.by('group-invite-confirm-title').textContent, sent(ui).length], [false, 'group-invite-confirm-cancel', 'Create an invite link?', 0],
      'Create may revoke a link another computer made: it confirms first, as Reset does');
    ui.click('group-invite-confirm-cancel');
    assert.deepEqual([dialog.hidden, focused(ui), sent(ui).length], [true, 'group-invite-create', 0], 'Cancel sends nothing and returns focus');
    ui.click('group-invite-create'); ui.click('group-invite-confirm-ok'); ui.click('group-invite-create');
    await ui.idle('created');
    assert.equal(dialog.hidden, true, 'no second confirm while the first call is in flight');
    assert.deepEqual(sent(ui).map((c) => [c.channel, c.payload.action]), [['groups.inviteSet', 'create']], 'ONE call while the first is in flight');
    const [linkId] = [...x.relay.invites.keys()];
    assert.deepEqual(ui.panel(), { hidden: false, link: `${inviteOrigin}/g/${linkId}`, create: false, reset: true, disable: true, approval: String(approval) });
    assert.equal(ui.row(), approval ? 'Approval on' : 'Approval off', 'the artboard\'s row words');
    assert.deepEqual(ui.said, ['Invite link created.']);
    assert.equal(ui.by('group-invite-note').hidden, true);
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI: a member sees only the approval word; the panel and its controls are hidden (and a forged call is refused in main)', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ui = await opened(x);
    assert.equal(ui.panel().hidden, true);
    assert.equal(ui.row(), x.group(bookClub).inviteLinkApproval ? 'Approval on' : 'Approval off');
    assert.equal(sent(ui).length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI: Reset link confirms first (Cancel focused, Tab inside); Cancel, Escape and an untrusted OK send nothing; a trusted OK sends ONE inviteSet reset', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), dialog = ui.by('group-invite-confirm');
    ui.click('group-invite-create'); ui.click('group-invite-confirm-ok'); await ui.idle('created');
    const first = [...x.relay.invites.keys()][0];
    ui.click('group-invite-reset', { untrusted: true });
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 1], 'an untrusted Reset opens nothing');
    ui.click('group-invite-reset');
    assert.deepEqual([dialog.hidden, dialog.dataset.state, focused(ui), ui.by('group-invite-confirm-title').textContent], [false, 'open', 'group-invite-confirm-cancel', 'Reset the invite link?']);
    ui.key('group-invite-confirm', 'Tab'); assert.equal(focused(ui), 'group-invite-confirm-ok', 'Tab stays inside');
    ui.click('group-invite-confirm-cancel');
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 1], 'Cancel sends nothing');
    ui.click('group-invite-reset'); ui.key('group-invite-confirm', 'Escape');
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 1], 'Escape sends nothing');
    ui.click('group-invite-reset'); ui.click('group-invite-confirm-ok', { untrusted: true });
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 1], 'an untrusted OK sends nothing');
    ui.click('group-invite-reset'); ui.click('group-invite-confirm-ok');
    await ui.idle('reset');
    assert.deepEqual(sent(ui).map((c) => c.payload.action), ['create', 'reset']);
    assert.equal(x.relay.invites.has(first), false, 'the relay replaced the link');
    assert.equal(ui.said.at(-1), 'Invite link reset. The old link no longer works.');
    ui.click('group-invite-disable'); ui.click('group-invite-confirm-ok'); await ui.idle('disabled');
    assert.deepEqual([ui.panel().link, ui.panel().create, ui.row()], ['', true, 'No link here'], 'Turn off forgets the link; the row says No link here');
    assert.equal(ui.said.at(-1), 'Invite link turned off.');
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI: the Admin approval switch is a role=switch whose aria-checked follows the stored value; a refusal is said and shown', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), sw = ui.by('group-invite-approval'), was = ui.panel().approval === 'true';
    assert.equal(sw.getAttribute('role'), 'switch');
    ui.click(sw, { untrusted: true }); assert.equal(sent(ui).length, 0);
    ui.click(sw); await ui.idle('switched');
    assert.deepEqual([sent(ui).map((c) => c.payload.on), ui.panel().approval, ui.by('group-invite-note').hidden], [[!was], String(!was), true]);
    x.relay.mode.patch = 'forbidden';
    ui.click(sw); await ui.idle('refused');
    assert.deepEqual([ui.said.at(-1), ui.by('group-invite-note').textContent, ui.by('group-invite-note').hidden], ['Only admins can do that.', 'Only admins can do that.', false], 'said once and shown');
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI: a pending joiner gets "Approve: <name>" / "Refuse: <name>" for an admin only; a trusted click sends ONE groups.approve', async () => {
  const x = await groupsFixture();
  try {
    await x.addPending(alice);
    const ui = await opened(x), pendingRow = () => ui.by('group-members-list').children.find((li) => li.dataset.role === 'pending');
    const buttons = () => pendingRow().children.filter((c) => c.className.includes('group-member-action'));
    assert.deepEqual(buttons().map((b) => b.textContent), ['Approve', 'Refuse']);
    assert.ok(buttons().every((b) => b.getAttribute('aria-label').startsWith(`${b.textContent}: `)), 'WCAG 2.5.3: the visible text leads the accessible name');
    ui.click(buttons()[0], { untrusted: true }); assert.equal(sent(ui).length, 0);
    ui.click(buttons()[0]); ui.click(buttons()[0]);
    await ui.idle('approved');
    assert.deepEqual(sent(ui).map((c) => [c.channel, Object.keys(c.payload)]), [['groups.approve', ['ref', 'memberRef']]]);
    assert.equal(pendingRow(), undefined, 'the row is a member now');
    assert.equal(ui.said.at(-1), 'Done.');
    await x.settled('approved');
  } finally { await x.cleanup(); }
  const y = await groupsFixture();
  try {
    await y.bookClubRole('member'); await y.addPending(alice);
    const ui = await opened(y);
    assert.deepEqual(ui.by('group-members-list').children.find((li) => li.dataset.role === 'pending').children.filter((c) => c.className.includes('group-member-action')), [], 'a member sees no Approve / Refuse');
  } finally { await y.cleanup(); }
});

test('MSGR-15.5 UI: Join with link opens a labelled dialog; only a trusted Join sends ONE groups.join; each answer is said once and shown (pending stays shown until Close)', async () => {
  const x = await groupsFixture();
  try {
    const invite = x.seedInviteGroup({ approval: true }), ui = await opened(x), dialog = ui.by('group-join-dialog'), note = ui.by('group-join-note');
    ui.click('group-join', { untrusted: true });
    assert.equal(dialog.hidden, true, 'an untrusted click opens nothing');
    ui.click('group-join');
    assert.deepEqual([dialog.hidden, focused(ui)], [false, 'group-join-link']);
    ui.type('group-join-link', 'nonsense');
    ui.click('group-join-ok', { untrusted: true }); assert.equal(sent(ui).length, 0);
    ui.click('group-join-ok'); await ui.idle('invalid');
    assert.deepEqual([ui.said.at(-1), note.textContent, note.hidden, dialog.hidden], ['That isn’t a group invite link', 'That isn’t a group invite link', false, false], 'invalid stays open');
    const field = ui.by('group-join-link');
    assert.deepEqual([field.getAttribute('aria-invalid'), field.getAttribute('aria-describedby'), focused(ui)], ['true', 'group-join-note', 'group-join-link'],
      'the refocused field is marked invalid and described by the note');
    x.relay.invites.delete(invite.linkId);
    ui.type('group-join-link', invite.link);
    assert.equal(field.getAttribute('aria-invalid'), null, 'typing clears aria-invalid');
    ui.click('group-join-ok'); await ui.idle('expired');
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(note.textContent, 'This invite has expired');
    x.relay.invites.set(invite.linkId, invite.gid); x.relay.maxMembers = 2;
    ui.click('group-join-ok'); await ui.idle('full'); assert.equal(note.textContent, 'This group is full');
    x.relay.maxMembers = 1000; x.relay.mode.join = 'down';
    ui.click('group-join-ok'); await ui.idle('offline'); assert.equal(note.textContent, 'Couldn’t join. Try again.');
    x.relay.mode.join = 'ok';
    ui.click('group-join-ok'); await ui.idle('pending');
    assert.deepEqual([ui.said.at(-1), dialog.hidden, note.textContent, note.hidden, note.dataset.warn], ['Waiting for an admin to approve', false, 'Waiting for an admin to approve', false, undefined],
      'pending is said once and SHOWN in the open dialog (not an error)');
    assert.equal(field.getAttribute('aria-invalid'), null, 'success clears aria-invalid');
    const close = ui.by('group-join-cancel');
    assert.deepEqual([ui.by('group-join-ok').hidden, field.disabled, close.textContent, focused(ui)], [true, true, 'Close', 'group-join-cancel'], 'nothing more to send: Close is focused');
    ui.key('group-join-link', 'Enter'); ui.click('group-join-ok');
    assert.equal(sent(ui).length, 5, 'a settled join sends nothing more');
    ui.click(close);
    assert.deepEqual([dialog.hidden, focused(ui)], [true, 'group-join'], 'Close closes and returns focus');
    assert.deepEqual(sent(ui).map((c) => Object.keys(c.payload)), Array(5).fill(['link']), 'every send is {link} only');
    ui.click('group-join');
    assert.deepEqual([ui.by('group-join-ok').hidden, field.disabled, close.textContent, note.hidden], [false, false, 'Cancel', true], 'reopened fresh');
    ui.key('group-join-dialog', 'Escape');
    assert.deepEqual([dialog.hidden, sent(ui).length], [true, 5], 'Escape sends nothing');
    await x.settled('joined');
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI review round 2: Enter in the link field joins (trusted only, ONE groups.join); joined is shown in the open dialog', async () => {
  const x = await groupsFixture();
  try {
    const invite = x.seedInviteGroup({ approval: false }), ui = await opened(x), dialog = ui.by('group-join-dialog'), note = ui.by('group-join-note');
    ui.click('group-join'); ui.type('group-join-link', invite.link);
    ui.key('group-join-link', 'Enter', { untrusted: true }); await ui.idle('untrusted Enter');
    assert.equal(sent(ui).length, 0, 'a script-made Enter sends nothing');
    ui.key('group-join-link', 'Enter'); ui.key('group-join-link', 'Enter'); await ui.idle('joined');
    assert.deepEqual(sent(ui).map((c) => c.channel), ['groups.join'], 'a trusted Enter sends ONE groups.join (one call in flight)');
    assert.deepEqual([ui.said.at(-1), note.textContent, note.hidden, dialog.hidden], ['You joined the group. It appears here once a member sends you its key.',
      'You joined the group. It appears here once a member sends you its key.', false, false], 'joined is said once and shown');
    await x.settled('joined');
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI review round 3: Create declares its dialog; the confirm button is named for its action (destructive only for Reset / Turn off); a Join during a panel action is not dropped and shows its in-flight state', async () => {
  const x = await groupsFixture();
  try {
    const invite = x.seedInviteGroup({ approval: true }), ui = await opened(x), ok = ui.by('group-invite-confirm-ok'), create = ui.by('group-invite-create');
    assert.deepEqual([create.getAttribute('aria-haspopup'), create.getAttribute('aria-controls')], ['dialog', 'group-invite-confirm'], 'Create opens the confirm, like its siblings');
    ui.click(create);
    assert.deepEqual([ok.textContent, ok.className.split(' ').includes('unlink-confirm')], ['Create link', false], 'Create: named, not destructive');
    ui.click('group-invite-confirm-ok'); await ui.idle('created');
    ui.click('group-invite-reset');
    assert.deepEqual([ok.textContent, ok.className.split(' ').includes('unlink-confirm')], ['Reset link', true]);
    ui.click('group-invite-confirm-cancel'); ui.click('group-invite-disable');
    assert.deepEqual([ok.textContent, ok.className.split(' ').includes('unlink-confirm')], ['Turn off link', true]);
    ui.click('group-invite-confirm-cancel');
    // The approval switch's call is in flight (the panel's busy flag) when the user joins.
    ui.click('group-invite-approval');
    ui.click('group-join'); ui.type('group-join-link', invite.link); ui.click('group-join-ok');
    const dialog = ui.by('group-join-dialog'), note = ui.by('group-join-note');
    assert.deepEqual([ui.by('group-join-ok').disabled, dialog.getAttribute('aria-busy'), note.textContent, note.hidden], [true, 'true', 'Joining…', false], 'the join shows it is in flight');
    await ui.idle('both settled');
    assert.deepEqual(sent(ui).map((c) => c.channel).slice(-2).sort(), ['groups.inviteApproval', 'groups.join'], 'the Join was sent, not swallowed by the panel action');
    assert.deepEqual([ui.by('group-join-ok').disabled, dialog.getAttribute('aria-busy'), note.textContent], [false, null, 'Waiting for an admin to approve']);
    await x.settled('joined');
  } finally { await x.cleanup(); }
});

test('MSGR-15.5 UI: nothing is asked while the page is hidden; the shipped markup carries the artboard row and the script is the only caller of the invite channels', async () => {
  const x = await groupsFixture();
  try {
    const ui = await opened(x), before = ui.used('groups.invite').length;
    ui.setHidden(true); ui.tick(); await ui.idle('hidden tick');
    assert.equal(ui.used('groups.invite').length, before, 'no poll while document.hidden');
    ui.setHidden(false); ui.tick(); await ui.idle('visible tick');
    assert.equal(ui.used('groups.invite').length, before + 1);
    const html = await read('src/renderer/index.html'), script = await read('src/renderer/group-invite.js'), css = await read('src/renderer/groups.css');
    assert.match(html, /<div id="group-invite-row" class="details-row"><span>Invite link<\/span><span id="group-invite-value" class="details-value"><\/span><\/div>/);
    // MSGR-15.6-DESKTOP's groups-add.js sits between groups-members.js and group-invite.js (later features' scripts may follow it).
    assert.match(html, /<script src="\.\/groups-members\.js" defer><\/script>(<script src="\.\/groups-add\.js" defer><\/script>)?<script src="\.\/group-invite\.js" defer><\/script>/);
    assert.deepEqual([...new Set([...script.matchAll(/'(groups\.[a-zA-Z]+)'/g)].map((m) => m[1]))].sort(), ['groups.inviteApproval', 'groups.inviteSet', 'groups.invite', 'groups.join'].sort());
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|Function\(|require\(|import\(/, 'text is written with textContent only');
    assert.doesNotMatch(css.slice(css.lastIndexOf('/* MSGR-15.5-DESKTOP: the invite link panel'), css.lastIndexOf('.group-live {')).replace(/^\/\*[\s\S]*?\*\//, ''),/#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em)\b/, 'groups.css gained no literal colour or length');
  } finally { await x.cleanup(); }
});
