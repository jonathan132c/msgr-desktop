// MSGR-15.9-DESKTOP: the call.* capabilities through the PRODUCTION dispatcher (security.ts) and boundary
// (call-boundary.ts) over the production session (call.ts) and media bridge (call-media.ts), and the production
// renderer script (src/renderer/call.js) driving the computer's microphone and speakers through the faked browser media
// edge (fixtures/call/call-ui.mjs). Signaling and TURN are stubbed at the port (the sealed path is test/call.test.mjs);
// who a row ref names is a stub of call-peer.ts here (the production resolver and display fallback are test/call-peer.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createMediaBridge } from '../dist/main/call-media.js';
import { createCallSession } from '../dist/main/call.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { controlledTimers, turnCredential } from './fixtures/call/harness.mjs';
import { directRow, gathered, loadCallUi } from './fixtures/call/call-ui.mjs';
import { entrypoint, within } from './fixtures/unlink/harness.mjs';

const peer = '9f8e7d6c-5b4a-4f3e-9d2c-1b0a9f8e7d6c', ref = 'a1'.repeat(16);
const linkedCtx = Object.freeze({ state: 'ready-for-initial-sync', aci: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', deviceId: 2, registrationId: 1,
  deviceAuth: () => ({ username: 'u', password: 'p' }) });
const stubPeers = (names = { [peer]: 'Mara Okafor' }) => ({ resolve: (r) => (r === ref ? peer : null),
  identity: (aci) => (names[aci] ? { name: names[aci], avatar: null } : null), revision: (aci) => (aci ? 1 : 0), revealAllowed: () => true });
function composed({ turn = { kind: 'ok', credential: turnCredential }, context = () => linkedCtx } = {}) {
  const timers = controlledTimers(), bridge = createMediaBridge(timers.timer), signaled = [];
  const session = createCallSession({ context, turn: async () => turn, signal: async (to, doc) => { signaled.push({ to, doc }); return 'sent'; },
    media: bridge.port, timer: timers.timer, newCallId: () => 'call-1' });
  const peers = stubPeers();
  return { session, bridge, signaled, timers, handlers: callBoundary(() => session, () => bridge, () => peers) };
}
const ask = (handlers, channel, payload = {}, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
/** Re-checks `cond` after each turn of the event loop (running `step` between), bounded by turns and time, named on failure. */
const eventually = (cond, name, step = () => {}) => within((async () => {
  for (let i = 0; i < 5000; i++) { const v = await cond(); if (v) return v; step(); await new Promise((r) => setImmediate(r)); }
  throw new Error(`never happened: ${name}`);
})(), name);

test('the call channels are registered exactly, carry no aci/key/credential-named field, and call.place takes only an opaque row ref', () => {
  const call = Object.keys(capabilities).filter((c) => c.startsWith('call.'));
  assert.deepEqual(call, ['call.status', 'call.place', 'call.accept', 'call.end', 'call.peer', 'call.mediaTask', 'call.mediaReport']);
  assert.deepEqual(Object.keys(capabilities).slice(-7), call, 'appended last');
  assert.deepEqual(capabilities['call.place'].request, { ref: 'string' });
  for (const c of ['call.status', 'call.accept', 'call.end', 'call.peer', 'call.mediaTask']) assert.deepEqual(capabilities[c].request, {}, c);
  for (const c of ['call.status', 'call.place', 'call.accept', 'call.end']) {
    assert.deepEqual(capabilities[c].response, { schemaVersion: 'number', state: 'string', reason: 'string', revision: 'number' }, c);
  }
  assert.deepEqual(capabilities['call.peer'].response, capabilities['profiles.view'].response, 'the reviewed profile view shape');
  for (const c of call) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|uuid|key|password|username|peer/i, `${c}.${field}`);
  }
});
test('call.status answers through the dispatcher: unlinked while not linked, idle once linked', async () => {
  assert.deepEqual(await ask(composed({ context: () => ({ state: 'unlinked' }) }).handlers, 'call.status'), { schemaVersion: 1, state: 'unlinked', reason: '', revision: 0 });
  assert.deepEqual(await ask(composed().handlers, 'call.status'), { schemaVersion: 1, state: 'idle', reason: '', revision: 0 });
});
test('a wrong sender, an unknown channel or a malformed payload never reaches the call session; an unlisted ref places nothing', async () => {
  const c = composed();
  for (const [name, channel, payload, sender] of [['foreign sender', 'call.place', { ref }, 'https://evil.example/'],
    ['entrypoint with query', 'call.end', {}, `${entrypoint}?x=1`], ['numeric ref', 'call.place', { ref: 5 }, entrypoint],
    ['an account id instead of a ref', 'call.place', { ref: peer }, entrypoint], ['the old peer field', 'call.place', { peer }, entrypoint],
    ['extra field', 'call.place', { ref, video: true }, entrypoint], ['missing ref', 'call.place', {}, entrypoint],
    ['report without seq', 'call.mediaReport', { task: 'capture', sdp: '', candidates: '', state: 'granted' }, entrypoint],
    ['unknown call channel', 'call.video', {}, entrypoint]]) {
    await assert.rejects(ask(c.handlers, channel, payload, sender), /capability refused/, name);
  }
  assert.deepEqual(await ask(c.handlers, 'call.place', { ref: 'b2'.repeat(16) }), { schemaVersion: 1, state: 'idle', reason: '', revision: 0 });
  assert.equal(c.session.status().state, 'idle'); assert.equal(c.bridge.task().task, 'none'); assert.deepEqual(c.signaled, []);
});
test('an off-schema call response (a leaked SDP, credential, aci or name) is refused before the renderer', async () => {
  for (const leak of [{ sdp: 'v=0' }, { password: 'p' }, { peer }, { name: 'Mara' }]) {
    const handlers = { 'call.status': () => ({ schemaVersion: 1, state: 'idle', reason: '', revision: 0, ...leak }) };
    await assert.rejects(ask(handlers, 'call.status'), /capability refused/, Object.keys(leak)[0]);
  }
  const view = { schemaVersion: 1, found: true, name: 'Mara', about: '', members: 0, state: 'none', width: 0, height: 0, rgba: '', revision: 1 };
  for (const bad of [{ about: 'leaked about' }, { members: 2 }, { state: 'ready' }, { found: true, name: '' }, { width: 161 }, { aci: peer }]) {
    await assert.rejects(ask({ 'call.peer': () => ({ ...view, ...bad }) }, 'call.peer'), /capability refused/, JSON.stringify(bad));
  }
});
test('the media task carries the relay-only configuration as its one reviewed relay field; a stale report is not accepted', async () => {
  const c = composed();
  const placing = ask(c.handlers, 'call.place', { ref });
  const capture = await eventually(async () => { const t = await ask(c.handlers, 'call.mediaTask'); return t.task !== 'none' && t; }, 'capture task');
  assert.deepEqual(capture, { schemaVersion: 1, seq: capture.seq, task: 'capture', sdp: '', candidates: '', relay: '' });
  assert.deepEqual(await ask(c.handlers, 'call.mediaReport', { seq: capture.seq + 7, task: 'capture', sdp: '', candidates: '', state: 'granted' }), { schemaVersion: 1, accepted: false });
  assert.deepEqual(await ask(c.handlers, 'call.mediaReport', { seq: capture.seq, task: 'capture', sdp: '', candidates: '', state: 'granted' }), { schemaVersion: 1, accepted: true });
  const offer = await eventually(async () => { const t = await ask(c.handlers, 'call.mediaTask'); return t.task === 'offer' && t; }, 'offer task');
  assert.deepEqual(JSON.parse(offer.relay), { iceTransportPolicy: 'relay', iceServers: [{ urls: turnCredential.uris, username: turnCredential.username, credential: turnCredential.password }] });
  await ask(c.handlers, 'call.mediaReport', { seq: offer.seq, task: 'offer', sdp: 'v=0\r\n', candidates: JSON.stringify(gathered), state: 'ready' });
  assert.deepEqual(await placing, { schemaVersion: 1, state: 'calling', reason: '', revision: 1 });
  assert.deepEqual(c.signaled.map((s) => [s.to, s.doc.type]), [[peer, 'offer'], [peer, 'ice']], 'the ref resolved to its peer in the main process');
  assert.deepEqual(c.signaled[1].doc.candidates, [gathered[2]], 'only the relay candidate is signaled');
  assert.deepEqual(await ask(c.handlers, 'call.peer'), { schemaVersion: 1, found: true, name: 'Mara Okafor', about: '', members: 0, state: 'none',
    width: 0, height: 0, rgba: '', revision: 1 });
});

test('the production call.js places a call to the selected direct chat: audio-only capture, a relay-only peer, the remote voice on the speakers', async () => {
  const c = composed();
  const ui = await loadCallUi(c.handlers, { rows: [directRow(ref)] });
  const idle = await ui.until((s) => s.state === 'idle', 'idle render');
  assert.deepEqual({ start: idle.start, end: idle.end, hidden: idle.hidden }, { start: true, end: false, hidden: true });
  ui.click('call-place', { trusted: false });
  for (let i = 0; i < 20; i++) await ui.settle();
  assert.equal(ui.calls.some((x) => x.channel === 'call.place'), false, 'a script-made click places nothing');
  ui.click('call-place');
  const calling = await ui.until((s) => s.state === 'calling' && s.name !== '', 'calling render');
  assert.deepEqual({ text: calling.text, start: calling.start, end: calling.end, hidden: calling.hidden, name: calling.name, initials: calling.initials },
    { text: 'Calling. Encrypted, relayed.', start: false, end: true, hidden: false, name: 'Mara Okafor', initials: 'MO' });
  assert.deepEqual(ui.calls.filter((x) => x.channel === 'call.place').map((x) => x.payload), [{ ref }], 'only the opaque row ref leaves the page');
  assert.deepEqual(ui.captures, [{ audio: true, video: false }], 'the microphone only, never the camera');
  assert.equal(ui.peers.length, 1);
  assert.deepEqual(ui.peers[0].config, { iceTransportPolicy: 'relay', iceServers: [{ urls: turnCredential.uris, username: turnCredential.username, credential: turnCredential.password }] });
  assert.equal(ui.peers[0].tracks.length, 1, 'the microphone track is sent');
  assert.deepEqual(c.signaled[1].doc.candidates, [gathered[2]]);
  assert.doesNotMatch(c.signaled[0].doc.sdp, /typ host/);
  // The peer answers; the relayed media connects; its track plays through the <audio> sink.
  // receive() resolves once the page applied the answer, so the page's poll loop is run (tick) while it is pending.
  const answered = c.session.receive(peer, 2, { v: 1, kind: 'call', callId: 'call-1', type: 'answer', sdp: 'v=0\r\no=- remote\r\n', video: false });
  await eventually(() => ui.peers[0].remote.length > 0, 'remote answer applied', ui.tick);
  await eventually(async () => { ui.tick(); return Promise.race([answered.then(() => true), new Promise((r) => setImmediate(() => r(false)))]); }, 'answer handled');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.peers[0].remote)), [{ type: 'answer', sdp: 'v=0\r\no=- remote\r\n' }]);
  const remoteStream = { id: 'remote' };
  ui.peers[0].fire('track', { streams: [remoteStream] });
  assert.equal(ui.nodes['call-audio'].srcObject, remoteStream, 'the remote voice plays on the speakers');
  ui.peers[0].connect('connected');
  const inCall = await ui.until((s) => s.state === 'in-call', 'in-call render');
  assert.equal(inCall.text, 'In call. Encrypted, relayed.');
  // End: one hangup, the microphone track stopped, the peer closed, the sink emptied.
  ui.click('call-end');
  const ended = await ui.until((s) => s.state === 'ended', 'ended render');
  assert.deepEqual({ text: ended.text, reason: ended.reason, start: ended.start, close: ended.close, name: ended.name },
    { text: 'Call ended.', reason: 'hangup', start: true, close: true, name: 'Mara Okafor' });
  await eventually(() => ui.peers[0].closed, 'peer closed', ui.tick);
  assert.equal(ui.streams[0].tracks.every((t) => t.stopped), true);
  assert.equal(ui.nodes['call-audio'].srcObject, null);
  assert.deepEqual(c.signaled.map((s) => s.doc.type), ['offer', 'ice', 'hangup']);
  ui.click('call-close');
  assert.equal(ui.snapshot().hidden, true, 'Close hides the ended card');
});

test('no direct chat selected (none, or a group) offers no Call', async () => {
  const c = composed();
  const ui = await loadCallUi(c.handlers, { rows: [{ ref, kind: 'group', selected: true }] });
  assert.equal((await ui.until((s) => s.state === 'idle', 'idle render')).start, false);
  ui.select([directRow(ref)]);
  assert.equal(ui.snapshot().start, true);
  ui.select([directRow(ref, false)]);
  assert.equal(ui.snapshot().start, false);
});

test('a denied microphone renders mic-denied (measured text + state), builds no peer, and Call works once allowed', async () => {
  const c = composed();
  const ui = await loadCallUi(c.handlers, { mic: 'denied', rows: [directRow(ref)] });
  await ui.until((s) => s.state === 'idle', 'idle render');
  ui.click('call-place');
  const denied = await ui.until((s) => s.state === 'mic-denied', 'mic-denied render');
  assert.equal(denied.text, 'Microphone access was denied, so nothing was sent. Allow it for this app, then call again.');
  assert.equal(denied.reason, 'denied'); assert.equal(denied.start, true); assert.equal(denied.hidden, false);
  assert.equal(ui.peers.length, 0); assert.deepEqual(c.signaled, []);
  ui.media.mic = 'granted';
  ui.click('call-place');
  await ui.until((s) => s.state === 'calling', 'calling after allowing');
  assert.equal(ui.peers.length, 1);
});

test('a capture that never settles is bounded: mic-denied, nothing signaled, the poll loop still runs stop, a late stream is released', async () => {
  const c = composed();
  const ui = await loadCallUi(c.handlers, { mic: 'hang', rows: [directRow(ref)] });
  await ui.until((s) => s.state === 'idle', 'idle render');
  ui.click('call-place');
  // Each tick fires the page's pending timers, the capture bound among them, so the bound elapses without a wall-clock wait.
  const denied = await ui.until((s) => s.state === 'mic-denied', 'mic-denied render after the capture bound');
  assert.equal(denied.reason, 'denied'); assert.equal(denied.start, true);
  assert.equal(ui.captures.length, 1); assert.equal(ui.peers.length, 0); assert.deepEqual(c.signaled, []);
  assert.equal(c.bridge.port.active(), false, 'the microphone permission window is closed');
  // The page was not wedged by the hung capture: it answered the stop task the main process queued.
  await eventually(async () => (await ask(c.handlers, 'call.mediaTask')).task === 'none', 'stop task answered', ui.tick);
  ui.media.release();
  await eventually(() => ui.streams.length === 1 && ui.streams[0].tracks.every((t) => t.stopped), 'late stream released', ui.tick);
  assert.equal(ui.nodes['call-audio'].srcObject, null);
});

test('TURN unavailable renders relay-unavailable and the page never builds a peer', async () => {
  const c = composed({ turn: { kind: 'unavailable' } });
  const ui = await loadCallUi(c.handlers, { rows: [directRow(ref)] });
  await ui.until((s) => s.state === 'idle', 'idle render');
  ui.click('call-place');
  const down = await ui.until((s) => s.state === 'relay-unavailable', 'relay-unavailable render');
  assert.equal(down.text, 'The call relay is unavailable, so nothing was sent. Try again later.');
  assert.equal(down.reason, 'unavailable');
  assert.equal(ui.peers.length, 0);
});

test('MSGR-15.9 AC1: the main-process call path (src/main/call*.ts) logs nothing, so no SDP, ICE, TURN credential or key can reach a log', async () => {
  const dir = new URL('../src/main/', import.meta.url);
  const sources = (await readdir(dir)).filter((f) => /^call[\w-]*\.ts$/.test(f)).sort();
  for (const f of ['call.ts', 'call-media.ts', 'call-native.ts', 'call-peer.ts', 'call-ports.ts']) assert.ok(sources.includes(f), `${f} is scanned`);
  for (const f of sources) {
    const src = await readFile(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /\bconsole\s*\.|process\.(stdout|stderr)\.write|\bdebuglog\(|require\(['"]debug['"]\)|from ['"]debug['"]/, `${f} has no logging path`);
  }
});

test('call.js has no network, HTML-injection or storage path of its own and never handles an account id', async () => {
  const ui = await readFile(new URL('../src/renderer/call.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|indexedDB|console\./);
  assert.doesNotMatch(ui, /\baci\b|peer: /, 'no account id field');
  assert.match(ui, /iceTransportPolicy: 'relay'/);
  assert.match(ui, /getUserMedia\(\{ audio: true, video: false \}\)/);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/);
});
