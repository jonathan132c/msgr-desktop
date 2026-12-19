import { randomBytes } from 'node:crypto';
import type { AttachmentDialogs, PickedFile } from './attachment-ports.js';
import { fitsCap } from './attachments-codec.js';
import { maxAppendBytes, maxImageBytes, type Attachments } from './attachments.js';
import type { MediaDecoder } from './media-decoder.js';
import type { CapabilityHandlersFor } from './security.js';
import { maxStoryVideoMs, storyVideoTooLongNote } from './stories-security.js';
import type { StoryVideo } from './story-video.js';

/**
 * Picking a photo or video for a story (MSGR-23.21-DESKTOP), main process only. The renderer holds no file, path or network authority:
 *   - stories.pickMedia {kind} opens the OS file dialog HERE (dialogs 'photo' = jpg / jpeg / png, 'story-video' = mp4 / m4v / mov), reads the
 *     chosen file HERE and answers {state, ref, kind, note}: no path, file name, size, key or byte crosses; `ref` (the staged slot's opaque
 *     32-hex ref) only on `picked`. Single flight: a pick asked while one is open answers `unavailable`.
 *   - a PHOTO: at most maxImageBytes (else `tooLarge`), read into memory, sanitized in the isolated media worker (metadata such as Exif / GPS
 *     dropped, the same worker a chat image goes through; not decodable = `unsupported`, a worker crash / hang = `failed`, a GIF is not a
 *     story photo) and ONLY the sanitized bytes are staged; its thumbnail is kept for stories.mediaPreview. A VIDEO: at most the 100 MiB
 *     cap (else `tooLarge`), its duration probed by the story-video host that plays received videos (one host at a time: a probe stops any
 *     playback, and the compose dialog and the viewer are never open together): not decodable = `unsupported`, a host crash / deadline =
 *     `failed`, longer than maxStoryVideoMs = `tooLong` with the main process's own note and NOTHING staged or uploaded (exactly 30 000 ms
 *     is accepted). Every buffer is zeroed on every path.
 *   - an accepted pick is staged through attachments.begin / append, PINNED against begin()'s eviction (attachments.ts pinStory) and
 *     recorded as THE one pick of this store; a newer accepted pick, stories.dropMedia, a post that landed, an unlink and a store change
 *     release it. owns(ref) is what stories-post.ts asks before it uploads, so a ref staged through the chat's attachments.begin channels
 *     (no dialog, no duration check) can never be posted as a story.
 *   - stories.mediaPreview {ref} asks media protection FIRST (`protected` with zeros while it is on), then answers the photo's thumbnail
 *     (long edge <= 160) or `none` (a video, an unknown ref).
 * Nothing logs.
 */
export type StoryPickKind = 'photo' | 'video';
export interface StoryPickPorts {
  /** The OS dialogs (main.ts: electronDialogs(dialog)). */
  dialogs(): AttachmentDialogs;
  /** attachment-ports.ts readPicked: the chosen file, read in main. */
  read(path: string): Promise<PickedFile | null>;
  /** The CURRENT attachments service (main.ts recomposes it with the store), or null. */
  attachments(): Pick<Attachments, 'begin' | 'append' | 'pinStory' | 'releaseStory'> | null;
  /** The isolated media worker (sanitize + dimensions + thumbnail). */
  media: Pick<MediaDecoder, 'prepare'>;
  /** The story-video host, used only as a duration probe: load() then stop(). */
  video(): Pick<StoryVideo, 'load' | 'stop'>;
  /** MSGR-11.279-DESKTOP nit 2: a pick was released (forget()); main.ts has the poster zero its held upload of `ref`. REQUIRED, so main.ts cannot forget it. */
  released(ref: string): void;
  /** media-protection.ts revealAllowed(). */
  allowed(): boolean;
  /** The open device store (its identity keys the pick), or null. */
  store(): object | null;
}
type Held = { store: object; ref: string; thumb: { width: number; height: number; rgba: Uint8Array } | null };
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/**
 * The picked file read whole into one buffer (zeroed on any failure), or null. Each yielded chunk is copied before the generator advances.
 * MSGR-11.279-DESKTOP nit 3 (whole read) DECLINED: the probe host needs the complete MP4 (the moov box may trail mdat), and staging seals from this
 * SAME buffer, so a streamed or second read would let a file changed between probe and stage be staged unprobed (TOCTOU), the 30 s rule being
 * checked only on the bytes probed; attachments.ts already seals in memory a chunk at a time from it. The second copy of the probe is what went
 * (story-video.ts load() posts an exact allocation as it is), so a video pick holds one buffer.
 */
async function readWhole(picked: PickedFile): Promise<Buffer | null> {
  const bytes = Buffer.alloc(picked.size);
  let at = 0;
  try {
    for await (const chunk of picked.chunks()) {
      if (at + chunk.length > bytes.length) throw new Error('story pick failed');
      chunk.copy(bytes, at); at += chunk.length;
    }
    if (at !== bytes.length) throw new Error('story pick failed');
    return bytes;
  } catch { bytes.fill(0); return null; }
}

export function createStoryPick(ports: StoryPickPorts) {
  let held: Held | null = null, busy = false;
  const forget = () => {
    const h = held; held = null;
    if (!h) return;
    h.thumb?.rgba.fill(0);
    try { ports.attachments()?.releaseStory(h.ref); } catch { /* the slot is gone with its service */ }
    try { ports.released(h.ref); } catch { /* the poster's copy is zeroed by its own next clear */ }
  };
  /** Stages `bytes` as one pinned slot: its ref, or why not. */
  async function stage(bytes: Uint8Array, type: string): Promise<{ ref: string } | { state: 'unavailable' | 'failed' }> {
    const attachments = ports.attachments();
    if (!attachments) return { state: 'unavailable' };
    let opened: ReturnType<Attachments['begin']>;
    try { opened = attachments.begin({ name: '', type, size: bytes.length }); } catch { return { state: 'failed' }; }
    if (opened.state !== 'open') return { state: 'unavailable' };
    try {
      for (let at = 0; at < bytes.length; at += maxAppendBytes) {
        if (at > 0) await turn();
        attachments.append(opened.ref, bytes.subarray(at, at + maxAppendBytes));
      }
    } catch { attachments.releaseStory(opened.ref); return { state: 'failed' }; }
    if (!attachments.pinStory(opened.ref)) return { state: 'failed' };
    return { ref: opened.ref };
  }
  async function pick(kind: StoryPickKind) {
    const answer = (state: string, ref = '', note = '') => Object.freeze({ schemaVersion: 1, state, ref, kind, note });
    const store = ports.store();
    if (!store || !ports.attachments() || busy) return answer('unavailable');
    busy = true;
    const buffers: Uint8Array[] = [];
    try {
      const path = await ports.dialogs().pick(kind === 'photo' ? 'photo' : 'story-video');
      if (path === null) return answer('none');
      const picked = await ports.read(path);
      if (!picked) return answer('failed');
      if (picked.size < 1) return answer('unsupported');
      if (kind === 'photo' ? picked.size > maxImageBytes : !fitsCap(picked.size)) return answer('tooLarge');
      if (kind === 'video' && !/^video\//i.test(picked.type)) return answer('unsupported');
      const original = await readWhole(picked);
      if (!original) return answer('failed');
      buffers.push(original);
      let staging: Uint8Array = original, type = picked.type, thumb: Held['thumb'] = null;
      if (kind === 'photo') {
        let r: Awaited<ReturnType<MediaDecoder['prepare']>>;
        try { r = await ports.media.prepare(original); } catch { return answer('failed'); }
        if (!r.ok) return answer('unsupported');
        buffers.push(r.bytes);
        if (r.thumb) buffers.push(r.thumb.rgba);
        if (r.format === 'gif') return answer('unsupported');
        staging = r.bytes; type = `image/${r.format}`; thumb = r.thumb ? { width: r.thumb.width, height: r.thumb.height, rgba: Uint8Array.from(r.thumb.rgba) } : null;
      } else {
        // MSGR-11.279-DESKTOP nit 1 DECLINED: a video is staged as picked, container metadata (GPS and the like) included. No ISO-BMFF / QuickTime
        // sanitizer exists in this tree, and the chat's own video attachments (MSGR-14.10) go out unsanitized too, so a story-only stripper would be
        // inconsistent; parsing an untrusted container belongs in the isolated media worker under a new msgr-media-decode/1 purpose (a contract
        // change beyond a nit), and no real MP4 fixture or local real-decode proof exists, so a rewritten container could break posting unseen. Its own ticket.
        const video = ports.video();
        let probe: Awaited<ReturnType<StoryVideo['load']>>;
        try { probe = await video.load(randomBytes(16).toString('hex'), original); } finally { try { video.stop(); } catch { /* nothing left to stop */ } }
        if (probe.state === 'decode' || (probe.state === 'ready' && !(probe.duration >= 1))) return answer('unsupported');
        if (probe.state !== 'ready') return answer('failed');
        if (probe.duration > maxStoryVideoMs) return answer('tooLong', '', storyVideoTooLongNote);
      }
      if (ports.store() !== store) { thumb?.rgba.fill(0); return answer('unavailable'); }
      const staged = await stage(staging, type);
      if (!('ref' in staged)) { thumb?.rgba.fill(0); return answer(staged.state); }
      forget(); // the newer pick replaces the one before it
      held = { store, ref: staged.ref, thumb };
      return answer('picked', staged.ref);
    } catch { return answer('failed'); } finally {
      for (const b of buffers) b.fill(0);
      busy = false;
    }
  }
  const owns = (ref: string) => held !== null && held.ref === ref && held.store === ports.store();
  const drop = (ref: string) => { if (held === null || held.ref !== ref) return false; forget(); return true; };
  const none = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '' });
  return Object.freeze({
    owns,
    /** The poster released a story it posted: the pick is spent. */
    release: (ref: string) => { drop(ref); },
    /** Unlink / store change: nothing stays picked. */
    clear: () => { forget(); },
    handlers: Object.freeze({
      'stories.pickMedia': ({ kind }: { kind: string }) => pick(kind === 'video' ? 'video' : 'photo'),
      'stories.mediaPreview': ({ ref }: { ref: string }) => {
        if (!ports.allowed()) return none('protected');
        const h = held;
        if (!h || h.ref !== ref || h.store !== ports.store() || !h.thumb) return none('none');
        const { width, height, rgba } = h.thumb;
        return { schemaVersion: 1, state: 'ready', width, height, rgba: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length).toString('base64') };
      },
      'stories.dropMedia': ({ ref }: { ref: string }) => ({ schemaVersion: 1, done: drop(ref) }),
    } satisfies CapabilityHandlersFor<'stories.pickMedia' | 'stories.mediaPreview' | 'stories.dropMedia'>),
  });
}
export type StoryPick = ReturnType<typeof createStoryPick>;
