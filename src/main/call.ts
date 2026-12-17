import { relayCandidates, secureSdp, type CallCandidate, type CallDocument, type TurnCredential } from './call-codec.js';

/**
 * MSGR-15.9-DESKTOP: one independent 1:1 voice call at a time, main process only, a pure state machine over injected ports
 * (clock, timer, the sealed call-step send, TURN credentials, the private media host, chat eligibility). The renderer only
 * sees call-boundary.ts's state words; every signaling document leaves only through messages.ts callSignal (sealed per peer
 * device over the existing libsignal session, envelope type `call`, never the outbox) and arrives only after messages.ts's
 * authorize-before-decrypt (an accepted, unblocked direct chat). States (contracts/msgr-15-9-desktop.yaml):
 *   unlinked | idle | fetching-relay | relay-unavailable | requesting-mic | mic-denied | calling | ringing | connecting | in-call
 *   | signaling-reconnecting | ended(reason: hangup | timeout | peer-hangup | busy | unlinked | failed-signal | failed-media).
 * relay-unavailable (no TURN credential, or the relay produced no candidate) and mic-denied are explicit and RECOVERABLE: a
 * retry (Call again, or Accept again while the offer still rings) starts over. Media is ALWAYS relayed (iceTransportPolicy
 * relay; the desktop has no Always relay switch to turn off, so it is fail-closed on): this computer's own description must
 * carry relay candidates only, and every description, ours or the peer's, must negotiate DTLS-SRTP (call-codec.ts secureSdp),
 * else the call ends failed-media: there is no unencrypted fallback anywhere. Timer expiry (`timeout`) and an explicit stop
 * (`hangup` / `peer-hangup`) are distinct reasons; a stale timer of an earlier call is inert (generation). Nothing here logs
 * (no SDP, ICE candidate, name, ref or key ever reaches a console, the diagnostics log or a crash record).
 * MSGR-15.17-DESKTOP: an OUTGOING call (voice and video alike) asks its media host for the repeating ringback tone once the sealed
 * offer was accepted for sending (`calling`) and stops it before the peer's answer is applied (so before any call audio can
 * arrive); the host's destruction ends it on every other exit. `ringback` in the view is true only while the host ACKNOWLEDGED the
 * tone for the current `calling` generation (a request alone never claims playback), and nothing restarts it after `calling`.
 */
export const offerTimeoutMs = 60_000, connectTimeoutMs = 30_000, reconnectWindowMs = 15_000, staleOfferMs = 60_000;
/** The callIds already answered busy during THIS call (oldest forgotten first); cleared when the call ends. */
export const maxBusied = 32;
export const callStates = Object.freeze(['unlinked', 'idle', 'fetching-relay', 'relay-unavailable', 'requesting-mic', 'mic-denied', 'calling', 'ringing',
  'connecting', 'in-call', 'signaling-reconnecting', 'ended'] as const);
export const callEndReasons = Object.freeze(['hangup', 'timeout', 'peer-hangup', 'busy', 'unlinked', 'failed-signal', 'failed-media'] as const);
export type CallState = typeof callStates[number];
export type CallEndReason = typeof callEndReasons[number];
export type IceServer = Readonly<{ urls: readonly string[]; username: string; credential: string }>;
export type LegAnswer = Readonly<{ kind: 'sdp'; sdp: string } | { kind: 'denied' }>;
export type MediaState = 'connected' | 'disconnected' | 'failed';
/** The private media host of ONE call (call-media.ts over call-media-electron.ts): relay-only, DTLS-SRTP, Opus. */
export interface CallLeg {
  offer(iceServers: readonly IceServer[]): Promise<LegAnswer>;
  answer(iceServers: readonly IceServer[], sdp: string): Promise<LegAnswer>;
  accept(sdp: string): Promise<void>;
  candidates(list: readonly CallCandidate[]): Promise<void>;
  mute(on: boolean): Promise<void>;
  /** MSGR-15.17-DESKTOP: starts / stops the outgoing ringback tone; resolves once the host did, rejects when it refused. */
  ringback(on: boolean): Promise<void>;
  /** Synchronous: the host is gone (process destroyed) when it returns. */
  stop(): void;
}
export interface CallPorts {
  now(): number;
  timer(fn: () => void, ms: number): () => void;
  uuid(): string;
  linked(): boolean;
  /** A listed, accepted, unblocked DIRECT chat's peer by its opaque row ref, else null. */
  peer(rowRef: string): string | null;
  /** The opaque row ref of `aci`'s listed, accepted, unblocked direct chat, else null (re-checked before ringing and answering). */
  refOf(aci: string): string | null;
  send(aci: string, doc: CallDocument): Promise<boolean>;
  turn(): Promise<TurnCredential | null>;
  media(events: { state(s: MediaState): void }): CallLeg;
}
export type CallView = Readonly<{ state: CallState; reason: CallEndReason | ''; peerRef: string; incoming: boolean; muted: boolean; ringback: boolean; revision: number }>;
export interface Call {
  view(): CallView;
  /** `options.video` is the internal seam for MSGR-15.10's video placement (the call.place request stays {ref}); ringback never reads it. */
  place(rowRef: string, options?: { video?: boolean }): Promise<boolean>;
  accept(): Promise<boolean>;
  end(): boolean;
  mute(on: boolean): Promise<boolean>;
  received(aci: string, doc: CallDocument, sentAt: number): void;
  /** Unlink / revocation / idle expiry / wipe: the host destroyed synchronously, ended(unlinked), nothing sent. */
  unlinked(): void;
}

const live = new Set<CallState>(['fetching-relay', 'requesting-mic', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting']);
const retryable = new Set<CallState>(['relay-unavailable', 'mic-denied']);

export function createCall(ports: CallPorts): Call {
  let state: CallState = 'idle', reason: CallEndReason | '' = '', peerRef = '', aci = '', callId = '', incoming = false, video = false, muted = false, ringback = false, ringbackWanted = false;
  let revision = 0, generation = 0, offerSdp: string | null = null, leg: CallLeg | null = null, mediaUp = false;
  let cancelTimer: (() => void) | null = null, remote: CallCandidate[] = [], applying = false;
  const busied = new Set<string>();
  /** The peer's trickled candidates wait until the host holds both descriptions (connecting on), then go in arrival order. */
  const flush = async (g: number) => {
    if (applying) return;
    applying = true;
    try {
      while (remote.length > 0 && g === generation && leg && (state === 'connecting' || state === 'in-call' || state === 'signaling-reconnecting')) {
        const batch = remote.splice(0, 32);
        await leg.candidates(batch).catch(() => undefined);
      }
    } finally { applying = false; }
  };
  const set = (next: CallState, why: CallEndReason | '' = '') => {
    if (next === state && why === reason) return;
    state = next; reason = why; revision++;
  };
  const clearTimer = () => { cancelTimer?.(); cancelTimer = null; };
  const arm = (ms: number, fire: () => void) => { clearTimer(); const g = generation; cancelTimer = ports.timer(() => { if (g === generation) fire(); }, ms); };
  const dropLeg = () => { const l = leg; leg = null; mediaUp = false; try { l?.stop(); } catch { /* the host is gone either way */ } };
  const step = (doc: Omit<CallDocument, 'callId' | 'video'>, to = aci, id = callId) =>
    ports.send(to, { callId: id, video, ...doc } as CallDocument).catch(() => false);
  /** Asked only right after `calling` was entered; the flag follows the host's acknowledgement, never the request. A refusal changes nothing. */
  const startRingback = (g: number) => {
    const l = leg;
    if (!l) return;
    ringbackWanted = true;
    let asked: Promise<void>;
    try { asked = l.ringback(true); } catch { return; }
    asked.then(() => {
      if (g === generation && leg === l && state === 'calling' && ringbackWanted && !ringback) { ringback = true; revision++; }
    }, () => undefined);
  };
  /** Latched off first, so a late acknowledgement can never claim playback; the off command is best effort (a destroyed host is silent). */
  const stopRingback = () => {
    ringbackWanted = false;
    if (ringback) { ringback = false; revision++; }
    try { void leg?.ringback(false).catch(() => undefined); } catch { /* the host is gone either way */ }
  };
  const finish = (why: CallEndReason, notify: false | 'hangup' | 'timeout' = false) => {
    if (notify && aci && callId) void step(notify === 'timeout' ? { type: 'hangup', reason: 'timeout' } : { type: 'hangup' });
    generation++; clearTimer(); dropLeg(); offerSdp = null; muted = false; remote = []; busied.clear(); ringbackWanted = false; ringback = false;
    set('ended', why);
  };
  const iceServers = (t: TurnCredential): IceServer[] => [{ urls: t.uris, username: t.username, credential: t.password }];
  const legEvents = (g: number) => ({ state: (s: MediaState) => {
    if (g !== generation || !leg) return;
    if (s === 'failed') { finish('failed-media', 'hangup'); return; }
    mediaUp = s === 'connected';
    settle();
  } });
  /** connecting / in-call / signaling-reconnecting from the media link: up = in-call; lost mid-call = reconnecting (bounded). */
  const settle = () => {
    if (state !== 'connecting' && state !== 'in-call' && state !== 'signaling-reconnecting') return;
    if (mediaUp) { if (state !== 'in-call') { clearTimer(); set('in-call'); } return; }
    if (state === 'in-call') { set('signaling-reconnecting'); arm(reconnectWindowMs, () => finish('timeout', 'timeout')); }
  };
  /** TURN credentials, then the host's description; null (with the recoverable state set) when it cannot go on. */
  async function describe(g: number, remote: string | null): Promise<string | null> {
    set('fetching-relay');
    const turn = await ports.turn().catch(() => null);
    if (g !== generation) return null;
    if (!turn) { set('relay-unavailable'); return null; }
    set('requesting-mic');
    dropLeg();
    leg = ports.media(legEvents(g));
    let answer: LegAnswer;
    try { answer = remote === null ? await leg.offer(iceServers(turn)) : await leg.answer(iceServers(turn), remote); } catch {
      if (g === generation) finish('failed-media', remote ? 'hangup' : false);
      return null;
    }
    if (g !== generation) return null;
    if (answer.kind === 'denied') { dropLeg(); set('mic-denied'); return null; }
    if (!secureSdp(answer.sdp, true)) { finish('failed-media', remote ? 'hangup' : false); return null; }
    if (relayCandidates(answer.sdp) === 0) { dropLeg(); set('relay-unavailable'); return null; }
    return answer.sdp;
  }
  const idleLike = () => state === 'idle' || state === 'ended' || state === 'unlinked';

  return Object.freeze({
    view: (): CallView => Object.freeze({ state: state === 'idle' && !ports.linked() ? 'unlinked' : state, reason, peerRef, incoming, muted, ringback, revision }),
    async place(rowRef: string, options?: { video?: boolean }): Promise<boolean> {
      if (!(idleLike() || (retryable.has(state) && !incoming)) || !ports.linked()) return false;
      const to = ports.peer(rowRef);
      if (!to) return false;
      generation++; clearTimer(); dropLeg();
      const g = generation;
      peerRef = rowRef; aci = to; callId = ports.uuid(); incoming = false; video = options?.video === true; muted = false; offerSdp = null; reason = ''; remote = [];
      ringbackWanted = false; ringback = false;
      const sdp = await describe(g, null);
      if (sdp === null || g !== generation) return false;
      if (!await step({ type: 'offer', sdp })) { if (g === generation) finish('failed-signal'); return false; }
      if (g !== generation) return false;
      set('calling');
      arm(offerTimeoutMs, () => finish('timeout', 'timeout'));
      startRingback(g);
      return true;
    },
    async accept(): Promise<boolean> {
      if (!incoming || !(state === 'ringing' || retryable.has(state)) || offerSdp === null) return false;
      if (ports.refOf(aci) !== peerRef) { finish('failed-signal', 'hangup'); return false; }
      if (!secureSdp(offerSdp, false)) { finish('failed-media', 'hangup'); return false; } // never answered: no DTLS-SRTP, no call
      const g = generation, offer = offerSdp;
      const sdp = await describe(g, offer);
      if (sdp === null || g !== generation) return false;
      if (!await step({ type: 'answer', sdp })) { if (g === generation) finish('failed-signal'); return false; }
      if (g !== generation) return false;
      offerSdp = null; set('connecting');
      arm(connectTimeoutMs, () => finish('timeout', 'timeout'));
      settle(); void flush(g);
      return true;
    },
    end(): boolean {
      if (live.has(state) || retryable.has(state)) { finish('hangup', 'hangup'); return true; }
      if (state === 'ended') { set('idle'); peerRef = ''; return true; }
      return false;
    },
    async mute(on: boolean): Promise<boolean> {
      if (!leg || !(state === 'connecting' || state === 'in-call' || state === 'signaling-reconnecting')) return false;
      try { await leg.mute(on); } catch { return false; }
      if (muted !== on) { muted = on; revision++; }
      return true;
    },
    received(from: string, doc: CallDocument, sentAt: number): void {
      if (doc.type === 'offer') {
        if (doc.callId === callId && from === aci) return; // a replayed copy of the ringing offer
        // A stale (or future-dated) offer is a missed call, never media (nor a busy send): bounded both ways.
        if (Math.abs(ports.now() - sentAt) > staleOfferMs || !ports.linked()) return;
        if (!idleLike()) {
          if (busied.has(doc.callId)) return;
          if (busied.size >= maxBusied) busied.delete(busied.values().next().value as string);
          busied.add(doc.callId); void step({ type: 'busy' }, from, doc.callId);
          return;
        }
        const ref = ports.refOf(from);
        if (!ref) return;
        generation++; clearTimer(); dropLeg();
        peerRef = ref; aci = from; callId = doc.callId; incoming = true; video = doc.video; muted = false; offerSdp = doc.sdp ?? null; reason = ''; remote = [];
        set('ringing');
        arm(offerTimeoutMs, () => finish('timeout'));
        return;
      }
      if (doc.callId !== callId || from !== aci || idleLike()) return;
      if (doc.type === 'hangup') { finish('peer-hangup'); return; }
      if (doc.type === 'busy') { if (state === 'calling') finish('busy'); return; }
      if (doc.type === 'ice') { if (remote.length < 4 * 32) remote.push(...(doc.candidates ?? [])); void flush(generation); return; }
      if (doc.type === 'answer' && state === 'calling' && leg) {
        if (!secureSdp(doc.sdp, false)) { finish('failed-media', 'hangup'); return; }
        const g = generation;
        stopRingback(); // queued ahead of accept on the host's in-order channel: no call audio can arrive while the tone plays
        set('connecting');
        arm(connectTimeoutMs, () => finish('timeout', 'timeout'));
        void leg.accept(doc.sdp as string).then(() => { settle(); void flush(g); }, () => { if (g === generation) finish('failed-media', 'hangup'); });
      }
    },
    unlinked(): void { if (live.has(state) || retryable.has(state)) finish('unlinked'); },
  });
}
