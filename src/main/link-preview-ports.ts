import type { ClientRequest, IncomingMessage } from 'node:http';
import { lookup as dnsLookup } from 'node:dns';
import { request, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { HttpsRequest } from './update-ports.js';

/**
 * The sending computer's link preview page request (MSGR-14.16-DESKTOP), main process only, the production port link-preview.ts
 * fetchPage() uses (msgr-ios docs/content-schema.md "Link previews": https only, a 10 s budget, at most 3 redirects each
 * re-validated, loopback / private / link-local refused, 1 MiB of HTML read at most, HTML read as text). Every hop, the
 * first one included, is validated BEFORE a byte is requested:
 *   - an https URL without credentials (an https -> http redirect refuses the whole fetch);
 *   - the host's addresses resolved through the injectable `lookup` seam (node:dns in production): ANY address in a
 *     refused range (refusedAddress: loopback, RFC 1918 private, CGNAT, link-local, unique-local, multicast, reserved,
 *     unspecified, documentation, IPv4-mapped / NAT64 / IPv4-compatible / Teredo / 6to4 IPv6) refuses the fetch; an
 *     IP-literal host is checked the same way;
 *   - the connection is then bound to that validated address (the request's `lookup` option answers only it, `agent: false`
 *     so no pooled socket is reused), so a DNS answer that changes between validation and connect (rebinding) cannot reach
 *     another address; the TLS name stays the URL's host.
 * The request carries no cookie, Authorization or other credential header. Only a 2xx text/html (or xhtml) answer is read,
 * and only its first `limit` bytes: the read stops at the cap. A 3xx with a Location is the next hop (relative to this one),
 * at most maxRedirects. The overall budget and the idle timeout run on the injectable `timer` (the production expiry path);
 * the caller's AbortSignal (Remove / chat switch / a send) stops it at once. Errors are payload-free (never the URL, host or
 * page): preview refused | failed | timed out | cancelled. Nothing logs.
 */
export const maxHtmlBytes = 1_048_576, previewBudgetMs = 10_000, previewIdleMs = 5000, maxRedirects = 3;
export type ResolvedAddress = Readonly<{ address: string; family: 4 | 6 }>;
export type LookupPort = (hostname: string) => Promise<readonly ResolvedAddress[]>;
export type PreviewTimer = (fn: () => void, ms: number) => () => void;
export type PageFetch = (url: string, signal: AbortSignal) => Promise<Buffer>;

const ranges = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) {
  ranges.addSubnet(net, prefix, 'ipv4');
}
// IPv4-mapped IPv6 (::ffff:0:0/96) is refused by refusedAddress() itself: node's BlockList matches every IPv4 address against
// a mapped IPv6 rule, so listing it here would refuse the whole IPv4 internet. The transition ranges that embed an IPv4
// address (IPv4-compatible ::/96, which also covers :: and ::1; Teredo 2001::/32; 6to4 2002::/16) are refused whole: on a
// host with such a tunnel they could reach a private or loopback IPv4 target.
for (const [net, prefix] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]] as const) {
  ranges.addSubnet(net, prefix, 'ipv6');
}
/** True when `address` must never be fetched from (or is not an IP address at all). */
export function refusedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 6 && /^(?:0{0,4}:){0,5}:?ffff:/i.test(address)) return true;
  return family === 0 || ranges.check(address, family === 4 ? 'ipv4' : 'ipv6');
}
/** Production name resolution: every address the OS resolver gives for `hostname`. */
export const systemLookup: LookupPort = (hostname) => new Promise((resolve, reject) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (error, list) => {
    if (error) reject(new Error('preview failed'));
    else resolve(list.filter((a) => a.family === 4 || a.family === 6).map((a) => Object.freeze({ address: a.address, family: a.family as 4 | 6 })));
  });
});
const systemTimer: PreviewTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); };
const htmlType = (v: unknown) => typeof v === 'string' && /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(v);

export function previewFetcher(options: { request?: HttpsRequest; lookup?: LookupPort; timer?: PreviewTimer; limit?: number; budgetMs?: number; idleMs?: number } = {}): PageFetch {
  const send = options.request ?? request, lookup = options.lookup ?? systemLookup, timer = options.timer ?? systemTimer;
  const limit = options.limit ?? maxHtmlBytes, budgetMs = options.budgetMs ?? previewBudgetMs, idleMs = options.idleMs ?? previewIdleMs;
  return (url, signal) => new Promise<Buffer>((resolve, reject) => {
    if (signal.aborted) { reject(new Error('preview cancelled')); return; }
    let settled = false, req: ClientRequest | null = null, hops = 0, idleCancel: (() => void) | null = null;
    const finish = (error: Error | null, body?: Buffer) => {
      if (settled) return;
      settled = true; cancelBudget(); idleCancel?.(); signal.removeEventListener('abort', onAbort); req?.destroy();
      if (error) reject(error); else resolve(body as Buffer);
    };
    const onAbort = () => finish(new Error('preview cancelled'));
    const cancelBudget = timer(() => finish(new Error('preview timed out')), budgetMs);
    signal.addEventListener('abort', onAbort, { once: true });
    const idle = () => { idleCancel?.(); idleCancel = timer(() => finish(new Error('preview timed out')), idleMs); };
    const refused = () => finish(new Error('preview refused')), failed = () => finish(new Error('preview failed'));
    const hop = async (href: string): Promise<void> => {
      let target: URL;
      try { target = new URL(href); } catch { refused(); return; }
      if (target.protocol !== 'https:' || target.username !== '' || target.password !== '' || target.hostname === '') { refused(); return; }
      const host = target.hostname.replace(/^\[(.*)\]$/, '$1');
      let chosen: ResolvedAddress | undefined;
      if (isIP(host) !== 0) chosen = { address: host, family: isIP(host) as 4 | 6 };
      else {
        let list: readonly ResolvedAddress[];
        try { list = await lookup(host); } catch { failed(); return; }
        if (settled) return;
        // Any refused address refuses the host: the connection could otherwise be steered to it.
        if (!Array.isArray(list) || list.some((a) => refusedAddress(a.address))) { refused(); return; }
        chosen = list[0];
      }
      if (chosen === undefined || refusedAddress(chosen.address)) { refused(); return; }
      const pinned = chosen;
      // The socket connects ONLY to the validated address (no second resolution, no pooled socket).
      const bound = ((_name: string, opts: { all?: boolean } | undefined, cb: (...args: unknown[]) => void) => (opts?.all
        ? cb(null, [{ address: pinned.address, family: pinned.family }]) : cb(null, pinned.address, pinned.family))) as unknown as RequestOptions['lookup'];
      idle();
      req?.destroy();
      const current = send(target, { method: 'GET', agent: false, lookup: bound, ...(isIP(host) === 0 ? { servername: host } : {}),
        headers: { accept: 'text/html, application/xhtml+xml' } }, (res: IncomingMessage) => {
        if (settled || req !== current) { res.resume(); return; }
        const status = res.statusCode ?? 0, location = res.headers.location;
        if (status >= 300 && status <= 399 && typeof location === 'string') {
          res.resume();
          if (++hops > maxRedirects) { refused(); return; }
          let nextHref: string;
          try { nextHref = new URL(location, target).href; } catch { refused(); return; }
          void hop(nextHref);
          return;
        }
        if (status < 200 || status > 299 || !htmlType(res.headers['content-type'])) { res.resume(); failed(); return; }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          idle();
          const room = limit - total;
          // The read stops at the cap: only the first `limit` bytes are ever kept.
          if (chunk.length >= room) { chunks.push(chunk.subarray(0, room)); total += room; finish(null, Buffer.concat(chunks, total)); return; }
          chunks.push(chunk); total += chunk.length;
        });
        res.on('end', () => finish(null, Buffer.concat(chunks, total)));
        res.on('error', failed);
      });
      req = current;
      current.on('error', () => { if (req === current) failed(); });
      current.end();
    };
    void hop(url);
  });
}
