import type { ChatsStore } from './chats.js';

/**
 * This computer's appearance (MSGR-16.5-DESKTOP), main process only, as ONE sealed record of the encrypted device store:
 * inbox/appearance, exactly {format: msgr-appearance/1, mode} with mode one of System / Light / Dark ('system' | 'light' |
 * 'dark'). It is per device: the record is never synced (the account-state codec has no appearance kind and this service
 * holds no sender, outbox or account-sync port; its only port is the store), never in renderer storage (the sandboxed
 * renderer has none), and it goes with the store on unlink or idle expiry (wipe.ts deletes the whole store), so a new link
 * starts at Match system again. Unlike the chat layout it is NOT gated on being linked: while the store is open the choice
 * also themes the link and onboarding screens after a relaunch.
 *   - restore() is 'system' (Match system: the OS decides) when the record is absent, the store closed or the record
 *     off-schema (fail closed; nothing is thrown).
 *   - save() is the only writer. It re-derives the relayed mode against the closed set and refuses the whole write LOUDLY
 *     (throws) on anything else; an off-schema stored record is never overwritten (saved: false), nor is anything written
 *     while the store is closed. Writes are serialized. Nothing here logs.
 */
export const appearanceNamespace = 'inbox', appearanceRecordId = 'appearance', appearanceFormat = 'msgr-appearance/1';
export const appearanceModes = Object.freeze(['system', 'light', 'dark'] as const);
export type AppearanceMode = (typeof appearanceModes)[number];
export const defaultAppearance: AppearanceMode = 'system';

export interface AppearancePorts {
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
}
export interface AppearanceService {
  restore(): AppearanceMode;
  /** True once persisted; false when the store is closed or the stored record is off-schema. Throws on a refused mode. */
  save(mode: string): Promise<boolean>;
  settled(): Promise<void>;
}

export const isAppearanceMode = (v: unknown): v is AppearanceMode => typeof v === 'string' && (appearanceModes as readonly string[]).includes(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The stored mode, undefined when absent, null when off-schema (exact keys, in order). */
function readRecord(store: ChatsStore): AppearanceMode | undefined | null {
  const v = store.get(appearanceNamespace, appearanceRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const k = Object.keys(v);
  if (k.length !== 2 || k[0] !== 'format' || k[1] !== 'mode' || v.format !== appearanceFormat || !isAppearanceMode(v.mode)) return null;
  return v.mode;
}

export function createAppearance(ports: AppearancePorts): AppearanceService {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  return Object.freeze({
    restore: () => {
      try {
        const s = ports.store();
        return (s && readRecord(s)) || defaultAppearance;
      } catch { return defaultAppearance; }
    },
    save: (mode: string) => serial(async () => {
      // Re-derived here, never trusted from the relay: anything outside the closed set refuses the whole write.
      if (!isAppearanceMode(mode)) throw new Error('appearance refused');
      const s = ports.store();
      if (!s) return false;
      let previous: AppearanceMode | undefined | null;
      try { previous = readRecord(s); } catch { return false; }
      if (previous === null) return false;
      await s.put(appearanceNamespace, appearanceRecordId, { format: appearanceFormat, mode });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
