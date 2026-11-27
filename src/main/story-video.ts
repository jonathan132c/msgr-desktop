/**
 * A story video's private typed media channel msgr-story-video/1 (MSGR-23.13-DESKTOP), the main-process side of the isolated
 * video host (story-video-electron.ts: a hidden sandboxed window, src/renderer/story-video.js). The decrypted MP4 crosses ONCE
 * (load, an exact copy zeroed once posted); after that only commands go out and only bounded state words + one RGBA frame of at
 * most videoFrameEdge come back. The host decodes with Chromium's media stack and plays the audio itself, so M (mute) is the
 * host's own `muted` flag. Bounded requests (one at a time, storyVideoDeadlineMs each), every reply re-derived (storyVideoReply)
 * against what was asked and what load answered; a malformed, unsolicited or late reply terminates the host. Nothing logs.
 */
export const storyVideoProtocol = 'msgr-story-video/1', storyVideoDeadlineMs = 15_000;
/** A producer duration past this is not believed (10 min). */
export const maxStoryVideoMs = 600_000;
/** The long edge of a frame the host answers: the stage's 700 px height, so a portrait video fills it. */
export const videoFrameEdge = 700;
/** The largest decrypted story video handed to the host (64 MiB; a story video is at most 30 s). */
export const maxStoryVideoBytes = 64 * 1048576;
export interface StoryVideoChannel {
  post(value: unknown): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  /** Mute before closing the private port and destroying the process. */
  stop(): void;
}
export type StoryVideoFrame = Readonly<{ width: number; height: number; rgba: Uint8Array }>;
export type StoryVideoMeta = Readonly<{ width: number; height: number; duration: number }>;
export interface StoryVideoOutput {
  load(bytes: Uint8Array): Promise<StoryVideoMeta>;
  play(): Promise<void>;
  pause(): Promise<void>;
  mute(on: boolean): Promise<void>;
  frame(): Promise<StoryVideoFrame>;
  stop(): void;
}
type Reply = { v: string; id: number; generation: number; state: string; muted: boolean; width: number; height: number; duration: number; rgba: Uint8Array };
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const edge = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= videoFrameEdge;
export function storyVideoReply(v: unknown): v is Reply {
  return object(v) && Object.keys(v).sort().join() === 'duration,generation,height,id,muted,rgba,state,v,width' && v.v === storyVideoProtocol
    && Number.isSafeInteger(v.id) && Number(v.id) > 0 && Number.isSafeInteger(v.generation) && Number(v.generation) > 0
    && typeof v.state === 'string' && ['ready', 'playing', 'paused', 'frame', 'decode', 'failed'].includes(v.state) && typeof v.muted === 'boolean'
    && edge(v.width) && edge(v.height) && Number.isSafeInteger(v.duration) && Number(v.duration) >= 0 && Number(v.duration) <= maxStoryVideoMs
    && v.rgba instanceof Uint8Array && v.rgba.length === (v.state === 'frame' ? Number(v.width) * Number(v.height) * 4 : 0);
}

let generations = 0;
export function createStoryVideo(channel: StoryVideoChannel, timer: (fn: () => void, ms: number) => () => void): StoryVideoOutput {
  const generation = ++generations;
  let id = 0, dead = false, meta: StoryVideoMeta | null = null, muted = false;
  let pending: { id: number; command: string; want: boolean; resolve(r: Reply): void; reject(e: Error): void; cancel(): void } | null = null;
  const stop = () => {
    if (dead) return;
    dead = true;
    const p = pending; pending = null;
    try { channel.stop(); } catch { /* No process details cross the boundary. */ }
    finally { p?.cancel(); p?.reject(new Error('video failed')); }
  };
  channel.onFailure(stop);
  channel.onMessage((value) => {
    if (dead) return;
    const p = pending;
    if (!storyVideoReply(value) || value.generation !== generation || !p || value.id !== p.id) {
      if (object(value) && value.rgba instanceof Uint8Array) value.rgba.fill(0);
      stop(); return;
    }
    const zero = value.width === 0 && value.height === 0 && value.duration === 0;
    const ok = value.state === 'decode' ? p.command === 'load' && zero
      : p.command === 'load' ? value.state === 'ready' && value.width > 0 && value.height > 0 && value.duration > 0 && !value.muted
      : meta !== null && value.width === meta.width && value.height === meta.height && value.duration === meta.duration
        && (p.command === 'frame' ? value.state === 'frame' && value.muted === muted
          // A video that reached its end on its own reads paused: a mute may answer either playback word.
          : p.command === 'mute' ? (value.state === 'playing' || value.state === 'paused') && value.muted === p.want
          : value.state === (p.command === 'play' ? 'playing' : 'paused') && value.muted === muted);
    if (!ok) { value.rgba.fill(0); stop(); return; }
    p.cancel(); pending = null;
    if (value.state === 'decode') { stop(); p.reject(new Error('video decode')); return; }
    p.resolve(value);
  });
  const request = (command: string, fields: Record<string, unknown> = {}, want = false) => {
    if (dead || pending || (command !== 'load' && meta === null)) return Promise.reject(new Error('video failed'));
    return new Promise<Reply>((resolve, reject) => {
      const requestId = ++id;
      pending = { id: requestId, command, want, resolve, reject, cancel: timer(stop, storyVideoDeadlineMs) };
      try { channel.post({ v: storyVideoProtocol, id: requestId, generation, command, ...fields }); } catch { stop(); }
    });
  };
  return Object.freeze({
    load: async (bytes: Uint8Array) => {
      if (meta !== null || bytes.length < 12 || bytes.length > maxStoryVideoBytes) throw new Error('video decode');
      // Exact backing allocation: never clone unrelated bytes from a pooled Node Buffer into the private process.
      const copy = Uint8Array.from(bytes);
      let sent: Promise<Reply>;
      try { sent = request('load', { bytes: copy }); } finally { copy.fill(0); }
      const r = await sent;
      meta = Object.freeze({ width: r.width, height: r.height, duration: r.duration });
      return meta;
    },
    play: async () => { await request('play'); },
    pause: async () => { await request('pause'); },
    mute: async (on: boolean) => { await request('mute', { muted: on === true }, on === true); muted = on === true; },
    frame: async () => { const r = await request('frame'); return Object.freeze({ width: r.width, height: r.height, rgba: r.rgba }); },
    stop,
  });
}
