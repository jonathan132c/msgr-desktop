import type { DeviceStore } from './device-store.js';

/**
 * View-once state (MSGR-14.14-DESKTOP), main process only, pure (no electron import, nothing logs).
 *   - ONE sealed record per message, inbox/view-once/<messageRef>, msgr-view-once/1 {format, consumedAt, purged}: written (and
 *     awaited) BEFORE the first pixel crosses, it is the single fact "this item was opened". `purged` says the stored ciphertext
 *     and any thumbnail are gone; a consumed record that is not purged is swept (view-once.ts). Absent = never opened.
 *   - readViewOnce() is fail closed: absent -> null, off-schema -> throws (the caller reads that as CONSUMED), and an off-schema
 *     record is never overwritten.
 *   - isViewOnce() is the ONE rule every sink shares (thumbnail, viewer, animation, Save, video, the transcript row): a file the
 *     sender declared view-once, or any INCOMING file that does not say it is not (a missing or unknown flag is never playable).
 * It goes with the store on unlink or idle expiry (wipe.ts deletes the whole store). The renderer never sees any of it.
 */
export const viewOnceNamespace = 'inbox' as const, viewOnceFormat = 'msgr-view-once/1';
export const viewOnceRecordId = (messageRef: string) => `view-once/${messageRef}`;
export type ViewOnceRecord = Readonly<{ format: typeof viewOnceFormat; consumedAt: number; purged: boolean }>;

/** The one rule: declared view-once, or an incoming file whose flag is not an explicit `false`. */
export const isViewOnce = (record: Readonly<{ outgoing: boolean }>, file: Readonly<{ viewOnce?: boolean }>): boolean =>
  file.viewOnce === true || (!record.outgoing && file.viewOnce !== false);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The consumed record of `messageRef`; null when never opened; throws when off-schema (exact keys, in order). */
export function readViewOnce(store: Pick<DeviceStore, 'get'>, messageRef: string): ViewOnceRecord | null {
  const v = store.get(viewOnceNamespace, viewOnceRecordId(messageRef));
  if (v === undefined || v === null) return null;
  const k = isObject(v) ? Object.keys(v) : [];
  if (!isObject(v) || k.length !== 3 || k[0] !== 'format' || k[1] !== 'consumedAt' || k[2] !== 'purged' || v.format !== viewOnceFormat
    || !Number.isSafeInteger(v.consumedAt) || (v.consumedAt as number) < 0 || typeof v.purged !== 'boolean') throw new Error('view-once record unreadable');
  return Object.freeze({ format: viewOnceFormat, consumedAt: v.consumedAt as number, purged: v.purged });
}
/** True when the item was opened, or when its record cannot be trusted (fail closed). */
export function viewOnceOpened(store: Pick<DeviceStore, 'get'>, messageRef: string): boolean {
  try { return readViewOnce(store, messageRef) !== null; } catch { return true; }
}
/** Seals the consumed record (the caller awaits it before any pixel is built). Refuses to overwrite an existing or off-schema record. */
export async function writeConsumed(store: Pick<DeviceStore, 'get' | 'put'>, messageRef: string, now: number): Promise<void> {
  if (readViewOnce(store, messageRef) !== null) throw new Error('view-once record exists');
  await store.put(viewOnceNamespace, viewOnceRecordId(messageRef), { format: viewOnceFormat, consumedAt: now, purged: false });
}
/** Marks the consumed record purged (its ciphertext is gone); a missing or off-schema record is left as it is. */
export async function writePurged(store: Pick<DeviceStore, 'get' | 'put'>, messageRef: string): Promise<void> {
  const r = readViewOnce(store, messageRef);
  if (r !== null && !r.purged) await store.put(viewOnceNamespace, viewOnceRecordId(messageRef), { format: viewOnceFormat, consumedAt: r.consumedAt, purged: true });
}
/** Every message ref that has a view-once record id in the store (the sweep's candidates). */
export const viewOnceRefs = (store: Pick<DeviceStore, 'ids'>): string[] =>
  store.ids(viewOnceNamespace).filter((id) => /^view-once\/[0-9a-f]{32}$/.test(id)).map((id) => id.slice('view-once/'.length));
