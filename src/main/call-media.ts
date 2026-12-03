import { relayOnly, type IceCandidate, type RelayConfiguration } from './call-codec.js';

/**
 * The media bridge (MSGR-15.9-DESKTOP): how the main-process call session drives the ONE media peer, Chromium WebRTC in
 * the sandboxed renderer (docs/adr/0004-desktop-calling-architecture.md). The renderer has no network authority of its
 * own: it polls call.mediaTask for the next task and answers it over call.mediaReport, both through dispatchCapability().
 * A task carries only what that step needs: the relay-only RTCConfiguration (iceTransportPolicy 'relay', exactly the TURN
 * URIs the server returned; the one reviewed field that carries the short-lived TURN credential), a remote SDP, or remote
 * relay candidates. Reported candidates are re-filtered here (relayOnly): a host or srflx candidate the renderer gathered
 * never reaches signaling. Every task is bounded by `taskTimeoutMs`; stop() fails every pending task and queues one
 * `stop` task (close the peer, stop every track).
 */
export type MediaTaskName = 'none' | 'capture' | 'offer' | 'answer' | 'remote' | 'stop';
export type MediaResult = Readonly<{ sdp: string; candidates: readonly IceCandidate[] }>;
export type ConnectionState = 'connected' | 'failed';
export interface MediaPort {
  /** Asks for the microphone (audio only). */
  capture(): Promise<'granted' | 'denied'>;
  offer(relay: RelayConfiguration): Promise<MediaResult>;
  answer(relay: RelayConfiguration, remoteSdp: string): Promise<MediaResult>;
  /** Applies the remote answer SDP (or null) and remote relay candidates. */
  remote(sdp: string | null, candidates: readonly IceCandidate[]): Promise<void>;
  /** Releases the microphone and closes the peer; sends nothing. */
  stop(): void;
  /** The media peer's connection reports (connected / failed). */
  onConnection(listener: (state: ConnectionState) => void): void;
  /** True between capture() and stop(): the only window in which the microphone permission is granted. */
  active(): boolean;
}
export type MediaTaskView = { schemaVersion: number; seq: number; task: string; sdp: string; candidates: string; relay: string };
export type MediaReport = { seq: number; task: string; sdp: string; candidates: string; state: string };
export const taskTimeoutMs = 30000;
type Pending = { seq: number; task: MediaTaskName; sdp: string; candidates: string; relay: string;
  settle: (report: MediaReport) => void; fail: () => void; cancel: () => void };

const parseCandidates = (text: string): IceCandidate[] | null => {
  try { const v: unknown = JSON.parse(text); return Array.isArray(v) ? relayOnly(v as IceCandidate[]) : null; } catch { return null; }
};
export interface MediaBridge { port: MediaPort; task(): MediaTaskView; report(report: MediaReport): { schemaVersion: number; accepted: boolean } }

export function createMediaBridge(timer: (fn: () => void, ms: number) => () => void): MediaBridge {
  let seq = 0, active = false, generation = 0;
  const queue: Pending[] = [];
  const listeners: ((state: ConnectionState) => void)[] = [];
  const enqueue = <T>(task: MediaTaskName, fields: { sdp?: string; candidates?: string; relay?: string }, accept: (r: MediaReport) => T | null): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const entry: Pending = { seq: ++seq, task, sdp: fields.sdp ?? '', candidates: fields.candidates ?? '', relay: fields.relay ?? '',
        settle: (r) => { const value = accept(r); entry.cancel(); if (value === null) reject(new Error('media task failed')); else resolve(value); },
        fail: () => { entry.cancel(); reject(new Error('media task failed')); }, cancel: () => undefined };
      const stopTimer = timer(() => { const i = queue.indexOf(entry); if (i >= 0) queue.splice(i, 1); entry.fail(); }, taskTimeoutMs);
      entry.cancel = stopTimer;
      queue.push(entry);
    });
  const result = (r: MediaReport): MediaResult | null => {
    const candidates = parseCandidates(r.candidates);
    return r.state === 'ready' && r.sdp.length > 0 && r.sdp.length <= 65536 && candidates ? Object.freeze({ sdp: r.sdp, candidates }) : null;
  };
  const port: MediaPort = Object.freeze({
    capture: () => { active = true; return enqueue('capture', {}, (r) => (r.state === 'granted' || r.state === 'denied' ? r.state : null)); },
    offer: (relay: RelayConfiguration) => enqueue('offer', { relay: JSON.stringify(relay) }, result),
    answer: (relay: RelayConfiguration, remoteSdp: string) => enqueue('answer', { relay: JSON.stringify(relay), sdp: remoteSdp }, result),
    remote: (sdp: string | null, candidates: readonly IceCandidate[]) =>
      enqueue('remote', { sdp: sdp ?? '', candidates: JSON.stringify(relayOnly(candidates)) }, (r) => (r.state === 'applied' ? true : null)).then(() => undefined),
    stop: () => {
      active = false; generation++;
      for (const pending of queue.splice(0)) pending.fail();
      queue.push({ seq: ++seq, task: 'stop', sdp: '', candidates: '', relay: '', settle: () => undefined, fail: () => undefined, cancel: () => undefined });
    },
    onConnection: (listener: (state: ConnectionState) => void) => { listeners.push(listener); },
    active: () => active,
  });
  return Object.freeze({
    port,
    task: (): MediaTaskView => {
      const head = queue[0];
      return head ? { schemaVersion: 1, seq: head.seq, task: head.task, sdp: head.sdp, candidates: head.candidates, relay: head.relay }
        : { schemaVersion: 1, seq: 0, task: 'none', sdp: '', candidates: '', relay: '' };
    },
    report: (r: MediaReport) => {
      if (r.task === 'connection') {
        if (!active || (r.state !== 'connected' && r.state !== 'failed')) return { schemaVersion: 1, accepted: false };
        const at = generation;
        for (const l of listeners) { if (at === generation) { try { l(r.state); } catch { /* a listener never breaks the bridge */ } } }
        return { schemaVersion: 1, accepted: true };
      }
      const head = queue[0];
      if (!head || head.seq !== r.seq || head.task !== r.task) return { schemaVersion: 1, accepted: false };
      queue.shift();
      if (r.state === 'failed') head.fail(); else head.settle(r);
      return { schemaVersion: 1, accepted: true };
    },
  });
}
