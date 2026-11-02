import { createHash, randomBytes, type Hash } from 'node:crypto';
import type { AttachmentDialogs, AttachmentRoutes, PickedFile, SignedTransfer } from './attachment-ports.js';
import { attachmentMaxBytes, chunkPlaintextBytes, createChunkSealer, encodeAttachment, fitsCap, keyBytes, maxContentType, maxFileName, nonceBytes, openChunks, sealedLength,
  type ChunkSealer, type PeerAttachment } from './attachments-codec.js';
import type { ChatMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { AttachmentSink, Messages, SendState } from './messages.js';
import type { DeviceAuth } from './unlink.js';
import type { MessageSearch } from './search.js';

/**
 * Encrypted attachments up to 100 MiB (MSGR-14.10-DESKTOP), main process only, over the published MSGR-5.5-IOS contract
 * (attachments-codec.ts) and the MSGR-5.1-SERVER object store. The renderer reaches it only through attachments-boundary.ts
 * by opaque refs; no path, attachment id, URL or key crosses.
 *   - ingest (picker / drag-drop / paste): begin() declares name, type and size; the cap is checked on the SEALED size
 *     before anything is stored or requested (`too-large`: nothing written, nothing sent). The bytes are sealed AS THEY
 *     ARRIVE with a fresh random key + base nonce (chunked AEAD); at most one plaintext chunk is held, in memory, zeroed once
 *     sealed. No plaintext temporary file ever exists, so an interrupted ingest leaves nothing on disk; a staged (sealed,
 *     in-memory) attachment is bounded (maxStaged: a full begin() evicts the oldest slot nobody can retry, never a failed upload
 *     the renderer holds a retry ref for nor one in flight, and is refused only while every slot is one) and dropped on stop().
 *   - send: POST upload-url for the exact sealed length, PUT the ciphertext to the signed URL (exactly its signed headers,
 *     never an Authorization header). A failed upload is `failed` and stays staged, so a retry of the same ref re-issues
 *     BOTH requests (a fresh slot, the ciphertext again). Then the attachment document (key, nonce, ciphertext digest) goes
 *     through messages.ts sendAttachment: the same per-device libsignal sealing and retained outbox as a text (offline it is
 *     retained and re-sealed on reconnect). The ciphertext is kept in the encrypted device store (putAttachment, under its
 *     own store seal) and the pointers in one sealed record per message (inbox/attachment/<messageRef>, msgr-attachment/1).
 *   - receive: messages.ts hands each authorized, decrypted 1:1 attachment document to sink() BEFORE its row is written;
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
 * Named gaps: attachments go to direct chats only (a group message carries only text, MSGR-6.3-IOS) and leave no own-device
 * copy (no published sentSync carries one); images are sent as files, not re-encoded (no isolated image decoder here yet);
 * a disappearing attachment message's stored ciphertext stays until the wipe. Nothing here logs.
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
export type BeginState = 'open' | 'too-large' | 'unavailable';
export type AttachmentSendState = SendState | 'too-large' | 'failed' | 'incomplete' | 'cancelled';
export type AttachmentState = 'sent' | 'downloading' | 'ready' | 'transport' | 'decrypt';
export type AttachmentRow = Readonly<{ fileLabel: string; sizeLabel: string; state: AttachmentState }>;
type StoredFile = { attachmentId: string; contentType: string; key: string; nonce: string; digest: string; size: number; fileName: string | null; stored: boolean };
type Record_ = { format: typeof attachmentFormat; outgoing: boolean; state: AttachmentState; files: StoredFile[] };
type Staged = { name: string; type: string; size: number; key: Buffer; nonce: Buffer; sealer: ChunkSealer; sealed: Buffer[]; ciphertext: Buffer | null;
  /** SHA-256 over the ciphertext, fed chunk by chunk as each is sealed (never one call over the whole file); `digest` once finished. */
  hash: Hash; digest: Buffer | null;
  /** In flight, or a failed upload the renderer holds a retry ref for: never evicted. */ held: boolean };

export interface AttachmentPorts {
  store(): Pick<DeviceStore, 'get' | 'put' | 'putAttachment' | 'getAttachment'> | null;
  /** This linked device's auth, or null when not linked. */
  auth(): DeviceAuth | null;
  routes: AttachmentRoutes;
  transfer: SignedTransfer;
  messages(): Pick<Messages, 'sendAttachment'> | null;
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
  /** The automatic per-message download budget in sealed bytes (default maxAutoDownloadBytes). */
  autoDownloadBytes?: number;
}
/**
 * The production `live` port: `messageRef` is the focused message of one chat the list shows now, in its live history
 * (a deleted or expired message is never there). ponytail: one transcript lookup per listed chat (an explicit Save / Try
 * again only); a messageRef -> chat index if that ever shows up in a profile.
 */
export function liveMessage(search: Pick<MessageSearch, 'transcript'>, chats: { rows(): readonly { ref: string }[] }, messageRef: string): boolean {
  return chats.rows().some((r) => { const t = search.transcript(r.ref, messageRef); return t !== null && t.focus >= 0 && t.messages[t.focus]?.messageRef === messageRef; });
}
export interface Attachments {
  /** Declares one file; `too-large` when its sealed size passes the cap. Throws on a malformed declaration (refused whole). */
  begin(file: Readonly<{ name: string; type: string; size: number }>): Readonly<{ state: BeginState; ref: string }>;
  /** Seals the next bytes of a staged file; throws on an unknown ref or bytes past the declared size. */
  append(ref: string, bytes: Uint8Array): void;
  /** Uploads a fully appended staged file and sends it to the listed direct chat `chatRef`; throws on an unknown ref. */
  send(ref: string, chatRef: string, caption: string): Promise<Readonly<{ state: AttachmentSendState; messageRef: string }>>;
  /** The OS picker, then the same ingest and send (no path crosses to the renderer). */
  pick(chatRef: string, caption: string): Promise<Readonly<{ state: AttachmentSendState; messageRef: string }>>;
  /** Explicit Save of a ready attachment message: false when not ready or cancelled. */
  save(messageRef: string): Promise<boolean>;
  /** Re-fetches a failed download (a fresh download-url + ciphertext); the resulting state, or null for no such message. */
  retry(messageRef: string): Promise<AttachmentState | null>;
  /** The transcript row's attachment view, or null when `messageRef` is not an attachment message. */
  row(messageRef: string): AttachmentRow | null;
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
  && typeof f.nonce === 'string' && typeof f.digest === 'string' && Number.isSafeInteger(f.size) && (f.fileName === null || typeof f.fileName === 'string') && typeof f.stored === 'boolean';
/** missing -> null; off-schema -> throws (fail closed). */
function readRecord(store: Pick<DeviceStore, 'get'>, messageRef: string): Record_ | null {
  const v = store.get(attachmentNamespace, attachmentRecordId(messageRef));
  if (v === undefined) return null;
  if (!isObject(v) || v.format !== attachmentFormat || typeof v.outgoing !== 'boolean' || !states.includes(v.state as AttachmentState)
    || !Array.isArray(v.files) || v.files.length === 0 || !v.files.every(validFile)) throw new Error('attachment record unreadable');
  return v as unknown as Record_;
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
/** Keeps freshly sealed chunks and feeds each to the staged file's running digest (one chunk at a time, as it is sealed). */
const keep = (s: Staged, chunks: readonly Buffer[]) => { for (const c of chunks) { s.hash.update(c); s.sealed.push(c); } };
/** One turn of the event loop: long work over a 100 MiB file yields between 1 MiB steps, so IPC keeps being answered. */
const yieldTurn = () => new Promise<void>((resolve) => { setImmediate(resolve); });
/** The digest, then every chunk opened (and zeroed) one at a time, yielding between steps; true when it opens to exactly `file.size` bytes. */
async function verifies(sealed: Buffer, file: StoredFile): Promise<boolean> {
  const hash = createHash('sha256');
  for (let at = 0; at < sealed.length; at += chunkPlaintextBytes) { hash.update(sealed.subarray(at, at + chunkPlaintextBytes)); await yieldTurn(); }
  if (!hash.digest().equals(Buffer.from(file.digest, 'base64'))) return false;
  const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64');
  let total = 0;
  try {
    for (const plain of openChunks(key, nonce, sealed)) { total += plain.length; plain.fill(0); await yieldTurn(); }
    return total === file.size;
  } catch { return false; } finally { key.fill(0); nonce.fill(0); }
}

export function createAttachments(ports: AttachmentPorts): Attachments {
  const random = ports.random ?? randomBytes, autoBudget = ports.autoDownloadBytes ?? maxAutoDownloadBytes;
  const staged = new Map<string, Staged>(), inFlight = new Set<Promise<unknown>>(), downloading = new Set<string>(), revs = new Map<string, number>();
  const aborts = new AbortController(), waiting: Array<() => void> = [];
  let stopped = false, rev = 0, running = 0;
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const drop = (ref: string) => { const s = staged.get(ref); if (!s) return; staged.delete(ref); s.key.fill(0); s.nonce.fill(0); };
  const write = async (store: Pick<DeviceStore, 'put'>, messageRef: string, record: Record_) => {
    await store.put(attachmentNamespace, attachmentRecordId(messageRef), record); rev++; revs.set(messageRef, (revs.get(messageRef) ?? 0) + 1);
  };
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
      if (!(await verifies(sealed, file))) { state = 'decrypt'; break; }
      await store.putAttachment(storedAttachmentId(file.attachmentId), sealed);
      file.stored = true;
    }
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
  async function sendStaged(ref: string, chatRef: string, caption: string) {
    const s = staged.get(ref);
    if (s) s.held = true;
    let state = '';
    try { const r = await sendOnce(ref, chatRef, caption); state = r.state; return r; } finally { if (s) s.held = state === 'failed'; }
  }

  async function sendOnce(ref: string, chatRef: string, caption: string) {
    const s = staged.get(ref);
    if (!s || !isRef(chatRef) || typeof caption !== 'string') throw new Error('attachment refused');
    const member = ports.chats()?.members().find((m) => m.row.ref === chatRef);
    if (!member) throw new Error('attachment refused');
    if (member.row.kind !== 'direct') { drop(ref); return Object.freeze({ state: 'unsupported' as const, messageRef: '' }); }
    if (!s.ciphertext) {
      try { keep(s, s.sealer.finish()); } catch { drop(ref); return Object.freeze({ state: 'incomplete' as const, messageRef: '' }); }
      s.digest = s.hash.digest();
      s.ciphertext = Buffer.concat(s.sealed); s.sealed = [];
    }
    const store = ports.store(), auth = ports.auth(), messages = ports.messages();
    if (!store || !auth || !messages || stopped) return Object.freeze({ state: 'unavailable' as const, messageRef: '' });
    const ciphertext = s.ciphertext, digest = s.digest as Buffer;
    let attachmentId: string;
    // Every attempt is a fresh slot and a fresh PUT of the same ciphertext: a retry always re-issues the encrypted transport.
    try {
      const ticket = await ports.routes.uploadTicket(auth, ciphertext.length);
      await ports.transfer.put(ticket.uploadUrl, ticket.uploadHeaders, ciphertext, aborts.signal);
      attachmentId = ticket.attachmentId;
    } catch { return Object.freeze({ state: 'failed' as const, messageRef: '' }); }
    const file = { attachmentId, contentType: s.type, digest, key: s.key, nonce: s.nonce, size: s.size, viewOnce: false,
      fileName: s.name === '' ? null : s.name, width: null, height: null, duration: null };
    const stored: StoredFile = { attachmentId, contentType: s.type, key: s.key.toString('base64'), nonce: s.nonce.toString('base64'), digest: digest.toString('base64'),
      size: s.size, fileName: file.fileName, stored: true };
    const result = await messages.sendAttachment(chatRef, caption, (timestamp, timer) => encodeAttachment({ timestamp, attachments: [file], body: caption === '' ? null : caption,
      expireTimerSeconds: timer > 0 ? timer : null }), async (messageRef) => {
      await store.putAttachment(storedAttachmentId(attachmentId), ciphertext);
      await write(store, messageRef, { format: attachmentFormat, outgoing: true, state: 'sent', files: [stored] });
    });
    drop(ref);
    return Object.freeze({ state: result.state, messageRef: result.messageRef });
  }

  const self: Attachments = Object.freeze({
    begin(file: Readonly<{ name: string; type: string; size: number }>) {
      if (!isObject(file) || typeof file.name !== 'string' || typeof file.type !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('attachment refused');
      if (!fitsCap(file.size)) return Object.freeze({ state: 'too-large' as const, ref: '' });
      if (stopped || !ports.store()) return Object.freeze({ state: 'unavailable' as const, ref: '' });
      // Full: the oldest slot nobody can retry (an abandoned ingest, an `unavailable` or refused send) goes; a held one never
      // does, so while every slot is a failed upload awaiting Send (or one in flight) the new file is refused instead.
      if (staged.size >= maxStaged) {
        const free = [...staged].find(([, s]) => !s.held)?.[0];
        if (free === undefined) return Object.freeze({ state: 'unavailable' as const, ref: '' });
        drop(free);
      }
      const ref = random(16).toString('hex'), key = random(keyBytes), nonce = random(nonceBytes);
      staged.set(ref, { name: cleanName(file.name), type: cleanType(file.type), size: file.size, key, nonce, sealer: createChunkSealer(key, nonce, file.size), sealed: [], ciphertext: null,
        hash: createHash('sha256'), digest: null, held: false });
      return Object.freeze({ state: 'open' as const, ref });
    },
    append(ref: string, bytes: Uint8Array) {
      const s = isRef(ref) ? staged.get(ref) : undefined;
      if (!s || s.ciphertext || !(bytes instanceof Uint8Array) || bytes.length > maxAppendBytes) throw new Error('attachment refused');
      try { keep(s, s.sealer.push(bytes)); } catch { drop(ref); throw new Error('attachment refused'); }
    },
    send: (ref: string, chatRef: string, caption: string) => track(sendStaged(ref, chatRef, caption)),
    async pick(chatRef: string, caption: string) {
      if (!isRef(chatRef) || !ports.chats()?.members().some((m) => m.row.ref === chatRef)) throw new Error('attachment refused');
      const path = await ports.dialogs.pick();
      const picked = path === null ? null : await ports.readPicked(path);
      if (!picked) return Object.freeze({ state: 'cancelled' as const, messageRef: '' });
      const opened = self.begin({ name: picked.name, type: picked.type, size: picked.size });
      if (opened.state !== 'open') return Object.freeze({ state: opened.state === 'too-large' ? 'too-large' as const : 'unavailable' as const, messageRef: '' });
      try { for await (const chunk of picked.chunks()) for (let at = 0; at < chunk.length; at += maxAppendBytes) self.append(opened.ref, chunk.subarray(at, at + maxAppendBytes)); } catch {
        drop(opened.ref); return Object.freeze({ state: 'incomplete' as const, messageRef: '' });
      }
      // The renderer holds no ref for a picker send, so a file that did not go is dropped (never an orphan holding a slot).
      const r = await self.send(opened.ref, chatRef, caption);
      if (r.state === 'failed' || r.state === 'unavailable') drop(opened.ref);
      return r;
    },
    async save(messageRef: string) {
      if (!isRef(messageRef)) throw new Error('attachment refused');
      const store = ports.store();
      const record = store ? readRecord(store, messageRef) : null;
      if (!store || !record || (record.state !== 'ready' && record.state !== 'sent') || !ports.live(messageRef)) return false;
      const file = record.files[0] as StoredFile;
      const sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
      if (!sealed) return false;
      const path = await ports.dialogs.saveTo(label({ ...record, files: [file] }));
      // Re-checked once the dialog returns: the message may have expired or been deleted while it was open.
      if (path === null || !ports.live(messageRef)) return false;
      // Opened chunk by chunk, yielding between chunks, so a 100 MiB Save never holds the main process for the whole file; each
      // opened chunk is copied into ONE buffer of the declared size and zeroed at once, so the plaintext is held once, not twice.
      const key = Buffer.from(file.key, 'base64'), nonce = Buffer.from(file.nonce, 'base64'), plain = Buffer.alloc(file.size);
      let at = 0;
      try {
        for (const part of openChunks(key, nonce, sealed)) {
          const fits = at + part.length <= plain.length;
          if (fits) part.copy(plain, at);
          at += part.length; part.fill(0);
          if (!fits) throw new Error('attachment unreadable');
          await yieldTurn();
        }
        if (at !== plain.length) throw new Error('attachment unreadable');
      } catch (error) { plain.fill(0); throw error; } finally { key.fill(0); nonce.fill(0); }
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
      return record && Object.freeze({ fileLabel: label(record), sizeLabel: sizeLabel(record.files.reduce((n, f) => n + f.size, 0)), state: shown(messageRef, record) });
    },
    revision: (messageRefs?: readonly string[]) => (messageRefs === undefined ? rev : messageRefs.reduce((n, r) => n + (revs.get(r) ?? 0), 0)),
    sink: (): AttachmentSink => Object.freeze({
      async received(messageRef: string, doc: PeerAttachment, auto: boolean) {
        const store = ports.store();
        if (!store || stopped || typeof auto !== 'boolean') throw new Error('attachments unavailable');
        if (readRecord(store, messageRef)) return;
        const files = doc.attachments.map((f): StoredFile => ({ attachmentId: f.attachmentId, contentType: cleanType(f.contentType), key: f.key.toString('base64'),
          nonce: f.nonce.toString('base64'), digest: f.digest.toString('base64'), size: f.size, fileName: f.fileName === null ? null : cleanName(f.fileName), stored: false }));
        // Not an accepted (or locally started) chat: the row and pointers land, nothing is fetched until the user's Try again.
        if (auto) downloading.add(messageRef);
        try { await write(store, messageRef, { format: attachmentFormat, outgoing: false, state: auto ? 'downloading' : 'transport', files }); } catch (error) { downloading.delete(messageRef); throw error; }
        if (auto) void startDownload(messageRef, autoBudget);
      },
    }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; aborts.abort(); for (const ref of [...staged.keys()]) drop(ref); },
  });
  return self;
}
