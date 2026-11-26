import { maxVoiceBytes } from './attachments.js';
import { voiceRates, type VoiceOutput } from './voice-playback.js';

export const voiceProtocol = 'msgr-voice-media/1', voiceDeadlineMs = 15_000, maxVoiceDuration = 600_000;
export interface VoiceChannel {
  post(value: unknown): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  /** Mute before closing the private port and destroying the process. */
  stop(): void;
}
let generations = 0;
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function voiceReply(v: unknown): v is { v: string; id: number; generation: number; state: string; position: number; duration: number } {
  return object(v) && Object.keys(v).sort().join() === 'duration,generation,id,position,state,v' && v.v === voiceProtocol
    && Number.isSafeInteger(v.id) && Number(v.id) >= 0 && Number.isSafeInteger(v.generation) && Number(v.generation) > 0
    && typeof v.state === 'string' && ['ready', 'playing', 'paused', 'ended', 'decode', 'failed'].includes(v.state)
    && typeof v.position === 'number' && Number.isFinite(v.position) && v.position >= 0
    && typeof v.duration === 'number' && Number.isFinite(v.duration) && v.duration >= v.position && v.duration <= maxVoiceDuration;
}

/** Private typed channel. A malformed, unsolicited or late reply terminates the host; errors contain state words only. */
export function createVoiceMedia(channel: VoiceChannel, timer: (fn: () => void, ms: number) => () => void,
  ended: () => void, failed: () => void): VoiceOutput {
  const generation = ++generations;
  let id = 0, dead = false, loaded = false, playing = false, duration = 0;
  let pending: { id: number; command: string; expected: string; resolve(value: { position: number; duration: number }): void; reject(error: Error): void; cancel(): void } | null = null;
  const stop = () => {
    if (dead) return;
    dead = true;
    const p = pending; pending = null;
    try { channel.stop(); } catch { /* No process details cross the boundary. */ }
    finally { p?.cancel(); p?.reject(new Error('voice failed')); }
  };
  const fail = () => { if (dead) return; stop(); failed(); };
  channel.onFailure(fail);
  channel.onMessage((value) => {
    if (dead) return;
    if (!voiceReply(value) || value.generation !== generation) { fail(); return; }
    if (value.id === 0 && value.state === 'ended' && loaded && playing && value.duration === duration && value.position === duration) { stop(); ended(); return; }
    const p = pending;
    if (!p || value.id !== p.id) { fail(); return; }
    // A speed change preserves the acknowledged output state. Accepting either state would let the controller report
    // paused while the private host produces audio (or playing while it is silent).
    if ((value.state !== p.expected && !(p.command === 'load' && value.state === 'decode'))
      || (value.state !== 'decode' && value.duration <= 0) || (p.command !== 'load' && value.duration !== duration)
      || (p.command === 'load' && value.position !== 0) || (value.state === 'decode' && value.duration !== 0)) { fail(); return; }
    p.cancel(); pending = null;
    if (value.state === 'decode') { stop(); p.reject(new Error('voice decode')); return; }
    if (p.command === 'load') { loaded = true; duration = value.duration; }
    playing = value.state === 'playing';
    p.resolve({ position: value.position, duration: value.duration });
  });
  const request = (command: string, fields: Record<string, unknown> = {}) => {
    if (dead || pending || (command !== 'load' && !loaded)) return Promise.reject(new Error('voice failed'));
    return new Promise<{ position: number; duration: number }>((resolve, reject) => {
      const requestId = ++id;
      const expected = command === 'load' ? 'ready' : command === 'pause' ? 'paused' : command === 'play' || playing ? 'playing' : 'paused';
      pending = { id: requestId, command, expected, resolve, reject, cancel: timer(fail, voiceDeadlineMs) };
      try { channel.post({ v: voiceProtocol, id: requestId, generation, command, ...fields }); } catch { fail(); }
    });
  };
  return Object.freeze({
    load: (bytes: Uint8Array) => {
      if (loaded || bytes.length === 0 || bytes.length > maxVoiceBytes) return Promise.reject(new Error('voice decode'));
      // Exact backing allocation: never clone unrelated bytes from a pooled Node Buffer into the private process.
      const copy = Uint8Array.from(bytes);
      try { return request('load', { bytes: copy }); } finally { copy.fill(0); }
    },
    play: (position: number, rate: number) => Number.isFinite(position) && position >= 0 && position < duration && voiceRates.includes(rate)
      ? request('play', { position, rate }) : Promise.reject(new Error('voice failed')),
    pause: () => request('pause'),
    speed: (rate: number) => voiceRates.includes(rate) ? request('speed', { rate }) : Promise.reject(new Error('voice failed')), stop,
  });
}
