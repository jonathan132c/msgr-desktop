import type { ChatsStore } from './chats.js';

/**
 * This computer's app-lock setting (MSGR-16.2-DESKTOP), main process only, as ONE sealed record of the encrypted device store:
 * inbox/app-lock, exactly {format: msgr-app-lock/1, enabled, idleMinutes}. It is per computer: never synced (this service holds no sender,
 * outbox or account-sync port; its only port is the store), never in renderer storage, and it goes with the store on unlink or idle
 * expiry (wipe.ts deletes the whole store). Nothing here logs. This is appearance.ts's shape exactly.
 *   - An ABSENT record means the spec's default: enabled, 5 minutes (the design's sample shows the switch on).
 *   - An OFF-SCHEMA record fails toward LOCKING: read() answers enabled with 5 minutes and `intact: false`; save() refuses to overwrite it
 *     (false), so a corrupted record can never switch the lock off. A closed store reads as the default (nothing is open to lock anyway).
 *   - idleMinutes comes from the closed presets below (desktop-proposed: the board has no chooser artboard, a named gap).
 *   - save() re-derives its input against the closed set and throws on anything else. Writes are serialized.
 */
export const appLockNamespace = 'inbox', appLockRecordId = 'app-lock', appLockFormat = 'msgr-app-lock/1';
export const idlePresets = Object.freeze([1, 5, 15, 30, 60] as const);
export type IdlePreset = (typeof idlePresets)[number];
export const defaultIdleMinutes: IdlePreset = 5;
export interface AppLockSetting { readonly enabled: boolean; readonly idleMinutes: IdlePreset }
export interface AppLockRead extends AppLockSetting { /** False when the stored record was off-schema (read as the locking default, never overwritten). */ readonly intact: boolean }
export interface AppLockPorts { /** The open device store, or null (closed, wiping). */ store(): ChatsStore | null }
export interface AppLockState {
  read(): AppLockRead;
  /** True once persisted; false when the store is closed or the stored record is off-schema. Throws on a refused setting. */
  save(setting: AppLockSetting): Promise<boolean>;
  settled(): Promise<void>;
}

export const isIdlePreset = (v: unknown): v is IdlePreset => typeof v === 'number' && (idlePresets as readonly number[]).includes(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const locking: AppLockRead = Object.freeze({ enabled: true, idleMinutes: defaultIdleMinutes, intact: true });
const offSchema: AppLockRead = Object.freeze({ enabled: true, idleMinutes: defaultIdleMinutes, intact: false });
/** The stored setting: undefined when absent, null when off-schema (exact keys, in order). */
function readRecord(store: ChatsStore): AppLockSetting | undefined | null {
  const v = store.get(appLockNamespace, appLockRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const k = Object.keys(v);
  if (k.length !== 3 || k[0] !== 'format' || k[1] !== 'enabled' || k[2] !== 'idleMinutes' || v.format !== appLockFormat || typeof v.enabled !== 'boolean' || !isIdlePreset(v.idleMinutes)) return null;
  return Object.freeze({ enabled: v.enabled, idleMinutes: v.idleMinutes });
}

export function createAppLockState(ports: AppLockPorts): AppLockState {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  return Object.freeze({
    read: (): AppLockRead => {
      try {
        const s = ports.store();
        if (!s) return locking;
        const v = readRecord(s);
        return v === undefined ? locking : v === null ? offSchema : Object.freeze({ ...v, intact: true });
      } catch { return offSchema; }
    },
    save: (setting: AppLockSetting) => serial(async () => {
      // Re-derived here, never trusted from the relay: anything outside the closed set refuses the whole write.
      if (!isObject(setting) || typeof setting.enabled !== 'boolean' || !isIdlePreset(setting.idleMinutes)) throw new Error('app lock setting refused');
      const s = ports.store();
      if (!s) return false;
      let previous: AppLockSetting | undefined | null;
      try { previous = readRecord(s); } catch { return false; }
      if (previous === null) return false;
      await s.put(appLockNamespace, appLockRecordId, { format: appLockFormat, enabled: setting.enabled, idleMinutes: setting.idleMinutes });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
