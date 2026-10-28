import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { decodeAddressFrame } from './link-codec.js';
import type { ProvisioningChannel } from './provisioning.js';

/**
 * Production ports for the link flow (MSGR-12.6-DESKTOP). They run only in the main process: the renderer keeps
 * connect-src 'none' and never reaches the network. The server origin comes only from the build-time
 * dist/server-config.json (`msgr-server-config/1`, written by scripts/server-config.mjs from the operator file named by
 * MSGR_SERVER_CONFIG); a missing or invalid file leaves linking `unconfigured` and makes no request. No server origin
 * is ever written in source. Nothing here logs, and no error carries a frame, a body, an address or a link code.
 */
export const serverConfigFormat = 'msgr-server-config/1';
export const serverConfigFile = 'server-config.json';
export const serverConfigFields = Object.freeze(['format', 'origin'] as const);
export const provisioningPath = '/v1/provisioning/address';
export const deviceLinkPath = '/v1/devices/link';
export type ServerConfig = Readonly<{ state: 'configured'; origin: string } | { state: 'unconfigured'; reason: 'missing' | 'invalid' }>;

const unconfigured = (reason: 'missing' | 'invalid'): ServerConfig => Object.freeze<ServerConfig>({ state: 'unconfigured', reason });
/** An https origin with nothing else (no credentials, path, query or fragment), else null. */
export function httpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.pathname === '/' && url.search === ''
    && url.hash === '' && url.origin === value ? url.origin : null;
}
/** Validates configuration bytes exactly: the format tag and an https origin. */
export function parseServerConfig(bytes: Uint8Array): ServerConfig {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 4096) return unconfigured('invalid');
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return unconfigured('invalid'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return unconfigured('invalid');
  const keys = Object.keys(value);
  if (keys.length !== serverConfigFields.length || !serverConfigFields.every((k) => keys.includes(k))) return unconfigured('invalid');
  const { format, origin } = value as Record<string, unknown>;
  const checked = httpsOrigin(origin);
  return format === serverConfigFormat && checked ? Object.freeze<ServerConfig>({ state: 'configured', origin: checked }) : unconfigured('invalid');
}
export function loadServerConfig(path: string): ServerConfig {
  let bytes: Uint8Array;
  try { bytes = readFileSync(path); } catch (error) {
    return unconfigured((error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'invalid');
  }
  return parseServerConfig(bytes);
}

/** The minimal WebSocket surface the channel uses (the platform WebSocket in production, a fake in tests). */
export interface SocketLike {
  addEventListener(type: 'message', fn: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', fn: () => void): void;
  close(): void;
}
/**
 * Opens the unauthenticated provisioning socket (wss://<origin>/v1/provisioning/address) and resolves once its first
 * frame named a valid address. Later text frames are queued for next(); a close or error ends the queue with null.
 */
export function socketChannel(origin: string, open: (url: string) => SocketLike = (url) => new WebSocket(url) as unknown as SocketLike,
  timeoutMs = 20000): () => Promise<ProvisioningChannel> {
  return () => new Promise((resolve, reject) => {
    const checked = httpsOrigin(origin);
    if (!checked) { reject(new Error('channel refused')); return; }
    const socket = open(`wss://${new URL(checked).host}${provisioningPath}`);
    const frames: (string | null)[] = [], waiters: ((frame: string | null) => void)[] = [];
    let address: string | null = null, ended = false;
    const timer = setTimeout(() => { if (address === null) { ended = true; socket.close(); reject(new Error('channel timed out')); } }, timeoutMs);
    const deliver = (frame: string | null) => { const waiter = waiters.shift(); if (waiter) waiter(frame); else frames.push(frame); };
    const end = () => {
      if (ended) return;
      ended = true; clearTimeout(timer);
      if (address === null) reject(new Error('channel closed'));
      deliver(null); while (waiters.length > 0) waiters.shift()?.(null);
    };
    socket.addEventListener('message', (event) => {
      if (ended) return;
      const text = typeof event.data === 'string' ? event.data : null;
      if (address !== null) { deliver(text); return; }
      address = decodeAddressFrame(text);
      if (address === null) { socket.close(); end(); return; }
      clearTimeout(timer);
      const ready = address;
      resolve(Object.freeze({
        address: ready,
        next: () => (frames.length > 0 ? Promise.resolve(frames.shift() ?? null) : ended ? Promise.resolve(null)
          : new Promise<string | null>((r) => { waiters.push(r); })),
        close: () => { socket.close(); end(); },
      }));
    });
    socket.addEventListener('close', end);
    socket.addEventListener('error', end);
  });
}

/** Main-process HTTPS PUT of a JSON body: https only, no redirects, bounded response, timeout. */
export function httpsPutLink(origin: string, timeoutMs = 30000, limit = 4096): (body: string) => Promise<{ status: number; body: Uint8Array }> {
  return (body) => new Promise((resolve, reject) => {
    const checked = httpsOrigin(origin);
    if (!checked) { reject(new Error('request refused')); return; }
    const payload = Buffer.from(body, 'utf8');
    const req = request(new URL(deviceLinkPath, checked), { method: 'PUT', timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': payload.length, accept: 'application/json' } }, (res) => {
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
    req.end(payload);
  });
}
