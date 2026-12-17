// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the production call path composed exactly as main.ts composes it, over the message path
// harness (fixtures/messages/harness.mjs: a real encrypted store linked by the production link flow, the phone's snapshot applied,
// the real outbox / delivery session and real libsignal peers over the fake relay; the phone itself stays offline after the
// link). PRODUCTION parts: call.ts createCall, call-ports.ts callPeers (chats.ts members() + the messages-policy.ts block rule),
// messages.ts callSignal / receive routing, call-boundary.ts through the production dispatcher. FAKES: the TURN credential and
// the media host of each call (fixtures/calls/state.mjs: a description the case chooses; DTLS fingerprints AB / CD) and the
// timer (armed callbacks run only on advanceCall()). The other peer is Alice's first device (real libsignal): she reads every
// sealed call step addressed to her and answers with her own sealed `call` documents (written by the fixture's independent
// canonical JSON, envelope type `call`, as msgr-ios MessageSender+Call submits them).
import { callBoundary } from '../../../dist/main/call-boundary.js';
import { callPeers } from '../../../dist/main/call-ports.js';
import { blockedDirect } from '../../../dist/main/messages-policy.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { alice, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { createCall, sdp, turnCredential } from './state.mjs';

export { alice };
export const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
/** Alice's description: DTLS fingerprint CD (this computer's fake host answers AB). */
export const aliceSdp = sdp({ byte: 'CD', marker: 'quartz-alice-sdp-canary' });

export async function callHarness({ turn = turnCredential } = {}) {
  const f = await messagesFixture();
  const a1 = f.device(alice, 1);
  await f.pairWith(a1);
  const timers = [], legs = [], replies = [];
  const ports = { now: () => f.h.clock.now, uuid: () => callId,
    linked: () => f.h.store() !== null && f.h.context().state === 'ready-for-initial-sync',
    timer: (fn, ms) => { const t = { fn, at: f.h.clock.now + ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
    ...callPeers(() => f.h.chats.members(), (aci) => { const ctx = f.h.context(), store = f.h.store(); return !store || ctx.state !== 'ready-for-initial-sync' || blockedDirect({ ctx, store }, aci); }),
    send: (aci, doc) => f.messages.callSignal(aci, doc), turn: async () => turn,
    media: (events) => {
      const reply = replies.shift() ?? { kind: 'sdp', sdp: sdp({ byte: 'AB', marker: 'quartz-own-sdp-canary' }) };
      const leg = { events, stopped: false, accepted: [], candidates: [], async offer(servers) { leg.servers = servers; return reply; },
        async answer(servers, remote) { leg.servers = servers; leg.remote = remote; return reply; }, async accept(remote) { leg.accepted.push(remote); },
        async candidates(list) { leg.candidates.push(...list); }, async mute() {}, async ringback() {}, stop() { leg.stopped = true; } };
      legs.push(leg);
      return leg;
    } };
  const call = createCall(ports);
  f.h.hooks.calls = (aci, doc, sentAt) => call.received(aci, doc, sentAt);
  const handlers = callBoundary(() => call, () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: false, name: '', about: '', members: 0, sharedName: '', username: '', revision: 0 }));
  // trustedCall: call.place / call.accept as main's trusted routes deliver them after the preload's trusted gesture.
  const invoke = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload, trustedCall: true });
  /** Every call step Alice's first device decrypts from what this computer sent her since the last read: {type, doc}. */
  const aliceReads = async () => (await f.reads(a1)).map((d) => ({ type: d.type, doc: JSON.parse(d.text) }));
  /** One sealed call step from Alice (envelope type `call`), delivered and settled. */
  const fromAlice = async (doc, options = {}) => f.deliver([await f.frame(a1, { v: 1, kind: 'call', video: false, ...doc }, { type: 'call', ...options })]);
  const advanceCall = (ms) => { f.h.clock.now += ms; const due = timers.filter((t) => !t.cancelled && t.at <= f.h.clock.now); for (const t of due) { t.cancelled = true; t.fn(); } return due.length; };
  return { f, a1, call, legs, replies, invoke, aliceReads, fromAlice, advanceCall, cleanup: () => f.cleanup() };
}
