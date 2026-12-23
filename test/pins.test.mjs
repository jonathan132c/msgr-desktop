// MSGR-14.8-DESKTOP AC1 + AC2 through the production path: messages.pin / messages.pins through the production dispatcher ->
// pins-boundary.ts -> pins.ts -> account-sync.ts emit (the `pin` reducer over the real encrypted profile/account-state, then the
// published sentSync pin to the real-libsignal phone) -> messages.ts pinLane() (the sealed content-schema `pin` document through
// the real outbox / delivery session to Alice's real-libsignal devices); the banner view is derived at read time over the real
// search.ts history (fixtures/messages/harness.mjs). The receive side is real libsignal frames from Alice through
// authorize-before-decrypt and the phone's sentSync pins / deleteSync through the account-state reducers. Only the network edge
// and the clock are controlled (f.h.clock.now is every module's injected `now`); every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatRef, createChats } from '../dist/main/chats.js';
import { readAccountState } from '../dist/main/account-sync-reducers.js';
import { readMessagesProgress } from '../dist/main/messages.js';
import { createPins, maxPins, maxPinSkewMs } from '../dist/main/pins.js';
import { pinsBoundary } from '../dist/main/pins-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { historyRecordId, manifestRecordId, messageRef as messageRefOf, searchNamespace } from '../dist/main/search.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { alice, bob, cara, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
const pinDoc = (timestamp, targetTimestamp, targetAuthorAci, unpin = false) => ({ v: 1, kind: 'pin', timestamp, targetTimestamp, targetAuthorAci, unpin });
const phonePin = (destinationAci, timestamp, targetAuthorAci, targetTimestamp, unpin = false) =>
  ({ v: 1, kind: 'sentSync', destinationAci, timestamp, content: pinDoc(timestamp, targetTimestamp, targetAuthorAci, unpin) });
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
/** Every sealed history record (manifest + segments) and the account state, decrypted: byte-compared to prove "nothing written". */
function stateOf(f) {
  const store = f.h.store(), manifest = store.get(searchNamespace, manifestRecordId);
  const segments = (manifest?.conversations ?? []).flatMap((c, n) => Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s))));
  return JSON.stringify({ manifest, segments, account: store.get('profile', 'account-state') });
}
/** The message path's retained sends (nothing queued for a refused call). */
const retained = (f) => JSON.stringify(readMessagesProgress(f.h.store()).outbound);
async function untimed(f) {
  const store = f.h.store(), a = readApplied(store);
  await store.put(syncNamespace, linkedStateRecordId, { ...a, conversations: a.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === alice ? { ...c, timerSeconds: 0 } : c)) });
  await f.settled('untimed');
}
/** Sends `text` to Alice at the controlled now (1 s later than the last); both her devices and the phone read what it produced. */
async function sendToAlice(f, text) {
  f.h.clock.now += 1000;
  const ref = await f.ref(ALICE), T = f.h.clock.now, answer = await f.call('messages.send', { ref, text, quoteRef: '' });
  await f.settled('sent');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  await f.h.phoneReads();
  return { ref, T, messageRef: answer.messageRef };
}
const pin = (f, ref, messageRef, on = true, replace = false) => f.call('messages.pin', { ref, messageRef, on, replace });
/** The banner as the renderer reads it: every index of messages.pins. */
async function banner(f, ref) {
  const head = await f.call('messages.pins', { ref, index: 0 }), items = [];
  for (let index = 0; index < head.count; index++) items.push(await f.call('messages.pins', { ref, index }));
  return { count: head.count, revision: head.revision, texts: items.map((x) => x.text), refs: items.map((x) => x.messageRef) };
}
const aliceReads = async (f) => [(await f.reads(f.device(alice, 1))).map((d) => d.text), (await f.reads(f.device(alice, 2))).map((d) => d.text)];

test('MSGR-11.110 N1 warmed messages.pins polls clone/enumerate no account state, resolve only three targets and preserve the transcript window; live changes invalidate immediately', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const raw = f.h.store(), own = f.h.ctx.aci, T = f.h.clock.now - 60_000, expiry = f.h.clock.now + 100;
    const active = Array.from({ length: 1024 }, (_, i) => ({ conversationId: 'conv-alice', id: `${alice}:${T + i}`, at: T + i,
      outgoing: false, text: `active ${i}`, expiresAt: i === 4 ? expiry : null }));
    const others = Array.from({ length: 320 }, (_, i) => ({ conversationId: 'conv-bob', id: `${own}:${T - i - 1}`, at: T - i - 1,
      outgoing: true, text: `other ${i}`, expiresAt: null }));
    await f.h.search.recordMessageHistory([...active, ...others,
      { conversationId: 'conv-alice', id: `${alice}:${T - 1}`, at: T - 1, outgoing: false, text: 'private view once', expiresAt: null, viewOnce: true },
      { conversationId: 'conv-alice', id: 'system-timer:1:0', at: T - 2, outgoing: false, text: '', expiresAt: null, system: 0 }]);
    const versions = { ...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`reaction:unrelated:${i}`, [i, '👍']])),
      ...Object.fromEntries(others.map((m) => [`pin:${m.id}`, [f.h.clock.now + 10, '1']])),
      ...Object.fromEntries(active.slice(0, 5).map((m) => [`pin:${m.id}`, [f.h.clock.now, '1']])),
      [`pin:${alice}:${T - 1}`]: [f.h.clock.now + 20, '1'], 'pin:system-timer:1:0': [f.h.clock.now + 30, '1'] };
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions });
    let accountReads = 0, linked = true;
    const store = { recordToken: (ns, id) => raw.recordToken(ns, id), put: (ns, id, value) => raw.put(ns, id, value),
      get: (ns, id) => { if (ns === 'profile' && id === 'account-state') accountReads++; return raw.get(ns, id); } };
    const chats = createChats({ store: () => store, linked: () => linked, drafts: () => [], now: () => f.h.clock.now });
    const lookups = [], history = { ...f.h.search, quotable: (chat, ref) => { lookups.push(ref); return f.h.search.quotable(chat, ref); } };
    const lane = f.messages.pinLane(), pins = createPins({ members: () => chats.members(), lane: () => ({ ...lane, history: () => history,
      ready: () => { const r = lane.ready(); return linked && r ? { ...r, store } : null; } }), emit: (event) => f.h.account.emit(event) });
    const handlers = pinsBoundary(() => pins, () => f.h.clock.now), ref = await f.ref(ALICE);
    const ask = (index = 0) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'messages.pins', payload: { ref, index } });
    const framed = f.h.search.transcript(ref, null), first = await ask();
    assert.deepEqual([first.count, first.text], [3, 'active 4'], 'newest-first tie break, incoming fourth/fifth display cap');
    assert.deepEqual((await Promise.all([0, 1, 2].map(ask))).map((x) => x.messageRef), [4, 3, 2].map((i) => messageRefOf('conv-alice', `${alice}:${T + i}`)));
    const snapshot = readAccountState(store).versions, reads = accountReads, entries = Object.entries;
    let enumerations = 0;
    Object.entries = (value) => { if (value === snapshot) enumerations++; return entries(value); };
    lookups.length = 0;
    try { for (let i = 0; i < 12; i++) assert.equal((await ask()).revision, first.revision); }
    finally { Object.entries = entries; }
    assert.equal(accountReads, reads, 'no account-state clone on unchanged polls, including chats.members selectors');
    assert.equal(enumerations, 0, 'no full account-state enumeration on unchanged polls');
    assert.equal(lookups.length, 12 * 3, 'only the three displayed targets resolved, no other-chat candidates');
    assert.ok(lookups.every((r) => [2, 3, 4].some((i) => r === messageRefOf('conv-alice', `${alice}:${T + i}`))));
    assert.equal(f.h.search.transcript(ref, null), framed, 'pin reads never replace the cached transcript window');
    await f.h.search.editMessage('conv-alice', `${alice}:${T + 4}`, 'edited pin', f.h.clock.now, false);
    const edited = await ask(); assert.equal(edited.text, 'edited pin'); assert.notEqual(edited.revision, first.revision);
    f.h.clock.now = expiry - 1; assert.equal((await ask()).text, 'edited pin');
    const writes = f.h.puts.length, requests = f.h.requests.length;
    f.h.clock.now = expiry;
    assert.equal((await ask()).text, 'active 3', 'natural expiry invalidates selected descriptors without a sweep/unpin');
    assert.deepEqual([f.h.puts.length, f.h.requests.length], [writes, requests], 'expiry reads write and send nothing');
    await f.h.search.deleteMessage('conv-alice', `${alice}:${T + 3}`);
    assert.equal((await ask()).text, 'active 2', 'history deletion invalidates immediately');
    await f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: `${alice}:${T - 10}`, at: T - 10, outgoing: false, text: 'late import', expiresAt: null }]);
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions: { [`pin:${alice}:${T - 10}`]: [1, '1'] } });
    assert.equal((await ask()).text, 'late import', 'account replacement/eviction and history import invalidate');
    await raw.put('profile', 'account-state', { format: 'invalid', versions: {} });
    assert.equal((await ask()).count, 0, 'malformed state never serves the previous cached text');
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions: { [`pin:${alice}:${T + 2}`]: [1, '1'] } });
    assert.equal((await ask()).text, 'active 2', 'valid replacement recovers');
    linked = false; await assert.rejects(ask(), /capability refused/, 'unlink removes the listed chat');
    linked = true; assert.equal((await ask()).text, 'active 2');
    raw.close(); await assert.rejects(ask(), /capability refused/, 'a closed store refuses even after warming');
  } finally { await f.cleanup(); }
});

test('MSGR-11.110 N1 a failed account put leaves the warmed view intact until the retained local pin commits on retry', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const sent = await sendToAlice(f, 'commit only');
    assert.equal((await banner(f, sent.ref)).count, 0);
    const token = f.h.store().recordToken('profile', 'account-state');
    f.h.faults.put = (ns, id) => ns === 'profile' && id === 'account-state';
    // Preserve account-sync's existing policy: a failed local apply is retained for retry while its published change leaves.
    assert.equal((await pin(f, sent.ref, sent.messageRef)).state, 'queued');
    await f.settled('failed pin');
    assert.equal(f.h.store().recordToken('profile', 'account-state'), token);
    assert.equal((await banner(f, sent.ref)).count, 0);
    f.h.faults.put = null;
    await f.h.account.resume(); await f.settled('retained local pin committed');
    assert.notEqual(f.h.store().recordToken('profile', 'account-state'), token);
    assert.deepEqual((await banner(f, sent.ref)).texts, ['commit only']);
  } finally { await f.cleanup(); }
});

test('AC1 pin / unpin: each Alice device decrypts the published pin document once, the phone its sentSync pin, and the banner shows (then drops) the message', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'quartz-lantern-pinned'), own = f.h.ctx.aci;
    assert.deepEqual(await banner(f, ref), { count: 0, revision: '0', texts: [], refs: [] }, 'nothing pinned yet');
    for (const unpin of [false, true]) {
      f.h.clock.now += 1000;
      const P = f.h.clock.now;
      assert.deepEqual(await pin(f, ref, messageRef, !unpin), { schemaVersion: 1, applied: true, state: 'queued' });
      await f.settled('pinned');
      const doc = pinDoc(P, T, own, unpin);
      assert.deepEqual(await aliceReads(f), [[canonical(doc)], [canonical(doc)]], 'each Alice device decrypts it once');
      assert.deepEqual(await f.h.phoneReads(), [canonical({ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: P, content: doc })], 'the phone gets ONE sentSync pin');
      const b = await banner(f, ref);
      assert.deepEqual([b.count, b.texts, b.refs], unpin ? [0, [], []] : [1, ['quartz-lantern-pinned'], [messageRef]]);
    }
    const quiet = { state: stateOf(f), requests: f.h.requests.length };
    assert.deepEqual(await pin(f, ref, messageRef, false), { schemaVersion: 1, applied: true, state: 'queued' }, 'unpinning an unpinned message is a no-op');
    await f.settled('no-op');
    assert.deepEqual([stateOf(f), f.h.requests.length], [quiet.state, quiet.requests], 'a no-op writes and sends nothing');
  } finally { await f.cleanup(); }
});

test('AC1 receive: Alice\'s pin (the ENVELOPE sender\'s) and the phone\'s sentSync pin update the banner; one naming a third party or an unknown message is dropped, nothing written', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T } = await sendToAlice(f, 'my words'), own = f.h.ctx.aci, a1 = f.device(alice, 1), P = f.h.clock.now - 60_000;
    await f.deliver([await f.frame(a1, textDoc(P, 'alice words'))]);
    f.h.clock.now += 1000;
    await f.deliver([await f.frame(a1, pinDoc(f.h.clock.now, T, own))]);
    assert.deepEqual((await banner(f, ref)).texts, ['my words'], 'Alice pinned my message');
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 5, alice, P)]);
    await f.settled('phone pin');
    assert.deepEqual((await banner(f, ref)).texts, ['alice words', 'my words'], 'the phone pinned hers: newest-pinned first');
    const before = stateOf(f), dropped = f.messages.refusals().unsupported;
    await f.deliver([await f.frame(a1, pinDoc(f.h.clock.now + 9, P, bob)), await f.frame(a1, pinDoc(f.h.clock.now + 9, T + 999, own))]);
    assert.equal(stateOf(f), before, 'nothing written for a third party\'s or an unknown message');
    assert.equal(f.messages.refusals().unsupported, dropped + 2, 'both dropped (unsupported)');
    const joined = JSON.stringify(f.responses);
    for (const id of [alice, own, `${own}:${T}`, `${alice}:${P}`, 'conv-alice']) assert.ok(!joined.includes(id), `no identifier crosses: ${id}`);
  } finally { await f.cleanup(); }
});

test('AC1 a peer\'s pin dated past the clock skew (maxPinSkewMs after this computer\'s now) is dropped, nothing written; one at the bound applies and this desktop can still unpin it', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'mine to keep'), own = f.h.ctx.aci, a1 = f.device(alice, 1), skew = maxPinSkewMs;
    assert.equal(skew, 86_400_000, '24 h of clock skew');
    const before = stateOf(f), dropped = f.messages.refusals().unsupported;
    // Number.MAX_SAFE_INTEGER would leave no safe later stamp for an unpin (last-writer-wins): this desktop could never unpin it.
    await f.deliver([await f.frame(a1, pinDoc(Number.MAX_SAFE_INTEGER, T, own)), await f.frame(a1, pinDoc(f.h.clock.now + skew + 1, T, own))]);
    assert.equal(stateOf(f), before, 'nothing written for a pin dated past the skew');
    assert.equal(f.messages.refusals().unsupported, dropped + 2, 'both dropped (unsupported)');
    assert.equal((await banner(f, ref)).count, 0);
    await f.deliver([await f.frame(a1, pinDoc(f.h.clock.now + skew, T, own))]);
    assert.deepEqual((await banner(f, ref)).texts, ['mine to keep'], 'at the bound: applied');
    assert.deepEqual(await pin(f, ref, messageRef, false), { schemaVersion: 1, applied: true, state: 'queued' }, 'and this desktop unpins it (stored + 1 is a safe stamp)');
    await f.settled('unpinned');
    assert.equal((await banner(f, ref)).count, 0, 'unpinned');
  } finally { await f.cleanup(); }
});

test('AC1 converges: a duplicate frame, Alice\'s other device, an older unpin after a newer pin and an equal-time tie (pin wins, either order) leave ONE identical state, across a relaunch', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    await untimed(f);
    const one = await sendToAlice(f, 'first'), two = await sendToAlice(f, 'second'), own = f.h.ctx.aci, a1 = f.device(alice, 1), a2 = f.device(alice, 2), R = f.h.clock.now + 10_000;
    const newer = await f.frame(a1, pinDoc(R + 2, one.T, own));
    await f.deliver([newer, newer]);
    await f.deliver([await f.frame(a2, pinDoc(R + 2, one.T, own))]);
    await f.deliver([await f.frame(a1, pinDoc(R + 1, one.T, own, true))]);              // older unpin after the newer pin
    // Equal timestamps: '1' sorts after '0' by UTF-8 bytes (the account state's tie-break), whichever lands first.
    await f.h.phoneSends([phonePin(alice, R + 5, own, two.T, true), phonePin(alice, R + 5, own, two.T, false)]);
    await f.h.phoneSends([phonePin(alice, R + 5, own, two.T, true)]);
    await f.settled('ties');
    const settled = stateOf(f), view = await banner(f, one.ref);
    assert.deepEqual(view.texts, ['second', 'first']);
    await f.deliver([newer]);
    assert.equal(stateOf(f), settled, 'a replay changes nothing');
    g = await f.relaunch();
    assert.deepEqual(await banner(g, one.ref), view, 'the same banner after a relaunch');
    assert.deepEqual(JSON.parse(stateOf(g)).account, JSON.parse(settled).account, 'the account state is byte-identical');
  } finally { await g.cleanup(); }
});

test('AC1 limit: with three pins a fourth is answered `limit` and writes / sends NOTHING (the third as positive control); replace unpins the oldest EXPLICITLY, then pins', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const own = f.h.ctx.aci, sent = [];
    for (const text of ['one', 'two', 'three', 'four']) sent.push(await sendToAlice(f, text));
    const ref = sent[0].ref;
    for (const s of sent.slice(0, maxPins)) {
      f.h.clock.now += 1000;
      assert.equal((await pin(f, ref, s.messageRef)).state, 'queued', 'the first three are taken');
      await f.settled('pinned'); await aliceReads(f); await f.h.phoneReads();
    }
    assert.deepEqual((await banner(f, ref)).texts, ['three', 'two', 'one']);
    f.h.clock.now += 1000;
    const before = { state: stateOf(f), requests: f.h.requests.length, retained: retained(f) };
    assert.deepEqual(await pin(f, ref, sent[3].messageRef), { schemaVersion: 1, applied: false, state: 'limit' });
    await f.settled('limit');
    assert.deepEqual([stateOf(f), f.h.requests.length, retained(f)], [before.state, before.requests, before.retained], 'nothing written or retained, nothing at the network edge');
    assert.deepEqual((await banner(f, ref)).texts, ['three', 'two', 'one'], 'no pin silently lost');
    const R = f.h.clock.now;
    assert.deepEqual(await pin(f, ref, sent[3].messageRef, true, true), { schemaVersion: 1, applied: true, state: 'queued' });
    await f.settled('replaced');
    const docs = [canonical(pinDoc(R, sent[0].T, own, true)), canonical(pinDoc(R + 1, sent[3].T, own))];
    assert.deepEqual(await aliceReads(f), [docs, docs], 'an explicit unpin of the oldest, then the pin, each decrypted once');
    assert.deepEqual((await f.h.phoneReads()).map((d) => JSON.parse(d).content), docs.map((d) => JSON.parse(d)), 'the phone gets both, in order');
    assert.deepEqual((await banner(f, ref)).texts, ['four', 'three', 'two'], 'three pins, the right ones');
  } finally { await f.cleanup(); }
});

test('AC1 offline: a pin made offline shows at once and leaves ONCE on reconnect', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'offline pin'), own = f.h.ctx.aci;
    f.h.clock.now += 1000;
    const P = f.h.clock.now, ok = () => f.puts(alice).filter((p) => p.status === 200).length, sentBefore = ok();
    f.h.network.down = true; f.h.disconnect();
    const answer = await pin(f, ref, messageRef);
    assert.deepEqual([answer.applied, ['queued', 'waiting'].includes(answer.state)], [true, true], answer.state);
    await f.settled('offline pin');
    assert.equal(ok(), sentBefore, 'nothing reached the relay');
    assert.deepEqual((await banner(f, ref)).texts, ['offline pin'], 'shown at once');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    await f.h.reconnect(); await f.settled('reconnected again');
    assert.equal(ok(), sentBefore + 1, 'one pin batch accepted');
    assert.deepEqual((await f.reads(f.device(alice, 1))).map((d) => d.text), [canonical(pinDoc(P, T, own))], 'Alice decrypts it once');
    assert.equal((await f.h.phoneReads()).filter((d) => d.includes('"kind":"pin"')).length, 1, 'the phone gets one sentSync pin');
  } finally { await f.cleanup(); }
});

test('MSGR-14.8 R1 DELETED pinned message: a deleteSync drops it from the banner with no answer carrying its text (decrypted history + data-dir scans); a pin of it is refused whole and a late one never re-adds it', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-pin-scan-'));
  try {
    await untimed(f);
    const body = 'quartz-lantern-deleted-pin', kept = await sendToAlice(f, 'kept pin'), gone = await sendToAlice(f, body), own = f.h.ctx.aci, a1 = f.device(alice, 1), ref = kept.ref;
    for (const s of [kept, gone]) { f.h.clock.now += 1000; await pin(f, ref, s.messageRef); await f.settled('pinned'); }
    await aliceReads(f); await f.h.phoneReads();
    const before = await banner(f, ref);
    assert.deepEqual(before.texts, [body, 'kept pin'], 'positive control: both pinned');
    await writeFile(join(control, 'plain.bin'), Buffer.from(body));
    assert.equal((await scanForSecrets(control, [body])).length, 1, 'canary: the scanner finds the planted body');
    f.responses.length = 0;
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, own, gone.T)]);
    await f.settled('deleted');
    const after = await banner(f, ref);
    assert.deepEqual([after.count, after.texts], [1, ['kept pin']], 'the deleted pin is gone from the banner');
    assert.notEqual(after.revision, before.revision, 'the revision moved (the renderer repaints)');
    assert.equal(JSON.stringify(f.responses).includes(body), false, 'no answer carries the deleted text');
    assert.equal(stateOf(f).includes(body), false, 'nor does the decrypted history or account state');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [body]), [], 'nothing in the clear at rest');
    assert.equal(f.h.store().get('profile', 'account-state').versions[`pin:${own}:${gone.T}`], undefined, 'the delete dropped the pin key');
    const quiet = { state: stateOf(f), peer: f.puts(alice).length };
    await assert.rejects(pin(f, ref, gone.messageRef), /capability refused/, 'refused whole');
    await f.deliver([await f.frame(a1, pinDoc(f.h.clock.now + 5, gone.T, own))]);
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 6, own, gone.T)]);
    await f.settled('late pins');
    assert.deepEqual([stateOf(f), f.puts(alice).length], [quiet.state, quiet.peer], 'nothing written, nothing sealed: a deleted message never re-gains a pin');
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('MSGR-14.8 R2 EXPIRED pinned message (disappearing timer, not a delete): listed at expiresAt - 1 ms, gone at expiresAt with NO write (not even a prune) and no text in the answer', async () => {
  const f = await messagesFixture();
  try {
    // Alice's synced chat keeps its 1 h timer: the message expires an hour after it was sent.
    const body = 'quartz-lantern-expiring-pin', { ref, T, messageRef } = await sendToAlice(f, body);
    f.h.clock.now += 1000;
    await pin(f, ref, messageRef); await f.settled('pinned');
    f.h.clock.now = T + 3_600_000 - 1;
    assert.deepEqual((await banner(f, ref)).texts, [body], 'positive control: still listed one millisecond before');
    f.h.clock.now = T + 3_600_000;
    const puts = f.h.puts.length, state = stateOf(f);
    f.responses.length = 0;
    const b = await banner(f, ref);
    assert.deepEqual([b.count, b.texts], [0, []], 'gone at expiresAt');
    assert.equal(JSON.stringify(f.responses).includes(body), false, 'no text in any answer');
    assert.deepEqual([f.h.puts.length, stateOf(f)], [puts, state], 'read-time exclusion: no store write at all');
    await assert.rejects(pin(f, ref, messageRef, false), /capability refused/, 'an expired message is not a target');
  } finally { await f.cleanup(); }
});

test('MSGR-14.8 R3 VIEW-ONCE message: a forged messages.pin naming it is refused WHOLE (no pin: key, nothing sealed, retained or sent); an ordinary message of the same chat as positive control', async () => {
  const a = await attachmentsFixture();
  try {
    // The view-once receive of quotes.test.mjs: Alice's view-once photo (captioned) through the production attachment path.
    const f = a.f, a1 = f.device(alice, 1), T = a.h.clock.now - 60_000, caption = 'canary-view-once-pin';
    await f.pairWith(a1);
    const once = a.peerUpload(Buffer.from('view once photo bytes'), { timestamp: T, fileName: 'photo.jpg', contentType: 'image/jpeg' });
    once.attachments[0].viewOnce = true; once.body = caption;
    await f.deliver([await f.frame(a1, once)]);
    await f.deliver([await f.frame(a1, textDoc(T + 1, 'plain words'))]);
    await a.settled('received');
    const rows = await a.transcript(ALICE), by = (text) => rows.find((r) => r.text === text), ref = await f.ref(ALICE);
    assert.deepEqual([by(caption).kind, by(caption).quotable, by('plain words').quotable], ['viewOnce', false, true]); // MSGR-14.14-DESKTOP: a view-once row is its own kind (was `attachment`)
    await f.h.phoneReads();
    const before = { state: stateOf(f), retained: retained(f), peer: f.puts(alice).length, requests: f.h.requests.length };
    await assert.rejects(pin(f, ref, by(caption).messageRef), /capability refused/, 'a view-once message is not a pin target');
    await f.settled('refused');
    assert.equal(f.h.store().get('profile', 'account-state')?.versions?.[`pin:${alice}:${T}`], undefined, 'no pin: key written');
    assert.deepEqual([stateOf(f), retained(f), f.puts(alice).length, f.h.requests.length], [before.state, before.retained, before.peer, before.requests],
      'nothing written, retained or sealed; nothing at the network edge');
    assert.deepEqual(await f.h.phoneReads(), [], 'no sentSync pin to this account\'s devices');
    // Positive control: the ordinary message of the same chat pins (both directions sealed, the banner lists it).
    f.h.clock.now += 1000;
    assert.deepEqual(await pin(f, ref, by('plain words').messageRef), { schemaVersion: 1, applied: true, state: 'queued' });
    await f.settled('pinned');
    assert.equal(f.h.store().get('profile', 'account-state').versions[`pin:${alice}:${T + 1}`]?.[1], '1');
    assert.equal(f.puts(alice).length, before.peer + 1, 'the control pin is sealed to Alice');
    assert.deepEqual((await banner(f, ref)).texts, ['plain words']);
  } finally { await a.cleanup(); }
});

test('AC1 persists encrypted: no pin document or target id in the clear at rest or on the wire (the scanner first proven on planted plaintext)', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-pin-egress-'));
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'scan around my pin'), own = f.h.ctx.aci;
    f.h.clock.now += 1000;
    assert.equal((await pin(f, ref, messageRef)).applied, true);
    await f.settled('pinned');
    const needles = [`${own}:${T}`, '"kind":"pin"', `pin:${own}`];
    await writeFile(join(control, 'plain.bin'), Buffer.from(needles.join(' ')));
    assert.equal((await scanForSecrets(control, needles)).length, needles.length, 'canary: the scanner finds each planted needle');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, needles), [], 'nothing in the clear at rest');
    const wire = egress(f);
    for (const needle of needles) assert.equal(wire.includes(needle), false, needle);
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('AC1 privacy + forged IPC: a pending request is never a listed row; malformed refs, another chat\'s message, mistyped flags, an extended payload or a foreign sender are refused WHOLE; nothing written or sent', async () => {
  const f = await messagesFixture();
  try {
    const store = f.h.store(), a = readApplied(store);
    await store.put(syncNamespace, linkedStateRecordId, { ...a, conversations: a.conversations.map((c) => (c.id === 'conv-cara' ? { ...c, blocked: false, requestState: 'pending' } : c)) });
    const c1 = peerDevice({ aci: cara }), C = f.h.clock.now - 60_000;
    f.accounts.set(cara, [c1]);
    await f.pairWith(c1);
    await f.deliver([await f.frame(c1, textDoc(C, 'hello from a request'))]);
    await untimed(f);
    const { ref, messageRef } = await sendToAlice(f, 'mine'), self = await f.ref(SELF);
    const before = { state: stateOf(f), requests: f.h.requests.length };
    const refused = [[{ ref: chatRef('conv-cara'), messageRef: messageRefOf('conv-cara', `${cara}:${C}`), on: true, replace: false }],
      [{ ref: self, messageRef, on: true, replace: false }], [{ ref, messageRef: 'f'.repeat(32), on: true, replace: false }],
      [{ ref: 'f'.repeat(32), messageRef, on: true, replace: false }], [{ ref, messageRef: 'nope', on: true, replace: false }],
      [{ ref, messageRef, on: 'yes', replace: false }], [{ ref, messageRef, on: true }], [{ ref, messageRef, on: true, replace: false, author: alice }],
      [{ ref, messageRef, on: true, replace: false }, 'https://evil.example/']];
    for (const [payload, sender = entrypoint] of refused) await assert.rejects(f.call('messages.pin', payload, sender), /capability refused/, JSON.stringify(payload));
    for (const payload of [{ ref: 'f'.repeat(32), index: 0 }, { ref, index: -1 }, { ref, index: 0.5 }, { ref }, { ref: chatRef('conv-cara'), index: 0 }]) {
      await assert.rejects(f.call('messages.pins', payload), /capability refused/, JSON.stringify(payload));
    }
    await f.settled('refused');
    assert.deepEqual([stateOf(f), f.h.requests.length], [before.state, before.requests]);
    assert.deepEqual(f.puts(cara), [], 'nothing ever reached the requester');
  } finally { await f.cleanup(); }
});

test('Note to Self pins locally and to this account\'s other devices only; a group message is unsupported (named gap), nothing written', async () => {
  const f = await messagesFixture();
  try {
    const self = await f.ref(SELF), note = await f.call('messages.send', { ref: self, text: 'note to pin', quoteRef: '' });
    await f.settled('noted'); await f.h.phoneReads();
    f.h.clock.now += 1000;
    const peerPuts = () => f.h.requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/v1/messages/') && !r.path.endsWith(f.h.ctx.aci)).length, peers = peerPuts();
    assert.deepEqual(await pin(f, self, note.messageRef), { schemaVersion: 1, applied: true, state: 'queued' });
    await f.settled('noted pin');
    assert.equal(peerPuts(), peers, 'no peer is addressed');
    const synced = (await f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(synced.map((d) => [d.destinationAci, d.content.kind, d.content.unpin, d.content.targetAuthorAci]), [[f.h.ctx.aci, 'pin', false, f.h.ctx.aci]]);
    assert.deepEqual((await banner(f, self)).texts, ['note to pin']);
    const group = await f.ref(GROUP), sent = await f.call('messages.send', { ref: group, text: 'to the group', quoteRef: '' });
    await f.settled('group sent');
    const before = { state: stateOf(f), requests: f.h.requests.length };
    assert.deepEqual(await pin(f, group, sent.messageRef), { schemaVersion: 1, applied: false, state: 'unsupported' });
    await f.settled('group refused');
    assert.deepEqual([stateOf(f), f.h.requests.length], [before.state, before.requests]);
  } finally { await f.cleanup(); }
});
