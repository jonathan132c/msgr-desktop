// MSGR-15.9-DESKTOP: the pure call wire codec against the producers' own vectors: msgr-android docs/content-schema.md
// (call-offer, call-ice, call-hangup, call-offer-without-sdp; bytes and padded lengths), msgr-server's TURN route
// (test/fixtures/call/server-turn-vectors.json) and its PUT /v1/messages callOffer rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callPlaintext, decodeBundles, decodeCallPlaintext, decodeTurnAnswer, encodeCallDocument, encodeCallSendBody, keysPath, pad, relayConfiguration,
  relayOnly, relayOnlySdp, turnUriPattern, unpad, validCallDocument } from '../dist/main/call-codec.js';

const vectors = {
  offer: { json: String.raw`{"v":1,"kind":"call","callId":"9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718","type":"offer","sdp":"v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 AB:CD:EF\r\n","video":true}`, bytes: 193, padded: 320 },
  ice: { json: String.raw`{"v":1,"kind":"call","callId":"9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718","type":"ice","candidates":[{"sdpMid":"0","sdpMLineIndex":0,"candidate":"candidate:842163049 1 udp 1677729535 192.0.2.10 61665 typ relay raddr 0.0.0.0 rport 0 generation 0"}],"video":false}`, bytes: 257, padded: 320 },
  hangup: { json: String.raw`{"v":1,"kind":"call","callId":"9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718","type":"hangup","video":false,"reason":"timeout"}`, bytes: 118, padded: 160 },
};
const server = JSON.parse(await readFile(new URL('./fixtures/call/server-turn-vectors.json', import.meta.url), 'utf8'));
const body = (v) => new Uint8Array(Buffer.from(JSON.stringify(v)));

test('the msgr-android call vectors decode, re-encode byte-identically and pad to the same length', () => {
  for (const [name, v] of Object.entries(vectors)) {
    assert.equal(Buffer.byteLength(v.json), v.bytes, name);
    const doc = decodeCallPlaintext(pad(Buffer.from(v.json)));
    assert.ok(doc, name);
    assert.equal(encodeCallDocument(doc), v.json, `${name} canonical`);
    assert.equal(callPlaintext(doc).length, v.padded, `${name} padded`);
    assert.equal(Buffer.from(unpad(callPlaintext(doc))).toString(), v.json);
  }
});
test('documents a peer would read as Unsupported are refused (offer without sdp, ice without candidates, later version, other kind, extras)', () => {
  const base = JSON.parse(vectors.hangup.json);
  for (const [name, doc] of [['offer without sdp', { v: 1, kind: 'call', callId: 'c', type: 'offer', video: true }],
    ['ice without candidates', { v: 1, kind: 'call', callId: 'c', type: 'ice', video: false }],
    ['future version', { ...base, v: 2 }], ['text kind', { ...base, kind: 'text' }], ['unknown type', { ...base, type: 'ring' }],
    ['unknown reason', { ...base, reason: 'bored' }], ['extra field', { ...base, extra: 1 }], ['string video', { ...base, video: 'no' }],
    ['empty callId', { ...base, callId: '' }], ['long callId', { ...base, callId: 'x'.repeat(129) }]]) {
    assert.equal(validCallDocument(doc), false, name);
    assert.equal(decodeCallPlaintext(pad(Buffer.from(JSON.stringify(doc)))), null, name);
  }
  assert.equal(decodeCallPlaintext(new Uint8Array([0xff, 0xfe])), null, 'not UTF-8');
});
test('relayOnly drops every host, srflx and prflx candidate; relayOnlySdp strips their SDP lines', () => {
  const c = (line) => ({ sdpMid: '0', sdpMLineIndex: 0, candidate: line });
  const mixed = [c('candidate:1 1 udp 2122260223 198.51.100.7 50000 typ host generation 0'),
    c('candidate:2 1 udp 1686052607 203.0.113.8 50001 typ srflx raddr 0.0.0.0 rport 0'),
    c('candidate:4 1 udp 1845501695 203.0.113.9 50002 typ prflx raddr 0.0.0.0 rport 0'),
    c('candidate:3 1 udp 41885439 192.0.2.9 3478 typ relay raddr 0.0.0.0 rport 0 generation 0'),
    c('candidate:5 1 udp 1 192.0.2.10 3478 typ relayx'), { sdpMid: '0', sdpMLineIndex: -1, candidate: 'candidate:6 1 udp 1 192.0.2.11 3478 typ relay' }];
  assert.deepEqual(relayOnly(mixed), [mixed[3]]);
  const sdp = 'v=0\r\na=candidate:1 1 udp 2122260223 198.51.100.7 50000 typ host\r\na=candidate:3 1 udp 41885439 192.0.2.9 3478 typ relay raddr 0.0.0.0 rport 0\r\na=end-of-candidates\r\n';
  assert.equal(relayOnlySdp(sdp), 'v=0\r\na=candidate:3 1 udp 41885439 192.0.2.9 3478 typ relay raddr 0.0.0.0 rport 0\r\na=end-of-candidates\r\n');
});
test('GET /v1/calling/turn decodes exactly the server\'s 200 schema into a relay-only configuration', () => {
  assert.equal(turnUriPattern.source, server.turnUriPattern);
  const answer = decodeTurnAnswer(server.ok.status, body(server.ok.body));
  assert.equal(answer.kind, 'ok');
  assert.deepEqual(relayConfiguration(answer.credential), { iceTransportPolicy: 'relay',
    iceServers: [{ urls: server.ok.body.uris, username: server.ok.body.username, credential: server.ok.body.password }] });
});
test('a TURN 503 is unavailable; every other failure or off-schema answer is failed (never a direct configuration)', () => {
  assert.deepEqual(decodeTurnAnswer(server.unavailable.status, body(server.unavailable.body)), { kind: 'unavailable' });
  const ok = server.ok.body;
  for (const [name, status, value] of [['401', server.unauthorized.status, server.unauthorized.body], ['429', server.rateLimited.status, server.rateLimited.body],
    ['500', 500, {}], ['extra field', 200, { ...ok, stun: ['stun:x'] }], ['missing ttl', 200, { username: ok.username, password: ok.password, uris: ok.uris }],
    ['one uri', 200, { ...ok, uris: [ok.uris[0]] }], ['no TLS uri', 200, { ...ok, uris: [ok.uris[0], ok.uris[1]] }],
    ['stun uri', 200, { ...ok, uris: ['stun:turn.msgr.example.test:3478', ok.uris[2]] }], ['zero ttl', 200, { ...ok, ttl: 0 }],
    ['503 other code', 503, { error: { code: 'OTHER', message: 'm', requestId: 'r' } }]]) {
    assert.deepEqual(decodeTurnAnswer(status, body(value)), { kind: 'failed' }, name);
  }
  assert.deepEqual(decodeTurnAnswer(200, new Uint8Array([0xff])), { kind: 'failed' });
});
test('PUT /v1/messages call items: type call, callOffer only when it is an offer, the server\'s batch rules', () => {
  const item = { destinationDeviceId: 1, destinationRegistrationId: 42, content: Buffer.from('sealed').toString('base64') };
  assert.deepEqual(JSON.parse(encodeCallSendBody(5, [item], true)), { timestamp: 5, messages: [{ ...item, type: 'call', callOffer: true }] });
  assert.deepEqual(JSON.parse(encodeCallSendBody(5, [item], false)), { timestamp: 5, messages: [{ ...item, type: 'call' }] });
  for (const [name, items] of [['empty', []], ['repeated device', [item, item]], ['bad content', [{ ...item, content: 'not base64!' }]],
    ['device 0', [{ ...item, destinationDeviceId: 0 }]]]) {
    assert.throws(() => encodeCallSendBody(5, items, false), /send refused/, name);
  }
});
test('GET /v1/keys bundles decode exactly (EC 33 bytes, Kyber raw 1568 bytes, optional one-time key) or not at all', () => {
  const ec = Buffer.alloc(33, 5).toString('base64'), kem = Buffer.alloc(1568, 8).toString('base64'), sig = Buffer.alloc(64, 1).toString('base64');
  const device = { deviceId: 2, registrationId: 7, signedPreKey: { keyId: 1, publicKey: ec, signature: sig }, pqPreKey: { keyId: 2, publicKey: kem, signature: sig } };
  const decoded = decodeBundles(200, body({ identityKey: ec, devices: [device, { ...device, deviceId: 1, preKey: { keyId: 9, publicKey: ec } }] }));
  assert.equal(decoded.devices.length, 2); assert.equal(decoded.devices[1].preKey.keyId, 9);
  for (const [name, value] of [['short identity', { identityKey: Buffer.alloc(32).toString('base64'), devices: [device] }],
    ['serialized kyber', { identityKey: ec, devices: [{ ...device, pqPreKey: { ...device.pqPreKey, publicKey: Buffer.alloc(1569).toString('base64') } }] }],
    ['extra field', { identityKey: ec, devices: [{ ...device, extra: 1 }] }], ['no devices', { identityKey: ec, devices: [] }]]) {
    assert.equal(decodeBundles(200, body(value)), null, name);
  }
  assert.equal(decodeBundles(404, body({})), null);
  assert.equal(keysPath('9F8E7D6C-5B4A-4F3E-9D2C-1B0A9F8E7D6C', '*'), '/v1/keys/9f8e7d6c-5b4a-4f3e-9d2c-1b0a9f8e7d6c/*');
  assert.throws(() => keysPath('../x', 1), /request refused/);
});
