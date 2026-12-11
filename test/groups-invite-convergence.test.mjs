// MSGR-15.5-DESKTOP AC2 (convergence): approve / refuse / replay converge once. Linked computers and the phone converge on the SERVER record
// (no account-sync kind is published for group membership), so the scenarios are what one computer sees when another has already acted:
//   - a computer holding a STALE copy of the group (the pending row still pending) approving the row another computer already approved gets
//     the relay's 409, does ONE re-GET, applies the fresher record and answers `stale`: no second PATCH lands and NO second key is sent;
//   - a groupKey replayed (the same envelope again, or the same key under a new guid) after the group was applied changes nothing, and a
//     group the phone already synced into the linked state is never rewritten by the joiner's verification (apply-once).
// The admin side runs over fixtures/groups/state.mjs (this account the Book club admin, Alice a real two-device peer); the joiner side is the
// same fixture with an invite group. Every wait is on a production settled() signal, bounded and named. Signal first: red on the base (no
// groups.approve / groups.join); the broken candidate without apply-once goes red on the replay test (msgr-15-5-broken-candidate.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { joinRecordId } from '../dist/main/groups-invite-records.js';
import { readApplied } from '../dist/main/sync.js';
import { alice, bookClub, groupsFixture } from './fixtures/groups/state.mjs';

const keysTo = async (g, aci, device = 1) => (await g.f.reads(g.f.device(aci, device))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
const paired = async (g, device) => { if (!device.hasSession(g.f.me())) await g.f.pairWith(device); return device; };

test('MSGR-15.5 a second computer approving the same row answers stale: ONE re-GET, no second PATCH landing, no second key', async () => {
  const g = await groupsFixture();
  try {
    const ref = await g.ref('Book club'), before = readApplied(g.f.h.store()).groups.find((x) => x.groupId === bookClub);
    await g.addPending(alice);
    const stale = readApplied(g.f.h.store()).groups.find((x) => x.groupId === bookClub);
    const pending = (await g.call('groups.members', { ref, stamp: '' })).rows.find((r) => r.role === 'pending');
    assert.equal((await g.call('groups.approve', { ref, memberRef: pending.memberRef })).state, 'saved'); // computer A
    await g.settled('A approved');
    assert.equal((await keysTo(g, alice)).length, 1, 'A sent the key');
    assert.equal((await keysTo(g, alice, 2)).length, 1, 'to each of Alice\'s devices once (the relay\'s 409 added the second)');
    // Computer B still holds the copy from before A's approval: the pending row, the old revision.
    await g.f.h.sync.exclusive(async () => {
      const applied = readApplied(g.f.h.store());
      await g.f.h.store().put('profile', 'linked-state', { ...applied, groups: applied.groups.map((x) => (x.groupId === bookClub ? stale : x)) });
    });
    const patches = g.relay.used('PATCH').length, gets = g.relay.used('GET', `/v1/groups/${bookClub}`).length;
    const again = (await g.call('groups.members', { ref, stamp: '' })).rows.find((r) => r.role === 'pending');
    assert.equal((await g.call('groups.approve', { ref, memberRef: again.memberRef })).state, 'stale');
    await g.settled('B stale');
    assert.equal(g.relay.used('PATCH').length, patches + 1, 'B\'s one PATCH was answered 409');
    assert.equal(g.relay.used('GET', `/v1/groups/${bookClub}`).length, gets + 1, 'ONE re-GET');
    assert.equal(g.relay.groups.get(bookClub).members.find((m) => m.aci === alice).role, 'member', 'the relay still holds A\'s approval, once');
    assert.equal(readApplied(g.f.h.store()).groups.find((x) => x.groupId === bookClub).members.find((m) => m.aci === alice).role, 'member', 'the fresher record was applied');
    assert.equal(readApplied(g.f.h.store()).groups.find((x) => x.groupId === bookClub).revision, before.revision + 2, 'the joiner\'s pending row, then A\'s approval');
    assert.deepEqual(await keysTo(g, alice), [], 'no second key');
    assert.deepEqual(await keysTo(g, alice, 2), [], 'not to Alice\'s other device either');
  } finally { await g.cleanup(); }
});

test('MSGR-15.5 a replayed groupKey applies the group once: the same envelope, the same key under a new guid, and a group the phone already synced', async () => {
  const g = await groupsFixture();
  try {
    const invite = g.seedInviteGroup({ approval: true }), device = await paired(g, g.f.device(alice));
    const doc = { v: 1, kind: 'groupKey', groupId: invite.gid, key: invite.key.toString('base64'), revision: 1 };
    assert.equal((await g.call('groups.join', { link: invite.link })).state, 'pending');
    // The phone of this account joined too, so a snapshot already synced the group (a newer revision, its own name) before the key arrived.
    const synced = { groupId: invite.gid, key: invite.key.toString('base64'), revision: 9, name: 'Synced by phone', description: '', timerSeconds: 0,
      permissions: { addMembers: 'members', sendMessages: 'members', editInfo: 'admins', pinMessages: 'admins' }, inviteLinkApproval: false,
      members: [{ aci: g.own, role: 'member' }, { aci: alice, role: 'admin' }] };
    await g.f.h.sync.exclusive(async () => {
      const applied = readApplied(g.f.h.store());
      await g.f.h.store().put('profile', 'linked-state', { ...applied, groups: [...applied.groups, synced], conversations: [...applied.conversations,
        { id: `desktop-group-${invite.gid}`, kind: 'group', groupId: invite.gid, title: 'Synced by phone', timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }] });
    });
    const record = g.relay.groups.get(invite.gid);
    record.members = record.members.map((m) => (m.aci === g.own ? { ...m, role: 'member' } : m)); record.revision += 1;
    const frame = await g.f.frame(device, doc);
    await g.f.deliver([frame]); await g.settled('key offered');
    const held = () => readApplied(g.f.h.store()).groups.filter((x) => x.groupId === invite.gid);
    assert.equal(held().length, 1, 'ONE group');
    assert.deepEqual([held()[0].name, held()[0].revision], ['Synced by phone', 9], 'the synced record was not rewritten by the joiner\'s verification');
    assert.equal(g.f.h.store().get('inbox', joinRecordId) ?? null, null, 'the journal entry ended');
    const conversations = () => readApplied(g.f.h.store()).conversations.filter((c) => c.groupId === invite.gid).length;
    assert.equal(conversations(), 1);
    // The same envelope again (redelivered) and the same key under a new guid: the window is closed, nothing is decrypted into a group.
    const gets = g.relay.used('GET', `/v1/groups/${invite.gid}`).length;
    await g.f.deliver([frame]); await g.settled('redelivered');
    await g.f.deliver([await g.f.frame(device, doc)]); await g.settled('replayed under a new guid');
    assert.equal(held().length, 1); assert.equal(conversations(), 1); assert.equal(held()[0].revision, 9);
    assert.equal(g.relay.used('GET', `/v1/groups/${invite.gid}`).length, gets, 'no journal, so no further verification request');
  } finally { await g.cleanup(); }
});
