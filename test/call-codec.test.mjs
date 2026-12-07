// MSGR-15.9-DESKTOP: the `call` content document and the TURN credential answer (dist/main/call-codec.js). The four call vectors
// are transcribed byte for byte from msgr-ios docs/content-schema.md ("Call offer (voice)", "Call ICE candidates", "Call hangup
// (timeout)", "Call busy", MSGR-8.3-IOS), with their published padded lengths; the TURN body shape is msgr-server
// src/calling/routes.ts turnCredentialSchema (MSGR-8.1-SERVER).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCall, decodeTurnCredential, encodeCall, relayCandidates, secureSdp } from '../dist/main/call-codec.js';
import { sdp } from './fixtures/calls/state.mjs';

const vectors = [
  { name: 'offer', padded: 320, text: '{"callId":"3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e","kind":"call","sdp":"v=0\\r\\no=- 4611731400430051336 2 IN IP4 127.0.0.1\\r\\ns=-\\r\\nt=0 0\\r\\na=fingerprint:sha-256 AB:CD:EF\\r\\n","type":"offer","v":1,"video":false}' },
  { name: 'ice', padded: 320, text: '{"callId":"3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e","candidates":[{"candidate":"candidate:1 1 udp 41885439 203.0.113.7 3478 typ relay raddr 0.0.0.0 rport 0","sdpMLineIndex":0,"sdpMid":"0"}],"kind":"call","type":"ice","v":1,"video":false}' },
  { name: 'hangup', padded: 160, text: '{"callId":"3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e","kind":"call","reason":"timeout","type":"hangup","v":1,"video":false}' },
  { name: 'busy', padded: 160, text: '{"callId":"3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e","kind":"call","type":"busy","v":1,"video":false}' },
];
const pad = (text, length) => { const out = Buffer.alloc(length); out.write(text, 'utf8'); return out; };

test('MSGR-15.9 the published call vectors: decoded, and re-encoded to exactly the producer\'s padded bytes', () => {
  assert.deepEqual(vectors.map((v) => Buffer.byteLength(v.text)), [210, 234, 118, 97], 'the byte counts msgr-ios states before padding');
  for (const v of vectors) {
    const doc = decodeCall(pad(v.text, v.padded));
    assert.ok(doc, v.name);
    assert.equal(doc.type, v.name);
    assert.deepEqual(encodeCall(doc), pad(v.text, v.padded), `${v.name}: byte for byte`);
  }
});

test('MSGR-15.9 the producer\'s reading rules: any key order and unknown keys read; anything else is refused WHOLE', () => {
  const ok = { v: 1, kind: 'call', callId: '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', type: 'busy', video: false };
  assert.ok(decodeCall(Buffer.from(JSON.stringify({ video: false, future: 1, ...ok }))));
  const bad = [{ ...ok, v: 2 }, { ...ok, kind: 'text' }, { ...ok, callId: '3F2B8C1D-4E5A-4B6C-9D7E-8F9A0B1C2D3E' }, { ...ok, type: 'ring' }, { ...ok, video: 'no' },
    { ...ok, type: 'offer' }, { ...ok, type: 'offer', sdp: '' }, { ...ok, sdp: 'v=0' }, { ...ok, type: 'ice', candidates: [] },
    { ...ok, type: 'ice', candidates: [{ candidate: 'x', sdpMLineIndex: -1, sdpMid: '0' }] }, { ...ok, type: 'ice', candidates: [{ candidate: 'a\r\nb', sdpMLineIndex: 0, sdpMid: '0' }] },
    { ...ok, reason: 'timeout' }, { ...ok, type: 'hangup', reason: 'declined' }, { ...ok, type: 'answer', sdp: 'v=0', candidates: [{ candidate: 'x', sdpMLineIndex: 0, sdpMid: '0' }] }];
  for (const doc of bad) assert.equal(decodeCall(Buffer.from(JSON.stringify(doc))), null, JSON.stringify(doc));
  for (const doc of bad.slice(3)) assert.throws(() => encodeCall(doc), /call refused/);
  assert.equal(decodeCall(Buffer.from([0xff, 0xfe])), null);
});

test('MSGR-15.9 the TURN credential: exactly username / password / uris (a turn: and a turns: one) / ttl, else null', () => {
  const body = { username: '1800003600:11111111-1111-4111-8111-111111111111', password: 'c2VjcmV0', uris: ['turn:turn.example.test:3478', 'turns:turn.example.test:5349?transport=tcp'], ttl: 3600 };
  assert.deepEqual(decodeTurnCredential(Buffer.from(JSON.stringify(body))), body);
  for (const broken of [{ ...body, extra: 1 }, { ...body, ttl: 0 }, { ...body, uris: ['turn:a:3478'] }, { ...body, uris: ['turn:a:3478', 'turn:b:3478'] },
    { ...body, uris: ['https://a', 'turns:b:5349'] }, { ...body, password: '' }, (({ ttl, ...rest }) => rest)(body)]) {
    assert.equal(decodeTurnCredential(Buffer.from(JSON.stringify(broken))), null, JSON.stringify(broken));
  }
});

test('MSGR-15.9 secureSdp: only DTLS-SRTP descriptions; with relayOnly only relay candidates; relayCandidates counts them', () => {
  assert.equal(secureSdp(sdp(), true), true);
  assert.equal(secureSdp(sdp({ candidates: ['host'] }), false), true, 'a peer may offer host candidates; only our own are relay-only');
  assert.equal(secureSdp(sdp({ candidates: ['relay', 'host'] }), true), false);
  assert.equal(secureSdp(sdp({ profile: 'RTP/AVP' }), false), false);
  assert.equal(secureSdp(sdp({ crypto: true }), false), false);
  assert.equal(secureSdp('v=0\r\na=fingerprint:sha-256 AB:CD:EF\r\n', false), false, 'the schema vector carries no media section');
  assert.deepEqual([relayCandidates(sdp()), relayCandidates(sdp({ candidates: [] })), relayCandidates(sdp({ candidates: ['relay', 'relay', 'host'] }))], [1, 0, 2]);
});
