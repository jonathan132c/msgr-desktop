// MSGR-33.5-DESKTOP AC3 through the production capability dispatcher: an admin's confirmed Disband. The linked desktop, the phone, a second own
// device, the other members and Alice are real libsignal devices over the real encrypted store; the production disband service
// (group-disband-send.ts), group client (groups-ports.ts delete), message path (messages.ts pinLane: the durable 1:1 outbox entries), own-device
// sessions, delivery session and THE wipe routine (group-wipe.ts) are composed as main.ts composes them (fixtures/groups/state.mjs over
// fixtures/messages/harness.mjs). Only the relay (the HTTP edge: msgr-server's group routes, transcribed in fixtures/groups/relay.mjs, and its
// message routes) and the clock are controlled. Every recipient device has answered this computer once (twoWay), so libsignal's ordinary form is
// a SignalMessage and every item is literally envelope type `ciphertext`. Every wait is on a production settled() signal, bounded and named.
// Signal first (MSGR-33.5 fix-cause): every clause here is red on the base (no groups.disband channel); the retained pre-fix run is
// fixtures/groups/retained/msgr-33-5-prefix-red.log, and the broken candidate without the own-device lane goes red on the own-devices test
// (fixtures/groups/retained/msgr-33-5-broken-candidate.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeGroupDisband } from '../dist/main/messages-codec.js';
import { readMessagesProgress } from '../dist/main/messages-progress.js';
import { unpad } from '../dist/main/sync-codec.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, assertWiped, controls, disbandText, groupId, held, noDirectSideEffects, seedBookClub, twoWay } from './fixtures/groups/disband.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';

const requests = (g, from) => g.f.h.requests.slice(from);
/** A fixture with the group seeded through production paths and every recipient two-way; `body` gets (g, ctx, who) with `who` = {peers, own}. */
async function withDisband(body, { aliceInGroup = false, ownOthers = 1 } = {}) {
  const g = await groupsFixture({ extraMembers: 1, ownOthers, aliceInGroup });
  try {
    const ctx = await seedBookClub(g), f = g.f;
    const roster = g.group(groupId).members.filter((m) => m.role !== 'pending' && m.aci !== g.own).map((m) => m.aci);
    const peers = roster.flatMap((aci) => f.accounts.get(aci));
    for (const d of peers) await twoWay(f, d);
    const own = f.h.live.filter((d) => d.deviceId !== f.h.ctx.deviceId);
    for (const d of own.filter((x) => x.deviceId !== 1)) await twoWay(f, d);
    // Every earlier item is read first, so what is read after the disband is exactly what it sent.
    for (const d of peers) await f.reads(d);
    for (const d of own) await f.h.reads(d);
    await body(g, ctx, { roster, peers, own });
  } finally { await g.cleanup(); }
}
/** The unread items of one PUT /v1/messages/<aci> addressed to `device`, as {type} (this device's registration id), after `skip` earlier PUTs. */
const itemsTo = (f, device, skip = 0) => f.puts(device.aci).slice(skip).filter((p) => p.status === 200)
  .flatMap((p) => p.body.messages.filter((m) => m.destinationDeviceId === device.deviceId && m.destinationRegistrationId === device.registrationId).map((m) => ({ type: m.type })));

test('MSGR-33.5 AC3: one DELETE, then one groupDisband 1:1 (type ciphertext, PUT /v1/messages/aci) to every device of every other roster member; the store holds nothing of the group', async () => {
  await withDisband(async (g, ctx, who) => {
    const f = g.f, control = await controls(g), side = await noDirectSideEffects(g), net = f.h.requests.length;
    const putsBefore = new Map([...who.peers.map((d) => d.aci), f.h.ctx.aci].map((aci) => [aci, f.puts(aci).length])), groupPutsBefore = f.groupPuts(groupId).length;
    const answer = await g.call('groups.disband', { ref: ctx.ref });
    await g.settled('disbanded');
    assert.deepEqual(answer, { schemaVersion: 1, state: 'disbanded' });
    const sent = requests(g, net);
    assert.equal(g.relay.used('DELETE', `/v1/groups/${groupId}`).length, 1, 'exactly one DELETE /v1/groups/<id>');
    assert.equal(sent.findIndex((r) => r.method === 'DELETE'), 0, 'the DELETE came before everything else');
    assert.ok(sent.filter((r) => r.method === 'PUT').length >= who.peers.length, 'the documents followed it');
    const stamps = new Set(), types = {};
    for (const d of who.peers) {
      const read = await f.reads(d), docs = read.filter((x) => JSON.parse(x.text).kind === 'groupDisband');
      assert.equal(docs.length, 1, `device ${d.aci}.${d.deviceId} read exactly one groupDisband`);
      types[`${d.aci}.${d.deviceId}`] = read.map((x) => x.type);
      const doc = JSON.parse(docs[0].text);
      assert.deepEqual(Object.keys(doc), ['groupId', 'kind', 'timestamp', 'v'], 'the producer\'s sorted key order');
      assert.equal(docs[0].text, disbandText(groupId, doc.timestamp), 'exactly the vector shape of docs/content-schema.md');
      assert.equal(unpad(encodeGroupDisband(groupId, doc.timestamp)).toString('utf8'), docs[0].text, 'the shared codec\'s bytes, unchanged');
      stamps.add(doc.timestamp);
    }
    assert.equal(stamps.size, 1, 'ONE document: every device got the same timestamp');
    assert.deepEqual(types, Object.fromEntries(who.peers.map((d) => [`${d.aci}.${d.deviceId}`, ['ciphertext']])), 'one item each, envelope type ciphertext');
    // This account's other devices (the phone and the second one) are recipients too, the sending device never, each with the ordinary form.
    const ownItems = f.puts(f.h.ctx.aci).slice(putsBefore.get(f.h.ctx.aci)).filter((p) => p.status === 200).flatMap((p) => p.body.messages);
    assert.deepEqual(ownItems.map((m) => [m.destinationDeviceId, m.type]).sort(), who.own.map((d) => [d.deviceId, 'ciphertext']).sort());
    for (const d of who.own) {
      const docs = (await f.h.reads(d)).map((t) => JSON.parse(t)).filter((x) => x.kind === 'groupDisband');
      assert.deepEqual(docs.map((x) => x.timestamp), [...stamps], `own device ${d.deviceId} read exactly the one document`);
    }
    // 1:1 via PUT /v1/messages/<aci>: one more PUT per recipient account, none through the group route.
    for (const aci of new Set(who.peers.map((d) => d.aci))) assert.equal(f.puts(aci).length - putsBefore.get(aci), 1, `one PUT /v1/messages/${aci}`);
    assert.equal(f.groupPuts(groupId).length, groupPutsBefore, 'nothing went through the group route: every document is 1:1');
    // The store: no row or file of the group; the direct chat control and every direct side effect are untouched.
    await assertWiped(g, ctx);
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'nothing retained: every document was queued');
    assert.deepEqual(await controls(g), control);
    assert.deepEqual(await noDirectSideEffects(g), side, 'no 1:1 conversation, message request or notification was created');
  });
});

test('MSGR-33.5 AC3: every other own device gets the document too (a second one learned from the relay 409) and the sending device never does', async () => {
  await withDisband(async (g, ctx, who) => {
    const f = g.f, me = f.h.ctx.deviceId, third = f.h.ownDevice(me + 2);
    f.h.live.push(third); // linked while this computer ran: the stored own-device set cannot know it, only the relay's 409 says so
    const ownBefore = f.puts(f.h.ctx.aci).length;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), { schemaVersion: 1, state: 'disbanded' });
    await g.settled('own devices reached');
    const own = f.puts(f.h.ctx.aci).slice(ownBefore);
    assert.deepEqual(own.slice(-2).map((p) => p.status), [409, 200], 'the relay named the missing device, the corrected send was stored');
    const stored = own.at(-1).body, ids = (list) => list.map((d) => d.deviceId).sort((a, b) => a - b);
    assert.deepEqual(stored.messages.map((m) => m.destinationDeviceId).sort((a, b) => a - b), ids([...who.own, third]), 'the phone, the second and the third device');
    for (const m of own.flatMap((p) => p.body.messages)) assert.notEqual(m.destinationDeviceId, me, 'the sending device is excluded, in the refused attempt too');
    for (const d of [...who.own, third]) {
      const docs = (await f.h.reads(d)).map((t) => JSON.parse(t)).filter((x) => x.kind === 'groupDisband');
      assert.equal(docs.length, 1, `own device ${d.deviceId} read exactly one groupDisband`);
      assert.equal(docs[0].groupId, groupId);
    }
    // Established sessions seal the ordinary SignalMessage; the third device's first message ever is libsignal's PreKeySignalMessage (`prekey`).
    const type = (d) => stored.messages.find((m) => m.destinationDeviceId === d.deviceId).type;
    assert.deepEqual([...who.own, third].map(type), [...who.own.map(() => 'ciphertext'), 'prekey']);
    assert.equal(g.relay.used('DELETE', `/v1/groups/${groupId}`).length, 1);
    assert.equal((await held(g, ctx)).group, false);
  });
});

test('MSGR-33.5 AC3: a member with two devices gets one groupDisband per device', async () => {
  await withDisband(async (g, ctx, who) => {
    const f = g.f, aliceDevices = f.accounts.get(alice), putsBefore = f.puts(alice).length;
    assert.equal(who.peers.filter((d) => d.aci === alice).length, 2, 'fixture: Alice is an active member with two devices');
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), { schemaVersion: 1, state: 'disbanded' });
    await g.settled('two devices reached');
    const sent = f.puts(alice).slice(putsBefore);
    assert.equal(sent.at(-1).status, 200, 'the relay stored it');
    assert.deepEqual(sent.at(-1).body.messages.map((m) => m.destinationDeviceId).sort(), [1, 2], 'ONE entry addressing both of her devices');
    for (const d of aliceDevices) {
      const docs = (await f.reads(d)).filter((x) => JSON.parse(x.text).kind === 'groupDisband');
      assert.equal(docs.length, 1, `Alice's device ${d.deviceId} read exactly one groupDisband`);
    }
  }, { aliceInGroup: true });
});

test('MSGR-33.5 AC3: a pending member of the stored roster is no recipient: no key fetch, no PUT', async () => {
  await withDisband(async (g, ctx) => {
    const f = g.f, pendingAci = '00000000-0000-4000-8000-0000000000fe', doc = JSON.parse(vector.snapshot);
    for (const group of doc.groups) for (const m of group.members) if (m.aci === vector.ownAci) m.aci = g.own;
    for (const group of doc.groups) if (group.groupId === groupId) group.members = [...g.group(groupId).members, { aci: pendingAci, role: 'pending' }];
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'), { timestamp: vector.timestamp + 5 })));
    await f.settled('pending member applied');
    assert.deepEqual(g.group(groupId).members.filter((m) => m.role === 'pending').map((m) => m.aci), [pendingAci], 'fixture: the stored roster names a pending member');
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), { schemaVersion: 1, state: 'disbanded' });
    await g.settled('pending skipped');
    assert.equal(f.h.requests.filter((r) => r.path.includes(pendingAci)).length, 0, 'nothing was requested for or sent to the pending member');
  });
});
