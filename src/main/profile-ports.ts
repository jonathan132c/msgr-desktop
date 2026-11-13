import { request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { isLowerUuid, strictBase64 } from './sync-codec.js';
import type { DeviceAuth } from './unlink.js';
import { profileAvatarMaxBytes, profileOverhead, profileNameBytes, profileAboutBytes } from './profile-codec.js';

/** GET-only. Device credentials go to the existing relay transport, never to the object transport. */
export const profileResponseLimit = 16_384, profileTransferTimeoutMs = 30_000;
export type ProfileRecord = Readonly<{ nameCiphertext: string; aboutCiphertext: string; identityKey: string; updatedAt: string; avatarUrl?: string }>;
type Authed = (method: 'GET' | 'DELETE' | 'PUT' | 'POST', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }>;
const failed = () => new Error('profile transport failed');
export function profileLocation(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\x00-\x1f\x7f]/.test(value)) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname !== '' && !url.username && !url.password && !url.hash ? url : null; } catch { return null; }
}
/** Producer fields only; updatedAt is an opaque token, never parsed as a clock. */
export function decodeProfileRecord(bytes: Uint8Array): ProfileRecord | null {
  try {
    if (bytes.length > profileResponseLimit) return null;
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    if (!Object.keys(r).every((k) => ['nameCiphertext', 'aboutCiphertext', 'identityKey', 'updatedAt', 'avatarUrl'].includes(k))
      || !strictBase64(r.nameCiphertext, profileNameBytes + profileOverhead) || !strictBase64(r.aboutCiphertext, profileAboutBytes + profileOverhead)
      || strictBase64(r.identityKey, 33)?.[0] !== 5 || typeof r.updatedAt !== 'string' || r.updatedAt.length === 0 || r.updatedAt.length > 256
      || (r.avatarUrl !== undefined && r.avatarUrl !== null && !profileLocation(r.avatarUrl))) return null;
    return Object.freeze({ nameCiphertext: r.nameCiphertext as string, aboutCiphertext: r.aboutCiphertext as string,
      identityKey: r.identityKey as string, updatedAt: r.updatedAt, ...(typeof r.avatarUrl === 'string' ? { avatarUrl: r.avatarUrl } : {}) });
  } catch { return null; }
}
export interface ProfileRoutes { get(aci: string, auth: DeviceAuth, signal: AbortSignal): Promise<ProfileRecord> }
/** Abort detaches from the bounded existing relay call; late relay responses are never used. */
export function profileRoutes(send: Authed): ProfileRoutes {
  return Object.freeze({ get: (aci: string, auth: DeviceAuth, signal: AbortSignal) => new Promise<ProfileRecord>((resolve, reject) => {
    if (!isLowerUuid(aci) || signal.aborted) { reject(failed()); return; }
    const abort = () => reject(failed());
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve().then(() => { if (signal.aborted) throw failed(); return send('GET', `/v1/profile/${aci}`, auth); }).then((answer) => {
      const record = answer.status === 200 ? decodeProfileRecord(answer.body) : null;
      if (signal.aborted || !record) reject(failed()); else resolve(record);
    }, () => reject(failed())).finally(() => signal.removeEventListener('abort', abort));
  }) });
}
export type ProfileRequester = (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
export interface ProfileObjects { get(url: string, signal: AbortSignal): Promise<Buffer> }
export type ProfileTimer = (fn: () => void, ms: number) => () => void;
const timer: ProfileTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); };
/** Bounded HTTPS GET, no redirects, cookies, auth, body or retries. Both idle and overall deadlines destroy the request. */
export function profileObjects(requester: ProfileRequester = httpsRequest as unknown as ProfileRequester,
  options: { timer?: ProfileTimer; timeoutMs?: number } = {}): ProfileObjects {
  return Object.freeze({ get: (location: string, signal: AbortSignal) => new Promise<Buffer>((resolve, reject) => {
    const url = profileLocation(location), timeout = options.timeoutMs ?? profileTransferTimeoutMs;
    if (!url || signal.aborted) { reject(failed()); return; }
    let req: ClientRequest | undefined, cancel = () => {}, ended = false, size = 0;
    const chunks: Buffer[] = [];
    const finish = (bytes?: Buffer) => {
      if (ended) { bytes?.fill(0); return; }
      ended = true; cancel(); signal.removeEventListener('abort', abort);
      for (const chunk of chunks) chunk.fill(0);
      chunks.length = 0;
      if (bytes) resolve(bytes); else reject(failed());
    };
    const abort = () => { finish(); req?.destroy(failed()); };
    try {
      req = requester(url, { method: 'GET', headers: {}, timeout }, (res) => {
        if (ended || res.statusCode !== 200) { abort(); res.destroy(); return; }
        const length = res.headers['content-length'];
        if (length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > profileAvatarMaxBytes)) { abort(); res.destroy(); return; }
        res.on('data', (chunk: Buffer) => {
          if (ended) return;
          size += chunk.length;
          if (size > profileAvatarMaxBytes) { abort(); return; }
          chunks.push(Buffer.from(chunk));
        });
        res.on('end', () => { if (!ended) { if (res.complete) finish(Buffer.concat(chunks, size)); else abort(); } });
        res.on('aborted', abort); res.on('error', abort);
      });
      req.on('timeout', abort); req.on('error', () => finish());
      signal.addEventListener('abort', abort, { once: true });
      cancel = (options.timer ?? timer)(abort, timeout);
      if (signal.aborted) abort(); else req.end();
    } catch { abort(); }
  }) });
}
