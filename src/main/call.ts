import { isGuid } from './delivery-codec.js';
import { relayConfiguration, relayOnly, relayOnlySdp, type CallDocument, type CallEndReason, type IceCandidate, type TurnAnswer } from './call-codec.js';
import type { ConnectionState, MediaPort, MediaResult } from './call-media.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The 1:1 voice call session (MSGR-15.9-DESKTOP), main process only. It places and ends a call (and accepts one, for the
 * controlled-peer proofs; the incoming-call UX is MSGR-15.13-DESKTOP) through injected ports: the linked-device context,
 * GET /v1/calling/turn, the sealed signaling sender (call-ports.ts over call-native.ts), the media bridge and a timer.
 * Every state is explicit and every failure is recoverable (a later place()/accept() starts over); nothing ever falls
 * back to an unrelayed or unencrypted path:
 *   - mic-denied: the microphone was refused; no relay is fetched and no offer is signaled;
 *   - relay-unavailable: TURN answered 503 (reason `unavailable`) or failed (`network`); no media peer is ever built;
 *   - signaling-reconnecting: the authenticated socket dropped while a call was live; media keeps its relay path and the
 *     state returns once the watcher's reconnect lands (no second socket, no re-offer);
 *   - ended: hangup (explicit end(): ONE hangup document, then every track stops), timeout (the 60 s offer/ring timer
 *     expired: the caller's single hangup says `timeout`, MSGR-8.2-ANDROID's vector), peer-hangup, busy, unlinked (the
 *     shared wipe: tracks stop, timers cancel, nothing is sent), failed-signal (a send failed or an envelope from the peer
 *     would not decrypt), failed-media (the relayed media peer failed).
 * Only relay candidates are signaled or applied (relayOnly / relayOnlySdp), in both directions.
 */
/** Every state status() reports; `unlinked` is the idle view while this computer is not linked (calls unavailable). */
export const callStates = Object.freeze(['unlinked', 'idle', 'requesting-mic', 'mic-denied', 'fetching-relay', 'relay-unavailable', 'calling', 'ringing',
  'connecting', 'in-call', 'signaling-reconnecting', 'ended'] as const);
export type CallState = (typeof callStates)[number];
export const endedReasons = Object.freeze(['hangup', 'timeout', 'peer-hangup', 'busy', 'unlinked', 'failed-signal', 'failed-media'] as const);
/** msgr-android CallStateMachine's ring timeout: an unanswered offer (or an unaccepted ring) ends after 60 s. */
export const offerTimeoutMs = 60000;
export type CallStatus = Readonly<{ state: CallState; reason: string; peer: string }>;
export interface CallPorts {
  context(): LinkedDeviceContext;
  turn(auth: DeviceAuth): Promise<TurnAnswer>;
  /** Seals and sends one call document to every device of `peerAci`; `sent` only when the server accepted it. */
  signal(peerAci: string, doc: CallDocument): Promise<'sent' | 'failed'>;
  media: MediaPort;
  timer(fn: () => void, ms: number): () => void;
  newCallId(): string;
}
export interface CallSession {
  place(peerAci: string): Promise<CallStatus>;
  accept(): Promise<CallStatus>;
  end(): Promise<CallStatus>;
  /** One decrypted call document from `sourceAci` (null: an envelope from it that would not decrypt). */
  receive(sourceAci: string, sourceDeviceId: number, doc: CallDocument | null): Promise<void>;
  /** The delivery socket's state (the call signaling channel inbound). */
  connection(online: boolean): void;
  /** The shared unlink/idle wipe and quit: stop tracks and timers, send nothing, for good. */
  stop(): void;
  status(): CallStatus;
  settled(): Promise<void>;
}
type Call = { id: string; peer: string; role: 'caller' | 'callee'; remoteSdp: string; buffered: IceCandidate[]; signaled: boolean; remoteApplied: boolean;
  /** The media peer reported `connected` (it may land before the answer finished signaling). */
  mediaUp: boolean };
const live: ReadonlySet<CallState> = new Set(['requesting-mic', 'fetching-relay', 'calling', 'ringing', 'connecting', 'in-call']);

export function createCallSession(ports: CallPorts): CallSession {
  let base: CallState = 'idle', reason = '', call: Call | null = null, attempt = 0, stopped = false, online = true;
  let cancelTimer: (() => void) | null = null;
  const inFlight = new Set<Promise<unknown>>();
  const track = <T>(work: Promise<T>): Promise<T> => { inFlight.add(work); void work.finally(() => inFlight.delete(work)).catch(() => undefined); return work; };
  const status = (): CallStatus => {
    if (base === 'idle' && !linked()) return Object.freeze({ state: 'unlinked', reason: '', peer: '' });
    return Object.freeze({ state: !online && live.has(base) && base !== 'requesting-mic' && base !== 'fetching-relay' ? 'signaling-reconnecting' : base,
      reason, peer: call?.peer ?? '' });
  };
  const set = (state: CallState, why = '') => { base = state; reason = why; };
  const disarm = () => { cancelTimer?.(); cancelTimer = null; };
  const linked = () => { const c = ports.context(); return c.state === 'ready-for-initial-sync' ? c : null; };
  const send = async (doc: Omit<CallDocument, 'v' | 'kind' | 'video'>): Promise<boolean> => {
    if (stopped || !call) return false;
    try { return (await ports.signal(call.peer, { v: 1, kind: 'call', video: false, ...doc })) === 'sent'; } catch { return false; }
  };
  const finish = (why: (typeof endedReasons)[number]) => { attempt++; disarm(); ports.media.stop(); set('ended', why); };
  /** Ends the live call with the peer told (once), unless nothing was ever signaled. */
  const hangUp = async (why: (typeof endedReasons)[number], wire: CallEndReason) => {
    const c = call, told = c?.signaled === true;
    finish(why);
    if (told && c) await send({ callId: c.id, type: 'hangup', reason: wire });
  };
  const stale = (a: number) => stopped || a !== attempt;
  const capture = async (a: number): Promise<boolean> => {
    set('requesting-mic');
    const grant = await ports.media.capture().catch(() => 'denied' as const);
    if (stale(a)) return false;
    if (grant !== 'granted') { ports.media.stop(); set('mic-denied', 'denied'); return false; }
    return true;
  };
  const relay = async (a: number) => {
    const ctx = linked();
    set('fetching-relay');
    const answer: TurnAnswer = ctx ? await ports.turn(ctx.deviceAuth()).catch((): TurnAnswer => ({ kind: 'failed' })) : { kind: 'failed' };
    if (stale(a)) return null;
    if (answer.kind !== 'ok') { ports.media.stop(); set('relay-unavailable', answer.kind === 'unavailable' ? 'unavailable' : 'network'); return null; }
    return relayConfiguration(answer.credential);
  };
  const media = async (a: number, work: () => Promise<MediaResult>): Promise<MediaResult | null> => {
    try { const r = await work(); return stale(a) ? null : r; } catch { if (!stale(a)) await hangUp('failed-media', 'failed'); return null; }
  };
  const signalLocal = async (a: number, c: Call, type: 'offer' | 'answer', local: MediaResult): Promise<boolean> => {
    if (!(await send({ callId: c.id, type, sdp: relayOnlySdp(local.sdp) }))) { if (!stale(a)) finish('failed-signal'); return false; }
    c.signaled = true;
    const candidates = relayOnly(local.candidates);
    if (candidates.length > 0 && !(await send({ callId: c.id, type: 'ice', candidates }))) { if (!stale(a)) await hangUp('failed-signal', 'failed'); return false; }
    return !stale(a);
  };
  const applyRemote = async (c: Call, sdp: string | null, candidates: readonly IceCandidate[]) => {
    try { await ports.media.remote(sdp === null ? null : relayOnlySdp(sdp), relayOnly(candidates)); } catch { if (call === c && base !== 'ended') await hangUp('failed-media', 'failed'); }
  };
  const armTimeout = (c: Call) => {
    disarm();
    cancelTimer = ports.timer(() => {
      cancelTimer = null;
      if (call !== c || (base !== 'calling' && base !== 'ringing')) return;
      void track(c.role === 'caller' ? hangUp('timeout', 'timeout') : Promise.resolve(finish('timeout')));
    }, offerTimeoutMs);
  };
  /** connecting, or straight to in-call when the relayed media already reported connected. */
  const connecting = (c: Call) => { disarm(); set(c.mediaUp ? 'in-call' : 'connecting'); };
  ports.media.onConnection((state: ConnectionState) => {
    const c = call;
    if (!c || base === 'ended') return;
    if (state === 'connected') { c.mediaUp = true; if (base === 'connecting') set('in-call'); return; }
    if (live.has(base)) void track(hangUp('failed-media', 'failed'));
  });
  const restartable = () => base === 'idle' || base === 'ended' || ((base === 'mic-denied' || base === 'relay-unavailable') && call?.role === 'caller');

  const session: CallSession = Object.freeze({
    place: (peerAci: string) => track((async () => {
      const ctx = linked();
      if (stopped || !ctx || !isGuid(peerAci) || peerAci.toLowerCase() === ctx.aci.toLowerCase() || !restartable()) return status();
      const a = ++attempt;
      const c: Call = { id: ports.newCallId(), peer: peerAci.toLowerCase(), role: 'caller', remoteSdp: '', buffered: [], signaled: false, remoteApplied: false, mediaUp: false };
      call = c;
      if (!(await capture(a))) return status();
      const config = await relay(a);
      if (!config) return status();
      const local = await media(a, () => ports.media.offer(config));
      if (!local || !(await signalLocal(a, c, 'offer', local))) return status();
      set('calling'); armTimeout(c);
      return status();
    })()),
    accept: () => track((async () => {
      const c = call;
      if (stopped || !c || c.role !== 'callee' || !(base === 'ringing' || base === 'mic-denied' || base === 'relay-unavailable')) return status();
      const a = ++attempt;
      disarm();
      if (!(await capture(a))) return status();
      const config = await relay(a);
      if (!config) return status();
      const local = await media(a, () => ports.media.answer(config, relayOnlySdp(c.remoteSdp)));
      if (!local || !(await signalLocal(a, c, 'answer', local))) return status();
      connecting(c);
      c.remoteApplied = true;
      if (c.buffered.length > 0) await applyRemote(c, null, c.buffered.splice(0));
      return status();
    })()),
    end: () => track((async () => {
      const c = call;
      if (!c || base === 'idle' || base === 'ended') return status();
      if (c.role === 'callee' && (base === 'ringing' || base === 'mic-denied' || base === 'relay-unavailable')) {
        finish('hangup'); await send({ callId: c.id, type: 'hangup', reason: 'declined' }); return status();
      }
      await hangUp('hangup', 'normal');
      return status();
    })()),
    receive: (sourceAci: string, _sourceDeviceId: number, doc: CallDocument | null) => track((async () => {
      const ctx = linked();
      if (stopped || !ctx || !isGuid(sourceAci) || sourceAci.toLowerCase() === ctx.aci.toLowerCase()) return;
      const source = sourceAci.toLowerCase(), c = call, mine = c !== null && c.peer === source && base !== 'ended';
      if (doc === null) { if (mine && c) { finish('failed-signal'); } return; }
      if (doc.type === 'offer') {
        if (mine && c?.id === doc.callId) return;
        if (c && base !== 'ended' && base !== 'idle' && !(c.role === 'caller' && (base === 'mic-denied' || base === 'relay-unavailable'))) {
          await ports.signal(source, { v: 1, kind: 'call', callId: doc.callId, type: 'busy', video: false }).catch(() => 'failed'); return;
        }
        attempt++;
        const incoming: Call = { id: doc.callId, peer: source, role: 'callee', remoteSdp: doc.sdp ?? '', buffered: [], signaled: true, remoteApplied: false, mediaUp: false };
        call = incoming; set('ringing'); armTimeout(incoming);
        return;
      }
      if (!mine || !c || c.id !== doc.callId) return;
      if (doc.type === 'answer' && c.role === 'caller' && base === 'calling') {
        connecting(c); c.remoteApplied = true;
        await applyRemote(c, doc.sdp ?? '', c.buffered.splice(0));
      } else if (doc.type === 'ice') {
        const candidates = relayOnly(doc.candidates ?? []);
        if (!c.remoteApplied) c.buffered.push(...candidates); else if (candidates.length > 0) await applyRemote(c, null, candidates);
      } else if (doc.type === 'hangup' || doc.type === 'busy') finish(doc.type === 'busy' ? 'busy' : 'peer-hangup');
    })()),
    connection: (up: boolean) => { online = up; },
    stop: () => { if (stopped) return; stopped = true; attempt++; disarm(); ports.media.stop(); set('ended', 'unlinked'); },
    status,
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
  });
  return session;
}
