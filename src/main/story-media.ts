import type { AttachmentRoutes, SignedTransfer } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import { fitsCap, openChunks, sealedDigest, sealedLength, yieldTurn, type AttachmentFile } from './attachments-codec.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaThumb } from './media-decoder.js';
import { maxStoryVideoBytes, type StoryVideoMeta, type StoryVideoOutput } from './story-video.js';
import type { DeviceAuth } from './unlink.js';

/**
 * A story's photo or video (MSGR-23.13-DESKTOP), main process only: the MSGR-14.10-DESKTOP attachment path re-derived for the
 * pointer a stored msgr-story/1 record keeps (stories.ts; its key never leaves the encrypted store or this process).
 *   - fetch: POST download-url + the signed GET (attachment-ports.ts, https only, bounded by the pointer's sealed length).
 *   - verify BEFORE decrypt: the ciphertext's SHA-256 must equal the pointer's digest (attachments-codec.ts sealedDigest);
 *     then every chunk is opened one at a time (tag and final flag checked, each chunk zeroed) into ONE plaintext buffer of
 *     exactly the declared size, yielding between chunks.
 *   - decode: a photo only as a JPEG / PNG / GIF by signature (media-decoder.ts imageKind) of at most maxImageBytes, and ONLY
 *     in the isolated media worker (view(): sanitized, then decoded box-filtered to <= viewEdge RGBA); a video only as an ISO
 *     base-media file ('ftyp' at offset 4) of at most maxStoryVideoBytes, and ONLY in the isolated story video host
 *     (story-video.ts / story-video-electron.ts: a fresh sandboxed process per video, handed one exact copy). The plaintext is
 *     zeroed on every path, success or not; nothing plaintext is written, cached or logged, and the ciphertext is not stored
 *     either (asked again, it is fetched again), so this adds no stored format.
 *   - states: ready | none (not decodable, nothing to fetch) | transport (no auth, the routes or the transfer failed) | decrypt
 *     (digest mismatch, a chunk that does not open, a wrong length; DISTINCT from transport) | failed (the worker / host
 *     failed). Single-flight like attachment-viewer.ts: one view at a time, later asks FIFO.
 * The window media protection is the caller's (stories-viewer-boundary.ts consults it before AND after).
 */
export type StoryMediaState = 'ready' | 'none' | 'transport' | 'decrypt' | 'failed';
export type StoryMediaAnswer = Readonly<{ state: StoryMediaState; view: MediaThumb | null }>;
/** A loaded video: its host (paused, unmuted) and what it decoded; the caller owns stop(). */
export type StoryVideoAnswer = Readonly<{ state: StoryMediaState; output: StoryVideoOutput | null; meta: StoryVideoMeta | null }>;
export interface StoryMediaPorts {
  /** This linked device's auth, or null when not linked. */
  auth(): DeviceAuth | null;
  routes: Pick<AttachmentRoutes, 'downloadUrl'>;
  transfer: Pick<SignedTransfer, 'get'>;
  media: Pick<MediaDecoder, 'view'>;
  /** A fresh isolated story video host (main.ts: story-video-electron.ts electronStoryVideo). */
  video(): StoryVideoOutput;
}
export interface StoryMedia {
  view(file: AttachmentFile): Promise<StoryMediaAnswer>;
  video(file: AttachmentFile): Promise<StoryVideoAnswer>;
  /** Aborts an in-flight transfer; later asks answer `transport`. */
  stop(): void;
}
const answer = (state: StoryMediaState, view: MediaThumb | null = null): StoryMediaAnswer => Object.freeze({ state, view });
const noVideo = (state: StoryMediaState): StoryVideoAnswer => Object.freeze({ state, output: null, meta: null });
export const isStoryPhoto = (file: AttachmentFile) => file.contentType.toLowerCase().startsWith('image/');
export const isStoryVideo = (file: AttachmentFile) => file.contentType.toLowerCase().startsWith('video/');

/** The pointer's ciphertext opened into one buffer of exactly file.size bytes (each chunk zeroed), else throws (buffer zeroed). */
async function openStory(sealed: Buffer, file: AttachmentFile): Promise<Buffer> {
  const key = Buffer.from(file.key), nonce = Buffer.from(file.nonce), plain = Buffer.alloc(file.size);
  let at = 0;
  try {
    for (const part of openChunks(key, nonce, sealed)) {
      const fits = at + part.length <= plain.length;
      if (fits) part.copy(plain, at);
      at += part.length; part.fill(0);
      if (!fits) throw new Error('story media unreadable');
      await yieldTurn();
    }
    if (at !== plain.length) throw new Error('story media unreadable');
    return plain;
  } catch (error) { plain.fill(0); throw error; } finally { key.fill(0); nonce.fill(0); }
}

export function createStoryMedia(ports: StoryMediaPorts): StoryMedia {
  const aborts = new AbortController();
  let tail: Promise<unknown> = Promise.resolve();
  /** Fetched, verified BEFORE decryption and opened: the plaintext (the caller zeroes it), else the failure state. */
  const fetchOpen = async (file: AttachmentFile): Promise<Buffer | StoryMediaState> => {
    const auth = ports.auth();
    if (!auth || aborts.signal.aborted) return 'transport';
    let sealed: Buffer;
    try { sealed = await ports.transfer.get(await ports.routes.downloadUrl(auth, file.attachmentId), sealedLength(file.size), aborts.signal); } catch { return 'transport'; }
    if (sealed.length !== sealedLength(file.size) || !(await sealedDigest(sealed)).equals(file.digest)) return 'decrypt';
    try { return await openStory(sealed, file); } catch { return 'decrypt'; }
  };
  const viewOnce = async (file: AttachmentFile): Promise<StoryMediaAnswer> => {
    if (!isStoryPhoto(file) || file.size === 0 || file.size > maxImageBytes || !fitsCap(file.size)) return answer('none');
    const plain = await fetchOpen(file);
    if (typeof plain === 'string') return answer(plain);
    try {
      const kind = imageKind(plain.subarray(0, kindPrefix));
      if (kind !== 'jpeg' && kind !== 'png' && kind !== 'gif') return answer('none');
      let v: Awaited<ReturnType<MediaDecoder['view']>>;
      try { v = await ports.media.view(plain); } catch { return answer('failed'); }
      return v.ok && v.view ? answer('ready', v.view) : answer('none');
    } finally { plain.fill(0); }
  };
  const videoOnce = async (file: AttachmentFile): Promise<StoryVideoAnswer> => {
    if (!isStoryVideo(file) || file.size < 12 || file.size > maxStoryVideoBytes || !fitsCap(file.size)) return noVideo('none');
    const plain = await fetchOpen(file);
    if (typeof plain === 'string') return noVideo(plain);
    let output: StoryVideoOutput | null = null;
    try {
      if (plain.toString('latin1', 4, 8) !== 'ftyp') return noVideo('none');
      try { output = ports.video(); } catch { return noVideo('failed'); }
      const meta = await output.load(plain);
      return Object.freeze({ state: 'ready' as const, output, meta });
    } catch { output?.stop(); return noVideo('failed'); } finally { plain.fill(0); }
  };
  const queued = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
  return Object.freeze({
    view: (file: AttachmentFile) => queued(() => viewOnce(file)),
    video: (file: AttachmentFile) => queued(() => videoOnce(file)),
    stop: () => aborts.abort(),
  });
}
