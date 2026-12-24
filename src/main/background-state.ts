import type { ChatsStore } from './chats.js';

/**
 * This computer's background-presence setting (MSGR-16.8-DESKTOP), main process only, as ONE sealed record of the encrypted device store:
 * inbox/background, exactly {format: msgr-background/1, enabled, openAtLogin}. notification-settings.ts / app-lock-state.ts's shape. It is
 * per computer: never synced (the only port is the store: no sender, outbox or account-sync port), never in renderer storage, and it goes
 * with the store on unlink or idle expiry (wipe.ts deletes the whole store). Nothing logs.
 *   - An ABSENT record is OFF / OFF: the app keeps no hidden process and registers no login item until the user opts in.
 *   - An OFF-SCHEMA or unreadable record fails toward NO hidden process and NO login registration: read() answers OFF / OFF with
 *     `intact: false`, and save() refuses to overwrite it (false), so a corrupted record can never keep the app running unseen.
 *   - save() re-derives both booleans and throws on anything else. Writes are serialized.
 */
export const backgroundNamespace = 'inbox', backgroundRecordId = 'background', backgroundFormat = 'msgr-background/1';
export interface BackgroundSetting { readonly enabled: boolean; readonly openAtLogin: boolean }
export interface BackgroundRead extends BackgroundSetting { /** False when the stored record was off-schema (read as OFF / OFF, never overwritten). */ readonly intact: boolean }
export interface BackgroundPorts { /** The open device store, or null (closed, wiping). */ store(): ChatsStore | null }
export interface BackgroundState {
  read(): BackgroundRead;
  /** True once persisted; false when the store is closed or the stored record is off-schema. Throws on anything but two booleans. */
  save(setting: BackgroundSetting): Promise<boolean>;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const off: BackgroundRead = Object.freeze({ enabled: false, openAtLogin: false, intact: true });
const offSchema: BackgroundRead = Object.freeze({ enabled: false, openAtLogin: false, intact: false });
/** The stored setting: undefined when absent, null when off-schema (exact keys, in order). */
function readRecord(store: ChatsStore): BackgroundSetting | undefined | null {
  const v = store.get(backgroundNamespace, backgroundRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const k = Object.keys(v);
  if (k.length !== 3 || k[0] !== 'format' || k[1] !== 'enabled' || k[2] !== 'openAtLogin' || v.format !== backgroundFormat || typeof v.enabled !== 'boolean' || typeof v.openAtLogin !== 'boolean') return null;
  return Object.freeze({ enabled: v.enabled, openAtLogin: v.openAtLogin });
}

export function createBackgroundState(ports: BackgroundPorts): BackgroundState {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  return Object.freeze({
    read: (): BackgroundRead => {
      try {
        const s = ports.store();
        if (!s) return off;
        const v = readRecord(s);
        return v === undefined ? off : v === null ? offSchema : Object.freeze({ ...v, intact: true });
      } catch { return offSchema; }
    },
    save: (setting: BackgroundSetting) => serial(async () => {
      // Re-derived here, never trusted from the relay: anything but two booleans refuses the whole write.
      if (!isObject(setting) || typeof setting.enabled !== 'boolean' || typeof setting.openAtLogin !== 'boolean') throw new Error('background setting refused');
      const s = ports.store();
      if (!s) return false;
      let previous: BackgroundSetting | undefined | null;
      try { previous = readRecord(s); } catch { return false; }
      if (previous === null) return false;
      await s.put(backgroundNamespace, backgroundRecordId, { format: backgroundFormat, enabled: setting.enabled, openAtLogin: setting.openAtLogin });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
