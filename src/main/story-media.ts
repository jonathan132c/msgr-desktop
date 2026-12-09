import { createHash, randomBytes } from 'node:crypto';
import type { PickedFile } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import { fitsCap, type AttachmentFile } from './attachments-codec.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaThumb } from './media-decoder.js';
import { storyMediaKinds, type StoryMediaKind, type StoryPickState } from './stories-security.js';

/**
 * The media a story composer picks (MSGR-23.21-DESKTOP), main process only. The renderer never touches a file: stories.pickMedia opens
 * the OS dialog HERE (ports.pick, a main-process Electron dialog with a photo / video filter), the file is read HERE (attachment-ports.ts
 * readPicked), and the renderer gets back only an opaque per-pick ref, a state word, the main process's own note, the picked photo's
 * <= 160 px sanitized thumbnail pixels and a video's whole seconds: no path, name, byte, pointer or key.
 *   - the size is checked BEFORE the file is read: a photo past maxImageBytes (32 MiB, the MSGR-14.20 bound) or a video that does not fit
 *     the attachment cap is `too-large`. A photo must be a JPEG or PNG by signature (GIF, HEIF, TIFF, WebP and non-images are
 *     `unsupported`: nothing here is sent unsanitized); it goes through the isolated media worker (media.prepare, the MSGR-14.20-DESKTOP
 *     Exif / GPS / XMP strip) and ONLY the sanitized bytes are kept, the original zeroed. A video is read by the worker's container probe
 *     (media.video, video-meta.ts): longer than storyVideoLimitMs (30 000 ms) is `too-long` and its bytes are zeroed; a fragmented or
 *     other container is `unsupported`, a truncated or doubtful one `malformed`. A worker failure is `failed`, never "send the original".
 *   - ONE picked media is held at a time, behind its random 32-hex ref and the sha-256 of its (sanitized) bytes. A successful pick zeroes
 *     the one before; a cancelled or refused pick keeps it. pick() is single-flight (a second call while one runs is `unavailable`).
 *   - take(ref) lends the held media to stories-post.ts (the entry stays owned here: never zeroed or kept by the borrower); remember()
 *     caches the uploaded pointer on it so a retry of the same media never uploads twice; discard(ref) and reset() (the wipe, an unlink)
 *     zero the bytes and the pointer's key and nonce. A pick that was in flight across reset() is dropped (zeroed), never staged.
 * Named gaps: a video has no preview frame (no video decoder in the isolated worker), and a video's own metadata atoms (location, device)
 * are uploaded as they are: only images have a sanitizer. Nothing here logs.
 */
export type { StoryMediaKind, StoryPickState };
/** A story video is at most this long (the ticket's 30 seconds), in the container's own milliseconds. */
export const storyVideoLimitMs = 30_000;
/** `thumb` is the picked photo's sanitized <= 160 px preview (null when none could be made, and for a video); `seconds` a video's whole seconds (rounded up). */
export type StoryPick = Readonly<{ state: StoryPickState; kind: StoryMediaKind; ref: string; thumb: MediaThumb | null; seconds: number }>;
/** The held media as stories-post.ts borrows it. `file` is the uploaded pointer once remember() cached it. */
export type StoryMediaStage = Readonly<{ ref: string; kind: StoryMediaKind; bytes: Buffer; contentType: string; width: number; height: number;
  durationMs: number | null; digest: string; file: AttachmentFile | null }>;
export interface StoryMediaPorts {
  /** The OS open dialog (main.ts: electronDialogs(dialog).pick with a filter): one path, or null when cancelled. */
  pick(filter: 'image' | 'video'): Promise<string | null>;
  read(path: string): Promise<PickedFile | null>;
  media: Pick<MediaDecoder, 'prepare' | 'video'>;
  random?(bytes: number): Buffer;
}
export interface StoryMedia {
  pick(kind: StoryMediaKind): Promise<StoryPick>;
  take(ref: string): StoryMediaStage | null;
  remember(ref: string, file: AttachmentFile): boolean;
  discard(ref: string): boolean;
  reset(): void;
}
type Held = { -readonly [K in keyof StoryMediaStage]: StoryMediaStage[K] };

/** The whole file in one buffer of its declared size (zeroed on any short or failed read), or null. */
async function readWhole(file: PickedFile): Promise<Buffer | null> {
  const whole = Buffer.alloc(file.size);
  let at = 0;
  try {
    for await (const chunk of file.chunks()) {
      if (at + chunk.length > whole.length) { whole.fill(0); return null; }
      chunk.copy(whole, at); at += chunk.length;
    }
  } catch { whole.fill(0); return null; }
  if (at !== whole.length) { whole.fill(0); return null; }
  return whole;
}
const wipe = (held: Held) => { held.bytes.fill(0); held.file?.key.fill(0); held.file?.nonce.fill(0); held.file = null; };

export function createStoryMedia(ports: StoryMediaPorts): StoryMedia {
  const random = ports.random ?? randomBytes;
  let held: Held | null = null, picking = false, generation = 0;
  const answer = (state: StoryPickState, kind: StoryMediaKind): StoryPick => Object.freeze({ state, kind, ref: '', thumb: null, seconds: 0 });
  const replace = (next: Held | null) => { if (held) wipe(held); held = next; };

  async function pick(kind: StoryMediaKind): Promise<StoryPick> {
    if (!(storyMediaKinds as readonly unknown[]).includes(kind)) throw new Error('story media refused');
    if (picking) return answer('unavailable', kind);
    picking = true;
    const started = generation;
    // `bytes` is the file as read; `kept` what may be staged (the worker's sanitized copy of a photo, the video itself): every
    // buffer not staged is zeroed below, whichever way this leaves.
    let bytes: Buffer | null = null, kept: Buffer | null = null, staged = false;
    try {
      let path: string | null;
      try { path = await ports.pick(kind === 'photo' ? 'image' : 'video'); } catch { return answer('failed', kind); }
      if (path === null) return answer('cancelled', kind);
      let file: PickedFile | null;
      try { file = await ports.read(path); } catch { return answer('failed', kind); }
      if (!file) return answer('failed', kind);
      if (!Number.isSafeInteger(file.size) || file.size < 1) return answer('malformed', kind);
      if (kind === 'photo' ? file.size > maxImageBytes : !fitsCap(file.size)) return answer('too-large', kind);
      bytes = await readWhole(file);
      if (!bytes) return answer('failed', kind);
      let facts: { contentType: string; width: number; height: number; durationMs: number | null; thumb: MediaThumb | null };
      if (kind === 'photo') {
        const signature = imageKind(bytes.subarray(0, kindPrefix));
        if (signature !== 'jpeg' && signature !== 'png') return answer('unsupported', kind);
        let r: Awaited<ReturnType<MediaDecoder['prepare']>>;
        try { r = await ports.media.prepare(bytes); } catch { return answer('failed', kind); }
        if (!r.ok) return answer(r.reason === 'malformed' ? 'malformed' : 'unsupported', kind);
        kept = Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.length);
        if (r.format !== 'jpeg' && r.format !== 'png') return answer('unsupported', kind);
        facts = { contentType: `image/${r.format}`, width: r.width, height: r.height, durationMs: null, thumb: r.thumb };
      } else {
        let v: Awaited<ReturnType<MediaDecoder['video']>>;
        try { v = await ports.media.video(bytes); } catch { return answer('failed', kind); }
        if (!v.ok) return answer(v.reason === 'malformed' ? 'malformed' : 'unsupported', kind);
        if (v.video.durationMs > storyVideoLimitMs) return answer('too-long', kind);
        kept = bytes;
        facts = { contentType: v.video.contentType, width: v.video.width, height: v.video.height, durationMs: v.video.durationMs, thumb: null };
      }
      // A reset() (the wipe) while the worker ran: nothing is staged, the bytes are zeroed below.
      if (started !== generation) return answer('cancelled', kind);
      const ref = random(16).toString('hex');
      replace({ ref, kind, bytes: kept, contentType: facts.contentType, width: facts.width, height: facts.height, durationMs: facts.durationMs,
        digest: createHash('sha256').update(kept).digest('hex'), file: null });
      staged = true;
      return Object.freeze({ state: 'picked' as const, kind, ref, thumb: facts.thumb, seconds: facts.durationMs === null ? 0 : Math.ceil(facts.durationMs / 1000) });
    } finally {
      picking = false;
      if (bytes && !(staged && kept === bytes)) bytes.fill(0);
      if (kept && !staged) kept.fill(0);
    }
  }

  return Object.freeze({
    pick,
    take: (ref: string) => (held !== null && held.ref === ref ? held : null),
    remember(ref: string, file: AttachmentFile) {
      if (held === null || held.ref !== ref) return false;
      held.file?.key.fill(0); held.file?.nonce.fill(0);
      held.file = file;
      return true;
    },
    discard(ref: string) {
      if (held === null || held.ref !== ref) return false;
      replace(null);
      return true;
    },
    reset() { generation++; replace(null); },
  });
}
