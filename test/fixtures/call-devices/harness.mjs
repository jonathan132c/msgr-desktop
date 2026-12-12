// TEST BUILD ONLY (MSGR-15.14-DESKTOP): the production call-device service (dist/main/call-devices.js) over fake PORTS only: a Map-backed
// sealed store, a scripted device list per kind (the host's enumerateDevices), a fake OS consent, a fake acquiring host and a manual
// timer. Nothing in the service is faked. Every wait is on the effect's own signal (a promise the fake resolves), bounded and named.
import { createCallDevices } from '../../../dist/main/call-devices.js';

export const device = (id, label) => ({ id, label });
export const standard = () => ({
  microphone: [device('raw-mic-a', 'Desk microphone'), device('raw-mic-b', 'Headset microphone')],
  speaker: [device('raw-spk-a', 'Built-in speakers'), device('raw-spk-b', 'Headset speakers')],
  camera: [device('raw-cam-a', 'Webcam'), device('raw-cam-b', 'External camera')],
});

export async function within(promise, name, ms = 3000) {
  let timeout;
  try { return await Promise.race([promise, new Promise((_r, reject) => { timeout = setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms); timeout.unref(); })]); }
  finally { clearTimeout(timeout); }
}

export function harness({ present = standard(), data = new Map(), allowed = true } = {}) {
  const writes = [], listings = [], acquisitions = [], timers = [], asks = [];
  const state = { allowed, os: { microphone: true, speaker: true, camera: true }, present, hostFailure: {}, silent: {}, askError: false, store: true };
  const store = {
    get: (namespace, id) => data.get(`${namespace}/${id}`),
    put: async (namespace, id, value) => { writes.push({ namespace, id, value: structuredClone(value) }); data.set(`${namespace}/${id}`, structuredClone(value)); },
  };
  const ports = {
    store: () => (state.store ? store : null),
    allowed: () => state.allowed,
    // The watcher host: it answers once at once (the scripted list or failure) and then only when the test changes devices.
    list: (kind, events, signal) => {
      const listing = { kind, events, signal };
      listings.push(listing);
      if (state.silent[kind]) return;
      if (state.hostFailure[kind]) events.failed(state.hostFailure[kind]); else events.devices(state.present[kind]);
    },
    ask: async (kind) => { asks.push(kind); if (state.askError) throw new Error('consent unavailable'); return state.os[kind]; },
    acquire: (selection, events) => {
      const acquisition = { selection, events, disposed: false, dispose() { this.disposed = true; } };
      acquisitions.push(acquisition);
      return acquisition;
    },
    timer: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
  };
  const service = createCallDevices(ports);
  /** The newest watcher of a kind that is still live. */
  const live = (kind) => listings.filter((l) => l.kind === kind && !l.signal.aborted).at(-1);
  const rows = async (kind) => {
    const view = await service.status(-2), count = view[`${kind}s`], out = [];
    for (let index = 0; index < count; index++) out.push(service.device(kind, index));
    return out;
  };
  return { service, ports, state, data, writes, listings, acquisitions, timers, asks, store, live, rows,
    /** The user's click on a row's Choose button: the in-context ask, then the list. */
    open: (kind) => service.allow(kind),
    /** A device change reported by the kind's host (a plug or an unplug). */
    change: (kind, list) => { state.present[kind] = list; live(kind).events.devices(list); },
    /** The user picks the nth listed device (or System default with null) in the picker. */
    pick: async (kind, index) => service.choose(kind, index === null ? '' : service.device(kind, index).ref),
    /** The one pending long-poll timer's expiry. */
    expire: () => timers.filter((t) => !t.cancelled).at(-1)?.fn() };
}

/** A new service over the SAME store records: a relaunch (every per-launch ref changes). */
export const relaunch = (previous, options = {}) => harness({ present: previous.state.present, data: previous.data, ...options });
