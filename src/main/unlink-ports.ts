import { request } from 'node:https';
import { httpsOrigin } from './link-ports.js';
import type { DeviceAuth, ProbeResult, RevocationSocket, WatchEnd } from './unlink.js';

/**
 * Production ports for unlinking (MSGR-12.9-DESKTOP), main process only; the renderer keeps connect-src 'none'. The
 * origin is the same validated dist/server-config.json origin linking uses. Every request carries this device's
 * Basic <aci>.<deviceId>:<password> auth in a header, never in a URL; nothing here logs, and no error carries a body,
 * a frame, a header or a credential.
 */
export const websocketPath = '/v1/websocket';
export const devicesPath = '/v1/devices';
/** Server close codes that are an explicit revocation: 4403 device unlinked, 4401 account deleted. */
export const revokedCloseCodes = Object.freeze([4403, 4401] as const);

const basic = (auth: DeviceAuth) => `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`;

/** The minimal WebSocket surface the watcher uses (the platform WebSocket in production, a fake in tests). */
export interface AuthedSocketLike {
  addEventListener(type: 'open' | 'error', fn: () => void): void;
  addEventListener(type: 'close', fn: (event: { code?: unknown }) => void): void;
  close(): void;
}
/** Maps how a socket ended to the watcher's two kinds: only the server's revocation codes are 'revoked'. */
export function classifyClose(code: unknown, opened: boolean, openMs = 0): WatchEnd {
  const known = typeof code === 'number' && Number.isInteger(code) ? code : 0;
  return Object.freeze({ kind: (revokedCloseCodes as readonly number[]).includes(known) ? 'revoked' : 'network', code: known, opened,
    openMs: opened && Number.isFinite(openMs) && openMs > 0 ? openMs : 0 });
}
/**
 * Opens wss://<host>/v1/websocket with this device's auth and reports only how it ended. Incoming frames are never
 * read (no message listener is attached), so no envelope is parsed, kept or acknowledged here. `now` times how long
 * the socket stayed open, which decides whether its end resets the reconnect backoff.
 */
export function watchSocket(origin: string, open: (url: string, headers: Record<string, string>) => AuthedSocketLike
  = (url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as AuthedSocketLike,
now: () => number = Date.now): (auth: DeviceAuth) => RevocationSocket {
  return (auth) => {
    let finish: (end: WatchEnd) => void = () => undefined;
    const ended = new Promise<WatchEnd>((resolve) => { finish = resolve; });
    const checked = httpsOrigin(origin);
    if (!checked) { finish(classifyClose(0, false)); return Object.freeze({ ended, close: () => undefined }); }
    let opened = false, done = false, openedAt = 0;
    // MSGR-12.10-DESKTOP: resolves when the authenticated upgrade succeeded (renewal evidence for idle expiry).
    let markOpen: () => void = () => undefined;
    const openedSignal = new Promise<void>((resolve) => { markOpen = resolve; });
    const end = (code: unknown) => { if (!done) { done = true; finish(classifyClose(code, opened, opened ? now() - openedAt : 0)); } };
    let socket: AuthedSocketLike;
    try { socket = open(`wss://${new URL(checked).host}${websocketPath}`, { authorization: basic(auth) }); } catch {
      end(0); return Object.freeze({ ended, close: () => undefined });
    }
    socket.addEventListener('open', () => { if (done) return; opened = true; openedAt = now(); markOpen(); });
    socket.addEventListener('close', (event) => end(event?.code));
    socket.addEventListener('error', () => undefined);
    return Object.freeze({ ended, opened: openedSignal, close: () => { end(1000); try { socket.close(); } catch { /* already closed */ } } });
  };
}

/**
 * One main-process HTTPS request with this device's auth: https only, no redirects, bounded body, timeout. A JSON
 * `body` (MSGR-12.5-DESKTOP's PUT /v1/keys) is sent with its exact byte length; it is never logged or echoed.
 */
export function httpsAuthed(origin: string, timeoutMs = 20000, limit = 4096):
  (method: 'GET' | 'DELETE' | 'PUT', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }> {
  return (method, path, auth, body) => new Promise((resolve, reject) => {
    const checked = httpsOrigin(origin);
    if (!checked) { reject(new Error('request refused')); return; }
    const payload = body === undefined ? null : Buffer.from(body, 'utf8');
    const headers: Record<string, string> = { authorization: basic(auth), accept: 'application/json',
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}) };
    const req = request(new URL(path, checked), { method, timeout: timeoutMs, headers }, (res) => {
      const chunks: Buffer[] = []; let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > limit) { req.destroy(new Error('response over limit')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => { if (res.complete) resolve({ status: res.statusCode ?? 0, body: new Uint8Array(Buffer.concat(chunks)) }); else reject(new Error('request failed')); });
      res.on('error', () => reject(new Error('request failed')));
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', () => reject(new Error('request failed')));
    req.end(payload ?? undefined);
  });
}
type Authed = ReturnType<typeof httpsAuthed>;
/** DELETE /v1/devices/:deviceId (a linked device may unlink itself); resolves with the status. */
export function httpsDeleteDevice(send: Authed): (auth: DeviceAuth, deviceId: number) => Promise<number> {
  return async (auth, deviceId) => {
    if (!Number.isInteger(deviceId) || deviceId < 2) throw new Error('request refused');
    return (await send('DELETE', `${devicesPath}/${deviceId}`, auth)).status;
  };
}
/** The server's single authentication-failure code (msgr-server src/auth/device-auth.ts UNAUTHORIZED_CODE). */
export const unauthorizedCode = 'UNAUTHORIZED';
/**
 * GET /v1/devices as the revocation probe: device auth runs before the primary-only check, so a linked device whose
 * credentials still hold gets 403 (NOT_PRIMARY_DEVICE) and a revoked one gets 401 UNAUTHORIZED. Only that exact 401 is
 * 'revoked'; anything else (a proxy's bare 401 included) is never treated as a revocation.
 */
export function httpsProbe(send: Authed): (auth: DeviceAuth) => Promise<ProbeResult> {
  return async (auth) => {
    let answer: { status: number; body: Uint8Array };
    try { answer = await send('GET', devicesPath, auth); } catch { return 'network'; }
    if (answer.status === 403 || answer.status === 200) return 'linked';
    if (answer.status !== 401) return 'network';
    let code: unknown;
    try { code = (JSON.parse(Buffer.from(answer.body).toString('utf8')) as { error?: { code?: unknown } })?.error?.code; } catch { return 'network'; }
    return code === unauthorizedCode ? 'revoked' : 'network';
  };
}
/** The reconnect wait: a real, unref'd timer. */
export const systemDelay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });
