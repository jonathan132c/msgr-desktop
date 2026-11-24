// MSGR-15.7-DESKTOP AC1 / AC2 disclosure gates, driven by the BLOCK ACTION itself (the production chat-block.ts over the
// MSGR-2.5 block routes and the account sync's emit, fixtures/block/state.mjs blockService) over the REAL message path
// (fixtures/messages/harness.mjs: messages.ts, typing.ts, receipts.ts over the encrypted store, real libsignal peers, the real
// outbox / delivery session). Each gate is paired with its post-Unblock positive control in the same test: Block stops message,
// typing and receipt disclosure to the peer and refuses its envelopes before decryption; Unblock restores future delivery.
// Calls are not built on desktop (named gap in contracts/msgr-15-7-desktop.yaml). Every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxNamespace, mailboxNamespace, outboxRecordId } from '../dist/main/outbox.js';
import { typingResendMs } from '../dist/main/typing.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { blockServer, blockService } from './fixtures/block/state.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell';
// The session/outbox record and the sent-history segments (MSGR-11.120-DESKTOP: inbox/outbox-sent-*), so a sent entry shows too.
const outboxRecord = (f) => JSON.stringify([f.h.store().get(mailboxNamespace, outboxRecordId) ?? null,
  ...f.h.store().ids(inboxNamespace).filter((id) => id.startsWith('outbox-sent-')).sort().map((id) => [id, f.h.store().get(inboxNamespace, id)])]);
const toAlice = (f, from) => f.h.requests.slice(from).filter((r) => r.path === `/v1/messages/${alice}` || r.path.startsWith(`/v1/keys/${alice}/`));
/** The Block service as main.ts composes it over this harness, with msgr-server's block routes at its edge. */
async function withBlock(options) {
  const f = await messagesFixture(options);
  const server = blockServer(f.h), blocks = blockService(f.h), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  const ref = await f.ref(ALICE);
  const act = async (name, work) => { const o = await work(); await blocks.settled(); await f.settled(name); return o; };
  return { f, server, blocks, a1, ref, block: () => act('blocked', () => blocks.block(ref)), unblock: () => act('unblocked', () => blocks.unblock(ref)) };
}

test('MSGR-15.7 AC1 messages: after Block nothing is sealed, fetched or queued for the peer and its envelope is refused before decryption; after Unblock both flow again', async () => {
  const { f, a1, block, unblock, ref, server } = await withBlock();
  try {
    assert.deepEqual(await block(), { done: true, state: 'done' });
    assert.deepEqual(server.calls, [['PUT', alice]], 'the server block list first');
    const net = f.h.requests.length, outbox = outboxRecord(f), decrypts = f.decrypts.length;
    assert.equal((await f.call('messages.send', { ref, text: 'quartz-block-outbound', quoteRef: '' })).state, 'unsupported', 'refused');
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 500, 'quartz-block-inbound'))]);
    assert.deepEqual(toAlice(f, net), [], 'no GET /v1/keys and no PUT to the blocked peer');
    assert.equal(outboxRecord(f), outbox, 'the session/outbox record is byte-identical');
    assert.equal(f.decrypts.slice(decrypts).some((d) => d.aci === alice), false, 'refused BEFORE decryption');
    assert.equal((await f.transcript(ALICE)).some((r) => r.text === 'quartz-block-inbound'), false, 'nothing recorded');
    // Positive control: the explicit Unblock restores future delivery both ways.
    assert.deepEqual(await unblock(), { done: true, state: 'done' });
    const sent = await f.call('messages.send', { ref, text: 'quartz-unblock-outbound', quoteRef: '' });
    await f.settled('sent after the unblock');
    assert.equal(sent.sent, true);
    for (const n of [1, 2]) assert.equal((await f.reads(f.device(alice, n))).filter((d) => String(d.text).includes('quartz-unblock-outbound')).length, 1, `Alice device ${n} decrypts it once`);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 400, 'quartz-unblock-inbound'))]);
    assert.ok((await f.transcript(ALICE)).some((r) => r.text === 'quartz-unblock-inbound'), 'her next message is recorded');
  } finally { await f.cleanup(); }
});

test('MSGR-15.7 AC1 typing: after Block typing.set reaches no relay edge and writes nothing; after Unblock the same call sends', async () => {
  const { f, block, unblock, ref } = await withBlock({ typing: true });
  try {
    await block();
    const net = f.h.requests.length, outbox = outboxRecord(f);
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    await f.settled('typed while blocked');
    assert.deepEqual(toAlice(f, net), [], 'no typing document leaves to the blocked peer');
    assert.equal(outboxRecord(f), outbox, 'the session/outbox record is byte-identical');
    await unblock();
    f.advance(typingResendMs);
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: true }, 'positive control');
    await f.settled('typed after the unblock');
    assert.ok(f.puts(alice).some((p) => p.status === 200), 'the started reached Alice');
  } finally { await f.cleanup(); }
});

test('MSGR-15.7 AC1 receipts: a blocked peer gets no delivery or read receipt (the read is still synced to this account); after Unblock receipts flow', async () => {
  const { f, a1, block, unblock, ref } = await withBlock();
  try {
    await f.h.phoneSends([events.privacySync(f.h.clock.now + 1, { readReceipts: true })]); await f.settled('read receipts on');
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 900, 'quartz-before-block'))]);
    assert.ok(f.puts(alice).length > 0, 'canary: an accepted, unblocked peer gets a delivery receipt');
    await block();
    const net = f.h.requests.length, own = f.h.requests.filter((r) => r.path === `/v1/messages/${f.h.ctx.aci}`).length;
    assert.deepEqual(await f.call('messages.read', { chatRef: ref }), { schemaVersion: 1, done: true });
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 800, 'quartz-while-blocked'))]);
    await f.settled('read while blocked');
    assert.deepEqual(toAlice(f, net), [], 'no read receipt and no delivery receipt to the blocked peer');
    assert.ok(f.h.requests.filter((r) => r.path === `/v1/messages/${f.h.ctx.aci}`).length > own, 'the read is synced to this account\'s own devices');
    await unblock();
    const after = f.h.requests.length;
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 700, 'quartz-after-unblock'))]);
    assert.ok(toAlice(f, after).some((r) => r.method === 'PUT'), 'positive control: a delivery receipt goes again');
  } finally { await f.cleanup(); }
});
