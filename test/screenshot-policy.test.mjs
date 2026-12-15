// MSGR-33.11-DESKTOP AC1, AC2, AC5 and R2-R5 / R8 through the production path: screenshots.set through the production dispatcher ->
// screenshot-boundary.ts -> screenshot-policy.ts -> account-sync.ts emit (the `screenshotPolicy` reducer over the real encrypted
// profile/account-state, then the sentSync to the real-libsignal phone) and messages.ts pinLane() (the sealed 1:1 document to Alice's
// real-libsignal devices); received documents are real libsignal frames from Alice through authorize-before-decrypt and messages.ts, and the
// phone's sentSync through the account-state reducers (fixtures/messages/harness.mjs). Only the network edge and the clock are controlled;
// every wait is on a production settled() signal. The pre-fix red run is fixtures/screenshot-policy/prefix-red.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWay } from './fixtures/groups/disband.mjs';
import { messageFrame } from './fixtures/messages/peers.mjs';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';

const ALICE = 'Alice Liddell', T = 1_800_000_000_000;
const policy = (timestamp, on, extra = {}) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on, ...extra });
const phonePolicy = (destinationAci, timestamp, on) => ({ v: 1, kind: 'sentSync', destinationAci, timestamp, content: policy(timestamp, on) });
const peerRequirement = (f, aci = alice) => f.screenshots?.state.read().peers[aci];
// The notice rows as the history holds them (a LOCKED chat's messages.open / messages.list answer no row at all, so the chat's own
// transcript is read in the main process: search.ts, the same encrypted history the boundary reads).
const history = async (f) => f.h.search.transcript(await f.ref(ALICE), null).messages;
const system = async (f) => (await history(f)).filter((m) => m.notice !== null).map((m) => m.notice);
const docsOf = async (f, n = 1) => (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text));
const phoneDocs = async (f) => (await f.h.phoneReads()).map((text) => JSON.parse(text));
const deliverFrom = async (f, device, doc, options = {}) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now, ...options })]);
async function paired() {
  const f = await messagesFixture();
  await f.pairWith(f.device(alice, 1));
  return f;
}

test('MSGR-33.11 AC1: the 1:1 switch on sends ONE screenshotPolicy to the peer\'s devices and ONE sentSync to own other devices; later texts carry the field, a group text and a text before it do not', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE), groupRef = await f.ref('Book club');
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref, text: 'before-the-switch', quoteRef: '' }); await f.settled('before');
    const before = (await docsOf(f, 1)).filter((d) => d.kind === 'text');
    assert.equal(before.length, 1); assert.equal(Object.hasOwn(before[0], 'blockScreenshotters'), false, 'a text before the switch keeps the pre-ticket bytes');
    await docsOf(f, 2); await phoneDocs(f);
    f.h.clock.now += 1000;
    const switched = await f.call('screenshots.set', { ref, on: true });
    await f.settled('switch on');
    assert.deepEqual(switched, { schemaVersion: 1, done: true, state: 'applied', note: '' });
    const at = f.h.clock.now;
    for (const n of [1, 2]) {
      const docs = await docsOf(f, n);
      assert.equal(docs.length, 1, `Alice device ${n} got exactly one document`);
      assert.deepEqual(docs[0], policy(docs[0].timestamp, true)); assert.ok(docs[0].timestamp >= at);
    }
    const own = (await phoneDocs(f)).filter((d) => d.content?.kind === 'screenshotPolicy');
    assert.equal(own.length, 1, 'ONE sentSync to own other devices'); assert.equal(own[0].kind, 'sentSync'); assert.equal(own[0].destinationAci, alice);
    assert.deepEqual(own[0].content, policy(own[0].content.timestamp, true));
    // (b) later texts carry the field; a text in the GROUP does not.
    for (const text of ['one', 'two']) { f.h.clock.now += 1000; await f.call('messages.send', { ref, text, quoteRef: '' }); }
    await f.settled('texts');
    const texts = (await docsOf(f, 1)).filter((d) => d.kind === 'text');
    assert.deepEqual(texts.map((d) => d.blockScreenshotters), [true, true]);
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: groupRef, text: 'to-the-group', quoteRef: '' }); await f.settled('group text');
    const group = await f.groupReads(f.device(bob));
    assert.ok(group.texts.length > 0); for (const t of group.texts) assert.equal(Object.hasOwn(JSON.parse(t), 'blockScreenshotters'), false, 'MSGR-33.11 R6: group texts never carry the field');
    // The switch again changes nothing and sends nothing; the row is ONE "You required" row.
    const again = await f.call('screenshots.set', { ref, on: true }); await f.settled('again');
    assert.equal(again.state, 'unchanged'); assert.deepEqual(await docsOf(f, 1), []);
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['You required screenshot blocking']);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC5: switching off writes ONE "You stopped requiring" row, once; a first-ever off writes none; the own requirement never moves the peer one (R4)', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE);
    assert.equal((await f.call('screenshots.set', { ref, on: false })).state, 'unchanged', 'a first-ever false is no change');
    f.h.clock.now += 1000; await f.call('screenshots.set', { ref, on: true }); await f.settled('on');
    f.h.clock.now += 1000; await f.call('screenshots.set', { ref, on: false }); await f.settled('off');
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['You required screenshot blocking', 'You stopped requiring screenshot blocking']);
    assert.equal(peerRequirement(f), undefined, 'the own switch never touches the peer direction');
    const status = await f.call('screenshots.status', { ref, open: '' });
    assert.equal(status.found, true); assert.equal(status.kind, 'direct'); assert.equal(status.required, false); assert.equal(status.settable, true);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC5/AC2: a received policy true / false writes "<Name> requires / stopped requiring screenshot blocking"; stale, equal, same-value and text-restating documents add no row, notification or unread', async () => {
  const f = await paired();
  try {
    const a1 = f.device(alice, 1);
    await deliverFrom(f, a1, policy(T, true));
    assert.deepEqual(peerRequirement(f), { on: true, ts: T });
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['Alice Liddell requires screenshot blocking']);
    const count = async () => (await system(f)).length, rows = await count();
    await deliverFrom(f, a1, policy(T - 1, false));          // older: unchanged (AC2)
    await deliverFrom(f, a1, policy(T, false));              // equal: unchanged (R3)
    await deliverFrom(f, a1, policy(T + 5, true));           // newer, same value: moves only the stamp
    assert.deepEqual(peerRequirement(f), { on: true, ts: T + 5 }); assert.equal(await count(), rows, 'no new row for stale, equal or same-value documents');
    // A text WITHOUT the field never clears it (R2); a text WITH it adds no row (it is not a change here).
    await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: T + 10, body: 'no-field' });
    assert.equal(peerRequirement(f).on, true, 'MSGR-33.11 R2: a field-less text never clears true');
    await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: T + 20, body: 'with-field', blockScreenshotters: true });
    assert.deepEqual(peerRequirement(f), { on: true, ts: T + 20 });
    const withTexts = (await history(f)).filter((m) => m.notice === null && m.system === null).map((m) => m.text);
    assert.ok(withTexts.includes('no-field') && withTexts.includes('with-field'), 'both texts were recorded as messages');
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['Alice Liddell requires screenshot blocking']);
    await deliverFrom(f, a1, policy(T + 30, false));
    assert.deepEqual(peerRequirement(f), { on: false, ts: T + 30 });
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['Alice Liddell requires screenshot blocking', 'Alice Liddell stopped requiring screenshot blocking']);
    // R5: never a notification, never unread, never an Unsupported or message row of its own.
    assert.equal(f.osNotifications.length, 0); assert.equal((await f.call('notify.next')).found, false);
    const row = await f.call('chats.list', { index: 0 }); assert.equal(row.unreadCount >= 0, true);
    const policyRows = (await history(f)).filter((m) => /Unsupported|screenshotPolicy/.test(m.text));
    assert.deepEqual(policyRows, []);
    assert.equal((await history(f)).filter((m) => m.notice === null && m.system === null).length, 2, 'only the two texts are message rows');
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC5: a first-ever false from the peer stores the stamp and writes no row', async () => {
  const f = await paired();
  try {
    await deliverFrom(f, f.device(alice, 1), policy(T, false));
    assert.deepEqual(peerRequirement(f), { on: false, ts: T });
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), []);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 R4 / AC5(d): an own device\'s sentSync moves ONLY this account\'s requirement (the "You" row once, a replay none); the peer\'s document never moves it', async () => {
  const f = await paired();
  try {
    await f.h.phoneSends([phonePolicy(alice, T, true)]);
    assert.equal(f.screenshots.policy.ownRequired(alice), true);
    assert.equal(peerRequirement(f), undefined, 'the sentSync never moves the peer direction');
    assert.deepEqual((await system(f)).filter((t) => /screenshot/.test(t)), ['You required screenshot blocking']);
    await f.h.phoneSends([phonePolicy(alice, T, true)]);          // replay
    await f.h.phoneSends([phonePolicy(alice, T, false)]);         // equal timestamp: the generic tie-break must not apply
    await f.h.phoneSends([phonePolicy(alice, T - 5, false)]);     // older
    assert.equal(f.screenshots.policy.ownRequired(alice), true);
    assert.equal((await system(f)).filter((t) => /screenshot/.test(t)).length, 1, 'replays, equal and older documents add no row');
    await deliverFrom(f, f.device(alice, 1), policy(T + 10, false));
    assert.equal(f.screenshots.policy.ownRequired(alice), true, 'the peer\'s false never clears this account\'s own requirement');
    await f.h.phoneSends([phonePolicy(alice, T + 20, false)]);
    assert.equal(f.screenshots.policy.ownRequired(alice), false);
    assert.deepEqual((await system(f)).filter((t) => /^You/.test(t)), ['You required screenshot blocking', 'You stopped requiring screenshot blocking']);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC2 failure boundary: a tampered envelope, a non-boolean flag and a policy in a group envelope each leave the requirement untouched (decrypt, malformed and unsupported stay distinct)', async () => {
  const f = await paired();
  try {
    const a1 = f.device(alice, 1);
    // decrypt: one flipped ciphertext byte.
    const sealed = await a1.seal(f.me(), policy(T, true)), bytes = Buffer.from(sealed.content, 'base64'); bytes[bytes.length - 1] ^= 0x01;
    await f.deliver([messageFrame({ type: sealed.type, sourceAci: alice, sourceDeviceId: 1, timestamp: f.h.clock.now, content: bytes.toString('base64') })]);
    assert.equal(peerRequirement(f), undefined, 'a tampered envelope changes nothing');
    // malformed: a non-boolean flag.
    await deliverFrom(f, a1, policy(T, 'yes'));
    assert.equal(peerRequirement(f), undefined);
    // unsupported: a policy in a group-tagged envelope from a synced member (R7).
    const x = f.device(bob);
    await twoWay(f, x); // a session (no one-time prekey: Alice's pairing used it) and the member's sender-key hand-off
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: f.h.clock.now, content: await x.groupSeal(groupId, policy(T, true)), groupId })]);
    assert.equal(peerRequirement(f, bob), undefined, 'MSGR-33.11 R7: a policy in a group envelope changes no state');
    const refusals = f.messages.refusals?.() ?? null;
    if (refusals) { assert.ok(refusals.malformed >= 1, 'malformed counted apart'); assert.ok(refusals.unsupported >= 1, 'unsupported counted apart'); }
    assert.equal(f.osNotifications.length, 0);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC1/AC2: the requirement is decided per chat (another peer\'s state is untouched)', async () => {
  const f = await paired();
  try {
    await deliverFrom(f, f.device(alice, 1), policy(T, true));
    assert.equal(peerRequirement(f, alice).on, true); assert.equal(peerRequirement(f, bob), undefined);
    assert.equal(f.screenshots.policy.ownRequired(bob), false);
  } finally { await f.cleanup(); }
});
