import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { canonicalJson, pad, syncDocumentVersion } from './sync-codec.js';

/**
 * The attachment wire codec (MSGR-14.10-DESKTOP): pure, main process only. Every shape is TRANSCRIBED from the published
 * producer, msgr-ios docs/content-schema.md ("attachment" kind, "Attachment files", "Chunked AEAD") and its contract record
 * contracts/msgr-5-5-ios.yaml + contracts/schemas/chunked-aead-v1.json (shared with MSGR-5.4-ANDROID), plus msgr-server's
 * MSGR-5.1-SERVER routes (src/attachments/routes.ts); nothing here is proposed.
 *   - chunked AEAD: AES-256-GCM under a fresh random 32-byte key and 12-byte base nonce per attachment; the plaintext in
 *     1 MiB chunks (an empty input is ONE empty final chunk); chunk i's nonce is the base nonce with its last 4 bytes XORed
 *     with i (big-endian uint32), its AAD is i (big-endian uint32) then 0x01 on the final chunk, 0x00 otherwise; the output
 *     is each chunk's ciphertext + 16-byte tag, concatenated: size + 16 * max(1, ceil(size / 1 MiB)) bytes. Reordering,
 *     dropping, truncating or appending fails to open (the chunk that ends the stream is read as final).
 *   - the 100 MiB cap (the server's ATTACHMENT_MAX_BYTES) applies to that SEALED length.
 *   - attachment document {v, kind, timestamp, attachments[], body?, expireTimerSeconds?, groupId?}: each file {attachmentId
 *     (server UUID), contentType, digest (SHA-256 of the ciphertext, 32 bytes), key (32), nonce (12), size (plaintext bytes),
 *     viewOnce, fileName?, width?, height?, duration?}; binary fields standard padded base64. Read with the producer's rules:
 *     missing/empty attachments, a missing or mistyped field, a non-UUID id, a wrong key/nonce/digest length, a negative
 *     size/duration -> Unsupported (null here). Written canonical and padded like every content document.
 *     MSGR-6.13-DESKTOP, the optional `groupId` (msgr-ios MSGR-6.12-IOS, docs/content-schema.md "Group attachments"): the
 *     group's UUID, read case-insensitively and kept lowercase, written only for a group send (always lowercase); one that is
 *     present but not one UUID string makes the whole document Unsupported (null here). A 1:1 attachment omits it and keeps
 *     its bytes. Whether a group document may be APPLIED is messages.ts's rule (it must equal the envelope's group tag).
 *   - POST /v1/attachments/upload-url {contentLength} -> {attachmentId, uploadUrl, uploadHeaders{content-length}}; GET
 *     /v1/attachments/:id/download-url -> {downloadUrl}. A URL that is not https (or carries credentials) is refused.
 *   - the ONE yielding verify (MSGR-11.96-DESKTOP): sealedDigest() and openedLength() step 1 MiB at a time with an
 *     event-loop turn between steps; attachments.ts and history-codec.ts both verify through them.
 * Nothing here logs; errors carry no content, key or URL.
 */
export const attachmentKind = 'attachment';
export const chunkPlaintextBytes = 1_048_576, tagBytes = 16, keyBytes = 32, nonceBytes = 12, digestBytes = 32;
/** msgr-server src/profiles/object-store.ts ATTACHMENT_MAX_BYTES: the signed content-length cap, on the SEALED size. */
export const attachmentMaxBytes = 104_857_600;
/** The most files one attachment document may carry here (the producer sends one per message). */
export const maxFiles = 32;
export const maxFileName = 255, maxContentType = 255;
export const uploadUrlPath = '/v1/attachments/upload-url';
export const downloadUrlPath = (attachmentId: string) => `/v1/attachments/${attachmentId}/download-url`;
/** The file fields as the producer writes them (contract field -> serialized name), and the optional ones. */
export const fileWire = Object.freeze({ attachmentId: 'attachmentId', contentType: 'contentType', digest: 'digest', key: 'key', nonce: 'nonce', size: 'size',
  viewOnce: 'viewOnce', fileName: 'fileName', width: 'width', height: 'height', duration: 'duration' } as const);
export const fileOptional = Object.freeze(['fileName', 'width', 'height', 'duration'] as const);
export const documentWire = Object.freeze({ v: 'v', kind: 'kind', timestamp: 'timestamp', attachments: 'attachments', body: 'body', expireTimerSeconds: 'expireTimerSeconds',
  groupId: 'groupId' } as const);

export type AttachmentFile = Readonly<{ attachmentId: string; contentType: string; digest: Buffer; key: Buffer; nonce: Buffer; size: number; viewOnce: boolean;
  fileName: string | null; width: number | null; height: number | null; duration: number | null; expireAfterSendSeconds?: number }>;
/** `groupId` (MSGR-6.13-DESKTOP) is present only when the document names a group, and then always lowercase. */
export type PeerAttachment = Readonly<{ kind: 'attachment'; timestamp: number; attachments: readonly AttachmentFile[]; body: string | null; expireTimerSeconds: number | null;
  groupId?: string }>;
export type UploadTicket = Readonly<{ attachmentId: string; uploadUrl: string; uploadHeaders: Readonly<Record<string, string>> }>;

const refused = () => new Error('attachment refused');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export const videoLifetimeSeconds = 86_400;
const videoExpiry = (value: unknown, type: string, viewOnce: boolean): value is number =>
  count(value) && value > 0 && value <= videoLifetimeSeconds && /^video\//i.test(type) && !viewOnce;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Standard padded base64 (RFC 4648 section 4), canonical, decoding to exactly `length` bytes; else null. */
export function base64Bytes(v: unknown, length?: number): Buffer | null {
  if (typeof v !== 'string' || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  const bytes = Buffer.from(v, 'base64');
  return bytes.toString('base64') === v && (length === undefined || bytes.length === length) ? bytes : null;
}

/** The sealed (ciphertext) length of a `size`-byte plaintext: size + 16 per chunk, at least one chunk. */
export function sealedLength(size: number): number {
  if (!count(size)) throw refused();
  return size + tagBytes * Math.max(1, Math.ceil(size / chunkPlaintextBytes));
}
/** Whether a `size`-byte plaintext fits the server's cap once sealed. */
export const fitsCap = (size: number) => count(size) && sealedLength(size) <= attachmentMaxBytes;
/** Chunk i's nonce: the base nonce with its last 4 bytes XORed with i as a big-endian uint32. */
export function chunkNonce(base: Uint8Array, index: number): Buffer {
  if (base.length !== nonceBytes || !Number.isInteger(index) || index < 0 || index > 0xffffffff) throw refused();
  const n = Buffer.from(base);
  n.writeUInt32BE((n.readUInt32BE(8) ^ index) >>> 0, 8);
  return n;
}
/** Chunk i's associated data: i as a big-endian uint32, then 0x01 on the final chunk, 0x00 otherwise. */
export function chunkAad(index: number, final: boolean): Buffer {
  const a = Buffer.alloc(5);
  a.writeUInt32BE(index >>> 0, 0); a[4] = final ? 1 : 0;
  return a;
}
function sealChunk(key: Uint8Array, base: Uint8Array, index: number, final: boolean, plain: Uint8Array): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, chunkNonce(base, index));
  cipher.setAAD(chunkAad(index, final));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
function openChunk(key: Uint8Array, base: Uint8Array, index: number, final: boolean, sealed: Uint8Array): Buffer {
  if (sealed.length < tagBytes) throw refused();
  const decipher = createDecipheriv('aes-256-gcm', key, chunkNonce(base, index));
  decipher.setAAD(chunkAad(index, final)); decipher.setAuthTag(sealed.subarray(sealed.length - tagBytes));
  // update() returns provisional plaintext BEFORE final() authenticates the tag. Own and erase it even when final()
  // refuses; leaving that allocation to GC would retain decrypted bytes from a corrupt or wrong-key attachment.
  let plain: Buffer | null = null, tail: Buffer | null = null;
  try {
    plain = decipher.update(sealed.subarray(0, sealed.length - tagBytes)); tail = decipher.final();
    return Buffer.concat([plain, tail]);
  } finally { plain?.fill(0); tail?.fill(0); }
}

export interface ChunkSealer {
  /** Seals what `bytes` completes; returns the sealed chunks (ciphertext + tag each). Throws past the declared size. */
  push(bytes: Uint8Array): Buffer[];
  /** Seals the final chunk; throws unless exactly the declared size was pushed. */
  finish(): Buffer[];
  /** Zeros the entire plaintext allocation and permanently refuses push/finish; safe to repeat. */
  dispose(): void;
  readonly received: number;
}
/**
 * A streaming sealer for a plaintext of exactly `size` bytes (declared first, so the final chunk is known when it fills).
 * At most one chunk of plaintext is held, in memory only, and zeroed as soon as it is sealed or disposed. The caller must
 * dispose an abandoned stream. `allocate` is a main-process observation seam; production uses Buffer.alloc.
 */
export function createChunkSealer(key: Uint8Array, nonce: Uint8Array, size: number, allocate: (bytes: number) => Buffer = Buffer.alloc): ChunkSealer {
  if (key.length !== keyBytes || nonce.length !== nonceBytes || !count(size)) throw refused();
  const last = Math.max(1, Math.ceil(size / chunkPlaintextBytes)) - 1, buffer = allocate(Math.min(chunkPlaintextBytes, Math.max(size, 0)));
  let index = 0, filled = 0, received = 0, done = false;
  const dispose = () => { buffer.fill(0); filled = 0; done = true; };
  const emit = (final: boolean) => { const out = sealChunk(key, nonce, index, final, buffer.subarray(0, filled)); buffer.fill(0); filled = 0; index++; return out; };
  return {
    push(bytes: Uint8Array): Buffer[] {
      try {
        if (done || received + bytes.length > size) throw refused();
        const out: Buffer[] = [];
        for (let at = 0; at < bytes.length;) {
          const take = Math.min(bytes.length - at, chunkPlaintextBytes - filled);
          buffer.set(bytes.subarray(at, at + take), filled); filled += take; at += take; received += take;
          if (filled === chunkPlaintextBytes && index < last) out.push(emit(false));
        }
        return out;
      } catch { dispose(); throw refused(); }
    },
    finish(): Buffer[] {
      try {
        if (done || received !== size || index !== last) throw refused();
        return [emit(true)];
      } finally { dispose(); }
    },
    dispose,
    get received() { return received; },
  };
}
/** The whole sealed output of `plain` (the contract vector's shape). */
export function sealChunked(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array): Buffer {
  const sealer = createChunkSealer(key, nonce, plain.length);
  try { return Buffer.concat([...sealer.push(plain), ...sealer.finish()]); } finally { sealer.dispose(); }
}
/**
 * Opens a sealed output ONE chunk at a time, in order: each chunk's plaintext (the caller zeroes it) before the next is
 * opened, so a caller can verify or write a 100 MiB file without holding its whole plaintext; throws (no detail) at the
 * first reordered, dropped, truncated, appended or tampered chunk.
 */
export function* openChunks(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Generator<Buffer, void, undefined> {
  if (key.length !== keyBytes || nonce.length !== nonceBytes || sealed.length < tagBytes) throw refused();
  const step = chunkPlaintextBytes + tagBytes, chunks = Math.ceil(sealed.length / step);
  for (let i = 0; i < chunks; i++) {
    let plain: Buffer;
    try { plain = openChunk(key, nonce, i, i === chunks - 1, sealed.subarray(i * step, Math.min(sealed.length, (i + 1) * step))); } catch { throw refused(); }
    yield plain;
  }
}
/** One turn of the event loop: long work over a 100 MiB file yields between 1 MiB steps, so IPC keeps being answered. */
export const yieldTurn = () => new Promise<void>((resolve) => { setImmediate(resolve); });
/** The SHA-256 of a sealed output, hashed in 1 MiB slices with an event-loop turn after each (attachments and history parts).
 * Playback can cancel at each turn, before another slice or any later decrypt is attempted. */
export async function sealedDigest(sealed: Uint8Array, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) throw refused();
  const hash = createHash('sha256');
  for (let at = 0; at < sealed.length; at += chunkPlaintextBytes) {
    hash.update(sealed.subarray(at, at + chunkPlaintextBytes)); await yieldTurn();
    if (signal?.aborted) throw refused();
  }
  return hash.digest();
}
/**
 * Opens every chunk of a sealed output one at a time, zeroing each plaintext and yielding after it, without keeping any of
 * it: the total plaintext length, or null when any chunk refuses to open. The caller owns (and zeroes) key and nonce.
 */
export async function openedLength(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Promise<number | null> {
  let total = 0;
  try {
    for (const plain of openChunks(key, nonce, sealed)) { total += plain.length; plain.fill(0); await yieldTurn(); }
    return total;
  } catch { return null; }
}
/**
 * openChunked's yielding form (MSGR-23.25-DESKTOP review F4, a story video up to the 100 MiB cap): each chunk is copied into ONE
 * exact allocation, zeroed, and an event-loop turn follows, so main keeps answering IPC and the protection guard. Throws (no
 * detail) on any refused chunk or once `signal` aborts, the partial plaintext zeroed first.
 */
export async function openChunkedYielding(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, signal?: AbortSignal, allocate: (bytes: number) => Buffer = Buffer.alloc): Promise<Buffer> {
  if (signal?.aborted || sealed.length < tagBytes) throw refused();
  const out = allocate(sealed.length - Math.ceil(sealed.length / (chunkPlaintextBytes + tagBytes)) * tagBytes);
  let at = 0;
  try {
    for (const plain of openChunks(key, nonce, sealed)) {
      plain.copy(out, at); at += plain.length; plain.fill(0);
      await yieldTurn();
      if (signal?.aborted) throw refused();
    }
    if (at !== out.length) throw refused();
    return out;
  } catch { out.fill(0); throw refused(); }
}
/** Opens a whole sealed output; throws (no detail) on any reordered, dropped, truncated, appended or tampered chunk. */
export function openChunked(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Buffer {
  const out: Buffer[] = [];
  try { for (const plain of openChunks(key, nonce, sealed)) out.push(plain); } catch { for (const b of out) b.fill(0); throw refused(); }
  const plain = Buffer.concat(out);
  for (const b of out) b.fill(0);
  return plain;
}

/** One file pointer read with the producer rules, or null (MSGR-14.16-DESKTOP: also a link preview's `image`). */
export function decodeFile(v: unknown): AttachmentFile | null {
  if (!isObject(v)) return null;
  const digest = base64Bytes(v.digest, digestBytes), key = base64Bytes(v.key, keyBytes), nonce = base64Bytes(v.nonce, nonceBytes);
  const opt = (x: unknown) => x === undefined || count(x);
  if (typeof v.attachmentId !== 'string' || !uuid.test(v.attachmentId) || typeof v.contentType !== 'string' || !digest || !key || !nonce || !count(v.size)
    || typeof v.viewOnce !== 'boolean' || !(v.fileName === undefined || typeof v.fileName === 'string') || !opt(v.width) || !opt(v.height) || !opt(v.duration)) return null;
  const expiry = v.expireAfterSendSeconds;
  if (expiry !== undefined && !videoExpiry(expiry, v.contentType, v.viewOnce)) return null;
  const n = (x: unknown) => (x === undefined ? null : x as number);
  return Object.freeze({ attachmentId: v.attachmentId.toLowerCase(), contentType: v.contentType, digest, key, nonce, size: v.size, viewOnce: v.viewOnce,
    fileName: typeof v.fileName === 'string' ? v.fileName : null, width: n(v.width), height: n(v.height), duration: n(v.duration), ...(expiry === undefined ? {} : { expireAfterSendSeconds: expiry }) });
}
/** One parsed v1 `attachment` document (any key order, unknown fields ignored), or null when it is Unsupported. */
export function decodeAttachmentValue(value: Record<string, unknown>): PeerAttachment | null {
  const timer = value.expireTimerSeconds, group = value.groupId;
  // MSGR-6.13-DESKTOP: a present groupId must be one UUID string (the producer's rule); anything else makes the whole document Unsupported.
  if (value.v !== syncDocumentVersion || value.kind !== attachmentKind || !count(value.timestamp) || !Array.isArray(value.attachments)
    || value.attachments.length === 0 || value.attachments.length > maxFiles || !(value.body === undefined || typeof value.body === 'string')
    || !(timer === undefined || count(timer)) || !(group === undefined || (typeof group === 'string' && uuid.test(group)))) return null;
  const files = value.attachments.map(decodeFile);
  if (files.some((f) => f === null)) return null;
  return Object.freeze({ kind: 'attachment', timestamp: value.timestamp, attachments: Object.freeze(files as AttachmentFile[]),
    body: typeof value.body === 'string' ? value.body : null, expireTimerSeconds: timer === undefined || timer === 0 ? null : timer,
    ...(typeof group === 'string' ? { groupId: group.toLowerCase() } : {}) });
}
/** One file pointer as the producer writes it (optional fields omitted); throws on any field the reader would refuse (MSGR-14.16-DESKTOP: also a link preview's `image`). */
export function encodeFileValue(f: AttachmentFile): Record<string, unknown> {
  if (!uuid.test(f.attachmentId) || f.digest.length !== digestBytes || f.key.length !== keyBytes || f.nonce.length !== nonceBytes || !count(f.size)
    || typeof f.contentType !== 'string' || typeof f.viewOnce !== 'boolean'
    || !(f.fileName === null || typeof f.fileName === 'string')
    || ![f.width, f.height, f.duration].every((v) => v === null || count(v))
    || (f.expireAfterSendSeconds !== undefined && !videoExpiry(f.expireAfterSendSeconds, f.contentType, f.viewOnce))) throw refused();
  return { attachmentId: f.attachmentId.toLowerCase(), contentType: f.contentType, digest: f.digest.toString('base64'), key: f.key.toString('base64'),
    nonce: f.nonce.toString('base64'), size: f.size, viewOnce: f.viewOnce, ...(f.fileName !== null ? { fileName: f.fileName } : {}),
    ...(f.width !== null ? { width: f.width } : {}), ...(f.height !== null ? { height: f.height } : {}), ...(f.duration !== null ? { duration: f.duration } : {}),
    ...(f.expireAfterSendSeconds === undefined ? {} : { expireAfterSendSeconds: f.expireAfterSendSeconds }) };
}
/**
 * The padded canonical bytes of one outgoing attachment document; throws on any field the reader would refuse.
 * MSGR-6.13-DESKTOP: `groupId` (a group send) must be a lowercase UUID and is written between expireTimerSeconds and kind, the
 * sorted order of msgr-ios's "Group photo attachment" vector; a 1:1 document omits it and keeps its bytes.
 */
export function encodeAttachment(doc: Omit<PeerAttachment, 'kind'>): Buffer {
  const files = doc.attachments.map((f) => encodeFileValue(f));
  if (!count(doc.timestamp) || files.length === 0 || files.length > maxFiles || !(doc.expireTimerSeconds === null || count(doc.expireTimerSeconds))
    || !(doc.body === null || typeof doc.body === 'string')
    || !(doc.groupId === undefined || (typeof doc.groupId === 'string' && uuid.test(doc.groupId) && doc.groupId === doc.groupId.toLowerCase()))) throw refused();
  const value = { v: syncDocumentVersion, kind: attachmentKind, timestamp: doc.timestamp, attachments: files,
    ...(doc.body !== null && doc.body !== '' ? { body: doc.body } : {}), ...(doc.expireTimerSeconds ? { expireTimerSeconds: doc.expireTimerSeconds } : {}),
    ...(doc.groupId !== undefined ? { groupId: doc.groupId } : {}) };
  return pad(Buffer.from(canonicalJson(value), 'utf8'));
}

/** An https URL without credentials, or null (the signed object-store URLs; MSGR-5.5-IOS refuses a non-https one). */
export function signedUrl(v: unknown): URL | null {
  if (typeof v !== 'string' || v.length > 8192) return null;
  let url: URL;
  try { url = new URL(v); } catch { return null; }
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '' ? url : null;
}
const parse = (body: Uint8Array): unknown => { try { return JSON.parse(Buffer.from(body).toString('utf8')); } catch { return null; } };
/** The POST /v1/attachments/upload-url body: the SEALED byte count (1 .. attachmentMaxBytes). */
export function uploadUrlRequest(contentLength: number): string {
  if (!count(contentLength) || contentLength < 1 || contentLength > attachmentMaxBytes) throw refused();
  return JSON.stringify({ contentLength });
}
/** A 200 answer to upload-url, or null: a UUID id, an https URL, and exactly the signed content-length the request named. */
export function decodeUploadTicket(body: Uint8Array, contentLength: number): UploadTicket | null {
  const v = parse(body);
  if (!isObject(v) || typeof v.attachmentId !== 'string' || !uuid.test(v.attachmentId) || !signedUrl(v.uploadUrl) || !isObject(v.uploadHeaders)) return null;
  const headers = v.uploadHeaders;
  if (Object.keys(headers).join() !== 'content-length' || headers['content-length'] !== String(contentLength)) return null;
  return Object.freeze({ attachmentId: v.attachmentId.toLowerCase(), uploadUrl: v.uploadUrl as string, uploadHeaders: Object.freeze({ 'content-length': String(contentLength) }) });
}
/** A 200 answer to download-url: its https URL, or null. */
export function decodeDownloadUrl(body: Uint8Array): string | null {
  const v = parse(body);
  return isObject(v) && signedUrl(v.downloadUrl) ? v.downloadUrl as string : null;
}
