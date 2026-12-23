import { relayCandidates, secureSdp, type CallCandidate, type CallDocument, type TurnCredential } from './call-codec.js';
import type { shareStates } from './call-security.js';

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
 * MSGR-15.10-DESKTOP: the same call may carry VIDEO (contracts/msgr-15-10-desktop.yaml). `video` rides EVERY step (MSGR-8.4-IOS: the
 * wire has no field for the camera being on or off, so the camera toggle is local); the description carries an m=video line under
 * the same secureSdp / relay-only rule; the camera is per call and per leg: `camera` is off | on | denied | unavailable | protected,
 * a camera that cannot start NEVER ends the call (voice goes on) and a failed switch keeps the old camera. A microphone resolved
 * OFF by the MSGR-15.14 choice (nothing was ever chosen) is the recoverable `mic-off`, distinct from `mic-denied`; nothing is sent.
 * MSGR-15.17-DESKTOP: an OUTGOING call (voice and video alike) asks its media host for the repeating ringback tone once the sealed
 * offer was accepted for sending (`calling`) and stops it before the peer's answer is applied (so before any call audio can
 * arrive); the host's destruction ends it on every other exit. `ringback` in the view is true only while the host ACKNOWLEDGED the
 * tone for the current `calling` generation (a request alone never claims playback), and nothing restarts it after `calling`.
 * MSGR-15.13-DESKTOP: the optional `ring` port hears ONLY the transitions of an incoming call: a RingEvent (token = the call's generation)
 * on entering `ringing`, null on the first exit from it (accept, decline, timeout, peer hang-up, unlink, failure); a throwing port never
 * changes the call. The token never leaves the main process (CallView and call.status are unchanged): acceptRing / declineRing act only
 * for the CURRENT ringing token (a stale notification action is inert) and delegate to accept() / end(), so the refOf re-check and the
 * secureSdp gate stay the only gates and a decline still sends exactly one hangup (call-ring.ts owns the OS notification).
 * MSGR-15.15-DESKTOP: the optional `history` port hears ONE CallRecord per callId at that call's terminal transition (finish(), or a stale offer
 * of a listed peer: a missed call that never rang); the outcome mirrors msgr-ios CallHistoryRecorder (completed when media connected; else an
 * outgoing call is unanswered, busy or failed, an incoming one failed once accepted, declined when THIS side ended it while ringing, missed when
 * the ring timer fired or the peer hung up). unlinked records nothing (the store is being wiped); a throw is swallowed. The optional `seen`
 * port names a callId that already has an entry or tombstone: such an offer is dropped (no ring, no busy, no second record).
 * MSGR-15.11-DESKTOP: the call lives in its own OS window (call-window.ts): subscribe(fn) lets that controller follow every revision move
 * and protectCamera() is the call window's hide / minimize / lock hook. No state word and no wire step was added: the window is a view
 * of this one state machine, never a second owner of call state (contracts/msgr-15-11-desktop.yaml).
 */
export const offerTimeoutMs = 60_000, connectTimeoutMs = 30_000, reconnectWindowMs = 15_000, staleOfferMs = 60_000;
/** The callIds already answered busy during THIS call (oldest forgotten first); cleared when the call ends. */
export const maxBusied = 32;
export const callStates = Object.freeze(['unlinked', 'idle', 'fetching-relay', 'relay-unavailable', 'requesting-mic', 'mic-denied', 'mic-off', 'calling', 'ringing',
  'connecting', 'in-call', 'signaling-reconnecting', 'ended'] as const);
/** The camera of a video call as the card shows it (a voice call stays `off`). */
export const cameraStates = Object.freeze(['off', 'on', 'denied', 'unavailable', 'protected'] as const);
export type CameraState = typeof cameraStates[number];
/** What a camera command came to: `refused` (null) = nothing was tried (unknown ref, no camera chosen). */
export type CameraOutcome = Readonly<{ state: 'on' | 'off' | 'denied' | 'unavailable' | 'protected'; ref: string }> | null;
export type VideoArea = Readonly<{ x: number; y: number; width: number; height: number }>;
export const callEndReasons = Object.freeze(['hangup', 'timeout', 'peer-hangup', 'busy', 'unlinked', 'failed-signal', 'failed-media'] as const);
export type CallState = typeof callStates[number];
export type CallEndReason = typeof callEndReasons[number];
export type IceServer = Readonly<{ urls: readonly string[]; username: string; credential: string }>;
export type LegAnswer = Readonly<{ kind: 'sdp'; sdp: string } | { kind: 'denied' } | { kind: 'off' }>;
export type MediaState = 'connected' | 'disconnected' | 'failed';
/** MSGR-15.12-DESKTOP: the screen share of a video call as the card shows it (call-security.ts shareStates, the one closed list). */
export type ShareWord = (typeof shareStates)[number];
/** What a share start came to: the closed word and, only for `on`, the chosen source's bounded label (the picker's own words). */
export type ShareLegOutcome = Readonly<{ state: 'on' | 'denied' | 'unavailable' | 'locked' | 'withheld'; label: string }>;
/** What a leg tells the call between requests (MSGR-15.10-DESKTOP: the camera and the peer's video are unsolicited; MSGR-15.12: the share ending is too). */
export type LegEvents = { state(s: MediaState): void; camera?(s: CameraState, ref: string): void; remoteVideo?(on: boolean): void; share?(s: ShareWord, label: string): void };
/** The private media host of ONE call (call-media.ts over call-media-electron.ts): relay-only, DTLS-SRTP, Opus (+ video). */
export interface CallLeg {
  offer(iceServers: readonly IceServer[]): Promise<LegAnswer>;
  answer(iceServers: readonly IceServer[], sdp: string): Promise<LegAnswer>;
  accept(sdp: string): Promise<void>;
  candidates(list: readonly CallCandidate[]): Promise<void>;
  mute(on: boolean): Promise<void>;
  /** MSGR-15.10-DESKTOP, video calls only: camera on / off, or (`ref`) a switch to the listed camera; null = refused, nothing tried. */
  camera?(on: boolean, ref?: string): Promise<CameraOutcome>;
  /** MSGR-15.10-DESKTOP, synchronous: the camera stops now (hide / minimize / lock), the microphone goes on. */
  protectCamera?(): void;
  /** MSGR-15.10-DESKTOP: the region of the workspace window the video shows in (a reported rectangle, never a path or a frame). */
  videoArea?(area: VideoArea): void;
  /** MSGR-15.12-DESKTOP, video calls only: share the listed source `ref` (resolved in main); the answer is a closed word and the source's label. */
  share?(ref: string): Promise<ShareLegOutcome>;
  /** MSGR-15.12-DESKTOP, synchronous: the share track stops, the listing is released and the call hears `why` (off = an explicit Stop or Cancel). */
  shareStop?(why: 'off' | 'locked' | 'withheld' | 'gone'): void;
  /** MSGR-15.17-DESKTOP: starts / stops the outgoing ringback tone; resolves once the host did, rejects when it refused. */
  ringback(on: boolean): Promise<void>;
  /** Synchronous: the host is gone (process destroyed) when it returns. */
  stop(): void;
}
/** MSGR-15.13-DESKTOP: an incoming call began ringing. `token` is the call's generation: it names THIS ring for acceptRing / declineRing. */
export type RingEvent = Readonly<{ token: number; peerRef: string; video: boolean }>;
export const callOutcomes = Object.freeze(['completed', 'declined', 'missed', 'unanswered', 'busy', 'failed'] as const);
export type CallOutcome = typeof callOutcomes[number];
/** MSGR-15.15-DESKTOP: what the history port hears (main process only): the peer's aci is never shown to the renderer. */
export type CallRecord = Readonly<{ callId: string; peerAci: string; direction: 'incoming' | 'outgoing'; video: boolean; startedAt: number;
  connectedAt: number | null; endedAt: number | null; outcome: CallOutcome }>;
export interface CallPorts {
  /** MSGR-15.15-DESKTOP: ONE record per callId at its terminal transition (never for an unlink). Optional; a throw is swallowed. */
  history?(event: CallRecord): void;
  /** MSGR-15.15-DESKTOP: true for a callId that already has a history entry or tombstone (absent port: every callId is unseen). */
  seen?(callId: string): boolean;
  /** MSGR-15.13-DESKTOP: a RingEvent on entering `ringing`, null on the first exit from it. Optional; a throw is swallowed. */
  ring?(event: RingEvent | null): void;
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
  /** `video`: this call carries video (the host adds an m=video line and may start a camera). */
  media(events: LegEvents, video?: boolean): CallLeg;
}
export type CallView = Readonly<{ state: CallState; reason: CallEndReason | ''; peerRef: string; incoming: boolean; muted: boolean; ringback: boolean; revision: number;
  video: boolean; camera: CameraState; remoteVideo: boolean; cameraRef: string; share: ShareWord; shareLabel: string }>;
export interface Call {
  view(): CallView;
  /** `options.video` places a video call (MSGR-15.10: call-boundary.ts passes call.place's `video`); ringback never reads it. */
  place(rowRef: string, options?: { video?: boolean }): Promise<boolean>;
  accept(): Promise<boolean>;
  end(): boolean;
  /** MSGR-15.13-DESKTOP: accept() only while `token` is the current ringing incoming call; anything else is false and changes nothing. */
  acceptRing(token: number): Promise<boolean>;
  /** MSGR-15.13-DESKTOP: end() (ONE hangup) only while `token` is the current ringing incoming call; anything else is false. */
  declineRing(token: number): boolean;
  mute(on: boolean): Promise<boolean>;
  /** MSGR-15.10-DESKTOP: this call's camera on / off (video calls, while connecting / in-call / reconnecting); true = answered, see view().camera. */
  camera(on: boolean): Promise<boolean>;
  /** MSGR-15.10-DESKTOP: switch THIS call's camera to a listed one; true only when it is on now. The stored choice never changes. */
  switchCamera(ref: string): Promise<boolean>;
  /** MSGR-15.10-DESKTOP: where the workspace shows the video (ignored for a voice call). */
  videoArea(area: VideoArea): boolean;
  /** MSGR-15.12-DESKTOP: share the source `ref` of the listing the user just chose from (video calls, in media); true only when the share is on. */
  share(ref: string): Promise<boolean>;
  /** MSGR-15.12-DESKTOP: an explicit Stop sharing, or Cancel of the picker: the share (or the pending listing) ends, `off`. True when a call leg took it. */
  shareStop(): boolean;
  /** MSGR-15.12-DESKTOP, synchronous: a lock or the MSGR-12.2 policy ends the share now (`locked` / `withheld`); nothing changes when no share was running. */
  protectShare(why: 'locked' | 'withheld'): void;
  received(aci: string, doc: CallDocument, sentAt: number): void;
  /** Unlink / revocation / idle expiry / wipe: the host destroyed synchronously, ended(unlinked), nothing sent. */
  unlinked(): void;
  /** MSGR-15.11-DESKTOP: `fn` runs synchronously after every revision move (never with an argument); returns the unsubscribe. */
  subscribe(fn: () => void): () => void;
  /** MSGR-15.11-DESKTOP: the call window was hidden / minimized / locked: THIS call's camera stops now, the call and the microphone go on. */
  protectCamera(): void;
}

const live = new Set<CallState>(['fetching-relay', 'requesting-mic', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting']);
const retryable = new Set<CallState>(['relay-unavailable', 'mic-denied', 'mic-off']);
const inMedia = new Set<CallState>(['connecting', 'in-call', 'signaling-reconnecting']);

export function createCall(ports: CallPorts): Call {
  let state: CallState = 'idle', reason: CallEndReason | '' = '', peerRef = '', aci = '', callId = '', incoming = false, video = false, muted = false, ringback = false, ringbackWanted = false;
  let camera: CameraState = 'off', remoteVideo = false, cameraRef = '';
  let share: ShareWord = 'off', shareLabel = '', shareSeq = 0; // MSGR-15.12-DESKTOP: shareSeq moves on every share end / event: a start that one overtook reports nothing
  let recordable = false, accepted = false, connectedAt: number | null = null, startedAt = 0; // MSGR-15.15-DESKTOP: the history record of the current call
  let revision = 0, generation = 0, offerSdp: string | null = null, leg: CallLeg | null = null, mediaUp = false;
  let cancelTimer: (() => void) | null = null, remote: CallCandidate[] = [], applying = false;
  const busied = new Set<string>(), watchers = new Set<() => void>();
  /** Every revision move: MSGR-15.11-DESKTOP, the call window controller follows the one view (synchronously, a throwing watcher changes nothing). */
  const bump = () => { revision++; for (const fn of [...watchers]) { try { fn(); } catch { /* a watcher never breaks the call */ } } };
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
  const ring = (event: RingEvent | null) => { try { ports.ring?.(event); } catch { /* a ring port never changes the call */ } };
  const set = (next: CallState, why: CallEndReason | '' = '') => {
    if (next === state && why === reason) return;
    const was = state;
    state = next; reason = why; bump();
    if (next === 'ringing' && was !== 'ringing') ring(Object.freeze({ token: generation, peerRef, video }));
    else if (was === 'ringing' && next !== 'ringing') ring(null);
  };
  const clearTimer = () => { cancelTimer?.(); cancelTimer = null; };
  const arm = (ms: number, fire: () => void) => { clearTimer(); const g = generation; cancelTimer = ports.timer(() => { if (g === generation) fire(); }, ms); };
  const dropLeg = () => { const l = leg; leg = null; mediaUp = false; try { l?.stop(); } catch { /* the host is gone either way */ } };
  /** `video` rides EVERY step of a call (MSGR-8.4-IOS); a busy answer to ANOTHER call carries that call's own flag. */
  const step = (doc: Omit<CallDocument, 'callId' | 'video'>, to = aci, id = callId, withVideo = video) =>
    ports.send(to, { callId: id, video: withVideo, ...doc } as CallDocument).catch(() => false);
  /** Asked only right after `calling` was entered; the flag follows the host's acknowledgement, never the request. A refusal changes nothing. */
  const startRingback = (g: number) => {
    const l = leg;
    if (!l) return;
    ringbackWanted = true;
    let asked: Promise<void>;
    try { asked = l.ringback(true); } catch { return; }
    asked.then(() => {
      if (g === generation && leg === l && state === 'calling' && ringbackWanted && !ringback) { ringback = true; bump(); }
    }, () => undefined);
  };
  /** Latched off first, so a late acknowledgement can never claim playback; the off command is best effort (a destroyed host is silent). */
  const stopRingback = () => {
    ringbackWanted = false;
    if (ringback) { ringback = false; bump(); }
    try { void leg?.ringback(false).catch(() => undefined); } catch { /* the host is gone either way */ }
  };
  const emit = (event: CallRecord) => { try { ports.history?.(event); } catch { /* a history port never changes the call */ } };
  /** Exactly once per call, before the state clears; an unlink writes nothing (the store is being wiped). */
  const record = (why: CallEndReason) => {
    const was = recordable; recordable = false;
    if (!was || why === 'unlinked' || !aci || !callId) return;
    let outcome: CallOutcome;
    if (why === 'busy') outcome = 'busy';
    else if (why === 'failed-signal' || why === 'failed-media') outcome = 'failed';
    else if (connectedAt !== null) outcome = 'completed';
    else if (!incoming) outcome = 'unanswered';
    else outcome = accepted ? 'failed' : why === 'hangup' ? 'declined' : 'missed';
    emit(Object.freeze({ callId, peerAci: aci, direction: incoming ? 'incoming' : 'outgoing', video, startedAt, connectedAt, endedAt: ports.now(), outcome }));
  };
  const finish = (why: CallEndReason, notify: false | 'hangup' | 'timeout' = false) => {
    record(why);
    if (notify && aci && callId) void step(notify === 'timeout' ? { type: 'hangup', reason: 'timeout' } : { type: 'hangup' });
    generation++; clearTimer(); dropLeg(); offerSdp = null; muted = false; remote = []; busied.clear(); ringbackWanted = false; ringback = false;
    camera = 'off'; remoteVideo = false; cameraRef = ''; share = 'off'; shareLabel = ''; shareSeq++; // dropLeg() above released the share (leg.stop)
    set('ended', why);
  };
  const iceServers = (t: TurnCredential): IceServer[] => [{ urls: t.uris, username: t.username, credential: t.password }];
  /** The camera as the leg reports it; a change moves the revision once. A camera event never ends a call. */
  const setCamera = (next: CameraState, ref: string) => { if (next !== camera || ref !== cameraRef) { camera = next; cameraRef = next === 'on' ? ref : ''; bump(); } };
  /** The share as the leg reports it; a change moves the revision once. A share event never ends a call. */
  const setShare = (next: ShareWord, label: string) => { const l = next === 'on' ? label : ''; if (next !== share || l !== shareLabel) { share = next; shareLabel = l; bump(); } };
  const legEvents = (g: number): LegEvents => ({ state: (s: MediaState) => {
    if (g !== generation || !leg) return;
    if (s === 'failed') { finish('failed-media', 'hangup'); return; }
    mediaUp = s === 'connected';
    settle();
  }, camera: (s, ref) => { if (g === generation && leg && video) setCamera(s, ref); },
  remoteVideo: (on) => { if (g === generation && leg && video && on !== remoteVideo) { remoteVideo = on; bump(); } },
  share: (s, label) => { if (g === generation && leg && video) { shareSeq++; setShare(s, label); } } });
  /** A video call's camera starts on its own once the descriptions are exchanged; a refusal is the card's state, never the call's end. */
  const startCamera = (g: number) => {
    const l = leg;
    if (!video || !l?.camera) return;
    void l.camera(true).then((outcome) => { if (g === generation && leg === l && outcome) setCamera(outcome.state, outcome.ref); }, () => { if (g === generation && leg === l) setCamera('unavailable', ''); });
  };
  /** connecting / in-call / signaling-reconnecting from the media link: up = in-call; lost mid-call = reconnecting (bounded). */
  const settle = () => {
    if (state !== 'connecting' && state !== 'in-call' && state !== 'signaling-reconnecting') return;
    if (mediaUp) { if (state !== 'in-call') { clearTimer(); connectedAt ??= ports.now(); set('in-call'); } return; }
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
    leg = ports.media(legEvents(g), video);
    let answer: LegAnswer;
    try { answer = remote === null ? await leg.offer(iceServers(turn)) : await leg.answer(iceServers(turn), remote); } catch {
      if (g === generation) finish('failed-media', remote ? 'hangup' : false);
      return null;
    }
    if (g !== generation) return null;
    if (answer.kind === 'denied') { dropLeg(); set('mic-denied'); return null; }
    if (answer.kind === 'off') { dropLeg(); set('mic-off'); return null; } // MSGR-15.14: no microphone chosen: nothing opened, nothing sent
    if (!secureSdp(answer.sdp, true)) { finish('failed-media', remote ? 'hangup' : false); return null; }
    if (relayCandidates(answer.sdp) === 0) { dropLeg(); set('relay-unavailable'); return null; }
    return answer.sdp;
  }
  const idleLike = () => state === 'idle' || state === 'ended' || state === 'unlinked';

  const api: Call = Object.freeze({
    view:(): CallView => Object.freeze({ state: state === 'idle' && !ports.linked() ? 'unlinked' : state, reason, peerRef, incoming, muted, ringback, revision,
      video, camera, remoteVideo, cameraRef, share, shareLabel }),
    async place(rowRef: string, options?: { video?: boolean }): Promise<boolean> {
      if (!(idleLike() || (retryable.has(state) && !incoming)) || !ports.linked()) return false;
      const to = ports.peer(rowRef);
      if (!to) return false;
      generation++; clearTimer(); dropLeg();
      const g = generation;
      peerRef = rowRef; aci = to; callId = ports.uuid(); incoming = false; video = options?.video === true; muted = false; offerSdp = null; reason = ''; remote = [];
      ringbackWanted = false; ringback = false; camera = 'off'; remoteVideo = false; cameraRef = ''; share = 'off'; shareLabel = ''; shareSeq++;
      recordable = false; accepted = false; connectedAt = null;
      const sdp = await describe(g, null);
      if (sdp === null || g !== generation) return false;
      if (!await step({ type: 'offer', sdp })) { if (g === generation) finish('failed-signal'); return false; }
      if (g !== generation) return false;
      recordable = true; startedAt = ports.now(); // an outgoing call exists for the history once its offer was accepted for sending
      set('calling');
      arm(offerTimeoutMs, () => finish('timeout', 'timeout'));
      startRingback(g);
      startCamera(g);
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
      offerSdp = null; accepted = true; set('connecting');
      arm(connectTimeoutMs, () => finish('timeout', 'timeout'));
      settle(); void flush(g); startCamera(g);
      return true;
    },
    end(): boolean {
      if (live.has(state) || retryable.has(state)) { finish('hangup', 'hangup'); return true; }
      if (state === 'ended') { set('idle'); peerRef = ''; return true; }
      return false;
    },
    acceptRing: (token: number): Promise<boolean> => (token === generation && state === 'ringing' && incoming ? api.accept() : Promise.resolve(false)),
    declineRing: (token: number): boolean => (token === generation && state === 'ringing' && incoming ? api.end() : false),
    async mute(on: boolean): Promise<boolean> {
      if (!leg || !(state === 'connecting' || state === 'in-call' || state === 'signaling-reconnecting')) return false;
      try { await leg.mute(on); } catch { return false; }
      if (muted !== on) { muted = on; bump(); }
      return true;
    },
    async camera(on: boolean): Promise<boolean> {
      const l = leg, g = generation;
      if (!video || !l?.camera || !inMedia.has(state) || share === 'on') return false; // MSGR-15.12: the share owns the video sender while it runs
      let outcome: CameraOutcome;
      try { outcome = await l.camera(on === true); } catch { outcome = { state: 'unavailable', ref: '' }; }
      if (g !== generation || leg !== l) return false;
      if (outcome) setCamera(outcome.state, outcome.ref);
      return outcome !== null;
    },
    async switchCamera(ref: string): Promise<boolean> {
      const l = leg, g = generation;
      if (!video || !l?.camera || !inMedia.has(state) || typeof ref !== 'string' || share === 'on') return false;
      let outcome: CameraOutcome = null;
      try { outcome = await l.camera(true, ref); } catch { outcome = null; }
      if (g !== generation || leg !== l || !outcome || outcome.state !== 'on') return false; // a failed switch keeps the old camera and its state
      setCamera('on', outcome.ref);
      return true;
    },
    videoArea(area: VideoArea): boolean {
      if (!video || !leg?.videoArea || !inMedia.has(state)) return false;
      leg.videoArea(area);
      return true;
    },
    async share(ref: string): Promise<boolean> {
      const l = leg, g = generation;
      if (!video || !l?.share || !inMedia.has(state) || typeof ref !== 'string' || share === 'on') return false;
      const seq = ++shareSeq;
      let outcome: ShareLegOutcome;
      try { outcome = await l.share(ref); } catch { outcome = { state: 'unavailable', label: '' }; }
      if (g !== generation || leg !== l || seq !== shareSeq) return false; // the call ended, or a Stop / lock / `gone` overtook this start
      setShare(outcome.state, outcome.label);
      return outcome.state === 'on';
    },
    shareStop(): boolean {
      const l = leg;
      if (!video || !l?.shareStop) return false;
      shareSeq++;
      try { l.shareStop('off'); } catch { /* the host is gone either way */ }
      setShare('off', '');
      return true;
    },
    protectShare(why: 'locked' | 'withheld'): void {
      const l = leg;
      if (!video || !l?.shareStop) return;
      shareSeq++;
      try { l.shareStop(why); } catch { /* the host is gone either way */ }
    },
    received(from: string, doc: CallDocument, sentAt: number): void {
      if (doc.type === 'offer') {
        if (doc.callId === callId && from === aci) return; // a replayed copy of the ringing offer
        if (ports.seen?.(doc.callId) === true) return; // MSGR-15.15: a re-delivered offer of a call already recorded: no ring, no busy, no second entry
        if (!ports.linked()) return;
        // A stale (or future-dated) offer is a missed call, never media (nor a busy send): bounded both ways; ONE missed record for a listed peer.
        const now = ports.now();
        if (Math.abs(now - sentAt) > staleOfferMs) { // a future-dated one is recorded as now: the sender's clock never dates the row, activity, expiry or cap order ahead
          if (ports.refOf(from)) emit(Object.freeze({ callId: doc.callId, peerAci: from, direction: 'incoming', video: doc.video, startedAt: Math.min(sentAt, now), connectedAt: null, endedAt: null, outcome: 'missed' }));
          return;
        }
        if (!idleLike()) {
          if (busied.has(doc.callId)) return;
          if (busied.size >= maxBusied) busied.delete(busied.values().next().value as string);
          busied.add(doc.callId); void step({ type: 'busy' }, from, doc.callId, doc.video);
          return;
        }
        const ref = ports.refOf(from);
        if (!ref) return;
        generation++; clearTimer(); dropLeg();
        peerRef = ref; aci = from; callId = doc.callId; incoming = true; video = doc.video; muted = false; offerSdp = doc.sdp ?? null; reason = ''; remote = [];
        share = 'off'; shareLabel = ''; shareSeq++;
        recordable = true; accepted = false; connectedAt = null; startedAt = sentAt;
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
    subscribe(fn: () => void): () => void { watchers.add(fn); return () => { watchers.delete(fn); }; },
    protectCamera(): void { if (video && leg) { try { leg?.protectCamera?.(); } catch { /* the host is gone either way */ } } },
  });
  return api;
}
