import { request } from 'node:https';
import { httpsOrigin } from './link-ports.js';
import type { DeviceAuth, ProbeResult, RevocationSocket, WatchEnd } from './unlink.js';

/**
 * Production ports for unlinking (MSGR-12.9-DESKTOP), main process only; the renderer keeps connect-src 'none'. The
 * origin is the same validated dist/server-config.json origin linking uses. Every request carries this device's
 * Basic <aci>.<deviceId>:<password> auth in a header, never in a URL; nothing here logs, and no error carries a body,
 * a frame, a header or a credential. MSGR-12.12-DESKTOP adds the delivery SocketLink to the same socket and optional
 * extra request headers (the protocol-compatibility pair); neither adds a network path.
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
  addEventListener(type: 'message', fn: (event: { data?: unknown }) => void): void;
  send?(data: string): void;
  close(): void;
}
/** One opened authenticated socket as the delivery session sees it (MSGR-12.12-DESKTOP): send a text frame; false once ended. */
export interface DeliveryConnection { send(text: string): boolean }
/** What the delivery session does with one opened socket's frames and its end. */
export interface FrameSink { frame(data: unknown): void; ended(): void }
/**
 * MSGR-12.12-DESKTOP: the delivery session rides on the SAME authenticated socket (the server keeps one socket per device
 * and closes an older one with 4409), so the watcher stays its only owner and reconnect loop. `headers` are sent on the
 * upgrade (the msgr-protocol-compatibility-v1 x-msgr-protocol/x-msgr-client pair); `attach` is called once the upgrade
 * opened, and only then are frames read.
 */
export interface SocketLink { headers?: Readonly<Record<string, string>>; attach?(connection: DeliveryConnection): FrameSink }
/** Maps how a socket ended to the watcher's two kinds: only the server's revocation codes are 'revoked'. */
export function classifyClose(code: unknown, opened: boolean, openMs = 0): WatchEnd {
  const known = typeof code === 'number' && Number.isInteger(code) ? code : 0;
  return Object.freeze({ kind: (revokedCloseCodes as readonly number[]).includes(known) ? 'revoked' : 'network', code: known, opened,
    openMs: opened && Number.isFinite(openMs) && openMs > 0 ? openMs : 0 });
}
/**
 * Opens wss://<host>/v1/websocket with this device's auth and reports how it ended. Without a delivery `link` incoming
 * frames are never read; with one (MSGR-12.12-DESKTOP) they are handed, only after the upgrade opened and only until the
 * socket ended, to the link's FrameSink, which parses, persists and acknowledges them. `now` times how long the socket
 * stayed open, which decides whether its end resets the reconnect backoff.
 */
export function watchSocket(origin: string, open: (url: string, headers: Record<string, string>) => AuthedSocketLike
  = (url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as AuthedSocketLike,
now: () => number = Date.now, link: SocketLink = {}): (auth: DeviceAuth) => RevocationSocket {
  return (auth) => {
    let finish: (end: WatchEnd) => void = () => undefined;
    const ended = new Promise<WatchEnd>((resolve) => { finish = resolve; });
    const checked = httpsOrigin(origin);
    if (!checked) { finish(classifyClose(0, false)); return Object.freeze({ ended, close: () => undefined }); }
    let opened = false, done = false, openedAt = 0, sink: FrameSink | null = null;
    // MSGR-12.10-DESKTOP: resolves when the authenticated upgrade succeeded (renewal evidence for idle expiry).
    let markOpen: () => void = () => undefined;
    const openedSignal = new Promise<void>((resolve) => { markOpen = resolve; });
    const end = (code: unknown) => {
      if (done) return;
      done = true; finish(classifyClose(code, opened, opened ? now() - openedAt : 0));
      try { sink?.ended(); } catch { /* the session's own failure never changes how the socket ended */ }
    };
    let socket: AuthedSocketLike;
    try { socket = open(`wss://${new URL(checked).host}${websocketPath}`, { ...link.headers, authorization: basic(auth) }); } catch {
      end(0); return Object.freeze({ ended, close: () => undefined });
    }
    socket.addEventListener('open', () => {
      if (done) return;
      opened = true; openedAt = now(); markOpen();
      if (!link.attach) return;
      const connection: DeliveryConnection = Object.freeze({ send: (text: string) => {
        if (done || typeof socket.send !== 'function') return false;
        try { socket.send(text); return true; } catch { return false; }
      } });
      try { sink = link.attach(connection); } catch { sink = null; }
    });
    // No link, no message listener: the revocation-only watcher never reads a frame.
    if (link.attach) socket.addEventListener('message', (event) => { if (!done && sink) { try { sink.frame(event?.data); } catch { /* refused frame */ } } });
    socket.addEventListener('close', (event) => end(event?.code));
    socket.addEventListener('error', () => undefined);
    return Object.freeze({ ended, opened: openedSignal, close: () => { end(1000); try { socket.close(); } catch { /* already closed */ } } });
  };
}

/** A request failure that provably never reached the server (no connection existed): `unsent: true`. */
export const unsentError = (message: string) => Object.assign(new Error(message), { unsent: true as const });
/** True for httpsAuthed's never-sent failures (unsentError); anything else may have reached the server. */
export const wasUnsent = (error: unknown) => typeof error === 'object' && error !== null && (error as { unsent?: unknown }).unsent === true;
/** The request headers httpsAuthed sends: `extra` first, so it can never replace auth, accept or the content headers. */
export function authedHeaders(auth: DeviceAuth, payload: Buffer | null, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { ...extra, authorization: basic(auth), accept: 'application/json',
    ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}) };
}
/**
 * One main-process HTTPS request with this device's auth: https only, no redirects, bounded body, timeout. A JSON
 * `body` (MSGR-12.5-DESKTOP's PUT /v1/keys) is sent with its exact byte length; it is never logged or echoed. `extra`
 * headers (MSGR-12.12-DESKTOP: the x-msgr-protocol/x-msgr-client pair) are sent as given and can never replace the
 * authorization, accept or content headers. MSGR-14.10-DESKTOP adds POST for /v1/attachments/upload-url (same origin, auth, bounds);
 * MSGR-15.3-DESKTOP adds PATCH for /v1/groups/:id (groups-ports.ts), and a failure that happened before any connection to the
 * server existed (refused origin, DNS, connection refused, a timeout before connect) rejects with `unsent: true` (unsentError): the
 * request provably never left. Every other failure (a connected socket, a lost or truncated answer) may have reached the server.
 */
export function httpsAuthed(origin: string, timeoutMs = 20000, limit = 4096, extra: Readonly<Record<string, string>> = {}, requester = request):
  (method: 'GET' | 'DELETE' | 'PUT' | 'POST' | 'PATCH', path: string, auth: DeviceAuth, body?: string, signal?: AbortSignal) => Promise<{ status: number; body: Uint8Array }> {
  return (method, path, auth, body, signal) => new Promise((resolve, reject) => {
    const checked = httpsOrigin(origin);
    if (!checked || signal?.aborted) { reject(unsentError('request refused')); return; }
    const target = new URL(path, checked);
    if (target.origin !== checked || target.username || target.password) { reject(unsentError('request refused')); return; }
    const payload = body === undefined ? null : Buffer.from(body, 'utf8');
    const headers = authedHeaders(auth, payload, extra);
    const timeout = () => req.destroy(new Error('request timed out'));
    let deadline: NodeJS.Timeout | undefined;
    const done = () => clearTimeout(deadline);
    const req = requester(target, { method, timeout: timeoutMs, headers, signal }, (res) => {
      const chunks: Buffer[] = []; let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > limit) { req.destroy(new Error('response over limit')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => { done(); if (res.complete) resolve({ status: res.statusCode ?? 0, body: new Uint8Array(Buffer.concat(chunks)) }); else reject(new Error('request failed')); });
      res.on('error', () => { done(); reject(new Error('request failed')); });
    });
    let connected = false; // a TCP connection to the server existed: from then on the request may have reached it
    req.on('socket', (socket: { connecting?: boolean; once?: (event: string, listener: () => void) => unknown }) => {
      if (socket?.connecting === true && typeof socket.once === 'function') socket.once('connect', () => { connected = true; }); else connected = true;
    });
    if (signal) deadline = setTimeout(timeout, timeoutMs).unref();
    req.on('timeout', timeout);
    req.on('error', () => { done(); reject(connected ? new Error('request failed') : unsentError('request failed')); });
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
