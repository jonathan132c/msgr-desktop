/**
 * The isolated media decoder's main-process side (MSGR-14.20-DESKTOP): the typed msgr-media-decode/1 protocol over a channel
 * to ONE separate process (main.ts forks dist/main/media-worker.js as an Electron utilityProcess; the tests drive the same worker
 * code, media-worker.ts prepareMedia(), through an in-process MediaChannel with structured-cloned messages). Image bytes are parsed, sanitized (image-metadata.ts) and decoded
 * (image-decode.ts) ONLY there: the main process, which holds the device store and every key, never parses or decodes an
 * image, and the worker is handed nothing but the image bytes (no key, store, path, network port or credential; main.ts forks
 * it with an environment of one marker variable and nothing inherited: mediaWorkerEnv). The main process only:
 *   - decides by the first bytes' signature (imageKind, no parsing) whether an attachment is an image that must go through
 *     the worker;
 *   - re-checks every reply's SHAPE before using it (the right id and protocol version, a known format, sanitized bytes no
 *     longer than the input that start with that format's signature, positive dimensions, a thumbnail within thumbEdge whose
 *     RGBA length matches); anything else is a failure, never trusted;
 *   - bounds every request (timeoutMs: a hang is killed and fails) and restarts the worker lazily after it exits.
 * A failure (exit, crash, timeout, off-shape reply) rejects prepare(): the caller treats it as transient, never as "send the
 * original". Nothing here logs.
 * MSGR-14.11-DESKTOP: a request with purpose 'view' asks for the image viewer's rendition instead: the worker sanitizes the
 * bytes and decodes them box-filtered to a long edge of at most viewEdge, answering {view} (null when this build does not
 * decode that kind) and NO bytes; checkViewReply() re-derives that reply's shape the same way (view() rejects otherwise).
 * MSGR-14.12-DESKTOP: a GIF (GIF87a / GIF89a signature) goes through the worker like a JPEG/PNG: format 'gif', sanitized by
 * image-gif.ts there (comments, plain text, XMP and every other application block dropped; NETSCAPE looping kept), its
 * thumbnail and viewer rendition its first frame. A request with purpose 'frames' asks for the inline player's frames:
 * every frame composited and box-filtered to a long edge of at most animEdge, all together within animBudget bytes of RGBA,
 * at most gifMaxFrames, each with its delay, plus the play count ({frames}, null when not a GIF; NO bytes);
 * checkFramesReply() re-derives that reply against these bounds (frames() rejects otherwise).
 * MSGR-14.16-DESKTOP: a request with purpose 'preview' hands the worker a fetched web page (link-preview-ports.ts) to read as
 * text (link-preview-html.ts); preview() answers only {title, description} (each a string of at most maxPreviewField code units,
 * or null) and checkPreviewReply() re-derives that (no bytes, nothing else). A crash, hang or off-shape reply rejects like
 * every request: the main process never parses the page itself.
 * MSGR-23.21-DESKTOP: a request with purpose 'video' hands the worker a picked story video (at most videoMaxBytes, the attachment cap)
 * to read the CONTAINER'S duration from (video-meta.ts, metadata only, no frame decoded); video() answers only {durationMs, width,
 * height, contentType} and checkVideoReply() re-derives that (no bytes, a closed content type, a positive safe-integer duration, sizes
 * within videoMaxEdge). The main process never parses the container itself.
 */
export const mediaProtocol = 'msgr-media-decode/1';
/** MSGR-23.21-DESKTOP: a story video's bounds in a worker request / reply (mirror attachments-codec.ts attachmentMaxBytes and video-meta.ts's 32-bit tkhd integer part, pinned equal by a test). */
export const videoMaxBytes = 104_857_600, videoMaxEdge = 65_535;
/** The thumbnail long edge (mirrors image-decode.ts thumbEdge, which the worker owns; a test pins the two equal). */
export const thumbEdge = 160;
/** The viewer rendition's long edge (MSGR-14.11-DESKTOP; mirrors image-decode.ts viewEdge, pinned equal by a test). */
export const viewEdge = 1600;
/** MSGR-14.12-DESKTOP: the inline GIF player's bounds (mirror image-gif.ts animEdge / animBudget / gifMaxFrames / minDelayMs / maxDelayMs / maxPlays, pinned equal by a test). */
export const animEdge = 160, animBudget = 16 * 1_048_576, gifMaxFrames = 500, minDelayMs = 20, maxDelayMs = 655_350, maxPlays = 65_536;
/** One request's bound: a decode that takes longer is killed. */
export const mediaTimeoutMs = 15_000;
/** MSGR-11.130: active + queued GIF jobs retain at most two 32 MiB inputs. Other purposes keep their existing FIFO order. */
export const maxFrameJobs = 2, maxFrameInput = 32 * 1_048_576, maxFrameInputs = 64 * 1_048_576;
/** Admission pressure is distinct from a worker failure; only the main service translates it to an IPC state. */
export class MediaFramesBusy extends Error { constructor() { super('media frames busy'); } }
export type MediaFormat = 'jpeg' | 'png' | 'gif';
export type MediaRequest = Readonly<{ v: typeof mediaProtocol; id: number; bytes: Uint8Array; purpose?: 'view' | 'frames' | 'preview' | 'video' }>;
/** MSGR-23.21-DESKTOP: a picked story video's container facts (video-meta.ts): never the video bytes. */
export type MediaVideo = Readonly<{ durationMs: number; width: number; height: number; contentType: 'video/mp4' | 'video/quicktime' }>;
export type MediaVideoReply = Readonly<{ v: typeof mediaProtocol; id: number; ok: true; video: MediaVideo }>
  | Readonly<{ v: typeof mediaProtocol; id: number; ok: false; reason: 'unsupported' | 'malformed' }>;
export type MediaVideoResult = Readonly<{ ok: true; video: MediaVideo }> | Readonly<{ ok: false; reason: 'unsupported' | 'malformed' }>;
/** MSGR-14.16-DESKTOP: a preview field's bound in a worker reply (mirrors link-preview-html.ts maxPreviewField, pinned equal by a test). */
export const maxPreviewField = 1000;
export type MediaPreview = Readonly<{ title: string | null; description: string | null }>;
export type MediaThumb = Readonly<{ width: number; height: number; rgba: Uint8Array }>;
/** MSGR-14.12-DESKTOP: every frame at one size, concatenated (width x height x 4 bytes each), its delays (ms) and play count (0 = forever). */
export type MediaFrames = Readonly<{ width: number; height: number; plays: number; delays: readonly number[]; rgba: Uint8Array }>;
type Refusal = Readonly<{ v: typeof mediaProtocol; id: number; ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;
export type MediaReply = Readonly<{ v: typeof mediaProtocol; id: number; ok: true; format: MediaFormat; bytes: Uint8Array; width: number; height: number; thumb: MediaThumb | null }>
  | Refusal;
/** The worker's answer to a purpose 'view' request (MSGR-14.11-DESKTOP): the rendition only, never the image bytes. */
export type MediaViewReply = Readonly<{ v: typeof mediaProtocol; id: number; ok: true; view: MediaThumb | null }> | Refusal;
/** The worker's answer to a purpose 'frames' request (MSGR-14.12-DESKTOP): the player's frames only, never the image bytes. */
export type MediaFramesReply = Readonly<{ v: typeof mediaProtocol; id: number; ok: true; frames: MediaFrames | null }> | Refusal;
/** The worker's answer to a purpose 'preview' request (MSGR-14.16-DESKTOP): the page's title / description only, never its bytes. */
export type MediaPreviewReply = Readonly<{ v: typeof mediaProtocol; id: number; ok: true; preview: MediaPreview }> | Refusal;
export type MediaResult = Readonly<{ ok: true; format: MediaFormat; bytes: Uint8Array; width: number; height: number; thumb: MediaThumb | null }>
  | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;
export type MediaViewResult = Readonly<{ ok: true; view: MediaThumb | null }> | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;
export type MediaFramesResult = Readonly<{ ok: true; frames: MediaFrames | null }> | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;
/** A live connection to one worker process: post a request, hear replies and its exit, kill it. */
export interface MediaChannel {
  post(request: MediaRequest): void;
  onMessage(fn: (message: unknown) => void): void;
  onExit(fn: () => void): void;
  kill(): void;
}
/** The part of an Electron UtilityProcess the channel uses (structural: this module imports nothing). */
export interface UtilityChild {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}
/** The worker's whole environment: one non-secret marker. NEVER `{}`: Electron 45 treats an empty env as "inherit the main process's" (the probe measured every parent variable, tokens included, in a worker forked with env {}). */
export const mediaWorkerEnv = Object.freeze({ MSGR_MEDIA_WORKER: '1' });
/** main.ts's fork options: the worker's own service name, no stdio and an environment of only mediaWorkerEnv (a fresh object per fork). */
export const mediaWorkerForkOptions = () => ({ serviceName: 'msgr-media-decoder', stdio: 'ignore' as const, env: { ...mediaWorkerEnv } });
/** The MediaChannel over one forked utility process (main.ts spawnMediaWorker; test/media-isolation.test.mjs drives it). */
export function utilityChannel(child: UtilityChild): MediaChannel {
  return { post: (request) => { child.postMessage(request); }, onMessage: (fn) => { child.on('message', fn); }, onExit: (fn) => { child.on('exit', () => fn()); },
    kill: () => { child.kill(); } };
}
export interface MediaDecoder {
  /** The sanitized image + its dimensions and thumbnail, or why the worker refused it; rejects on any transport failure. */
  prepare(bytes: Uint8Array): Promise<MediaResult>;
  /** MSGR-14.11-DESKTOP: the viewer rendition (long edge <= viewEdge) of the SANITIZED image, or why the worker refused it; rejects like prepare(). */
  view(bytes: Uint8Array): Promise<MediaViewResult>;
  /** MSGR-14.12-DESKTOP: the inline player's frames of the SANITIZED GIF (bounded by animEdge / animBudget / gifMaxFrames), or why the worker refused it; rejects like prepare(). */
  frames(bytes: Uint8Array, signal?: AbortSignal): Promise<MediaFramesResult>;
  /** MSGR-14.16-DESKTOP: the title / description of a fetched page, read as text in the worker; rejects on any failure (a refusal too). */
  preview(page: Uint8Array): Promise<MediaPreview>;
  /** MSGR-23.21-DESKTOP: a picked story video's duration / size / MIME word, read from its container in the worker; rejects like prepare() (also past videoMaxBytes). */
  video(bytes: Uint8Array): Promise<MediaVideoResult>;
  stop(): void;
}

const jpegSig = [0xff, 0xd8, 0xff], pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const has = (b: Uint8Array, sig: readonly number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
/** MSGR-14.12-DESKTOP: GIF87a / GIF89a. */
const isGifSig = (b: Uint8Array) => b.length >= 6 && text(b, 0, 4) === 'GIF8' && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61;
/** ISO-BMFF brands of HEIF / AVIF / JPEG XL (MSGR-11.83-DESKTOP: heif, mif2, avio, jxl). */
const heifBrands = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis', 'heif', 'mif2', 'avio', 'jxl '];
/**
 * MSGR-11.83-DESKTOP: an ftyp box whose major brand (byte 8) or any compatible brand (from byte 16 to the box's declared
 * size, never past the bytes given) is a HEIF / AVIF / JPEG XL brand.
 */
function heifFtyp(b: Uint8Array): boolean {
  if (b.length < 12 || text(b, 4, 4) !== 'ftyp') return false;
  if (heifBrands.includes(text(b, 8, 4))) return true;
  const size = (((b[0] as number) << 24) >>> 0) + ((b[1] as number) << 16) + ((b[2] as number) << 8) + (b[3] as number);
  for (let at = 16, end = Math.min(size, b.length); at + 4 <= end; at += 4) if (heifBrands.includes(text(b, at, 4))) return true;
  return false;
}
/** MSGR-11.83-DESKTOP: a bare JPEG XL codestream, and the 12-byte JPEG XL container signature box. */
const jxlCodestream = [0xff, 0x0a], jxlContainer = [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a];
/**
 * Bytes needed to tell: imageKind() of fewer is only final when the whole file is that short. MSGR-11.83-DESKTOP: 64, so an
 * ftyp box's first 12 compatible brands are read too (16 reached only the major brand).
 */
export const kindPrefix = 64;
/**
 * The attachment's kind by its signature only: `jpeg` / `png` / (MSGR-14.12-DESKTOP) `gif` go through the worker; `other` is
 * an image container that can carry Exif/XMP with no sanitizer in this build (TIFF, WebP, HEIF/AVIF, MSGR-11.83-DESKTOP JPEG
 * XL: refused, never sent unchanged); null is not an image. Kept identical to image-metadata.ts imageFormat (the worker's
 * list; test/image-metadata.test.mjs MSGR-11.83 N3 / N6 pin the two together). An ISO-BMFF file is HEIF/AVIF/JPEG XL by its
 * major OR a compatible brand; a compatible brand past kindPrefix (an ftyp box listing more than 12) is a named gap.
 */
export function imageKind(prefix: Uint8Array): MediaFormat | 'other' | null {
  if (has(prefix, jpegSig)) return 'jpeg';
  if (has(prefix, pngSig)) return 'png';
  if (isGifSig(prefix)) return 'gif';
  if (has(prefix, [0x49, 0x49, 0x2a, 0x00]) || has(prefix, [0x4d, 0x4d, 0x00, 0x2a])) return 'other';
  if (prefix.length >= 12 && text(prefix, 0, 4) === 'RIFF' && text(prefix, 8, 4) === 'WEBP') return 'other';
  if (heifFtyp(prefix)) return 'other';
  if (has(prefix, jxlCodestream) || has(prefix, jxlContainer)) return 'other';
  return null;
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const dim = (v: unknown, max: number) => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= max;
/** The reply's shape re-derived against the request; null when anything does not fit (the reply is then not used). */
export function checkReply(reply: unknown, id: number, input: Uint8Array): MediaResult | null {
  if (!isObject(reply) || reply.v !== mediaProtocol || reply.id !== id || typeof reply.ok !== 'boolean') return null;
  if (!reply.ok) return reply.reason === 'not-image' || reply.reason === 'unsupported' || reply.reason === 'malformed' ? { ok: false, reason: reply.reason } : null;
  const { format, bytes, width, height, thumb } = reply;
  if ((format !== 'jpeg' && format !== 'png' && format !== 'gif') || !(bytes instanceof Uint8Array) || bytes.length > input.length
    || !(format === 'gif' ? isGifSig(bytes) : has(bytes, format === 'jpeg' ? jpegSig : pngSig))) return null;
  if (!dim(width, 0x7fffffff) || !dim(height, 0x7fffffff)) return null;
  let checked: MediaThumb | null = null;
  if (thumb !== null) {
    if (!isObject(thumb) || !dim(thumb.width, thumbEdge) || !dim(thumb.height, thumbEdge) || !(thumb.rgba instanceof Uint8Array)
      || thumb.rgba.length !== (thumb.width as number) * (thumb.height as number) * 4) return null;
    checked = { width: thumb.width as number, height: thumb.height as number, rgba: thumb.rgba as Uint8Array };
  }
  return { ok: true, format, bytes, width: width as number, height: height as number, thumb: checked };
}
/** MSGR-14.11-DESKTOP: a purpose 'view' reply re-derived: the right id/protocol, no image bytes, a rendition within viewEdge whose RGBA length matches. */
export function checkViewReply(reply: unknown, id: number): MediaViewResult | null {
  if (!isObject(reply) || reply.v !== mediaProtocol || reply.id !== id || typeof reply.ok !== 'boolean') return null;
  if (!reply.ok) return reply.reason === 'not-image' || reply.reason === 'unsupported' || reply.reason === 'malformed' ? { ok: false, reason: reply.reason } : null;
  const view = reply.view;
  if ('bytes' in reply || view === undefined) return null;
  if (view === null) return { ok: true, view: null };
  if (!isObject(view) || !dim(view.width, viewEdge) || !dim(view.height, viewEdge) || !(view.rgba instanceof Uint8Array)
    || view.rgba.length !== (view.width as number) * (view.height as number) * 4) return null;
  return { ok: true, view: { width: view.width as number, height: view.height as number, rgba: view.rgba as Uint8Array } };
}
const inRange = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;
/**
 * MSGR-14.12-DESKTOP: a purpose 'frames' reply re-derived: the right id/protocol, no image bytes, a size within animEdge, 1..gifMaxFrames
 * delays each within minDelayMs..maxDelayMs, a play count within 0..maxPlays, and RGBA of exactly width x height x 4 per frame,
 * within animBudget. Anything else is null (the worker is then killed, never trusted).
 */
export function checkFramesReply(reply: unknown, id: number): MediaFramesResult | null {
  if (!isObject(reply) || reply.v !== mediaProtocol || reply.id !== id || typeof reply.ok !== 'boolean') return null;
  if (!reply.ok) return reply.reason === 'not-image' || reply.reason === 'unsupported' || reply.reason === 'malformed' ? { ok: false, reason: reply.reason } : null;
  const f = reply.frames;
  if ('bytes' in reply || f === undefined) return null;
  if (f === null) return { ok: true, frames: null };
  if (!isObject(f) || !dim(f.width, animEdge) || !dim(f.height, animEdge) || !inRange(f.plays, 0, maxPlays) || !Array.isArray(f.delays)
    || f.delays.length < 1 || f.delays.length > gifMaxFrames || !f.delays.every((d) => inRange(d, minDelayMs, maxDelayMs)) || !(f.rgba instanceof Uint8Array)
    || f.rgba.length !== (f.width as number) * (f.height as number) * 4 * f.delays.length || f.rgba.length > animBudget) return null;
  return { ok: true, frames: { width: f.width as number, height: f.height as number, plays: f.plays as number, delays: [...f.delays as number[]], rgba: f.rgba } };
}

/**
 * MSGR-23.21-DESKTOP: a purpose 'video' reply re-derived: the right id/protocol, no bytes, exactly {durationMs, width, height,
 * contentType}: a positive safe-integer duration, 0..videoMaxEdge sizes (0 = the file names none) and a closed content type; a refusal
 * names `unsupported` or `malformed` only. Anything else is null (the worker is then killed, never trusted).
 */
export function checkVideoReply(reply: unknown, id: number): MediaVideoResult | null {
  if (!isObject(reply) || reply.v !== mediaProtocol || reply.id !== id || typeof reply.ok !== 'boolean' || 'bytes' in reply) return null;
  if (!reply.ok) return reply.reason === 'unsupported' || reply.reason === 'malformed' ? { ok: false, reason: reply.reason } : null;
  const v = reply.video;
  if (!isObject(v) || Object.keys(v).sort().join() !== 'contentType,durationMs,height,width' || !inRange(v.durationMs, 1, Number.MAX_SAFE_INTEGER)
    || !inRange(v.width, 0, videoMaxEdge) || !inRange(v.height, 0, videoMaxEdge) || (v.contentType !== 'video/mp4' && v.contentType !== 'video/quicktime')) return null;
  return { ok: true, video: { durationMs: v.durationMs as number, width: v.width as number, height: v.height as number, contentType: v.contentType } };
}

const previewField = (v: unknown) => v === null || (typeof v === 'string' && v.length <= maxPreviewField);
/** MSGR-14.16-DESKTOP: a purpose 'preview' reply re-derived: the right id/protocol, ok, no bytes, exactly {title, description} each a bounded string or null. */
export function checkPreviewReply(reply: unknown, id: number): MediaPreview | null {
  if (!isObject(reply) || reply.v !== mediaProtocol || reply.id !== id || reply.ok !== true || 'bytes' in reply) return null;
  const p = reply.preview;
  if (!isObject(p) || Object.keys(p).sort().join() !== 'description,title' || !previewField(p.title) || !previewField(p.description)) return null;
  return Object.freeze({ title: p.title as string | null, description: p.description as string | null });
}

/**
 * The decoder over `spawn` (a fresh channel to a new worker process, called lazily and again after an exit). Requests are
 * answered in order, one at a time, each bounded by timeoutMs on `timer` (default: an unref'd setTimeout).
 */
export function createMediaDecoder(spawn: () => MediaChannel, options: { timeoutMs?: number; timer?: (fn: () => void, ms: number) => () => void } = {}): MediaDecoder {
  const timeoutMs = options.timeoutMs ?? mediaTimeoutMs;
  const timer = options.timer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  type Purpose = 'prepare' | 'view' | 'frames' | 'preview' | 'video';
  type Job = { bytes: Uint8Array | null; size: number; purpose: Purpose; signal?: AbortSignal; detach: () => void;
    resolve: (r: unknown) => void; reject: (e: Error) => void };
  const queue: Job[] = [];
  let channel: MediaChannel | null = null, next = 1, stopped = false, frameJobs = 0, frameBytes = 0;
  let pending: { id: number; job: Job; cancel: () => void } | null = null;
  const checks: Record<Purpose, (reply: unknown, id: number, input: Uint8Array) => unknown> = { prepare: checkReply,
    view: (reply, id) => checkViewReply(reply, id), frames: (reply, id) => checkFramesReply(reply, id), preview: (reply, id) => checkPreviewReply(reply, id),
    video: (reply, id) => checkVideoReply(reply, id) };
  const finish = (job: Job, error: Error | null, result?: unknown) => {
    job.detach(); job.detach = () => undefined; job.signal = undefined; job.bytes = null;
    if (job.purpose === 'frames') { frameJobs--; frameBytes -= job.size; }
    if (error) job.reject(error); else job.resolve(result);
    queueMicrotask(pump);
  };
  const fail = (error: Error) => { const p = pending; pending = null; if (p) { p.cancel(); finish(p.job, error); } };
  // Only worker-owned returned pixels are erased here. Input belongs to the caller, which zeroes it after settlement.
  const eraseFrames = (message: unknown) => {
    if (isObject(message) && isObject(message.frames) && message.frames.rgba instanceof Uint8Array) message.frames.rgba.fill(0);
  };
  const discardChannel = (c: MediaChannel) => { if (channel === c) channel = null; c.kill(); };
  const open = (): MediaChannel => {
    if (channel) return channel;
    const c = spawn();
    c.onMessage((message) => {
      const p = pending;
      if (!p || channel !== c) { eraseFrames(message); return; }
      // A duplicate/late reply to a drained request cannot fail (or satisfy) a newer request on this channel.
      if (isObject(message) && Number.isSafeInteger(message.id) && (message.id as number) < p.id) { eraseFrames(message); return; }
      const result = checks[p.job.purpose](message, p.id, p.job.bytes as Uint8Array);
      pending = null; p.cancel();
      if (result === null) { eraseFrames(message); discardChannel(c); finish(p.job, new Error('media reply refused')); }
      else if (p.job.signal?.aborted) { eraseFrames(message); finish(p.job, new Error('media request cancelled')); }
      else finish(p.job, null, result);
    });
    c.onExit(() => { if (channel === c) { channel = null; fail(new Error('media worker exited')); } });
    channel = c;
    return c;
  };
  function pump() {
    if (stopped || pending || queue.length === 0) return;
    const job = queue.shift() as Job;
    if (job.signal?.aborted) { finish(job, new Error('media request cancelled')); return; }
    let c: MediaChannel;
    try { c = open(); } catch { finish(job, new Error('media worker unavailable')); return; }
    const id = next++;
    pending = { id, job, cancel: () => undefined };
    try {
      const cancel = timer(() => { if (pending?.id === id) { discardChannel(c); fail(new Error('media worker timed out')); } }, timeoutMs);
      if (pending?.id !== id) { cancel(); return; }
      pending.cancel = cancel;
      const bytes = job.bytes as Uint8Array, purpose = job.purpose;
      c.post(purpose === 'prepare' ? { v: mediaProtocol, id, bytes } : { v: mediaProtocol, id, bytes, purpose });
    } catch { discardChannel(c); fail(new Error('media worker unavailable')); }
  }
  const enqueue = (bytes: Uint8Array, purpose: Purpose, signal?: AbortSignal) => {
    if (!(bytes instanceof Uint8Array)) return Promise.reject(new Error('media refused'));
    if (stopped) return Promise.reject(new Error('media decoder stopped'));
    if (signal?.aborted) return Promise.reject(new Error('media request cancelled'));
    if (purpose === 'frames' && (bytes.length > maxFrameInput || frameJobs >= maxFrameJobs || frameBytes + bytes.length > maxFrameInputs)) {
      return Promise.reject(new MediaFramesBusy());
    }
    if (purpose === 'video' && bytes.length > videoMaxBytes) return Promise.reject(new Error('media refused'));
    return new Promise<unknown>((resolve, reject) => {
      const job: Job = { bytes, size: bytes.length, purpose, signal, resolve, reject, detach: () => undefined };
      if (purpose === 'frames') { frameJobs++; frameBytes += bytes.length; }
      const abort = () => {
        const at = queue.indexOf(job);
        // Active work drains under its existing deadline; cancellation never forks a replacement worker.
        if (at >= 0) { queue.splice(at, 1); finish(job, new Error('media request cancelled')); }
      };
      signal?.addEventListener('abort', abort, { once: true });
      job.detach = () => signal?.removeEventListener('abort', abort);
      queue.push(job); queueMicrotask(pump);
    });
  };
  return Object.freeze({
    prepare: (bytes: Uint8Array) => enqueue(bytes, 'prepare') as Promise<MediaResult>,
    view: (bytes: Uint8Array) => enqueue(bytes, 'view') as Promise<MediaViewResult>,
    frames: (bytes: Uint8Array, signal?: AbortSignal) => enqueue(bytes, 'frames', signal) as Promise<MediaFramesResult>,
    preview: (page: Uint8Array) => enqueue(page, 'preview') as Promise<MediaPreview>,
    video: (bytes: Uint8Array) => enqueue(bytes, 'video') as Promise<MediaVideoResult>,
    stop() {
      stopped = true;
      const c = channel; channel = null;
      fail(new Error('media decoder stopped'));
      for (const job of queue.splice(0)) finish(job, new Error('media decoder stopped'));
      c?.kill();
    },
  });
}
