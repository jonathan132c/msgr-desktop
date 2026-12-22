import { createHash, randomBytes, type Hash } from 'node:crypto';
import type { AttachmentDialogs, AttachmentRoutes, PickedFile, SignedTransfer } from './attachment-ports.js';
import { attachmentMaxBytes, chunkPlaintextBytes, createChunkSealer, encodeAttachment, fitsCap, keyBytes, maxContentType, maxFileName, nonceBytes, openChunks, openedLength,
  sealedDigest, sealedLength, videoLifetimeSeconds, yieldTurn, type AttachmentFile, type ChunkSealer, type PeerAttachment } from './attachments-codec.js';
import type { ChatMember } from './chats.js'; import type { RecordingBatch } from './recording-publication.js';
import type { DeviceStore } from './device-store.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaResult } from './media-decoder.js';
import { maxImageBytes, readThumb, thumbRecordId, writeThumb, type ImageRefusal, type ThumbRecord } from './attachment-thumbs.js';
import { createImageViewer, type ViewImage } from './attachment-viewer.js';
import { createAnimationLoader, type Animation } from './attachment-animation.js';
import type { AttachmentSink, Messages, SendState } from './messages.js';
import type { DeviceAuth } from './unlink.js';
import { isViewOnce, viewOnceOpened } from './view-once-state.js';
import { voiceLimitMs } from './voice-mux.js';
import type { RecordPorts } from './voice-record.js';

/**
 * Encrypted attachments up to 100 MiB (MSGR-14.10-DESKTOP), main process only, over the published MSGR-5.5-IOS contract
 * (attachments-codec.ts) and the MSGR-5.1-SERVER object store. The renderer reaches it only through attachments-boundary.ts
 * by opaque refs; no path, attachment id, URL or key crosses.
 *   - ingest (picker / drag-drop / paste): begin() declares name, type and size; the cap is checked on the SEALED size
 *     before anything is stored or requested (`too-large`: nothing written, nothing sent). The bytes are sealed AS THEY
 *     ARRIVE with a fresh random key + base nonce (chunked AEAD); at most one plaintext chunk is held, in memory, zeroed once
 *     sealed or dropped (MSGR-14.19-DESKTOP). No plaintext temporary file ever exists, so an interrupted ingest leaves nothing
 *     on disk; a staged (sealed, in-memory) attachment is bounded (maxStaged, a pinned story pick not counted: a full begin() evicts the oldest slot nobody can retry, never a failed upload
 *     the renderer holds a retry ref for nor one in flight, and is refused only while every slot is one) and dropped on stop().
 *   - send: POST upload-url for the exact sealed length, PUT the ciphertext to the signed URL (exactly its signed headers,
 *     never an Authorization header). A failed upload is `failed` and stays staged, so a retry of the same ref re-issues
 *     BOTH requests (a fresh slot, the ciphertext again). Then the attachment document (key, nonce, ciphertext digest) goes
 *     through messages.ts sendAttachment: the same per-device libsignal sealing and retained outbox as a text (offline it is
 *     retained and re-sealed on reconnect). The ciphertext is kept in the encrypted device store (putAttachment, under its
 *     own store seal) and the pointers in one sealed record per message (inbox/attachment/<messageRef>, msgr-attachment/1).
 *     MSGR-6.13-DESKTOP: a group chat this account may send to takes the same single upload, then ONE group batch (the
 *     document names the group, msgr-ios MSGR-6.12-IOS); a chat the message path refuses (attachmentRefused: Note to Self, a
 *     group this account left or is pending in, a blocked chat) is `unsupported` BEFORE the upload, so nothing is uploaded.
 *   - receive: messages.ts hands each authorized, decrypted attachment document (1:1, or a group envelope's own, MSGR-6.13-DESKTOP) to sink() BEFORE its row is written;
 *     the record is written once; only for an accepted or locally started chat (messages.ts `auto`) is it `downloading`,
 *     a message request's is `transport` and nothing is fetched until Try again. The download runs off the message lane through a bounded queue
 *     (maxConcurrentDownloads at once, the rest wait): a file whose declared size passes the sealed cap is `decrypt` with no
 *     request; one message fetches at most maxAutoDownloadBytes sealed unasked (the rest waits for Try again); else GET download-url, GET the ciphertext (bounded by its sealed length), its SHA-256 VERIFIED against the
 *     pointer BEFORE anything is decrypted, every chunk opened one at a time (tag and final flag checked, each zeroed) and the
 *     plaintext length checked, yielding between chunks so the main process keeps answering IPC; then the ciphertext is
 *     stored. A transport failure is `transport`, a digest/tag/length failure `decrypt`: distinct, and neither stores anything
 *     that could open. retry() re-fetches the URL and the ciphertext (a fresh transport round), never serving a failed transfer
 *     locally. stop() aborts every in-flight signed transfer and nothing further is fetched, so a wipe never waits on one.
 *   - save: ONLY on an explicit Save, through the main-process save dialog; the stored ciphertext is opened in memory (chunk by
 *     chunk, yielding) and written ONLY to the chosen path. Cancel writes nothing. Receiving never writes plaintext anywhere.
 * MSGR-14.20-DESKTOP images: a file whose first bytes are a JPEG or PNG signature (media-decoder.ts imageKind, whatever its
 * declared type) is NOT sealed as it arrives: it is buffered whole in memory (bounded by maxImageBytes, refused past it before
 * anything is stored or requested; never a temp file), and at send handed to the isolated media worker, which returns it
 * SANITIZED (Exif/GPS, XMP, comments, text chunks dropped), with its dimensions and a thumbnail decoded from the sanitized
 * bytes; only then is it sealed (the original buffer zeroed). The worker refusing it is `image-malformed` / `image-unsupported`
 * (never the original sent instead); the worker failing (exit, hang, off-shape reply) is `failed`, staged for Send like a
 * failed upload. TIFF/WebP/HEIF/AVIF (Exif-capable, no sanitizer here) are `image-unsupported`. The thumbnail is one sealed
 * record per message, inbox/attachment-thumb/<messageRef> (msgr-attachment-thumb/1); a received image's is derived only after
 * its download verified AND opened (`ready`), from a sanitized copy of the plaintext (the stored file stays the peer's).
 * The published attachment document is unchanged (width/height stay null): thumbnails are local derivations on each side.
 * A 1:1 attachment leaves no own-device copy (no published sentSync carries one); a group one does (MSGR-6.20-DESKTOP, the group
 * sentSync, key only on a receiver: no row). Named gap: this device's sender key never reaches this account's other devices; a voice note
 * to a group is not offered (the recorder is direct-only); images are not re-encoded (a sanitized JPEG/PNG keeps its stored pixels and
 * orientation); a disappearing attachment message's stored ciphertext stays until the wipe. Nothing here logs.
 * MSGR-14.12-DESKTOP: a GIF (GIF87a / GIF89a signature) takes exactly the JPEG/PNG path: buffered whole (maxImageBytes),
 * sanitized in the worker (comment, plain-text, XMP and other application blocks dropped; NETSCAPE looping kept), THEN
 * sealed as image/gif; a malformed one (truncated, corrupt LZW, a frame outside the screen) is `image-malformed` and one past
 * the worker's GIF bounds `image-unsupported`, both before any write or request; its thumbnail is its first frame. animation()
 * derives the inline player's frames on demand (attachment-animation.ts), never stored.
 */
export const attachmentNamespace = 'inbox' as const, attachmentFormat = 'msgr-attachment/1';
export const attachmentRecordId = (messageRef: string) => `attachment/${messageRef}`;
export const storedAttachmentId = (attachmentId: string) => `msgr-attachment/${attachmentId}`;
/** Staged (sealed, not yet sent) attachments kept in memory at once; a full begin() evicts the oldest unheld slot, else is refused (`unavailable`). */
export const maxStaged = 2;
/** The most plaintext one append() takes (the renderer relays bytes in chunks of this size, base64 over IPC). */
export const maxAppendBytes = 3 * 1_048_576;
/** Incoming downloads running at once (each holds one whole sealed file in memory); the rest wait their turn in order. */
export const maxConcurrentDownloads = 2;
/**
 * Sealed bytes one received message may fetch WITHOUT a user action (one file at the cap): a message of 32 files x 100 MiB
 * cannot make the desktop fetch and keep 3.2 GiB unasked. Files past it are not requested; the message shows `transport`
 * (Try again), and that explicit retry fetches the rest with no such budget. Only an accepted or locally started chat
 * downloads unasked at all (messages.ts `auto`), so a message request cannot multiply this budget by sending more messages.
 */
export const maxAutoDownloadBytes = attachmentMaxBytes;
export { maxImageBytes, thumbRecordId };
export type BeginState = 'open' | 'too-large' | 'unavailable';
export type AttachmentSendState = SendState | 'too-large' | 'failed' | 'incomplete' | 'cancelled' | ImageRefusal;
export type AttachmentState = 'sent' | 'downloading' | 'ready' | 'transport' | 'decrypt';
export type AttachmentRow = Readonly<{ fileLabel: string; sizeLabel: string; state: AttachmentState; voice?: boolean; video?: boolean; durationMs?: number; viewOnce?: 'unopened' | 'opened' }>;
/** Optional tails preserve older encrypted records. Unknown view-once status is never playable. */
export type StoredFile = { attachmentId: string; contentType: string; key: string; nonce: string; digest: string; size: number; fileName: string | null; stored: boolean;
  duration?: number | null; viewOnce?: boolean };
export type VoiceFile = Readonly<{ state: 'ready'; bytes: Buffer }> | Readonly<{ state: 'transport' | 'decrypt' | 'none'; bytes?: never }>;
export const maxVoiceBytes = 16 * 1_048_576;
const voiceFile = (f: StoredFile) => f.contentType === 'audio/mp4' && f.viewOnce === false && f.size > 0 && f.size <= maxVoiceBytes;
const playableVoice = (record: Record_, file: StoredFile) => voiceFile(file) && (!record.outgoing ||
  (record.state === 'sent' && file.stored && typeof file.duration === 'number' && file.duration > 0 && file.duration <= voiceLimitMs));
export type Record_ = { format: typeof attachmentFormat; outgoing: boolean; state: AttachmentState; files: StoredFile[] };
type Staged = { name: string; type: string; size: number; duration: number | null; key: Buffer; nonce: Buffer; sealer: ChunkSealer | null; sealed: Buffer[]; ciphertext: Buffer | null;
  /** SHA-256 over the ciphertext, fed chunk by chunk as each is sealed (never one call over the whole file); `digest` once finished. */
  hash: Hash; digest: Buffer | null;
  /** In flight, or a failed upload the renderer holds a retry ref for: never evicted. */ held: boolean;
  /**
   * MSGR-14.20-DESKTOP: decided by the first kindPrefix bytes (held in `head` until then): `stream` seals as before, `image`
   * buffers into `image` for the worker, `refused` discards the bytes and send() answers `refusal`.
   */
  mode: 'pending' | 'stream' | 'image' | 'refused'; head: Buffer[]; received: number; image: Buffer | null; refusal: ImageRefusal | null; thumb: ThumbRecord | null };

export interface AttachmentPorts {
  store(): Pick<DeviceStore, 'get' | 'put' | 'putAttachment' | 'getAttachment' | 'deleteAttachment' | 'prepareRecording'> | null;
  /** This linked device's auth, or null when not linked. */
  auth(): DeviceAuth | null;
  routes: AttachmentRoutes;
  transfer: SignedTransfer;
  messages(): Pick<Messages, 'sendAttachment' | 'attachmentRefused'> | null;
  chats(): { members(): readonly ChatMember[] } | null;
  /**
   * Whether `messageRef` is a live message (not deleted or expired) of a chat the chat list shows now (main.ts: chats.ts rows +
   * search.ts transcript(), as links-boundary.ts re-derives). Save and Try again act only on such a message: the pointer
   * record and its ciphertext outlive an expiry or delete, so a stale or hostile ref must not reach them.
   */
  live(messageRef: string): boolean;
  dialogs: AttachmentDialogs;
  /** Reads the file the OS picker named (attachment-ports.ts readPicked). */
  readPicked(path: string): Promise<PickedFile | null>;
  /** Writes the decrypted bytes to the user-chosen path (attachment-ports.ts writeChosenFile). */
  writeChosen(path: string, bytes: Uint8Array): Promise<void>;
  random?(bytes: number): Buffer;
  /** Main-process sealer factory (defaults to createChunkSealer); no allocation or factory crosses IPC. */
  createSealer?(key: Uint8Array, nonce: Uint8Array, size: number): ChunkSealer;
  /** The automatic per-message download budget in sealed bytes (default maxAutoDownloadBytes). */
  autoDownloadBytes?: number;
  /** MSGR-14.20-DESKTOP: the isolated media worker (media-decoder.ts): sanitize + dimensions + thumbnail; MSGR-14.11-DESKTOP the viewer rendition. */
  media: Pick<MediaDecoder, 'prepare' | 'view' | 'frames'>;
}
export { liveMessage } from './attachments-live.js'; // MSGR-14.14-DESKTOP: moved unchanged (size gate)
export interface Attachments {
  /** Declares one file; `too-large` when its sealed size passes the cap. Throws on a malformed declaration (refused whole). */
  begin(file: Readonly<{ name: string; type: string; size: number }>): Readonly<{ state: BeginState; ref: string }>;
  /** Seals the next bytes of a staged file; throws on an unknown ref or bytes past the declared size. */
  append(ref: string, bytes: Uint8Array): void;
  /** Uploads a fully appended staged file and sends it to the listed chat `chatRef` (a direct chat or, MSGR-6.13-DESKTOP, a group); throws on an unknown ref. */
  send(ref: string, chatRef: string, caption: string): Promise<Readonly<{ state: AttachmentSendState; messageRef: string }>>;
  /** The OS picker, then the same ingest and send (no path crosses to the renderer). */
  pick(chatRef: string, caption: string, video?: boolean): Promise<Readonly<{ state: AttachmentSendState; messageRef: string }>>;
  storyUpload(ref: string): Promise<{ file: AttachmentFile; sealed: Buffer } | null>;
  /** MSGR-23.21-DESKTOP: pins a staged story pick against begin()'s eviction (false = no such slot); releaseStory drops the slot and its pin. */
  pinStory(ref: string): boolean;
  releaseStory(ref: string): void;
  /** Explicit Save of a ready attachment message: false when not ready or cancelled. */
  save(messageRef: string): Promise<boolean>;
  /** Re-fetches a failed download (a fresh download-url + ciphertext); the resulting state, or null for no such message. */
  retry(messageRef: string): Promise<AttachmentState | null>;
  /** The transcript row's attachment view, or null when `messageRef` is not an attachment message. */
  row(messageRef: string): AttachmentRow | null;
  /**
   * MSGR-14.20-DESKTOP: the stored thumbnail of a live message of a listed chat (the `live` port), null when it has none;
   * throws (refused) on a malformed ref or one that is not such a message. The caller (attachments-boundary.ts) consults the
   * window media protection BEFORE asking.
   */
  thumbnail(messageRef: string): ThumbRecord | null;
  /** MSGR-14.11-DESKTOP: the viewer rendition of a live message's image, derived on demand (attachment-viewer.ts); throws like thumbnail(). */
  image(messageRef: string): Promise<ViewImage>;
  /** MSGR-14.12-DESKTOP: the inline player frames of a live GIF message, derived on demand (attachment-animation.ts); throws like thumbnail(). */
  animation(messageRef: string, requestRef: string): Promise<Animation>;
  video(messageRef: string, reveal: () => boolean): Promise<{ mime: string; bytes: Buffer } | null>;
  /** Cancels one opaque animation request; allowed even while media is protected. */
  cancelAnimation(requestRef: string): void;
  spendViewOnce(messageRef: string): Promise<void>; // MSGR-14.14-DESKTOP (view-once.ts only): a consumed view-once file's ciphertext and thumbnail go
  /** Main-only handoff. Caller owns and zeroes the bytes; abort zeroes an in-flight opening immediately. */
  voice(messageRef: string, signal: AbortSignal): Promise<VoiceFile>;
  /** Only the isolated recorder stages audio with duration metadata. No renderer attachment API can set it. */
  stageVoice: RecordPorts['stage'];
  /**
   * Moves whenever the attachment state of one of `messageRefs` changed (messages.open folds in the open window's, so another
   * chat's attachment activity never re-derives this one); without refs, whenever any changed.
   */
  revision(messageRefs?: readonly string[]): number;
  sink(): AttachmentSink;
  settled(): Promise<void>;
  stop(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const states: readonly AttachmentState[] = ['sent', 'downloading', 'ready', 'transport', 'decrypt'];
const validFile = (f: unknown): f is StoredFile => isObject(f) && typeof f.attachmentId === 'string' && typeof f.contentType === 'string' && typeof f.key === 'string'
  && typeof f.nonce === 'string' && typeof f.digest === 'string' && Number.isSafeInteger(f.size) && Number(f.size) >= 0
  && (f.fileName === null || typeof f.fileName === 'string') && typeof f.stored === 'boolean'
  && (f.duration === undefined || f.duration === null || (Number.isSafeInteger(f.duration) && Number(f.duration) >= 0))
  && (f.viewOnce === undefined || typeof f.viewOnce === 'boolean');
/** missing (or MSGR-13.7-DESKTOP's null tombstone of a chat deleted on this device) -> null; off-schema -> throws (fail closed). */
export function readRecord(store: Pick<DeviceStore, 'get'>, messageRef: string): Record_ | null {
  const v = store.get(attachmentNamespace, attachmentRecordId(messageRef));
  if (v === undefined || v === null) return null;
  if (!isObject(v) || v.format !== attachmentFormat || typeof v.outgoing !== 'boolean' || !states.includes(v.state as AttachmentState)
    || !Array.isArray(v.files) || v.files.length === 0 || !v.files.every(validFile)) throw new Error('attachment record unreadable');
  return v as unknown as Record_;
}
/** MSGR-19.6-DESKTOP: a message's attachment kind by its first file's stored type (image/* = image), null without a record; throws when off-schema. */
export function attachmentKind(store: Pick<DeviceStore, 'get'>, messageRef: string): 'image' | 'file' | null {
  const r = readRecord(store, messageRef);
  return r ? ((r.files[0] as StoredFile).contentType.startsWith('image/') ? 'image' : 'file') : null;
}
/** A display name only: no control/format characters, bounded. */
export const cleanName = (name: string) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/[\\/]/g, '_').trim().slice(0, maxFileName);
const cleanType = (type: string) => (type.length <= maxContentType && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(type) ? type.toLowerCase() : 'application/octet-stream');
const kindLabel = (type: string) => (type.startsWith('image/') ? 'Photo' : type.startsWith('audio/') ? 'Voice message' : type.startsWith('video/') ? 'Video' : 'File');
/** "412 bytes", "412 KB", "1.2 MB" (1024-based, as the phone shows sizes). */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1_048_576) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / 1_048_576;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
/** A kind the isolated worker sanitizes before anything is sealed: JPEG, PNG and (MSGR-14.12-DESKTOP) GIF. */
const sanitizable = (kind: ReturnType<typeof imageKind>) => kind === 'jpeg' || kind === 'png' || kind === 'gif';
/** Keeps freshly sealed chunks and feeds each to the staged file's running digest (one chunk at a time, as it is sealed). */
const keep = (s: Staged, chunks: readonly Buffer[]) => { for (const c of chunks) { s.hash.update(c); s.sealed.push(c); } };
/** The digest, then every chunk opened (and zeroed) one at a time, yielding between steps (attachments-codec.ts); true when it opens to exactly `file.size` bytes. */
async function verifies(sealed: Buffer, file: StoredFile): Promise<boolean> {
  if (!(await sealedDigest(sealed)).equals(Buffer.from(file.digest, 'base64'))) return false;
  const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64');
  try { return (await openedLength(key, nonce, sealed)) === file.size; } finally { key.fill(0); nonce.fill(0); }
}
/**
 * A stored file's whole plaintext, opened chunk by chunk, yielding between chunks (a 100 MiB Save never holds the main
 * process for the whole file); each opened chunk is copied into ONE buffer of the declared size and zeroed at once, so the
 * plaintext is held once, not twice. Throws (that buffer zeroed) unless it opens to exactly `file.size` bytes.
 * MSGR-11.83-DESKTOP: `admit` sees the FIRST opened chunk before the buffer is allocated; false = null, nothing more opened
 * (the thumbnail's signature check reads the very chunk this open uses, so no chunk is opened twice).
 */
export async function openWhole(sealed: Buffer, file: StoredFile, signal?: AbortSignal): Promise<Buffer>;
export async function openWhole(sealed: Buffer, file: StoredFile, signal: AbortSignal | undefined, admit: (first: Buffer) => boolean): Promise<Buffer | null>;
export async function openWhole(sealed: Buffer, file: StoredFile, signal?: AbortSignal, admit?: (first: Buffer) => boolean): Promise<Buffer | null> {
  signal?.throwIfAborted();
  const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64');
  let at = 0, plain: Buffer | null = null;
  const erase = () => { plain?.fill(0); key.fill(0); nonce.fill(0); };
  signal?.addEventListener('abort', erase, { once: true });
  try {
    for (const part of openChunks(key, nonce, sealed)) {
      if (signal?.aborted) { part.fill(0); throw new Error('attachment refused'); }
      if (plain === null) {
        if (admit && !admit(part)) { part.fill(0); return null; }
        plain = Buffer.alloc(file.size);
      }
      const fits = at + part.length <= plain.length;
      if (fits) part.copy(plain, at);
      at += part.length; part.fill(0);
      if (!fits) throw new Error('attachment unreadable');
      await yieldTurn();
      signal?.throwIfAborted();
    }
    if (signal?.aborted || plain === null || at !== plain.length) throw new Error('attachment unreadable');
  } catch (error) { plain?.fill(0); throw error; } finally { key.fill(0); nonce.fill(0); signal?.removeEventListener('abort', erase); }
  return plain;
}

export function createAttachments(ports: AttachmentPorts): Attachments {
  const random = ports.random ?? randomBytes, autoBudget = ports.autoDownloadBytes ?? maxAutoDownloadBytes;
  const createSealer = ports.createSealer ?? createChunkSealer;
  const staged = new Map<string, Staged>(), inFlight = new Set<Promise<unknown>>(), downloading = new Set<string>(), revs = new Map<string, number>();
  const aborts = new AbortController(), waiting: Array<() => void> = [];
  const storyPins = new Set<string>(); // MSGR-23.21-DESKTOP: story picks' staged refs, never evicted by begin() and (MSGR-11.279-DESKTOP nit 4) not counted against maxStaged, until dropped, posted or cleared
  let stopped = false, rev = 0, running = 0;
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const drop = (ref: string) => {
    const s = staged.get(ref); if (!s) return;
    s.sealer?.dispose(); s.sealer = null;
    staged.delete(ref); storyPins.delete(ref); s.key.fill(0); s.nonce.fill(0); s.image?.fill(0); s.image = null; for (const h of s.head) h.fill(0); s.head = [];
  };
  const moved = (messageRef: string) => { rev++; revs.set(messageRef, (revs.get(messageRef) ?? 0) + 1); };
  const write = async (store: Pick<DeviceStore, 'put'>, messageRef: string, record: Record_, batch?: RecordingBatch) => {
    await store.put(attachmentNamespace, attachmentRecordId(messageRef), record, batch); moved(messageRef);
  };
  /**
   * MSGR-14.20-DESKTOP: a received image's thumbnail, only once its first file is stored (digest verified AND opened): its
   * plaintext opened in memory, handed to the isolated worker, and only the thumbnail of the SANITIZED copy kept (the
   * sanitized bytes and the plaintext are zeroed). Not a JPEG/PNG/GIF, past maxImageBytes, a worker refusal or failure: no
   * thumbnail, and the attachment's own state is unaffected. MSGR-11.83-DESKTOP: the signature is read from the first chunk
   * alone, so any other file is never decrypted whole here; an image's first chunk is opened once (the whole open reuses it).
   */
  async function deriveThumb(store: Pick<DeviceStore, 'get' | 'put' | 'getAttachment'>, messageRef: string, file: StoredFile) {
    if (!file.stored || file.size > maxImageBytes || isViewOnce({ outgoing: false }, file) || readThumb(store, messageRef) !== null) return; // MSGR-14.14: a view-once file never gets a thumbnail copy
    const sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
    if (!sealed) return;
    const plain = await openWhole(sealed, file, undefined, (first) => sanitizable(imageKind(first.subarray(0, kindPrefix))));
    if (!plain) return;
    try {
      const r = await ports.media.prepare(plain);
      if (!r.ok) return;
      r.bytes.fill(0);
      if (r.thumb && !stopped) { await writeThumb(store, messageRef, { width: r.width, height: r.height, thumb: r.thumb }); moved(messageRef); }
    } finally { plain.fill(0); }
  }
  /** Decides a staged file's mode from its first bytes (the whole file when shorter than kindPrefix), then feeds what was held. */
  const decide = (s: Staged) => {
    const head = Buffer.concat(s.head); s.head = [];
    const kind = imageKind(head.subarray(0, kindPrefix));
    if (kind === 'other') { s.mode = 'refused'; s.refusal = 'image-unsupported'; }
    else if (sanitizable(kind) && s.size > maxImageBytes) { s.mode = 'refused'; s.refusal = 'image-too-large'; }
    else if (sanitizable(kind)) { s.mode = 'image'; s.image = Buffer.alloc(s.size); }
    else { s.mode = 'stream'; s.sealer = createSealer(s.key, s.nonce, s.size); }
    try { feed(s, head, 0); } finally { head.fill(0); }
  };
  /** Stream: sealed as it arrives; image: copied into the one buffer; refused: discarded. `at` is where `bytes` start in the file. */
  const feed = (s: Staged, bytes: Uint8Array, at: number) => {
    if (s.mode === 'stream') keep(s, (s.sealer as ChunkSealer).push(bytes));
    else if (s.mode === 'image') (s.image as Buffer).set(bytes, at);
  };
  /**
   * Sanitizes a fully buffered image in the worker and seals ONLY the result; a refusal/failure state, or null once sealed.
   * MSGR-11.83-DESKTOP: sealed in maxAppendBytes slices with an event-loop turn between them (as append() seals relayed
   * slices), so a 32 MiB image never holds the main process; a slot dropped meanwhile is `unavailable`, and the worker's
   * sanitized bytes are zeroed on every path.
   */
  async function sealImage(ref: string, s: Staged): Promise<AttachmentSendState | null> {
    let r: MediaResult;
    try { r = await ports.media.prepare(s.image as Buffer); } catch { return 'failed'; }
    if (!r.ok) { drop(ref); return r.reason === 'malformed' ? 'image-malformed' : 'image-unsupported'; }
    const plain = Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.length);
    try {
      if (!staged.has(ref)) return 'unavailable';
      const sealer = createSealer(s.key, s.nonce, plain.length);
      try {
        for (let at = 0; at < plain.length; at += maxAppendBytes) {
          if (at > 0) { await yieldTurn(); if (!staged.has(ref)) return 'unavailable'; }
          keep(s, sealer.push(plain.subarray(at, at + maxAppendBytes)));
        }
        keep(s, sealer.finish());
      } finally { sealer.dispose(); }
    } finally { plain.fill(0); s.image?.fill(0); s.image = null; }
    s.size = plain.length; s.type = `image/${r.format}`; s.thumb = r.thumb ? { width: r.width, height: r.height, thumb: r.thumb } : null;
    s.digest = s.hash.digest(); s.ciphertext = Buffer.concat(s.sealed); s.sealed = [];
    return null;
  }
  /** The download queue: a turn is taken (at most maxConcurrentDownloads at once) and always released, in order. */
  const turn = () => new Promise<void>((resolve) => { if (running < maxConcurrentDownloads) { running++; resolve(); } else waiting.push(resolve); });
  const release = () => { const next = waiting.shift(); if (next) next(); else running--; };
  const label = (r: Record_) => {
    const first = r.files[0] as StoredFile, name = first.fileName !== null ? cleanName(first.fileName) : '';
    return `${name || kindLabel(first.contentType)}${r.files.length > 1 ? ` and ${r.files.length - 1} more` : ''}`;
  };
  const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

  /**
   * Downloads the not-yet-stored files of an incoming message: digest before decrypt, nothing stored unless it opens. An
   * automatic download fetches at most `budget` sealed bytes; a file past it is not requested and the message is `transport`.
   */
  async function download(messageRef: string, budget: number): Promise<AttachmentState | null> {
    const store = ports.store(), auth = ports.auth();
    if (!store) return null;
    const record = readRecord(store, messageRef);
    if (!record || record.outgoing) return record?.state ?? null;
    if (!auth) { await write(store, messageRef, { ...record, state: 'transport' }); return 'transport'; }
    let state: AttachmentState = 'ready';
    for (const file of record.files) {
      if (stopped) return null;
      if (file.stored) continue;
      // The peer's declared size bounds the GET: one past the sealed cap is refused before any request (nothing could open).
      if (!fitsCap(file.size)) { state = 'decrypt'; break; }
      if (sealedLength(file.size) > budget) { state = 'transport'; break; }
      budget -= sealedLength(file.size);
      let sealed: Buffer;
      try { sealed = await ports.transfer.get(await ports.routes.downloadUrl(auth, file.attachmentId), sealedLength(file.size), aborts.signal); } catch { state = 'transport'; break; }
      if (stopped) return null;
      if (sealed.length < sealedLength(file.size)) { state = 'transport'; break; }
      if (!(await verifies(sealed, file))) { state = 'decrypt'; break; }
      await store.putAttachment(storedAttachmentId(file.attachmentId), sealed);
      file.stored = true;
    }
    if (stopped) return null;
    // MSGR-14.20-DESKTOP: a thumbnail only for a download that verified and opened (never after transport / decrypt).
    if (state === 'ready') { try { await deriveThumb(store, messageRef, record.files[0] as StoredFile); } catch { /* no thumbnail */ } }
    if (stopped) return null;
    await write(store, messageRef, { ...record, state });
    return state;
  }
  /**
   * A persisted `downloading` with no download of this process behind it (a quit, crash or thrown download left it) is
   * `transport`, so the row offers Try again instead of waiting forever. The claim is taken BEFORE `downloading` is written.
   */
  const shown = (messageRef: string, r: Record_) => (r.state === 'downloading' && !downloading.has(messageRef) ? 'transport' : r.state);
  /** One message's download (already claimed in `downloading`), queued behind at most maxConcurrentDownloads others; nothing starts once stopped. */
  const startDownload = (messageRef: string, budget: number) => {
    return track((async () => {
      await turn();
      try { return stopped ? null : await download(messageRef, budget); } finally { release(); }
    })().catch(async () => {
      // A download that threw persists `transport` (write() moves the revision, so an open transcript repaints with Try again).
      try {
        const store = ports.store(), record = store && !stopped ? readRecord(store, messageRef) : null;
        if (store && record?.state === 'downloading') await write(store, messageRef, { ...record, state: 'transport' });
      } catch { /* the persisted `downloading` still reads `transport` once the claim is gone (shown) */ }
      return null;
    }).finally(() => downloading.delete(messageRef)));
  };

  /** Holds the slot while its upload is in flight, and afterwards only when it `failed` (the one answer the renderer keeps a retry ref for). */
  async function prepareStage(ref: string, s: Staged): Promise<AttachmentSendState | null> {
    if (!s.ciphertext) {
      if (s.received !== s.size) { drop(ref); return 'incomplete'; }
      if (s.mode === 'pending') decide(s);
      if (s.mode === 'refused') { const refusal = s.refusal as ImageRefusal; drop(ref); return refusal; }
      if (s.mode === 'image') {
        const refusal = await sealImage(ref, s);
        if (refusal !== null) return refusal;
      } else {
        try { keep(s, (s.sealer as ChunkSealer).finish()); } catch { drop(ref); return 'incomplete'; }
        s.digest = s.hash.digest();
        s.ciphertext = Buffer.concat(s.sealed); s.sealed = [];
      }
    }
    return null;
  }

  const videoStages = new Set<string>();
  async function sendStaged(ref: string, chatRef: string, caption: string, signal = aborts.signal, eligible: () => boolean = () => true,
    commit?: () => boolean) {
    const s = staged.get(ref);
    if (s) s.held = true;
    let state = '';
    try { const r = await sendOnce(ref, chatRef, caption, signal, eligible, commit); state = r.state; return r; }
    finally { if (s) s.held = !!commit || state === 'failed'; }
  }

  async function sendOnce(ref: string, chatRef: string, caption: string, signal: AbortSignal, eligible: () => boolean, commit?: () => boolean) {
    const s = staged.get(ref);
    if (!s || !isRef(chatRef) || typeof caption !== 'string') throw new Error('attachment refused');
    const member = ports.chats()?.members().find((m) => m.row.ref === chatRef);
    if (!member) throw new Error('attachment refused');
    // MSGR-6.13-DESKTOP: refused HERE, before any seal, upload-url or PUT, for a chat the message path says takes no attachment now
    // (Note to Self, a group this account left or is pending in, a blocked chat); a group this account may send to is NOT refused.
    if (ports.messages()?.attachmentRefused(chatRef) === true) { drop(ref); return Object.freeze({ state: 'unsupported' as const, messageRef: '' }); }
    const answer = (state: AttachmentSendState) => Object.freeze({ state, messageRef: '' });
    const live = () => !stopped && !signal.aborted && staged.get(ref) === s && eligible();
    if (!live()) return answer('cancelled');
    const rejected = await prepareStage(ref, s);
    if (rejected !== null) return answer(rejected);
    const thumb = s.thumb;
    const store = ports.store(), auth = ports.auth(), messages = ports.messages();
    if (!store || !auth || !messages || stopped) return Object.freeze({ state: 'unavailable' as const, messageRef: '' });
    // Sealed above (sealImage sets both for an image), so neither is null here.
    const ciphertext = s.ciphertext as Buffer, digest = s.digest as Buffer;
    let attachmentId: string;
    // Every attempt is a fresh slot and a fresh PUT of the same ciphertext: a retry always re-issues the encrypted transport.
    try {
      const ticket = await ports.routes.uploadTicket(auth, ciphertext.length);
      if (!live()) return answer('cancelled');
      await ports.transfer.put(ticket.uploadUrl, ticket.uploadHeaders, ciphertext, signal);
      attachmentId = ticket.attachmentId;
    } catch { return answer(live() ? 'failed' : 'cancelled'); }
    if (!live()) return answer('cancelled');
    const timedVideo = videoStages.has(ref);
    const file = { attachmentId, contentType: s.type, digest, key: s.key, nonce: s.nonce, size: s.size, viewOnce: false,
      fileName: s.name === '' ? null : s.name, width: null, height: null, duration: s.duration };
    const blob = storedAttachmentId(attachmentId);
    const batch = commit && store.prepareRecording();
    const retire = () => { void batch?.discard().catch(() => undefined); };
    if (batch) signal.addEventListener('abort', retire, { once: true });
    let committed = false;
    try {
      return await messages.sendAttachment(chatRef, caption, (timestamp, timer, groupId) => encodeAttachment({ timestamp, attachments: [
        timedVideo ? { ...file, expireAfterSendSeconds: timer } : file],
        body: caption === '' ? null : caption, expireTimerSeconds: timer > 0 ? timer : null, ...(groupId ? { groupId } : {}) }), async (messageRef) => {
        await store.putAttachment(blob, ciphertext, batch);
        if (commit && !live()) return;
        const stored: StoredFile = { attachmentId, contentType: s.type, key: s.key.toString('base64'), nonce: s.nonce.toString('base64'), digest: digest.toString('base64'),
          size: s.size, fileName: file.fileName, stored: true, duration: s.duration, viewOnce: false };
        // MSGR-14.20-DESKTOP: the sender's thumbnail, decoded from the same sanitized bytes that were sealed.
        if (thumb) { await writeThumb(store, messageRef, thumb); moved(messageRef); }
        await write(store, messageRef, { format: attachmentFormat, outgoing: true, state: 'sent', files: [stored] }, batch);
      }, batch && commit ? { batch, signal, eligible: live, published: () => { committed = true; commit(); } } : undefined, timedVideo ? videoLifetimeSeconds : undefined);
    } finally {
      if (!commit || committed || !live()) drop(ref);
      signal.removeEventListener('abort', retire);
      await batch?.discard();
    }
  }

  /** The viewer's and the player's view of a message (attachment-viewer.ts / attachment-animation.ts): its shown state and first file, then that file opened in memory. */
  const firstFile = (ref: string) => { const store = ports.store(), r = store ? readRecord(store, ref) : null; return r && { state: shown(ref, r), file: r.files[0] as StoredFile, viewOnce: r.files.some((f) => isViewOnce(r, f)) }; };
  const openFile = async (file: Readonly<{ size: number }>, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const s = ports.store(), f = file as StoredFile, sealed = s ? await s.getAttachment(storedAttachmentId(f.attachmentId)) : null;
    signal?.throwIfAborted();
    return sealed ? openWhole(sealed, f, signal) : null;
  };
  const viewer = createImageViewer({ live: ports.live, media: ports.media, record: firstFile, open: openFile });
  const animations = createAnimationLoader({ live: (ref) => !stopped && ports.live(ref), media: ports.media, record: firstFile, open: openFile });
  const self: Attachments = Object.freeze({
    begin(file: Readonly<{ name: string; type: string; size: number }>) {
      if (!isObject(file) || typeof file.name !== 'string' || typeof file.type !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('attachment refused');
      if (!fitsCap(file.size)) return Object.freeze({ state: 'too-large' as const, ref: '' });
      if (stopped || !ports.store()) return Object.freeze({ state: 'unavailable' as const, ref: '' });
      // Full: the oldest slot nobody can retry (an abandoned ingest, an `unavailable` or refused send) goes; a held one never
      // does, so while every slot is a failed upload awaiting Send (or one in flight) the new file is refused instead.
      if (staged.size - storyPins.size >= maxStaged) { // MSGR-11.279-DESKTOP nit 4: a pinned story pick holds none of the chat's slots
        const free = [...staged].find(([r, s]) => !s.held && !storyPins.has(r))?.[0];
        if (free === undefined) return Object.freeze({ state: 'unavailable' as const, ref: '' });
        drop(free);
      }
      const ref = random(16).toString('hex'), key = random(keyBytes), nonce = random(nonceBytes);
      staged.set(ref, { name: cleanName(file.name), type: cleanType(file.type), size: file.size, duration: null, key, nonce, sealer: null, sealed: [], ciphertext: null,
        hash: createHash('sha256'), digest: null, held: false, mode: 'pending', head: [], received: 0, image: null, refusal: null, thumb: null });
      return Object.freeze({ state: 'open' as const, ref });
    },
    append(ref: string, bytes: Uint8Array) {
      const s = isRef(ref) ? staged.get(ref) : undefined;
      if (!s || s.ciphertext || !(bytes instanceof Uint8Array) || bytes.length > maxAppendBytes) throw new Error('attachment refused');
      if (s.received + bytes.length > s.size) { drop(ref); throw new Error('attachment refused'); }
      const at = s.received;
      s.received += bytes.length;
      try {
        // MSGR-14.20-DESKTOP: nothing is sealed or buffered until the first kindPrefix bytes tell an image from a plain file.
        if (s.mode !== 'pending') feed(s, bytes, at);
        else { s.head.push(Buffer.from(bytes)); if (s.received >= kindPrefix || s.received === s.size) decide(s); }
      } catch { drop(ref); throw new Error('attachment refused'); }
    },
    send: (ref: string, chatRef: string, caption: string) => track(sendStaged(ref, chatRef, caption)),
    stageVoice: (bytes: Buffer, duration: number): ReturnType<RecordPorts['stage']> => {
      if (!Number.isSafeInteger(duration) || duration < 1 || duration > voiceLimitMs || bytes.length < 1 || bytes.length > maxVoiceBytes)
        throw new Error('recording refused');
      const opened = self.begin({ name: 'Voice note.m4a', type: 'audio/mp4', size: bytes.length });
      const s = staged.get(opened.ref);
      if (!s) throw new Error('recording refused');
      s.duration = duration; s.held = true;
      try {
        for (let at = 0; at < bytes.length; at += maxAppendBytes) self.append(opened.ref, bytes.subarray(at, at + maxAppendBytes));
      } catch (error) { drop(opened.ref); throw error; }
      return {
        discard: () => drop(opened.ref),
        send: async (chat, signal, eligible, commit) => {
          try {
            const result = await track(sendStaged(opened.ref, chat, '', signal, eligible, commit));
            if (result.messageRef !== '') return 'sent';
          } catch { /* A rejected durable handoff can retry the same sealed stage. */ }
          if (!signal.aborted && eligible() && staged.has(opened.ref)) return 'unsent';
          return 'failed';
        },
      };
    },
    async pick(chatRef: string, caption: string, video = false) {
      if (!isRef(chatRef) || !ports.chats()?.members().some((m) => m.row.ref === chatRef)) throw new Error('attachment refused');
      const path = await ports.dialogs.pick(video);
      const picked = path === null ? null : await ports.readPicked(path);
      if (!picked) return Object.freeze({ state: 'cancelled' as const, messageRef: '' });
      if (video && !/^video\//i.test(picked.type)) return Object.freeze({ state: 'unsupported' as const, messageRef: '' });
      const opened = self.begin({ name: picked.name, type: picked.type, size: picked.size });
      if (opened.state !== 'open') return Object.freeze({ state: opened.state === 'too-large' ? 'too-large' as const : 'unavailable' as const, messageRef: '' });
      try { for await (const chunk of picked.chunks()) for (let at = 0; at < chunk.length; at += maxAppendBytes) self.append(opened.ref, chunk.subarray(at, at + maxAppendBytes)); } catch {
        drop(opened.ref); return Object.freeze({ state: 'incomplete' as const, messageRef: '' });
      }
      // The renderer holds no ref for a picker send, so a file that did not go is dropped (never an orphan holding a slot).
      if (video) videoStages.add(opened.ref);
      try {
        const r = await self.send(opened.ref, chatRef, caption);
        if (r.state === 'failed' || r.state === 'unavailable') drop(opened.ref);
        return r;
      } finally { videoStages.delete(opened.ref); }
    },
    pinStory: (ref: string) => { if (!staged.has(ref)) return false; storyPins.add(ref); return true; },
    releaseStory: (ref: string) => drop(ref),
    storyUpload: (ref: string) => track((async () => {
      const s = staged.get(ref), auth = ports.auth(), store = ports.store();
      if (!s || s.held || !auth || !store || !/^(image|video)\//i.test(s.type)) return null;
      s.held = true;
      const live = () => !stopped && ports.store() === store && staged.get(ref) === s;
      try {
        if (await prepareStage(ref, s) !== null || !s.ciphertext || !s.digest || !live()) return null;
        const ticket = await ports.routes.uploadTicket(auth, s.ciphertext.length);
        if (!live()) return null;
        await ports.transfer.put(ticket.uploadUrl, ticket.uploadHeaders, s.ciphertext, aborts.signal);
        if (!live()) return null;
        const uploaded = {
          file: { attachmentId: ticket.attachmentId, contentType: s.type, size: s.size, viewOnce: false,
            key: Buffer.from(s.key), nonce: Buffer.from(s.nonce), digest: Buffer.from(s.digest),
            fileName: null, duration: s.duration, width: s.thumb?.width ?? null, height: s.thumb?.height ?? null },
          sealed: Buffer.from(s.ciphertext),
        };
        drop(ref);
        return uploaded;
      } finally { s.held = false; }
    })()),
    async save(messageRef: string) {
      if (!isRef(messageRef)) throw new Error('attachment refused');
      const store = ports.store();
      const record = store ? readRecord(store, messageRef) : null;
      if (!store || !record || (record.state !== 'ready' && record.state !== 'sent') || !ports.live(messageRef) || record.files.some((f) => isViewOnce(record, f))) return false; // MSGR-14.14: never a plaintext copy of a view-once file
      const file = record.files[0] as StoredFile;
      const sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
      if (!sealed) return false;
      const path = await ports.dialogs.saveTo(label({ ...record, files: [file] }));
      // Re-checked once the dialog returns: the message may have expired or been deleted while it was open.
      if (path === null || !ports.live(messageRef)) return false;
      const plain = await openWhole(sealed, file);
      try { await ports.writeChosen(path, plain); } finally { plain.fill(0); }
      return true;
    },
    // Tracked as a whole, so settled() also covers a retry still writing its `downloading` state.
    retry: (messageRef: string) => track((async () => {
      if (!isRef(messageRef)) throw new Error('attachment refused');
      const store = ports.store(), record = store ? readRecord(store, messageRef) : null;
      if (!store || !record || !ports.live(messageRef)) return null;
      const state = shown(messageRef, record);
      if (record.outgoing || (state !== 'transport' && state !== 'decrypt')) return state;
      downloading.add(messageRef);
      try { await write(store, messageRef, { ...record, state: 'downloading' }); } catch (error) { downloading.delete(messageRef); throw error; }
      // An explicit Try again: the user asked, so no automatic budget applies.
      return (await startDownload(messageRef, Number.POSITIVE_INFINITY)) ?? 'transport';
    })()),
    row(messageRef: string): AttachmentRow | null {
      const store = ports.store();
      let record: Record_ | null;
      try { record = store ? readRecord(store, messageRef) : null; } catch { return Object.freeze({ fileLabel: 'File', sizeLabel: '', state: 'decrypt' }); }
      const first = record?.files[0];
      return record && Object.freeze({ fileLabel: first && isViewOnce(record, first) ? kindLabel(first.contentType) : label(record), sizeLabel: sizeLabel(record.files.reduce((n, f) => n + f.size, 0)), state: shown(messageRef, record),
        ...(first && record.files.length === 1 && playableVoice(record, first) ? { voice: true, durationMs: first.duration ?? 0 } : {}),
        ...(first && record.files.length === 1 && !isViewOnce(record, first) && /^video\//i.test(first.contentType) ? { video: true } : {}),
        // MSGR-14.14-DESKTOP: a view-once tile is generic (no peer file name) and says only whether it was opened.
        ...(record.files.some((f) => isViewOnce(record, f)) ? { viewOnce: viewOnceOpened(store as Pick<DeviceStore, 'get'>, messageRef) ? 'opened' as const : 'unopened' as const } : {}) });
    },
    thumbnail(messageRef: string): ThumbRecord | null {
      const store = ports.store(), record = store && isRef(messageRef) ? readRecord(store, messageRef) : null; // MSGR-14.14: never a view-once file's thumbnail (a legacy copy included)
      if (!isRef(messageRef) || !store || !ports.live(messageRef)) throw new Error('attachment refused');
      return record?.files.some((f) => isViewOnce(record, f)) ? null : readThumb(store, messageRef);
    },
    async spendViewOnce(messageRef: string) { // MSGR-14.14-DESKTOP: the one view is over: ciphertext + any thumbnail deleted, the pointer reads stored:false (idempotent)
      const store = ports.store(), record = store && isRef(messageRef) ? readRecord(store, messageRef) : null; if (!store) throw new Error('attachments unavailable'); if (!record) return;
      await write(store, messageRef, { ...record, files: record.files.map((f) => ({ ...f, stored: false })) });
      if (store.get(attachmentNamespace, thumbRecordId(messageRef))) await store.put(attachmentNamespace, thumbRecordId(messageRef), null);
      for (const f of record.files) await store.deleteAttachment(storedAttachmentId(f.attachmentId)); moved(messageRef);
    },
    image: (messageRef: string) => viewer.view(messageRef),
    video: (messageRef: string, reveal: () => boolean) => track((async () => {
      const store = ports.store();
      const live = () => !stopped && ports.store() === store && reveal() && ports.live(messageRef);
      if (!store || !isRef(messageRef) || !live()) return null;
      const r = readRecord(store, messageRef), file = r?.files[0];
      if (!r || r.files.length !== 1 || !file?.stored || isViewOnce(r, file) || !/^video\//i.test(file.contentType)) return null;
      const sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
      if (!sealed || !live() || !(await sealedDigest(sealed, aborts.signal)).equals(Buffer.from(file.digest, 'base64'))) return null;
      if (!live()) return null;
      const bytes = await openWhole(sealed, file, aborts.signal);
      if (live()) return { mime: file.contentType, bytes };
      bytes.fill(0);
      return null;
    })()),
    animation: (messageRef: string, requestRef: string) => track(animations.load(messageRef, requestRef)),
    cancelAnimation: (requestRef: string) => animations.cancel(requestRef),
    voice: (messageRef: string, signal: AbortSignal): Promise<VoiceFile> => track((async () => {
      const store = ports.store();
      const allowed = () => !stopped && !signal.aborted && ports.store() !== null && ports.auth() !== null && ports.live(messageRef);
      if (!isRef(messageRef) || !store || !allowed()) throw new Error('attachment refused');
      const record = readRecord(store, messageRef), file = record?.files[0];
      if (!record || record.files.length !== 1 || !file || !playableVoice(record, file)) return { state: 'none' as const };
      if (!file.stored) return { state: record.state === 'decrypt' ? 'decrypt' as const : 'transport' as const };
      let plain: Buffer | null = null;
      try {
        const sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
        if (!allowed()) return { state: 'none' as const };
        // Digest before native opening. openWhole authenticates and checks the declared length in the same cancellable
        // pass that owns the output buffer; verifies() would first decrypt every chunk again without playback's signal.
        if (!sealed || sealed.length !== sealedLength(file.size)
          || !(await sealedDigest(sealed, signal)).equals(Buffer.from(file.digest, 'base64'))) throw new Error('attachment unreadable');
        if (!allowed()) return { state: 'none' as const };
        plain = await openWhole(sealed, file, signal);
        if (!allowed()) { plain.fill(0); return { state: 'none' as const }; }
        return { state: 'ready' as const, bytes: plain };
      } catch {
        plain?.fill(0);
        if (!allowed()) return { state: 'none' as const };
        // Persist the failure and forget the cached copy so the existing Try again action really re-fetches it.
        if (!record.outgoing) await write(store, messageRef, { ...record, state: 'decrypt', files: [{ ...file, stored: false }] });
        return { state: allowed() ? 'decrypt' as const : 'none' as const };
      }
    })()),
    revision: (messageRefs?: readonly string[]) => (messageRefs === undefined ? rev : messageRefs.reduce((n, r) => n + (revs.get(r) ?? 0), 0)),
    sink: (): AttachmentSink => Object.freeze({
      async received(messageRef: string, doc: PeerAttachment, auto: boolean) {
        const store = ports.store();
        if (!store || stopped || typeof auto !== 'boolean') throw new Error('attachments unavailable');
        if (readRecord(store, messageRef)) return;
        const files = doc.attachments.map((f): StoredFile => ({ attachmentId: f.attachmentId, contentType: cleanType(f.contentType), key: f.key.toString('base64'),
          nonce: f.nonce.toString('base64'), digest: f.digest.toString('base64'), size: f.size, fileName: f.fileName === null ? null : cleanName(f.fileName), stored: false,
          duration: f.duration, viewOnce: f.viewOnce }));
        // Not an accepted (or locally started) chat: the row and pointers land, nothing is fetched until the user's Try again.
        if (auto) downloading.add(messageRef);
        try { await write(store, messageRef, { format: attachmentFormat, outgoing: false, state: auto ? 'downloading' : 'transport', files }); } catch (error) { downloading.delete(messageRef); throw error; }
        if (auto) void startDownload(messageRef, autoBudget);
      },
      holds(messageRef: string): boolean {
        const store = ports.store();
        try { return !store || readRecord(store, messageRef) !== null; } catch { return true; }
      },
    }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; aborts.abort(); animations.stop(); for (const ref of [...staged.keys()]) drop(ref); },
  });
  return self;
}
