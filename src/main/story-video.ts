import { maxStoryDurationMs, storyVideoEdge } from './stories-security.js';

/**
 * A received video story's private playback (MSGR-23.25-DESKTOP), pure over an injected host channel and timer (no electron
 * import; story-video-electron.ts binds it). The compressed MP4 plaintext is handed to ONE private, sandboxed Chromium host
 * (story-video-media.html / .js) over a private typed channel `msgr-story-video/1` and zeroed here; the host decodes it inside
 * its own realm, plays the audio itself, and posts back bounded RGBA frames. Main re-derives every message exactly and keeps
 * only the LATEST frame (an older slot is zeroed): the workspace renderer pulls it through the typed registry
 * (stories.frame), so neither the sealed bytes nor the compressed plaintext ever reach it.
 *   - load(storyRef, plain): one host at a time (a new load stops the previous one); `plain` is posted as it is when it is an exact
 *     allocation (nothing else in its buffer), else copied into one and that copy zeroed; the caller zeroes `plain` (MSGR-11.279-DESKTOP
 *     nit 3: a 100 MiB video is no longer held twice). Resolves ready | decode | failed.
 *   - frame(storyRef, after): the latest frame newer than `after` (the live slot, zeroed when a newer frame, a stop or protect
 *     replaces it: a caller copies before it awaits), else `ended` / `failed` (a crash, deadline or decode error of THIS story's
 *     host after it loaded: terminal) / `protected` / `none`.
 *   - control(storyRef, action): play | pause | mute | unmute, serialized per host (a command waits for the previous one's reply,
 *     at most maxQueuedControls waiting), so back-to-back commands all apply in order. The host starts every load muted and paused.
 *   - stop(): an EXPLICIT stop. protect(): hide / lock / unlink / quit (the frame slot zeroed, frames answer `protected`).
 * A natural `ended`, an explicit stop, a deadline expiry and a host crash stay DISTINCT (outcome()). A malformed, unsolicited
 * or late message terminates the host. Nothing logs.
 */
export const storyVideoProtocol = 'msgr-story-video/1', storyVideoDeadlineMs = 20_000, storyVideoFps = 30, maxQueuedControls = 4;
export { storyVideoEdge };
export const storyVideoActions = Object.freeze(['play', 'pause', 'mute', 'unmute'] as const);
export type StoryVideoAction = typeof storyVideoActions[number];
export type StoryVideoOutcome = 'none' | 'running' | 'ended' | 'stopped' | 'deadline' | 'crash' | 'decode' | 'protected';
export interface StoryVideoChannel {
  post(value: unknown): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  /** Mute, then destroy the host and close the private port. */
  stop(): void;
}
export type StoryVideoLoad = Readonly<{ state: 'ready' | 'decode' | 'failed'; duration: number; width: number; height: number }>;
export type StoryVideoFrame = Readonly<{ state: 'frame' | 'none' | 'ended' | 'failed' | 'protected'; seq: number; position: number; width: number; height: number; rgba: Uint8Array }>;
export type StoryVideoControl = Readonly<{ paused: boolean; muted: boolean }>;
export interface StoryVideo {
  load(storyRef: string, plain: Uint8Array): Promise<StoryVideoLoad>;
  frame(storyRef: string, after: number): StoryVideoFrame;
  control(storyRef: string, action: StoryVideoAction): Promise<StoryVideoControl>;
  stop(): void;
  protect(): void;
  outcome(): StoryVideoOutcome;
}

/** The private page may load exactly its own document, its script and the blob URL it makes itself (never another file or a network URL). */
export function mayStoryVideoRequest(url: string, entry: string): boolean {
  if (!(entry.startsWith('file:///') && entry.endsWith('/story-video-media.html'))) return false;
  return url === entry || url === new URL('./story-video-media.js', entry).href || /^blob:(?:null|file:\/\/)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(url);
}

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>) => Object.keys(v).sort().join();
const nat = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const size = (v: unknown): v is number => nat(v, storyVideoEdge) && v >= 1;
type Reply = { kind: 'reply'; id: number; generation: number; state: string; duration: number; width: number; height: number; paused: boolean; muted: boolean };
type Frame = { kind: 'frame'; generation: number; seq: number; position: number; width: number; height: number; rgba: Uint8Array };
type Note = { kind: 'ended'; generation: number } | { kind: 'failed'; generation: number };
/** Re-derives one host message exactly: the key set, the protocol, every bound. Anything else is null (the host is then terminated). */
export function storyVideoMessage(v: unknown): Reply | Frame | Note | null {
  if (!object(v) || v.v !== storyVideoProtocol || !Number.isSafeInteger(v.generation) || Number(v.generation) < 1) return null;
  const generation = Number(v.generation);
  if (v.kind === 'ended' || v.kind === 'failed') return keys(v) === 'generation,kind,v' ? { kind: v.kind, generation } : null;
  if (v.kind === 'frame') {
    if (keys(v) !== 'generation,height,kind,position,rgba,seq,v,width' || !nat(v.seq, Number.MAX_SAFE_INTEGER) || v.seq < 1 || !nat(v.position, maxStoryDurationMs)
      || !size(v.width) || !size(v.height) || !(v.rgba instanceof Uint8Array) || v.rgba.byteLength !== v.width * v.height * 4) return null;
    return { kind: 'frame', generation, seq: v.seq, position: v.position, width: v.width, height: v.height, rgba: v.rgba };
  }
  if (v.kind !== 'reply' || keys(v) !== 'duration,generation,height,id,kind,muted,paused,state,v,width' || !nat(v.id, Number.MAX_SAFE_INTEGER)
    || typeof v.paused !== 'boolean' || typeof v.muted !== 'boolean' || typeof v.state !== 'string') return null;
  if (v.state === 'decode' || v.state === 'failed') return v.duration === 0 && v.width === 0 && v.height === 0
    ? { kind: 'reply', id: v.id, generation, state: v.state, duration: 0, width: 0, height: 0, paused: v.paused, muted: v.muted } : null;
  if ((v.state !== 'ready' && v.state !== 'ok') || !nat(v.duration, maxStoryDurationMs) || v.duration < 1 || !size(v.width) || !size(v.height)) return null;
  return { kind: 'reply', id: v.id, generation, state: v.state, duration: v.duration, width: v.width, height: v.height, paused: v.paused, muted: v.muted };
}

let generations = 0;
export function createStoryVideo(ports: { host: () => StoryVideoChannel; timer: (fn: () => void, ms: number) => () => void }): StoryVideo {
  type Host = { generation: number; ref: string; channel: StoryVideoChannel; dead: boolean; loaded: boolean; duration: number; width: number; height: number; lastId: number; seq: number; queue: Promise<unknown>; queued: number;
    pending: { id: number; command: string; resolve(v: Reply): void; reject(e: Error): void; cancel(): void } | null };
  let host: Host | null = null, latest: Frame | null = null, status: StoryVideoOutcome = 'none', current = '';
  const wipe = () => { latest?.rgba.fill(0); latest = null; };
  const end = (h: Host, why: StoryVideoOutcome) => {
    if (h.dead) return;
    h.dead = true;
    const p = h.pending; h.pending = null;
    try { h.channel.stop(); } catch { /* No process details cross the boundary. */ }
    finally { p?.cancel(); p?.reject(new Error('story video failed')); }
    if (host === h) { host = null; status = why; if (why !== 'ended') wipe(); }
  };
  const fault = (h: Host, why: StoryVideoOutcome = 'crash') => end(h, why);
  const request = (h: Host, command: string, fields: Record<string, unknown>): Promise<Reply> => {
    if (h.dead || h.pending || (command !== 'load' && !h.loaded)) return Promise.reject(new Error('story video failed'));
    return new Promise<Reply>((resolve, reject) => {
      const id = ++h.lastId;
      h.pending = { id, command, resolve, reject, cancel: ports.timer(() => fault(h, 'deadline'), storyVideoDeadlineMs) };
      try { h.channel.post({ v: storyVideoProtocol, id, generation: h.generation, command, ...fields }); } catch { fault(h); }
    });
  };
  const onMessage = (h: Host, value: unknown) => {
    if (h.dead) return;
    const m = storyVideoMessage(value);
    if (!m || m.generation !== h.generation) { fault(h); return; }
    if (m.kind === 'failed') { fault(h); return; }
    if (m.kind === 'ended') { if (!h.loaded) { fault(h); return; } end(h, 'ended'); return; }
    if (m.kind === 'frame') {
      // Frames follow a successful load only, strictly newer, and only the latest is kept.
      if (!h.loaded || m.seq <= h.seq || m.position > h.duration || m.width > h.width || m.height > h.height) { fault(h); return; }
      h.seq = m.seq; wipe(); latest = m; return;
    }
    const p = h.pending;
    if (!p || p.id !== m.id) { fault(h); return; }
    if (p.command === 'load' ? (m.state !== 'ready' && m.state !== 'decode' && m.state !== 'failed')
      : (m.state !== 'ok' || m.duration !== h.duration || m.width !== h.width || m.height !== h.height)) { fault(h); return; }
    p.cancel(); h.pending = null;
    if (m.state === 'decode' || m.state === 'failed') { end(h, m.state === 'decode' ? 'decode' : 'crash'); p.resolve(m); return; }
    if (p.command === 'load') { h.loaded = true; h.duration = m.duration; h.width = m.width; h.height = m.height; }
    p.resolve(m);
  };
  const stop = () => { if (host) end(host, 'stopped'); wipe(); current = ''; status = 'stopped'; };
  return Object.freeze({
    async load(ref: string, plain: Uint8Array): Promise<StoryVideoLoad> {
      stop();
      const failed = Object.freeze({ state: 'failed' as const, duration: 0, width: 0, height: 0 });
      if (plain.length === 0) return Object.freeze({ state: 'decode' as const, duration: 0, width: 0, height: 0 });
      let h: Host;
      try { h = { generation: ++generations, ref, channel: ports.host(), dead: false, loaded: false, duration: 0, width: 0, height: 0, lastId: 0, seq: 0, queue: Promise.resolve(), queued: 0, pending: null }; } catch { return failed; }
      host = h; current = ref; status = 'running';
      h.channel.onFailure(() => fault(h));
      h.channel.onMessage((value) => onMessage(h, value));
      // An exact allocation is posted as it is (MSGR-11.279-DESKTOP nit 3: no second copy of a 100 MiB video; the caller zeroes it). A view onto
      // a larger or pooled buffer is copied to an exact allocation first, so unrelated bytes are never cloned into the private process.
      const exact = plain.byteOffset === 0 && plain.byteLength === plain.buffer.byteLength;
      const copy = exact ? plain : Uint8Array.from(plain);
      try {
        const r = await request(h, 'load', { bytes: copy });
        return Object.freeze({ state: r.state as 'ready' | 'decode' | 'failed', duration: r.duration, width: r.width, height: r.height });
      } catch { return failed; } finally { if (!exact) copy.fill(0); }
    },
    frame(ref: string, after: number): StoryVideoFrame {
      const empty = (state: StoryVideoFrame['state']) => Object.freeze({ state, seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) });
      if (status === 'protected') return empty('protected');
      if (current !== ref) return empty('none');
      if (latest && latest.seq > after) return Object.freeze({ state: 'frame' as const, seq: latest.seq, position: latest.position, width: latest.width, height: latest.height, rgba: latest.rgba });
      if (status === 'crash' || status === 'deadline' || status === 'decode') return empty('failed');
      return empty(status === 'ended' ? 'ended' : 'none');
    },
    async control(ref: string, action: StoryVideoAction): Promise<StoryVideoControl> {
      const h = host;
      if (!h || h.ref !== ref || !h.loaded || !storyVideoActions.includes(action)) throw new Error('story video failed');
      // Chained synchronously (before any await) so the host sees the commands in IPC order; a dead host rejects every queued one.
      if (h.queued >= maxQueuedControls) throw new Error('story video failed');
      h.queued++;
      const run = h.queue.catch(() => undefined).then(() => request(h, action, {})).finally(() => { h.queued--; });
      h.queue = run;
      const r = await run;
      return Object.freeze({ paused: r.paused, muted: r.muted });
    },
    stop,
    protect() { if (host) end(host, 'protected'); wipe(); current = ''; status = 'protected'; },
    outcome: () => status,
  });
}
