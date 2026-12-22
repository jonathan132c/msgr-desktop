// TEST BUILD ONLY (MSGR-14.10-DESKTOP): the attachment path composed exactly as main.ts composeAttachments() composes it, over
// the message harness (fixtures/messages/harness.mjs: real encrypted store, real libsignal peers, the real outbox / delivery
// session / message path / search + chat writers, the production dispatcher). PRODUCTION parts added here: attachments.ts,
// attachments-boundary.ts, attachment-ports.ts attachmentRoutes (over the harness's device-auth HTTPS edge), signedTransfer
// (over a fake node:https requester, so the header discipline is the production one), readPicked and writeChosenFile (the
// real filesystem and this host's downloaded-content marker; `options.writeChosen` replaces it), the attachment rows in search-boundary.ts. FAKES, only at the edges: msgr-server's MSGR-5.1-SERVER routes
// (POST /v1/attachments/upload-url: a fresh UUID, 400 outside 1..100 MiB; GET download-url: 404 for an unknown id) and the
// object store behind the signed URLs (counted; injectable faults: a refused or dropped PUT/GET, a truncated GET, a tampered
// object), the OS dialogs (a scripted pick / save path or a cancel). The peer's side of the chunked AEAD is written HERE with
// node:crypto, independently of attachments-codec.ts (the published vector pins both). Every wait is a settled() signal.
// MSGR-14.20-DESKTOP: also PRODUCTION: media-decoder.ts createMediaDecoder over the media worker's own prepareMedia (behind
// inProcessMedia's structured-clone channel, the utilityProcess seam), media-protection.ts as main.ts composes it (shown,
// unlocked; `links.closed` plays the store closed for its linked port) and attachments.thumbnail in attachments-boundary.ts.
import { EventEmitter } from 'node:events';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentRoutes, readChunkBytes, readPicked, signedTransfer, writeChosenFile } from '../../../dist/main/attachment-ports.js';
import { createChunkSealer } from '../../../dist/main/attachments-codec.js';
import { createAttachments, liveMessage } from '../../../dist/main/attachments.js';
import { attachmentsBoundary } from '../../../dist/main/attachments-boundary.js';
import { createMediaDecoder } from '../../../dist/main/media-decoder.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { prepareMedia } from '../../../dist/main/media-worker.js';
import { searchBoundary } from '../../../dist/main/search-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { entrypoint, groupId as syncedGroupId, messagesFixture } from '../messages/harness.mjs';
import { messageFrame } from '../messages/peers.mjs';
import { within } from '../unlink/harness.mjs';

/** A named, bounded arrival signal and explicit release, never a sleep or a guessed number of event-loop turns. */
export function heldBoundary(name) {
  const entries = [], observers = new Set();
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  return { entries, release,
    enter(value) { entries.push(value); for (const wake of observers) wake(); return released; },
    reached(n = 1) { return within(new Promise((resolve) => {
      const wake = () => { if (entries.length >= n) { observers.delete(wake); resolve(); } };
      observers.add(wake); wake();
    }), `${name}: arrival ${n}`, 20000); },
  };
}

/**
 * MSGR-14.20-DESKTOP: the media worker's PRODUCTION code (media-worker.ts prepareMedia) behind a MediaChannel that crosses a
 * structured clone each way, as the utilityProcess port does; a later turn of the event loop answers. `requests` records a
 * copy of every request's bytes (what the worker was handed), `replies` every reply; `fault` ('exit' | 'hang' | 'garble')
 * makes the next request fail that way.
 */
export function inProcessMedia() {
  const requests = [], replies = [], delivered = [], state = { fault: null, spawned: 0, beforeReply: null };
  const spawn = () => {
    state.spawned++;
    const messages = [], exits = []; let dead = false;
    return { post(request) {
      if (dead) throw new Error('fixture: channel dead');
      const copy = structuredClone(request); requests.push(Buffer.from(copy.bytes));
      const fault = state.fault; state.fault = null;
      setImmediate(async () => {
        if (dead) return;
        if (fault === 'exit') { dead = true; for (const fn of exits) fn(); return; }
        if (fault === 'hang') return;
        await state.beforeReply?.(copy);
        if (dead) return;
        const reply = fault === 'garble' ? { ...prepareMedia(copy), bytes: Buffer.from('not an image') } : prepareMedia(copy);
        replies.push(reply);
        for (const fn of messages) { const copy = structuredClone(reply); delivered.push(copy); fn(copy); }
      });
    }, onMessage: (fn) => messages.push(fn), onExit: (fn) => exits.push(fn), kill: () => { dead = true; } };
  };
  return { requests, replies, delivered, state, spawn };
}

export const cap = 104_857_600, chunk = 1_048_576;
/** A plaintext marker no relay body, object, store file or log may ever carry in the clear. */
export const marker = 'garnet-attachment-marker';
/** `size` bytes of a recognisable plaintext: the marker repeated (so any 1 KiB window of it contains one). */
export const plaintextOf = (size) => { const b = Buffer.alloc(size); for (let at = 0; at < size; at += marker.length) b.write(marker, at, 'latin1'); return b; };
/**
 * MSGR-14.19-DESKTOP: spy on REAL reads without copying the allocation. A short read leaves a canary in its unread suffix;
 * `faultAt` is a one-based read number, `fault` is eof or reject (the latter writes actual file bytes before rejecting).
 * Only booleans describing the pre-cleanup bytes are retained alongside their original references; nothing is logged.
 */
export function pickedReadSpy({ shortReadBytes = readChunkBytes, faultAt = null, fault = null } = {}) {
  const entries = [], state = { opens: 0, closes: 0 };
  const deps = { stat, async open(path, flags) {
    const handle = await open(path, flags); state.opens++;
    return {
      async read(buffer, offset, length, position) {
        const previous = entries.at(-1), entry = { buffer, bytesRead: 0, sawPlaintext: false, suffixCanary: false,
          previousCleared: !previous || previous.buffer.every((byte) => byte === 0) };
        entries.push(entry); buffer.fill(0xa5);
        if (entries.length === faultAt && fault === 'eof') { entry.suffixCanary = true; return { bytesRead: 0 }; }
        const result = await handle.read(buffer, offset, Math.min(length, shortReadBytes), position);
        entry.bytesRead = result.bytesRead;
        entry.sawPlaintext = buffer.subarray(offset, offset + result.bytesRead).includes(Buffer.from(marker));
        entry.suffixCanary = result.bytesRead < length && buffer.subarray(offset + result.bytesRead).every((byte) => byte === 0xa5);
        if (entries.length === faultAt && fault === 'reject') throw new Error('fixture: read rejected after writing');
        return result;
      },
      async close() { try { await handle.close(); } finally { state.closes++; } },
    };
  } };
  return { deps, entries, state };
}
const sha = (b) => createHash('sha256').update(b).digest();
const nonceAt = (base, i) => { const n = Buffer.from(base); n.writeUInt32BE((n.readUInt32BE(8) ^ i) >>> 0, 8); return n; };
const aadAt = (i, final) => { const a = Buffer.alloc(5); a.writeUInt32BE(i, 0); a[4] = final ? 1 : 0; return a; };
/** The producer's chunked AEAD (docs/content-schema.md), written independently of the production codec. */
export function peerSeal(key, nonce, plain) {
  const n = Math.max(1, Math.ceil(plain.length / chunk)), out = [];
  for (let i = 0; i < n; i++) {
    const c = createCipheriv('aes-256-gcm', key, nonceAt(nonce, i)); c.setAAD(aadAt(i, i === n - 1));
    out.push(c.update(plain.subarray(i * chunk, (i + 1) * chunk)), c.final(), c.getAuthTag());
  }
  return Buffer.concat(out);
}
export function peerOpen(key, nonce, sealed) {
  const step = chunk + 16, n = Math.ceil(sealed.length / step), out = [];
  for (let i = 0; i < n; i++) {
    const part = sealed.subarray(i * step, (i + 1) * step), d = createDecipheriv('aes-256-gcm', key, nonceAt(nonce, i));
    d.setAAD(aadAt(i, i === n - 1)); d.setAuthTag(part.subarray(part.length - 16));
    out.push(d.update(part.subarray(0, part.length - 16)), d.final());
  }
  return Buffer.concat(out);
}

/** The object store behind the signed URLs + a node:https-shaped requester for the production signedTransfer. */
function objectStore() {
  const objects = new Map(), calls = [], faults = { put: [], get: [], tamper: false, beforePut: null, retiredPut: null };
  const serve = (method, url, headers, body) => {
    calls.push({ method, host: url.host, path: url.pathname, headers: { ...headers }, body });
    const id = url.pathname.replace('/attachments/', ''), fault = (method === 'PUT' ? faults.put : faults.get).shift();
    if (fault === 'drop') return { error: true };
    if (fault === 'refuse') return { status: 503, body: Buffer.from('unavailable') };
    if (method === 'PUT') {
      if (url.searchParams.get('X-Amz-Signature') !== 'put' || headers['content-length'] !== String(body?.length ?? -1)) return { status: 403, body: Buffer.alloc(0) };
      objects.set(id, Buffer.from(body)); return { status: 200, body: Buffer.alloc(0) };
    }
    const stored = objects.get(id);
    if (!stored || url.searchParams.get('X-Amz-Signature') !== 'get') return { status: 404, body: Buffer.alloc(0) };
    const served = Buffer.from(stored);
    if (faults.tamper) served[served.length - 1] ^= 1;
    return fault === 'truncate' ? { status: 200, body: served.subarray(0, served.length >> 1), partial: true } : { status: 200, body: served };
  };
  const requester = (url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = (error) => { if (!req.destroyed) { req.destroyed = true; queueMicrotask(() => req.emit('error', error ?? new Error('destroyed'))); } };
    req.end = (body) => queueMicrotask(async () => {
      if (options.method === 'PUT' && faults.beforePut) {
        await faults.beforePut();
        if (req.destroyed) { faults.retiredPut?.(); return; }
      }
      const answer = serve(options.method, url, options.headers ?? {}, body ? Buffer.from(body) : null);
      if (answer.error) { req.emit('error', new Error('socket hang up')); return; }
      const res = new EventEmitter(); res.statusCode = answer.status; res.complete = false;
      callback(res);
      for (let at = 0; at < answer.body.length && !req.destroyed; at += 65_536) res.emit('data', answer.body.subarray(at, at + 65_536));
      res.complete = !answer.partial && !req.destroyed; res.emit('end');
    });
    return req;
  };
  return { objects, calls, faults, requester };
}

/** The message fixture + the production attachment path; `dialogs` answers are set per scenario (pickPath, savePath). */
export async function attachmentsFixture(options) {
  // MSGR-14.14-DESKTOP: `options.over` composes the attachment path over an already relaunched messages fixture (a restart over the same store).
  const f = options?.over ?? await messagesFixture(options), h = f.h, store = objectStore(), files = await mkdtemp(join(tmpdir(), 'msgr-attachment-user-'));
  const routeCalls = [];
  const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
  const relayed = h.hooks.route;
  // msgr-server MSGR-5.1-SERVER: the two routes, minting signed URLs of the fake object store (a different origin).
  h.hooks.route = (method, path, body) => {
    if (method === 'POST' && path === '/v1/attachments/upload-url') {
      routeCalls.push({ method, path, body });
      const n = JSON.parse(body).contentLength;
      if (!Number.isInteger(n) || n < 1 || n > cap) return json(400, { error: { code: 'BAD_REQUEST', message: 'bad', requestId: 'r' } });
      const attachmentId = randomUUID();
      return json(200, { attachmentId, uploadUrl: `https://objects.test/attachments/${attachmentId}?X-Amz-Signature=put`, uploadHeaders: { 'content-length': String(n) } });
    }
    const m = /^\/v1\/attachments\/([0-9a-f-]{36})\/download-url$/.exec(path);
    if (method === 'GET' && m) {
      routeCalls.push({ method, path, body: null });
      return store.objects.has(m[1]) ? json(200, { downloadUrl: `https://objects.test/attachments/${m[1]}?X-Amz-Signature=get` }) : json(404, { error: { code: 'NOT_FOUND', message: 'no', requestId: 'r' } });
    }
    return relayed(method, path, body);
  };
  const dialogs = { pickPath: null, savePath: null, picks: 0, saves: [], onSave: null };
  const writes = [], writeHooks = {};
  const reads = { entries: [], active: 0, peak: 0, beforeRead: null };
  // Original sealer allocations, never copies; captured only inside this main-process test composition.
  const sealerBuffers = [];
  const baseSealer = (key, nonce, size) => createChunkSealer(key, nonce, size, (bytes) => {
    const buffer = Buffer.alloc(bytes); sealerBuffers.push(buffer); return buffer;
  });
  // MSGR-11.83-DESKTOP: `options.wrapSealer(base)` / `options.wrapMedia(media)` observe the two injected ports (the service unchanged).
  const createSealer = options?.wrapSealer?.(baseSealer) ?? baseSealer;
  const raw = () => h.store();
  // MSGR-14.20-DESKTOP: the production decoder client over the in-process worker; the protection as main.ts composes it
  // (linked = the harness's link context with its store open), shown and unlocked unless a test says otherwise.
  const mediaWorker = inProcessMedia(), media = createMediaDecoder(mediaWorker.spawn, options?.mediaOptions ?? {});
  const frameInputs = [];
  const observedMedia = { prepare: media.prepare, view: media.view, frames(bytes, signal) { frameInputs.push(bytes); return media.frames(bytes, signal); } };
  // `links.closed` plays the one wipe's first step (the store closed) for the protection's linked port only.
  const links = { closed: false };
  const protection = createMediaProtection({ linked: () => !links.closed && h.context().state === 'ready-for-initial-sync' && h.store() !== null }, { hidden: false, locked: false });
  // The store the service gets: the real one, every attachment write recorded (namespace/id or the blob id + its length).
  const wrappers = new WeakMap();
  const spied = () => {
    const s = raw();
    if (!s) return null;
    const current = wrappers.get(s);
    if (current) return current;
    const wrapped = Object.freeze({ get: (ns, id) => s.get(ns, id), getAttachment: async (id) => {
    reads.entries.push(id); reads.active++; reads.peak = Math.max(reads.peak, reads.active);
    try { await reads.beforeRead?.(id); return await s.getAttachment(id); } finally { reads.active--; }
  },
    put: (ns, id, v, batch) => { writes.push({ kind: 'record', ns, id }); return s.put(ns, id, v, batch); },
    putAttachment: async (id, bytes, batch) => {
      writes.push({ kind: 'blob', id, size: bytes.length });
      if (writeHooks.blob) await writeHooks.blob();
      await s.putAttachment(id, bytes, batch);
    },
    // MSGR-14.14-DESKTOP: a consumed view-once file's ciphertext is deleted (recorded; `writeHooks.delete` may hold or fail it).
    deleteAttachment: async (id) => { writes.push({ kind: 'delete', id }); if (writeHooks.delete) await writeHooks.delete(); await s.deleteAttachment(id); },
    prepareRecording: () => s.prepareRecording() });
    wrappers.set(s, wrapped);
    return wrapped;
  };
  const attachments = createAttachments({ store: spied, auth: () => { const c = h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; },
    routes: attachmentRoutes(h.http), transfer: signedTransfer(store.requester), chats: () => h.chats, live: (ref) => liveMessage(h.search, h.chats, ref),
    // MSGR-6.13-DESKTOP: attachmentRefused is forwarded (the pre-upload refusal), beside the wrapped sendAttachment.
    messages: () => writeHooks.document ? { attachmentRefused: (chat) => f.messages.attachmentRefused(chat), sendAttachment: (chat, caption, encode, ...args) =>
      f.messages.sendAttachment(chat, caption, (...params) => {
        const doc = encode(...params); writeHooks.document(doc); return doc;
      }, ...args) } : f.messages,
    dialogs: { pick: async () => { dialogs.picks++; return dialogs.pickPath; }, saveTo: async (name) => { dialogs.saves.push(name); await dialogs.onSave?.(); return dialogs.savePath; } },
    readPicked: (path) => readPicked(path, options?.pickedDeps), createSealer,
    writeChosen: options?.writeChosen ?? ((path, bytes) => writeChosenFile(path, bytes)), media: options?.wrapMedia?.(observedMedia) ?? observedMedia });
  h.hooks.attachments = () => attachments.sink();
  h.hooks.settled.push(() => attachments.settled());
  const handlers = Object.freeze({ ...f.handlers, ...searchBoundary(() => h.search, () => h.chats, () => h.clock.now, () => f.receipts, () => attachments, () => f.quotes),
    ...attachmentsBoundary(() => attachments, () => protection) });
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  const a = {
    f, h, attachments, store, routeCalls, dialogs, writes, writeHooks, reads, sealerBuffers, frameInputs, files, handlers, call, media, mediaWorker, protection, links,
    /** The user's own file on disk (what the OS picker names). */
    userFile: (name) => join(files, name),
    /** The transcript rows of `title` through the production dispatcher (with the attachment fields). */
    async transcript(title) { const o = await call('messages.open', { chatRef: await f.ref(title), messageRef: '' });
      const rows = []; for (let index = 0; index < o.count; index++) rows.push(await call('messages.list', { index })); return rows; },
    /** The renderer's drop/paste relay through the dispatcher: begin, 3 MiB base64 appends, send. */
    async relay(chatRef, name, type, bytes) {
      const begun = await call('attachments.begin', { name, type, size: bytes.length });
      if (begun.state !== 'open') return begun;
      for (let at = 0; at < bytes.length; at += 3 * chunk) await call('attachments.append', { ref: begun.ref, bytes: bytes.subarray(at, at + 3 * chunk).toString('base64') });
      return { ...(await call('attachments.send', { ref: begun.ref, chatRef, caption: '' })), staged: begun.ref };
    },
    /**
     * `device` (Alice) reads what this computer sent it: each attachment document's first file fetched from the object store,
     * its digest checked, then opened with the producer-side AEAD; returns [{doc, plaintext}].
     */
    async peerReceives(device) {
      const out = [];
      for (const d of await f.reads(device)) {
        const doc = JSON.parse(d.text);
        if (doc.kind !== 'attachment') continue;
        const file = doc.attachments[0], sealed = store.objects.get(file.attachmentId);
        if (!sealed || !sha(sealed).equals(Buffer.from(file.digest, 'base64'))) throw new Error('fixture: digest mismatch at the peer');
        out.push({ doc, plaintext: peerOpen(Buffer.from(file.key, 'base64'), Buffer.from(file.nonce, 'base64'), sealed) });
      }
      return out;
    },
    /** `device` uploads `plaintext` as a sender does (its own key + nonce) and returns the attachment document to send. */
    peerUpload(plaintext, { timestamp = h.clock.now, fileName = 'notes.pdf', contentType = 'application/pdf' } = {}) {
      const key = randomBytes(32), nonce = randomBytes(12), sealed = peerSeal(key, nonce, plaintext), attachmentId = randomUUID();
      store.objects.set(attachmentId, sealed);
      return { v: 1, kind: 'attachment', timestamp, attachments: [{ attachmentId, contentType, digest: sha(sealed).toString('base64'), fileName, key: key.toString('base64'),
        nonce: nonce.toString('base64'), size: plaintext.length, viewOnce: false }] };
    },
    /**
     * MSGR-6.13-DESKTOP: one GROUP copy as the relay pushes it: `line` (the exact document text) groupSeal-ed by `device` under
     * its own sender key for `group` (created here if the device has none) and tagged with `tag` (default that group), as
     * `sourceAci` / `sourceDeviceId` (default `device`'s). The sender key must already have reached this computer (a 1:1
     * senderKeyDistribution frame) for it to open.
     */
    async groupPeerSend(device, line, { group = syncedGroupId, sourceAci = device.aci, sourceDeviceId = device.deviceId, tag = group } = {}) {
      await device.distribution(group);
      return messageFrame({ type: 'ciphertext', sourceAci, sourceDeviceId, timestamp: h.clock.now, groupId: tag, content: await device.groupSeal(group, line) });
    },
    /** Every byte that left this computer: relay request paths + bodies, socket frames, object-store request bodies. */
    egress: () => Buffer.concat([Buffer.from([...h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...h.acks].join('\n')), ...store.calls.map((c) => c.body ?? Buffer.alloc(0))]),
    settled: (name) => f.settled(name),
    // In-flight attachment work settles before the store directory goes (a late write raced the rm: ENOTEMPTY).
    async cleanup() { attachments.stop(); media.stop(); await attachments.settled(); await f.messages.settled(); await f.cleanup(); await rm(files, { recursive: true, force: true }); },
  };
  return a;
}
