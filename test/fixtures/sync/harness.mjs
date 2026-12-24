// TEST BUILD ONLY (MSGR-12.7-DESKTOP): the initial-sync composition as main.ts wires it, with fakes at the network, clock
// and timer edges only. PRODUCTION parts: the real encrypted device store linked by the production link flow
// (unlink/harness linkedDevice), the identity adapter (readLinkedDevice + the native validation), the encrypted mailbox
// (outbox.ts), the delivery session (delivery.ts, attached as the watcher would attach its socket), PUT /v1/messages
// (delivery-ports httpsSendMessages), GET /v1/keys (sync-ports httpsKeyBundle), the own-device Signal sessions
// (sync-ports syncSessions -> link-native ownDeviceSessions, real libsignal) and the coordinator (sync.ts). FAKES: the
// HTTPS sender (records every request; answers each live own device's bundle, and PUT /v1/messages/<own aci> exactly as
// msgr-server's storeBatch does for an own-aci batch: 409 {missingDevices, extraDevices} unless it addresses every OTHER
// live own device, then 410 {staleDevices} for an out-of-date registration id, else 200; anything else 404), the clock,
// the re-request timer (the test fires it), and the phone plus any other own devices (fixtures/sync/phone.mjs, real
// libsignal). Every wait is on a production settled() signal, bounded and named.
import { createDeliverySession } from '../../../dist/main/delivery.js';
import { httpsSendMessages } from '../../../dist/main/delivery-ports.js';
import { readLinkedDevice } from '../../../dist/main/identity-adapter.js';
import { linkNative, prekeyNative } from '../../../dist/main/link-native.js';
import { createMailbox } from '../../../dist/main/outbox.js';
import { maintainPrekeys } from '../../../dist/main/prekeys.js';
import { createAccountSync, storeIdentity } from '../../../dist/main/account-sync.js';
import { createChats } from '../../../dist/main/chats.js';
import { createMessageSearch } from '../../../dist/main/search.js';
import { createInitialSync, linkedStateRecordId, syncNamespace } from '../../../dist/main/sync.js';
import { httpsKeyBundle, syncSessions } from '../../../dist/main/sync-ports.js';
import { linkedDevice, within } from '../unlink/harness.mjs';
import { signalDevice, syncFrame } from './phone.mjs';

const bytes = (text) => new Uint8Array(Buffer.from(text));

/**
 * `device` reuses an already linked device and `store` an already (re)opened store over its directory (a restart);
 * `phone` keeps the same phone across a restart; `bundle()` overrides the GET /v1/keys body (a ghost's bundle);
 * `now` is the controlled clock (default: the producer vector's own timestamp, so the request bytes are the vector's);
 * `others` is the number of further own devices the account has besides the phone and this computer (live from the
 * start; `devices` carries them across a restart), each a real libsignal device under the account identity.
 * `autoConnect: false` lets a restarted fixture install its relay routes and consumers before reconnect() flushes its outbox.
 */
export async function syncHarness({ device = null, store: reopened = null, phone = null, bundle = null, now = 1800000900000, others = 0,
  devices = null, account = false, settleMs = 60000, autoConnect = true } = {}) {
  const linked = device ?? await linkedDevice();
  let store = reopened ?? linked.s.store;
  const context = () => readLinkedDevice(store, linkNative);
  const ctx = context();
  if (ctx.state !== 'ready-for-initial-sync') throw new Error('fixture is not linked');
  const thePhone = phone ?? signalDevice({ aci: ctx.aci, deviceId: 1, identity: linked.phone.identity });
  const ownDevice = (deviceId, registrationId) => signalDevice({ aci: ctx.aci, deviceId, identity: linked.phone.identity, ...(registrationId ? { registrationId } : {}) });
  /** The server's live own-device list besides this computer: the phone first, then the other own devices by id. */
  const live = devices ?? [thePhone, ...Array.from({ length: others }, (_, i) => ownDevice(ctx.deviceId + 1 + i))];
  const requests = [], acks = [], timers = [], opens = [], answers = [], clock = { now };
  // MSGR-12.11-DESKTOP controlled failures: `network.down` makes every HTTPS request fail as an unreachable relay would
  // (nothing is recorded: the request never reached the server); `faults.put(ns, id)` true makes that store write reject.
  const network = { down: false }, faults = { put: null };
  // MSGR-14.1-DESKTOP: further composition on the same edges (fixtures/messages/harness.mjs): `route` answers requests for
  // other accounts (peer bundles, PUT /v1/messages/<peer aci>) before the 404; the delivery hooks fan out like main.ts's.
  const hooks = { route: null, received: [], answered: [], connected: [], drafts: null, settled: [], protectedChanged: null, historyChanged: null };
  let relayHold = null;
  const json = (status, value) => ({ status, body: bytes(JSON.stringify(value)) });
  const error = (code) => ({ code, message: code, requestId: 'req-1' });
  const http = async (method, path, auth, body) => {
    if (network.down) throw new Error('network unreachable');
    // Hold the relay response itself, independently of delivery.enqueue and the messages.send IPC answer.
    if (method === 'PUT' && relayHold?.path === path) {
      const gate = relayHold; relayHold = null; gate.enter(); await gate.released;
    }
    requests.push({ method, path, username: auth.username, body: body ?? null });
    const keyed = live.find((d) => method === 'GET' && path === `/v1/keys/${ctx.aci}/${d.deviceId}`);
    if (keyed) return json(200, keyed.deviceId === 1 && bundle ? bundle() : keyed.bundleBody());
    if (method === 'PUT' && path === `/v1/messages/${ctx.aci}`) {
      // msgr-server storeBatch for an own-aci batch: the sender's own device is not expected; missing/extra wins over stale.
      const addressed = JSON.parse(body).messages, ids = addressed.map((m) => m.destinationDeviceId), expected = live.map((d) => d.deviceId);
      const missingDevices = expected.filter((d) => !ids.includes(d)).sort((a, b) => a - b), extraDevices = ids.filter((d) => !expected.includes(d)).sort((a, b) => a - b);
      const staleDevices = addressed.filter((m) => live.find((d) => d.deviceId === m.destinationDeviceId)?.registrationId !== m.destinationRegistrationId)
        .map((m) => m.destinationDeviceId).sort((a, b) => a - b);
      const answer = missingDevices.length || extraDevices.length ? json(409, { error: error('MISMATCHED_DEVICES'), missingDevices, extraDevices })
        : staleDevices.length ? json(410, { error: error('STALE_DEVICES'), staleDevices }) : json(200, {});
      answers.push(answer.status);
      return answer;
    }
    const routed = hooks.route?.(method, path, body) ?? null;
    if (routed) { if (method === 'PUT') answers.push(routed.status); return routed; }
    return { status: 404, body: bytes('{"error":{"code":"NOT_FOUND"}}') };
  };
  const mailbox = createMailbox(() => faults.observeMailbox && store ? observed(store) : store);
  let sync = null, accountSync = null;
  // MSGR-12.11-DESKTOP (`account`): main.ts's fan-out, verbatim: every answer reaches both coordinators.
  const session = createDeliverySession({ context, mailbox, send: httpsSendMessages(http), update: () => {},
    received: (envelope) => { sync.received(envelope); for (const f of hooks.received) f(envelope); },
    answered: (entry, answer) => { sync.answered(entry, answer); accountSync?.answered(entry, answer); for (const f of hooks.answered) f(entry, answer); },
    connected: () => { void accountSync?.resume(); for (const f of hooks.connected) f(); } });
  // The open() spy proves WHEN decryption was attempted; everything else is the production session layer.
  const sessions = (ready) => {
    const s = syncSessions(ready);
    return s && Object.freeze({ ...s, open: (deviceId, content) => { opens.push({ deviceId }); return s.open(deviceId, content); } });
  };
  // The put spy records the size of every value the coordinator persists (namespace, id, JSON length); it forwards to the real store.
  // MSGR-14.22-DESKTOP: `held` (set by holdPut()) holds the NEXT put until its release, then forwards it to the real store.
  const puts = [], spied = new WeakMap();
  let snapshotReads = 0;
  let held = null;
  const observed = (s) => {
    const write = (ns, id, value, batch) => { puts.push({ ns, id, size: JSON.stringify(value)?.length ?? 0, json: JSON.stringify(value) ?? '' }); return s.put(ns, id, value, batch); };
    // Forward every read; the listing regression observes only an aggregate count of linked-state reads, never contents.
    // [storeIdentity]: this view forwards to `s`, so state keyed by the store (account-sync.ts held privacy) is the one store's.
    if (!spied.has(s)) spied.set(s, Object.freeze({ [storeIdentity]: s, get: (ns, id) => {
      if (ns === syncNamespace && id === linkedStateRecordId) snapshotReads++;
      return s.get(ns, id);
    }, ids: (ns) => s.ids(ns), recordToken: (ns, id) => s.recordToken(ns, id),
      put: (ns, id, value, batch) => {
        if (faults.put?.(ns, id)) return Promise.reject(new Error('injected store write failure'));
        if (!held || !held.matches(ns, id)) return write(ns, id, value, batch);
        const gate = held; held = null; gate.enter({ ns, id });
        const landed = gate.released.then(() => write(ns, id, value, batch)); gate.track(landed); return landed;
      } }));
    return spied.get(s);
  };
  // MSGR-33.14-DESKTOP: `syncPorts` is kept on hooks so the message harness can later add the optional `groupDisband` port (an own
  // device's groupDisband, group-disband.ts) exactly as main.ts composeSync() passes it; without it sync.ts leaves own 1:1 envelopes alone.
  const syncPorts = { context, store: () => observed(store), sessions, fetchBundle: httpsKeyBundle(http),
    enqueue: (input) => session.enqueue(input), received: () => mailbox.history().received, now: () => clock.now,
    changed: () => hooks.protectedChanged?.(), snapshotApplied: () => hooks.snapshotApplied?.(),
    timer: (fn, ms) => { const t = { ms, cancelled: false, fired: false, fn: () => { t.fired = true; fn(); } }; timers.push(t); return () => { t.cancelled = true; }; },
    ...(account ? { account: (envelope, plaintext) => accountSync.apply(envelope, plaintext) } : {}) };
  hooks.syncPorts = syncPorts;
  sync = createInitialSync(syncPorts);
  // MSGR-12.11-DESKTOP: the account-state sync composed exactly as main.ts composeAccountSync() does, over the REAL on-device
  // history (search.ts) and chat activity (chats.ts) writers of the same store.
  const search = account ? createMessageSearch({ store: () => observed(store), linked: () => true, now: () => clock.now,
    changed: () => (hooks.historyChanged ?? hooks.protectedChanged)?.() }) : null;
  const chats = account ? createChats({ store: () => observed(store), linked: () => true, drafts: () => mailbox.drafts(), now: () => clock.now, changed: () => hooks.chatsChanged?.() }) : null; // MSGR-16.8-DESKTOP: the unread badge's signal (main.ts passes `changed: () => background.refresh()`)
  if (account) {
    accountSync = createAccountSync({ context, store: () => observed(store), sessions, fetchBundle: httpsKeyBundle(http),
      enqueue: (input) => session.enqueue(input), now: () => clock.now, history: () => search, activity: () => chats,
      drafts: () => hooks.drafts?.() ?? null, exclusive: (work) => sync.exclusive(work), changed: () => hooks.protectedChanged?.(),
      refreshOwnProfile: () => hooks.refreshOwnProfile?.() });
  }
  const connect = () => session.attach({ send: (text) => { acks.push(text); return true; } });
  let sink = autoConnect ? connect() : null;
  // Each settled() wait stays bounded and named; the bound (`settleMs`, default 60 s) has headroom for the full `npm test` run,
  // where every suite's real libsignal + sealed-store work shares the host (there, drafts.test.mjs's first 1:1 send to a two-device
  // peer outran a 5 s bound, and messages.test.mjs's 60-member group send, ~120 devices of real work running alongside the
  // viewer and attachment suites, outran 20 s on its reconnect). It is a stall detector on the services' own settled() signals,
  // never a sleep: a healthy run returns as soon as they resolve.
  const settled = async (name = 'delivery + sync settled') => {
    const w = (p) => within(p, name, settleMs);
    await w(session.settled()); await w(sync.settled());
    for (const s of hooks.settled) await w(s());
    if (accountSync) { await w(accountSync.settled()); await w(search.settled()); await w(chats.settled()); }
    for (const s of hooks.settled) await w(s());
    await w(session.settled());
  };
  const reads = new Map();
  /**
   * One device decrypts its message (its device id AND registration id) of every ACCEPTED (200) batch it has not read
   * yet, each exactly once (the ratchet moves).
   */
  const readsOf = async (peer) => {
    const docs = [], done = reads.get(peer) ?? 0, bodies = h.accepted();
    for (const body of bodies.slice(done)) {
      for (const m of body.messages) {
        // MSGR-14.1-DESKTOP: a group batch item (it names its own destinationAci) is a sender-key copy, not an own-device session message.
        if (m.destinationAci !== undefined) continue;
        if (m.destinationDeviceId === peer.deviceId && m.destinationRegistrationId === peer.registrationId) docs.push(await peer.open(ctx.deviceId, m.content));
      }
    }
    reads.set(peer, bodies.length);
    return docs;
  };
  const h = {
    linked, ctx, phone: thePhone, session, mailbox, sync, account: accountSync, search, chats, requests, acks, timers, opens, answers, puts,
    snapshotReads: () => snapshotReads, clock, settled, store: () => store, hooks, http, context,
    /** The server's live own devices besides this computer (mutable: a test links or relinks a device mid-run). */
    live, ownDevice,
    /** The PUT /v1/messages bodies this computer sent, parsed. */
    sends: () => requests.filter((r) => r.method === 'PUT').map((r) => JSON.parse(r.body)),
    /** The PUT bodies the server stored (answered 200). */
    accepted: () => h.sends().filter((_b, i) => answers[i] === 200),
    /** The phone decrypts every request message it has not read yet (each exactly once: the ratchet moves). */
    phoneReads: () => readsOf(thePhone),
    /** Another own device decrypts what it was sent. */
    reads: (peer) => readsOf(peer),
    /** The phone seals each document to this computer as one pushed `sync` frame from (sourceAci, sourceDeviceId). */
    async frames(docs, { sender = thePhone, sourceAci = ctx.aci, sourceDeviceId = sender.deviceId } = {}) {
      const out = [];
      for (const doc of docs) out.push(syncFrame({ sourceAci, sourceDeviceId, content: await sender.seal(ctx.deviceId, doc) }));
      return out;
    },
    network, faults,
    /** Holds the next PUT to `path` at the relay edge. Always release before settled()/cleanup(). */
    holdNextPut(path) {
      if (relayHold !== null) throw new Error('relay hold already armed');
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      const gate = { path, enter, released }; relayHold = gate;
      return { entered, release: () => { if (relayHold === gate) relayHold = null; release(); } };
    },
    /** The socket ends (as on a network loss): the session is offline, nothing flushes. */
    disconnect() { sink?.ended(); },
    /** A new authenticated socket opens (the watcher's reconnect); resolves once its flush and every consumer settled. */
    async reconnect() { sink = connect(); await settled('reconnected'); },
    /** Pushes frames over the attached socket in the given order and waits for persistence, ack and sync to settle. */
    async deliver(frames) { for (const f of frames) sink.frame(f); await settled(`delivered ${frames.length} frame(s)`); },
    /** The live re-request timers (armed, not fired, not cancelled). */
    armed: () => timers.filter((t) => !t.cancelled && !t.fired),
    /** Entire maintenance jobs share the production session queue, including their count/generation/publication awaits. */
    maintainPrekeys(options = {}) {
      return sync.exclusive(async () => {
        const pair = ctx.identityKeyPair();
        try {
          return await maintainPrekeys({ store: observed(store), now: clock.now, generator: prekeyNative(pair), ...options });
        } finally { pair.fill(0); }
      });
    },
    /** Publishes this computer's MSGR-12.5-DESKTOP prekeys (real generator, real store) and returns the upload body. */
    async publishPrekeys() {
      let upload = null;
      const result = await h.maintainPrekeys({
        publisher: { counts: async () => ({ oneTime: 0, pqOneTime: 0 }), publish: async (body) => { upload = body; return { ok: true }; } } });
      if (!result.ok) throw new Error(`prekeys not published: ${result.reason}`);
      return upload;
    },
    /** Pushes frames over the attached socket WITHOUT waiting for anything (a test that ends with work still in flight). */
    push(frames) { for (const f of frames) sink.frame(f); },
    /**
     * MSGR-14.22-DESKTOP: holds the NEXT store put of the coordinators (sync, account sync, history, chat activity) until
     * release(); `entered` resolves with its {ns, id} once it is held, `outcome` with {ok} (or {ok: false, error}) once the
     * released put settled at the real store.
     */
    holdPut(matches = () => true) {
      let enter, release, track;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      const outcome = new Promise((resolve) => { track = (p) => p.then(() => resolve({ ok: true }), (error) => resolve({ ok: false, error })); });
      held = { enter, released, track, matches };
      return { entered, outcome, release: () => release() };
    },
    /** Quit and relaunch over the same store directory: a fresh mailbox, session and coordinator; the phone keeps its state. */
    async restart({ autoConnect = true } = {}) {
      await quiesce('restart: in-flight store writes settled');
      const opened = await linked.s.reopen();
      if (!opened.ok) throw new Error(`store did not reopen: ${opened.reason}`);
      return syncHarness({ device: linked, store: opened.store, phone: thePhone, bundle, now: clock.now, devices: live, account, settleMs, autoConnect });
    },
    /** Stops every service, settles every in-flight store write (incl. the hooks.settled consumers), THEN closes and removes the store. */
    async cleanup() { try { await quiesce('cleanup: in-flight store writes settled'); } finally { await linked.s.cleanup(); } },
  };
  // MSGR-14.22-DESKTOP: stop, then wait on every service's own settled() signal (bounded and named by `settled`: the session,
  // the coordinators and every hooks.settled consumer, i.e. the messages fixture's messages.settled() / typing.settled() (its
  // receipts ride messages.sendReceipt and the account sync's emit) and the attachments fixture's attachments.settled()) before the
  // store closes: close() refuses a queued write and one already inside its atomic write still lands a file, which raced the
  // directory removal (ENOTEMPTY under host load). MSGR_CLEANUP_SETTLE=off keeps the pre-fix order (stop + close at once) for
  // the retained pre-fix red run (fixtures/cleanup/prefix-red.mjs).
  const quiesce = async (name) => {
    sync.stop(); accountSync?.stop(); session.stop();
    try { if (process.env.MSGR_CLEANUP_SETTLE !== 'off') await settled(name); } finally { store.close(); }
  };
  return h;
}
