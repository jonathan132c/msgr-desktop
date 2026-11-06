import { maxImageBytes } from './attachment-thumbs.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaFrames } from './media-decoder.js';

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
 *   - failed: the worker failed (exit, hang, off-shape reply); asking again forks a fresh one.
 * A malformed ref, or one that is not a live message of a listed chat (the `live` port), throws (refused whole).
 */
export type AnimationState = 'ready' | 'none' | 'transport' | 'decrypt' | 'failed';
export type Animation = Readonly<{ state: AnimationState; frames: MediaFrames | null }>;
/** The first file of a message as attachments.ts keeps it (structural; attachments.ts owns the record). */
export type AnimationFile = Readonly<{ size: number; stored: boolean; contentType: string }>;
export interface AnimationPorts {
  live(messageRef: string): boolean;
  /** The message's attachment state as its row shows it and its first file; null when it is not an attachment message; throws off-schema. */
  record(messageRef: string): Readonly<{ state: string; file: AnimationFile }> | null;
  /** The file's whole plaintext opened in memory, null when no ciphertext is stored; throws when it does not open. */
  open(file: AnimationFile): Promise<Buffer | null>;
  media: Pick<MediaDecoder, 'frames'>;
}
const answer = (state: AnimationState, frames: MediaFrames | null = null): Animation => Object.freeze({ state, frames });

export async function animateImage(messageRef: string, ports: AnimationPorts): Promise<Animation> {
  if (typeof messageRef !== 'string' || !/^[0-9a-f]{32}$/.test(messageRef) || !ports.live(messageRef)) throw new Error('attachment refused');
  const r = ports.record(messageRef);
  if (!r) return answer('none');
  if (r.state === 'transport' || r.state === 'decrypt') return answer(r.state);
  if ((r.state !== 'ready' && r.state !== 'sent') || r.file.contentType !== 'image/gif' || !r.file.stored || r.file.size > maxImageBytes) return answer('none');
  let plain: Buffer | null;
  try { plain = await ports.open(r.file); } catch { return answer('decrypt'); }
  if (!plain) return answer('none');
  try {
    if (imageKind(plain.subarray(0, kindPrefix)) !== 'gif') return answer('none');
    let f: Awaited<ReturnType<MediaDecoder['frames']>>;
    try { f = await ports.media.frames(plain); } catch { return answer('failed'); }
    return f.ok && f.frames ? answer('ready', f.frames) : answer('none');
  } finally { plain.fill(0); }
}
