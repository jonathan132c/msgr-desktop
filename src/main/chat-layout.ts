import type { ChatsStore } from './chats.js';

/**
 * The multi-chat column layout (MSGR-13.8-DESKTOP), main process only, as ONE sealed record of the encrypted device store:
 * inbox/chat-layout, exactly {format: msgr-chat-layout/1, multi, refs, activeIndex}. It lives in the per-record `inbox`
 * namespace (as the search records do), so a column change re-seals this one small record and never the `session` namespace
 * file (outbox history, drafts, chat activity), whose whole-namespace rewrite grows with send history. `refs` are the chat
 * list's opaque row refs (chats.ts chatRef(): a digest of the conversation id, stable across launches, never the id
 * itself) in column order, at most maxColumns, no duplicates; `activeIndex` is the active column. The record goes with the store on unlink or idle
 * expiry (wipe.ts deletes the whole store), so no column of an old account survives into a new link.
 *   - restore() reconciles the record against the rows the chat list shows NOW: a ref with no row (a conversation that left
 *     the list, became inaccessible or belonged to an unlinked account) is dropped, the others keep their order, and the
 *     active column moves to the nearest surviving column on its left (else the first). Nothing survives -> the single-column
 *     default. Unlinked, a closed store or an off-schema record -> the default too (fail closed; nothing is thrown).
 *   - save() is the only writer. It re-derives EVERY relayed ref against the live row refs and refuses the whole write
 *     LOUDLY (throws) on a malformed list, a duplicate, an unknown ref, more columns than the mode allows or an active index
 *     outside the list: a renderer can never persist a column the chat list does not show. An off-schema stored record is
 *     never overwritten (saved: false), as the other session records. Writes are serialized. Nothing here logs.
 */
export const layoutNamespace = 'inbox', layoutRecordId = 'chat-layout', layoutFormat = 'msgr-chat-layout/1';
/** The most columns any window width allows (4 at >= 1600 px, 3 below; the renderer enforces the width limit). */
export const maxColumns = 4;

export type ChatLayout = Readonly<{ multi: boolean; refs: readonly string[]; activeIndex: number }>;
export interface ChatLayoutPorts {
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
  /** This computer is linked. */
  linked(): boolean;
  /** The refs of the rows the chat list shows now (chats.ts rows()). */
  rows(): readonly string[];
}
export interface ChatLayoutService {
  restore(): ChatLayout;
  /** True once persisted; false when unlinked, the store is closed or the stored record is off-schema. Throws on a refused layout. */
  save(layout: { multi: boolean; activeIndex: number; refs: string }): Promise<boolean>;
  settled(): Promise<void>;
}

export const defaultLayout: ChatLayout = Object.freeze({ multi: false, refs: Object.freeze([]), activeIndex: 0 });
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
/** A layout's own invariants: refs distinct, at most maxColumns (one when not multi), the active index inside the list. */
const coherent = (multi: boolean, refs: readonly string[], activeIndex: number) => refs.length <= (multi ? maxColumns : 1)
  && new Set(refs).size === refs.length && Number.isSafeInteger(activeIndex) && activeIndex >= 0 && activeIndex < Math.max(1, refs.length);
/** The stored record, undefined when absent, null when off-schema. */
function readRecord(store: ChatsStore): ChatLayout | undefined | null {
  const v = store.get(layoutNamespace, layoutRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v) || !keysAre(v, ['format', 'multi', 'refs', 'activeIndex']) || v.format !== layoutFormat || typeof v.multi !== 'boolean'
    || !Array.isArray(v.refs) || !v.refs.every(isRef) || typeof v.activeIndex !== 'number' || !coherent(v.multi, v.refs as string[], v.activeIndex)) return null;
  return { multi: v.multi, refs: v.refs as string[], activeIndex: v.activeIndex };
}
/** Drops refs with no row now; the active column moves to the nearest survivor on its left, else the first. */
export function reconcile(layout: ChatLayout, live: ReadonlySet<string>): ChatLayout {
  const kept = layout.refs.map((ref, i) => ({ ref, i })).filter((c) => live.has(c.ref));
  if (kept.length === 0) return defaultLayout;
  const left = kept.filter((c) => c.i <= layout.activeIndex);
  return Object.freeze({ multi: layout.multi, refs: Object.freeze(kept.map((c) => c.ref)), activeIndex: Math.max(0, left.length - 1) });
}

export function createChatLayout(ports: ChatLayoutPorts): ChatLayoutService {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const store = () => (ports.linked() ? ports.store() : null);
  const live = () => { try { return new Set(ports.rows()); } catch { return new Set<string>(); } };
  return Object.freeze({
    restore: () => {
      try {
        const s = store(), record = s ? readRecord(s) : null;
        return record ? reconcile(record, live()) : defaultLayout;
      } catch { return defaultLayout; }
    },
    save: ({ multi, activeIndex, refs }: { multi: boolean; activeIndex: number; refs: string }) => serial(async () => {
      // Re-derived here, never trusted from the relay: the whole write is refused on any doubt.
      const list = refs === '' ? [] : refs.split(' ');
      const rows = live();
      if (typeof multi !== 'boolean' || !list.every(isRef) || !coherent(multi, list, activeIndex) || !list.every((ref) => rows.has(ref))) throw new Error('layout refused');
      const s = store();
      if (!s) return false;
      let previous: ChatLayout | undefined | null;
      try { previous = readRecord(s); } catch { return false; }
      if (previous === null) return false;
      await s.put(layoutNamespace, layoutRecordId, { format: layoutFormat, multi, refs: list, activeIndex });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
