// MSGR-15.9-DESKTOP AC1: the local TURN relay the controlled two-peer media proof runs through
// (fixtures/call/turn-server.mjs, test/call-media/launcher.mjs) is a real long-term-credential relay, not a pass-through:
// it challenges, refuses a wrong password, signs what it answers, and relays only to permitted peers. Driven over real UDP
// sockets; every wait is on the relay's own observed decision or a datagram's arrival, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { signals } from './fixtures/call/harness.mjs';
import { attr, classify, cls, encode, get, longTermKey, method, parse, readXorAddress, startTurnServer, verifyIntegrity, xorAddress } from './fixtures/call/turn-server.mjs';

const username = '1761703600:relay-test', password = 'relay-test-password';
async function harness() {
  const events = signals();
  const turn = await startTurnServer({ username, password, observe: (e) => events.push(e) });
  const clients = [];
  const client = async () => {
    const socket = createSocket('udp4'), inbox = signals();
    socket.on('message', (buf) => inbox.push(buf));
    await new Promise((resolve) => socket.bind(0, '127.0.0.1', resolve));
    clients.push(socket);
    let seen = 0;
    const next = (name) => inbox.next(seen++, name);
    const send = (buf) => socket.send(buf, turn.port, turn.host);
    const request = async (m, attrs, key = null, name = `response to method ${m}`) => { send(encode(m, cls.request, randomBytes(12), attrs, key)); return parse(await next(name)); };
    return { socket, inbox, next, send, request, port: () => socket.address().port };
  };
  return { turn, events, client, cleanup: async () => { for (const s of clients) s.close(); await turn.close(); } };
}
const udp = Buffer.from([17, 0, 0, 0]);
/** Allocates with the challenge-then-credential exchange Chromium performs; returns the signed success and the key. */
async function allocate(c, pass = password) {
  const challenge = await c.request(method.allocate, [[attr.transport, udp]]);
  const realm = get(challenge, attr.realm).toString(), nonce = get(challenge, attr.nonce), key = longTermKey(username, realm, pass);
  const answer = await c.request(method.allocate, [[attr.transport, udp], [attr.username, Buffer.from(username)], [attr.realm, Buffer.from(realm)], [attr.nonce, nonce]], key);
  return { challenge, answer, key: longTermKey(username, realm, password), auth: [[attr.username, Buffer.from(username)], [attr.realm, Buffer.from(realm)], [attr.nonce, nonce]] };
}
const errorOf = (msg) => { const v = get(msg, attr.errorCode); return v ? v[2] * 100 + v[3] : null; };

test('an unauthenticated Allocate is challenged 401 with a realm and nonce, and allocates nothing', async () => {
  const h = await harness();
  try {
    const c = await h.client();
    const challenge = await c.request(method.allocate, [[attr.transport, udp]]);
    assert.equal(challenge.cls, cls.error); assert.equal(errorOf(challenge), 401);
    assert.ok(get(challenge, attr.realm).length > 0 && get(challenge, attr.nonce).length > 0);
    assert.deepEqual({ challenged: h.turn.stats().challenged, allocated: h.turn.stats().allocated }, { challenged: 1, allocated: 0 });
  } finally { await h.cleanup(); }
});

test('a wrong password is refused 401 and allocates nothing', async () => {
  const h = await harness();
  try {
    const c = await h.client();
    const { answer } = await allocate(c, 'not-the-password');
    assert.equal(answer.cls, cls.error); assert.equal(errorOf(answer), 401);
    await h.events.find((e) => e.kind === 'refused', 'the relay refused the credential');
    assert.equal(h.turn.stats().allocated, 0);
  } finally { await h.cleanup(); }
});

test('the long-term credential allocates a relayed address, and the success is signed with the same key', async () => {
  const h = await harness();
  try {
    const c = await h.client();
    const { answer, key } = await allocate(c);
    assert.equal(answer.cls, cls.success); assert.equal(answer.method, method.allocate);
    assert.equal(verifyIntegrity(answer, key), true);
    assert.equal(verifyIntegrity(answer, longTermKey(username, 'msgr.test', 'other')), false);
    const relayed = readXorAddress(get(answer, attr.relayed)), mapped = readXorAddress(get(answer, attr.mapped));
    assert.equal(relayed.ip, '127.0.0.1'); assert.ok(relayed.port > 0 && relayed.port !== h.turn.port);
    assert.deepEqual(mapped, { ip: '127.0.0.1', port: c.port() });
    assert.equal(get(answer, attr.lifetime).readUInt32BE(0), 600);
  } finally { await h.cleanup(); }
});

test('data is relayed only to a permitted peer, classified by RFC 7983 first byte, and a refresh of 0 releases', async () => {
  const h = await harness();
  try {
    const a = await h.client(), b = await h.client();
    const A = await allocate(a), B = await allocate(b);
    const aRelay = readXorAddress(get(A.answer, attr.relayed)), bRelay = readXorAddress(get(B.answer, attr.relayed));
    const srtp = Buffer.from([0x80, 0x6f, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 9, 9, 9, 9]);
    // No permission yet: Bob's relay drops what Alice's relay sends it.
    a.send(encode(method.send, cls.indication, randomBytes(12), [[attr.peer, xorAddress(bRelay.ip, bRelay.port)], [attr.data, srtp]]));
    await h.events.find((e) => e.kind === 'denied', 'the unpermitted datagram was dropped');
    // Both permit each other; Alice's datagram now reaches Bob as a Data indication naming Alice's relay.
    for (const [c, auth, key, peer] of [[a, A.auth, A.key, bRelay], [b, B.auth, B.key, aRelay]]) {
      const ok = await c.request(method.createPermission, [[attr.peer, xorAddress(peer.ip, peer.port)], ...auth], key);
      assert.equal(ok.cls, cls.success); assert.equal(verifyIntegrity(ok, key), true);
    }
    const from = b.inbox.items.length;
    a.send(encode(method.send, cls.indication, randomBytes(12), [[attr.peer, xorAddress(bRelay.ip, bRelay.port)], [attr.data, srtp]]));
    const data = parse(await b.inbox.next(from, 'Bob received the relayed datagram'));
    assert.equal(data.cls, cls.indication); assert.equal(data.method, method.data);
    assert.deepEqual(readXorAddress(get(data, attr.peer)), aRelay); assert.deepEqual(get(data, attr.data), srtp);
    assert.equal(classify(srtp), 'srtp'); assert.equal(classify(Buffer.from([22])), 'dtls'); assert.equal(classify(Buffer.from([0, 1])), 'stun');
    const [aStats] = h.turn.allocations();
    assert.equal(aStats.out.srtp, 1);
    const gone = await a.request(method.refresh, [[attr.lifetime, Buffer.from([0, 0, 0, 0])], ...A.auth], A.key);
    assert.equal(gone.cls, cls.success);
    await h.events.find((e) => e.kind === 'released', 'the allocation was released');
    assert.equal(h.turn.allocations()[0].released, true); assert.equal(h.turn.stats().live, 1);
  } finally { await h.cleanup(); }
});

test('the relay refuses a request on a 5-tuple without an allocation', async () => {
  const h = await harness();
  try {
    const a = await h.client();
    const { auth, key } = await allocate(a);
    const stranger = await h.client();
    const refused = await stranger.request(method.createPermission, [[attr.peer, xorAddress('127.0.0.1', 9)], ...auth], key, 'stranger answered');
    assert.equal(refused.cls, cls.error); assert.equal(errorOf(refused), 437);
  } finally { await h.cleanup(); }
});
