import { maxImageBytes } from './attachment-thumbs.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaThumb } from './media-decoder.js';

/**
 * The image viewer's main-process side (MSGR-14.11-DESKTOP), reached only through attachments.ts image() and the
 * attachments.image capability (attachments-boundary.ts, which consults the window media protection BEFORE and AFTER asking).
 * A viewer image is derived ON DEMAND and never stored: the message's stored ciphertext (the encrypted device store) is
 * opened in main-process memory, handed to the isolated media worker (media-decoder.ts view(): the worker sanitizes it and
 * decodes ONLY the sanitized bytes, box-filtered to a long edge of at most viewEdge), and the plaintext is zeroed at once.
 * Nothing plaintext is written, cached or logged; the renderer gets raw RGBA it paints with putImageData (no image URL).
 * States (never the original bytes as a fallback):
 *   - ready: the rendition;
 *   - none: not an image this build decodes (not a JPEG/PNG, past maxImageBytes, progressive JPEG / interlaced PNG / more
 *     than 24 MP: the image-decode.ts named gap), nothing stored yet, or the worker refused it;
 *   - transport / decrypt: the attachment's own distinct download failures (a persisted `downloading` with no download
 *     behind it reads transport), or a stored ciphertext that no longer opens (decrypt);
 *   - failed: the worker failed (exit, hang, off-shape reply); asking again forks a fresh one.
 * A malformed ref, or one that is not a live message of a listed chat (the `live` port), throws (refused whole).
 */
export type ViewState = 'ready' | 'none' | 'transport' | 'decrypt' | 'failed';
export type ViewImage = Readonly<{ state: ViewState; view: MediaThumb | null }>;
/** The first file of a message as attachments.ts keeps it (structural; attachments.ts owns the record). */
export type ViewFile = Readonly<{ size: number; stored: boolean }>;
export interface ViewerPorts {
  live(messageRef: string): boolean;
  /** The message's attachment state as its row shows it and its first file; null when it is not an attachment message; throws off-schema. */
  record(messageRef: string): Readonly<{ state: string; file: ViewFile; viewOnce?: boolean }> | null;
  /** The file's whole plaintext opened in memory, null when no ciphertext is stored; throws when it does not open. */
  open(file: ViewFile): Promise<Buffer | null>;
  media: Pick<MediaDecoder, 'view'>;
}
const answer = (state: ViewState, view: MediaThumb | null = null): ViewImage => Object.freeze({ state, view });

export async function viewImage(messageRef: string, ports: ViewerPorts): Promise<ViewImage> {
  if (typeof messageRef !== 'string' || !/^[0-9a-f]{32}$/.test(messageRef) || !ports.live(messageRef)) throw new Error('attachment refused');
  const r = ports.record(messageRef);
  // MSGR-14.14-DESKTOP: a view-once file opens ONLY in view-once.ts's protected viewer: never decoded here, its file never opened.
  if (!r || r.viewOnce === true) return answer('none');
  if (r.state === 'transport' || r.state === 'decrypt') return answer(r.state);
  if ((r.state !== 'ready' && r.state !== 'sent') || !r.file.stored || r.file.size > maxImageBytes) return answer('none');
  let plain: Buffer | null;
  try { plain = await ports.open(r.file); } catch { return answer('decrypt'); }
  if (!plain) return answer('none');
  try {
    const kind = imageKind(plain.subarray(0, kindPrefix));
    // MSGR-14.12-DESKTOP: a GIF's viewer picture is its first frame (the worker's view() of the sanitized GIF).
    if (kind !== 'jpeg' && kind !== 'png' && kind !== 'gif') return answer('none');
    let v: Awaited<ReturnType<MediaDecoder['view']>>;
    try { v = await ports.media.view(plain); } catch { return answer('failed'); }
    return v.ok && v.view ? answer('ready', v.view) : answer('none');
  } finally { plain.fill(0); }
}

/**
 * MSGR-11.84: single-flight admission BEFORE any record read, ciphertext read or whole-file decryption. One viewImage() runs
 * at a time; later asks wait in FIFO order holding only their message ref, so a whole plaintext (up to maxImageBytes) is
 * opened only once the previous view has settled (decoded, its plaintext zeroed), and concurrent asks never pile up
 * plaintext buffers ahead of the decoder's one-request queue. No new state: the answers are viewImage()'s, unchanged; a
 * malformed or non-live ref is still refused at once (and again when its turn comes, should the message have gone).
 */
export function createImageViewer(ports: ViewerPorts) {
  let tail: Promise<unknown> = Promise.resolve();
  return Object.freeze({
    view(messageRef: string): Promise<ViewImage> {
      if (typeof messageRef !== 'string' || !/^[0-9a-f]{32}$/.test(messageRef) || !ports.live(messageRef)) return Promise.reject(new Error('attachment refused'));
      const run = tail.then(() => viewImage(messageRef, ports));
      tail = run.catch(() => undefined);
      return run;
    },
  });
}
