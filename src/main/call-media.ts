import { maxCandidates, type CallCandidate } from './call-codec.js';
import type { CallLeg, IceServer, LegAnswer, MediaState } from './call.js';
// MSGR-15.10-DESKTOP: msgr-call-media/1 is widened IN PLACE (no new protocol name): offer / answer may carry `microphone` ('' = the
// default, else the exact device ID), `speaker` ('' = the default output) and `video`; the new commands are `camera {on, device}`
// (answered by a `camera` {state}), `protect` (posted at once, never queued, never answered) and `reveal` (answered by `done`); the new unsolicited id-0 replies are `camera`
// {state} (an unplugged camera) and `video` {remote}. Every reply is still re-derived with an exact key list (callMediaReply).

/**
 * MSGR-15.9-DESKTOP: the private typed media channel msgr-call-media/1 between the main process and the call's hidden,
 * sandboxed media host (call-media-electron.ts; src/renderer/call-media.js runs the RTCPeerConnection). Requests go one at a
 * time (later ones queued in order, bounded), each bounded by callMediaDeadlineMs; every reply is re-derived strictly (callMediaReply), and a malformed, unsolicited
 * or late one terminates the host (the call then ends failed-media). The host answers state words, its own session description
 * (re-checked by call.ts secureSdp) and, for the attended launcher only, payload-free media statistics (candidate TYPES,
 * never addresses). MSGR-15.17-DESKTOP adds `ringback {on}` (the outgoing tone; done / failed, same ordering and re-derivation). Nothing here logs.
 */
export const callMediaProtocol = 'msgr-call-media/1', callMediaDeadlineMs = 20_000, callMediaQueue = 8;
export const mediaStates = Object.freeze(['connected', 'disconnected', 'failed'] as const);
/** Where received audio goes: the computer's speakers (production), or ONLY the synthetic analyser sink (the attended launcher). */
export type CallOutput = 'speaker' | 'analyser';
export const analyserSinkName = 'synthetic-analyser-sink';
export interface CallMediaChannel {
  post(value: unknown): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  /** Destroys the host synchronously. */
  stop(): void;
}
/** The launcher's evidence: what getStats() and the receiving analyser sink saw (no address, SDP or key). */
export type CallMediaStats = Readonly<{ pair: string; dtls: string; cipher: string; codec: string; packets: number; energy: number; peakHz: number; output: string }>;
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, list: string) => Object.keys(v).sort().join() === list;
const short = (v: unknown, max = 64) => typeof v === 'string' && v.length <= max && !/[\r\n]/.test(v);
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** MSGR-15.10-DESKTOP: the camera words a host reply may carry (a reply to `camera`, or the unsolicited id-0 event of an unplug). */
export const hostCameraStates = Object.freeze(['on', 'off', 'denied', 'unavailable'] as const);
/** MSGR-15.10-DESKTOP: what a host is asked to open (main re-derives each from the MSGR-15.14 selection; raw IDs stay inside the private host). */
export type HostMedia = Readonly<{ microphone: string; speaker: string; video: boolean }>;
/**
 * MSGR-15.12-DESKTOP: the share words a host reply may carry. A reply to `share` is on | denied | unavailable (off answers an unshare that nobody
 * asked for an answer to, so it is never sent); `gone` is ONLY the unsolicited id-0 event: the shared source disappeared and the host already
 * stopped the track and emptied the sender. The widening is in place (no new protocol name): commands `share {on, source, surface}` (answered by a
 * `share` {state}) and `unshare` (posted at once, never queued, never answered, like protect).
 */
export const hostShareStates = Object.freeze(['on', 'off', 'denied', 'unavailable', 'gone'] as const);
export type CallMediaEvents = { state(s: MediaState): void; camera?(s: (typeof hostCameraStates)[number]): void; remoteVideo?(on: boolean): void; share?(s: 'gone'): void };
/** The reply kinds that may arrive unsolicited (id 0) and those that may only answer a request. */
const eventKinds: readonly string[] = ['state', 'camera', 'video', 'share'];

/** Exactly one of the host's reply shapes, else null. */
export function callMediaReply(v: unknown): ({ id: number; kind: string } & Record<string, unknown>) | null {
  if (!object(v) || v.v !== callMediaProtocol || !Number.isSafeInteger(v.id) || Number(v.id) < 0 || typeof v.kind !== 'string') return null;
  const ok = v.kind === 'sdp' ? keys(v, 'id,kind,sdp,v') && typeof v.sdp === 'string' && v.sdp.length > 0 && v.sdp.length <= 32_768
    : v.kind === 'denied' || v.kind === 'done' || v.kind === 'failed' ? keys(v, 'id,kind,v')
    : v.kind === 'state' ? keys(v, 'id,kind,state,v') && v.id === 0 && (mediaStates as readonly unknown[]).includes(v.state)
    : v.kind === 'camera' ? keys(v, 'id,kind,state,v') && (hostCameraStates as readonly unknown[]).includes(v.state)
    : v.kind === 'video' ? keys(v, 'id,kind,remote,v') && v.id === 0 && typeof v.remote === 'boolean'
    : v.kind === 'share' ? keys(v, 'id,kind,state,v') && (hostShareStates as readonly unknown[]).includes(v.state) && (v.state === 'gone') === (v.id === 0)
    : v.kind === 'stats' ? keys(v, 'cipher,codec,dtls,energy,id,kind,output,packets,pair,peakHz,v') && short(v.pair) && short(v.dtls) && short(v.cipher)
      && short(v.codec) && short(v.output) && Number.isSafeInteger(v.packets) && Number(v.packets) >= 0 && finite(v.energy) && finite(v.peakHz)
    : false;
  return ok && (eventKinds.includes(v.kind) ? v.id === 0 || v.kind === 'camera' || v.kind === 'share' : v.id !== 0) ? v as { id: number; kind: string } & Record<string, unknown> : null;
}

/** The host's own leg (MSGR-15.10-DESKTOP: video and camera commands; the CallLeg the call.ts state machine sees is call-video.ts's wrapper). */
export type CallMediaLeg = Omit<CallLeg, 'offer' | 'answer' | 'camera' | 'protectCamera' | 'videoArea' | 'share' | 'shareStop'> & {
  offer(iceServers: readonly IceServer[], media?: HostMedia): Promise<LegAnswer>;
  answer(iceServers: readonly IceServer[], sdp: string, media?: HostMedia): Promise<LegAnswer>;
  /** Opens (`on`) the camera `device`, or closes it; replies with the camera state the host reached. */
  camera(on: boolean, device: string): Promise<(typeof hostCameraStates)[number]>;
  /** Stops the camera track and detaches every video sink NOW on the host's side (fire and forget: the channel is ordered). */
  protect(): void;
  /** MSGR-15.12-DESKTOP: replaces the video sender's track with the chosen display / window (`source` is main's raw id, `surface` the kind it must report). */
  share(source: string, surface: 'monitor' | 'window'): Promise<(typeof hostShareStates)[number]>;
  /** MSGR-15.12-DESKTOP: stops the share track and empties the sender NOW (fire and forget, like protect); a queued share-on is dropped. */
  unshare(): void;
  /** Re-attaches the REMOTE video only (never starts a camera). */
  reveal(): Promise<void>;
  stats(): Promise<CallMediaStats>;
};
/** One call's leg over `channel`; `events.state` hears connected / disconnected / failed (a terminated host is failed). */
export function createCallMediaLeg(channel: CallMediaChannel, timer: (fn: () => void, ms: number) => () => void,
  events: CallMediaEvents, output: CallOutput = 'speaker'): CallMediaLeg {
  let id = 0, dead = false;
  let pending: { id: number; expect: readonly string[]; resolve(v: Record<string, unknown>): void; reject(e: Error): void; cancel(): void } | null = null;
  /** Requests wait their turn in order (one on the wire at a time, at most callMediaQueue waiting), so a peer's trickled
   * candidates sent while accept or mute is in flight are applied after it, never refused and dropped. */
  type Waiting = { command: string; expect: readonly string[]; fields: Record<string, unknown>; resolve(v: Record<string, unknown>): void; reject(e: Error): void };
  const waiting: Waiting[] = [];
  const stop = () => {
    if (dead) return;
    dead = true;
    const p = pending; pending = null;
    const queued = waiting.splice(0);
    try { channel.stop(); } catch { /* no host detail crosses */ } finally {
      p?.cancel(); p?.reject(new Error('call media stopped'));
      for (const w of queued) w.reject(new Error('call media stopped'));
    }
  };
  const fail = () => { if (dead) return; stop(); events.state('failed'); };
  channel.onFailure(fail);
  channel.onMessage((value) => {
    if (dead) return;
    const reply = callMediaReply(value);
    if (!reply) { fail(); return; }
    if (reply.kind === 'state') { events.state(reply.state as MediaState); return; }
    if (reply.kind === 'video') { events.remoteVideo?.(reply.remote as boolean); return; }
    if (reply.kind === 'camera' && reply.id === 0) { events.camera?.(reply.state as (typeof hostCameraStates)[number]); return; }
    if (reply.kind === 'share' && reply.id === 0) { events.share?.('gone'); return; }
    const p = pending;
    if (!p || reply.id !== p.id || !p.expect.includes(reply.kind)) { fail(); return; }
    p.cancel(); pending = null;
    if (reply.kind === 'failed') p.reject(new Error('call media failed')); else p.resolve(reply);
    const next = waiting.shift();
    if (next) post(next);
  });
  const post = (w: Waiting) => {
    const requestId = ++id;
    pending = { id: requestId, expect: [...w.expect, 'failed'], resolve: w.resolve, reject: w.reject, cancel: timer(fail, callMediaDeadlineMs) };
    try { channel.post({ v: callMediaProtocol, id: requestId, command: w.command, ...w.fields }); } catch { fail(); }
  };
  /** An idle channel posts at once; a busy one queues. A stopped host (or a full queue) takes nothing more. */
  const request = (command: string, expect: readonly string[], fields: Record<string, unknown> = {}) => {
    if (dead || waiting.length >= callMediaQueue) return Promise.reject(new Error('call media busy'));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const w = { command, expect, fields, resolve, reject };
      if (pending) waiting.push(w); else post(w);
    });
  };
  const servers = (list: readonly IceServer[]) => list.map((s) => ({ urls: [...s.urls], username: s.username, credential: s.credential }));
  const hostMedia = (m?: HostMedia): Record<string, unknown> => (m ? { microphone: m.microphone, speaker: m.speaker, video: m.video === true } : {});
  const described = (r: Record<string, unknown>): LegAnswer => (r.kind === 'denied' ? { kind: 'denied' } : { kind: 'sdp', sdp: r.sdp as string });
  return Object.freeze({
    // `media` (MSGR-15.10) adds exactly its three fields; a voice call that names none posts the MSGR-15.9 request unchanged.
    offer: (iceServers: readonly IceServer[], media?: HostMedia) => request('offer', ['sdp', 'denied'], { iceServers: servers(iceServers), output, ...hostMedia(media) }).then(described),
    answer: (iceServers: readonly IceServer[], sdp: string, media?: HostMedia) => request('answer', ['sdp', 'denied'], { iceServers: servers(iceServers), sdp, output, ...hostMedia(media) }).then(described),
    camera: (on: boolean, device: string) => request('camera', ['camera'], { on: on === true, device: on === true ? String(device) : '' }).then((r) => r.state as (typeof hostCameraStates)[number]),
    // Never queued behind a request in flight (a camera that is still opening must not outlive a lock) and never answered: the
    // host stops the camera and drops every video sink on receipt; an opening that finishes afterwards is stopped by the host.
    // A camera-on still queued behind another request is dropped here (answered `unavailable`): it never reaches the host after protect.
    protect: () => {
      if (dead) return;
      for (const w of waiting.filter((q) => q.command === 'camera' && q.fields.on === true)) {
        waiting.splice(waiting.indexOf(w), 1); w.resolve({ kind: 'camera', state: 'unavailable' });
      }
      try { channel.post({ v: callMediaProtocol, id: ++id, command: 'protect' }); } catch { fail(); } },
    // MSGR-15.12-DESKTOP: the share track replaces the video sender's track (no renegotiation: the SDP never changes); the host verifies the source it got.
    share: (source: string, surface: 'monitor' | 'window') => request('share', ['share'], { on: true, source: String(source), surface }).then((r) => r.state as (typeof hostShareStates)[number]),
    // Posted at once and never answered (as protect): the host stops the track on receipt; an opening that finishes afterwards stops itself.
    unshare: () => {
      if (dead) return;
      for (const w of waiting.filter((q) => q.command === 'share')) { waiting.splice(waiting.indexOf(w), 1); w.resolve({ kind: 'share', state: 'unavailable' }); }
      try { channel.post({ v: callMediaProtocol, id: ++id, command: 'unshare' }); } catch { fail(); } },
    reveal: () => request('reveal', ['done']).then(() => undefined),
    accept: (sdp: string) => request('accept', ['done'], { sdp }).then(() => undefined),
    candidates: (list: readonly CallCandidate[]) => (list.length === 0 || list.length > maxCandidates ? Promise.resolve()
      : request('candidates', ['done'], { candidates: list.map((c) => ({ ...c })) }).then(() => undefined)),
    mute: (on: boolean) => request('mute', ['done'], { on: on === true }).then(() => undefined),
    // MSGR-15.17-DESKTOP: the outgoing ringback tone; the host answers done once it started / stopped it, failed when it refuses.
    ringback: (on: boolean) => request('ringback', ['done'], { on: on === true }).then(() => undefined),
    stats: () => request('stats', ['stats']).then((r) => Object.freeze({ pair: r.pair, dtls: r.dtls, cipher: r.cipher, codec: r.codec, packets: r.packets,
      energy: r.energy, peakHz: r.peakHz, output: r.output }) as CallMediaStats),
    stop,
  });
}
