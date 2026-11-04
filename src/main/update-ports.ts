import type { ClientRequest, IncomingMessage } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { FetchPort, InstallPort, StagePort, TimerPort } from './updater.js';

/**
 * Production ports for the updater (MSGR-16.17-DESKTOP). They run only in the main process: the renderer never
 * reaches the network or the filesystem. No Electron import here (main.ts supplies shell.openPath), so the same
 * staging port runs under plain node in test/fixtures/update/run-case.mjs. Nothing here logs.
 */

/** The node:https request shape httpsFetch uses; injectable so tests drive the production port without a network. */
export type HttpsRequest = (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;

/** The whole-request deadline of the production fetch port: a response that keeps trickling bytes (never idle) is still
 * cut off, so a slow-drip feed or artifact cannot hold the updater's single in-flight check indefinitely. */
export const fetchDeadlineMs = 30 * 60_000;

/**
 * Main-process HTTPS GET: https: only, no redirects, 2xx only, bounded by `limit` bytes, a socket idle timeout
 * (`timeoutMs`) and an overall deadline (`deadlineMs`, armed when the request is sent, cleared once it settles). The
 * body is assembled with ONE copy (Buffer.concat); a Buffer is the Uint8Array the port promises.
 */
export function httpsFetch(timeoutMs = 60000, deadlineMs = fetchDeadlineMs, send: HttpsRequest = request): FetchPort {
  return (url, limit) => new Promise((resolve, reject) => {
    let target: URL;
    try { target = new URL(url); } catch { reject(new Error('fetch refused')); return; }
    if (target.protocol !== 'https:' || target.username !== '' || target.password !== '') { reject(new Error('fetch refused')); return; }
    let settled = false; let deadline: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void): void => { if (settled) return; settled = true; clearTimeout(deadline); finish(); };
    const failed = (): void => settle(() => reject(new Error('fetch failed')));
    const req = send(target, { method: 'GET', timeout: timeoutMs, headers: { accept: 'application/octet-stream, application/json' } }, (res) => {
      const declared = Number(res.headers['content-length'] ?? '0');
      if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) > 299 || declared > limit) {
        res.resume(); failed(); return;
      }
      const chunks: Buffer[] = []; let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > limit) { req.destroy(new Error('response over limit')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => { if (res.complete && total <= limit) settle(() => resolve(Buffer.concat(chunks, total))); else failed(); });
      res.on('error', failed);
    });
    deadline = setTimeout(() => req.destroy(new Error('fetch deadline exceeded')), deadlineMs);
    req.on('timeout', () => req.destroy(new Error('fetch timed out')));
    req.on('error', failed);
    req.end();
  });
}

/** Stages one verified artifact under `dir` (the app's userData in production); discard removes the directory. */
export function fileStage(dir: string): StagePort {
  return Object.freeze({
    write: async (file: string, bytes: Uint8Array) => {
      if (basename(file) !== file || file === '' || file === '.' || file === '..') throw new Error('stage refused');
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      const path = join(dir, file);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      return path;
    },
    discard: async () => { await rm(dir, { recursive: true, force: true }); },
  });
}

/** OS installer hand-off: `openPath` is Electron's shell.openPath, which resolves '' on success, else an error text. */
export function openerInstall(openPath: (path: string) => Promise<string>): InstallPort {
  return async (path) => { if ((await openPath(path)) !== '') throw new Error('install hand-off failed'); };
}

/** Real timers for the production updater. */
export const systemTimer: TimerPort = Object.freeze({
  set: (ms: number, fn: () => unknown) => setTimeout(() => { void fn(); }, ms),
  clear: (id: unknown) => { clearTimeout(id as ReturnType<typeof setTimeout>); },
});
