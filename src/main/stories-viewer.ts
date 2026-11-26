import type { AttachmentRoutes, SignedTransfer } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import { decodeFile, fitsCap, openChunked, sealedDigest, sealedLength, type AttachmentFile } from './attachments-codec.js';
import { storedAttachmentId } from './attachments.js';
import type { ChatMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaThumb, type MediaVideo, type MediaVideoResult } from './media-decoder.js';
import { storyAge, type StoredStory, type ViewerRow } from './stories.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The story viewer's main-process side (MSGR-23.13-DESKTOP), reached only through stories-viewer-boundary.ts.
 *   - openSession(): the viewing order is FROZEN when the viewer opens a list row: every row in the list's order as shown then
 *     (stories.ts viewerRows(): New then Viewed, newest first), each row's unexpired stories oldest first, starting at the opened
 *     row's first unviewed story (else its first). Marking a story viewed (stories.ts markViewed, local only) later moves rows
 *     between New and Viewed; the frozen order does not move with them, so navigation never skips or repeats a row.
 *   - storyKind() / storyMeta(): what a stage shows: text / photo / video, and "<age> · <i> of <n>" on the injected clock
 *     (stories.ts storyAge, the list's own wording), so the renderer holds no copy.
 *   - storyPicture(): a photo story's picture, fetched and decrypted ONLY here, through the MSGR-14.10-DESKTOP attachment path:
 *     the stored pointer (stories.ts keeps it sealed), GET download-url + the signed GET (attachment-ports.ts), the ciphertext's
 *     SHA-256 VERIFIED BEFORE any decryption (a mismatch is `decrypt` with nothing opened), the chunked AEAD opened in memory
 *     (never a plaintext file), then handed to the isolated media worker (media-decoder.ts view(): sanitized, then decoded to a
 *     bounded RGBA rendition) and zeroed. Only verified ciphertext is kept (putAttachment, keyed by the pointer's attachment id;
 *     a re-view decrypts it again, never re-fetches). States, never a fallback to original bytes: ready | none (not a picture
 *     this build decodes) | transport (the network fetch failed) | decrypt (digest or tag mismatch) | failed (the worker failed).
 *   - storyVideo(): a video story's file over the same path and states, handed to the isolated worker's video() (media-decoder.ts:
 *     the ISO BMFF box structure walked there by video-metadata.ts, refused whole on doubt, every metadata box zeroed in place)
 *     and answered as that stripped copy plus the movie's duration, which the boundary hands to the isolated story player
 *     (story-player.ts: the samples are decoded there, in a sandboxed process of their own, never in the bridge's renderer).
 *   - Both take the boundary's AbortSignal: a story the viewer moved away from aborts its signed GET and answers `none` without
 *     decrypting or decoding anything more (a plaintext already opened is zeroed).
 * Nothing here logs; no aci, timestamp, group id, pointer or key leaves this module except to the ports named above.
 */
export type ViewerEntry = Readonly<{ rowRef: string; name: string; position: number; total: number; story: StoredStory }>;
export type StorySession = Readonly<{ entries: readonly ViewerEntry[]; start: number }>;
export type StoryKind = 'text' | 'photo' | 'video';
export type PictureState = 'ready' | 'none' | 'transport' | 'decrypt' | 'failed';
export type StoryPicture = Readonly<{ state: PictureState; view: MediaThumb | null }>;
export type StoryVideo = Readonly<{ state: PictureState; video: MediaVideo | null }>;
/** A video story's largest file this build plays (the photo bound, attachment-thumbs.ts maxImageBytes). */
export const maxStoryVideoBytes = maxImageBytes;
export interface StoryMediaPorts {
  store(): Pick<DeviceStore, 'putAttachment' | 'getAttachment'> | null;
  /** This linked device's auth, or null when not linked (no fetch: `transport`). */
  auth(): DeviceAuth | null;
  routes: Pick<AttachmentRoutes, 'downloadUrl'>;
  transfer: Pick<SignedTransfer, 'get'>;
  media: Pick<MediaDecoder, 'view' | 'video'>;
}

export function openSession(rows: readonly ViewerRow[] | null, rowRef: string): StorySession | null {
  const at = rows ? rows.findIndex((r) => r.ref === rowRef) : -1;
  const row = rows?.[at];
  if (!rows || !row || row.stories.length === 0) return null;
  const entries = rows.flatMap((r) => r.stories.map((story, i) => Object.freeze({ rowRef: r.ref, name: r.name, position: i + 1, total: r.stories.length, story })));
  const before = rows.slice(0, at).reduce((n, r) => n + r.stories.length, 0);
  return Object.freeze({ entries: Object.freeze(entries), start: before + Math.max(0, row.stories.findIndex((s) => !s.viewed)) });
}
export const storyKind = (s: StoredStory): StoryKind => {
  if (s.text !== null) return 'text';
  const type = typeof s.attachment?.contentType === 'string' ? s.attachment.contentType.toLowerCase() : '';
  return type.startsWith('video/') ? 'video' : 'photo';
};
/** "Go to chat": the chat list's CURRENT row ref of a story's conversation (a group story's group, else its author's direct chat), or null. */
export const chatOfMembers = (members: readonly ChatMember[], authorAci: string, groupId: string | null): string | null => members.find((m) => (groupId !== null
  ? m.row.kind === 'group' && m.groupId === groupId : m.row.kind === 'direct' && m.aci === authorAci))?.row.ref ?? null;
export const storyMeta = (e: ViewerEntry, now: number) => `${storyAge(now - Math.min(e.story.timestamp, e.story.receivedAt))} · ${e.position} of ${e.total}`;

const answer = (state: PictureState, view: MediaThumb | null = null): StoryPicture => Object.freeze({ state, view });
/**
 * A story file over the MSGR-14.10-DESKTOP attachment path: the kept ciphertext, else download-url + the signed GET; the digest
 * verified BEFORE decryption; the chunked AEAD opened in memory. Its plaintext (the caller zeroes it), or the state that stopped
 * it. Only verified, fully opened ciphertext is kept.
 */
async function openFile(file: AttachmentFile, ports: StoryMediaPorts, signal?: AbortSignal): Promise<Buffer | 'transport' | 'decrypt' | 'failed' | 'none'> {
  if (!fitsCap(file.size)) return 'decrypt';
  const store = ports.store();
  if (!store) return 'failed';
  const id = storedAttachmentId(file.attachmentId);
  let sealed = await store.getAttachment(id), fetched = false;
  if (!sealed) {
    const auth = ports.auth();
    if (!auth) return 'transport';
    try { sealed = await ports.transfer.get(await ports.routes.downloadUrl(auth, file.attachmentId), sealedLength(file.size), signal); } catch { return signal?.aborted ? 'none' : 'transport'; }
    fetched = true;
  }
  if (signal?.aborted) return 'none';
  // Digest BEFORE decryption: a mismatch opens nothing.
  if (!(await sealedDigest(sealed)).equals(file.digest)) return 'decrypt';
  let plain: Buffer;
  try { plain = openChunked(file.key, file.nonce, sealed); } catch { return 'decrypt'; }
  if (plain.length !== file.size) { plain.fill(0); return 'decrypt'; }
  if (fetched) {
    try { await store.putAttachment(id, sealed); } catch { plain.fill(0); return 'failed'; }
  }
  return plain;
}
export async function storyPicture(story: StoredStory, ports: StoryMediaPorts, signal?: AbortSignal): Promise<StoryPicture> {
  const file = story.attachment === null ? null : decodeFile(story.attachment);
  if (!file || storyKind(story) !== 'photo' || file.size > maxImageBytes) return answer('none');
  const plain = await openFile(file, ports, signal);
  if (typeof plain === 'string') return answer(plain);
  try {
    if (signal?.aborted) return answer('none');
    const kind = imageKind(plain.subarray(0, kindPrefix));
    if (kind !== 'jpeg' && kind !== 'png' && kind !== 'gif') return answer('none');
    let v: Awaited<ReturnType<MediaDecoder['view']>>;
    try { v = await ports.media.view(plain); } catch { return answer('failed'); }
    return v.ok && v.view ? answer('ready', v.view) : answer('none');
  } finally { plain.fill(0); }
}
/**
 * A video story's file over the same path (at most maxStoryVideoBytes), its plaintext handed to the isolated worker's video()
 * (the container walked and its metadata zeroed there, never parsed here) and zeroed; ready carries the worker's stripped copy
 * (the caller zeroes it once the story player copied it) and the movie's duration. none = not a video this build plays (the
 * worker refused it, or past the size bound), or a story the viewer moved away from.
 */
export async function storyVideo(story: StoredStory, ports: StoryMediaPorts, signal?: AbortSignal): Promise<StoryVideo> {
  const file = story.attachment === null ? null : decodeFile(story.attachment);
  if (!file || storyKind(story) !== 'video' || file.size > maxStoryVideoBytes) return Object.freeze({ state: 'none', video: null });
  const plain = await openFile(file, ports, signal);
  if (typeof plain === 'string') return Object.freeze({ state: plain, video: null });
  try {
    if (signal?.aborted) return Object.freeze({ state: 'none', video: null });
    let v: MediaVideoResult;
    try { v = await ports.media.video(plain); } catch { return Object.freeze({ state: 'failed', video: null }); }
    return v.ok ? Object.freeze({ state: 'ready', video: v.video }) : Object.freeze({ state: 'none', video: null });
  } finally { plain.fill(0); }
}
