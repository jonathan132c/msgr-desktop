// MSGR-15.9-DESKTOP: the libsignal call session (call-native.ts) between two REAL encrypted stores with REAL prekeys:
// PQXDH from a served bundle, PreKeySignalMessage then SignalMessage, one-time prekeys consumed once, records only in
// the encrypted store, and fail-closed refusal once the store is closed (a wipe in progress).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callPlaintext, decodeBundles, decodeCallPlaintext } from '../dist/main/call-codec.js';
import { callConsumedFormat, callSessionFormat } from '../dist/main/call-native.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { aliceAci, bobAci, callPeer, canaries, fakeRelay } from './fixtures/call/harness.mjs';

const offer = (sdp = `v=0\r\no=- ${canaries.sdp} 2 IN IP4 127.0.0.1\r\n`) => ({ v: 1, kind: 'call', callId: 'c-1', type: 'offer', sdp, video: false });
async function pair() {
  const relay = fakeRelay();
  const alice = await callPeer(relay, aliceAci, { phone: false }), bob = await callPeer(relay, bobAci, { phone: false });
  const bundle = async (aci) => { const r = await relay.http(aliceAci, 2)('GET', `/v1/keys/${aci}/*`, null); return decodeBundles(r.status, r.body); };
  return { relay, alice, bob, bundle, cleanup: async () => { await alice.cleanup(); await bob.cleanup(); } };
}

test('a sealed call document opens only at the peer, first as a PreKeySignalMessage, then both ways', async () => {
  const p = await pair();
  try {
    assert.deepEqual(await p.alice.cipher.devices(bobAci), []);
    assert.equal(await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci)), 1);
    assert.deepEqual(await p.alice.cipher.devices(bobAci), [2]);
    const [item] = await p.alice.cipher.seal(bobAci, callPlaintext(offer()));
    assert.equal(item.destinationDeviceId, 2);
    assert.equal(item.destinationRegistrationId, p.bob.context().registrationId);
    assert.equal(Buffer.from(item.content, 'base64').includes(Buffer.from(canaries.sdp)), false, 'ciphertext, not the document');
    const opened = await p.bob.cipher.open(aliceAci, 2, item.content);
    assert.deepEqual(decodeCallPlaintext(opened), offer());
    // Bob now holds a session and answers without any bundle fetch; Alice opens his SignalMessage.
    const [reply] = await p.bob.cipher.seal(aliceAci, callPlaintext({ v: 1, kind: 'call', callId: 'c-1', type: 'hangup', video: false, reason: 'normal' }));
    assert.equal(decodeCallPlaintext(await p.alice.cipher.open(bobAci, 2, reply.content)).type, 'hangup');
    // The one-time EC and Kyber prekeys the bundle carried are now consumed on Bob's side, in his encrypted store.
    const consumed = p.bob.store().get('session', 'call/consumed');
    assert.equal(consumed.format, callConsumedFormat); assert.equal(consumed.oneTime.length, 1); assert.equal(consumed.pq.length, 1);
    assert.equal(p.alice.store().get('session', `call/session/${bobAci}.2`).format, callSessionFormat);
  } finally { await p.cleanup(); }
});

test('a replayed first message cannot open a second session from the same consumed one-time prekey', async () => {
  const p = await pair();
  try {
    await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci));
    const [item] = await p.alice.cipher.seal(bobAci, callPlaintext(offer()));
    assert.ok(await p.bob.cipher.open(aliceAci, 2, item.content));
    // A different sender address replaying it has no session and the prekey is gone: refused.
    assert.equal(await p.bob.cipher.open(aliceAci, 3, item.content), null);
  } finally { await p.cleanup(); }
});

test('tampered or foreign ciphertext opens to null, never throws', async () => {
  const p = await pair();
  try {
    await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci));
    const [item] = await p.alice.cipher.seal(bobAci, callPlaintext(offer()));
    const bytes = Buffer.from(item.content, 'base64'); bytes[bytes.length - 5] ^= 0xff;
    assert.equal(await p.bob.cipher.open(aliceAci, 2, bytes.toString('base64')), null);
    assert.equal(await p.bob.cipher.open(aliceAci, 2, Buffer.from('garbage').toString('base64')), null);
    assert.equal(await p.bob.cipher.open(aliceAci, 2, ''), null);
  } finally { await p.cleanup(); }
});

test('session records are encrypted at rest: no canary or ratchet plaintext in any file of either store', async () => {
  const p = await pair();
  try {
    await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci));
    const [item] = await p.alice.cipher.seal(bobAci, callPlaintext(offer()));
    await p.bob.cipher.open(aliceAci, 2, item.content);
    const record = Buffer.from(p.alice.store().get('session', `call/session/${bobAci}.2`).record, 'base64');
    for (const dir of [p.alice.s.dir, p.bob.s.dir]) {
      assert.deepEqual(await scanForSecrets(dir, [canaries.sdp, 'msgr-call-session/1', record.subarray(0, 48), bobAci, aliceAci]), []);
    }
  } finally { await p.cleanup(); }
});

test('with the store closed (a wipe in progress) every operation refuses: nothing sealed, opened or kept in memory', async () => {
  const p = await pair();
  try {
    await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci));
    const [item] = await p.alice.cipher.seal(bobAci, callPlaintext(offer()));
    p.alice.closeStore(); p.bob.closeStore();
    assert.deepEqual(await p.alice.cipher.seal(bobAci, callPlaintext(offer())), []);
    assert.deepEqual(await p.alice.cipher.devices(bobAci), []);
    assert.equal(await p.bob.cipher.open(aliceAci, 2, item.content), null);
    assert.equal(await p.alice.cipher.addBundles(bobAci, await p.bundle(bobAci)), 0);
  } finally { await p.cleanup(); }
});
