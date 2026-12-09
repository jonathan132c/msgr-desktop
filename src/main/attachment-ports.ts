import { execFile } from 'node:child_process';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { open, stat, unlink } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { decodeDownloadUrl, decodeUploadTicket, downloadUrlPath, signedUrl, uploadUrlPath, uploadUrlRequest, type UploadTicket } from './attachments-codec.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production ports for attachments (MSGR-14.10-DESKTOP), main process only; the renderer keeps connect-src 'none' and has
 * no file authority. Two network paths, both https only, no redirects followed, bounded, nothing logged:
 *   - the relay's MSGR-5.1-SERVER routes over unlink-ports httpsAuthed (device Basic auth, the validated server origin only):
 *     POST /v1/attachments/upload-url {contentLength = the SEALED size} and GET /v1/attachments/:id/download-url;
 *   - the object store's SIGNED URLs those routes mint (another origin): a bare PUT of the ciphertext with exactly the signed
 *     headers, and a GET bounded by the expected sealed length. NEVER an Authorization header, a cookie or the device
 *     credential: the URL's own signature is the only authority (msgr-ios AttachmentObjectTransport does the same).
 * The OS dialogs are main-process Electron dialogs passed in structurally (no electron import here), so the renderer never
 * names a path: a picked file is read here, and decrypted bytes are written ONLY to the path the user chose in Save, then
 * marked as downloaded content (macOS quarantine xattr, Windows Zone.Identifier; Linux a named gap).
 */
export const routeResponseLimit = 16_384, signedResponseLimit = 65_536, transferTimeoutMs = 120_000;
/** One file read from disk for sending: at most this many bytes per chunk. */
export const readChunkBytes = 1_048_576;

type Authed = (method: 'GET' | 'DELETE' | 'PUT' | 'POST', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }>;
export interface AttachmentRoutes {
  /** A server-minted upload slot for `contentLength` sealed bytes; throws on any non-200 or off-shape answer. */
  uploadTicket(auth: DeviceAuth, contentLength: number): Promise<UploadTicket>;
  /** The signed GET URL of `attachmentId`; throws on any non-200 or off-shape answer. */
  downloadUrl(auth: DeviceAuth, attachmentId: string): Promise<string>;
}
/** Both calls take the service's stop signal: an abort destroys the request at once (it rejects), so stop() never waits on a transfer. */
export interface SignedTransfer {
  /** PUTs `body` to the signed URL with exactly `headers`; throws unless the store answered 2xx. */
  put(url: string, headers: Readonly<Record<string, string>>, body: Uint8Array, signal?: AbortSignal): Promise<void>;
  /** GETs the signed URL; throws unless 200 with at most `limit` bytes. */
  get(url: string, limit: number, signal?: AbortSignal): Promise<Buffer>;
}
const transportFailed = () => new Error('attachment transport failed');

export function attachmentRoutes(send: Authed): AttachmentRoutes {
  return Object.freeze({
    async uploadTicket(auth: DeviceAuth, contentLength: number): Promise<UploadTicket> {
      const answer = await send('POST', uploadUrlPath, auth, uploadUrlRequest(contentLength)).catch(() => { throw transportFailed(); });
      const ticket = answer.status === 200 ? decodeUploadTicket(answer.body, contentLength) : null;
      if (!ticket) throw transportFailed();
      return ticket;
    },
    async downloadUrl(auth: DeviceAuth, attachmentId: string): Promise<string> {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(attachmentId)) throw transportFailed();
      const answer = await send('GET', downloadUrlPath(attachmentId), auth).catch(() => { throw transportFailed(); });
      const url = answer.status === 200 ? decodeDownloadUrl(answer.body) : null;
      if (!url) throw transportFailed();
      return url;
    },
  });
}

/** node:https request's shape (injectable so the header discipline is provable without a network). */
export type Requester = (url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void) => ClientRequest;
/** The headers a signed PUT sends: exactly the signed ones (lowercased, string-valued); never authorization or cookie. */
export function signedHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const name = k.toLowerCase();
    if (typeof v !== 'string' || name === 'authorization' || name === 'cookie' || name === 'proxy-authorization' || !/^[a-z0-9-]+$/.test(name)) throw transportFailed();
    out[name] = v;
  }
  return out;
}
export function signedTransfer(requester: Requester = httpsRequest as unknown as Requester, timeoutMs = transferTimeoutMs): SignedTransfer {
  const exchange = (method: 'PUT' | 'GET', url: string, headers: Record<string, string>, body: Uint8Array | null, limit: number, signal?: AbortSignal) =>
    new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const target = signedUrl(url);
      if (!target || signal?.aborted) { reject(transportFailed()); return; }
      let req: ClientRequest;
      const onAbort = () => req.destroy(transportFailed());
      const done = () => signal?.removeEventListener('abort', onAbort);
      try {
        req = requester(target, { method, headers, timeout: timeoutMs }, (res) => {
          const chunks: Buffer[] = []; let total = 0, over = false;
          res.on('data', (chunk: Buffer) => { total += chunk.length; if (total > limit) { over = true; req.destroy(transportFailed()); return; } if (!over) chunks.push(chunk); });
          res.on('end', () => { done(); if (res.complete && !over) resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }); else reject(transportFailed()); });
          res.on('error', () => { done(); reject(transportFailed()); });
        });
      } catch { reject(transportFailed()); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('timeout', () => req.destroy(transportFailed()));
      req.on('error', () => { done(); reject(transportFailed()); });
      req.end(body ?? undefined);
    });
  return Object.freeze({
    async put(url: string, headers: Readonly<Record<string, string>>, body: Uint8Array, signal?: AbortSignal): Promise<void> {
      const sent = signedHeaders(headers);
      if (sent['content-length'] !== String(body.length)) throw transportFailed();
      const answer = await exchange('PUT', url, sent, body, signedResponseLimit, signal);
      if (answer.status < 200 || answer.status > 299) throw transportFailed();
    },
    async get(url: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
      const answer = await exchange('GET', url, {}, null, limit, signal);
      if (answer.status !== 200) { answer.body.fill(0); throw transportFailed(); }
      return answer.body;
    },
  });
}

/** The MIME type a picked file is labelled with (by extension; anything else is a generic file). */
const types: Readonly<Record<string, string>> = Object.freeze({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.pdf': 'application/pdf', '.txt': 'text/plain', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
  '.mov': 'video/quicktime', '.zip': 'application/zip' });
export const contentTypeFor = (name: string) => types[extname(name).toLowerCase()] ?? 'application/octet-stream';
export type PickedFile = Readonly<{ name: string; type: string; size: number; chunks: () => AsyncGenerator<Buffer> }>;
/** Structural main-process file ports; a read spy observes the actual allocation, including an unread suffix. */
export type PickedFileDeps = Readonly<{
  stat(path: string): Promise<{ isFile(): boolean; size: number }>;
  open(path: string, flags: 'r'): Promise<{
    read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
    close(): Promise<void>;
  }>;
}>;
export const pickedFileDeps: PickedFileDeps = Object.freeze({ stat, open });
/**
 * The OS picker's file (never the renderer's): a bounded chunk reader. Each yielded view is valid until the consumer
 * advances or closes the generator; append() copies/seals it synchronously before then. Every original allocation is
 * zeroed in full, also on a short/failed read or consumer cancellation (MSGR-14.19-DESKTOP).
 */
export async function readPicked(path: string, deps: PickedFileDeps = pickedFileDeps): Promise<PickedFile | null> {
  const info = await deps.stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const size = info.size;
  async function* chunks(): AsyncGenerator<Buffer> {
    const handle = await deps.open(path, 'r');
    try {
      for (let at = 0; at < size;) {
        const buffer = Buffer.alloc(Math.min(readChunkBytes, size - at));
        try {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
          if (bytesRead === 0) throw transportFailed();
          at += bytesRead; yield buffer.subarray(0, bytesRead);
        } finally { buffer.fill(0); }
      }
    } finally { await handle.close(); }
  }
  return Object.freeze({ name: basename(path), type: contentTypeFor(path), size, chunks });
}
/** The ports writeChosenFile uses, injectable so each OS branch is provable on any host. `run` is execFile: no shell. */
export type ChosenFileDeps = Readonly<{
  platform: NodeJS.Platform;
  write: (path: string, data: Uint8Array | string, mode: number) => Promise<void>;
  remove: (path: string) => Promise<void>;
  run: (file: string, args: readonly string[]) => Promise<void>;
  now: () => number;
}>;
export const markTimeoutMs = 10_000;
export const chosenFileDeps: ChosenFileDeps = Object.freeze({
  platform: process.platform,
  // `mode` applies only when the file is created: a chosen path that already exists (an overwrite the dialog confirmed) is
  // narrowed to `mode` BEFORE any byte is written, so plaintext never lands under its older, wider permissions. Windows has
  // no POSIX modes (and the Zone.Identifier stream is no file of its own), so the narrowing is POSIX only.
  write: async (path: string, data: Uint8Array | string, mode: number) => {
    // An open that fails truncated nothing: marked, so the caller never removes a file it did not write (an existing read-only one).
    const handle = await open(path, 'w', mode).catch((error: unknown) => { throw Object.assign(new Error('attachment save failed'), { opened: false, cause: error }); });
    try { if (process.platform !== 'win32') await handle.chmod(mode); await handle.writeFile(data); } finally { await handle.close(); }
  },
  remove: (path: string) => unlink(path),
  run: (file: string, args: readonly string[]) => new Promise<void>((resolve, reject) => {
    execFile(file, [...args], { timeout: markTimeoutMs, windowsHide: true }, (error) => { if (error) reject(new Error('attachment save failed')); else resolve(); });
  }),
  now: () => Date.now(),
});
/**
 * Writes decrypted bytes to the user-chosen path (owner read/write only, an overwritten file included), then marks the file as downloaded content, so the
 * OS checks a peer-named x.exe or .app (Gatekeeper / SmartScreen) before it opens: macOS the com.apple.quarantine xattr
 * (/usr/bin/xattr, Node has no xattr API), Windows the Zone.Identifier stream (ZoneId=3, Internet). Linux has no equivalent:
 * a named gap, nothing marked. A marking failure removes the just-written file and rejects, never an unmarked file left.
 * The ONLY plaintext write of the feature.
 */
export async function writeChosenFile(path: string, bytes: Uint8Array, deps: ChosenFileDeps = chosenFileDeps): Promise<void> {
  try {
    // A write that fails part way would leave unmarked plaintext at the chosen path: it is removed like a failed marking.
    // An open that failed (`opened: false`) wrote nothing, so whatever is at the path is left alone.
    await deps.write(path, bytes, 0o600).catch((error: unknown) => { throw (error as { opened?: boolean })?.opened === false ? Object.assign(new Error('attachment save failed'), { keep: true }) : error; });
    if (deps.platform === 'win32') await deps.write(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', 0o600);
    else if (deps.platform === 'darwin') await deps.run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0083;${Math.floor(deps.now() / 1000).toString(16)};Messenger Desktop;`, path]);
  } catch (error) {
    if ((error as { keep?: boolean }).keep !== true) await deps.remove(path).catch(() => undefined);
    throw new Error('attachment save failed');
  }
}

export interface AttachmentDialogs {
  /**
   * The OS open dialog: one file path, or null when cancelled. MSGR-23.21-DESKTOP: `filter` ('image' = jpg / jpeg / png, 'video' = mp4 / mov / m4v)
   * only narrows what the dialog offers (the story composer; story-media.ts checks the file itself); without it the dialog is unchanged.
   */
  pick(filter?: 'image' | 'video'): Promise<string | null>;
  /** The OS save dialog prefilled with `defaultName`: the chosen path, or null when cancelled. */
  saveTo(defaultName: string): Promise<string | null>;
}
type OpenResult = { canceled: boolean; filePaths: string[] };
type SaveResult = { canceled: boolean; filePath?: string };
/** Electron's dialog module, structurally (main.ts passes it): modal to the window when there is one. */
export interface DialogModule {
  showOpenDialog(options: { properties: ['openFile']; filters?: Array<{ name: string; extensions: string[] }> }): Promise<OpenResult>;
  showSaveDialog(options: { defaultPath: string }): Promise<SaveResult>;
}
/** MSGR-23.21-DESKTOP: the story composer's open-dialog filters (a convenience: the main process re-checks every picked file). */
const pickFilters = Object.freeze({ image: Object.freeze({ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }), video: Object.freeze({ name: 'Videos', extensions: ['mp4', 'mov', 'm4v'] }) });
export function electronDialogs(dialog: DialogModule): AttachmentDialogs {
  return Object.freeze({
    pick: async (filter?: 'image' | 'video') => {
      const options = filter === 'image' || filter === 'video' ? { properties: ['openFile'] as ['openFile'], filters: [{ ...pickFilters[filter], extensions: [...pickFilters[filter].extensions] }] }
        : { properties: ['openFile'] as ['openFile'] };
      const r = await dialog.showOpenDialog(options); return r.canceled ? null : r.filePaths[0] ?? null;
    },
    saveTo: async (defaultName: string) => { const r = await dialog.showSaveDialog({ defaultPath: defaultName }); return r.canceled || !r.filePath ? null : r.filePath; },
  });
}
