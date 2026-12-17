// TEST BUILD ONLY (MSGR-15.9-DESKTOP): a minimal TURN server for the attended media-leg launcher (RFC 5766 / RFC 8656
// subset over node:dgram, IPv4 UDP only): Binding, Allocate (401 REALM / NONCE challenge, then long-term-credential MESSAGE-INTEGRITY
// verified with the coturn REST key MD5(username:realm:password)), Refresh, CreatePermission, ChannelBind, Send / Data indications
// and ChannelData. Every authenticated answer carries MESSAGE-INTEGRITY and FINGERPRINT. Each allocation is ONE relay socket on
// the fixture's address; whatever a permitted peer sends to it reaches the client (ChannelData once bound, else a Data indication),
// and whatever the client sends to a permitted peer leaves from it, so two relay-only peers meet relay-to-relay. MSGR-11.272-DESKTOP
// nit 4: it binds to the address the launcher passes (this host's first non-internal IPv4, launcher.mjs lanAddress()), answers only this
// host's own addresses and relays only to and from permitted peers (RFC 5766 sections 8, 9 and 11; permissions do not expire here,
// the launcher's call is short). Never shipped; logs nothing.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { crc32 } from 'node:zlib';

const cookie = 0x2112a442, realm = 'msgr-call-media.test', nonce = randomBytes(8).toString('hex');
const T = { BINDING: 0x0001, ALLOCATE: 0x0003, REFRESH: 0x0004, SEND: 0x0016, DATA: 0x0017, PERMISSION: 0x0008, CHANNEL: 0x0009 };
const A = { USERNAME: 0x0006, INTEGRITY: 0x0008, ERROR: 0x0009, CHANNEL: 0x000c, LIFETIME: 0x000d, PEER: 0x0012, DATA: 0x0013, REALM: 0x0014,
  NONCE: 0x0015, RELAYED: 0x0016, MAPPED: 0x0020, FINGERPRINT: 0x8028 };

function parse(msg) {
  if (msg.length < 20 || (msg[0] & 0xc0) !== 0 || msg.readUInt32BE(4) !== cookie) return null;
  const type = msg.readUInt16BE(0), length = msg.readUInt16BE(2), attrs = [];
  for (let at = 20; at + 4 <= 20 + length && at + 4 <= msg.length;) {
    const t = msg.readUInt16BE(at), l = msg.readUInt16BE(at + 2);
    attrs.push({ type: t, value: msg.subarray(at + 4, at + 4 + l), offset: at });
    at += 4 + Math.ceil(l / 4) * 4;
  }
  return { type, method: type & 0x3eef, tid: msg.subarray(8, 20), attrs, raw: msg };
}
const xorAddress = (ip, port) => { const b = Buffer.alloc(8); b[1] = 1; b.writeUInt16BE(port ^ 0x2112, 2);
  ip.split('.').forEach((o, i) => { b[4 + i] = Number(o) ^ ((cookie >>> (24 - 8 * i)) & 0xff); }); return b; };
const readXor = (v) => ({ port: v.readUInt16BE(2) ^ 0x2112, ip: [0, 1, 2, 3].map((i) => v[4 + i] ^ ((cookie >>> (24 - 8 * i)) & 0xff)).join('.') });
const attr = (type, value) => { const head = Buffer.alloc(4); head.writeUInt16BE(type, 0); head.writeUInt16BE(value.length, 2);
  return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]); };
/** One message; with `key`, MESSAGE-INTEGRITY over everything before it (the length counting it), then FINGERPRINT. */
function build(type, tid, attrs, key) {
  let body = Buffer.concat(attrs.map(([t, v]) => attr(t, v)));
  const header = (extra) => { const h = Buffer.alloc(20); h.writeUInt16BE(type, 0); h.writeUInt16BE(body.length + extra, 2); h.writeUInt32BE(cookie, 4); tid.copy(h, 8); return h; };
  if (key) body = Buffer.concat([body, attr(A.INTEGRITY, createHmac('sha1', key).update(Buffer.concat([header(24), body])).digest())]);
  const crc = (crc32(Buffer.concat([header(8), body])) ^ 0x5354554e) >>> 0, fp = Buffer.alloc(4); fp.writeUInt32BE(crc, 0);
  body = Buffer.concat([body, attr(A.FINGERPRINT, fp)]);
  return Buffer.concat([header(0), body]);
}
const keyOf = (username, password) => createHash('md5').update(`${username}:${realm}:${password}`).digest();
/** A request's MESSAGE-INTEGRITY checked with the REST key (the header length re-written to end at the integrity attribute). */
function verified(m, password) {
  const user = m.attrs.find((a) => a.type === A.USERNAME), mi = m.attrs.find((a) => a.type === A.INTEGRITY);
  if (!user || !mi) return null;
  const head = Buffer.from(m.raw.subarray(0, mi.offset)); head.writeUInt16BE(mi.offset + 24 - 20, 2);
  const key = keyOf(user.value.toString('utf8'), password);
  return createHmac('sha1', key).update(head).digest().equals(mi.value) ? key : null;
}
const errorCode = (code, reason) => { const v = Buffer.alloc(4 + Buffer.byteLength(reason)); v[2] = Math.floor(code / 100); v[3] = code % 100; v.write(reason, 4); return v; };
/** This host's own IPv4 addresses (every interface's, 127.0.0.1 included): the default `clients`. */
const hostAddresses = () => Object.values(networkInterfaces()).flat().filter((n) => n && (n.family === 'IPv4' || n.family === 4)).map((n) => n.address);

/**
 * Starts the fixture on `address` (an IPv4 address of this host); resolves {url, stats, close}.
 * `clients` (default: this host's own addresses) are the only source addresses it answers: a datagram from any other is dropped
 * silently (no 401 challenge) and counted in stats.refused. Per allocation, CreatePermission and ChannelBind install a peer IP; a Send
 * indication or ChannelData to a peer without one, ChannelData on an unbound channel, and a datagram from a peer without one reaching
 * the relay are discarded and counted in stats.dropped.
 * MSGR-11.272-DESKTOP nit 4, the bind-to-loopback half DECLINED: the attended `npm run call:media` run, the only producer of
 * test/call-media/reports/darwin-arm64.json, was proven with this server on the LAN address (launcher.mjs lanAddress()). Chromium's
 * WebRTC network manager gathers on non-loopback interfaces, so a 127.0.0.1-only server is unverified on this host and cannot be
 * re-proven without an attended audio-capture session. The exposure is closed by the client allow-list and the permissions instead.
 */
export async function startTurn({ address, password, clients = hostAddresses() }) {
  const server = dgram.createSocket('udp4'), allocations = new Map(), allowed = new Set(clients);
  const stats = { allocations: 0, permissions: 0, channels: 0, relayed: 0, authFailures: 0, refused: 0, dropped: 0 };
  const send = (buf, rinfo) => server.send(buf, rinfo.port, rinfo.address);
  server.on('message', (msg, rinfo) => {
    if (!allowed.has(rinfo.address)) { stats.refused++; return; }
    const client = `${rinfo.address}:${rinfo.port}`, alloc = allocations.get(client);
    if (msg.length >= 4 && msg[0] >= 0x40 && msg[0] <= 0x7f) { // ChannelData
      const peer = alloc?.byChannel.get(msg.readUInt16BE(0));
      if (peer && alloc.permitted.has(peer.ip)) { alloc.relay.send(msg.subarray(4, 4 + msg.readUInt16BE(2)), peer.port, peer.ip); stats.relayed++; } else stats.dropped++;
      return;
    }
    const m = parse(msg);
    if (!m) return;
    if (m.type === T.SEND && alloc) { const p = m.attrs.find((a) => a.type === A.PEER), d = m.attrs.find((a) => a.type === A.DATA);
      if (p && d) { const peer = readXor(p.value);
        if (alloc.permitted.has(peer.ip)) { alloc.relay.send(d.value, peer.port, peer.ip); stats.relayed++; } else stats.dropped++; } return; }
    if ((m.type & 0x0110) !== 0) return; // only requests below
    const mapped = [A.MAPPED, xorAddress(rinfo.address, rinfo.port)];
    if (m.method === T.BINDING) { send(build(0x0101, m.tid, [mapped]), rinfo); return; }
    const key = verified(m, password);
    if (!key) { stats.authFailures++; send(build(m.method | 0x0110, m.tid, [[A.ERROR, errorCode(401, 'Unauthorized')], [A.REALM, Buffer.from(realm)], [A.NONCE, Buffer.from(nonce)]]), rinfo); return; }
    const ok = (extra = []) => send(build(m.method | 0x0100, m.tid, extra, key), rinfo);
    if (m.method === T.ALLOCATE) {
      if (alloc) { ok([[A.RELAYED, xorAddress(address, alloc.port)], mapped, [A.LIFETIME, Buffer.from([0, 0, 2, 0x58])]]); return; }
      const relay = dgram.createSocket('udp4'), entry = { relay, port: 0, byChannel: new Map(), byPeer: new Map(), permitted: new Set() };
      relay.on('message', (data, from) => {
        if (!entry.permitted.has(from.address)) { stats.dropped++; return; }
        const peer = `${from.address}:${from.port}`, channel = entry.byPeer.get(peer);
        if (channel !== undefined) { const head = Buffer.alloc(4); head.writeUInt16BE(channel, 0); head.writeUInt16BE(data.length, 2); send(Buffer.concat([head, data]), rinfo); }
        else send(build(T.DATA, randomBytes(12), [[A.PEER, xorAddress(from.address, from.port)], [A.DATA, data]]), rinfo);
      });
      relay.bind(0, address, () => { entry.port = relay.address().port; allocations.set(client, entry); stats.allocations++;
        ok([[A.RELAYED, xorAddress(address, entry.port)], mapped, [A.LIFETIME, Buffer.from([0, 0, 2, 0x58])]]); });
      return;
    }
    if (!alloc) { send(build(m.method | 0x0110, m.tid, [[A.ERROR, errorCode(437, 'Allocation Mismatch')]], key), rinfo); return; }
    if (m.method === T.REFRESH) { ok([[A.LIFETIME, Buffer.from([0, 0, 2, 0x58])]]); return; }
    if (m.method === T.PERMISSION) { for (const p of m.attrs) if (p.type === A.PEER) alloc.permitted.add(readXor(p.value).ip); stats.permissions++; ok(); return; }
    if (m.method === T.CHANNEL) {
      const c = m.attrs.find((a) => a.type === A.CHANNEL), p = m.attrs.find((a) => a.type === A.PEER);
      if (c && p) { const n = c.value.readUInt16BE(0), peer = readXor(p.value); alloc.byChannel.set(n, peer); alloc.byPeer.set(`${peer.ip}:${peer.port}`, n); alloc.permitted.add(peer.ip); stats.channels++; }
      ok();
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.bind(0, address, resolve); });
  const port = server.address().port;
  return { url: `turn:${address}:${port}?transport=udp`, stats,
    close: () => { for (const a of allocations.values()) a.relay.close(); server.close(); } };
}
