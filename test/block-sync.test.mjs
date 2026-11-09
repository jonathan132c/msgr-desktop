// MSGR-15.7-DESKTOP NAMED REGRESSION R1 (stale snapshot after an Unblock): THE block rule (messages-policy.ts blockDecides) lets
// the converged block:<aci> key decide whenever one exists, so a later phone snapshot still carrying blocked: true can no longer
// defeat a NEWER Unblock (block:<aci> '0'), on any reader: the requests list (chats.ts), the send path (messages.ts send),
// the receive path (messages.ts authorize) and the receipt / typing senders that share blockedDirect. Before the fix every
// reader ORed the snapshot's flag with the key, so the stale flag re-blocked an unblocked peer: this suite is written ONLY over
// modules the base already has (the block / unblock arrive as the phone's published blockSyncs through the production
// reducer, the stale flag through the production initial-sync merge), so its pre-fix run is red on the assertions themselves
// (fixtures/block/prefix-red.mjs, retained under fixtures/block/retained/). The positive controls keep a key-less peer's flag
// deciding, and a newer Block still beating a stale unblocked snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedDirect } from '../dist/main/messages-policy.js';
import { requestsFixture, requestsSnapshot, dora, refs } from './fixtures/requests/state.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';

const block = (timestamp, peerAci, blocked) => ({ v: 1, kind: 'blockSync', timestamp, peerAci, blocked });
const ALICE = 'Alice Liddell';

test('MSGR-15.7 R1: a later snapshot still saying blocked does not relist-block a request the phone UNBLOCKED (the newer key decides)', async () => {
  const f = await requestsFixture();
  try {
    const T = f.h.clock.now;
    await f.h.phoneSends([block(T, dora, true)]);
    assert.equal((await f.list()).some((r) => r.ref === refs.dora), false, 'canary: blocked, the request leaves the list');
    await f.h.phoneSends([block(T + 10, dora, false)]);
    assert.ok((await f.list()).some((r) => r.ref === refs.dora), 'canary: unblocked, it is listed again');
    // The phone's stale snapshot (built before the unblock) still carries blocked: true for Dora.
    await f.snapshot(requestsSnapshot({ 'conv-dora': { blocked: true } }));
    assert.equal(f.h.store().get('profile', 'linked-state').conversations.find((c) => c.id === 'conv-dora').blocked, true, 'canary: the stale flag did land');
    assert.ok((await f.list()).some((r) => r.ref === refs.dora), 'the newer Unblock still wins: Dora stays a listed request');
  } finally { await f.cleanup(); }
});

test('MSGR-15.7 R1 control: with no blockSync ever naming the peer the snapshot flag decides, and a newer Block beats a stale unblocked snapshot', async () => {
  const f = await requestsFixture();
  try {
    await f.snapshot(requestsSnapshot({ 'conv-dora': { blocked: true } }));
    assert.equal((await f.list()).some((r) => r.ref === refs.dora), false, 'key-less: the synced flag blocks');
    await f.snapshot(requestsSnapshot());
    assert.ok((await f.list()).some((r) => r.ref === refs.dora));
    await f.h.phoneSends([block(f.h.clock.now, dora, true)]);
    await f.snapshot(requestsSnapshot({ 'conv-dora': { blocked: false } }));
    assert.equal((await f.list()).some((r) => r.ref === refs.dora), false, 'the newer Block holds against a stale unblocked snapshot');
  } finally { await f.cleanup(); }
});

test('MSGR-15.7 R1: after the phone unblocks Alice, a stale blocked snapshot neither refuses a send to her nor her next message', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now, ref = await f.ref(ALICE);
    await f.h.phoneSends([block(T, alice, true)]);
    assert.equal((await f.call('messages.send', { ref, text: 'quartz-r1-while-blocked', quoteRef: '' })).state, 'unsupported', 'canary: blocked, nothing is sent');
    await f.h.phoneSends([block(T + 10, alice, false)]);
    // The phone's snapshot built before the unblock still says Alice is blocked (the production initial-sync merge lands it).
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    for (const c of state.conversations) if (c.kind === 'direct' && c.recipientAci === alice) c.blocked = true;
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 50 })));
    assert.equal(f.h.store().get('profile', 'linked-state').conversations.find((c) => c.recipientAci === alice).blocked, true, 'canary: the stale flag did land');
    assert.equal(blockedDirect({ ctx: f.h.context(), store: f.h.store() }, alice), false, 'the send policy reads the newer Unblock');
    const sent = await f.call('messages.send', { ref, text: 'quartz-r1-after-unblock', quoteRef: '' });
    await f.settled('sent after the unblock');
    assert.equal(sent.sent, true, 'the send is taken');
    assert.ok(f.puts(alice).some((p) => p.status === 200), 'it reached Alice\'s devices');
    const d = f.device(alice);
    await f.pairWith(d);
    await f.deliver([await f.frame(d, textDoc(f.h.clock.now - 1000, 'quartz-r1-from-alice'))]);
    assert.ok((await f.transcript(ALICE)).some((r) => r.text === 'quartz-r1-from-alice'), 'her next message is authorized and recorded');
  } finally { await f.cleanup(); }
});
