// MSGR-12.6-DESKTOP AC2/AC3: the production link flow opens the phone's sealed envelope through the native libsignal
// adapter, exchanges the one-time link code on PUT /v1/devices/link with natively generated credentials, validates the
// server's answer BEFORE committing, and persists the linked identity encrypted. Each failure class is a distinct,
// observable outcome, and none of them leaves a partially linked store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeEnvelope, decodePlaintext, linkCodeLength } from '../dist/main/link-codec.js';
import { ephemeralFrom, linkNative, openEnvelope } from '../dist/main/link-native.js';
import { linkedDeviceRecordFields, linkedDeviceRecordId } from '../dist/main/identity-adapter.js';
import { codeLifetimeMs, defaultDeviceName, deviceLimitMessage } from '../dist/main/provisioning.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { freshStore, linkHarness, phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { aci, fixturePrivateKey, iosVector, linkCode, newIdentity, otherAci, plaintextJson, respondWith, seal, serverResponses }
  from './fixtures/provisioning/phone.mjs';

const v = iosVector;
const vectorFrame = JSON.stringify(v.envelope);

test('the authentic MSGR-7.3-IOS envelope opens byte-exactly through the production native adapter', () => {
  const desktop = ephemeralFrom(fixturePrivateKey(v.newDevicePrivateHex));
  assert.equal(desktop.publicKey.toString('hex'), v.newDevicePublicHex, 'libsignal derives the vector\'s public key');
  const envelope = decodeEnvelope(vectorFrame);
  assert.ok(envelope, 'the relayed body decodes');
  assert.equal(envelope.ephemeralPublicKey.toString('hex'), v.ephemeralPublicHex); assert.equal(envelope.nonce.toString('hex'), v.nonceHex);
  assert.equal(desktop.open(envelope)?.toString('utf8'), v.plaintext);
  assert.equal(openEnvelope(fixturePrivateKey(v.newDevicePrivateHex), envelope)?.toString('utf8'), v.plaintext);
});
test('the test phone is the iOS producer: it reproduces the pinned ciphertext byte for byte', () => {
  const frame = seal(Buffer.from(v.plaintext), Buffer.from(v.newDevicePublicHex, 'hex'),
    { ephemeral: fixturePrivateKey(v.ephemeralPrivateHex), nonce: Buffer.from(v.nonceHex, 'hex') });
  assert.equal(frame, vectorFrame);
});
test('a tampered authentic envelope never opens (ciphertext, tag, nonce or ephemeral key)', () => {
  const envelope = decodeEnvelope(vectorFrame);
  const flip = (buf, at) => { const copy = Buffer.from(buf); copy[at] ^= 0x01; return copy; };
  const key = fixturePrivateKey(v.newDevicePrivateHex);
  for (const [name, tampered] of [['ciphertext', { ...envelope, ciphertext: flip(envelope.ciphertext, 3) }],
    ['tag', { ...envelope, ciphertext: flip(envelope.ciphertext, envelope.ciphertext.length - 1) }],
    ['nonce', { ...envelope, nonce: flip(envelope.nonce, 0) }], ['ephemeral key', { ...envelope, ephemeralPublicKey: flip(envelope.ephemeralPublicKey, 9) }]]) {
    assert.equal(openEnvelope(key, tampered), null, name);
  }
  assert.equal(openEnvelope(fixturePrivateKey('44'.repeat(32)), envelope), null, 'another device key cannot open it');
  assert.equal(linkNative.ephemeral().open(envelope), null, 'a fresh production code cannot open it');
});
test('the authentic vector carries placeholder values, so the decoder opens it and then refuses it as a link', () => {
  const opened = Buffer.from(v.plaintext);
  assert.equal(decodePlaintext(opened), null, 'linkCode "L" is not a server link code');
  const realCode = plaintextJson({ aci: '00000000-0000-4000-8000-000000000001', identityKeyPair: Buffer.from([0]), linkCode: linkCode() });
  const decoded = decodePlaintext(realCode);
  assert.ok(decoded, 'the iOS field layout decodes'); assert.equal(decoded.profileKey, null, 'no profileKey: optional');
  assert.equal(linkNative.identity(decoded.identityKeyPair), null, 'the placeholder identity is refused natively');
});
test('the plaintext decoder takes exactly v/aci/identityKeyPair/linkCode and an optional non-null profileKey', () => {
  const base = { aci, identityKeyPair: newIdentity(), linkCode: linkCode() };
  assert.ok(decodePlaintext(plaintextJson(base)));
  assert.equal(decodePlaintext(plaintextJson({ ...base, profileKey: Buffer.alloc(32, 1) })).profileKey.length, 32);
  const json = (record) => Buffer.from(JSON.stringify(record));
  const good = JSON.parse(plaintextJson({ ...base, profileKey: Buffer.alloc(32, 1) }).toString());
  for (const field of ['v', 'aci', 'identityKeyPair', 'linkCode']) {
    const { [field]: _gone, ...without } = good;
    assert.equal(decodePlaintext(json(without)), null, `${field} absent`);
    assert.equal(decodePlaintext(json({ ...good, [field]: null })), null, `${field} null`);
  }
  assert.equal(decodePlaintext(json({ ...good, profileKey: null })), null, 'profileKey is never null when present');
  assert.equal(decodePlaintext(json({ ...good, profileKey: Buffer.alloc(31).toString('base64') })), null, 'profileKey is 32 bytes');
  assert.equal(decodePlaintext(json({ ...good, v: 2 })), null, 'only v1');
  assert.equal(decodePlaintext(json({ ...good, aci: good.aci.toUpperCase() })).aci, good.aci, 'an aci is compared case-insensitively');
  assert.equal(decodePlaintext(json({ ...good, aci: 'not-a-uuid' })), null, 'an aci is a uuid');
  for (const invented of ['deviceCredential', 'password', 'registrationId', 'archiveKey', 'historyKey', 'number']) {
    assert.equal(decodePlaintext(json({ ...good, [invented]: 'x' })), null, `${invented}: no credential or history key is accepted`);
  }
  assert.equal(linkCodeLength, 43);
});

test('AC2: a phone envelope links: native credentials, the exchange, validation, then one encrypted commit', async () => {
  const s = await freshStore();
  try {
    const seenAtExchange = [];
    const h = linkHarness({ store: s.store, respond: (body) => {
      seenAtExchange.push(s.store.get('protocol', linkedDeviceRecordId));
      return respondWith(serverResponses.linked)(body);
    } });
    const shown = await h.flow.newCode();
    assert.equal(shown.state, 'waiting');
    const phone = phoneEnvelope(shown);
    h.channels[0].deliver(phone.frame);
    const done = await h.flow.settled();
    assert.deepEqual({ state: done.state, reason: done.reason }, { state: 'ready-for-initial-sync', reason: '' });
    assert.equal(h.puts.length, 1, 'exactly one PUT /v1/devices/link');
    const put = h.puts[0];
    assert.deepEqual(Object.keys(put), ['linkCode', 'registrationId', 'device']); assert.deepEqual(Object.keys(put.device), ['name', 'password']);
    assert.equal(put.linkCode, phone.code, 'the one-time link code from the envelope is spent');
    assert.ok(Number.isInteger(put.registrationId) && put.registrationId >= 1 && put.registrationId <= 16383);
    assert.equal(put.device.name, defaultDeviceName); assert.ok(put.device.password.length >= 16);
    assert.deepEqual(seenAtExchange, [undefined], 'nothing is committed before the server answered');
    const ctx = h.flow.context();
    assert.equal(ctx.state, 'ready-for-initial-sync');
    assert.deepEqual({ aci: ctx.aci, deviceId: ctx.deviceId, registrationId: ctx.registrationId },
      { aci, deviceId: serverResponses.linked.body.deviceId, registrationId: put.registrationId });
    assert.ok(ctx.identityKeyPair().equals(phone.identity)); assert.ok(ctx.profileKey().equals(phone.profileKey));
    assert.deepEqual(ctx.deviceAuth(), { username: `${aci}.2`, password: put.device.password });
    assert.equal(h.channels[0].closed, true, 'the provisioning socket is closed'); assert.equal(h.keys[0].discarded, true, 'the ephemeral key is gone');
    // Durable and encrypted: a fresh open of the same store restores it, and no secret is on disk in the clear.
    s.store.close();
    const reopened = await s.reopen();
    const record = reopened.store.get('protocol', linkedDeviceRecordId);
    assert.deepEqual(Object.keys(record), [...linkedDeviceRecordFields], 'the record holds exactly these fields: no invented credential');
    reopened.store.close();
    const hits = await scanForSecrets(s.dir, [phone.identity, phone.identity.toString('base64'), put.device.password, phone.code, aci,
      phone.profileKey.toString('base64')]);
    assert.deepEqual(hits, [], 'no linked secret reaches the disk in the clear');
  } finally { await s.cleanup(); }
});
test('AC2: the phone carries no device credential: the password and registration id are generated natively per link', async () => {
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const s = await freshStore();
    try {
      const h = linkHarness({ store: s.store });
      const phone = phoneEnvelope(await h.flow.newCode(), { code: linkCode('C') });
      h.channels[0].deliver(phone.frame); await h.flow.settled();
      runs.push(h.puts[0]);
    } finally { await s.cleanup(); }
  }
  assert.notEqual(runs[0].device.password, runs[1].device.password, 'a fresh native password per link');
  assert.equal(runs[0].linkCode, runs[1].linkCode, 'the same envelope fields, so nothing came from the envelope');
});

// MSGR-12.8-DESKTOP: the deliberately revised key lifecycle. With a history port, a successful link hands over the still-open
// provisioning channel and a holder of the link-session key that opens exactly ONE history decision (HKDF info
// msgr-history-transfer) and never a provisioning envelope; the provisioning key itself is still discarded after its one
// envelope. Pre-fix red run (the flow ignored the port, closed the channel, kept nothing): fixtures/history/retained/prefix-red-provisioning.log.
test('MSGR-12.8: once linked, the history port gets the open channel and a one-decision key bound to this account, device and link code', async () => {
  const { createLinkFlow } = await import('../dist/main/provisioning.js');
  const { controlledPorts } = await import('./fixtures/provisioning/phone.mjs');
  const { spyNative } = await import('./fixtures/provisioning/flow.mjs');
  const { decisionJson, sealDecision } = await import('./fixtures/history/phone.mjs');
  const s = await freshStore();
  try {
    const native = spyNative(), handoffs = [];
    const controlled = controlledPorts({ native: native.native, store: s.store, respond: respondWith(serverResponses.linked) });
    const flow = createLinkFlow({ ...controlled.ports, history: (h) => handoffs.push(h) });
    const shown = await flow.newCode();
    const phone = phoneEnvelope(shown);
    controlled.channels[0].deliver(phone.frame);
    assert.equal((await flow.settled()).state, 'ready-for-initial-sync');
    assert.equal(handoffs.length, 1, 'one hand-off per link');
    const [h] = handoffs;
    assert.deepEqual({ aci: h.aci, deviceId: h.deviceId, linkCode: h.linkCode }, { aci, deviceId: serverResponses.linked.body.deviceId, linkCode: phone.code });
    assert.equal(h.channel, controlled.channels[0], 'the SAME provisioning channel'); assert.equal(controlled.channels[0].closed, false, 'kept open for the decision');
    assert.equal(native.keys[0].discarded, true, 'the provisioning key is still discarded after its one envelope');
    assert.equal(native.keys[0].open(decodeEnvelope(phone.frame)), null, 'no second provisioning envelope opens');
    const reprovision = decodeEnvelope(seal(plaintextJson({ aci, identityKeyPair: newIdentity(), linkCode: linkCode('D') }), phone.scanned.key));
    assert.equal(h.key.open(reprovision), null, 'the history holder never opens a provisioning envelope');
    assert.equal(h.key.discarded, true, 'and that attempt spent it: one envelope, whatever it was');
    // A fresh link: the holder opens the phone's decision (sealed to the QR key under msgr-history-transfer) exactly once.
    const s2 = await freshStore();
    try {
      const n2 = spyNative(), got = [];
      const c2 = controlledPorts({ native: n2.native, store: s2.store, respond: respondWith(serverResponses.linked) });
      const f2 = createLinkFlow({ ...c2.ports, history: (x) => got.push(x) });
      const p2 = phoneEnvelope(await f2.newCode());
      c2.channels[0].deliver(p2.frame); await f2.settled();
      const decision = decisionJson({ decision: 'startFresh', aci, deviceId: 2, linkCode: p2.code });
      const envelope = decodeEnvelope(sealDecision(decision, p2.scanned.key));
      assert.equal(got[0].key.open(envelope)?.toString('utf8'), decision.toString('utf8'));
      assert.equal(got[0].key.open(envelope), null, 'a replayed decision never opens');
    } finally { await s2.cleanup(); }
  } finally { await s.cleanup(); }
});
test('MSGR-12.8: a link that fails hands nothing over: the channel closes and no key survives', async () => {
  const { createLinkFlow } = await import('../dist/main/provisioning.js');
  const { controlledPorts } = await import('./fixtures/provisioning/phone.mjs');
  const { spyNative } = await import('./fixtures/provisioning/flow.mjs');
  for (const [name, respond] of [['device limit', respondWith(serverResponses.deviceLimit)], ['network', () => { throw new Error('ECONNRESET'); }]]) {
    const s = await freshStore();
    try {
      const native = spyNative(), handoffs = [];
      const controlled = controlledPorts({ native: native.native, store: s.store, respond });
      const flow = createLinkFlow({ ...controlled.ports, history: (h) => handoffs.push(h) });
      const shown = await flow.newCode();
      controlled.channels[0].deliver(phoneEnvelope(shown).frame);
      assert.equal((await flow.settled()).state, 'failed', name);
      assert.deepEqual(handoffs, [], `${name}: nothing handed over`);
      assert.equal(controlled.channels[0].closed, true, `${name}: the channel is closed`); assert.equal(native.keys[0].discarded, true);
    } finally { await s.cleanup(); }
  }
});

async function failingLink({ respond, deliver, before }) {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store, respond });
    const shown = await h.flow.newCode();
    if (before) before(h);
    h.channels[0].deliver(deliver(shown));
    const done = await h.flow.settled();
    const stored = h.flow.context().state;
    s.store.close();
    const files = await readdir(join(s.dir, 'device-store'));
    return { done, puts: h.puts, stored, files };
  } finally { await s.cleanup(); }
}
const expectNoLink = (r, name) => {
  assert.equal(r.stored, 'unlinked', `${name}: nothing linked`);
  assert.equal(r.files.includes('protocol.rec'), false, `${name}: no linked-device record was ever written`);
};
test('AC2: decryption failures (tampered, wrong key, malformed, invalid identity) stop before any exchange', async () => {
  const cases = {
    tampered: (shown) => { const e = JSON.parse(phoneEnvelope(shown).frame); const c = Buffer.from(e.ciphertext, 'base64'); c[5] ^= 1;
      return JSON.stringify({ ...e, ciphertext: c.toString('base64') }); },
    'sealed for another code': () => seal(plaintextJson({ aci, identityKeyPair: newIdentity(), linkCode: linkCode() }),
      Buffer.from(v.newDevicePublicHex, 'hex')),
    'not an envelope': () => '{"ephemeralPublicKey":"AA=="}',
    'the authentic iOS vector (placeholder identity)': () => vectorFrame,
    'invalid identity key pair': (shown) => phoneEnvelope(shown, { identity: Buffer.from([0]) }).frame,
    'an invented device credential': (shown) => phoneEnvelope(shown, { extra: { deviceCredential: 'x' } }).frame,
  };
  for (const [name, deliver] of Object.entries(cases)) {
    const r = await failingLink({ respond: respondWith(serverResponses.linked), deliver });
    assert.deepEqual({ state: r.done.state, reason: r.done.reason }, { state: 'failed', reason: 'invalid-envelope' }, name);
    assert.equal(r.puts.length, 0, `${name}: a decrypt/validation failure never reaches the server`);
    expectNoLink(r, name);
  }
});
test('AC2: an expired code cannot link, on the injected clock', async () => {
  const r = await failingLink({ respond: respondWith(serverResponses.linked), deliver: (shown) => phoneEnvelope(shown).frame,
    before: (h) => { h.clock.now += codeLifetimeMs + 1; } });
  assert.deepEqual({ state: r.done.state, reason: r.done.reason }, { state: 'failed', reason: 'expired' });
  assert.equal(r.puts.length, 0); expectNoLink(r, 'expired');
  const boundary = await failingLink({ respond: respondWith(serverResponses.linked), deliver: (shown) => phoneEnvelope(shown).frame,
    before: (h) => { h.clock.now += codeLifetimeMs; } });
  assert.equal(boundary.done.state, 'ready-for-initial-sync', 'exactly at the lifetime the code still links');
});
// MSGR-11.59-DESKTOP N2: a code nobody scans expires on the flow's own injected timer, not only when the server closes the
// socket. Red before the fix (no timer was armed: the state stayed waiting); the run is retained in
// test/fixtures/provisioning/retained/msgr-11-59-prefix-red.log (fixtures/provisioning/prefix-red-msgr-11-59.mjs <base>).
test('MSGR-11.59 N2: a waiting code expires on the injected timer with no server activity', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    assert.equal((await h.flow.newCode()).state, 'waiting');
    assert.deepEqual(h.timers.map((t) => t.ms), [codeLifetimeMs], 'one code-lifetime timer armed per code');
    h.timers[0].fire();
    const expired = h.flow.status();
    assert.deepEqual({ state: expired.state, reason: expired.reason, qr: expired.qr, uri: expired.uri }, { state: 'failed', reason: 'expired', qr: '', uri: '' });
    assert.equal(h.keys[0].discarded, true, 'the ephemeral key is discarded'); assert.equal(h.channels[0].closed, true, 'the socket is closed locally');
    assert.equal(h.puts.length, 0); assert.equal((await h.flow.settled()).reason, 'expired');
    assert.equal(h.flow.context().state, 'unlinked');
  } finally { await s.cleanup(); }
});
test('MSGR-11.59 N2: stop, a newer code or a link cancels the timer, and a stale fire never expires the current code', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    await h.flow.newCode();
    h.flow.stop();
    assert.equal(h.timers[0].cancelled, true, 'stop cancels the timer');
    const stopped = h.flow.status(); h.timers[0].force();
    assert.deepEqual(h.flow.status(), stopped, 'a raced fire after stop is not an expiry');
    const second = await h.flow.newCode();
    h.timers[0].force();
    assert.deepEqual(h.flow.status(), second, 'the old code\'s timer leaves the new code waiting');
    const third = await h.flow.newCode();
    assert.equal(h.timers[1].cancelled, true, 'a newer code cancels the previous timer'); h.timers[1].force();
    assert.deepEqual(h.flow.status(), third);
    h.channels[2].deliver(phoneEnvelope(third).frame);
    assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync');
    assert.equal(h.timers[2].cancelled, true, 'opening the envelope cancels the timer'); h.timers[2].force();
    assert.equal(h.flow.status().state, 'ready-for-initial-sync', 'a linked flow never turns expired');
  } finally { await s.cleanup(); }
});
test('MSGR-11.59 N2: the server closing the socket still expires the code (and cancels the local timer)', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    await h.flow.newCode();
    h.channels[0].close();
    const done = await h.flow.settled();
    assert.deepEqual({ state: done.state, reason: done.reason }, { state: 'failed', reason: 'expired' });
    assert.equal(h.timers[0].cancelled, true); assert.equal(h.keys[0].discarded, true);
  } finally { await s.cleanup(); }
});
test('AC2: a replayed envelope cannot link, whether replayed to a new code or refused as used by the server', async () => {
  const s = await freshStore();
  try {
    let answer = serverResponses.deviceLimit;
    const h = linkHarness({ store: s.store, respond: (body) => respondWith(answer)(body) });
    const first = phoneEnvelope(await h.flow.newCode());
    h.channels[0].deliver(first.frame); await h.flow.settled();
    answer = serverResponses.linked;
    await h.flow.newCode();
    h.channels[1].deliver(first.frame);
    const replayed = await h.flow.settled();
    assert.deepEqual({ state: replayed.state, reason: replayed.reason }, { state: 'failed', reason: 'replayed' });
    assert.equal(h.puts.length, 1, 'the replay never reached the server');
    assert.equal(h.flow.context().state, 'unlinked');
  } finally { await s.cleanup(); }
  const used = await failingLink({ respond: respondWith(serverResponses.codeUsed), deliver: (shown) => phoneEnvelope(shown).frame });
  assert.deepEqual({ state: used.done.state, reason: used.done.reason }, { state: 'failed', reason: 'replayed' });
  expectNoLink(used, 'link code used');
});
test('AC2: a server answer for another account, or off its schema, is validated before anything is committed', async () => {
  for (const [name, fixture, reason] of [['mismatched account', serverResponses.otherAccount, 'account-mismatch'],
    ['extra field', serverResponses.offSchema, 'server'], ['primary device id', serverResponses.primaryDeviceId, 'server'],
    ['expired code', serverResponses.codeExpired, 'expired'], ['unknown code', serverResponses.codeNotFound, 'expired']]) {
    const r = await failingLink({ respond: respondWith(fixture), deliver: (shown) => phoneEnvelope(shown).frame });
    assert.deepEqual({ state: r.done.state, reason: r.done.reason }, { state: 'failed', reason }, name);
    assert.equal(r.puts.length, 1, `${name}: an EXCHANGE failure, distinct from a decrypt failure`);
    expectNoLink(r, name);
  }
  assert.equal(otherAci === aci, false);
  const offline = await failingLink({ respond: () => { throw new Error('ECONNRESET'); }, deliver: (shown) => phoneEnvelope(shown).frame });
  assert.deepEqual({ state: offline.done.state, reason: offline.done.reason }, { state: 'failed', reason: 'network' });
  expectNoLink(offline, 'network');
});
test('AC3: at the 5-device limit linking is refused with the exact copy and no partially linked store remains', async () => {
  const r = await failingLink({ respond: respondWith(serverResponses.deviceLimit), deliver: (shown) => phoneEnvelope(shown).frame });
  assert.deepEqual({ state: r.done.state, reason: r.done.reason }, { state: 'failed', reason: 'device-limit' });
  assert.equal(r.puts.length, 1); expectNoLink(r, 'device limit');
  assert.equal(deviceLimitMessage, 'This account already has 5 linked devices');
});
test('production ports: the server origin comes only from a validated msgr-server-config/1 file (no default)', async () => {
  const { parseServerConfig } = await import('../dist/main/link-ports.js');
  const bytes = (value) => new Uint8Array(Buffer.from(JSON.stringify(value)));
  assert.deepEqual(parseServerConfig(bytes({ format: 'msgr-server-config/1', origin: 'https://chat.example' })),
    { state: 'configured', origin: 'https://chat.example' });
  for (const [name, value] of [['http', { format: 'msgr-server-config/1', origin: 'http://chat.example' }],
    ['path', { format: 'msgr-server-config/1', origin: 'https://chat.example/v1' }], ['credentials', { format: 'msgr-server-config/1', origin: 'https://u:p@chat.example' }],
    ['format', { format: 'msgr-server-config/2', origin: 'https://chat.example' }], ['extra key', { format: 'msgr-server-config/1', origin: 'https://chat.example', x: 1 }]]) {
    assert.deepEqual(parseServerConfig(bytes(value)), { state: 'unconfigured', reason: 'invalid' }, name);
  }
});
test('production ports: the provisioning socket yields the server-allocated address, then the relayed frame, then null', async () => {
  const { socketChannel } = await import('../dist/main/link-ports.js');
  const fake = () => {
    const handlers = {}; const socket = { url: null, closed: false,
      addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); }, close() { this.closed = true; } };
    return { socket, emit: (type, event) => { for (const fn of handlers[type] ?? []) fn(event); } };
  };
  const f = fake();
  const opening = socketChannel('https://chat.example:8443', (url) => { f.socket.url = url; return f.socket; })();
  assert.equal(f.socket.url, 'wss://chat.example:8443/v1/provisioning/address', 'main-process wss to the configured origin only');
  f.emit('message', { data: JSON.stringify({ address: 'A'.repeat(22) }) });
  const channel = await opening;
  assert.equal(channel.address, 'A'.repeat(22));
  const next = channel.next();
  f.emit('message', { data: '{"envelope":1}' });
  assert.equal(await next, '{"envelope":1}');
  f.emit('close');
  assert.equal(await channel.next(), null);
  const bad = fake();
  const refused = socketChannel('https://chat.example', () => bad.socket)();
  bad.emit('message', { data: JSON.stringify({ address: '../etc' }) });
  await assert.rejects(refused, /channel closed/); assert.equal(bad.socket.closed, true, 'an off-contract address frame closes the socket');
  await assert.rejects(socketChannel('http://chat.example', () => fake().socket)(), /channel refused/);
});
test('AC3: the link screen shows exactly the refusal copy for device-limit', async () => {
  const { loadLinkUi } = await import('./fixtures/provisioning/link-ui.mjs');
  const ui = await loadLinkUi([{ state: 'failed', reason: 'device-limit', qr: '' }]);
  await ui.rendered(1);
  assert.equal(ui.nodes['link-status'].textContent, deviceLimitMessage);
  assert.equal(ui.nodes.link.dataset.reason, 'device-limit');
});
