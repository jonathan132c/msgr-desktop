// TEST BUILD ONLY (MSGR-15.9-DESKTOP): two controlled call peers over a fake msgr-server, modeled on
// fixtures/delivery/harness.mjs. PRODUCTION parts, per peer: a REAL encrypted device store holding a linked-device
// record (identity-adapter.ts linkedDeviceRecord/readLinkedDevice) and REAL libsignal prekeys (prekeys.ts
// maintainPrekeys + link-native.ts prekeyNative), the call cipher (call-native.ts), the call session (call.ts), the media
// bridge (call-media.ts), the TURN and sealed-signaling ports (call-ports.ts) and the delivery session (delivery.ts) whose
// call sink feeds the session from the one socket. FAKES: msgr-server's key, message, socket and TURN semantics
// (fakeRelay: bundles popped one-time key by one-time key, PUT /v1/messages stored per device until acked and pushed to a
// connected socket, GET /v1/calling/turn scripted), the renderer's WebRTC peer (fakeRenderer: answers each media task
// with canary-bearing SDP and a host/srflx/relay candidate mix, records every relay configuration and track), and the
// timers (controlled; only the test fires them). Every wait is on a fake's own signal or a session's settled(), bounded
// and named; the fake renderer's task pump is a driver, never an assertion clock.
import { randomUUID } from 'node:crypto';
import { createMediaBridge } from '../../../dist/main/call-media.js';
import { callCipher } from '../../../dist/main/call-native.js';
import { callEnvelopeSink, httpsTurn, sealedSignaling } from '../../../dist/main/call-ports.js';
import { createCallSession } from '../../../dist/main/call.js';
import { createDeliverySession } from '../../../dist/main/delivery.js';
import { linkedDeviceRecord, linkedDeviceNamespace, linkedDeviceRecordId, readLinkedDevice } from '../../../dist/main/identity-adapter.js';
import { linkNative } from '../../../dist/main/link-native.js';
import { createMailbox } from '../../../dist/main/outbox.js';
import { maintainPrekeys } from '../../../dist/main/prekeys.js';
import { freshStore } from '../provisioning/flow.mjs';
import { newIdentity } from '../provisioning/phone.mjs';
import { within } from '../unlink/harness.mjs';

export { within };
export const aliceAci = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
export const bobAci = '9f8e7d6c-5b4a-4f3e-9d2c-1b0a9f8e7d6c';
/** Canaries planted in every SDP and candidate the fake renderer produces: none may reach the relay, a log or the renderer view. */
export const canaries = Object.freeze({ sdp: 'CANARY-SDP-FINGERPRINT-7Q', host: '198.51.100.77', srflx: '203.0.113.88', relay: '192.0.2.99' });

/** A signal queue (delivery harness idiom): push() records and wakes; next(i) resolves once item i exists. */
export function signals() {
  const items = [], waiters = [];
  return {
    items,
    push(item) { items.push(item); for (const w of waiters.splice(0)) w(); },
    next(i, name) {
      return within(new Promise((resolve) => { const check = () => { if (items.length > i) resolve(items[i]); else waiters.push(check); }; check(); }), name);
    },
    /** Resolves with the first item (from index `from`) matching `pred`. */
    find(pred, name, from = 0) {
      return within(new Promise((resolve) => {
        const check = () => { const hit = items.slice(from).find(pred); if (hit !== undefined) resolve(hit); else waiters.push(check); }; check();
      }), name);
    },
  };
}

/** Controlled timers: nothing fires unless the test fires it. */
export function controlledTimers() {
  const armed = [];
  return { armed, timer: (fn, ms) => { const t = { fn, ms, live: true }; armed.push(t); return () => { t.live = false; }; },
    live: (ms) => armed.filter((t) => t.live && (ms === undefined || t.ms === ms)),
    fire: (ms) => { const due = armed.filter((t) => t.live && t.ms === ms); for (const t of due) { t.live = false; t.fn(); } return due.length; } };
}

const json = (status, body) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(body))) });
export const turnCredential = Object.freeze({ username: '1700003600:canary-turn-user', password: 'CANARY-TURN-PASSWORD-Zk9',
  uris: ['turn:turn.msgr.example.test:3478?transport=udp', 'turn:turn.msgr.example.test:3478?transport=tcp', 'turns:turn.msgr.example.test:5349?transport=tcp'], ttl: 3600 });

/**
 * msgr-server for the call paths. `turn` scripts GET /v1/calling/turn ('ok' | 'unavailable' | 'network' | 'malformed').
 * `transcript` holds every request body and every pushed frame as text (the byte-scan surface).
 */
export function fakeRelay() {
  const accounts = new Map(), requests = signals(), pushed = signals(), acks = signals(), transcript = [];
  const state = { turn: 'ok', credential: null };
  const account = (aci) => { if (!accounts.has(aci)) accounts.set(aci, { identityKey: null, devices: new Map() }); return accounts.get(aci); };
  const register = (aci, deviceId, registrationId, upload) => {
    const a = account(aci);
    a.identityKey = upload.identityKey;
    a.devices.set(deviceId, { registrationId, signed: upload.signedPreKey, lastResort: upload.pqLastResortPreKey,
      oneTime: [...upload.oneTimePreKeys], pq: [...upload.pqOneTimePreKeys], mailbox: new Map(), socket: null });
  };
  const deliver = (device, frame) => { device.mailbox.set(JSON.parse(frame).guid, frame); transcript.push(frame); if (device.socket) device.socket.push(frame); };
  const http = (sourceAci, sourceDeviceId) => async (method, path, auth, body) => {
    requests.push({ sourceAci, method, path, body: body ?? null });
    if (body !== undefined) transcript.push(body);
    if (method === 'GET' && path === '/v1/calling/turn') {
      if (state.turn === 'network') throw new Error('request failed');
      if (state.turn === 'unavailable') return json(503, { error: { code: 'UNAVAILABLE', message: 'TURN is not configured', requestId: 'r1' } });
      if (state.turn === 'malformed') return json(200, { ...turnCredential, uris: ['turn:only-one'] });
      // state.credential: the call-media launcher's real local TURN relay (test/call-media/launcher.mjs).
      return json(200, state.credential ?? turnCredential);
    }
    const keys = /^\/v1\/keys\/([0-9a-f-]{36})\/(\*|\d+)$/.exec(path);
    if (method === 'GET' && keys) {
      const a = accounts.get(keys[1]);
      const ids = !a ? [] : keys[2] === '*' ? [...a.devices.keys()] : [Number(keys[2])].filter((d) => a.devices.has(d));
      if (!a || ids.length === 0) return json(404, { error: { code: 'NOT_FOUND', message: 'no prekeys', requestId: 'r2' } });
      return json(200, { identityKey: a.identityKey, devices: ids.map((id) => {
        const d = a.devices.get(id), preKey = d.oneTime.shift(), pq = d.pq.shift() ?? d.lastResort;
        return { deviceId: id, registrationId: d.registrationId, signedPreKey: d.signed, ...(preKey ? { preKey } : {}), pqPreKey: pq };
      }) });
    }
    const send = /^\/v1\/messages\/([0-9a-f-]{36})$/.exec(path);
    if (method === 'PUT' && send) {
      const a = accounts.get(send[1]), parsed = JSON.parse(body);
      if (!a) return json(404, { error: { code: 'NOT_FOUND', message: 'unknown', requestId: 'r3' } });
      const given = parsed.messages.map((m) => m.destinationDeviceId), have = [...a.devices.keys()];
      const missing = have.filter((d) => !given.includes(d)), extra = given.filter((d) => !have.includes(d));
      if (missing.length || extra.length) return json(409, { error: 'mismatched', missingDevices: missing, extraDevices: extra });
      for (const m of parsed.messages) {
        // The server stores and forwards; the callOffer flag only drives the wake and is never forwarded.
        deliver(a.devices.get(m.destinationDeviceId), JSON.stringify({ guid: randomUUID(), type: m.type, sourceAci, sourceDeviceId, timestamp: parsed.timestamp, content: m.content }));
      }
      return json(200, {});
    }
    return json(404, { error: { code: 'NOT_FOUND', message: 'no route', requestId: 'r4' } });
  };
  /** A socket for one device: connect() attaches the production delivery session and drains the mailbox. */
  const connect = (aci, deviceId, delivery) => {
    const device = account(aci).devices.get(deviceId);
    let sink = null;
    const socket = { push: (frame) => { pushed.push({ aci, deviceId, frame }); sink?.frame(frame); } };
    sink = delivery.attach({ send: (text) => { const ack = JSON.parse(text).ack; device.mailbox.delete(ack); acks.push({ aci, deviceId, ack }); return true; } });
    device.socket = socket;
    for (const frame of device.mailbox.values()) socket.push(frame);
    return { drop: () => { device.socket = null; sink.ended(); } };
  };
  return { accounts, requests, pushed, acks, transcript, state, register, http, connect, deliver };
}

/**
 * The renderer's WebRTC peer, faked at the edge: answers the production media bridge's tasks. `mic` is 'granted' |
 * 'denied'. Records every relay configuration it was handed, every remote SDP/candidate set applied, and its tracks.
 */
export function fakeRenderer(bridge, { mic = 'granted', label = 'peer' } = {}) {
  const tasks = signals(), configs = [], remote = [], tracks = [];
  let done = 0, stopped = false, peerOpen = false;
  const opts = { mic };
  const local = (kind) => ({ sdp: `v=0\r\no=- ${canaries.sdp}-${label}-${kind} 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 AB:CD:EF\r\n`
      + `a=candidate:1 1 udp 2122260223 ${canaries.host} 50000 typ host\r\na=candidate:2 1 udp 1686052607 ${canaries.srflx} 50001 typ srflx raddr 0.0.0.0 rport 0\r\n`
      + `a=candidate:3 1 udp 41885439 ${canaries.relay} 3478 typ relay raddr 0.0.0.0 rport 0\r\n`,
    candidates: JSON.stringify([
      { sdpMid: '0', sdpMLineIndex: 0, candidate: `candidate:1 1 udp 2122260223 ${canaries.host} 50000 typ host generation 0` },
      { sdpMid: '0', sdpMLineIndex: 0, candidate: `candidate:2 1 udp 1686052607 ${canaries.srflx} 50001 typ srflx raddr 0.0.0.0 rport 0 generation 0` },
      { sdpMid: '0', sdpMLineIndex: 0, candidate: `candidate:3 1 udp 41885439 ${canaries.relay} 3478 typ relay raddr 0.0.0.0 rport 0 generation 0` }]) });
  const answer = (t, fields) => bridge.report({ seq: t.seq, task: t.task, sdp: fields.sdp ?? '', candidates: fields.candidates ?? '', state: fields.state });
  const step = () => {
    const t = bridge.task();
    if (t.task === 'none' || t.seq === done) return;
    done = t.seq; tasks.push(t);
    if (t.task === 'capture') {
      if (opts.mic === 'granted') tracks.push({ kind: 'audio', stopped: false });
      answer(t, { state: opts.mic });
    } else if (t.task === 'offer' || t.task === 'answer') {
      configs.push(JSON.parse(t.relay)); peerOpen = true;
      if (t.task === 'answer') remote.push({ sdp: t.sdp, candidates: [] });
      answer(t, { ...local(t.task), state: 'ready' });
      // The callee's relayed media connects once its answer is out; the caller's once the remote answer is applied.
      if (t.task === 'answer') bridge.report({ seq: 0, task: 'connection', sdp: '', candidates: '', state: 'connected' });
    } else if (t.task === 'remote') {
      remote.push({ sdp: t.sdp, candidates: JSON.parse(t.candidates) });
      answer(t, { state: 'applied' });
      if (t.sdp !== '') bridge.report({ seq: 0, task: 'connection', sdp: '', candidates: '', state: 'connected' });
    } else if (t.task === 'stop') {
      for (const track of tracks) track.stopped = true;
      peerOpen = false;
      answer(t, { state: 'stopped' });
    }
  };
  // The renderer's poll loop, played by the fake (stopped by close()): a driver, not a clock any assertion reads.
  const pump = () => { if (stopped) return; step(); setTimeout(pump, 1); };
  pump();
  return { tasks, configs, remote, tracks, opts, peerOpen: () => peerOpen,
    fail: () => bridge.report({ seq: 0, task: 'connection', sdp: '', candidates: '', state: 'failed' }), close: () => { stopped = true; } };
}

/**
 * One linked desktop (device 2) of `aci` with real prekeys published to `relay`; `phone` adds the never-connected device 1.
 * `renderer` builds the media peer that answers the bridge's tasks: the fake by default; the call-media launcher passes
 * `() => null` and serves the bridge to a REAL production renderer window instead.
 */
export async function callPeer(relay, aci, { label = aci.slice(0, 4), mic = 'granted', phone = true, timers = controlledTimers(),
  renderer: media = fakeRenderer } = {}) {
  const s = await freshStore();
  const identity = newIdentity();
  const registrationId = linkNative.registrationId();
  await s.store.put(linkedDeviceNamespace, linkedDeviceRecordId, linkedDeviceRecord({ aci, deviceId: 2, registrationId, identityKeyPair: identity,
    profileKey: null, deviceName: 'Desktop', devicePassword: linkNative.devicePassword() }));
  const publish = async (store, deviceId, regId) => {
    let upload = null;
    const result = await maintainPrekeys({ store, now: 1_761_700_000_000, generator: linkNative.prekeys(identity),
      publisher: { counts: async () => ({ oneTime: 0, pqOneTime: 0 }), publish: async (body) => { upload = body; return { ok: true }; } } });
    if (!result.ok || !upload) throw new Error('fixture prekeys did not publish');
    relay.register(aci, deviceId, regId, upload);
  };
  await publish(s.store, 2, registrationId);
  let phoneStore = null;
  if (phone) { phoneStore = await freshStore(); await publish(phoneStore.store, 1, linkNative.registrationId()); }
  let store = s.store;
  const context = () => (store ? readLinkedDevice(store, linkNative) : Object.freeze({ state: 'unlinked' }));
  const send = relay.http(aci, 2);
  const bridge = createMediaBridge(timers.timer);
  const cipher = callCipher(() => store, context);
  const docs = signals();
  const session = createCallSession({ context, turn: httpsTurn(send), signal: sealedSignaling({ cipher, send, context, now: () => 1_761_700_000_000 }),
    media: bridge.port, timer: timers.timer, newCallId: randomUUID });
  // The session as the sink sees it, spied: every decrypted document (or null) it is handed, in order.
  const spied = Object.freeze({ ...session, receive: (src, dev, doc) => { docs.push(doc); return session.receive(src, dev, doc); } });
  const sink = callEnvelopeSink(cipher, () => spied);
  const delivery = createDeliverySession({ context, mailbox: createMailbox(() => store), send: async () => ({ kind: 'sent' }), update: () => {}, calls: sink });
  const renderer = media(bridge, { mic, label });
  const socket = { current: relay.connect(aci, 2, delivery) };
  return { aci, s, store: () => store, closeStore: () => { const open = store; store = null; open?.close(); }, context, session, bridge, cipher, delivery, renderer, docs,
    timers, socket, phoneStore,
    reconnect: () => { socket.current = relay.connect(aci, 2, delivery); },
    settled: async () => { await session.settled(); await delivery.settled(); },
    cleanup: async () => { renderer?.close(); session.stop(); delivery.stop(); await s.cleanup(); await phoneStore?.cleanup(); } };
}

/**
 * Waits until `peer`'s session reports `state`: re-checked after each of its own settled() rounds (the fake renderer
 * answers media tasks between rounds), bounded and named; it fails, never passes, when the state does not come.
 */
export async function reaches(peer, state, name = `${peer.aci.slice(0, 4)} reaches ${state}`) {
  let done = false;
  try {
    return await within((async () => {
      while (!done) {
        if (peer.session.status().state === state) return peer.session.status();
        await peer.settled();
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      return null;
    })(), name);
  } finally { done = true; }
}

/** Two linked desktops (Alice calls Bob); both phones are registered but never connect (offline). */
export async function twoPeers(options = {}) {
  const relay = fakeRelay();
  const alice = await callPeer(relay, aliceAci, { label: 'alice', ...options.alice });
  const bob = await callPeer(relay, bobAci, { label: 'bob', ...options.bob });
  return { relay, alice, bob, cleanup: async () => { await alice.cleanup(); await bob.cleanup(); } };
}

/** Every relay-visible PUT /v1/messages body as parsed JSON. */
export const sends = (relay, from) => relay.requests.items.filter((r) => r.method === 'PUT' && (from === undefined || r.sourceAci === from)).map((r) => JSON.parse(r.body));
