// TEST BUILD ONLY (MSGR-15.9-DESKTOP): controlled ports for the production call state machine (dist/main/call.js createCall):
// the clock, a timer whose armed callbacks run only on fire(), every call step the machine hands to `send` (recorded; the answer
// is the scenario's), TURN credentials (or null: unavailable), the chat eligibility (one listed direct chat by default) and a
// FAKE media host per call (offer / answer replies the scenario chooses: a description, `denied`, or a throw; accept /
// candidates / mute recorded; stop() synchronous). Descriptions are built here, independently of the production codec:
// DTLS-SRTP (UDP/TLS/RTP/SAVPF, a sha-256 fingerprint, a setup role, Opus) with relay candidates unless a case says otherwise.
// MSGR_CALLS_BREAK names a broken candidate of the compiled call service (fixtures/calls/broken-candidate.mjs), loaded instead.
import { brokenModule } from './broken-candidate.mjs';

const broken = ['relay-check', 'log-sdp'].includes(process.env.MSGR_CALLS_BREAK ?? '') ? process.env.MSGR_CALLS_BREAK : null;
const callModule = broken ? await brokenModule(broken) : await import('../../../dist/main/call.js');
export const { createCall, offerTimeoutMs, connectTimeoutMs, reconnectWindowMs, staleOfferMs } = callModule;

export const peerAci = '11111111-1111-4111-8111-111111111111', rowRef = 'b'.repeat(32), otherRef = 'c'.repeat(32);
export const turnCredential = Object.freeze({ username: '1800003600:own', password: 'synthetic-turn-password', uris: Object.freeze(['turn:turn.example.test:3478', 'turns:turn.example.test:5349']), ttl: 3600 });
/** A colon-separated sha-256 fingerprint of 32 identical bytes (`byte`, two hex digits). */
export const fingerprint = (byte) => Array.from({ length: 32 }, () => byte).join(':');
/** A session description: DTLS-SRTP + Opus over `profile`, with one candidate per entry of `candidates` (candidate types). */
export function sdp({ byte = 'AB', candidates = ['relay'], profile = 'UDP/TLS/RTP/SAVPF', crypto = false, marker = 'quartz-sdp-canary' } = {}) {
  return ['v=0', `o=- 4611731400430051336 2 IN IP4 127.0.0.1`, `s=${marker}`, 't=0 0', 'a=group:BUNDLE 0', `m=audio 9 ${profile} 111`, 'c=IN IP4 0.0.0.0',
    `a=fingerprint:sha-256 ${fingerprint(byte)}`, 'a=setup:actpass', 'a=mid:0', 'a=rtpmap:111 opus/48000/2',
    ...candidates.map((type, i) => `a=candidate:${i} 1 udp 41885439 198.51.100.${i + 7} 3478 typ ${type}${type === 'host' ? '' : ' raddr 0.0.0.0 rport 0'}`),
    ...(crypto ? ['a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:c3ludGhldGljLWtleS1zeW50aGV0aWMta2V5'] : [])].join('\r\n') + '\r\n';
}

/** Ports for createCall: `send` answers true unless sendOk says otherwise; legs reply from media.next (one entry per call). */
export function callPorts({ linked = true, peers = { [rowRef]: peerAci }, turn = turnCredential, sendOk = true } = {}) {
  const clock = { now: 1_800_000_000_000 }, timers = [], sent = [], legs = [];
  // MSGR-15.17-DESKTOP: state.ringback is how the fake host answers the ringback request: 'done' (default), 'failed' (refused) or 'hold'
  // (the acknowledgement waits for release()); every leg also logs its requests in call order in `ops`.
  const state = { linked, peers, turn, sendOk, next: [], ringback: 'done', held: [] };
  const release = () => { for (const resolve of state.held.splice(0)) resolve(); };
  const media = (events, video = false) => {
    const reply = state.next.shift() ?? { kind: 'sdp', sdp: sdp() };
    // MSGR-15.10-DESKTOP: a video call's leg also takes camera commands (`state.camera(on, ref)` answers them: the default is on / off with
    // the camera ref 'a' x 32), a lock (protectCamera) and the video area; each is recorded in its own list (cameraCalls, protects,
    // areas), never in `ops`, so the MSGR-15.17 request order reads the same for a voice and a video call.
    const leg = { events, video, stopped: false, accepted: [], candidates: [], muted: null, servers: null, remote: null, ops: [], cameraCalls: [], protects: 0, areas: [],
      async camera(on, ref) { leg.cameraCalls.push([on, ref]); return state.camera ? state.camera(on, ref) : { state: on ? 'on' : 'off', ref: on ? ref ?? 'a'.repeat(32) : '' }; },
      protectCamera() { leg.protects++; }, videoArea(area) { leg.areas.push(area); },
      // MSGR-15.12-DESKTOP: `state.share(ref)` answers a share start (default: on, "Quarterly plan"); shareStop(why) is recorded and, as the real binding, tells the call.
      shareCalls: [], shareStops: [], sharing: false,
      async share(ref) { leg.shareCalls.push(ref); const out = state.share ? await state.share(ref) : { state: 'on', label: 'Quarterly plan' }; leg.sharing = out.state === 'on'; return out; },
      shareStop(why) { leg.shareStops.push(why); const was = leg.sharing; leg.sharing = false; if (was || why === 'off' || why === 'gone') events.share?.(why, ''); },
      async offer(servers) { leg.ops.push('offer'); leg.servers = servers; return answer(reply); },
      async answer(servers, remote) { leg.ops.push('answer'); leg.servers = servers; leg.remote = remote; return answer(reply); },
      async accept(remote) { leg.ops.push('accept'); leg.accepted.push(remote); }, async candidates(list) { leg.ops.push('candidates'); leg.candidates.push(...list); },
      async mute(on) { leg.ops.push('mute'); leg.muted = on; },
      async ringback(on) {
        leg.ops.push(on ? 'ringback:on' : 'ringback:off');
        if (!on) return;
        if (state.ringback === 'failed') throw new Error('ringback refused');
        if (state.ringback === 'hold') await new Promise((resolve) => { state.held.push(resolve); });
      },
      stop() { leg.ops.push('stop'); leg.stopped = true; } };
    legs.push(leg);
    return leg;
  };
  const answer = async (reply) => { if (reply instanceof Error) throw reply; return reply; };
  const ports = {
    now: () => clock.now, uuid: () => '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', linked: () => state.linked,
    timer: (fn, ms) => { const t = { fn, ms, at: clock.now + ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
    peer: (ref) => state.peers[ref] ?? null, refOf: (aci) => Object.keys(state.peers).find((ref) => state.peers[ref] === aci) ?? null,
    send: async (aci, doc) => { sent.push({ aci, doc }); return typeof state.sendOk === 'function' ? state.sendOk(doc) : state.sendOk; },
    turn: async () => state.turn, media,
  };
  /** Moves the clock and fires every armed timer now due through its own callback; the count fired. */
  const advance = (ms) => { clock.now += ms; const due = timers.filter((t) => !t.cancelled && t.at <= clock.now); for (const t of due) { t.cancelled = true; t.fn(); } return due.length; };
  const armed = () => timers.filter((t) => !t.cancelled);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { ports, state, clock, timers, sent, legs, advance, armed, settle, release };
}

/** A machine over fresh ports. */
export function callFixture(options) {
  const f = callPorts(options);
  return { ...f, call: createCall(f.ports) };
}
