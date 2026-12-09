// MSGR-15.9-DESKTOP: the private media channel msgr-call-media/1 (dist/main/call-media.js) over a controlled channel and timer,
// the media host's request / permission predicates (call-security.ts) and the production TURN client (call-ports.ts httpsTurn)
// over a controlled authenticated sender. Every wait is a promise the code under test resolves; nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callMediaDeadlineMs, callMediaProtocol, callMediaReply, createCallMediaLeg } from '../dist/main/call-media.js';
import { callMediaPermission, mayCallMediaRequest } from '../dist/main/call-security.js';
import { callPeers, httpsTurn } from '../dist/main/call-ports.js';

function channel() {
  const posted = [], timers = [], states = [];
  let receive = null, failure = null;
  const c = { posted, timers, states, stopped: 0,
    post: (v) => posted.push(v), onMessage: (fn) => { receive = fn; }, onFailure: (fn) => { failure = fn; }, stop: () => { c.stopped++; } };
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const leg = createCallMediaLeg(c, timer, { state: (s) => states.push(s) }, 'analyser');
  return { c, leg, reply: (v) => receive({ v: callMediaProtocol, ...v }), fail: () => failure() };
}
const servers = [{ urls: ['turn:t.example.test:3478', 'turns:t.example.test:5349'], username: 'u', credential: 'p' }];

test('MSGR-15.9 an offer posts the TURN servers and the output, and resolves the host\'s description; state events pass through', async () => {
  const { c, leg, reply } = channel();
  const offered = leg.offer(servers);
  assert.deepEqual(c.posted, [{ v: callMediaProtocol, id: 1, command: 'offer', iceServers: servers, output: 'analyser' }]);
  assert.equal(c.timers[0].ms, callMediaDeadlineMs);
  reply({ id: 1, kind: 'sdp', sdp: 'v=0\r\n' });
  assert.deepEqual(await offered, { kind: 'sdp', sdp: 'v=0\r\n' });
  assert.equal(c.timers[0].cancelled, true);
  reply({ id: 0, kind: 'state', state: 'connected' });
  assert.deepEqual(c.states, ['connected']);
  const denied = leg.answer(servers, 'v=0\r\n');
  reply({ id: 2, kind: 'denied' });
  assert.deepEqual(await denied, { kind: 'denied' });
});

test('MSGR-15.9 a malformed, unsolicited or late reply terminates the host: stopped, the pending request rejected, the call told failed', async () => {
  for (const bad of [{ id: 1, kind: 'sdp', sdp: 'v=0', extra: 1 }, { id: 5, kind: 'done' }, { id: 1, kind: 'stats', pair: 'relay-relay' }, { id: 0, kind: 'state', state: 'gone' }, { id: 1, kind: 'sdp', sdp: 'x'.repeat(32_769) }]) {
    const { c, leg, reply } = channel();
    const offered = leg.offer(servers);
    reply(bad);
    await assert.rejects(offered, /call media stopped/, JSON.stringify(bad).slice(0, 60));
    assert.deepEqual([c.stopped, c.states], [1, ['failed']]);
    await assert.rejects(leg.mute(true), /call media busy/, 'a terminated host takes nothing more');
  }
  const late = channel();
  const offered = late.leg.offer(servers);
  late.c.timers[0].fn();
  await assert.rejects(offered, /call media stopped/);
  late.reply({ id: 1, kind: 'sdp', sdp: 'v=0\r\n' });
  assert.deepEqual([late.c.stopped, late.c.states], [1, ['failed']], 'the late reply changes nothing more');
  const crashed = channel();
  crashed.fail();
  assert.deepEqual([crashed.c.stopped, crashed.c.states], [1, ['failed']]);
});

test('MSGR-15.9 a request while another is in flight waits its turn, never refused: candidates sent during accept reach the host after it', async () => {
  const { c, leg, reply } = channel();
  const nextPost = () => new Promise((resolve) => { const post = c.post; c.post = (v) => { c.post = post; post(v); resolve(v); }; });
  const accepted = leg.accept('v=0\r\n');
  const candidate = { candidate: 'candidate:1 1 udp 1 203.0.113.9 3478 typ relay raddr 0.0.0.0 rport 0', sdpMLineIndex: 0, sdpMid: '0' };
  const queued = nextPost();
  const applied = leg.candidates([candidate]);
  const muted = leg.mute(true);
  assert.deepEqual(c.posted.map((p) => p.command), ['accept'], 'one request on the wire at a time');
  reply({ id: 1, kind: 'done' });
  await accepted;
  assert.deepEqual((await queued).command, 'candidates', 'the candidates follow the accept, in order');
  const next = nextPost();
  reply({ id: 2, kind: 'done' });
  await applied;
  assert.deepEqual((await next).command, 'mute');
  reply({ id: 3, kind: 'done' });
  await muted;
  leg.stop();
  await assert.rejects(leg.mute(false), /call media busy/, 'a stopped host takes nothing more');
});

test('MSGR-15.9 the launcher\'s stats are payload-free and strictly shaped; stop() is synchronous and idempotent', async () => {
  const { c, leg, reply } = channel();
  const stats = leg.stats();
  reply({ id: 1, kind: 'stats', pair: 'relay-relay', dtls: 'connected', cipher: 'AES_CM_128_HMAC_SHA1_80', codec: 'audio/opus', packets: 50, energy: 0.2, peakHz: 440, output: 'synthetic-analyser-sink' });
  assert.deepEqual(await stats, { pair: 'relay-relay', dtls: 'connected', cipher: 'AES_CM_128_HMAC_SHA1_80', codec: 'audio/opus', packets: 50, energy: 0.2, peakHz: 440, output: 'synthetic-analyser-sink' });
  assert.equal(callMediaReply({ v: callMediaProtocol, id: 1, kind: 'stats', pair: '198.51.100.7\r\n', dtls: 'c', cipher: 'c', codec: 'c', packets: 1, energy: 0, peakHz: 0, output: 'o' }), null);
  leg.stop(); leg.stop();
  assert.equal(c.stopped, 1);
});

test('MSGR-15.9 the media host loads only its own entrypoint and script; only an audio-only request from its main frame while authorized', () => {
  const entry = 'file:///app/dist/renderer/call-media.html';
  assert.equal(mayCallMediaRequest(entry, entry), true);
  assert.equal(mayCallMediaRequest('file:///app/dist/renderer/call-media.js', entry), true);
  for (const url of ['file:///app/dist/renderer/index.html', 'https://turn.example.test/', 'file:///app/dist/preload/call-media.cjs']) assert.equal(mayCallMediaRequest(url, entry), false, url);
  assert.equal(mayCallMediaRequest(entry, 'file:///app/dist/renderer/index.html'), false);
  assert.equal(callMediaPermission(true, 'media', entry, entry, true, ['audio']), true);
  for (const [active, permission, url, main, media] of [[false, 'media', entry, true, ['audio']], [true, 'media', entry, true, ['audio', 'video']], [true, 'media', entry, true, ['video']],
    [true, 'notifications', entry, true, ['audio']], [true, 'media', 'file:///app/dist/renderer/index.html', true, ['audio']], [true, 'media', entry, false, ['audio']], [true, 'media', entry, true, undefined]]) {
    assert.equal(callMediaPermission(active, permission, entry, url, main, media), false, JSON.stringify([active, permission, url, main, media]));
  }
});

test('MSGR-15.9 GET /v1/calling/turn: a 200 credential cached until a minute before its ttl ends; 503 / failures / no credentials = null', async () => {
  const body = { username: '1800003600:own', password: 'cA==', uris: ['turn:t.example.test:3478', 'turns:t.example.test:5349'], ttl: 3600 };
  const calls = [], answers = [];
  let auth = { username: 'device', password: 'secret' }, now = 0;
  const send = async (method, path, a) => { calls.push([method, path, a.username]); const next = answers.shift(); if (next instanceof Error) throw next; return next; };
  const turn = httpsTurn(send, () => auth, () => now);
  answers.push({ status: 503, body: Buffer.from('{"code":"UNAVAILABLE"}') });
  assert.equal(await turn(), null, 'TURN unconfigured on the server');
  answers.push({ status: 200, body: Buffer.from(JSON.stringify(body)) });
  assert.deepEqual(await turn(), body);
  assert.deepEqual(await turn(), body, 'cached');
  assert.deepEqual(calls, [['GET', '/v1/calling/turn', 'device'], ['GET', '/v1/calling/turn', 'device']]);
  now = 3600_000 - 60_000;
  answers.push(new Error('offline'));
  assert.equal(await turn(), null, 'refreshed a minute before expiry; a failed request is null');
  auth = null;
  assert.equal(await turn(), null);
  assert.equal(calls.length, 3, 'no request without credentials');
});

test('MSGR-15.9 a TURN credential is never reused across an unlink and relink, even with no call attempt while unlinked', async () => {
  const body = { username: '1800003600:own', password: 'cA==', uris: ['turn:t.example.test:3478', 'turns:t.example.test:5349'], ttl: 3600 };
  const relinked = { ...body, username: '1800003600:new', password: 'cQ==' };
  const calls = [], answers = [{ status: 200, body: Buffer.from(JSON.stringify(body)) }, { status: 200, body: Buffer.from(JSON.stringify(relinked)) }];
  let auth = { username: 'device-old', password: 'secret-old' };
  const turn = httpsTurn(async (_m, _p, a) => { calls.push(a.username); return answers.shift(); }, () => auth, () => 0);
  assert.deepEqual(await turn(), body);
  auth = { username: 'device-new', password: 'secret-new' }; // relinked: a new device id and password, turn() never ran meanwhile
  assert.deepEqual(await turn(), relinked, 'the new link fetches its own credential');
  assert.deepEqual(calls, ['device-old', 'device-new']);
});

test('MSGR-15.9 callPeers: only a listed direct chat whose peer is not blocked can be called or ring', () => {
  const members = [{ row: { ref: 'a'.repeat(32), kind: 'direct' }, aci: 'p1' }, { row: { ref: 'b'.repeat(32), kind: 'group' }, aci: null },
    { row: { ref: 'c'.repeat(32), kind: 'direct' }, aci: 'p2' }, { row: { ref: 'd'.repeat(32), kind: 'noteToSelf' }, aci: null }];
  const peers = callPeers(() => members, (aci) => aci === 'p2');
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((x) => peers.peer(x.repeat(32))), ['p1', null, null, null, null]);
  assert.deepEqual([peers.refOf('p1'), peers.refOf('p2'), peers.refOf('p3')], ['a'.repeat(32), null, null]);
  assert.equal(callPeers(() => { throw new Error('store closed'); }, () => false).peer('a'.repeat(32)), null, 'fails closed');
  const asked = [];
  callPeers(() => members, (aci) => { asked.push(aci); return false; }).peer('a'.repeat(32));
  assert.deepEqual(asked, ['p1'], 'the block rule (a snapshot re-read each) runs for the matching member only');
  assert.equal(callPeers(() => members, () => { throw new Error('unreadable'); }).refOf('p1'), null, 'a failing block check fails closed');
});
