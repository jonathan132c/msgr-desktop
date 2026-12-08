// MSGR-22.3-DESKTOP AC2 / AC4 (sender), through the production path: typing.ts composed as main.ts composes it over the REAL
// message path (fixtures/messages/harness.mjs `typing: true`: messages.ts over the encrypted store, real libsignal peers and
// sender keys, the real delivery session's sendNow, the synced Typing indicators switch), every call through the production
// dispatcher. The synced group "Book club" has this account and Bob as active members; Bob's device (real libsignal) reads
// the group copies with the sender key this computer handed it 1:1. Time is ONLY the harness clock. Every wait is on a
// production settled() signal, bounded and named.
// The expected bytes are docs/content-schema.md's typing-started-group / typing-stopped-group vector lines (copied from
// msgr-android, the owner; test/message-contract.test.mjs pins them to the codec at the vector's own timestamp and groupId)
// with this send's timestamp and the synced group's id put in their place: the field order and every other byte are the
// vector's. Pre-fix red run retained as fixtures/typing/retained/msgr-22-3-desktop-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { sealGroupState } from '../dist/main/groups-codec.js';
import { createGroupMembers } from '../dist/main/groups-members.js';
import { httpsGroups } from '../dist/main/groups-ports.js';
import { groupRelay } from './fixtures/groups/relay.mjs';
import { bookClubKey } from './fixtures/groups/state.mjs';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { typingResendMs } from '../dist/main/typing.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';

const GROUP = 'Book club';
const set = async (f, title, active) => f.call('typing.set', { ref: await f.ref(title), active });
const vectors = new Map([...(await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8'))
  .matchAll(/```json vector=(\S+)[^\n]*\n([^\n]*)\n```/g)].map((m) => [m[1], m[2]]));
const vectorGroupId = '5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e';
/** The vector line for `action` with `timestamp` and the synced group's id in place of the vector's own. */
function expected(action, timestamp) {
  const [name, ts] = action === 'started' ? ['typing-started-group', '1700000000000'] : ['typing-stopped-group', '1700000002000'];
  const line = vectors.get(name);
  assert.ok(line, `docs/content-schema.md carries ${name}`);
  return line.replace(`"timestamp":${ts}`, `"timestamp":${timestamp}`).replace(vectorGroupId, groupId);
}
/** `promise`, or a named failure once `ms` pass first (a bound on a production signal, never a sleep before an assertion). */
async function within(promise, name, ms = 10000) {
  let timer;
  const bound = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${name}`)), ms); });
  try { return await Promise.race([promise, bound]); } finally { clearTimeout(timer); }
}
const delivered = (f) => f.groupPuts().filter((p) => p.status === 200);

test('MSGR-22.3 AC2 the group composer changes: ONE started carrying the group\'s groupId leaves through the group send path, every item `typing`, and Bob decrypts the vector bytes', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const b1 = f.device(bob, 1), T = f.h.clock.now;
    assert.deepEqual(await set(f, GROUP, true), { schemaVersion: 1, signalled: true }, 'pre-fix red anchor: a group typing never left (named gap: groups)');
    await f.settled('group started sent');
    assert.equal(delivered(f).length, 1, 'one delivered PUT /v1/groups/<id>/messages batch');
    for (const p of f.groupPuts()) {
      assert.ok(p.body.messages.length > 0 && p.body.messages.every((m) => m.type === 'typing'), 'every item (and any 409/410 re-send) carries the relay\'s no-wake tag');
      assert.doesNotMatch(JSON.stringify({ ...p.body, messages: p.body.messages.map(({ type, ...m }) => m) }), /typing|started|stopped|groupId/, 'only ciphertext on the wire');
    }
    const { texts } = await f.groupReads(b1);
    assert.equal(texts.length, 1, 'Bob\'s device reads exactly one group typing document');
    assert.equal(Buffer.compare(Buffer.from(texts[0], 'utf8'), Buffer.from(expected('started', T), 'utf8')), 0, `byte for byte the vector: ${texts[0]}`);
    // The phone's rhythm, as for a direct chat: more changes inside 10 s send nothing; emptying the field sends ONE stopped.
    f.advance(1000);
    assert.deepEqual(await set(f, GROUP, true), { schemaVersion: 1, signalled: false });
    await f.settled('throttled');
    assert.equal(delivered(f).length, 1, 'at most one started per 10 s');
    assert.deepEqual(await set(f, GROUP, false), { schemaVersion: 1, signalled: true });
    await f.settled('group stopped sent');
    assert.deepEqual((await f.groupReads(b1)).texts, [expected('stopped', T + 1000)], 'AC4: the cleared composer sends a stopped carrying the groupId through the group path');
    assert.ok(f.groupPuts().every((p) => p.body.messages.every((m) => m.type === 'typing')));
    // Ephemeral: no outbox entry is left for the typing documents (the sender-key hand-off is protocol state, sent and done).
    assert.deepEqual(f.h.mailbox.counts(), { pending: 0, parked: 0 });
    assert.deepEqual(f.puts(alice), [], 'nothing to a non-member');
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 the typing-indicators switch off: no group typing document is sealed or sent (switched on again, the same call sends)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const T = f.h.clock.now;
    await f.h.phoneSends([events.privacySync(T + 1, { typingIndicators: false })]); await f.settled('typing off');
    const suppressed = f.typing.stats().suppressed, requests = f.h.requests.length;
    assert.deepEqual(await set(f, GROUP, true), { schemaVersion: 1, signalled: false });
    await f.settled('nothing sent');
    assert.equal(f.typing.stats().suppressed, suppressed + 1, 'counted suppressed, never deferred');
    assert.deepEqual([f.groupPuts(), f.puts(bob), f.h.requests.length], [[], [], requests], 'no group batch, no hand-off, no request at all');
    // Positive sibling: the same call with the switch on is sent, so it was the switch that held it.
    await f.h.phoneSends([events.privacySync(T + 2, { typingIndicators: true })]); await f.settled('typing on');
    f.advance(typingResendMs);
    assert.deepEqual(await set(f, GROUP, true), { schemaVersion: 1, signalled: true });
    await f.settled('sent');
    assert.equal(delivered(f).length, 1);
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 the group blocked: no group typing document is sealed or sent', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const ref = await f.ref(GROUP), applied = readApplied(f.h.store());
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      conversations: applied.conversations.map((c) => (c.kind === 'group' && c.groupId === groupId ? { ...c, blocked: true } : c)) });
    assert.equal(f.h.chats.typingMayLeaveGroup(groupId), false, 'the group re-check reads the block');
    const requests = f.h.requests.length;
    const answer = await f.call('typing.set', { ref, active: true }).catch((e) => e);
    assert.ok(answer instanceof Error || answer.signalled === false, 'refused or not signalled');
    await f.settled('nothing sent');
    assert.deepEqual([f.groupPuts(), f.puts(bob), f.h.requests.length], [[], [], requests]);
  } finally { await f.cleanup(); }
});

// MSGR-15.4-DESKTOP AC2: Leave group, through the PRODUCTION member service (groups-members.ts over groups-ports.ts and the
// transcribed relay, fixtures/groups/relay.mjs), stops this computer's group typing: the same group composer that sent a started
// before the leave seals and sends nothing after it, while a direct chat's typing still leaves (the stop is that group's, never a
// global one).
test('MSGR-15.4 AC2 after Leave group the group composer sends no typing; a direct chat\'s typing still leaves', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const own = f.h.ctx.aci, relay = groupRelay(f, { own, accounts: [alice, bob] }), synced = readApplied(f.h.store()).groups.find((g) => g.groupId === groupId);
    relay.seed(groupId, { revision: synced.revision, members: synced.members, permissions: synced.permissions,
      stateCiphertext: sealGroupState({ name: GROUP, description: '', timerSeconds: synced.timerSeconds, avatarAttachmentId: null }, bookClubKey).toString('base64') });
    const auth = () => { const c = f.h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
    const members = createGroupMembers({ store: () => f.h.store(), context: () => f.h.context(), chats: () => f.h.chats, client: () => httpsGroups(f.h.http, auth),
      exclusive: (work) => f.h.sync.exclusive(work) });
    const ref = await f.ref(GROUP);
    assert.deepEqual(await set(f, GROUP, true), { schemaVersion: 1, signalled: true }, 'control: before leaving, group typing leaves');
    await set(f, GROUP, false); await f.settled('control sent');
    const peer = Array.from({ length: synced.members.length }, (_, i) => members.view(ref, i)).find((r) => r && !r.mine);
    assert.equal(await members.setRole(ref, peer.memberRef, 'admin'), 'saved', 'a second admin first (the sole admin cannot leave)');
    assert.equal(await members.leave(ref), 'left');
    await within(members.settled(), 'leave settled');
    f.advance(typingResendMs);
    const puts = f.groupPuts().length, toBob = f.puts(bob).length;
    const answer = await f.call('typing.set', { ref, active: true }).catch((e) => e);
    assert.ok(answer instanceof Error || answer.signalled === false, 'refused or not signalled');
    await f.settled('nothing sent after leaving');
    assert.deepEqual([f.groupPuts().length, f.puts(bob).length], [puts, toBob], 'no group batch, no sender-key hand-off');
    assert.deepEqual(await set(f, 'Alice Liddell', true), { schemaVersion: 1, signalled: true }, 'a direct chat is unaffected');
    await f.settled('direct typing');
    assert.ok(f.puts(alice).length > 0);
  } finally { await f.cleanup(); }
});

// MSGR-14.18-DESKTOP's re-check, applied to the group path: the switch is turned off on the SAME serial lane after the request
// and before the seal (fixtures/messages/harness.mjs holdLane + the production account-state apply).
test('MSGR-22.3 AC2 the MSGR-14.18 re-check: a group start queued behind another lane job, then typing indicators turned off before its seal: nothing leaves', async () => {
  for (const off of [true, false]) {
    const f = await messagesFixture({ typing: true }), lane = f.holdLane();
    try {
      await within(lane.entered, 'another job holds the serial lane');
      const queued = f.laneQueued(), typed = set(f, GROUP, true);
      await within(queued, 'the group typing seal is queued behind the held job');
      const change = off ? () => f.h.account.apply({}, encodeAccountDocument(events.privacySync(f.h.clock.now + 1, { typingIndicators: false }))) : () => undefined;
      await within(lane.release(change), 'the held job finished');
      const answer = await within(typed, 'the queued typing request answered');
      await f.settled('settled');
      if (off) {
        assert.deepEqual(answer, { schemaVersion: 1, signalled: false });
        assert.deepEqual([f.groupPuts(), f.puts(bob)], [[], []], 'no group batch and no hand-off left after the switch went off');
      } else {
        // Positive control: the hold alone suppresses nothing.
        assert.deepEqual(answer, { schemaVersion: 1, signalled: true }, 'pre-fix red anchor: group typing was refused');
        assert.equal(delivered(f).length, 1);
      }
    } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
  }
});
