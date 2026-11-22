// MSGR-15.2-DESKTOP through the production path (fixtures/messages/harness.mjs `safety: true`: the real encrypted store,
// outbox, delivery session, initial/account sync, chat list, search writers, link-native peer sessions over real libsignal,
// safety-numbers.ts + safety-boundary.ts through the production dispatcher). Alice is another account on two devices
// (fixtures/messages/peers.mjs); she RE-REGISTERS here under a fresh identity key (new devices, new registration ids, as the
// server then answers her bundles). Only the network edge and the clock are controlled; every wait is a production
// settled() signal. MSGR_SAFETY_GATE=off composes the message path WITHOUT the safety gate (exactly the pre-fix messages.ts
// path, whose port is optional): the retained pre-fix red run is test/fixtures/safety/retained/prefix-red-hold.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { linkNative, safetyFingerprint } from '../dist/main/link-native.js';
import { changeNamespace, changeRecordId } from '../dist/main/safety-numbers.js';
// MSGR-11.92-DESKTOP: read through the namespace, so this suite still loads on the pre-fix build (no such export there).
import * as messagesApi from '../dist/main/messages-api.js';
import { permissionDecision } from '../dist/main/security.js';
import { alice, bob, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';
import { readQrV6 } from './fixtures/safety/qr-read.mjs';

const ALICE = 'Alice Liddell';
const refused = /capability refused/;
const b64 = (b) => Buffer.from(b).toString('base64');
const pinnedOf = (f, aci) => f.h.store().get('inbox', `peer-identity/${aci}`)?.value ?? null;
const changeOf = (f, aci) => f.h.store().get(changeNamespace, changeRecordId(aci));
/** The safety number this computer and `aci` share under `key`, computed independently of the capability. */
const expected = (f, aci, key) => {
  const own = linkNative.identity(f.h.ctx.identityKeyPair());
  return safetyFingerprint({ aci: f.h.ctx.aci, identityKey: own.publicKey }, { aci, identityKey: key });
};
/** Every PUT /v1/messages/<alice> body item this computer sent since `from`, with the answer status. */
const putsSince = (f, from) => f.puts(alice).slice(from);
const texts = async (device, f) => (await f.reads(device)).map((d) => JSON.parse(d.text));

/** Alice re-registers: a fresh identity on `n` devices (new registration ids); the relay now serves only these bundles. */
function reregister(f, n = 2, base = 8000) {
  const identity = Buffer.from(IdentityKeyPair.generate().serialize());
  const devices = Array.from({ length: n }, (_, i) => peerDevice({ aci: alice, deviceId: i + 1, identity, registrationId: base + i + 1 }));
  f.accounts.set(alice, devices);
  return devices;
}
/** Linked; Alice pinned by a first send both her devices read; then marked verified through the capability (the shown digits). */
async function verifiedAlice() {
  const f = await messagesFixture({ safety: true });
  const ref = await f.ref(ALICE);
  const first = await f.call('messages.send', { ref, text: 'quartz-safety-first', quoteRef: '' });
  await f.settled('first send');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  const shown = await f.call('safety.status', { ref });
  assert.equal(shown.state, 'unverified');
  assert.equal((await f.call('safety.verify', { ref, digits: shown.digits })).done, true);
  await f.settled('verified');
  return { f, ref, shown, first, original: f.device(alice, 1).identityKey };
}
/** Re-registers Alice and makes the next send discover it (410 -> fresh bundle -> foreign-identity): the change is recorded. */
async function changedAlice() {
  const v = await verifiedAlice(), { f, ref } = v;
  const fresh = reregister(f);
  const discover = await f.call('messages.send', { ref, text: 'quartz-safety-discovers', quoteRef: '' });
  await f.settled('change discovered');
  return { ...v, fresh, discover, since: f.puts(alice).length };
}

test('AC1 the safety number shown is exactly the 60 digits libsignal derives for this account and Alice, with a QR; no camera or permission is involved', async () => {
  const { f, ref, shown, original } = await verifiedAlice();
  try {
    const want = expected(f, alice, original);
    assert.match(shown.digits, /^\d{60}$/);
    assert.equal(shown.digits, want.displayable);
    const read = readQrV6(shown.qr.split('/'));
    assert.equal(read.text, want.scannable, 'the QR decodes, independently, to this computer\'s scannable fingerprint (standard base64)');
    assert.deepEqual(read.syndromes.flat().filter((v) => v !== 0), [], 'valid Reed-Solomon blocks');
    assert.equal(permissionDecision(), false, 'the permission path stays deny-all: no camera or media permission exists');
    const after = await f.call('safety.status', { ref });
    assert.deepEqual([after.state, after.digits], ['verified', want.displayable]);
  } finally { await f.cleanup(); }
});

test('AC1 Mark as verified persists across a relaunch over the same store and syncs ONE verifySync naming the identity that was shown', async () => {
  const { f, ref, original } = await verifiedAlice();
  let g = f;
  try {
    const docs = (await f.h.phoneReads()).map((d) => JSON.parse(d)).filter((d) => d.kind === 'verifySync');
    assert.equal(docs.length, 1, 'exactly one verifySync');
    assert.deepEqual(Object.keys(docs[0]).sort(), ['identityKey', 'kind', 'peerAci', 'timestamp', 'v']);
    assert.deepEqual([docs[0].v, docs[0].peerAci, docs[0].identityKey], [1, alice, b64(original)], 'the pinned key whose number was displayed');
    // A second Mark as verified of the same number sends nothing more.
    const again = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.verify', { ref, digits: again.digits })).done, true);
    await f.settled('again');
    assert.deepEqual((await f.h.phoneReads()).map((d) => JSON.parse(d)).filter((d) => d.kind === 'verifySync'), []);
    g = await f.relaunch();
    assert.equal((await g.call('safety.status', { ref: await g.ref(ALICE) })).state, 'verified', 'persisted in the encrypted store');
  } finally { await g.cleanup(); }
});

test('AC1 verify refuses whole for digits other than the ones shown, a malformed or unknown ref, a group chat and extra fields', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const ref = await f.ref(ALICE);
    await f.call('messages.send', { ref, text: 'pin first', quoteRef: '' }); await f.settled('pinned');
    const shown = await f.call('safety.status', { ref });
    for (const digits of ['', '1'.repeat(60), shown.digits.slice(1)]) await assert.rejects(f.call('safety.verify', { ref, digits }), refused, digits);
    for (const bad of ['', 'f'.repeat(32), ref.toUpperCase(), alice]) await assert.rejects(f.call('safety.status', { ref: bad }), refused, bad);
    await assert.rejects(f.call('safety.status', { ref: await f.ref('Book club') }), refused, 'a group has no safety number');
    await assert.rejects(f.call('safety.verify', { ref, digits: shown.digits, aci: alice }), refused);
    await f.settled('refusals');
    assert.equal((await f.call('safety.status', { ref })).state, 'unverified', 'nothing was verified');
    assert.deepEqual((await f.h.phoneReads()).map((d) => JSON.parse(d)).filter((d) => d.kind === 'verifySync'), []);
  } finally { await f.cleanup(); }
});

test('AC2 a previously verified peer\'s changed identity is recorded and shown as changed, with the NEW key\'s safety number', async () => {
  const { f, ref, fresh, original } = await changedAlice();
  try {
    assert.deepEqual(changeOf(f, alice)?.candidate, b64(fresh[0].identityKey), 'the change names the key the server now serves');
    assert.equal(pinnedOf(f, alice), b64(original), 'nothing re-pinned');
    const s = await f.call('safety.status', { ref });
    assert.deepEqual([s.state, s.digits], ['changed', expected(f, alice, fresh[0].identityKey).displayable]);
  } finally { await f.cleanup(); }
});

test('AC2 while the change is unaccepted EVERY send entry point holds: text, attachment, edit, receipt and typing leave nothing on the relay', async () => {
  const { f, ref, first, since } = await changedAlice();
  try {
    const text = await f.call('messages.send', { ref, text: 'quartz-safety-held', quoteRef: '' });
    assert.deepEqual([text.sent, text.state], [true, 'held'], 'taken (written, retained), but held');
    const attachment = await f.messages.sendAttachment(ref, 'quartz-safety-file', (timestamp) => Buffer.from(JSON.stringify({ v: 1, kind: 'text', timestamp, body: 'quartz-safety-file' })), async () => undefined);
    assert.equal(attachment.state, 'held');
    const edit = await f.call('messages.edit', { ref, messageRef: first.messageRef, text: 'quartz-safety-edited' });
    assert.deepEqual([edit.edited, edit.state], [true, 'held']);
    assert.equal(await f.messages.sendReceipt(alice, 'read', [1]), false, 'the receipt is retained, not queued');
    assert.equal(await f.messages.typing(ref, 'started'), false, 'no typing signal');
    await f.settled('held sends');
    assert.deepEqual(putsSince(f, since), [], 'no PUT /v1/messages/<alice> at all while held: the relay capture is silent');
    const shown = (await f.transcript(ALICE)).map((r) => r.text);
    assert.ok(shown.includes('quartz-safety-held'), 'the held message is in the transcript (written, not lost)');
  } finally { await f.cleanup(); }
});

test('AC2 a GROUP send holds too: a verified member whose identity changed while it still holds this device\'s sender key gets no group batch (and nobody does)', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const group = await f.ref('Book club');
    await f.call('messages.send', { ref: group, text: 'quartz-safety-group-first', quoteRef: '' });
    await f.settled('first group send: Bob pinned and handed this device\'s sender key');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200]);
    const pinned = pinnedOf(f, bob);
    assert.ok(typeof pinned === 'string' && pinned !== '', 'Bob pinned by the hand-off');
    // This account's phone verified Bob (the synced verifySync naming the pinned key).
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: bob, identityKey: pinned }]);
    await f.settled('Bob verified');
    // Bob re-registers; his next 1:1 message (under the new key) is refused `identity`: the change is recorded. Bob is still
    // listed in `distributed`, so the group text would go straight to groupSeal without a new hand-off.
    const fresh = peerDevice({ aci: bob, deviceId: 1, identity: Buffer.from(IdentityKeyPair.generate().serialize()), registrationId: 8101 });
    f.accounts.set(bob, [fresh]);
    await f.pairWith(fresh);
    await f.deliver([await f.frame(fresh, textDoc(f.h.clock.now, 'bob under a new key'))]);
    assert.equal(f.messages.refusals().identity, 1);
    assert.ok(changeOf(f, bob), 'the change is recorded');
    const groups = f.groupPuts().length, handoffs = f.puts(bob).length;
    f.h.clock.now += 1000;
    const held = await f.call('messages.send', { ref: group, text: 'quartz-safety-group-held', quoteRef: '' });
    await f.settled('held group send');
    assert.deepEqual([held.sent, held.state], [true, 'held'], 'taken (written, retained), but held');
    assert.equal(f.groupPuts().length, groups, 'no PUT /v1/groups/<id>/messages while a verified member\'s change is unaccepted');
    assert.equal(f.puts(bob).length, handoffs, 'no hand-off either');
    await f.messages.resume(); await f.settled('a reconnect drains nothing held');
    assert.equal(f.groupPuts().length, groups, 'still held after a reconnect');
    assert.ok((await f.transcript('Book club')).some((r) => r.text === 'quartz-safety-group-held'), 'written, not lost');
  } finally { await f.cleanup(); }
});

test('AC2 accepting the shown safety number re-pins exactly that key and releases every held message: each new device decrypts each once', async () => {
  const { f, ref, fresh } = await changedAlice();
  try {
    await f.call('messages.send', { ref, text: 'quartz-safety-held', quoteRef: '' });
    await f.settled('held');
    const shown = await f.call('safety.status', { ref });
    await assert.rejects(f.call('safety.accept', { ref, digits: '1'.repeat(60) }), refused, 'not the number shown');
    assert.equal((await f.call('safety.accept', { ref, digits: shown.digits })).done, true);
    await f.settled('accepted');
    assert.equal(pinnedOf(f, alice), b64(fresh[0].identityKey), 'pinned: exactly the shown candidate bytes');
    assert.equal(changeOf(f, alice), null, 'the change record is closed');
    for (const device of fresh) {
      const bodies = (await texts(device, f)).filter((d) => d.kind === 'text').map((d) => d.body);
      for (const body of ['quartz-safety-discovers', 'quartz-safety-held']) assert.equal(bodies.filter((b) => b === body).length, 1, `${body} once on device ${device.deviceId}`);
    }
    const after = await f.call('safety.status', { ref });
    assert.equal(after.state, 'unverified', 'Accept is not Verify: the badge stays off');
    const later = await f.call('messages.send', { ref, text: 'quartz-safety-after', quoteRef: '' });
    assert.equal(later.state, 'queued', 'sending flows again');
    // An accept with nothing left to accept is done: false, writing nothing.
    assert.equal((await f.call('safety.accept', { ref, digits: after.digits })).done, false);
  } finally { await f.cleanup(); }
});

test('AC2 decisive: the server serving a THIRD key before Accept never gets it trusted: the shown key is pinned, the third is a new change, still held', async () => {
  const { f, ref, fresh } = await changedAlice();
  try {
    const shown = await f.call('safety.status', { ref });
    const third = reregister(f, 2, 9000);
    assert.equal((await f.call('safety.accept', { ref, digits: shown.digits })).done, true);
    await f.settled('accepted, then the drain meets the third key');
    assert.equal(pinnedOf(f, alice), b64(fresh[0].identityKey), 'the shown candidate, never the server\'s key of the moment');
    assert.notEqual(pinnedOf(f, alice), b64(third[0].identityKey));
    assert.equal(changeOf(f, alice)?.candidate, b64(third[0].identityKey), 'the third key is recorded as a new change');
    const s = await f.call('safety.status', { ref });
    assert.deepEqual([s.state, s.digits], ['changed', expected(f, alice, third[0].identityKey).displayable]);
    for (const device of third) assert.deepEqual(await texts(device, f), [], `third-key device ${device.deviceId} can read nothing`);
    const again = await f.call('messages.send', { ref, text: 'quartz-safety-third', quoteRef: '' });
    assert.equal(again.state, 'held');
  } finally { await f.cleanup(); }
});

test('AC2 decisive: an Accept of digits the screen showed BEFORE the candidate moved to a third key is refused and pins nothing', async () => {
  const { f, ref, original } = await changedAlice();
  try {
    const stale = await f.call('safety.status', { ref });
    const third = reregister(f, 2, 9000);
    // The message path reports a bundle under a third key (as its seal does on a foreign-identity install): the candidate moves.
    assert.equal(await f.safety.changed(alice, third[0].identityKey), true);
    assert.equal(changeOf(f, alice)?.candidate, b64(third[0].identityKey));
    await assert.rejects(f.call('safety.accept', { ref, digits: stale.digits }), refused);
    assert.equal(pinnedOf(f, alice), b64(original), 'nothing re-pinned');
    assert.equal((await f.call('safety.status', { ref })).state, 'changed');
  } finally { await f.cleanup(); }
});

test('AC2 a message under a new key from a previously verified peer records a change; the next send names the key from the server\'s bundle and holds', async () => {
  const { f, ref } = await verifiedAlice();
  try {
    const fresh = reregister(f);
    await f.pairWith(fresh[0]);
    await f.deliver([await f.frame(fresh[0], textDoc(f.h.clock.now, 'under a new key'))]);
    assert.equal(f.messages.refusals().identity, 1, 'refused as identity, never decrypted into the history');
    assert.equal(changeOf(f, alice)?.candidate, '', 'recorded, key not yet known');
    assert.deepEqual([(await f.call('safety.status', { ref })).state, (await f.call('safety.status', { ref })).digits], ['changed', '']);
    const since = f.puts(alice).length;
    const held = await f.call('messages.send', { ref, text: 'quartz-safety-inbound', quoteRef: '' });
    await f.settled('held');
    assert.equal(held.state, 'held');
    assert.deepEqual(putsSince(f, since), []);
    assert.equal(changeOf(f, alice)?.candidate, b64(fresh[0].identityKey), 'the candidate came from GET /v1/keys');
    assert.equal((await f.call('safety.status', { ref })).digits, expected(f, alice, fresh[0].identityKey).displayable);
  } finally { await f.cleanup(); }
});

test('AC2 a candidate-less change whose bundle the relay cannot serve stops the drain and backs off: one GET per pass, never one per held message', async () => {
  const { f, ref } = await verifiedAlice();
  try {
    const fresh = reregister(f);
    await f.pairWith(fresh[0]);
    await f.deliver([await f.frame(fresh[0], textDoc(f.h.clock.now, 'under a new key'))]);
    assert.equal(changeOf(f, alice)?.candidate, '', 'recorded, key not yet known');
    const since = f.puts(alice).length;
    // The relay cannot serve Alice's bundle now (GET /v1/keys/<alice>/1 answers 404).
    f.accounts.set(alice, []);
    for (const n of [1, 2, 3]) {
      f.h.clock.now += 1;
      const held = await f.call('messages.send', { ref, text: `quartz-safety-unreachable-${n}`, quoteRef: '' });
      assert.equal(held.state, 'held', `send ${n} is still said held`);
    }
    await f.settled('held while unreachable');
    const before = f.fetches.calls;
    await f.messages.resume(); await f.settled('a reconnect drain');
    assert.equal(f.fetches.calls - before, 1, 'the drain stops at the first unreachable bundle (as an offline seal does)');
    assert.equal(changeOf(f, alice)?.candidate, '', 'nothing recorded from a failed fetch');
    // Reachable again: the next reconnect names the candidate from the server's bundle; still held, nothing sent.
    f.accounts.set(alice, fresh);
    await f.messages.resume(); await f.settled('reachable again');
    assert.equal(changeOf(f, alice)?.candidate, b64(fresh[0].identityKey));
    assert.deepEqual(putsSince(f, since), [], 'nothing left for Alice while the change is unaccepted');
  } finally { await f.cleanup(); }
});

test('MSGR-11.92 N2 a held send cools down: relay-200 drains inside heldRetryMs re-try it zero times, past it once; a reconnect and Accept at once', async () => {
  const { f, ref, fresh } = await changedAlice();
  const heldRetryMs = messagesApi.heldRetryMs ?? 30_000;
  try {
    const held = await f.call('messages.send', { ref, text: 'quartz-safety-held', quoteRef: '' });
    assert.equal(held.state, 'held');
    const group = await f.ref('Book club');
    const groupSend = async (text) => { f.h.clock.now += 1; await f.call('messages.send', { ref: group, text, quoteRef: '' }); await f.settled(text); };
    await groupSend('quartz-n2-warm');
    // One attempt of a held item is one `identity` refusal at its seal (safety-numbers.ts held()), before any progress write.
    const attempts = () => f.messages.refusals().identity;
    let at = attempts();
    const groups = f.groupPuts().length;
    await groupSend('quartz-n2-a'); await groupSend('quartz-n2-b');
    assert.deepEqual(f.groupPuts().slice(groups).map((p) => p.status), [200, 200], 'two relay 200s, each of which drains');
    assert.equal(attempts() - at, 0, 'inside the cool-down neither drain re-tries the two held items (discovering + held)');
    f.h.clock.now += heldRetryMs;
    at = attempts();
    await groupSend('quartz-n2-c');
    assert.equal(attempts() - at, 2, 'past the cool-down: each held item once');
    at = attempts();
    await f.messages.resume(); await f.settled('a reconnect');
    assert.equal(attempts() - at, 2, 'a reconnect re-tries each held item at once, cooling down or not');
    const shown = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.accept', { ref, digits: shown.digits })).done, true);
    await f.settled('accepted inside the cool-down');
    for (const device of fresh) {
      const bodies = (await texts(device, f)).filter((d) => d.kind === 'text').map((d) => d.body);
      assert.equal(bodies.filter((b) => b === 'quartz-safety-held').length, 1, `released at once to device ${device.deviceId}`);
    }
  } finally { await f.cleanup(); }
});

test('AC2 scope: a peer that was NEVER verified keeps today\'s refusal (foreign-identity, retired), records no change and is never held', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const ref = await f.ref(ALICE);
    await f.call('messages.send', { ref, text: 'pin first', quoteRef: '' }); await f.settled('pinned');
    for (const n of [1, 2]) await f.reads(f.device(alice, n));
    reregister(f);
    await f.call('messages.send', { ref, text: 'to the new key', quoteRef: '' }); await f.settled('refused');
    const second = await f.call('messages.send', { ref, text: 'again', quoteRef: '' }); await f.settled('again');
    assert.notEqual(second.state, 'held');
    assert.ok(f.messages.refusals()['foreign-identity'] >= 1, 'refused as foreign-identity');
    assert.equal(changeOf(f, alice), undefined, 'no change record');
    assert.equal((await f.call('safety.status', { ref })).state, 'unverified');
  } finally { await f.cleanup(); }
});

test('AC1 verifySync replays and an older one from another own device converge once (last writer wins per peer)', async () => {
  const { f, ref, original } = await verifiedAlice();
  try {
    const stored = f.h.store().get('profile', 'account-state').versions[`verify:${alice}`];
    assert.deepEqual(stored[1], b64(original));
    const doc = { v: 1, kind: 'verifySync', timestamp: stored[0], peerAci: alice, identityKey: b64(original) };
    const older = { ...doc, timestamp: stored[0] - 1, identityKey: b64(Buffer.concat([Buffer.of(5), Buffer.alloc(32, 7)])) };
    const before = f.h.account.stats().extensions.verifySync;
    await f.h.phoneSends([doc, doc, older]);
    await f.settled('replays');
    assert.equal(f.h.account.stats().extensions.verifySync, before, 'nothing re-applied');
    assert.deepEqual(f.h.store().get('profile', 'account-state').versions[`verify:${alice}`], stored);
    assert.equal((await f.call('safety.status', { ref })).state, 'verified');
  } finally { await f.cleanup(); }
});
