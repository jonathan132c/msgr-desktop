// MSGR-15.5-DESKTOP AC1 / AC2 (the admin half) through the production capability dispatcher: an authorized admin creates, resets and
// disables an invite link, switches admin approval and approves or refuses a pending joiner; every unauthorized change is refused in main
// with ZERO requests. The linked desktop (this account the Book club's admin), Alice (a real libsignal device with two devices) and Bob
// are composed as main.ts composes them (fixtures/groups/state.mjs over fixtures/messages/harness.mjs): the production groups-invite.ts
// over groups-members.ts's kit, groups-ports.ts, messages.ts pinLane() (the durable groupKey hand-off), the real encrypted store. Only the
// relay (msgr-server's group routes, fixtures/groups/relay.mjs incl. invite-link and join) and the clock are controlled. Every wait is on a
// production settled() signal, bounded and named. Signal first: every clause here is red on the base (no groups.invite channel at all);
// the retained pre-fix run is fixtures/groups/retained/msgr-15-5-prefix-red.log, the broken candidate without the stored-roster admin
// check on approve goes red on R-a (fixtures/groups/retained/msgr-15-5-broken-candidate.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeGroupKeyDocument } from '../dist/main/groups-codec.js';
import { randomUUID } from 'node:crypto';
import { approveRecordId, inviteRecordId, maxJournalEntries } from '../dist/main/groups-invite-records.js';
import { alice, bookClub, bookClubKey, groupsFixture, inviteOrigin } from './fixtures/groups/state.mjs';

const refused = /refused/;
async function withGroup(body, options) {
  const g = await groupsFixture(options);
  try { await body(g, await g.ref('Book club')); } finally { await g.cleanup(); }
}
const net = (g) => g.f.h.requests.length;
const keysTo = async (g, aci, device = 1) => (await g.f.reads(g.f.device(aci, device))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
const rowOf = async (g, ref, role) => (await g.call('groups.members', { ref, stamp: '' })).rows.find((r) => r.role === role);
const invite = (g, ref) => g.call('groups.invite', { ref });
const store = (g) => g.f.h.store();

test('MSGR-15.5 admin creates an invite link: ONE POST, the minted id stored sealed, the shown link is <origin>/g/<id>', async () => {
  await withGroup(async (g, ref) => {
    const approval = g.group(bookClub).inviteLinkApproval;
    assert.deepEqual(await invite(g, ref), { schemaVersion: 1, found: true, manage: true, enabled: false, approval, link: '' });
    const answer = await g.call('groups.inviteSet', { ref, action: 'create' });
    assert.deepEqual(answer, { schemaVersion: 1, state: 'saved' });
    assert.equal(g.relay.used('POST', `/v1/groups/${bookClub}/invite-link`).length, 1, 'exactly one POST invite-link');
    const [linkId] = [...g.relay.invites.keys()];
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)).linkId, linkId, 'the sealed record holds the minted id');
    assert.deepEqual(await invite(g, ref), { schemaVersion: 1, found: true, manage: true, enabled: true, approval, link: `${inviteOrigin}/g/${linkId}` });
  });
});

test('MSGR-15.5 reset replaces the link: a second POST, the stored and shown link change, the relay holds only the new one', async () => {
  await withGroup(async (g, ref) => {
    await g.call('groups.inviteSet', { ref, action: 'create' });
    const [first] = [...g.relay.invites.keys()];
    assert.equal((await g.call('groups.inviteSet', { ref, action: 'reset' })).state, 'saved');
    const ids = [...g.relay.invites.keys()];
    assert.equal(g.relay.used('POST', `/v1/groups/${bookClub}/invite-link`).length, 2);
    assert.deepEqual([ids.length, ids[0] === first], [1, false], 'the relay holds only the replacement');
    assert.equal((await invite(g, ref)).link, `${inviteOrigin}/g/${ids[0]}`);
  });
});

test('MSGR-15.5 disable forgets the link and the old one stops working: one mint whose id is discarded (the server has no revoke route)', async () => {
  await withGroup(async (g, ref) => {
    await g.call('groups.inviteSet', { ref, action: 'create' });
    const [shown] = [...g.relay.invites.keys()];
    assert.equal((await g.call('groups.inviteSet', { ref, action: 'disable' })).state, 'saved');
    assert.equal(g.relay.used('POST', `/v1/groups/${bookClub}/invite-link`).length, 2, 'disable mints once more (msgr-ios setInviteLink(enabled: false))');
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)).linkId, null, 'the replacement id is discarded');
    assert.deepEqual(await invite(g, ref), { schemaVersion: 1, found: true, manage: true, enabled: false, approval: g.group(bookClub).inviteLinkApproval, link: '' });
    assert.equal(g.relay.invites.has(shown), false, 'the link that was shown now answers 404');
    assert.equal(g.relay.invites.size, 1, 'the replacement stays live on the relay, known to nobody (a named gap)');
  });
});

test('MSGR-15.5 R-a: a forged approve / refuse / link change / approval switch by a member answers forbidden with ZERO requests', async () => {
  await withGroup(async (g, ref) => {
    await g.bookClubRole('member');
    const before = net(g), calls = g.relay.calls.length;
    const memberRef = 'b'.repeat(32);
    for (const [channel, payload] of [['groups.inviteSet', { ref, action: 'create' }], ['groups.inviteSet', { ref, action: 'disable' }], ['groups.inviteApproval', { ref, on: true }],
      ['groups.approve', { ref, memberRef }], ['groups.refuse', { ref, memberRef }]]) {
      assert.deepEqual(await g.call(channel, payload), { schemaVersion: 1, state: 'forbidden' }, `${channel} ${JSON.stringify(payload)}`);
    }
    assert.deepEqual(await invite(g, ref), { schemaVersion: 1, found: true, manage: false, enabled: false, approval: g.group(bookClub).inviteLinkApproval, link: '' }, 'a member sees no link and no controls');
    assert.equal(net(g), before, 'no request of any kind left');
    assert.equal(g.relay.calls.length, calls);
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)) ?? null, null, 'nothing stored');
  });
});

test('MSGR-15.5 relay 403 changes nothing: an admin demoted on the relay is forbidden and stores no link, applies no roster and sends no key', async () => {
  await withGroup(async (g, ref) => {
    const record = g.relay.groups.get(bookClub);
    record.members = record.members.map((m) => (m.aci === g.own ? { ...m, role: 'member' } : m));
    assert.deepEqual(await g.call('groups.inviteSet', { ref, action: 'create' }), { schemaVersion: 1, state: 'forbidden' });
    assert.equal(g.relay.used('POST', `/v1/groups/${bookClub}/invite-link`).length, 1, 'the relay was asked once and said no');
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)) ?? null, null);
    await g.addPending(alice);
    const pending = await rowOf(g, ref, 'pending');
    assert.deepEqual(await g.call('groups.approve', { ref, memberRef: pending.memberRef }), { schemaVersion: 1, state: 'forbidden' }, 'R-c: the relay\'s 403 for a demoted admin');
    await g.settled('demoted');
    assert.equal(g.group(bookClub).members.find((m) => m.aci === alice).role, 'pending', 'no roster applied');
    assert.deepEqual(await keysTo(g, alice), [], 'no key sent');
  });
});

test('MSGR-15.5 offline mint stores nothing: an unreachable relay and a lost answer are `offline`', async () => {
  await withGroup(async (g, ref) => {
    for (const mode of ['down', 'lost', 'error']) {
      g.relay.mode.invite = mode;
      assert.deepEqual(await g.call('groups.inviteSet', { ref, action: 'create' }), { schemaVersion: 1, state: 'offline' }, mode);
      assert.equal(store(g).get('inbox', inviteRecordId(bookClub)) ?? null, null, `${mode}: nothing stored`);
    }
    assert.equal((await invite(g, ref)).enabled, false);
  });
});

test('MSGR-15.5 the handler\'s 404 "no such group" is `gone` and starts the wipe; a router 404 is only offline', async () => {
  await withGroup(async (g, ref) => {
    g.relay.mode.invite = 'route-404';
    assert.equal((await g.call('groups.inviteSet', { ref, action: 'create' })).state, 'offline');
    assert.ok(g.group(bookClub), 'a route-not-found 404 is not a disband');
    g.relay.mode.invite = 'ok';
    g.relay.groups.delete(bookClub);
    assert.equal((await g.call('groups.inviteSet', { ref, action: 'create' })).state, 'gone');
    await g.settled('wiped');
    assert.equal(g.group(bookClub), undefined, 'the group is wiped');
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)) ?? null, null, 'no record names the wiped group');
  });
});

test('MSGR-15.5 the approval switch PATCHes {revision, inviteLinkApproval}; the same value again is unchanged with no request', async () => {
  await withGroup(async (g, ref) => {
    const revision = g.group(bookClub).revision, was = g.group(bookClub).inviteLinkApproval, on = !was;
    assert.deepEqual(await g.call('groups.inviteApproval', { ref, on }), { schemaVersion: 1, state: 'saved' });
    assert.deepEqual(g.relay.used('PATCH').map((c) => c.body), [{ revision, inviteLinkApproval: on }]);
    assert.equal(g.group(bookClub).inviteLinkApproval, on); assert.equal(g.group(bookClub).revision, revision + 1);
    assert.equal((await invite(g, ref)).approval, on);
    const before = net(g);
    assert.equal((await g.call('groups.inviteApproval', { ref, on })).state, 'unchanged');
    assert.equal(net(g), before, 'no request for a value already set');
    assert.equal((await g.call('groups.inviteApproval', { ref, on: was })).state, 'saved');
    assert.equal(g.relay.groups.get(bookClub).inviteLinkApproval, was);
  });
});

test('MSGR-15.5 approve admits the member and hands over the key once: one roster PATCH, one groupKey, the journal ends', async () => {
  await withGroup(async (g, ref) => {
    const revision = await g.addPending(alice), pending = await rowOf(g, ref, 'pending');
    assert.ok(pending, 'fixture: a pending joiner is listed');
    assert.deepEqual(await g.call('groups.approve', { ref, memberRef: pending.memberRef }), { schemaVersion: 1, state: 'saved' });
    await g.settled('approved');
    const patches = g.relay.used('PATCH');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].body, { revision, members: g.relay.groups.get(bookClub).members.map((m) => ({ aci: m.aci, role: m.role })) });
    assert.equal(patches[0].body.members.find((m) => m.aci === alice).role, 'member');
    assert.equal(g.group(bookClub).members.find((m) => m.aci === alice).role, 'member');
    assert.equal(g.group(bookClub).revision, revision + 1);
    const docs = await keysTo(g, alice);
    assert.equal(docs.length, 1, 'exactly one groupKey to the approved account');
    const decoded = decodeGroupKeyDocument(Buffer.from(JSON.stringify(docs[0]), 'utf8'));
    assert.equal(decoded.groupId, bookClub); assert.deepEqual(decoded.key, bookClubKey); assert.equal(decoded.revision, revision + 1);
    assert.equal(store(g).get('inbox', approveRecordId) ?? null, null, 'the approval journal ended');
  });
});

test('MSGR-15.5 approve hand-off resumes once: a down message lane keeps the journal, resume() sends the key once', async () => {
  await withGroup(async (g, ref) => {
    await g.addPending(alice);
    g.dialog.laneDown = true;
    assert.equal((await g.call('groups.approve', { ref, memberRef: (await rowOf(g, ref, 'pending')).memberRef })).state, 'saved');
    assert.equal(store(g).get('inbox', approveRecordId).pending.length, 1, 'the key is owed');
    assert.deepEqual(await keysTo(g, alice), []);
    assert.equal(await g.invites.resume(), 0, 'still down: still owed');
    g.dialog.laneDown = false;
    assert.equal(await g.invites.resume(), 1); await g.settled('resumed');
    assert.equal((await keysTo(g, alice)).length, 1);
    assert.equal(store(g).get('inbox', approveRecordId) ?? null, null);
    assert.equal(await g.invites.resume(), 0); await g.settled('resumed again');
    assert.equal((await keysTo(g, alice)).length, 0, 'never a second key');
  });
});

test('MSGR-15.5 replayed approve is unchanged: zero requests and no second key; a non-pending target is refused as unchanged / invalid', async () => {
  await withGroup(async (g, ref) => {
    await g.addPending(alice);
    const pending = await rowOf(g, ref, 'pending');
    await g.call('groups.approve', { ref, memberRef: pending.memberRef }); await g.settled('approved');
    assert.equal((await keysTo(g, alice)).length, 1);
    const before = net(g);
    assert.equal((await g.call('groups.approve', { ref, memberRef: pending.memberRef })).state, 'unchanged');
    const bobRow = (await g.call('groups.members', { ref, stamp: '' })).rows.find((r) => r.role === 'member' && !r.mine && r.memberRef !== pending.memberRef);
    assert.equal((await g.call('groups.refuse', { ref, memberRef: bobRow.memberRef })).state, 'invalid', 'refuse takes only a pending row');
    assert.equal(net(g), before, 'no request');
    await g.settled('replayed');
    assert.equal((await keysTo(g, alice)).length, 0, 'no second key');
    await assert.rejects(g.call('groups.approve', { ref, memberRef: 'c'.repeat(32) }), refused, 'a memberRef matching nobody refuses whole');
  });
});

test('MSGR-15.5 refuse drops the pending joiner without a key', async () => {
  await withGroup(async (g, ref) => {
    const revision = await g.addPending(alice), pending = await rowOf(g, ref, 'pending');
    assert.deepEqual(await g.call('groups.refuse', { ref, memberRef: pending.memberRef }), { schemaVersion: 1, state: 'saved' });
    await g.settled('refused');
    assert.equal(g.relay.used('PATCH')[0].body.revision, revision);
    assert.equal(g.relay.groups.get(bookClub).members.some((m) => m.aci === alice), false);
    assert.equal(g.group(bookClub).members.some((m) => m.aci === alice), false);
    assert.deepEqual(await keysTo(g, alice), []); assert.deepEqual(await keysTo(g, alice, 2), []);
    assert.equal(store(g).get('inbox', approveRecordId) ?? null, null);
  });
});

test('MSGR-15.5 a stale approve (the relay moved on) does ONE re-GET, answers stale and sends no key', async () => {
  await withGroup(async (g, ref) => {
    await g.addPending(alice);
    const pending = await rowOf(g, ref, 'pending');
    g.relay.groups.get(bookClub).revision += 1; // another computer changed the group first
    assert.equal((await g.call('groups.approve', { ref, memberRef: pending.memberRef })).state, 'stale');
    await g.settled('stale');
    assert.equal(g.relay.used('GET', `/v1/groups/${bookClub}`).length, 1, 'ONE re-GET');
    assert.deepEqual(await keysTo(g, alice), [], 'no key');
    assert.equal(store(g).get('inbox', approveRecordId) ?? null, null);
  });
});

test('MSGR-15.5 a full approval journal refuses approve before the PATCH: unavailable, nothing written, the wipe still reads it', async () => {
  await withGroup(async (g, ref) => {
    await g.addPending(alice);
    const pending = await rowOf(g, ref, 'pending'), owed = Array.from({ length: maxJournalEntries }, () => ({ groupId: randomUUID(), aci: randomUUID(), revision: 1 }));
    await store(g).put('inbox', approveRecordId, { format: 'msgr-group-approve/1', pending: owed });
    assert.equal((await g.call('groups.approve', { ref, memberRef: pending.memberRef })).state, 'unavailable');
    assert.deepEqual(g.relay.used('PATCH'), [], 'no PATCH');
    assert.equal(store(g).get('inbox', approveRecordId).pending.length, maxJournalEntries, 'nothing written');
    assert.equal(g.group(bookClub).members.find((m) => m.aci === alice).role, 'pending');
    await g.f.groupWipe.wipe(bookClub); await g.settled('wiped');
    assert.equal(store(g).get('inbox', approveRecordId).pending.length, maxJournalEntries, 'the journal is still readable, so the wipe went through');
  });
});

test('MSGR-15.5 groups.setRole on a pending row stays invalid with zero requests (15.4 behaviour unchanged)', async () => {
  await withGroup(async (g, ref) => {
    await g.addPending(alice);
    const pending = await rowOf(g, ref, 'pending'), before = net(g);
    assert.equal((await g.call('groups.setRole', { ref, memberRef: pending.memberRef, role: 'admin' })).state, 'invalid');
    assert.equal(net(g), before);
  });
});

test('MSGR-15.5 the link record and journals are wiped with the group: no record names a wiped group', async () => {
  await withGroup(async (g, ref) => {
    await g.call('groups.inviteSet', { ref, action: 'create' });
    await g.addPending(alice);
    g.dialog.laneDown = true;
    await g.call('groups.approve', { ref, memberRef: (await rowOf(g, ref, 'pending')).memberRef });
    assert.equal(store(g).get('inbox', approveRecordId).pending.length, 1);
    await g.f.groupWipe.wipe(bookClub); await g.settled('wiped');
    assert.equal(store(g).get('inbox', inviteRecordId(bookClub)) ?? null, null);
    assert.equal(store(g).get('inbox', approveRecordId) ?? null, null);
  });
});
