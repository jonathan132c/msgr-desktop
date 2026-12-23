import type { ChatsStore } from './chats.js';

/**
 * This computer's notification-content setting (MSGR-16.6-DESKTOP), main process only, as ONE sealed record of the encrypted device store:
 * inbox/notification-content, exactly {format: msgr-notification-content/1, level}. appearance.ts / app-lock-state.ts's shape. It is per
 * computer: never synced (the only port is the store: no sender, outbox or account-sync port; MSGR-4.10-IOS's preview setting is per device
 * too), never in renderer storage, and it goes with the store on unlink or idle expiry (wipe.ts deletes the whole store). Nothing logs.
 *   - An ABSENT record is the default `nameAndMessage` (the phone's preview-on behaviour; the board has no Notifications artboard).
 *   - An OFF-SCHEMA or unreadable record fails toward PRIVACY: read() answers `nothing` with `intact: false`, and save() refuses to overwrite
 *     it (false), so a corrupted record can never reveal more than it once did. A closed store reads as the default (nothing is open to show).
 *   - save() re-derives its input against the closed list and throws on anything else. Writes are serialized.
 */
export const notificationNamespace = 'inbox', notificationRecordId = 'notification-content', notificationFormat = 'msgr-notification-content/1';
export const contentLevels = Object.freeze(['nameAndMessage', 'name', 'nothing'] as const);
export type ContentLevel = (typeof contentLevels)[number];
export const defaultContentLevel: ContentLevel = 'nameAndMessage';
export interface NotificationRead { readonly level: ContentLevel; /** False when the stored record was off-schema (read as `nothing`, never overwritten). */ readonly intact: boolean }
export interface NotificationPorts { /** The open device store, or null (closed, wiping). */ store(): ChatsStore | null }
export interface NotificationSettings {
  read(): NotificationRead;
  /** True once persisted; false when the store is closed or the stored record is off-schema. Throws on a level outside the closed list. */
  save(level: ContentLevel): Promise<boolean>;
  settled(): Promise<void>;
}

export const isContentLevel = (v: unknown): v is ContentLevel => typeof v === 'string' && (contentLevels as readonly string[]).includes(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const standard: NotificationRead = Object.freeze({ level: defaultContentLevel, intact: true });
const offSchema: NotificationRead = Object.freeze({ level: 'nothing', intact: false });
/** The stored level: undefined when absent, null when off-schema (exact keys, in order). */
function readRecord(store: ChatsStore): ContentLevel | undefined | null {
  const v = store.get(notificationNamespace, notificationRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const k = Object.keys(v);
  return k.length === 2 && k[0] === 'format' && k[1] === 'level' && v.format === notificationFormat && isContentLevel(v.level) ? v.level : null;
}

export function createNotificationSettings(ports: NotificationPorts): NotificationSettings {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  return Object.freeze({
    read: (): NotificationRead => {
      try {
        const s = ports.store();
        if (!s) return standard;
        const v = readRecord(s);
        return v === undefined ? standard : v === null ? offSchema : Object.freeze({ level: v, intact: true });
      } catch { return offSchema; }
    },
    save: (level: ContentLevel) => serial(async () => {
      // Re-derived here, never trusted from the relay: anything outside the closed list refuses the whole write.
      if (!isContentLevel(level)) throw new Error('notification setting refused');
      const s = ports.store();
      if (!s) return false;
      let previous: ContentLevel | undefined | null;
      try { previous = readRecord(s); } catch { return false; }
      if (previous === null) return false;
      await s.put(notificationNamespace, notificationRecordId, { format: notificationFormat, level });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
