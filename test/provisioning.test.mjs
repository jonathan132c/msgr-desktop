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
test('AC2: the desktop timer expires an unanswered code at codeLifetimeMs, with the socket still open', { timeout: 10000 }, async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    await h.flow.newCode();
    assert.deepEqual(h.timers.map((t) => t.ms), [codeLifetimeMs], 'showing a code schedules exactly one expiry timer');
    assert.equal(h.channels[0].closed, false, 'the server has not closed the socket');
    h.fireTimer(0);
    const after = await h.flow.settled();
    assert.deepEqual({ state: after.state, reason: after.reason, qr: after.qr }, { state: 'failed', reason: 'expired', qr: '' });
    assert.equal(h.keys[0].discarded, true, 'the expired code\'s key is discarded'); assert.equal(h.channels[0].closed, true, 'its socket is closed');
    assert.equal(h.puts.length, 0);
    const again = await h.flow.newCode();
    assert.equal(again.state, 'waiting', 'Show a new code recovers');
    assert.equal(h.timers[0].cancelled, true); assert.deepEqual(h.timers.map((t) => t.ms), [codeLifetimeMs, codeLifetimeMs]);
    h.flow.stop(); await h.flow.settled();
  } finally { await s.cleanup(); }
});
test('AC2: a stale expiry timer never changes an explicit stop, a fresh code or a finished link', { timeout: 10000 }, async () => {
  const s = await freshStore();
  try {
    const stopped = linkHarness({ store: s.store });
    await stopped.flow.newCode();
    stopped.flow.stop();
    await stopped.flow.settled();
    assert.equal(stopped.timers[0].cancelled, true, 'stop() cancels the expiry');
    const left = stopped.flow.status();
    stopped.fireTimer(0);
    assert.deepEqual(stopped.flow.status(), left, 'a stale firing after stop() changes nothing');
    const h = linkHarness({ store: s.store });
    await h.flow.newCode();
    const second = await h.flow.newCode();
    assert.equal(h.timers[0].cancelled, true, 'a fresh code cancels the old code\'s expiry');
    h.fireTimer(0);
    assert.deepEqual(h.flow.status(), second, 'the old code\'s timer never expires the new code');
    h.channels[1].deliver(phoneEnvelope(second).frame);
    assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync');
    assert.equal(h.timers[1].cancelled, true, 'a relayed envelope cancels the expiry');
    h.fireTimer(1);
    assert.deepEqual({ state: h.flow.status().state, reason: h.flow.status().reason }, { state: 'ready-for-initial-sync', reason: '' });
  } finally { await s.cleanup(); }
});
test('AC2: a pending phone frame cannot replace the desktop timer expiry or link with its retired key', { timeout: 10000 }, async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    const phone = phoneEnvelope(await h.flow.newCode());
    // Resolve next(), then fire the expiry before receive() resumes from that promise.
    h.channels[0].deliver(phone.frame);
    h.fireTimer(0);
    const after = await h.flow.settled();
    assert.deepEqual({ state: after.state, reason: after.reason, qr: after.qr }, { state: 'failed', reason: 'expired', qr: '' });
    assert.equal(h.keys[0].discarded, true); assert.equal(h.channels[0].closed, true);
    assert.equal(h.puts.length, 0); assert.equal(h.flow.context().state, 'unlinked');
  } finally { await s.cleanup(); }
});
test('AC2: a relayed envelope cancels expiry while its link exchange is still pending', { timeout: 10000 }, async () => {
  const s = await freshStore();
  let h, markExchangeStarted, finishExchange;
  const exchangeStarted = new Promise((resolve) => { markExchangeStarted = resolve; });
  const exchangeResponse = new Promise((resolve) => { finishExchange = resolve; });
  try {
    h = linkHarness({ store: s.store, respond: () => { markExchangeStarted(); return exchangeResponse; } });
    const phone = phoneEnvelope(await h.flow.newCode());
    h.channels[0].deliver(phone.frame);
    // Wait on the fake's own exchange-start signal, bounded by this named test's timeout.
    await exchangeStarted;
    const pending = h.flow.status();
    assert.deepEqual({ state: pending.state, reason: pending.reason }, { state: 'linking', reason: '' });
    assert.equal(h.timers[0].cancelled, true, 'expiry is cancelled before the server answers');
    assert.equal(h.keys[0].discarded, true); assert.equal(h.channels[0].closed, true);
    assert.equal(h.flow.context().state, 'unlinked', 'nothing commits before the exchange answers');
    h.fireTimer(0);
    assert.deepEqual(h.flow.status(), pending, 'a stale expiry cannot interrupt the pending exchange');
    finishExchange(respondWith(serverResponses.linked)());
    assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync');
    assert.equal(h.puts.length, 1, 'the original exchange completed without a retry');
  } finally {
    finishExchange(respondWith(serverResponses.linked)());
    h?.flow.stop(); await h?.flow.settled(); await s.cleanup();
  }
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
