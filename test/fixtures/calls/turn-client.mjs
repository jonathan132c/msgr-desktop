// TEST BUILD ONLY (MSGR-11.272-DESKTOP): a minimal TURN CLIENT over node:dgram (RFC 5766 subset, IPv4 UDP), written independently of
// test/call-media/turn-fixture.mjs (which exports only startTurn), so the retained pre-fix run can overlay it onto the base tree.
// Allocate (the 401 challenge, then a long-term-credential MESSAGE-INTEGRITY request), CreatePermission, ChannelBind, Send
// indications, ChannelData, and a parser for Data indications. Everything it receives lands in `inbox`; a wait is on `inbox` itself,
// bounded and named. Never shipped; logs nothing.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import dgram from 'node:dgram';

const cookie = 0x2112a442;
const T = { ALLOCATE: 0x0003, REFRESH: 0x0004, PERMISSION: 0x0008, CHANNEL: 0x0009, SEND: 0x0016, DATA: 0x0017, BINDING: 0x0001 };
const A = { USERNAME: 0x0006, INTEGRITY: 0x0008, CHANNEL: 0x000c, PEER: 0x0012, DATA: 0x0013, REALM: 0x0014, NONCE: 0x0015, RELAYED: 0x0016, TRANSPORT: 0x0019 };

const pad = (n) => (4 - (n % 4)) % 4;
const attr = (type, value) => { const head = Buffer.alloc(4); head.writeUInt16BE(type, 0); head.writeUInt16BE(value.length, 2); return Buffer.concat([head, value, Buffer.alloc(pad(value.length))]); };
const xorAddress = (ip, port) => { const b = Buffer.alloc(8); b[1] = 1; b.writeUInt16BE(port ^ 0x2112, 2);
  ip.split('.').forEach((o, i) => { b[4 + i] = Number(o) ^ ((cookie >>> (24 - 8 * i)) & 0xff); }); return b; };
const readXor = (v) => ({ port: v.readUInt16BE(2) ^ 0x2112, ip: [0, 1, 2, 3].map((i) => v[4 + i] ^ ((cookie >>> (24 - 8 * i)) & 0xff)).join('.') });

function header(type, length, tid) { const h = Buffer.alloc(20); h.writeUInt16BE(type, 0); h.writeUInt16BE(length, 2); h.writeUInt32BE(cookie, 4); tid.copy(h, 8); return h; }
/** One message; with `key`, a MESSAGE-INTEGRITY over everything before it (the header length counting it). */
function build(type, tid, attrs, key) {
  const body = Buffer.concat(attrs.map(([t, v]) => attr(t, v)));
  if (!key) return Buffer.concat([header(type, body.length, tid), body]);
  const mac = createHmac('sha1', key).update(Buffer.concat([header(type, body.length + 24, tid), body])).digest();
  return Buffer.concat([header(type, body.length + 24, tid), body, attr(A.INTEGRITY, mac)]);
}
function parse(msg) {
  if (msg.length < 20 || (msg[0] & 0xc0) !== 0 || msg.readUInt32BE(4) !== cookie) return null;
  const length = msg.readUInt16BE(2), attrs = [];
  for (let at = 20; at + 4 <= 20 + length && at + 4 <= msg.length;) {
    const t = msg.readUInt16BE(at), l = msg.readUInt16BE(at + 2);
    attrs.push({ type: t, value: msg.subarray(at + 4, at + 4 + l) });
    at += 4 + l + pad(l);
  }
  return { type: msg.readUInt16BE(0), tid: msg.subarray(8, 20), attrs };
}

/** Polls `read` until `ok(value)` or `ms` passed; resolves the LAST value either way (the caller asserts on it, a timeout is an assertion, never a throw). */
export async function settled(read, ok, ms = 2000, step = 10) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, step));
  }
}

/** A UDP socket on `host` that only listens (a peer, or a stranger): `inbox` holds {data, from}. */
export async function listener(host = '127.0.0.1') {
  const socket = dgram.createSocket('udp4'), inbox = [];
  socket.on('message', (data, from) => inbox.push({ data: Buffer.from(data), from: { address: from.address, port: from.port } }));
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.bind(0, host, resolve); });
  return { socket, inbox, port: socket.address().port, address: host,
    send: (data, port, address) => new Promise((resolve, reject) => socket.send(data, port, address, (error) => (error ? reject(error) : resolve()))),
    close: () => socket.close() };
}

/** A TURN client bound to `host`, talking to `server` ({address, port}) with the REST credential `username` / `password`. */
export async function turnClient({ server, username = 'client', password, host = '127.0.0.1' }) {
  const socket = dgram.createSocket('udp4'), inbox = [], pending = new Map();
  let realm = '', nonce = '', relayed = null;
  socket.on('message', (data) => {
    if (data.length >= 4 && data[0] >= 0x40 && data[0] <= 0x7f) { inbox.push({ kind: 'channel', channel: data.readUInt16BE(0), data: Buffer.from(data.subarray(4, 4 + data.readUInt16BE(2))) }); return; }
    const m = parse(data);
    if (!m) return;
    const waiter = pending.get(m.tid.toString('hex'));
    if (waiter) { pending.delete(m.tid.toString('hex')); waiter(m); return; }
    if (m.type === T.DATA) {
      const peer = m.attrs.find((a) => a.type === A.PEER), payload = m.attrs.find((a) => a.type === A.DATA);
      if (peer && payload) inbox.push({ kind: 'data', peer: readXor(peer.value), data: Buffer.from(payload.value) });
    }
  });
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.bind(0, host, resolve); });
  const raw = (buffer) => new Promise((resolve, reject) => socket.send(buffer, server.port, server.address, (error) => (error ? reject(error) : resolve())));
  const key = () => createHash('md5').update(`${username}:${realm}:${password}`).digest();
  /** One request answered within `ms`, else null (an unanswered request is a value, not a throw). */
  const ask = (type, attrs, { auth, ms = 1500 } = {}) => {
    const tid = randomBytes(12), wait = new Promise((resolve) => { pending.set(tid.toString('hex'), resolve); setTimeout(() => { pending.delete(tid.toString('hex')); resolve(null); }, ms); });
    const all = auth ? [[A.USERNAME, Buffer.from(username)], [A.REALM, Buffer.from(realm)], [A.NONCE, Buffer.from(nonce)], ...attrs] : attrs;
    return raw(build(type, tid, all, auth ? key() : null)).then(() => wait);
  };
  const transport = [A.TRANSPORT, Buffer.from([17, 0, 0, 0])];
  return {
    inbox, socket, get relayed() { return relayed; },
    port: socket.address().port, address: host,
    raw,
    /** The first, unauthenticated request: the challenge's error response ({type, realm, nonce}) or null. */
    async challenge() {
      const m = await ask(T.ALLOCATE, [transport]);
      if (m) { realm = m.attrs.find((a) => a.type === A.REALM)?.value.toString() ?? ''; nonce = m.attrs.find((a) => a.type === A.NONCE)?.value.toString() ?? ''; }
      return m && { type: m.type, realm, nonce };
    },
    /** The 401 challenge, then the authenticated Allocate: {type, relayed {ip, port}} or null. */
    async allocate() {
      if (!await this.challenge()) return null;
      const m = await ask(T.ALLOCATE, [transport], { auth: true });
      const r = m?.attrs.find((a) => a.type === A.RELAYED);
      relayed = r ? readXor(r.value) : null;
      return m && { type: m.type, relayed };
    },
    async refresh() { const m = await ask(T.REFRESH, [], { auth: true }); return m && m.type; },
    async createPermission(...ips) { const m = await ask(T.PERMISSION, ips.map((ip) => [A.PEER, xorAddress(ip, 0)]), { auth: true }); return m && m.type; },
    async channelBind(channel, ip, port) { const c = Buffer.alloc(4); c.writeUInt16BE(channel, 0); const m = await ask(T.CHANNEL, [[A.CHANNEL, c], [A.PEER, xorAddress(ip, port)]], { auth: true }); return m && m.type; },
    /** A Send indication (no answer): `data` to the peer through the relay. */
    send: (ip, port, data) => raw(build(T.SEND, randomBytes(12), [[A.PEER, xorAddress(ip, port)], [A.DATA, Buffer.from(data)]])),
    /** ChannelData on `channel`. */
    channelData: (channel, data) => { const head = Buffer.alloc(4); head.writeUInt16BE(channel, 0); head.writeUInt16BE(data.length, 2); return raw(Buffer.concat([head, Buffer.from(data), Buffer.alloc(pad(data.length))])); },
    binding: () => ask(T.BINDING, [], { ms: 400 }),
    close: () => socket.close()
  };
}
