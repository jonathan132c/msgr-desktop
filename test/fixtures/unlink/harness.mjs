// TEST BUILD ONLY (MSGR-12.9-DESKTOP): drives the PRODUCTION unlink service (dist/main/unlink.js) and the PRODUCTION
// wipe (dist/main/wipe.js, wipeSequence) over a REAL encrypted store that the PRODUCTION link flow linked with the
// fixture phone. The server is replaced by controlled fakes: a watch socket the test ends with a chosen close code, a
// probe and a DELETE port with chosen answers, and a reconnect delay the test releases. Every wait is on the fake's own
// signal (a socket opened, a delay requested, the service's settled()), bounded and named.
import { openDeviceStore } from '../../../dist/main/device-store.js';
import { createIdleExpiry, idleUseNamespace, idleUseRecordId, renewingPorts } from '../../../dist/main/idle-expiry.js';
import { linkNative } from '../../../dist/main/link-native.js';
import { createPrekeyWorker, keyCountsPath, keysPath } from '../../../dist/main/prekey-ports.js';
import { createLinkFlow } from '../../../dist/main/provisioning.js';
import { createUnlinkService, wipeSequence } from '../../../dist/main/unlink.js';
import { recordUnlinkIntent, wipeDeviceState } from '../../../dist/main/wipe.js';
import { freshStore, linkHarness, phoneEnvelope, spyNative } from '../provisioning/flow.mjs';
import { controlledPorts, respondWith, serverResponses } from '../provisioning/phone.mjs';
import { serverParse } from '../prekeys/server-parse.mjs';

export const entrypoint = 'file:///app/dist/renderer/index.html';
export async function within(promise, name, ms = 5000) {
  let timeout;
  try { return await Promise.race([promise,
    new Promise((_r, reject) => { timeout = setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms); timeout.unref(); })]);
  } finally { clearTimeout(timeout); }
}

/** An operation pauses on its own signal, never on elapsed time. release() is also safe during failure cleanup. */
export function operationGate() {
  const entered = Promise.withResolvers(), resumed = Promise.withResolvers();
  return { entered: entered.promise, release: () => resumed.resolve(),
    hold: () => { entered.resolve(); return resumed.promise; } };
}

/** A signal queue: push() records an item and wakes the next waiter; next(i) resolves once item i exists. */
function signals() {
  const items = [], waiters = [];
  return {
    items,
    push(item) { items.push(item); for (const w of waiters.splice(0)) w(); },
    next(i, name) {
      return within(new Promise((resolve) => {
        const check = () => { if (items.length > i) resolve(items[i]); else waiters.push(check); };
        check();
      }), name);
    },
  };
}

/** A real store linked through the production link flow by the fixture phone (ready-for-initial-sync). */
export async function linkedDevice() {
  const s = await freshStore();
  const h = linkHarness({ store: s.store });
  const shown = await h.flow.newCode();
  const phone = phoneEnvelope(shown);
  h.channels[0].deliver(phone.frame);
  await h.flow.settled();
  const ctx = h.flow.context();
  if (ctx.state !== 'ready-for-initial-sync') throw new Error('fixture did not link');
  return { s, flow: h.flow, ctx, phone };
}

/**
 * The whole unlink composition as main.ts wires it, with fakes at the network edge only. `deleteStatus` answers
 * DELETE /v1/devices/:id (a number, 'network' to reject, or 'held' to keep it in flight until the test answers it
 * through `held`); `probeAnswer` answers the revocation probe.
 */
export async function unlinkHarness({ deleteStatus = 204, probeAnswer = 'linked', windows = 2, failWipe = null, jitter = 1, idle = null, prekey = null } = {}) {
  const device = await linkedDevice();
  const { s } = device;
  let link = device.flow, store = s.store;
  const sockets = signals(), delays = signals(), wipes = signals(), held = signals(), steps = [];
  const deletes = [], probes = [], authUse = [], marks = [];
  const pages = Array.from({ length: windows }, (_, i) => ({ id: i, url: `${entrypoint}#chat-${i}`, loads: [] }));
  const relinked = signals();
  // Opt-in MSGR-11.118 coverage: the same production worker factory as main.ts, with real native generation,
  // encrypted persistence and authenticated publication. Only transport and timers are controlled. Witnesses omit
  // credentials, bodies and keys. A held GET/PUT has already entered the send port when shutdown starts.
  const gate = operationGate(), shutdowns = signals(), closures = signals(), timers = signals(), requests = [], workers = [];
  let worker = null, shuttingDown = false;
  const composePrekeys = () => {
    if (!prekey) return;
    shuttingDown = false;
    worker = createPrekeyWorker({ store: () => store, native: linkNative, origin: 'https://chat.example.test',
      now: () => idle?.wall ?? 1_800_000_000_000,
      timer: (fn, ms) => { const armed = { fn, ms, cancelled: false }; timers.push(armed); return () => { armed.cancelled = true; }; },
      send: async (method, path, auth, body) => {
        requests.push({ method, path, authenticated: Boolean(auth.username && auth.password), phase: shuttingDown ? 'shutdown' : 'running' });
        if (method === 'GET' && path === keyCountsPath) {
          if (prekey.pause === 'counts') await gate.hold();
          return { status: 200, body: Buffer.from(JSON.stringify({ oneTime: 100, pqOneTime: 100 })) };
        }
        if (method === 'PUT' && path === keysPath) {
          if (prekey.pause === 'publish') await gate.hold();
          return { status: serverParse(body).status, body: new Uint8Array(0) };
        }
        throw new Error('unexpected prekey route');
      } });
    workers.push(worker);
  };
  composePrekeys();
  const wipe = wipeSequence({
    stopLink: () => { steps.push('stopLink'); link.stop(); },
    closeStore: async () => {
      steps.push('closeStore');
      const captured = store; store = null; shuttingDown = true;
      const drained = worker?.stop(); shutdowns.push(null);
      await drained;
      captured.close(); closures.push(null);
    },
    wipeState: async (pending) => { steps.push('wipeState'); await wipeDeviceState(s.dir, pending, failWipe ?? undefined); },
    resetWindows: () => { steps.push('resetWindows'); for (const page of pages) { page.url = entrypoint; page.loads.push(entrypoint); } },
    relink: async () => {
      steps.push('relink');
      const opened = await openDeviceStore(s.dir, s.secret.store);
      if (!opened.ok) throw new Error(`fresh store did not open: ${opened.reason}`);
      store = opened.store;
      const native = spyNative();
      const controlled = controlledPorts({ native: native.native, store, respond: respondWith(serverResponses.linked) });
      link = createLinkFlow({ ...controlled.ports, onLinked: () => { void worker?.kick(); } });
      composePrekeys();
      const status = await link.newCode();
      relinked.push({ status, controlled, native, flow: link });
    },
  });
  const spied = async (pending) => { wipes.push(pending); await wipe(pending); };
  const ports = {
    context: () => link.context(),
    watch: (auth) => {
      authUse.push({ port: 'watch', username: auth.username });
      let finish, markOpen; const ended = new Promise((resolve) => { finish = resolve; });
      // `opened` resolves when the test calls open() (the authenticated upgrade succeeded), as watchSocket's does.
      const opened = new Promise((resolve) => { markOpen = resolve; });
      // `openMs`: how long the socket stayed open before it ended (0 when it never opened).
      const socket = { auth, closed: false, ended, opened, open: () => markOpen(),
        end: (kind, code, opened = true, openMs = 0) => finish(Object.freeze({ kind, code, opened, openMs: opened ? openMs : 0 })),
        close() { socket.closed = true; finish(Object.freeze({ kind: 'network', code: 1000, opened: true, openMs: 0 })); } };
      sockets.push(socket);
      return socket;
    },
    probe: async (auth) => { authUse.push({ port: 'probe', username: auth.username }); probes.push(auth); return probeAnswer; },
    markUnlink: async (deviceId) => { marks.push({ deviceId, deletesBefore: deletes.length }); await recordUnlinkIntent(s.dir, deviceId, failWipe ?? undefined); },
    deleteDevice: async (auth, deviceId) => {
      authUse.push({ port: 'deleteDevice', username: auth.username }); deletes.push({ auth, deviceId });
      if (deleteStatus === 'network') throw new Error('request failed');
      // 'held': the DELETE is in flight until the test answers it (or never, to model a quit/crash mid-request).
      if (deleteStatus === 'held') return new Promise((answer) => { held.push({ deviceId, answer }); });
      return deleteStatus;
    },
    wipe: spied,
    delay: (ms) => { let release; const p = new Promise((r) => { release = r; }); delays.push({ ms, release }); return p; },
    // The jitter source, pinned: `jitter` (0..1) picks where in [half, full] each backoff lands; 1 = the full backoffMs.
    random: () => jitter,
  };
  // MSGR-12.10-DESKTOP (opt-in, `idle: { wall, mono }` the controlled clocks): idle expiry composed exactly as main.ts
  // does: the record in the real store's session namespace, renewingPorts around the unlink ports, expire -> the
  // service's expireIdle(). `idleWrites` signals each persisted record; `renewCalls` records (synchronously, at the
  // controlled wall time) each renewal renewingPorts asks for, so a test can assert none was asked (MSGR-11.116).
  let service, idleExpiry = null, renewal = null;
  const idleWrites = signals(), renewCalls = [];
  if (idle) {
    idleExpiry = createIdleExpiry({ linked: () => link.context().state === 'ready-for-initial-sync',
      read: () => store.get(idleUseNamespace, idleUseRecordId),
      write: async (record) => { await store.put(idleUseNamespace, idleUseRecordId, record); idleWrites.push(record); },
      now: () => idle.wall, monotonic: () => idle.mono, expire: () => service.expireIdle(), inUse: () => renewal.inUse() });
    renewal = renewingPorts(ports, () => { renewCalls.push(idle.wall); return idleExpiry.recordUse(); });
    service = createUnlinkService(renewal.ports);
  } else service = createUnlinkService(ports);
  return { ...device, service, ports, sockets, delays, wipes, held, steps, deletes, probes, authUse, marks, pages, relinked,
    prekeys: { worker: () => worker, gate, shutdowns, closures, timers, requests },
    idle: idleExpiry, renewal, idleWrites, renewCalls, store: () => store, link: () => link, cleanup: async () => {
      service.stop(); link.stop(); gate.release();
      await Promise.all(workers.map((w) => w.stop())); await service.settled();
      store?.close(); await s.cleanup();
    } };
}
