// MSGR-15.4-DESKTOP: a group's members, roles, permissions and Leave through the PRODUCTION member service (groups-members.ts over
// groups-ports.ts, the real encrypted store, the production chat list, initial-sync lane and message path), every call through
// security.ts dispatchCapability, with only msgr-server's group routes faked (fixtures/groups/relay.mjs, transcribed from
// group-store.ts patch). AC1: admin-only changes are PATCHed at the stored revision with the exact wire bodies and reflected
// consistently (applied at the answered revision; a 409 converges on the fresher record, only when its sealed state
// authenticates under the held key); AC2: Leave stops group sends through the REAL messages.ts path, empties the stored roster
// (no prior member data stays readable) and leaves the server roster without this account (what the phone refreshes); an
// unanswered leave is journalled and settled by resume(). Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sealGroupState } from '../dist/main/groups-codec.js';
import { leaveRecordId } from '../dist/main/groups-members.js';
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
    assert.deepEqual(members, { schemaVersion: 1, found: false, count: 0, manage: false, levels: '', stamp: '', rows: [] });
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
