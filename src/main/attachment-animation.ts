import { maxImageBytes } from './attachment-thumbs.js';
import { imageKind, kindPrefix, MediaFramesBusy, type MediaDecoder, type MediaFrames } from './media-decoder.js';

/**
 * The inline GIF player's main-process side (MSGR-14.12-DESKTOP), reached only through attachments.ts animation() and the
 * attachments.animation capability (attachments-boundary.ts, which consults the window media protection BEFORE and AFTER
 * asking), modeled on attachment-viewer.ts. The frames are derived ON DEMAND and never stored: the message's stored ciphertext
 * is opened in main-process memory, handed to the isolated media worker (media-decoder.ts frames(): the worker sanitizes the
 * GIF and composites ONLY the sanitized bytes, every frame box-filtered within animEdge, all frames within animBudget), and
 * the plaintext is zeroed at once. Nothing plaintext is written, cached or logged; the renderer gets raw RGBA it paints with
 * putImageData (no image URL). States (never the original bytes as a fallback):
 *   - ready: the frames, their delays and the play count;
 *   - none: not a GIF (declared type other than image/gif: nothing is opened; or bytes that are not a GIF signature), past
 *     maxImageBytes, nothing stored yet, or the worker refused it (malformed / past its bounds);
 *   - transport / decrypt: the attachment's own distinct download failures, or a stored ciphertext that no longer opens (decrypt);
 *   - failed: the worker failed (exit, hang, off-shape reply); asking again forks a fresh one;
 *   - busy / cancelled: admission pressure or obsolete work, respectively; neither carries frames or changes file state.
 * A malformed ref, or one that is not a live message of a listed chat (the `live` port), throws (refused whole).
 */
export type AnimationState = 'ready' | 'none' | 'transport' | 'decrypt' | 'failed' | 'busy' | 'cancelled';
export type Animation = Readonly<{ state: AnimationState; frames: MediaFrames | null }>;
/** The first file of a message as attachments.ts keeps it (structural; attachments.ts owns the record). */
export type AnimationFile = Readonly<{ size: number; stored: boolean; contentType: string }>;
export interface AnimationPorts {
  live(messageRef: string): boolean;
  /** The message's attachment state as its row shows it and its first file; null when it is not an attachment message; throws off-schema. */
  record(messageRef: string): Readonly<{ state: string; file: AnimationFile; viewOnce?: boolean }> | null;
  /** The file's whole plaintext opened in memory, null when no ciphertext is stored; throws when it does not open. */
  open(file: AnimationFile, signal?: AbortSignal): Promise<Buffer | null>;
  media: Pick<MediaDecoder, 'frames'>;
}
const answer = (state: AnimationState, frames: MediaFrames | null = null): Animation => Object.freeze({ state, frames });

export async function animateImage(messageRef: string, ports: AnimationPorts, signal?: AbortSignal): Promise<Animation> {
  if (signal?.aborted) return answer('cancelled');
  if (typeof messageRef !== 'string' || !/^[0-9a-f]{32}$/.test(messageRef) || !ports.live(messageRef)) throw new Error('attachment refused');
  const r = ports.record(messageRef);
  if (!r || r.viewOnce === true) return answer('none'); // MSGR-14.14-DESKTOP: a view-once GIF never plays inline (view-once.ts is its only viewer)
  if (r.state === 'transport' || r.state === 'decrypt') return answer(r.state);
  if ((r.state !== 'ready' && r.state !== 'sent') || r.file.contentType !== 'image/gif' || !r.file.stored || r.file.size > maxImageBytes) return answer('none');
  let plain: Buffer | null;
  try { plain = await ports.open(r.file, signal); } catch { return answer(signal?.aborted ? 'cancelled' : 'decrypt'); }
  if (!plain) return answer('none');
  try {
    if (signal?.aborted) return answer('cancelled');
    if (imageKind(plain.subarray(0, kindPrefix)) !== 'gif') return answer('none');
    let f: Awaited<ReturnType<MediaDecoder['frames']>>;
    try { f = await ports.media.frames(plain, signal); } catch (error) { return answer(signal?.aborted ? 'cancelled' : error instanceof MediaFramesBusy ? 'busy' : 'failed'); }
    if (signal?.aborted) { if (f.ok) f.frames?.rgba.fill(0); return answer('cancelled'); }
    return f.ok && f.frames ? answer('ready', f.frames) : answer('none');
  } finally { plain.fill(0); }
}

/**
 * MSGR-11.130: admission precedes record reads, ciphertext reads and whole-file decryption. Two running loads retain their
 * slots UNTIL cleanup settles, even after cancellation. Eight FIFO waiters hold only refs/controllers, never file bytes.
 * Each load opens at most maxImageBytes (32 MiB); the decoder separately caps frame jobs/input and each answer to 16 MiB.
 * A running non-abortable store read/decode may drain; a queued cancellation never opens a file. No per-generation reset.
 */
export const maxAnimationLoads = 2, maxAnimationWaiting = 8;
export function createAnimationLoader(ports: AnimationPorts) {
  type Job = { messageRef: string; requestRef: string; abort: AbortController; resolve: (a: Animation) => void; reject: (e: unknown) => void };
  const live = new Map<string, Job>(), waiting: Job[] = [];
  let running = 0, stopped = false;
  const pump = () => {
    while (!stopped && running < maxAnimationLoads && waiting.length > 0) {
      const job = waiting.shift() as Job;
      running++;
      void animateImage(job.messageRef, ports, job.abort.signal).then((a) => {
        live.delete(job.requestRef); running--;
        if (job.abort.signal.aborted) { a.frames?.rgba.fill(0); job.resolve(answer('cancelled')); }
        else job.resolve(a);
        pump();
      }, (error: unknown) => { live.delete(job.requestRef); running--; job.reject(error); pump(); });
    }
  };
  const cancel = (requestRef: string) => {
    const job = live.get(requestRef);
    if (!job) return;
    job.abort.abort();
    const at = waiting.indexOf(job);
    if (at >= 0) { waiting.splice(at, 1); live.delete(requestRef); job.resolve(answer('cancelled')); }
  };
  return Object.freeze({
    load(messageRef: string, requestRef: string): Promise<Animation> {
      if (!/^[0-9a-f]{32}$/.test(messageRef) || !/^[0-9a-f]{32}$/.test(requestRef) || live.has(requestRef)) throw new Error('attachment refused');
      if (stopped) return Promise.resolve(answer('cancelled'));
      if (running >= maxAnimationLoads && waiting.length >= maxAnimationWaiting) return Promise.resolve(answer('busy'));
      return new Promise((resolve, reject) => {
        const job: Job = { messageRef, requestRef, abort: new AbortController(), resolve, reject };
        live.set(requestRef, job); waiting.push(job); pump();
      });
    },
    cancel,
    stop() { stopped = true; for (const ref of live.keys()) cancel(ref); },
  });
}
