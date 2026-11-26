// MSGR-15.18-DESKTOP AC3: the display-name fallback and the decrypted pictures, table-driven, in the chat list, the header, the
// details and a group's members. The production renderer scripts (ui.js, chats.js, profile.js) run verbatim over the DOM fake
// (fixtures/chats/chats-ui.mjs) and every bridge call goes through the production dispatcher to the production main-process
// services of fixtures/profile/harness.mjs (real encrypted store, the phone's snapshot applied over the production sync path,
// the profile service resolving the snapshot's keys against the fake relay, the avatar decoded by the media worker's own code).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatRef } from '../dist/main/chats.js';
import { readApplied } from '../dist/main/sync.js';
import { profileBoundary } from '../dist/main/profile-boundary.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { avatarJpeg, profileFixture, publishedProfile } from './fixtures/profile/harness.mjs';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { loadSyncUi } from './fixtures/sync/sync-ui.mjs';

const aci = (d) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const key = (b) => Buffer.alloc(32, b);
/**
 * THE table: profile > username > phone-synced label, including every single-value case and conflicting values. The closed
 * snapshot provides only a conversation title for the last source; no contact-name field or discovery endpoint is invented.
 */
const table = Object.freeze([
  { who: 'pat', aci: aci('5'), profile: 'Pat Profile', title: null, username: null, avatar: true, expect: 'Pat Profile' },
  { who: 'tia', aci: aci('6'), profile: null, title: 'Tia Title', username: 'tia.12', avatar: false, expect: 'tia.12' },
  { who: 'uma', aci: aci('7'), profile: null, title: null, username: 'uma.13', avatar: false, expect: 'uma.13' },
  { who: 'vic', aci: aci('8'), profile: 'Vic Profile', title: 'Vic Title', username: 'vic.14', avatar: false, expect: 'Vic Profile' },
  { who: 'nil', aci: aci('9'), profile: null, title: null, username: null, avatar: false, expect: 'Unknown' },
  // Only a contact name (the phone-synced title): no profile key, no username.
  { who: 'wes', aci: aci('a'), profile: null, title: 'Wes Contact', username: null, avatar: false, expect: 'Wes Contact' },
  { who: 'yan', aci: aci('b'), profile: null, title: 'Yan Pending', username: null, avatar: false, expect: 'Yan Pending', requestState: 'pending' },
  { who: 'zoe', aci: aci('c'), profile: null, title: 'Zoe Removed', username: null, avatar: false, expect: 'Zoe Removed', removed: true },
]);
const visible = table.filter((p) => p.requestState !== 'pending' && !p.removed);
const GROUP = 'Profiles club', groupId = '66666666-6666-4666-8666-666666666666';

/** The phone names every person in the group, with accepted, pending and locally removed direct chats; keys for the profiled. */
async function tableFixture() {
  const f = await profileFixture(), state = JSON.parse(vector.snapshot), own = f.h.ctx.aci;
  for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = own;
  for (const p of table) {
    state.contacts.push({ aci: p.aci, numberHashes: [], ...(p.profile ? { profileKey: key(p.aci.charCodeAt(0)).toString('base64') } : {}), ...(p.username ? { username: p.username } : {}) });
    state.conversations.push({ blocked: false, id: `conv-${p.who}`, kind: 'direct', pinned: false, recipientAci: p.aci, requestState: p.requestState ?? 'accepted', timerSeconds: 0, ...(p.title ? { title: p.title } : {}) });
    if (p.profile) f.published.set(p.aci, publishedProfile(key(p.aci.charCodeAt(0)), { name: p.profile, about: `${p.who} about`, avatar: p.avatar ? avatarJpeg() : null }));
  }
  state.contacts.sort((a, b) => (a.aci < b.aci ? -1 : 1));
  const base = state.groups[0];
  state.groups.push({ ...base, groupId, name: GROUP, inviteLinkId: undefined, members: [{ aci: own, role: 'admin' },
    ...table.map((p) => ({ aci: p.aci, role: 'member' }))] });
  delete state.groups[state.groups.length - 1].inviteLinkId;
  state.conversations.push({ blocked: false, groupId, id: 'conv-profiles-club', kind: 'group', pinned: false, requestState: 'accepted', timerSeconds: 0, title: GROUP });
  state.conversations.sort((a, b) => (a.id < b.id ? -1 : 1));
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 5 })));
  if (!readApplied(f.h.store()).conversations.some((c) => c.id === 'conv-pat')) throw new Error('fixture: table snapshot not applied');
  await f.settled('snapshot-triggered table profiles resolved');
  for (const p of table.filter((p) => p.removed)) await f.h.chats.removeLocal(`conv-${p.who}`);
  return f;
}
const painted = (avatar) => avatar.children.find((c) => c.className === 'avatar-picture' && c.paints > 0) ?? null;

test('MSGR-15.18 AC3 table: profile name, then username, then the phone-synced label; "Unknown" only with no value, in the chat list, header and details', async () => {
  const f = await tableFixture();
  try {
    const keyed = readApplied(f.h.store()).contacts.filter((c) => c.profileKey).map((c) => `/v1/profile/${c.aci}`).sort();
    assert.ok(keyed.length >= 3, 'the producer vector\'s Alice and the table\'s Pat and Vic carry keys');
    assert.deepEqual(f.profileGets().map((g) => g.path).sort(), keyed, 'only the phone-synced keyed people are fetched, each once');
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.rendered(1);
    await view.until(() => view.rows.dataset.pictures === '1', 'the pictures pass over the rendered rows');
    const titles = view.showRows().rows.map((r) => r.title);
    for (const p of visible) assert.ok(titles.includes(p.expect), `${p.who}: the list shows ${p.expect}`);
    assert.equal(titles.filter((t) => t === 'Unknown').length, 1, 'Unknown only for the person with no value');
    for (const p of visible) {
      const row = view.row(p.expect);
      row.click();
      await view.until(() => view.by('details-members').dataset.state === 'person' && view.by('conversation-name').textContent === p.expect, `${p.who}: header and details`);
      assert.equal(view.by('conversation-name').textContent, p.expect, `${p.who}: the header name`);
      assert.equal(view.by('details-title').textContent, p.expect, `${p.who}: the details name`);
      assert.equal(view.by('details-about').textContent, p.profile ? `${p.who} about` : '', `${p.who}: the details about`);
      view.by('details-members').dataset.state = 'reset';
    }
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 the fallback table also names message and quoted authors, including members with pending or removed direct chats', async () => {
  const f = await tableFixture();
  try {
    const start = f.h.clock.now - 10_000, own = f.h.ctx.aci;
    // Feed the production history writer, then read the production messages.open/list attribution path over the sealed store.
    await f.h.search.recordMessageHistory(table.flatMap((p, index) => {
      const at = start + index * 2, id = `${p.aci}:${at}`;
      return [{ conversationId: 'conv-profiles-club', id, at, outgoing: false, text: `${p.who} original`, expiresAt: null },
        { conversationId: 'conv-profiles-club', id: `${own}:${at + 1}`, at: at + 1, outgoing: true, text: `reply to ${p.who}`, expiresAt: null, quote: id }];
    }));
    let messages = await f.transcript(GROUP);
    for (const p of table) {
      const expected = p.expect === 'Unknown' ? 'Someone' : p.expect;
      const original = messages.find((m) => m.text === `${p.who} original`), reply = messages.find((m) => m.text === `reply to ${p.who}`);
      assert.equal(original.sender, expected, `${p.who}: the sender uses the same member fallback`);
      assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteRef], ['available', expected, original.messageRef], `${p.who}: the quoted author is named`);
      assert.equal(reply.sender, 'You', 'the replying account is distinct from the quoted member');
    }
    // A known profile and label do not authorize attribution after the member becomes a pending invite.
    const before = readApplied(f.h.store()), pat = table[0];
    const snapshot = { v: 1, contacts: before.contacts, conversations: before.conversations, settings: before.settings,
      groups: before.groups.map((g) => g.groupId === groupId ? { ...g, members: g.members.map((m) => m.aci === pat.aci ? { ...m, role: 'pending' } : m) } : g) };
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)), { timestamp: before.applied.timestamp + 1 })));
    await f.settled('pending member snapshot applied');
    messages = await f.transcript(GROUP);
    assert.equal(messages.find((m) => m.text === 'pat original').sender, '', 'a pending invite is not an active author');
    const reply = messages.find((m) => m.text === 'reply to pat');
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText, reply.quoteRef], ['unavailable', '', '', '']);
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 decrypted pictures show in the chat list, header, details and a group\'s members; a protected or hidden page paints none', async () => {
  const f = await tableFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'one row picture (Pat)');
    const pat = view.row('Pat Profile');
    const canvas = painted(pat.children[0]);
    assert.ok(canvas, 'the list row paints the decoded picture (putImageData)');
    assert.ok(canvas.width > 0 && canvas.height > 0 && canvas.bitmap.some((b) => b !== 0), 'a real decoded bitmap, not an empty canvas');
    assert.equal(painted(view.row('uma.13').children[0]), null, 'no picture: the initials stay');
    pat.click();
    await view.until(() => painted(view.by('conversation-avatar')) !== null && painted(view.by('details-avatar')) !== null, 'header + details pictures');
    assert.equal(view.by('details-avatar').hidden, false);
    view.row(GROUP).click();
    await view.until(() => view.by('details-members').dataset.state === 'group' && view.by('details-members-rows').children.length === table.length, 'group members');
    const members = view.by('details-members-rows').children.map((m) => ({ name: m.children[1].textContent, picture: painted(m.children[0]) !== null }));
    assert.deepEqual(members, table.map((p) => ({ name: p.expect, picture: p.avatar })), 'every fallback table row also names a member, Pat with the picture');
    assert.equal(view.row('Yan Pending'), null, 'the label-only pending member has no accepted direct row');
    assert.ok(f.h.chats.pending().some((r) => r.title === 'Yan Pending'), 'that label comes from a real pending phone-synced conversation');
    assert.equal(view.row('Zoe Removed'), null, 'the label-only removed member has no visible direct row');
    const removed = await f.call('profiles.view', { ref: chatRef('conv-zoe'), index: -1 });
    assert.equal(removed.found, false, 'using a synced label as a member fallback does not authorize the removed direct chat');
    // The page hides: every painted canvas is cleared at once (no pixel stays up), whatever the next answer.
    view.setHidden(true);
    assert.equal(painted(pat.children[0]), null, 'hidden: the row picture is gone');
    assert.equal(painted(view.by('conversation-avatar')), null, 'hidden: the header picture is gone');
    // The main process protects (window hidden / screen locked): profiles.view answers `protected` with no pixel.
    f.protection.windowHidden(true);
    const answer = await f.call('profiles.view', { ref: pat.dataset.ref, index: -1 });
    assert.deepEqual([answer.state, answer.width, answer.height, answer.rgba], ['protected', 0, 0, ''], 'protected: no pixel crosses');
    assert.equal(answer.name, 'Pat Profile', 'the name is not media: it still answers');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC5 a phone-synced roster change invalidates cached member indices before the next picture read', async () => {
  const f = await tableFixture();
  try {
    const group = f.h.chats.members().find((m) => m.row.title === GROUP), previous = readApplied(f.h.store()), revision = f.profiles.revision();
    const view = profileBoundary(() => f.profiles, () => f.h.chats, () => f.h.store(), () => f.protection, () => 0)['profiles.view'];
    const before = view({ ref: group.row.ref, index: 0 });
    assert.equal(before.name, 'Pat Profile'); assert.equal(before.state, 'ready');
    // The phone changes the first active member to pending. The clock stays at zero: the old pass has not timed out.
    const state = { v: 1, contacts: previous.contacts, conversations: previous.conversations, settings: previous.settings,
      groups: previous.groups.map((g) => g.groupId !== groupId ? g : { ...g, members: g.members.map((m) => m.aci === table[0].aci ? { ...m, role: 'pending' } : m) }) };
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: previous.applied.timestamp + 1 })));
    const after = view({ ref: group.row.ref, index: 0 });
    assert.equal(after.name, 'tia.12', 'index zero now addresses the current first active member');
    assert.equal(after.members, table.length - 1);
    assert.deepEqual([after.state, after.width, after.height, after.rgba], ['none', 0, 0, ''], 'the old member\'s pixels cannot cross');
    assert.equal(f.profiles.revision(), revision, 'the snapshot write alone invalidated the roster cache');
  } finally { await f.cleanup(); }
});

for (const change of ['pending', 'removed', 'replaced']) test(`MSGR-15.18 AC3 a roster-only snapshot (${change}) refreshes names and pictures in the same open members panel`, async () => {
  const f = await tableFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial profile pass finished');
    const row = view.row(GROUP); row.click();
    const people = () => view.by('details-members-rows').children;
    const names = () => people().map((m) => m.children[1].textContent);
    await view.until(() => people().length === table.length && names()[0] === 'Pat Profile', 'the group panel is open before the snapshot');
    const oldAvatar = people()[0].children[0];
    assert.ok(painted(oldAvatar), 'the departing member has a painted picture');
    await view.idle();
    const before = await f.call('chats.status'), profileRevision = f.profiles.revision(), oldRows = view.showRows().rows;
    const previous = readApplied(f.h.store()), roster = previous.groups.find((g) => g.groupId === groupId).members;
    const pat = roster.find((m) => m.aci === table[0].aci), replacement = aci('d');
    const changed = change === 'pending' ? roster.map((m) => m === pat ? { ...m, role: 'pending' } : m)
      : change === 'removed' ? roster.filter((m) => m !== pat) : roster.map((m) => m === pat ? { ...m, aci: replacement } : m);
    const state = { v: 1, contacts: [], conversations: [], settings: previous.settings,
      groups: [{ ...previous.groups.find((g) => g.groupId === groupId), members: changed }] };
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: previous.applied.timestamp + 1 })));
    assert.equal(f.profiles.revision(), profileRevision, 'no decrypted profile changed');
    const after = await f.call('chats.status');
    assert.deepEqual([after.rows, after.requests, after.contacts], [before.rows, before.requests, before.contacts], 'no list or picker count changed');
    assert.notEqual(after.revision, before.revision, 'the roster alone moves the renderer refresh signal');
    assert.equal((await f.call('chats.status')).revision, after.revision, 'unchanged roster polls keep the revision');
    const expected = change === 'replaced' ? ['Unknown', ...table.slice(1).map((p) => p.expect)] : table.slice(1).map((p) => p.expect);
    await polled(view, () => JSON.stringify(names()) === JSON.stringify(expected), 'the running panel replaces its departed member');
    assert.deepEqual(names(), expected);
    assert.equal(view.row(GROUP), row, 'the same group row remains selected');
    assert.equal(row.getAttribute('aria-selected'), 'true');
    assert.deepEqual(view.showRows().rows, oldRows, 'the rows did not change to trigger this refresh');
    assert.equal(painted(oldAvatar), null, 'the departed member canvas is withdrawn');
    assert.ok(people().every((m) => painted(m.children[0]) === null), 'no departed picture remains in the open panel');
  } finally { await f.cleanup(); }
});

/**
 * The renderer's own poll: chats.js re-asks chats.status on its 1 s timer (the fixture's timers fire only on tick()). Each round
 * waits until every bridge call is answered, then fires the armed timers once; bounded, then a named wait for the effect itself.
 */
async function polled(view, ok, name) {
  for (let round = 0; round < 40 && !ok(); round++) { await view.idle(); if (!ok()) view.tick(); }
  await view.until(ok, name);
}

test('MSGR-15.18 AC3 fresh linking resolves snapshot-only contact keys after the final chunk, without a manual refresh or restart', async () => {
  const f = await profileFixture({ paired: false }), key = Buffer.alloc(32, 0x5a), name = 'Mara Lindqvist';
  let held;
  try {
    assert.equal(readApplied(f.h.store()), null, 'fresh link: no snapshot when profiles are composed');
    await f.h.sync.start(); await f.settled('initial snapshot requested'); await f.h.phoneReads();
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.rendered(1);
    const state = JSON.parse(vector.snapshot);
    for (const c of state.contacts) { delete c.profileKey; if (c.aci === alice) c.profileKey = key.toString('base64'); }
    f.published.set(alice, publishedProfile(key, { name, about: 'Snapshot profile', avatar: avatarJpeg() }));
    const frames = await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { size: 600 }));
    assert.ok(frames.length > 1);
    await f.h.deliver(frames.slice(0, -1));
    assert.equal(readApplied(f.h.store()), null, 'partial snapshots expose no contact keys');
    assert.deepEqual(f.profileGets(), [], 'no profile request before the snapshot completes');
    held = f.holdProfile(alice);
    const delivery = f.h.deliver(frames.slice(-1));
    await within(held.entered, 'snapshot completion triggered profile GET', 60000);
    await within(f.h.sync.settled(), 'snapshot lane finishes while the profile reply is held', 60000);
    await polled(view, () => !!view.row('Alice Liddell'), 'snapshot fallback row appears');
    const row = view.row('Alice Liddell'); row.click();
    await view.until(() => view.by('conversation-name').textContent === 'Alice Liddell', 'fallback header before profile reply');
    const before = (await f.call('chats.status')).revision;
    held.release(); await delivery; await f.settled('snapshot-triggered profile applied');
    assert.deepEqual(f.profileGets().map((g) => g.path), [`/v1/profile/${alice}`], 'the snapshot alone supplied the key and trigger');
    assert.notEqual((await f.call('chats.status')).revision, before, 'profile completion moves the polling revision');
    await polled(view, () => view.by('conversation-name').textContent === name && view.by('details-about').textContent === 'Snapshot profile'
      && painted(view.by('conversation-avatar')) !== null, 'snapshot profile updates the running workspace');
    assert.equal(view.row(name), row, 'the same chat row is retitled');
    assert.ok(painted(row.children[0])); assert.ok(painted(view.by('details-avatar')));
  } finally { held?.release(); await f.cleanup(); }
});

test('MSGR-15.18 AC1 driven UI: a profileKey text arriving while the chat is open retitles its row and the header in the same running page', async () => {
  const f = await profileFixture(), ALICE = 'Alice Liddell', MARA = 'Mara Lindqvist', ABOUT = 'Out walking 🙂', newKey = Buffer.alloc(32, 0x5a);
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: avatarJpeg() }));
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.rendered(1);
    const row = view.row(ALICE);
    assert.ok(row, 'the synced chat is listed under its synced name first');
    row.click();
    await view.until(() => view.by('conversation-name').textContent === ALICE && view.by('details-members').dataset.state === 'person', 'Alice open');
    assert.equal(painted(view.by('conversation-avatar')), null, 'no profile yet: no header picture');
    assert.deepEqual(f.profileGets(), [], 'nothing fetched before a key arrives');
    // Alice's text carrying her profileKey, over the production receive path, while the page keeps running.
    const a1 = f.device(alice, 1);
    if (!a1.hasSession(f.me())) await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now++, 'hello with my profile', { profileKey: newKey.toString('base64') }))]);
    await f.settled('profile learned');
    assert.deepEqual(f.profileGets().map((g) => g.path), [`/v1/profile/${alice}`]);
    await polled(view, () => view.by('conversation-name').textContent === MARA, 'the header shows the decrypted profile name');
    assert.equal(view.row(MARA), row, 'the same row node, retitled in place (no reload)');
    assert.equal(view.row(ALICE), null, 'the old name is gone from the list');
    assert.equal(row.getAttribute('aria-selected'), 'true', 'the chat stays open');
    assert.ok(view.showRows().rows.some((r) => r.title === MARA), 'the list row reads the profile name');
    await view.until(() => painted(view.by('conversation-avatar')) !== null && view.by('details-about').textContent === ABOUT, 'header picture + details about');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC4 driven UI: an own-profile change from the phone after first render repaints the rail, the header picture, the details and the list row', async () => {
  const f = await profileFixture();
  try {
    const own = f.h.ctx.aci, key = f.h.ctx.profileKey();
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.rendered(1);
    const railNode = view.by('rail-profile');
    await view.until(() => railNode.getAttribute('aria-label') === 'Your profile, phone.42', 'the rail names the synced username first');
    const note = view.row('Note to Self');
    note.click();
    await view.until(() => view.by('conversation-name').textContent === 'Note to Self' && view.by('details-members').dataset.state === 'person', 'Note to Self open');
    assert.equal(painted(view.by('conversation-avatar')), null, 'no own profile yet: no header picture');
    assert.equal(view.by('details-about').textContent, '', 'no own about yet');
    // The profile changed on the phone: its sentSync carries the account's profileKey.
    f.published.set(own, publishedProfile(key, { name: 'Rowan Hale', about: 'At the desk', avatar: avatarJpeg(), updatedAt: 'own-1' }));
    await f.h.phoneSends([events.text(alice, f.h.clock.now++, 'sent on the phone', { profileKey: key.toString('base64') })]);
    await f.settled('own refresh');
    assert.deepEqual(f.profileGets().map((g) => g.path), [`/v1/profile/${own}`], 'GET /v1/profile/{own aci}');
    await polled(view, () => railNode.getAttribute('aria-label') === 'Your profile, Rowan Hale' && view.by('details-about').textContent === 'At the desk'
      && painted(view.by('conversation-avatar')) !== null, 'rail, details and header repaint with the own profile');
    assert.ok(painted(railNode) !== null, 'the rail paints the own picture');
    assert.ok(painted(view.by('details-avatar')) !== null, 'the details paint the own picture');
    assert.ok(painted(note.children[0]) !== null, 'the Note to Self list row paints the own picture');
    assert.equal(note.getAttribute('aria-selected'), 'true', 'the chat stays open: no reload');
    // A second change on the phone (no picture now): the same page repaints again.
    f.published.set(own, publishedProfile(key, { name: 'Rowan H.', about: 'Away', updatedAt: 'own-2' }));
    await f.h.phoneSends([events.text(alice, f.h.clock.now++, 'again', { profileKey: key.toString('base64') })]);
    await f.settled('own refresh 2');
    await polled(view, () => railNode.getAttribute('aria-label') === 'Your profile, Rowan H.' && view.by('details-about').textContent === 'Away'
      && painted(view.by('conversation-avatar')) === null, 'rail, details and header repaint after the second change');
    assert.equal(painted(note.children[0]), null, 'the removed picture leaves the list row too');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 profiles.view refuses a malformed ref or index whole and answers found: false for an unlisted ref', async () => {
  const f = await tableFixture();
  try {
    await assert.rejects(f.call('profiles.view', { ref: 'not-a-ref', index: -1 }), /capability refused/);
    await assert.rejects(f.call('profiles.view', { ref: 'a'.repeat(32), index: -2 }), /capability refused/);
    await assert.rejects(f.call('profiles.view', { ref: 'a'.repeat(32), index: 1.5 }), /capability refused/);
    await assert.rejects(f.call('profiles.view', { ref: 'a'.repeat(32), index: 0, aci: table[0].aci }), /capability refused/);
    assert.equal((await f.call('profiles.view', { ref: 'a'.repeat(32), index: -1 })).found, false);
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC5 removing Note to Self withdraws its rail picture and clears the selected profile details', async () => {
  const f = await profileFixture();
  try {
    const own = f.h.ctx.aci, key = f.h.ctx.profileKey(), note = f.h.chats.members().find((m) => m.row.kind === 'noteToSelf');
    f.published.set(own, publishedProfile(key, { name: 'Rowan Hale', avatar: avatarJpeg() }));
    await f.profiles.refreshOwn();
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true }), rail = view.by('rail-profile');
    await view.until(() => painted(rail) !== null, 'own rail picture displayed');
    view.row('Note to Self').click();
    await view.until(() => painted(view.by('details-avatar')) !== null, 'own details displayed');
    await f.h.chats.removeLocal(note.id);
    await polled(view, () => view.row('Note to Self') === null && painted(rail) === null && view.by('details-avatar').hidden,
      'delisted own profile withdrawn');
    assert.equal(rail.textContent, ''); assert.equal(rail.getAttribute('aria-label'), 'Your profile');
    assert.equal(view.by('details-title').textContent, 'Details');
    assert.equal(painted(view.by('conversation-avatar')), null);
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 the sync summary renders the same fallback table through its production boundary and renderer', async () => {
  const f = await tableFixture();
  try {
    // Electron IPC clones the VM request into the main-process realm before its strict prototype validation.
    const view = await loadSyncUi((channel, payload) => f.call(channel, structuredClone(payload)));
    const shown = await view.rendered(1);
    assert.equal(shown.state, 'applied', 'the cloned request reaches the production sync boundary');
    for (const p of table.filter((p) => p.requestState !== 'pending')) assert.ok(shown.rows.includes(p.expect), `${p.who}: the sync summary shows ${p.expect}`);
    assert.equal(shown.rows.includes('Yan Pending'), false, 'pending requests are counted, never listed in the accepted-chat summary');
    assert.equal(shown.rows.filter((name) => name === 'Unknown').length, 1);
    assert.equal(f.h.requests.some((r) => /discovery|lookup|directory/.test(r.path)), false, 'all matches came from the phone');
  } finally { await f.cleanup(); }
});

/** Holds exactly the next matching profile reply AFTER the production boundary answered it. No sleeps or timed effects. */
function heldReply(f) {
  let hold = null;
  const call = async (channel, payload) => {
    const result = await f.call(channel, payload);
    if (channel === 'profiles.view' && hold && payload.ref === hold.ref) {
      const pending = hold; hold = null; pending.enter(); await pending.released;
    }
    return result;
  };
  const arm = (ref) => {
    let enter, release;
    const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
    hold = { ref, enter, released };
    return { entered, release };
  };
  return { call, arm };
}

test('MSGR-15.18 AC5 hiding the page invalidates a ready reply already in flight; showing it fetches fresh pixels', async () => {
  const f = await tableFixture();
  let pending;
  try {
    const edge = heldReply(f), view = await loadChatsUi(edge.call, { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const pat = view.row('Pat Profile'); pending = edge.arm(pat.dataset.ref); pat.click();
    await within(pending.entered, 'ready header reply held');
    view.setHidden(true); pending.release(); await view.idle();
    assert.equal(painted(view.by('conversation-avatar')), null, 'the delayed ready reply cannot repaint a hidden header');
    assert.equal(painted(view.by('details-avatar')), null, 'the delayed ready reply cannot repaint hidden details');
    assert.equal(painted(pat.children[0]), null, 'the hidden list has no pixels');
    view.setHidden(false);
    await view.until(() => painted(view.by('conversation-avatar')) !== null && painted(pat.children[0]) !== null, 'fresh visible pictures');
  } finally { pending?.release(); await f.cleanup(); }
});

test('MSGR-15.18 a chat-list revision with no profile change re-ships no row picture, and a burst of moves runs ONE more pass, never overlapping batches', async () => {
  const f = await tableFixture();
  let pending;
  try {
    const edge = heldReply(f), view = await loadChatsUi(edge.call, { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const pat = view.row('Pat Profile'), note = view.row('Note to Self'), canvas = painted(pat.children[0]), paints = canvas.paints;
    assert.ok(note, 'the fixture lists Note to Self (the pass\'s one probe row)');
    const views = () => view.calls.filter((c) => c.channel === 'profiles.view');
    const asked = () => views().filter((c) => JSON.parse(c.payload).ref === pat.dataset.ref).length;
    // One move, as every incoming message makes (chats.status folds activity into the revision): with the same rows and an
    // unchanged profile revision the pass asks ONE probe row, never every row's RGBA again, and repaints nothing.
    let before = asked(), total = views().length;
    view.rows.dataset.revision = 'message-1'; await view.idle();
    assert.equal(asked(), before, 'Pat\'s picture is not re-fetched');
    assert.equal(views().length, total + 1, 'one probe answer per unchanged pass');
    assert.equal(painted(pat.children[0]), canvas, 'the same canvas stays up');
    assert.equal(canvas.paints, paints, 'unchanged pixels are not repainted');
    // Three moves while a pass is held on its probe answer: no second batch starts meanwhile; one coalesced pass follows.
    pending = edge.arm(note.dataset.ref); total = views().length;
    view.rows.dataset.revision = 'message-2';
    await within(pending.entered, 'the pass holds on its probe');
    view.rows.dataset.revision = 'message-3'; await Promise.resolve(); await Promise.resolve();
    view.rows.dataset.revision = 'message-4'; await Promise.resolve(); await Promise.resolve();
    assert.equal(views().length, total + 1, 'moves during a running pass start no overlapping batch');
    pending.release(); await view.idle();
    assert.equal(views().length, total + 2, 'the burst ran exactly one more pass');
    assert.equal(asked(), before, 'and still re-fetched no row picture');
    assert.equal(canvas.paints, paints, 'and repainted nothing unchanged');
  } finally { pending?.release(); await f.cleanup(); }
});

test('MSGR-15.18 a chat-list revision with no profile or roster change re-asks no open group member, and a reorder re-ships no row picture', async () => {
  const f = await tableFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    view.row(GROUP).click();
    await view.until(() => view.by('details-members-rows').children.length === table.length, 'the group panel is open'); await view.idle();
    const pat = view.row('Pat Profile'), member = view.by('details-members-rows').children[0].children[0], paints = painted(member).paints;
    const views = () => view.calls.filter((c) => c.channel === 'profiles.view').map((c) => JSON.parse(c.payload));
    const from = views().length;
    // An incoming message moves the list revision (activity) and reorders the rows; no profile, roster or name changed.
    view.rows.insertBefore(pat, view.rows.children[0]);
    view.rows.dataset.revision = 'message-reordered'; await view.idle();
    const asked = views().slice(from);
    assert.deepEqual(asked.filter((p) => p.index >= 0), [], 'no member answer (and its RGBA) crosses again');
    assert.deepEqual(asked.filter((p) => p.ref === pat.dataset.ref), [], 'the reordered row\'s picture is not re-fetched');
    assert.equal(asked.length, 1, 'one probe answer stands for the pass');
    assert.equal(painted(member).paints, paints, 'the member picture is not repainted');
    assert.equal(view.by('details-members-rows').children.length, table.length, 'the members panel stays');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 the protection tick asks a row whose answer carries no pixels; the details initials take the row tint, as the header', async () => {
  const f = await tableFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const from = view.calls.length;
    view.tick(); await view.idle();
    const asks = view.calls.slice(from).filter((c) => c.channel === 'profiles.view').map((c) => JSON.parse(c.payload).ref);
    assert.ok(asks.length >= 1, 'the tick asked');
    assert.equal(view.rows.children.find((r) => r.dataset.ref === asks[0]).dataset.kind, 'group', 'a group answer carries no RGBA');
    const tinted = visible.filter((p) => !p.avatar).map((p) => view.row(p.expect)).find((r) => r && r.dataset.tint && r.dataset.title);
    assert.ok(tinted, 'a listed person without a picture has a tint');
    tinted.click();
    await view.until(() => view.by('details-members').dataset.state === 'person' && view.by('details-title').textContent === tinted.dataset.title, 'details answered');
    assert.equal(view.by('details-avatar').className, `avatar details-avatar tint-${tinted.dataset.tint}`);
    assert.ok(view.by('conversation-avatar').className.split(' ').includes(`tint-${tinted.dataset.tint}`), 'the header uses the same tint');
  } finally { await f.cleanup(); }
});

/** The table with no group or Note to Self listed and every direct chat but Pat's blocked on the phone (still listed for Unblock). */
async function blockedFixture() {
  const f = await tableFixture();
  for (const m of f.h.chats.members().filter((m) => m.row.kind !== 'direct')) await f.h.chats.removeLocal(m.id);
  const blocked = f.h.chats.members().filter((m) => m.row.kind === 'direct' && m.aci !== table[0].aci);
  await f.h.phoneSends(blocked.map((m) => events.blockSync(f.h.clock.now++, m.aci, true)));
  await f.settled('blocks applied');
  return { f, blockedRefs: new Set(blocked.map((m) => m.row.ref)) };
}

test('MSGR-15.18 AC5 the protection tick reads a blocked row\'s found: false as no lock (pictures stay); a protected answer still clears', async () => {
  const { f, blockedRefs } = await blockedFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const pat = view.row('Pat Profile'), canvas = painted(pat.children[0]);
    assert.ok(canvas, 'Pat\'s picture is up');
    assert.ok(view.rows.children.filter((r) => r.dataset.ref).every((r) => r === pat || blockedRefs.has(r.dataset.ref)), 'only Pat and blocked rows listed');
    assert.ok(blockedRefs.size >= 2, 'blocked rows stay listed');
    for (let round = 0; round < 3; round++) {
      const from = view.calls.length;
      view.tick(); await view.idle();
      const asks = view.calls.slice(from).filter((c) => c.channel === 'profiles.view').map((c) => JSON.parse(c.payload).ref);
      assert.ok(blockedRefs.has(asks[0]), `round ${round}: the tick probes a blocked row (found: false, state none)`);
      assert.equal(view.rows.dataset.pictures, '1', `round ${round}: no row picture withdrawn`);
      assert.equal(painted(pat.children[0]), canvas, `round ${round}: the same canvas stays painted`);
    }
    f.protection.screenLocked(true); view.tick();
    await view.until(() => view.rows.dataset.pictures === '0', 'a lock seen through the blocked probe row withdraws pictures');
    assert.equal(painted(pat.children[0]), null);
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 a blocked direct chat\'s details heading is its row title, never "Unknown" while a value exists', async () => {
  const { f } = await blockedFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    for (const [title, heading] of [['Wes Contact', 'Wes Contact'], ['Unknown', 'Unknown'], ['tia.12', 'tia.12']]) {
      view.by('details-members').dataset.state = 'reset';
      view.row(title).click();
      await view.until(() => view.by('details-members').dataset.state === 'person', `${title}: details answered`);
      assert.equal((await f.call('profiles.view', { ref: view.row(title).dataset.ref, index: -1 })).found, false, `${title}: the boundary withholds the blocked profile`);
      assert.equal(view.by('details-title').textContent, heading, `${title}: the details heading`);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC3 switching chats discards the previous chat\'s delayed name, about and picture', async () => {
  const f = await tableFixture();
  let pending;
  try {
    const edge = heldReply(f), view = await loadChatsUi(edge.call, { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const pat = view.row('Pat Profile'); pending = edge.arm(pat.dataset.ref); pat.click();
    await within(pending.entered, 'previous chat reply held');
    view.row('uma.13').click();
    await view.until(() => view.by('details-title').textContent === 'uma.13' && view.by('details-members').dataset.state === 'person', 'the new chat details answered');
    pending.release(); await view.idle();
    assert.equal(view.by('details-title').textContent, 'uma.13');
    assert.equal(view.by('details-about').textContent, '');
    assert.equal(painted(view.by('conversation-avatar')), null, 'the old picture cannot appear in the new header');
    assert.equal(painted(view.by('details-avatar')), null, 'the old picture cannot appear in the new details');
  } finally { pending?.release(); await f.cleanup(); }
});

test('MSGR-15.18 AC5 a screen lock withdraws pictures and unlock refreshes them without a profile revision change', async () => {
  const f = await tableFixture();
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, payload), { profile: true });
    await view.until(() => view.rows.dataset.pictures === '1', 'initial picture pass'); await view.idle();
    const pat = view.row('Pat Profile'), revision = f.profiles.revision();
    pat.click(); await view.until(() => painted(view.by('conversation-avatar')) !== null, 'the picture is up'); await view.idle();
    f.protection.screenLocked(true); view.tick();
    await view.until(() => view.rows.dataset.pictures === '0', 'lock protection answered'); await view.idle();
    assert.equal(painted(pat.children[0]), null); assert.equal(painted(view.by('conversation-avatar')), null);
    f.protection.screenLocked(false); view.tick();
    await view.until(() => view.rows.dataset.pictures === '1' && painted(view.by('conversation-avatar')) !== null, 'unlock refresh answered');
    assert.equal(f.profiles.revision(), revision, 'the unlock signal, not a profile change, restored the picture');
  } finally { await f.cleanup(); }
});
