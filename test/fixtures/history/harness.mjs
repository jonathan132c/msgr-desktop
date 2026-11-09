// TEST BUILD ONLY (MSGR-12.8-DESKTOP): the history import composed as main.ts composes it, with fakes at the network, clock
// and timer edges only. PRODUCTION parts: a real encrypted device store linked by the production link flow
// (fixtures/unlink/harness linkedDevice), the identity adapter, a real link-session key from the production native adapter
// (linkNative.ephemeral().history(): the holder the link flow hands over), the attachment routes (attachment-ports.ts
// attachmentRoutes) and signed GET (signedTransfer over a node:https-shaped requester), search.ts (the history writer and
// transcript), chats.ts (the activity writer) and history-import.ts. FAKES: the relay's download-url route and the object
// store behind its signed URLs (every request captured; faults per attachment id), the clock, the decision-wait timer (the
// test fires it), the initial-state `applied` signal, and the phone (fixtures/history/phone.mjs). Every wait is on the
// service's own settled() signal, bounded and named.
import { EventEmitter } from 'node:events';
import { attachmentRoutes, signedTransfer } from '../../../dist/main/attachment-ports.js';
import { chatRef, createChats } from '../../../dist/main/chats.js';
import { createHistoryImport, historyNamespace, historyRecordId } from '../../../dist/main/history-import.js';
import { readLinkedDevice } from '../../../dist/main/identity-adapter.js';
import { linkNative } from '../../../dist/main/link-native.js';
import { createMessageSearch } from '../../../dist/main/search.js';
import { fakeChannel } from '../provisioning/phone.mjs';
import { linkedDevice, within } from '../unlink/harness.mjs';
import { buildArchive, decisionJson, sealDecision } from './phone.mjs';

const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });

/** The relay's MSGR-5.1-SERVER download-url route + the object store behind its signed URLs (another origin). */
function relayAndObjects() {
  const objects = new Map(), calls = [], faults = { route: new Set(), get: new Set(), tamper: new Set() };
  const send = async (method, path, auth) => {
    const m = /^\/v1\/attachments\/([0-9a-f-]{36})\/download-url$/.exec(path);
    calls.push({ kind: 'route', method, path, id: m?.[1] ?? null, username: auth.username });
    if (m && faults.route.has(m[1])) throw new Error('network unreachable');
    if (method === 'GET' && m && objects.has(m[1])) return json(200, { downloadUrl: `https://objects.test/attachments/${m[1]}?X-Amz-Signature=get` });
    return json(404, { error: { code: 'NOT_FOUND', message: 'no', requestId: 'r' } });
  };
  const requester = (url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = (error) => { if (!req.destroyed) { req.destroyed = true; queueMicrotask(() => req.emit('error', error ?? new Error('destroyed'))); } };
    req.end = () => queueMicrotask(() => {
      const id = url.pathname.replace('/attachments/', '');
      calls.push({ kind: 'object', method: options.method, id, headers: { ...(options.headers ?? {}) } });
      if (faults.get.has(id)) { req.emit('error', new Error('socket hang up')); return; }
      const stored = objects.get(id);
      const res = new EventEmitter(); res.statusCode = stored ? 200 : 404; res.complete = false;
      callback(res);
      const body = stored ? Buffer.from(stored) : Buffer.alloc(0);
      if (stored && faults.tamper.has(id)) body[body.length - 1] ^= 1;
      for (let at = 0; at < body.length && !req.destroyed; at += 65_536) res.emit('data', body.subarray(at, at + 65_536));
      res.complete = !req.destroyed; res.emit('end');
    });
    return req;
  };
  return { objects, calls, faults, send, requester };
}

/** `now` is the controlled clock; `applied` the initial state's applied signal (a test flips it). */
export async function historyHarness({ now = 1_800_000_000_000, applied = true, device = null } = {}) {
  const linked = device ?? await linkedDevice();
  let store = linked.s.store;
  const context = () => readLinkedDevice(store, linkNative);
  const ctx = context();
  if (ctx.state !== 'ready-for-initial-sync') throw new Error('fixture is not linked');
  const clock = { now }, flags = { applied }, timers = [], net = relayAndObjects(), recorded = [];
  const search = createMessageSearch({ store: () => store, linked: () => true, now: () => clock.now });
  const chats = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => clock.now });
  // The history writer the service gets: the real one, each call's batch recorded (how many it found new).
  const history = { recordMessageHistory: async (batch) => { const fresh = await search.recordMessageHistory(batch); recorded.push({ size: batch.length, fresh }); return fresh; } };
  // The store the service gets: the real one; `faults.put(ns, id, value)` true makes that one write reject (a crash before it landed).
  // `reads`: every stored-ciphertext id the service reads back (the manifest is read, then decrypted, once per run).
  const faults = { put: null }, reads = [];
  const serviceStore = () => Object.freeze({ get: (ns, id) => store.get(ns, id), getAttachment: (id) => { reads.push(id); return store.getAttachment(id); },
    putAttachment: (id, b) => store.putAttachment(id, b),
    put: (ns, id, v) => (faults.put?.(ns, id, v) ? Promise.reject(new Error('injected store write failure')) : store.put(ns, id, v)) });
  const compose = () => createHistoryImport({ context, store: serviceStore, routes: attachmentRoutes(net.send), transfer: signedTransfer(net.requester),
    history: () => history, activity: () => chats, applied: () => flags.applied, now: () => clock.now,
    timer: (fn, ms) => { const t = { ms, cancelled: false, fired: false, fire: () => { if (!t.cancelled && !t.fired) { t.fired = true; fn(); } } }; timers.push(t); return () => { t.cancelled = true; }; } });
  let service = compose();
  const h = {
    linked, ctx, clock, flags, timers, net, search, chats, recorded, faults, reads, dir: linked.s.dir, store: () => store, get service() { return service; },
    /** A link session as the link flow hands it over: a REAL native link-session key's one-decision holder + its open channel. */
    session({ linkCode = linked.phone.code, aci = ctx.aci, deviceId = ctx.deviceId } = {}) {
      const key = linkNative.ephemeral();
      const holder = key.history();
      key.discard();
      const channel = fakeChannel('A'.repeat(22));
      return { publicKey: key.publicKey, channel, holder, handoff: Object.freeze({ key: holder, channel, aci, deviceId, linkCode }) };
    },
    /** The phone's archive for this device (uploaded to the object store unless `upload` is false). */
    archive(options, { upload = true } = {}) {
      const a = buildArchive({ aci: ctx.aci, deviceId: ctx.deviceId, createdAt: clock.now, ...options });
      if (upload) for (const [id, bytes] of a.objects) net.objects.set(id, bytes);
      return a;
    },
    /** The sealed decision frame for `session` (transfer of `archive`, or startFresh), with optional field overrides. */
    decision(session, archive, overrides = {}) {
      const fields = archive ? { decision: 'transfer', archiveId: archive.archiveId, archiveKey: archive.archiveKey, indexAttachmentId: archive.indexAttachmentId,
        indexDigest: archive.indexDigest, expiresAt: archive.expiresAt } : { decision: 'startFresh' };
      return sealDecision(decisionJson({ aci: ctx.aci, deviceId: ctx.deviceId, linkCode: linked.phone.code, ...fields, ...overrides }), session.publicKey);
    },
    settled: (name = 'history import settled') => within(service.settled(), name, 60000),
    /** Hands `session` to the service, relays `frame` (if any) and waits for the decision to be handled. */
    async run(session, frame) {
      service.accept(session.handoff);
      if (frame !== undefined) session.channel.deliver(frame);
      await h.settled('decision handled');
    },
    record: () => store.get(historyNamespace, historyRecordId),
    transcript: (conversationId) => search.transcript(chatRef(conversationId), null),
    /** Every object-store / route request for these attachment ids. */
    requestsFor: (ids) => net.calls.filter((c) => ids.includes(c.id)),
    /** Quit and relaunch over the same store directory: a fresh service (nothing in memory survives). */
    async restart() {
      service.stop(); store.close();
      const opened = await linked.s.reopen();
      if (!opened.ok) throw new Error(`store did not reopen: ${opened.reason}`);
      store = opened.store;
      service = compose();
    },
    async cleanup() { service.stop(); if (store !== linked.s.store) store.close(); await linked.s.cleanup(); },
  };
  return h;
}
