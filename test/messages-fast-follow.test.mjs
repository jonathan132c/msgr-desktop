// MSGR-11.79-DESKTOP fast-follow (review nits N1..N3 of MSGR-14.1-DESKTOP; tests named MSGR-11.79 N1..N3) through the production
// message path (fixtures/messages/harness.mjs: messages.ts over the real encrypted store, real libsignal peers, the production
// dispatcher). Only the network edge, the clock and the injected timer are controlled; every wait is a named, bounded signal.
// Kept apart from messages.test.mjs for the source-size gate. Pre-fix red run retained as
// fixtures/messages/retained/msgr-11-79-prefix-red.log (fixtures/messages/prefix-red-msgr-11-79.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as messagesApi from '../dist/main/messages.js';
import { storeDirName } from '../dist/main/device-store.js';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
import { within } from './fixtures/unlink/harness.mjs';

// Read through the namespace object, so this file still loads on the pre-fix base (no such exports there).
const { readMessagesProgress } = messagesApi;
const NS = messagesApi.messagesNamespace ?? 'profile', ID = messagesApi.messagesRecordId, LEGACY_ID = messagesApi.legacyMessagesRecordId ?? 'messages';
const FAILED_COOL_DOWN = messagesApi.failedRetryMs ?? 30_000, FIRST_FETCH_WAIT = messagesApi.firstFetchWaitMs ?? 2000;
const ALICE = 'Alice Liddell', GROUP = 'Book club';
const profileBytes = (f) => readFile(join(f.h.linked.s.dir, storeDirName, 'profile.rec'));
/** The puts the message path itself made to (ns, id) (fixtures/messages/harness.mjs messagePuts). */
const putsOf = (f, ns, id) => f.messagePuts.filter((p) => p.ns === ns && p.id === id);

test('MSGR-11.79 N1 a received text moves the progress in ONE inbox/messages-progress record: the sealed profile file is left byte-identical', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1);
    await f.pairWith(a1);
    const before = { profile: await profileBytes(f), puts: f.messagePuts.length };
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'progress off the profile'))]);
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.text), ['progress off the profile'], 'recorded through the production path');
    const written = f.messagePuts.slice(before.puts);
    assert.deepEqual(written.filter((p) => p.ns === 'profile').map((p) => p.id), [], 'no profile record was re-sealed');
    assert.equal((await profileBytes(f)).equals(before.profile), true, 'profile.rec byte-identical');
    assert.ok(written.some((p) => p.ns === 'inbox' && p.id === 'messages-progress'), 'the progress (cursor, guid) went to inbox/messages-progress');
    assert.equal(readMessagesProgress(f.h.store()).cursor !== null, true, 'the cursor moved');
  } finally { await f.cleanup(); }
});

test('MSGR-11.79 N1 a progress record only in the legacy profile/messages layout is read, and the first save moves it to the inbox with ONE null tombstone', async () => {
  const f = await messagesFixture({ aliceDevices: 2 });
  try {
    const store = f.h.store();
    assert.equal(store.get('inbox', 'messages-progress'), undefined, 'precondition: no inbox record yet');
    // The earlier layout, as a pre-fix build wrote it: Alice's device set already corrected to both devices.
    const legacy = { ...readMessagesProgress(store), devices: { [alice]: [1, 2] } };
    await store.put('profile', LEGACY_ID, legacy);
    assert.deepEqual(readMessagesProgress(store).devices, { [alice]: [1, 2] }, 'the legacy record is read');
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'over the legacy set', quoteRef: '' });
    await f.settled('sent over the legacy record');
    assert.equal(sent.state, 'queued');
    assert.deepEqual(f.puts(alice).map((p) => [p.status, p.body.messages.map((m) => m.destinationDeviceId)]), [[200, [1, 2]]], 'addressed from the legacy device set, no 409');
    const moved = store.get('inbox', 'messages-progress');
    assert.deepEqual([moved?.devices?.[alice], moved?.sends], [[1, 2], 1], 'the inbox record carries the migrated state');
    assert.deepEqual(putsOf(f, 'profile', LEGACY_ID).map((p) => p.json), ['null'], 'the legacy record tombstoned ONCE');
    assert.equal(store.get('profile', LEGACY_ID), null);
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'after the move', quoteRef: '' });
    await f.settled('second send');
    assert.equal(putsOf(f, 'profile', LEGACY_ID).length, 1, 'later saves never touch the legacy id');
    assert.equal(readMessagesProgress(store).sends, 2);
  } finally { await f.cleanup(); }
});

test('MSGR-11.79 N1 an off-schema inbox/messages-progress record fails closed and is never overwritten (a send waits, a receive writes nothing)', async () => {
  const f = await messagesFixture();
  try {
    const store = f.h.store(), bogus = { format: 'msgr-messages/0', devices: 'tampered' };
    await store.put('inbox', 'messages-progress', bogus);
    assert.throws(() => readMessagesProgress(store), /message state unreadable/);
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'over an unreadable record', quoteRef: '' });
    await f.settled('send over the off-schema record');
    assert.deepEqual([sent.sent, sent.state], [true, 'waiting'], 'nothing sealed or queued');
    assert.deepEqual(f.puts(alice), []);
    const a1 = f.device(alice, 1);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'not processed'))]);
    assert.deepEqual(store.get('inbox', 'messages-progress'), bogus, 'never overwritten');
    assert.deepEqual([putsOf(f, 'inbox', 'messages-progress'), putsOf(f, 'profile', LEGACY_ID)], [[], []], 'the message path wrote no progress record');
    assert.equal(f.messages.refusals().unavailable >= 1, true, 'the receive was refused as unavailable');
  } finally { await f.cleanup(); }
});

test('MSGR-11.79 N2 a retained text that failed for a non-offline reason cools down: a 200 inside it retries nothing; its expiry and (separately) a reconnect each retry it', async () => {
  const f = await messagesFixture();
  try {
    const failed = () => f.messages.refusals()['session-failed'];
    f.peersDown(true); // no peer session layer: the send fails with kind `other`, not offline
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'no session layer', quoteRef: '' });
    await f.settled('send without a session layer');
    assert.deepEqual([sent.state, failed(), readMessagesProgress(f.h.store()).outbound.length], ['waiting', 1, 1], 'retained after one attempt');
    // (a) 200 answers inside the cool-down: the retained text is not tried again.
    for (const n of [1, 2]) f.messages.answered({ id: `message-probe-${n}`, destinationAci: alice }, { kind: 'sent' });
    await f.settled('200s inside the cool-down');
    assert.equal(failed(), 1, 'no retry inside the cool-down');
    // (b) the cool-down's expiry on the injected clock: the next 200 tries it once (and it cools down again, doubled).
    f.h.clock.now += FAILED_COOL_DOWN + 1;
    f.messages.answered({ id: 'message-probe-3', destinationAci: alice }, { kind: 'sent' });
    await f.settled('200 after the cool-down');
    assert.equal(failed(), 2, 'retried once the cool-down passed');
    f.h.clock.now += FAILED_COOL_DOWN + 1; // past the first wait, inside the doubled one
    f.messages.answered({ id: 'message-probe-4', destinationAci: alice }, { kind: 'sent' });
    await f.settled('200 inside the doubled cool-down');
    assert.equal(failed(), 2, 'the wait doubled');
    // (c) an explicit reconnect retries at once, whatever the cool-down: the text leaves.
    f.peersDown(false);
    await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.puts(alice).filter((p) => p.status === 200).length, 1, 'the retained text left on the reconnect');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, []);
  } finally { await f.cleanup(); }
});

test('MSGR-11.79 N3 a send whose peer bundle download stalls answers `waiting` within firstFetchWaitMs, frees the lane, and leaves once that same fetch completes', async () => {
  const f = await messagesFixture();
  let hold = null, gate = null;
  try {
    const b = f.device(bob);
    await f.pairWith(b);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    hold = f.holdFetches();
    const sending = f.call('messages.send', { ref: await f.ref(ALICE), text: 'behind a stalled download', quoteRef: '' });
    await within(hold.entered, 'the first bundle fetch reached the relay edge', 20_000);
    assert.equal(f.fetchWaits().length, 1, 'the first attempt armed its bounded wait on the injected timer');
    f.advance(FIRST_FETCH_WAIT);
    const answer = await within(sending, 'messages.send answered while the bundle download is still stalled', 20_000);
    assert.deepEqual([answer.sent, answer.state], [true, 'waiting']);
    assert.equal(readMessagesProgress(f.h.store()).outbound.length, 1, 'the text is retained');
    // The lane is free: another chat's received group text is processed while Alice's fetch still hangs.
    const T = f.h.clock.now - 500;
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, groupId, content: await b.groupSeal(groupId, textDoc(T, 'not stuck behind it')) })]);
    assert.deepEqual((await f.transcript(GROUP)).map((r) => r.text), ['not stuck behind it']);
    assert.deepEqual(f.puts(alice), [], 'nothing sealed to Alice yet');
    // The stalled download completes: the retained text is re-tried with THAT bundle (no second request) and leaves.
    gate = f.h.holdNextPut(`/v1/messages/${alice}`);
    hold.release();
    await within(gate.entered, 'the retained text reached the relay once its bundle arrived', 20_000);
    gate.release(); await f.settled('delivered after the late bundle');
    const keyGets = f.h.requests.filter((r) => r.method === 'GET' && r.path === `/v1/keys/${alice}/1`).length;
    assert.equal(keyGets, 1, 'device 1\'s bundle was requested once');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, 1, 'sent once');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, []);
  } finally { hold?.release(); gate?.release(); await f.cleanup(); }
});

test('MSGR-11.79 N3 control: a fetch that answers within the wait seals at once (`queued`), arming nothing that outlives it', async () => {
  const f = await messagesFixture();
  try {
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'prompt bundle', quoteRef: '' });
    await f.settled('sent');
    assert.equal(sent.state, 'queued');
    assert.deepEqual(f.fetchWaits(), [], 'every wait was cancelled when its fetch settled');
  } finally { await f.cleanup(); }
});
