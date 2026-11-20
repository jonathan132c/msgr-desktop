// MSGR-11.104-DESKTOP (tests named MSGR-11.104; the MSGR-14.18-DESKTOP review nit): messages.ts seal() re-checks typing
// eligibility through chats.ts typingMayLeave() (the synced switch, the shared blockDecides rule and the listed direct chat,
// read fresh from the current records) instead of deriving the whole chat list (members()) and its drafts on every seal and
// 409/410 re-send. Split out of typing.test.mjs for the size gate; same production path (fixtures/messages/harness.mjs
// `typing: true`, real libsignal peers, the controlled relay fake, the production account-state reducers on the lane).
// Every wait is on a production signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { createChats } from '../dist/main/chats.js';
import { peerStateNamespace, peerStateRecordId } from '../dist/main/link-native.js';
import { readMessagesProgress } from '../dist/main/messages.js';
import { inboxNamespace, mailboxNamespace, outboxRecordId } from '../dist/main/outbox.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell';
const set = async (f, title, active) => f.call('typing.set', { ref: await f.ref(title), active });
/** The sealed session/outbox record and the sent-history segments (MSGR-11.120-DESKTOP: inbox/outbox-sent-*) as the store
 * holds them (JSON), so any write to the outbox, pending, parked or sent, shows. */
const outboxRecord = (f) => JSON.stringify([f.h.store().get(mailboxNamespace, outboxRecordId) ?? null,
  ...f.h.store().ids(inboxNamespace).filter((id) => id.startsWith('outbox-sent-')).sort().map((id) => [id, f.h.store().get(inboxNamespace, id)])]);
/** `promise`, or a named failure once `ms` pass first (a bound on a production signal, never a sleep before an assertion). */
async function within(promise, name, ms = 10000) {
  let timer;
  const bound = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${name}`)), ms); });
  try { return await Promise.race([promise, bound]); } finally { clearTimeout(timer); }
}
/** The production account-state apply of `event`, as sync.ts hands a decrypted own-device document to it (on the lane). */
const phoneApplies = (f, event) => () => f.h.account.apply({}, encodeAccountDocument(event));
/** Requests a typing start in Alice's chat while the lane is held; resolves once its seal is queued behind the held job. */
async function startBehind(f, lane) {
  await within(lane.entered, 'another job holds the serial lane');
  const queued = f.laneQueued(), typed = set(f, ALICE, true);
  await within(queued, 'the typing seal is queued on the lane behind the held job');
  assert.equal(f.typing.stats().sent, 1, 'the request-time checks passed: the switch was on and the delivery session online');
  return { typed };
}

/** Count only after the request has queued: request-time ref resolution still legitimately derives rows. */
function countTypingChats(f) {
  const counts = { members: 0, drafts: 0, eligibility: 0 };
  const chats = createChats({ store: () => f.h.store(), linked: () => f.h.context().state === 'ready-for-initial-sync',
    drafts: () => { counts.drafts++; return f.h.mailbox.drafts(); }, now: () => f.h.clock.now });
  const original = f.h.chats;
  f.h.chats = { ...chats, members: () => { counts.members++; return chats.members(); },
    typingMayLeave: (aci) => { counts.eligibility++; return chats.typingMayLeave(aci); } };
  return { counts, reset: () => { counts.members = counts.drafts = counts.eligibility = 0; }, restore: () => { f.h.chats = original; } };
}

for (const scenario of ['initial seal', '409 retry', '410 retry']) {
  test(`MSGR-11.104 hot path: ${scenario} avoids chat-list and draft derivation`, async () => {
    const f = await messagesFixture({ typing: true, aliceDevices: scenario === '409 retry' ? 2 : 1 });
    const spy = countTypingChats(f);
    let lane = null;
    try {
      if (scenario === '410 retry') {
        // Learn a real session, then re-register the same identity with new prekeys and a different registration id.
        assert.equal(await f.messages.typing(await f.ref(ALICE), 'started'), true);
        await f.settled('the original registration was learned');
        await f.reads(f.device(alice));
        f.accounts.set(alice, [peerDevice({ aci: alice, identity: f.device(alice).identity, registrationId: 9001 })]);
      }
      const before = f.puts(alice).length, outboxBefore = outboxRecord(f);
      lane = f.holdLane();
      const { typed } = await startBehind(f, lane);
      spy.reset();
      await within(lane.release(), `${scenario}: release the lane`);
      assert.deepEqual(await within(typed, `${scenario}: typing completed`), { schemaVersion: 1, signalled: true });
      await f.settled(`${scenario}: all immediate retries completed`);
      assert.deepEqual([spy.counts.members, spy.counts.drafts], [0, 0], 'pre-fix red anchor: sealing eagerly rebuilt the chat list');
      assert.equal(spy.counts.eligibility, scenario === 'initial seal' ? 1 : 2, 'one fresh eligibility query for each seal');
      const batches = f.puts(alice).slice(before);
      assert.deepEqual(batches.map((p) => p.status), scenario === 'initial seal' ? [200] : [scenario === '409 retry' ? 409 : 410, 200]);
      assert.ok(batches.every((p) => p.body.messages.every((m) => m.type === 'typing')));
      assert.equal(outboxRecord(f), outboxBefore, 'no persisted typing, including retries');
      assert.deepEqual(readMessagesProgress(f.h.store()).outbound, []);
      assert.deepEqual((await f.reads(f.device(alice))).map((d) => JSON.parse(d.text).kind), ['typing'], 'the corrected device decrypts the typing document');
    } finally { if (lane) await lane.release().catch(() => undefined); spy.restore(); await f.cleanup(); }
  });
}

/** Native session bytes make a suppressed extra seal observable even if no batch leaves. */
const aliceSessions = (f) => JSON.stringify([1, 2].map((d) => f.h.store().get(peerStateNamespace, peerStateRecordId('session', `${alice}.${d}`)) ?? null));
const changeAliceSnapshot = (f, patch) => async () => {
  const applied = readApplied(f.h.store());
  await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
    conversations: applied.conversations.map((c) => c.kind === 'direct' && c.recipientAci === alice ? { ...c, ...patch } : c) });
};

test('MSGR-11.104 initial seal: a synced conversation block applied after the request suppresses all seal and bundle work', async () => {
  const f = await messagesFixture({ typing: true }), lane = f.holdLane();
  try {
    const sessions = aliceSessions(f), outbox = outboxRecord(f), progress = JSON.stringify(readMessagesProgress(f.h.store()));
    const { typed } = await startBehind(f, lane), fetches = f.fetches.calls;
    await within(lane.release(changeAliceSnapshot(f, { blocked: true })), 'the snapshot block applied before the seal');
    assert.deepEqual(await within(typed, 'snapshot-blocked typing completed'), { schemaVersion: 1, signalled: false });
    await f.settled('snapshot-blocked typing settled');
    assert.deepEqual(f.puts(alice), []);
    assert.equal(f.fetches.calls, fetches, 'no bundle fetched after suppression');
    assert.equal(aliceSessions(f), sessions, 'no native seal or session installation');
    assert.equal(outboxRecord(f), outbox);
    assert.equal(JSON.stringify(readMessagesProgress(f.h.store())), progress);
  } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
});

test('MSGR-11.104 shared block rule: a newer Unblock (blockSync blocked:false) over a stale blocked snapshot flag lets the queued typing seal leave', async () => {
  const f = await messagesFixture({ typing: true }), lane = f.holdLane();
  try {
    const before = f.puts(alice).length;
    const { typed } = await startBehind(f, lane);
    await within(lane.release(async () => {
      await changeAliceSnapshot(f, { blocked: true })();
      await phoneApplies(f, events.blockSync(f.h.clock.now + 1, alice, false))();
    }), 'a stale snapshot block, then a newer Unblock, applied before the seal');
    assert.deepEqual(await within(typed, 'typing after the newer Unblock completed'), { schemaVersion: 1, signalled: true },
      'blockDecides: the existing block:<aci> key (unblocked) decides over the stale snapshot flag');
    await f.settled('typing after the newer Unblock settled');
    assert.ok(f.puts(alice).slice(before).length > 0, 'the typing batch reached the relay');
    assert.ok(f.puts(alice).slice(before).every((p) => p.body.messages.every((m) => m.type === 'typing')));
  } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
});

for (const status of [409, 410]) {
  for (const [name, change] of [
    ['privacy off', (f) => phoneApplies(f, events.privacySync(f.h.clock.now + 1, { typingIndicators: false }))],
    ['blockSync', (f) => phoneApplies(f, events.blockSync(f.h.clock.now + 1, alice, true))],
    ['snapshot block', (f) => changeAliceSnapshot(f, { blocked: true })],
    ['delisted peer', (f) => changeAliceSnapshot(f, { requestState: 'pending' })],
  ]) {
    test(`MSGR-11.104 retry privacy: ${status} rechecks ${name} on the lane, with no seal, retained typing or reconnect send`, async () => {
      const f = await messagesFixture({ typing: true, aliceDevices: status === 409 ? 2 : 1 });
      let relay = null, lane = null;
      try {
        if (status === 410) {
          assert.equal(await f.messages.typing(await f.ref(ALICE), 'started'), true);
          await f.settled('learned the old registration');
          f.accounts.set(alice, [peerDevice({ aci: alice, identity: f.device(alice).identity, registrationId: 9001 })]);
        }
        const before = f.puts(alice).length, outbox = outboxRecord(f);
        relay = f.holdSendNow();
        const typed = set(f, ALICE, true);
        await within(relay.entered, `${status}: the first typing batch is sealed, awaiting its answer`);
        const sessions = aliceSessions(f), fetches = f.fetches.calls;
        lane = f.holdLane();
        await within(lane.entered, `${status}: another job holds the lane`);
        const queued = f.laneQueued();
        relay.release();
        await within(queued, `${status}: correction queued behind the state change`);
        await within(lane.release(change(f)), `${status}: ${name} applied on the lane`);
        assert.deepEqual(await within(typed, `${status}: typing answered`), { schemaVersion: 1, signalled: true }, 'the first batch reached the relay');
        await f.settled(`${status}: the suppressed retry completed`);
        assert.deepEqual(f.puts(alice).slice(before).map((p) => p.status), [status], 'only the first refused batch reached the relay');
        assert.equal(f.fetches.calls, fetches, 'no retry bundle fetch after suppression');
        assert.equal(aliceSessions(f), sessions, 'no retry native seal or session installation');
        assert.equal(outboxRecord(f), outbox, 'no persisted typing');
        assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'no retained typing');
        f.h.disconnect(); await f.h.reconnect(); await f.settled(`${status}: reconnect completed`);
        assert.deepEqual(f.puts(alice).slice(before).map((p) => p.status), [status], 'nothing for the dropped document leaves on reconnect');
      } finally { relay?.release(); if (lane) await lane.release().catch(() => undefined); await f.cleanup(); }
    });
  }
}
