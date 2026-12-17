import { maxCandidates, type CallCandidate } from './call-codec.js';
import type { CallLeg, IceServer, LegAnswer, MediaState } from './call.js';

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

/** Exactly one of the host's reply shapes, else null. */
export function callMediaReply(v: unknown): ({ id: number; kind: string } & Record<string, unknown>) | null {
  if (!object(v) || v.v !== callMediaProtocol || !Number.isSafeInteger(v.id) || Number(v.id) < 0 || typeof v.kind !== 'string') return null;
  const ok = v.kind === 'sdp' ? keys(v, 'id,kind,sdp,v') && typeof v.sdp === 'string' && v.sdp.length > 0 && v.sdp.length <= 32_768
    : v.kind === 'denied' || v.kind === 'done' || v.kind === 'failed' ? keys(v, 'id,kind,v')
    : v.kind === 'state' ? keys(v, 'id,kind,state,v') && v.id === 0 && (mediaStates as readonly unknown[]).includes(v.state)
    : v.kind === 'stats' ? keys(v, 'cipher,codec,dtls,energy,id,kind,output,packets,pair,peakHz,v') && short(v.pair) && short(v.dtls) && short(v.cipher)
      && short(v.codec) && short(v.output) && Number.isSafeInteger(v.packets) && Number(v.packets) >= 0 && finite(v.energy) && finite(v.peakHz)
    : false;
  return ok && (v.kind === 'state' || v.id !== 0) ? v as { id: number; kind: string } & Record<string, unknown> : null;
}

export type CallMediaLeg = CallLeg & { stats(): Promise<CallMediaStats> };
/** One call's leg over `channel`; `events.state` hears connected / disconnected / failed (a terminated host is failed). */
export function createCallMediaLeg(channel: CallMediaChannel, timer: (fn: () => void, ms: number) => () => void,
  events: { state(s: MediaState): void }, output: CallOutput = 'speaker'): CallMediaLeg {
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
  const described = (r: Record<string, unknown>): LegAnswer => (r.kind === 'denied' ? { kind: 'denied' } : { kind: 'sdp', sdp: r.sdp as string });
  return Object.freeze({
    offer: (iceServers: readonly IceServer[]) => request('offer', ['sdp', 'denied'], { iceServers: servers(iceServers), output }).then(described),
    answer: (iceServers: readonly IceServer[], sdp: string) => request('answer', ['sdp', 'denied'], { iceServers: servers(iceServers), sdp, output }).then(described),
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
