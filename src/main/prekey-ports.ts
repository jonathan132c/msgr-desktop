import { readLinkedDevice, type LinkedDeviceStore } from './identity-adapter.js';
import type { LinkNative } from './link-native.js';
import { httpsOrigin } from './link-ports.js';
import { maintainPrekeys, schedulePrekeys, type Exclusive, type KeyCounts, type KeyUploadBody, type PrekeyMaintenance,
  type PrekeyPublisher, type PrekeyScheduler } from './prekeys.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production composition of prekey maintenance (MSGR-12.5-DESKTOP), main process only. A device gets a generator and
 * a publisher only when ALL of these hold: the build has a validated https server origin (dist/server-config.json),
 * the encrypted store reads as a linked device in `ready-for-initial-sync` (msgr-linked-device-context-v1, re-verified
 * natively), and the native adapter accepts its identity key pair. Anything else composes nothing, so maintenance is
 * `not-provisioned`: no key is generated and no request is sent. The publisher speaks the existing msgr-server API
 * (MSGR-1.5/1.10-SERVER): GET /v1/keys/count and PUT /v1/keys, each with this device's Basic <aci>.<deviceId>:<password>
 * header. Nothing here logs, and no error carries a body, a header or a credential.
 */
export const keysPath = '/v1/keys';
export const keyCountsPath = '/v1/keys/count';
/** The PUT /v1/keys success status (msgr-server answers 204 No Content on store). */
export const keysStoredStatus = 204;
export type AuthedSend = (method: 'GET' | 'PUT', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }>;

/** The GET /v1/keys/count body, exactly {oneTime, pqOneTime} as non-negative integers, else null. */
export function parseKeyCounts(bytes: Uint8Array): KeyCounts | null {
  let value: unknown;
  try { value = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  const { oneTime, pqOneTime } = value as Record<string, unknown>;
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  return keys.length === 2 && keys[0] === 'oneTime' && keys[1] === 'pqOneTime' && count(oneTime) && count(pqOneTime)
    ? { oneTime, pqOneTime } : null;
}
/** The authenticated device API for one device: counts throw on anything but a well-formed 200; only a 204 confirms an upload. */
export function prekeyPublisher(send: AuthedSend, auth: DeviceAuth): PrekeyPublisher {
  return Object.freeze({
    async counts(): Promise<KeyCounts> {
      const answer = await send('GET', keyCountsPath, auth);
      const counts = answer.status === 200 ? parseKeyCounts(answer.body) : null;
      if (!counts) throw new Error('key counts refused');
      return counts;
    },
    async publish(body: KeyUploadBody): Promise<{ ok: boolean }> {
      try { return { ok: (await send('PUT', keysPath, auth, JSON.stringify(body))).status === keysStoredStatus }; } catch { return { ok: false }; }
    },
  });
}
/** The generator and publisher for this device, or none (fail closed, no network) unless configured, linked and valid. */
export function prekeyProvisioning({ store, native, origin, send }: { store: Pick<LinkedDeviceStore, 'get'>;
  native: Pick<LinkNative, 'identity' | 'prekeys'>; origin: string; send: AuthedSend }): Pick<PrekeyMaintenance, 'generator' | 'publisher'> {
  if (!httpsOrigin(origin)) return {};
  const context = readLinkedDevice(store, native);
  if (context.state !== 'ready-for-initial-sync') return {};
  const pair = context.identityKeyPair();
  try {
    const generator = native.prekeys(pair);
    return generator ? { generator, publisher: prekeyPublisher(send, context.deviceAuth()) } : {};
  } finally { pair.fill(0); }
}

/**
 * One worker per store lifecycle. A tick captures its store and its worker's signal, never a replacement worker.
 * MSGR-11.144-DESKTOP: maintainPrekeys runs only its store steps inside `exclusive` (main.ts: the session queue,
 * initialSync.exclusive), re-reading the record in each (MSGR-11.122-DESKTOP: no snapshot survives EC consumption), so
 * the counts and upload requests never hold message decrypt or seal, and stop() never waits for queued session jobs.
 * The store is resolved when the tick starts; a wipe aborts the signal before it closes that store, and every queued
 * step checks the signal before touching it.
 */
export function createPrekeyWorker({ store: currentStore, native, origin, send, now, timer, exclusive }: {
  store: () => PrekeyMaintenance['store'] | null; native: Pick<LinkNative, 'identity' | 'prekeys'>;
  origin: string; send: AuthedSend; now: () => number; timer: (fn: () => void, ms: number) => () => void;
  exclusive?: Exclusive;
}): PrekeyScheduler {
  return schedulePrekeys({ now, timer, run: async (signal) => {
    const store = currentStore();
    if (!store) return null;
    return maintainPrekeys({ store, now: now(), signal, exclusive, ...prekeyProvisioning({ store, native, origin, send }) });
  } });
}
