// MSGR-15.4-DESKTOP: a group's members, roles, permissions and Leave through the PRODUCTION member service (groups-members.ts over
// groups-ports.ts, the real encrypted store, the production chat list, initial-sync lane and message path), every call through
// security.ts dispatchCapability, with only msgr-server's group routes faked (fixtures/groups/relay.mjs, transcribed from
// group-store.ts patch). AC1: admin-only changes are PATCHed at the stored revision with the exact wire bodies and reflected
// consistently (applied at the answered revision; a 409 converges on the fresher record, only when its sealed state
// authenticates under the held key); AC2: Leave stops group sends through the REAL messages.ts path, empties the stored roster
// (no prior member data stays readable) and leaves the server roster without this account (what the phone refreshes); an
// unanswered leave is journalled and settled by resume(). Every wait is on a production settled() signal, bounded and named.
// MSGR-11.235-DESKTOP (review nits 1 and 2): the COST of one roster read is measured over a counting view of the same real store
// (an idle poll is ONE chat-state read and no drafts read; names come from that read; memberNames walks the state once however
// many acis are asked), the answers staying the production ones (pre-fix red run: fixtures/groups/prefix-red-msgr-11-235.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { storeIdentity } from '../dist/main/account-sync.js';
import { createChats } from '../dist/main/chats.js';
import { sealGroupState } from '../dist/main/groups-codec.js';
import { createGroupMembers, leaveRecordId } from '../dist/main/groups-members.js';
import { readApplied } from '../dist/main/sync.js';
import { isLowerUuid } from '../dist/main/sync-codec.js';
import { alice, bob, bookClub, bookClubKey, groupsFixture } from './fixtures/groups/state.mjs';

const GROUP = 'Book club';
/** The whole roster groups.members answers for the listed group `ref` in ONE call (no stamp held: every row). */
async function rosterOf(x, ref) {
  const first = await x.call('groups.members', { ref, stamp: '' });
  return { first, rows: first.rows };
}
const rowNamed = (rows, name) => rows.find((r) => r.name === name);
const reseal = (patch) => sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: 0, avatarAttachmentId: null, ...patch }, bookClubKey).toString('base64');

test('MSGR-15.4 AC1: the roster crosses as names, role words and opaque member refs; an admin\'s role change is PATCHed as the full roster at the stored revision and reflected', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), before = x.group(bookClub);
    const { first, rows } = await rosterOf(x, ref);
    assert.equal(first.count, before.members.length);
    assert.deepEqual(rows.map((r) => [r.role, r.mine]), before.members.map((m) => [m.role, m.aci === x.own]), 'stored order, closed role words');
    assert.equal(rowNamed(rows, 'You').role, 'admin'); assert.equal(first.manage, true);
    assert.equal(first.levels, 'members members admins admins', 'addMembers sendMessages editInfo pinMessages');
    for (const r of rows) assert.match(r.memberRef, /^[0-9a-f]{32}$/);
    // Review: the whole roster is ONE call; asked with the current stamp it answers no rows (nothing changed, nothing re-read).
    const idle = await x.call('groups.members', { ref, stamp: first.stamp });
    assert.deepEqual([idle.found, idle.count, idle.stamp, idle.manage, idle.levels, idle.rows], [true, first.count, first.stamp, true, first.levels, []]);
    const bobRow = rows.find((r) => !r.mine);
    const answer = await x.call('groups.setRole', { ref, memberRef: bobRow.memberRef, role: 'admin' });
    await x.settled('role changed');
    assert.deepEqual(answer, { schemaVersion: 1, state: 'saved' });
    const [patch] = x.relay.used('PATCH');
    assert.deepEqual(Object.keys(patch.body), ['revision', 'members'], 'only revision + the full roster');
    assert.equal(patch.body.revision, before.revision, 'at the stored revision');
    assert.deepEqual(patch.body.members, before.members.map((m) => (m.aci === bob ? { aci: bob, role: 'admin' } : m)));
    assert.equal(x.group(bookClub).revision, x.relay.groups.get(bookClub).revision, 'applied at the answered revision');
    assert.equal(x.group(bookClub).members.find((m) => m.aci === bob).role, 'admin');
    const moved = await x.call('groups.members', { ref, stamp: first.stamp });
    assert.equal(moved.rows.length, moved.count, 'the old stamp gets every row back once the revision moved');
    const again = await rosterOf(x, ref);
    assert.notEqual(again.first.stamp, first.stamp, 'the stamp moved with the revision');
    assert.equal(again.rows.find((r) => r.memberRef === bobRow.memberRef).role, 'admin', 'the same opaque ref, the new role');
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: bobRow.memberRef, role: 'admin' }), { schemaVersion: 1, state: 'unchanged' });
    assert.equal(x.relay.used('PATCH').length, 1, 'nothing to change sends nothing');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1: a permission change PATCHes the four levels in server order at the stored revision; remove drops one member; no admin left is refused before any request', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), { rows } = await rosterOf(x, ref), me = rowNamed(rows, 'You'), other = rows.find((r) => !r.mine);
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'sendMessages', level: 'admins' }), { schemaVersion: 1, state: 'saved' });
    await x.settled('permission');
    const [patch] = x.relay.used('PATCH');
    assert.deepEqual(Object.keys(patch.body), ['revision', 'permissions']);
    assert.deepEqual(patch.body.permissions, { addMembers: 'members', sendMessages: 'admins', editInfo: 'admins', pinMessages: 'admins' });
    assert.deepEqual(x.group(bookClub).permissions, patch.body.permissions);
    assert.equal((await x.call('groups.members', { ref, stamp: '' })).levels, 'members admins admins admins');
    const requests = x.f.h.requests.length;
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: me.memberRef, role: 'member' }), { schemaVersion: 1, state: 'invalid' }, 'the sole admin cannot step down');
    assert.equal(x.f.h.requests.length, requests, 'refused before any request');
    assert.deepEqual(await x.call('groups.remove', { ref, memberRef: other.memberRef }), { schemaVersion: 1, state: 'saved' });
    await x.settled('removed');
    assert.deepEqual(x.relay.used('PATCH')[1].body.members, x.group(bookClub).members);
    assert.ok(!x.group(bookClub).members.some((m) => m.memberRef === other.memberRef || m.aci === bob), 'Bob is off the stored roster');
    assert.equal((await rosterOf(x, ref)).rows.length, rows.length - 1);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 consistency: a 409 re-reads ONCE and applies the fresher record whole (roster, permissions and the opened sealed state together); a tampered record applies nothing', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), held = x.relay.groups.get(bookClub), stored = x.group(bookClub).revision;
    // Another admin added Alice and opened sending to admins only meanwhile (relay one revision ahead).
    held.members = [...held.members, { aci: alice, role: 'member' }]; held.permissions = { ...held.permissions, sendMessages: 'admins' };
    held.stateCiphertext = reseal({ description: 'Moved to Thursdays' }); held.revision = stored + 1;
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'editInfo', level: 'members' }), { schemaVersion: 1, state: 'stale' });
    await x.settled('stale');
    assert.equal(x.relay.used('GET').length, 1, 'exactly one re-read');
    const g = x.group(bookClub);
    assert.deepEqual([g.revision, g.permissions.sendMessages, g.permissions.editInfo, g.description, g.members.some((m) => m.aci === alice)], [stored + 1, 'admins', 'admins', 'Moved to Thursdays', true],
      'the server\'s record, never the attempted change');
    // Signed-state discipline: the next conflicting record's state does not authenticate under the held key.
    const tampered = Buffer.from(reseal({ description: 'Forged' }), 'base64'); tampered[tampered.length - 1] ^= 1;
    held.stateCiphertext = tampered.toString('base64'); held.permissions = { ...held.permissions, addMembers: 'admins' }; held.revision = stored + 3;
    assert.equal((await x.call('groups.setPermission', { ref, permission: 'editInfo', level: 'members' })).state, 'stale');
    await x.settled('tampered');
    assert.deepEqual([x.group(bookClub).revision, x.group(bookClub).permissions.addMembers, x.group(bookClub).description], [stored + 1, 'members', 'Moved to Thursdays'], 'fails closed: nothing applied');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 failures are distinct: the relay\'s 403 (forbidden), 400 (invalid) and no answer (offline) apply nothing', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), before = x.group(bookClub);
    x.relay.mode.patch = 'forbidden';
    assert.equal((await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' })).state, 'forbidden');
    x.relay.mode.patch = 'down';
    assert.equal((await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' })).state, 'offline');
    x.relay.mode.patch = 'invalid';
    assert.equal((await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' })).state, 'invalid');
    x.relay.mode.patch = 'ok';
    await x.settled('modes');
    assert.deepEqual(x.relay.used('PATCH').map((c) => c.body.revision), [before.revision, before.revision, before.revision], 'main\'s check passed (an admin here) each time');
    assert.deepEqual(x.group(bookClub), before, 'nothing applied');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2: Leave PATCHes the roster without this account, then sends stop through the REAL message path and no member data stays readable', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), { rows } = await rosterOf(x, ref), other = rows.find((r) => !r.mine);
    // Control: before leaving, a group send goes.
    assert.equal((await x.f.call('messages.send', { ref, text: 'before-leaving', quoteRef: '' })).sent, true);
    await x.settled('sent before');
    const puts = x.f.groupPuts().length;
    let requests = x.f.h.requests.length;
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'admins' }, 'the sole admin of a group with members is told first');
    assert.equal(x.f.h.requests.length, requests, 'refused before any request');
    assert.equal((await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: 'admin' })).state, 'saved');
    await x.settled('second admin');
    const revision = x.relay.groups.get(bookClub).revision;
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'left' });
    await x.settled('left');
    const leave = x.relay.used('PATCH').at(-1);
    assert.deepEqual([leave.body.revision, leave.body.members.some((m) => m.aci === x.own)], [revision, false], 'the server roster no longer holds this account (what the phone refreshes)');
    assert.equal(x.relay.groups.get(bookClub).revision, revision + 1);
    assert.deepEqual(x.group(bookClub).members, [], 'the stored roster is emptied: no member name, role or aci of that group stays');
    assert.equal(x.group(bookClub).revision, revision + 1);
    assert.equal(x.f.h.store().get('inbox', leaveRecordId), null, 'the journal ends');
    const members = await x.call('groups.members', { ref, stamp: '' }), info = await x.call('groups.info', { ref });
    assert.deepEqual(members, { schemaVersion: 1, found: false, count: 0, manage: false, add: false, levels: '', stamp: '', rows: [] });
    assert.deepEqual([info.role, info.membersLabel, info.canEdit], ['none', '0 members', false]);
    await x.settled('info read');
    // The stop: the same send now answers unsupported before anything is written, fetched or sealed.
    requests = x.f.h.requests.length;
    const after = await x.f.call('messages.send', { ref, text: 'after-leaving', quoteRef: '' });
    await x.settled('send after');
    assert.deepEqual([after.sent, after.state], [false, 'unsupported']);
    assert.equal(x.f.groupPuts().length, puts, 'no PUT /v1/groups/<id>/messages');
    assert.equal(x.f.h.requests.length, requests, 'no request at all (no key bundle, no batch)');
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'unavailable' }, 'leaving twice sends nothing');
    assert.equal(x.f.h.requests.length, requests);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 journal: an unanswered leave keeps its journal; resume() settles it from the record either way', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), { rows } = await rosterOf(x, ref), other = rows.find((r) => !r.mine);
    await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: 'admin' });
    await x.settled('second admin');
    const roster = x.group(bookClub).members;
    x.relay.mode.patch = 'lost';
    assert.equal((await x.call('groups.leave', { ref })).state, 'offline');
    assert.deepEqual(x.f.h.store().get('inbox', leaveRecordId), { format: 'msgr-group-leave/1', groupId: bookClub }, 'journalled before the PATCH, kept');
    assert.deepEqual(x.group(bookClub).members, roster, 'nothing applied on no answer');
    x.relay.mode.patch = 'ok';
    // The PATCH never landed (this account still on the record): resume() drops the journal, the roster stays.
    assert.equal(await x.members.resume(), true);
    assert.equal(x.f.h.store().get('inbox', leaveRecordId), null);
    assert.deepEqual(x.group(bookClub).members, roster);
    // It landed but the answer was lost: resume() reads the record without this account and empties the roster.
    x.relay.mode.patch = 'lost';
    await x.call('groups.leave', { ref });
    const g = x.relay.groups.get(bookClub);
    g.members = g.members.filter((m) => m.aci !== x.own); g.revision += 1;
    x.relay.mode.patch = 'ok';
    assert.equal(await x.members.resume(), true);
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)], [[], null]);
    assert.equal(await x.members.resume(), null, 'nothing left to settle');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 journal: a second Leave first settles the journalled one; when that one landed, nothing is sent again', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), { rows } = await rosterOf(x, ref), other = rows.find((r) => !r.mine);
    await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: 'admin' });
    await x.settled('second admin');
    x.relay.mode.patch = 'lost';
    assert.equal((await x.call('groups.leave', { ref })).state, 'offline');
    const g = x.relay.groups.get(bookClub);
    g.members = g.members.filter((m) => m.aci !== x.own); g.revision += 1; // it landed; only the answer was lost
    x.relay.mode.patch = 'ok';
    const patches = x.relay.used('PATCH').length;
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'unavailable' }, 'settled from the record: already left');
    assert.equal(x.relay.used('PATCH').length, patches, 'no second PATCH of a stale roster');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)], [[], null]);
  } finally { await x.cleanup(); }
});

/** A group with a second admin (so this account may leave), its stored roster and the relay's record. */
async function leavable(x) {
  const ref = await x.ref(GROUP), { rows } = await rosterOf(x, ref), other = rows.find((r) => !r.mine);
  await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: 'admin' });
  await x.settled('second admin');
  return { ref, roster: x.group(bookClub).members, held: x.relay.groups.get(bookClub) };
}

test('MSGR-15.4 review (PATCH 403): a refused leave whose record still lists this account is never "left": the journal stays, the roster is kept', async () => {
  const x = await groupsFixture();
  try {
    const { ref, roster } = await leavable(x), revision = x.group(bookClub).revision;
    x.relay.mode.patch = 'forbidden';
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'offline' });
    await x.settled('refused leave');
    assert.equal(x.relay.used('GET').length, 1, 'ONE GET confirms it');
    assert.deepEqual([x.group(bookClub).members, x.group(bookClub).revision], [roster, revision], 'nothing emptied, no invented revision');
    assert.deepEqual(x.f.h.store().get('inbox', leaveRecordId), { format: 'msgr-group-leave/1', groupId: bookClub }, 'kept for resume()');
    x.relay.mode.patch = 'ok';
    assert.equal(await x.members.resume(), true, 'resume() reads it still listed and drops the journal');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)], [roster, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (PATCH 403): an unconfirmed refusal (the GET unanswered) keeps the journal; one confirmed by a record without this account empties the roster at the RECORD\'s revision', async () => {
  const x = await groupsFixture();
  try {
    const { ref, roster, held } = await leavable(x);
    x.relay.mode.patch = 'forbidden'; x.relay.mode.get = 'down';
    assert.equal((await x.call('groups.leave', { ref })).state, 'offline');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)?.groupId], [roster, bookClub], 'unknown: kept');
    assert.equal(await x.members.resume(), false, 'resume() with the GET unanswered settles nothing');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)?.groupId], [roster, bookClub]);
    // Removed meanwhile by another admin, three revisions on; the record is read back without this account.
    held.members = held.members.filter((m) => m.aci !== x.own); held.revision += 3;
    x.relay.mode.get = 'any';
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'unavailable' }, 'the journal settles first: already off');
    assert.deepEqual([x.group(bookClub).members, x.group(bookClub).revision, x.f.h.store().get('inbox', leaveRecordId)], [[], held.revision, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (PATCH 403): a refusal the record confirms (found without this account) is "left" at the record\'s revision', async () => {
  const x = await groupsFixture();
  try {
    const { ref, held } = await leavable(x);
    held.members = held.members.filter((m) => m.aci !== x.own); held.revision += 2;
    x.relay.mode.patch = 'forbidden'; x.relay.mode.get = 'any';
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'left' });
    await x.settled('confirmed');
    assert.deepEqual([x.group(bookClub).members, x.group(bookClub).revision, x.f.h.store().get('inbox', leaveRecordId)], [[], held.revision, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (PATCH 403 + GET 403): a refusal answered before the handler ran (the GET refused too, the record unread) is never "left": the journal stays, resume() keeps it', async () => {
  const x = await groupsFixture();
  try {
    const { ref, roster } = await leavable(x), revision = x.group(bookClub).revision;
    x.relay.mode.patch = 'forbidden'; x.relay.mode.get = 'forbidden';
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'offline' });
    await x.settled('refused leave, refused GET');
    assert.deepEqual([x.group(bookClub).members, x.group(bookClub).revision], [roster, revision], 'nothing emptied, no invented revision');
    assert.deepEqual(x.f.h.store().get('inbox', leaveRecordId), { format: 'msgr-group-leave/1', groupId: bookClub }, 'kept for resume()');
    assert.equal(await x.members.resume(), false, 'resume() with the GET refused settles nothing');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)?.groupId], [roster, bookClub]);
    x.relay.mode.get = undefined;
    assert.equal(await x.members.resume(), true, 'once the record is read (still listed) the journal drops');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)], [roster, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 review (PATCH 403 + the GET handler\'s own "not a member" 403): removed meanwhile, the read roster proves it: "left", journal dropped', async () => {
  const x = await groupsFixture();
  try {
    const { ref, held } = await leavable(x);
    held.members = held.members.filter((m) => m.aci !== x.own); held.revision += 1;
    x.relay.mode.patch = 'forbidden';
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'left' });
    await x.settled('confirmed by the handler');
    assert.deepEqual([x.group(bookClub).members, x.f.h.store().get('inbox', leaveRecordId)], [[], null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 off-schema: an off-schema leave journal fails closed, is never overwritten and sends nothing', async () => {
  const x = await groupsFixture();
  try {
    const bad = { format: 'msgr-group-leave/1', groupId: 'BOOK' };
    await x.f.h.store().put('inbox', leaveRecordId, bad);
    assert.equal((await x.call('groups.leave', { ref: await x.ref(GROUP) })).state, 'unavailable');
    assert.deepEqual(x.f.h.store().get('inbox', leaveRecordId), bad);
    assert.equal(x.relay.used('PATCH').length, 0);
    assert.equal(await x.members.resume(), null);
  } finally { await x.cleanup(); }
});

// ---- MSGR-11.235-DESKTOP: the measured cost of a roster read ------------------------------------------------------------------
const cara = '33333333-3333-4333-8333-333333333333';
const unknownAcis = (n) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const shape = (rows) => rows.map((r) => [r.name, r.role, r.mine]);

/**
 * chats.ts and groups-members.ts composed as main.ts composes them over ONE counting view of the fixture's real encrypted store
 * (the shape of fixtures/sync/harness.mjs observed(): every call forwarded, reads of profile/linked-state counted) with the chats
 * drafts port counted. `edit` rewrites the linked state a read sees; the record's conversations / contacts arrays are index-counting
 * proxies, so `visits()` is how many array elements any read touched (readApplied's validation pass is a constant part of it).
 */
function measured(x, { edit = (v) => v, profileName } = {}) {
  const store = x.f.h.store(), count = { linked: 0, drafts: 0, conversations: 0, contacts: 0 };
  const watched = (rows, name) => new Proxy(rows, { get: (target, key, receiver) => {
    if (typeof key === 'string' && /^\d+$/.test(key)) count[name]++;
    return Reflect.get(target, key, receiver);
  } });
  const view = Object.freeze({ [storeIdentity]: store, ids: (ns) => store.ids(ns), recordToken: (ns, id) => store.recordToken(ns, id),
    put: (ns, id, value, batch) => store.put(ns, id, value, batch),
    get: (ns, id) => {
      const v = store.get(ns, id);
      if (ns !== 'profile' || id !== 'linked-state') return v;
      count.linked++;
      if (v === undefined) return v;
      const next = edit(v);
      return { ...next, conversations: watched(next.conversations, 'conversations'), contacts: watched(next.contacts, 'contacts') };
    } });
  const chats = createChats({ store: () => view, linked: () => true, drafts: () => { count.drafts++; return x.f.h.mailbox.drafts(); }, now: () => x.f.h.clock.now,
    ...(profileName ? { profileName } : {}) });
  const members = createGroupMembers({ store: () => view, context: () => x.f.h.context(), chats: () => chats, client: () => null,
    exclusive: (work) => x.f.h.sync.exclusive(work) });
  return { chats, members, count, visits: () => count.conversations + count.contacts };
}

test('MSGR-11.235 N1: an idle roster poll costs ONE chat-state read and reads no drafts (the listed chat is looked up: no rows built, sorted or named); the answer is the production one', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), directRef = await x.ref('Alice Liddell'), m = measured(x), production = x.members.roster(ref, '');
    const first = m.members.roster(ref, '');
    assert.deepEqual(shape(first.rows), shape(production.rows), 'the same names, role words and own row');
    assert.deepEqual([first.count, first.manage, first.levels, first.rows.length], [production.count, true, production.levels, production.rows.length]);
    assert.match(first.stamp, /^[0-9a-f]{16}$/);
    m.count.linked = 0; m.count.drafts = 0;
    const idle = m.members.roster(ref, first.stamp);
    assert.deepEqual([idle.count, idle.manage, idle.levels, idle.stamp, idle.rows], [first.count, true, first.levels, first.stamp, []], 'nothing changed: no rows');
    assert.deepEqual([m.count.linked, m.count.drafts], [1, 0], 'ONE linked-state read and no drafts read for an idle poll');
    // Behavior controls: an unlisted ref is not found, a direct chat's row ref and a malformed ref are refused whole, an unreadable chat state is not found.
    assert.equal(m.members.roster('f'.repeat(32), ''), null);
    assert.throws(() => m.members.roster(directRef, ''), /group refused/);
    assert.throws(() => m.members.roster('not-a-ref', ''), /group refused/);
    const unreadable = measured(x, { edit: () => { throw new Error('chat state unreadable'); } });
    assert.equal(unreadable.members.roster(ref, ''), null);
  } finally { await x.cleanup(); }
});

test('MSGR-11.235 N2: a roster whose stamp moved names its members from the SAME chat-state read (one read, not three); memberNames walks the state once however many acis are asked', async () => {
  const x = await groupsFixture();
  try {
    // Alice (who has a direct chat) is also on the roster, so a resolved name shows besides You and the untitled Bob.
    const withAlice = (v) => ({ ...v, groups: v.groups.map((g) => (g.groupId === bookClub ? { ...g, members: [...g.members, { aci: alice, role: 'member' }] } : g)) });
    const ref = await x.ref(GROUP), m = measured(x, { edit: withAlice });
    const roster = m.members.roster(ref, '');
    assert.deepEqual(shape(roster.rows), [['You', 'admin', true], ['Unknown', 'member', false], ['Alice Liddell', 'member', false]], 'names, roles and own row as the production service answers');
    assert.equal(m.count.linked, 1, 'ONE chat-state read for the roster AND its names');
    // memberNames: the same number of element visits for one unknown aci as for forty (maps built once, never a scan per aci).
    const visited = (acis) => { const w = measured(x); w.chats.memberNames(acis); return w.visits(); };
    const one = visited(unknownAcis(1)), many = visited(unknownAcis(40));
    assert.ok(one > 0, 'the counter sees the state being read');
    assert.equal(many, one, 'asking for 40 acis walks the conversations and contacts no more than asking for 1');
  } finally { await x.cleanup(); }
});

test('MSGR-11.235 control: memberNames answers the find-based rule (the first direct chat and contact win; unknown and malformed acis are absent; profile names and phone labels keep their precedence)', async () => {
  const x = await groupsFixture();
  try {
    // Duplicate direct chats appended after the first of each person: Alice twice, Cara's untitled one then a titled one, Bob's
    // untitled one then a titled one. A map that overwrote a key, or skipped an untitled first chat, would answer differently.
    const duplicated = (v) => {
      const { title: _title, ...untitled } = v.conversations.find((c) => c.recipientAci === alice);
      const direct = (id, aci, title) => ({ ...untitled, id, recipientAci: aci, ...(title ? { title } : {}) });
      return { ...v, conversations: [...v.conversations, direct('dup-alice', alice, 'Alice Two'), direct('dup-cara', cara, 'Cara Two'), direct('bob-a', bob), direct('bob-b', bob, 'Robert')] };
    };
    // The rule before MSGR-11.235, written out over the same state: find() for the chat and the contact, phoneLabels() under a profile port.
    const reference = (state, acis, profile) => {
      const labels = new Map(), out = new Map();
      for (const c of state.conversations) if (c.kind === 'direct' && c.recipientAci && c.title && !labels.has(c.recipientAci)) labels.set(c.recipientAci, c.title);
      for (const aci of acis) {
        if (out.has(aci) || !isLowerUuid(aci)) continue;
        const direct = state.conversations.find((c) => c.kind === 'direct' && c.recipientAci === aci);
        const username = state.contacts.find((c) => c.aci === aci)?.username ?? '';
        const name = profile ? profile(aci) || username || direct?.title || labels.get(aci) || '' : direct?.title || username;
        if (name) out.set(aci, name);
      }
      return out;
    };
    const state = duplicated(readApplied(x.f.h.store())), acis = [x.own, bob, alice, cara, unknownAcis(1)[0], 'bad', alice];
    const profile = (aci) => (aci === alice ? 'Ally' : undefined);
    const plain = measured(x, { edit: duplicated }).chats.memberNames(acis), withProfile = measured(x, { edit: duplicated, profileName: profile }).chats.memberNames(acis);
    assert.deepEqual([...reference(state, acis)], [[alice, 'Alice Liddell'], [cara, 'cara.07']], 'the reference itself says what the rule gives');
    assert.deepEqual([...plain], [...reference(state, acis)]);
    assert.deepEqual([...reference(state, acis, profile)], [[bob, 'Robert'], [alice, 'Ally'], [cara, 'cara.07']], 'in the order asked: Bob\'s untitled first chat falls through to the first phone label');
    assert.deepEqual([...withProfile], [...reference(state, acis, profile)]);
  } finally { await x.cleanup(); }
});
