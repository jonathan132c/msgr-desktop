// MSGR-15.4-DESKTOP: a group's members, admin roles, permissions and Leave through the PRODUCTION service (groups-members.ts over
// groups.ts's seams and groups-ports.ts, the real encrypted store, chat list, initial-sync lane and message path) with only the
// relay faked (fixtures/groups/relay.mjs: msgr-server group-store.ts patch()'s roster rules). AC1: admin actions are ONE
// full-replacement PATCH at the held revision, applied as the relay holds them; a 409 converges on the relay's newer record;
// 403 / 400 / offline stay distinct; nothing emits an account-sync document. AC2: Leave removes this account from the roster,
// keeps no member list, and stops every later group send before anything is written or fetched (the named regression goes RED
// against the leave-apply broken candidate: fixtures/groups/retained/msgr-15-4-prefix-red.log). Every wait is bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPermissions } from '../dist/main/groups-codec.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';

const NAME = 'Tenants Union';
const groupIdOf = (x) => [...x.relay.groups.keys()].find((id) => id !== bookClub);

async function created(x) {
  const cs = await x.contacts(), refs = [cs.find((c) => c.name === 'Alice Liddell').ref, cs.find((c) => c.name === '').ref];
  const answer = await x.call('groups.create', { refs: refs.join(' '), name: NAME });
  await x.settled('created');
  assert.equal(answer.state, 'created');
  return { ref: answer.ref, id: groupIdOf(x) };
}
/** groups.members, then groups.member per index, as the renderer reads them. */
async function roster(x, ref) {
  const m = await x.call('groups.members', { ref }), rows = [];
  for (let index = 0; index < m.count; index++) rows.push(await x.call('groups.member', { ref, index }));
  return { m, rows };
}
const rowOf = (rows, name) => rows.find((r) => r.name === name);
const syncSends = (x) => x.f.h.requests.filter((r) => r.method === 'PUT' && r.path === `/v1/messages/${x.own}`).length;

test('MSGR-15.4 AC1: an admin\'s role change and removal are ONE full-replacement PATCH at the held revision; the applied roster is the relay\'s', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x), sync = syncSends(x);
    const { m, rows } = await roster(x, ref);
    assert.deepEqual([m.found, m.count, m.role, m.canManage, m.canLeave, m.soleAdmin], [true, 3, 'admin', true, true, true]);
    assert.deepEqual(rows.map((r) => [r.name, r.role, r.you]), [['You', 'admin', true], ['Alice Liddell', 'member', false], ['Someone', 'member', false]], 'admins first, the untitled Bob as Someone');
    const aliceRef = rowOf(rows, 'Alice Liddell').memberRef, bobRef = rowOf(rows, 'Someone').memberRef;
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: aliceRef, role: 'admin' }), { schemaVersion: 1, state: 'saved' });
    await x.settled('promoted');
    const [promote] = x.relay.used('PATCH');
    assert.deepEqual(Object.keys(promote.body), ['revision', 'members'], 'only the roster: no state, no permissions');
    assert.deepEqual(promote.body, { revision: 1, members: [{ aci: x.own, role: 'admin' }, { aci: alice, role: 'admin' }, { aci: bob, role: 'member' }] }, 'the FULL replacement roster at the held revision');
    assert.deepEqual([x.group(id).revision, x.group(id).members], [2, x.relay.groups.get(id).members], 'applied exactly as the relay holds it');
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: aliceRef, role: 'admin' }), { schemaVersion: 1, state: 'unchanged' }, 'the same role again sends nothing');
    assert.deepEqual(await x.call('groups.removeMember', { ref, memberRef: bobRef }), { schemaVersion: 1, state: 'saved' });
    await x.settled('removed');
    assert.deepEqual(x.relay.used('PATCH').map((c) => c.body), [promote.body, { revision: 2, members: [{ aci: x.own, role: 'admin' }, { aci: alice, role: 'admin' }] }]);
    assert.deepEqual([x.group(id).revision, x.group(id).members], [3, x.relay.groups.get(id).members]);
    const after = await roster(x, ref);
    assert.deepEqual(after.rows.map((r) => [r.name, r.role]), [['You', 'admin'], ['Alice Liddell', 'admin']], 'the members list reads the applied roster');
    assert.equal(after.m.soleAdmin, false);
    assert.equal(syncSends(x), sync, 'no account-sync document of any kind left for this account\'s devices');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 permissions: an admin\'s permission change PATCHes the whole permissions at the held revision and the members view reads it back', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x), sync = syncSends(x);
    assert.equal((await x.call('groups.members', { ref })).permissions, 'addMembers:members sendMessages:members editInfo:admins pinMessages:admins');
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'sendMessages', level: 'admins' }), { schemaVersion: 1, state: 'saved' });
    await x.settled('permission');
    assert.deepEqual(x.relay.used('PATCH').map((c) => c.body), [{ revision: 1, permissions: { ...defaultPermissions, sendMessages: 'admins' } }]);
    assert.deepEqual([x.group(id).permissions, x.group(id).revision], [x.relay.groups.get(id).permissions, 2]);
    assert.equal((await x.call('groups.members', { ref })).permissions, 'addMembers:members sendMessages:admins editInfo:admins pinMessages:admins');
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'sendMessages', level: 'admins' }), { schemaVersion: 1, state: 'unchanged' });
    assert.equal(x.relay.used('PATCH').length, 1);
    assert.equal(syncSends(x), sync, 'permission changes travel only as the relay\'s revisioned record: no account-sync kind');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 stale: a 409 re-reads the record once, applies the newer roster and permissions and answers stale; made again it lands', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x), held = x.relay.groups.get(id);
    // Another admin changed the group meanwhile: Bob promoted, editInfo opened to members, revision 5.
    held.members = held.members.map((m) => (m.aci === bob ? { ...m, role: 'admin' } : m)); held.permissions = { ...held.permissions, editInfo: 'members' }; held.revision = 5;
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' }), { schemaVersion: 1, state: 'stale' });
    await x.settled('stale');
    assert.deepEqual([x.group(id).revision, x.group(id).members, x.group(id).permissions], [5, held.members, held.permissions], 'the relay\'s newer record applied');
    const { m, rows } = await roster(x, ref);
    assert.equal(rowOf(rows, 'Someone').role, 'admin'); assert.match(m.permissions, /editInfo:members/);
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' }), { schemaVersion: 1, state: 'saved' });
    await x.settled('again');
    assert.deepEqual(x.relay.used('PATCH').map((c) => c.body.revision), [1, 5]);
    assert.equal(x.relay.groups.get(id).permissions.pinMessages, 'members');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1 failure words: the relay\'s 403 is forbidden, its 400 refused, an unreachable relay offline; nothing is applied', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x), aliceRef = rowOf((await roster(x, ref)).rows, 'Alice Liddell').memberRef, before = x.group(id);
    for (const [mode, state] of [['forbidden', 'forbidden'], ['down', 'offline']]) {
      x.relay.mode.patch = mode;
      assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: aliceRef, role: 'admin' }), { schemaVersion: 1, state }, mode);
    }
    x.relay.mode.patch = 'ok';
    // The relay already holds Alice as an admin at the SAME revision: the change leaves the group as it is (group-store.ts invalid, 400).
    const held = x.relay.groups.get(id);
    held.members = held.members.map((m) => (m.aci === alice ? { ...m, role: 'admin' } : m));
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: aliceRef, role: 'admin' }), { schemaVersion: 1, state: 'refused' });
    await x.settled('failures');
    assert.equal(x.relay.used('PATCH').length, 3, 'each reached the relay: forbidden, (offline never answered), refused');
    assert.deepEqual(x.group(id), before, 'nothing applied');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2: Leave PATCHes the roster without this account; the group is kept with NO member list and nothing of the roster is shown', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x), rows = (await roster(x, ref)).rows;
    assert.equal((await x.call('groups.setRole', { ref, memberRef: rowOf(rows, 'Alice Liddell').memberRef, role: 'admin' })).state, 'saved');
    await x.settled('promoted');
    const sync = syncSends(x);
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'left' });
    await x.settled('left');
    assert.deepEqual(x.relay.used('PATCH').at(-1).body, { revision: 2, members: [{ aci: alice, role: 'admin' }, { aci: bob, role: 'member' }] }, 'the roster without this account, at the held revision');
    assert.deepEqual(x.group(id).members, [], 'the applied group keeps no roster');
    assert.deepEqual(await x.call('groups.members', { ref }), { schemaVersion: 1, found: false, count: 0, role: 'none', canManage: false, canLeave: false, soleAdmin: false, permissions: '', digest: '' });
    assert.deepEqual(await x.call('groups.member', { ref, index: 0 }), { schemaVersion: 1, found: false, memberRef: '', name: '', role: '', you: false });
    const info = await x.call('groups.info', { ref });
    assert.deepEqual([info.role, info.membersLabel, info.canEdit], ['none', '0 members', false]);
    assert.deepEqual(await x.call('groups.removeMember', { ref, memberRef: rowOf(rows, 'Someone').memberRef }), { schemaVersion: 1, state: 'unavailable' }, 'off the roster: nothing to act on');
    assert.equal(x.relay.used('PATCH').length, 2, 'and nothing sent');
    assert.equal(syncSends(x), sync, 'no account-sync leave document (none is published): the phone reads the relay record');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 regression: after an applied leave, messages.send to the group writes and fetches nothing (zero group PUT, zero outbox entry)', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x);
    const sent = await x.f.call('messages.send', { ref, text: 'before-leave-text', quoteRef: '' });
    await x.settled('positive control');
    assert.equal(sent.sent, true); assert.equal(x.f.groupPuts(id).length, 1, 'a member sends: ONE group batch (the control)');
    const rows = (await roster(x, ref)).rows;
    assert.equal((await x.call('groups.setRole', { ref, memberRef: rowOf(rows, 'Alice Liddell').memberRef, role: 'admin' })).state, 'saved');
    assert.equal((await x.call('groups.leave', { ref })).state, 'left');
    await x.settled('left');
    const puts = x.f.h.puts.length, requests = x.f.h.requests.length;
    const after = await x.f.call('messages.send', { ref, text: 'after-leave-text', quoteRef: '' });
    await x.settled('refused send');
    assert.deepEqual([after.sent, after.state], [false, 'unsupported']);
    assert.equal(x.f.groupPuts(id).length, 1, 'zero PUT /v1/groups/<id>/messages after the leave');
    const written = x.f.h.puts.slice(puts);
    assert.deepEqual(written.filter((p) => p.id === 'outbox' || p.json.includes('after-leave-text')).map((p) => `${p.ns}/${p.id}`), [], 'zero outbox entry, the text written nowhere');
    assert.deepEqual(x.f.h.requests.slice(requests).map((r) => `${r.method} ${r.path}`), [], 'nothing fetched or sent');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 sole admin: leaving as the only admin of a group with other active members is refused locally (sole-admin), zero network', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x);
    assert.equal((await x.call('groups.members', { ref })).soleAdmin, true, 'the renderer is told before it asks');
    const net = x.f.h.requests.length;
    assert.deepEqual(await x.call('groups.leave', { ref }), { schemaVersion: 1, state: 'sole-admin' });
    const own = rowOf((await roster(x, ref)).rows, 'You');
    await assert.rejects(x.call('groups.removeMember', { ref, memberRef: own.memberRef }), /capability refused/, 'this account leaves only through Leave');
    await x.settled('sole admin');
    assert.equal(x.f.h.requests.length, net, 'ZERO network calls'); assert.deepEqual(x.relay.used('PATCH'), []);
    assert.equal(x.group(id).members.length, 3, 'still a member');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC2 last member: the last active member\'s leave deletes the group at the relay and leaves nothing listed of it here', async () => {
  const x = await groupsFixture();
  try {
    const { ref, id } = await created(x);
    for (const name of ['Alice Liddell', 'Someone']) {
      assert.equal((await x.call('groups.removeMember', { ref, memberRef: rowOf((await roster(x, ref)).rows, name).memberRef })).state, 'saved', name);
      await x.settled(`removed ${name}`);
    }
    assert.equal((await x.call('groups.members', { ref })).soleAdmin, false, 'alone: no one is left without an admin');
    assert.equal((await x.call('groups.leave', { ref })).state, 'left');
    await x.settled('last left');
    assert.deepEqual(x.relay.used('PATCH').at(-1).body.members, [], 'an empty roster');
    assert.deepEqual([x.relay.deleted, x.relay.groups.has(id)], [[id], false], 'msgr-server deletes the group');
    assert.deepEqual(x.group(id).members, []);
  } finally { await x.cleanup(); }
});
