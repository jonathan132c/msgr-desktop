// TEST BUILD ONLY (MSGR-15.9-DESKTOP): a minimal TURN relay (RFC 8656 over UDP, IPv4) standing in for msgr's coturn in the
// controlled two-peer media proof (test/call-media/launcher.mjs). It implements exactly what Chromium's relay-only ICE
// needs: long-term-credential Allocate (a first unauthenticated attempt is answered 401 with REALM and NONCE), Refresh
// (lifetime 0 releases), CreatePermission, ChannelBind, Send/Data indications and ChannelData. Every authenticated
// response carries a MESSAGE-INTEGRITY over the same long-term key, which Chromium verifies. A peer datagram is relayed
// only to an address the allocation permitted. It classifies (never stores) what it relays per allocation: STUN (ICE
// checks), DTLS records and SRTP packets, so the proof can show the media crossed the relay encrypted. It logs nothing.
import { createSocket } from 'node:dgram';
import { createHash, createHmac, randomBytes } from 'node:crypto';

const MAGIC = 0x2112a442;
export const method = Object.freeze({ binding: 0x001, allocate: 0x003, refresh: 0x004, send: 0x006, data: 0x007, createPermission: 0x008, channelBind: 0x009 });
export const cls = Object.freeze({ request: 0, indication: 1, success: 2, error: 3 });
export const attr = Object.freeze({ username: 0x0006, integrity: 0x0008, errorCode: 0x0009, channel: 0x000c, lifetime: 0x000d, peer: 0x0012,
  data: 0x0013, realm: 0x0014, nonce: 0x0015, relayed: 0x0016, transport: 0x0019, mapped: 0x0020 });

const typeOf = (m, c) => (m & 0x000f) | ((m & 0x0070) << 1) | ((m & 0x0f80) << 2) | ((c & 1) << 4) | ((c & 2) << 7);
const split = (t) => ({ method: (t & 0x000f) | ((t >> 1) & 0x0070) | ((t >> 2) & 0x0f80), cls: ((t >> 4) & 1) | ((t >> 7) & 2) });

/** A STUN/TURN message, or null for anything else (ChannelData, DTLS, malformed). */
export function parse(buf) {
  if (buf.length < 20 || (buf[0] & 0xc0) !== 0 || buf.readUInt32BE(4) !== MAGIC) return null;
  const length = buf.readUInt16BE(2);
  if (length % 4 !== 0 || 20 + length > buf.length) return null;
  const attrs = [];
  for (let off = 20; off + 4 <= 20 + length;) {
    const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 2);
    if (off + 4 + len > 20 + length) return null;
    attrs.push({ type, value: buf.subarray(off + 4, off + 4 + len), offset: off });
    off += 4 + len + ((4 - (len % 4)) % 4);
  }
  return { ...split(buf.readUInt16BE(0)), id: Buffer.from(buf.subarray(8, 20)), attrs, raw: buf.subarray(0, 20 + length) };
}
export const get = (msg, type) => msg.attrs.find((a) => a.type === type)?.value;
export const getAll = (msg, type) => msg.attrs.filter((a) => a.type === type).map((a) => a.value);

/** Encodes a message; with `key`, appends MESSAGE-INTEGRITY (HMAC-SHA1 with the length covering it). */
export function encode(m, c, id, attrs, key = null) {
  const parts = [];
  for (const [type, value] of attrs) {
    const head = Buffer.alloc(4); head.writeUInt16BE(type, 0); head.writeUInt16BE(value.length, 2);
    parts.push(head, value, Buffer.alloc((4 - (value.length % 4)) % 4));
  }
  let body = Buffer.concat(parts);
  const header = (len) => { const h = Buffer.alloc(20); h.writeUInt16BE(typeOf(m, c), 0); h.writeUInt16BE(len, 2); h.writeUInt32BE(MAGIC, 4); id.copy(h, 8); return h; };
  if (key) {
    const mac = createHmac('sha1', key).update(Buffer.concat([header(body.length + 24), body])).digest();
    const head = Buffer.alloc(4); head.writeUInt16BE(attr.integrity, 0); head.writeUInt16BE(20, 2);
    body = Buffer.concat([body, head, mac]);
  }
  return Buffer.concat([header(body.length), body]);
}
export const longTermKey = (username, realm, password) => createHash('md5').update(`${username}:${realm}:${password}`).digest();
/** Verifies a message's MESSAGE-INTEGRITY against `key` (attributes after it, e.g. FINGERPRINT, are excluded). */
export function verifyIntegrity(msg, key) {
  const mi = msg.attrs.find((a) => a.type === attr.integrity);
  if (!mi || mi.value.length !== 20) return false;
  const head = Buffer.from(msg.raw.subarray(0, mi.offset));
  head.writeUInt16BE(mi.offset - 20 + 24, 2);
  return createHmac('sha1', key).update(head).digest().equals(mi.value);
}
export function xorAddress(ip, port) {
  const b = Buffer.alloc(8), [a, c, d, e] = ip.split('.').map(Number);
  b[1] = 0x01; b.writeUInt16BE(port ^ (MAGIC >>> 16), 2); b.writeUInt32BE((((a << 24) | (c << 16) | (d << 8) | e) ^ MAGIC) >>> 0, 4);
  return b;
}
export function readXorAddress(v) {
  if (!v || v.length !== 8 || v[1] !== 0x01) return null;
  const n = (v.readUInt32BE(4) ^ MAGIC) >>> 0;
  return { ip: [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'), port: v.readUInt16BE(2) ^ (MAGIC >>> 16) };
}
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n, 0); return b; };
const errorCode = (code, reason) => Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(reason)]);
/** RFC 7983 demultiplexing of a relayed datagram by its first byte. */
export const classify = (b) => (b[0] <= 3 ? 'stun' : b[0] >= 20 && b[0] <= 63 ? 'dtls' : b[0] >= 128 && b[0] <= 191 ? 'srtp' : 'other');

/**
 * Starts the relay on `host` (an IPv4 address). `observe(event)` is called for each decision ({kind: 'challenged' |
 * 'refused' | 'allocated' | 'released' | 'permitted' | 'bound' | 'relayed' | 'denied'}) so a test can wait on its signal.
 */
export function startTurnServer({ host = '127.0.0.1', username, password, realm = 'msgr.test', observe = () => {} }) {
  const key = longTermKey(username, realm, password), nonce = Buffer.from(randomBytes(12).toString('hex'));
  const server = createSocket('udp4');
  const allocations = new Map(), every = [], pending = new Set();
  const counts = { challenged: 0, refused: 0, allocated: 0, released: 0, denied: 0 };
  const report = (event) => { try { observe(event); } catch { /* an observer never breaks the relay */ } };
  const send = (buf, rinfo) => server.send(buf, rinfo.port, rinfo.address);
  const release = (client) => { const a = allocations.get(client); if (!a) return; allocations.delete(client); a.released = true; a.relay.close(); counts.released++; report({ kind: 'released' }); };
  const relayOut = (a, peer, data) => {
    if (!a.permissions.has(peer.ip)) { counts.denied++; report({ kind: 'denied' }); return; }
    a.out[classify(data)]++;
    a.relay.send(data, peer.port, peer.ip);
    report({ kind: 'relayed', direction: 'out' });
  };
  const allocate = (client, rinfo) => new Promise((resolve, reject) => {
    const relay = createSocket('udp4');
    const a = { client, rinfo, relay, permissions: new Set(), channels: new Map(), peerChannel: new Map(),
      out: { stun: 0, dtls: 0, srtp: 0, other: 0 }, in: { stun: 0, dtls: 0, srtp: 0, other: 0 }, released: false };
    relay.on('message', (data, from) => {
      if (!a.permissions.has(from.address)) { counts.denied++; report({ kind: 'denied' }); return; }
      a.in[classify(data)]++;
      const ch = a.peerChannel.get(`${from.address}:${from.port}`);
      if (ch !== undefined) {
        const head = Buffer.alloc(4); head.writeUInt16BE(ch, 0); head.writeUInt16BE(data.length, 2);
        send(Buffer.concat([head, data, Buffer.alloc((4 - (data.length % 4)) % 4)]), a.rinfo);
      } else {
        send(encode(method.data, cls.indication, randomBytes(12), [[attr.peer, xorAddress(from.address, from.port)], [attr.data, data]]), a.rinfo);
      }
      report({ kind: 'relayed', direction: 'in' });
    });
    relay.once('error', reject);
    relay.bind(0, host, () => { allocations.set(client, a); every.push(a); resolve(a); });
  });
  server.on('message', (buf, rinfo) => {
    const client = `${rinfo.address}:${rinfo.port}`, a = allocations.get(client);
    if (buf.length >= 4 && (buf[0] & 0xc0) === 0x40) { // ChannelData
      const peer = a?.channels.get(buf.readUInt16BE(0)), len = buf.readUInt16BE(2);
      if (a && peer && 4 + len <= buf.length) relayOut(a, peer, buf.subarray(4, 4 + len));
      return;
    }
    const msg = parse(buf);
    if (!msg) return;
    if (msg.cls === cls.indication && msg.method === method.send) {
      const peer = readXorAddress(get(msg, attr.peer)), data = get(msg, attr.data);
      if (a && peer && data) relayOut(a, peer, data);
      return;
    }
    if (msg.cls !== cls.request) return;
    const reply = (attrs, signed = true) => send(encode(msg.method, cls.success, msg.id, attrs, signed ? key : null), rinfo);
    const fail = (code, reason, signed = true) => send(encode(msg.method, cls.error, msg.id, [[attr.errorCode, errorCode(code, reason)]], signed ? key : null), rinfo);
    if (msg.method === method.binding) { reply([[attr.mapped, xorAddress(rinfo.address, rinfo.port)]], false); return; }
    const user = get(msg, attr.username)?.toString(), given = get(msg, attr.nonce);
    if (!get(msg, attr.integrity) || !user || !given) {
      counts.challenged++; report({ kind: 'challenged' });
      send(encode(msg.method, cls.error, msg.id, [[attr.errorCode, errorCode(401, 'Unauthorized')], [attr.realm, Buffer.from(realm)], [attr.nonce, nonce]]), rinfo);
      return;
    }
    if (user !== username || !given.equals(nonce) || !verifyIntegrity(msg, key)) {
      counts.refused++; report({ kind: 'refused' });
      send(encode(msg.method, cls.error, msg.id, [[attr.errorCode, errorCode(401, 'Unauthorized')], [attr.realm, Buffer.from(realm)], [attr.nonce, nonce]]), rinfo);
      return;
    }
    if (msg.method === method.allocate) {
      if (get(msg, attr.transport)?.[0] !== 17) { fail(442, 'Unsupported Transport Protocol'); return; }
      const done = (al) => { reply([[attr.relayed, xorAddress(host, al.relay.address().port)], [attr.lifetime, u32(600)], [attr.mapped, xorAddress(rinfo.address, rinfo.port)]]); };
      if (a) { done(a); return; }
      if (pending.has(client)) return; // a retransmission while the first is still binding: the first answers
      pending.add(client);
      void allocate(client, rinfo).finally(() => pending.delete(client)).then((al) => { counts.allocated++; report({ kind: 'allocated' }); done(al); }, () => fail(508, 'Insufficient Capacity'));
      return;
    }
    if (!a) { fail(437, 'Allocation Mismatch'); return; }
    if (msg.method === method.refresh) {
      const lifetime = get(msg, attr.lifetime)?.readUInt32BE(0) ?? 600;
      reply([[attr.lifetime, u32(lifetime)]]);
      if (lifetime === 0) release(client);
    } else if (msg.method === method.createPermission) {
      const peers = getAll(msg, attr.peer).map(readXorAddress);
      if (peers.length === 0 || peers.some((p) => p === null)) { fail(400, 'Bad Request'); return; }
      for (const p of peers) a.permissions.add(p.ip);
      report({ kind: 'permitted' }); reply([]);
    } else if (msg.method === method.channelBind) {
      const ch = get(msg, attr.channel)?.readUInt16BE(0), peer = readXorAddress(get(msg, attr.peer));
      if (ch === undefined || ch < 0x4000 || ch > 0x7ffe || !peer) { fail(400, 'Bad Request'); return; }
      a.permissions.add(peer.ip); a.channels.set(ch, peer); a.peerChannel.set(`${peer.ip}:${peer.port}`, ch);
      report({ kind: 'bound' }); reply([]);
    } else fail(400, 'Bad Request');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.bind(0, host, () => resolve(Object.freeze({
      host, port: server.address().port, realm,
      /** Counters plus, per live or released allocation, what it relayed by class (never the bytes). */
      stats: () => ({ ...counts, live: allocations.size }),
      allocations: () => every.map((al) => ({ released: al.released, out: { ...al.out }, in: { ...al.in } })),
      close: () => new Promise((done) => { for (const client of [...allocations.keys()]) release(client); server.close(() => done()); }),
    })));
  });
}
