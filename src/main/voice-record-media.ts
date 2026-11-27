import { maxFrameBytes } from './voice-mux.js';
import type { RecordDevice, RecordEvents, RecordHost, RecordStart } from './voice-record.js';

/**
 * MSGR-14.13-DESKTOP: the capture host's private typed channel msgr-voice-record/1 (one MessageChannelMain port, never the
 * workspace renderer): one bounded request at a time (list / start / stop), each under recordDeadlineMs; every reply and
 * event re-derived against its exact shape. A malformed, unsolicited or late message, a deadline or a host fault terminates
 * the host. Only AAC frames (and the stop's AudioSpecificConfig) cross from the host; PCM never leaves it.
 */
export const recordProtocol = 'msgr-voice-record/1', recordDeadlineMs = 15_000, maxListedDevices = 32;
export interface RecordChannel {
  post(value: unknown): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  /** Stops the microphone tracks and destroys the host process synchronously. */
  stop(): void;
}
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const keys = (v: Record<string, unknown>, expected: readonly string[]) => Object.keys(v).sort().join() === [...expected].sort().join();
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !/[\p{Cc}\p{Cf}]/u.test(v);
const rate = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 8000 && (v as number) <= 48000;
/** One reply/event, re-derived: the shape for its state word, or null. */
export function recordMessage(v: unknown): Readonly<{ id: number; generation: number; state: string; [field: string]: unknown }> | null {
  if (!object(v) || v.v !== recordProtocol || !Number.isSafeInteger(v.id) || (v.id as number) < 0 || !Number.isSafeInteger(v.generation) || (v.generation as number) < 1) return null;
  const base = ['v', 'id', 'generation', 'state'];
  switch (v.state) {
    case 'frame': return v.id === 0 && keys(v, [...base, 'bytes']) && v.bytes instanceof Uint8Array && v.bytes.length >= 1 && v.bytes.length <= maxFrameBytes ? v as never : null;
    case 'lost': return v.id === 0 && keys(v, base) ? v as never : null;
    case 'listed': return v.id !== 0 && keys(v, [...base, 'devices']) && Array.isArray(v.devices) && v.devices.length <= maxListedDevices
      && v.devices.every((d) => object(d) && keys(d, ['deviceId', 'label']) && text(d.deviceId, 256) && d.deviceId !== '' && text(d.label, 256)) ? v as never : null;
    case 'recording': return v.id !== 0 && keys(v, [...base, 'sampleRate']) && rate(v.sampleRate) ? v as never : null;
    case 'denied': case 'device': case 'failed': return v.id !== 0 && keys(v, [...base, 'sampleRate']) && v.sampleRate === 0 ? v as never : null;
    case 'stopped': return v.id !== 0 && keys(v, [...base, 'config', 'sampleRate', 'channels']) && v.config instanceof Uint8Array && v.config.length >= 2
      && v.config.length <= 64 && rate(v.sampleRate) && (v.channels === 1 || v.channels === 2) ? v as never : null;
    default: return null;
  }
}
let generations = 0;

export function createRecordMedia(channel: RecordChannel, timer: (fn: () => void, ms: number) => () => void, events: RecordEvents): RecordHost {
  const generation = ++generations;
  let id = 0, dead = false;
  let pending: { id: number; expect: readonly string[]; resolve(v: Record<string, unknown>): void; reject(e: Error): void; cancel(): void } | null = null;
  const dispose = () => {
    if (dead) return;
    dead = true;
    const p = pending; pending = null;
    try { channel.stop(); } catch { /* No process details cross. */ } finally { p?.cancel(); p?.reject(new Error('record failed')); }
  };
  const fail = () => { if (dead) return; dispose(); events.failed(); };
  channel.onFailure(fail);
  channel.onMessage((value) => {
    if (dead) return;
    const m = recordMessage(value);
    if (!m || m.generation !== generation) { if (value && typeof value === 'object' && (value as { bytes?: unknown }).bytes instanceof Uint8Array) ((value as { bytes: Uint8Array }).bytes).fill(0); fail(); return; }
    if (m.state === 'frame') { if (pending?.expect.includes('stopped') || !pending) events.frame(m.bytes as Uint8Array); else fail(); return; }
    if (m.state === 'lost') { dispose(); events.lost(); return; }
    const p = pending;
    if (!p || m.id !== p.id || !p.expect.includes(m.state)) { fail(); return; }
    p.cancel(); pending = null; p.resolve(m);
  });
  const request = (command: string, expect: readonly string[], fields: Record<string, unknown> = {}) => {
    if (dead || pending) return Promise.reject(new Error('record failed'));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const requestId = ++id;
      pending = { id: requestId, expect, resolve, reject, cancel: timer(fail, recordDeadlineMs) };
      try { channel.post({ v: recordProtocol, id: requestId, generation, command, ...fields }); } catch { fail(); }
    });
  };
  return Object.freeze({
    list: async (): Promise<readonly RecordDevice[]> => {
      const r = await request('list', ['listed']);
      return Object.freeze((r.devices as RecordDevice[]).map((d) => Object.freeze({ deviceId: d.deviceId, label: d.label })));
    },
    start: async (deviceId: string): Promise<RecordStart> => {
      if (typeof deviceId !== 'string' || deviceId.length > 256) throw new Error('record failed');
      const r = await request('start', ['recording', 'denied', 'device', 'failed'], { deviceId });
      return r.state === 'recording' ? Object.freeze({ state: 'recording' as const, sampleRate: r.sampleRate as number }) : Object.freeze({ state: r.state as 'denied' | 'device' | 'failed' });
    },
    stop: async () => {
      const r = await request('stop', ['stopped']);
      return Object.freeze({ config: r.config as Uint8Array, sampleRate: r.sampleRate as number, channels: r.channels as number });
    },
    dispose,
  });
}
