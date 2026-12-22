import type { ConvPinSync, DraftScope } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { ChatMember, Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { maxSegments, segmentSize, type MessageSearch } from './search.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * The chat row's conversation actions (MSGR-13.7-DESKTOP), main process only. The renderer names a chat ONLY by the chat list's
 * opaque row ref; every call re-derives it HERE against the rows listed NOW (chats.ts members()), so a ref the list no longer
 * shows does nothing (`false`) and a malformed one is refused whole (throws). Writes are serialized; nothing here logs.
 *   - pin(ref, onTop): ONE convPinSync {v, kind, timestamp: max(now, stored + 1), scope, target, pinned} through account-sync.ts
 *     emit() (applied locally first: the chatpin:<scope>:<target> key chats.ts overlays over the snapshot's `pinned`, so the row
 *     moves on the next chats.list; then one sealed own-aci send to this account's other devices; offline it is retained and sent
 *     once on reconnect). The same state again sends nothing (`true`, unchanged). An off-schema account state refuses.
 *   - deleteLocal(ref): Delete (this device only). Purges ONLY this computer's copy: chats.ts removeLocal() first (the local
 *     tombstone that keeps a later phone snapshot from bringing the chat back, and its activity entry), then the history and its
 *     index (search.ts deleteConversation: every message tombstoned, postings dropped), each removed message's attachment pointer
 *     and protected thumbnail record (null tombstones: the pointer held the only key to its stored ciphertext), and its draft
 *     (outbox.ts saveDraft '' directly, never messages.ts, whose save would emit a draftSync). It emits NOTHING: no account-state
 *     event, no outbox entry, no request; these ports hold no sender at all, and there is no wire kind for a local-only delete
 *     (deleteSync is account-scoped and never produced here). The phone and this account's other devices keep the chat. The
 *     purge after removeLocal is purgeConversationMessages(), which chat-report.ts's Report shares (MSGR-11.111-DESKTOP).
 *     MSGR-11.99-DESKTOP: the same steps, journalled (inbox/chat-purge, below): a purge that fails after the tombstone hid the
 *     chat is completed by the next action (either one, also after a relaunch) instead of leaving its history stored.
 * Named gaps: the stored attachment ciphertext stays until the one wipe (unopenable: its pointer is gone; the store has no
 * attachment delete); account-scoped per-chat state in profile/account-state (receipts, reactions, the chat pin, folder
 * membership) is synced state and stays.
 */
export interface ChatActionsPorts {
  /** The open device store, or null (closed, wiping). */
  store(): Pick<DeviceStore, 'get' | 'put'> | null;
  linked(): boolean;
  /** This account's aci (Note to Self's pin target), or null. */
  ownAci(): string | null;
  chats(): Pick<Chats, 'members' | 'removeLocal' | 'settled'>;
  search(): Pick<MessageSearch, 'deleteConversation'>;
  /** MSGR-15.15-DESKTOP: the call history; a deleted chat's entries go inside the same journalled purge (their callIds stay as tombstones). */
  callHistory?(): { forgetConversation(conversationId: string): Promise<unknown> } | null;
  /** outbox.ts saveDraft: the local draft record only (no draftSync). */
  saveDraft(conversationId: string, text: string, updatedAt: number): Promise<void>;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. Used by pin() only. */
  emit(event: ConvPinSync): Promise<EmitResult>;
  now(): number;
}
export interface ChatActions {
  /** Pins (onTop true) or unpins the chat listed under `ref` now: true once applied here (sent, retained or already so). */
  pin(ref: string, onTop: boolean): Promise<boolean>;
  /** Deletes the chat listed under `ref` now from THIS computer only: true once purged. */
  deleteLocal(ref: string): Promise<boolean>;
  deleteThrough(id: string, cutoff: number): Promise<void>;
  settled(): Promise<void>;
}

const refused = () => new Error('chat action refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** A listed chat's pin identity, as draftSync / chat folders name it; null when it has none (refused). */
export function pinTarget(m: ChatMember, own: string | null): { scope: DraftScope; target: string } | null {
  if (m.row.kind === 'direct') return isLowerUuid(m.aci) ? { scope: 'direct', target: m.aci } : null;
  if (m.row.kind === 'group') return typeof m.groupId === 'string' && m.groupId.length > 0 && m.groupId.length <= 128 ? { scope: 'group', target: m.groupId } : null;
  return isLowerUuid(own) ? { scope: 'noteToSelf', target: own } : null;
}

/**
 * The ONE local purge of a conversation's messages on this computer (MSGR-11.111-DESKTOP: shared by deleteLocal and
 * chat-report.ts): the history and its index (search.ts deleteConversation), each removed message's attachment pointer and
 * protected thumbnail (null tombstones, only where a record exists) and the draft (outbox.ts saveDraft '' directly: no
 * draftSync). Sends nothing. Answers the removed message refs.
 */
export async function purgeConversationMessages(store: Pick<DeviceStore, 'get' | 'put'>, search: Pick<MessageSearch, 'deleteConversation'>,
  saveDraft: ChatActionsPorts['saveDraft'], id: string, now: number): Promise<readonly string[]> {
  const removed = await search.deleteConversation(id);
  await nullMessageRecords(store, removed);
  await saveDraft(id, '', now);
  return removed;
}
/** Nulls each message's attachment pointer and protected thumbnail record where one exists. */
export async function nullMessageRecords(store: Pick<DeviceStore, 'get' | 'put'>, messageRefs: readonly string[]): Promise<void> {
  for (const messageRef of messageRefs) {
    if (store.get(attachmentNamespace, attachmentRecordId(messageRef)) !== undefined) await store.put(attachmentNamespace, attachmentRecordId(messageRef), null);
    if (store.get(thumbNamespace, thumbRecordId(messageRef)) !== undefined) await store.put(thumbNamespace, thumbRecordId(messageRef), null);
  }
}

/**
 * MSGR-11.99-DESKTOP: the pending-purge journal. A delete hides its chat FIRST (the tombstone), so a purge that fails after it
 * must stay retryable: ONE sealed inbox/chat-purge msgr-chat-purge/1 {format, pending: [{conversationId, messages}]} names
 * every delete whose purge has not finished, written BEFORE the tombstone and again (with the removed message refs: a second
 * deleteConversation names nothing, so the attachment pointers would otherwise be lost) before the pointers are nulled, and
 * cleared once the purge finished. Every action drains it first. Off-schema: refused (a delete) and never overwritten.
 */
export const purgeNamespace = 'inbox', purgeRecordId = 'chat-purge', purgeFormat = 'msgr-chat-purge/1';
/** Bounds: pending deletes, and message refs PER delete (every slot of one chat's history at most). */
export const maxPendingPurges = 100, maxPurgeMessages = maxSegments * segmentSize;
type PendingPurge = { conversationId: string; messages: string[] };
function readPurges(store: Pick<DeviceStore, 'get'>): PendingPurge[] {
  const v: unknown = store.get(purgeNamespace, purgeRecordId);
  if (v === undefined || v === null) return [];
  const r = v as Record<string, unknown>;
  if (typeof v !== 'object' || Array.isArray(v) || Object.keys(r).join() !== 'format,pending' || r.format !== purgeFormat
    || !Array.isArray(r.pending) || r.pending.length > maxPendingPurges) throw refused();
  const pending = r.pending as unknown[];
  const valid = (p: unknown): p is PendingPurge => typeof p === 'object' && p !== null && !Array.isArray(p)
    && Object.keys(p).join() === 'conversationId,messages' && typeof (p as PendingPurge).conversationId === 'string'
    && (p as PendingPurge).conversationId.length > 0 && (p as PendingPurge).conversationId.length <= 128
    && Array.isArray((p as PendingPurge).messages) && (p as PendingPurge).messages.every(isRef);
  if (!pending.every(valid) || new Set(pending.map((p) => p.conversationId)).size !== pending.length
    || pending.some((p) => p.messages.length > maxPurgeMessages)) throw refused();
  return pending.map((p) => ({ conversationId: p.conversationId, messages: [...p.messages] }));
}

export function createChatActions(ports: ChatActionsPorts): ChatActions {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  /** The member listed under `ref` NOW (undefined: no longer listed); throws on a malformed ref. */
  const listed = (ref: unknown): ChatMember | undefined => {
    if (!isRef(ref)) throw refused();
    return ports.chats().members().find((m) => m.row.ref === ref);
  };
  const writePurges = (store: Pick<DeviceStore, 'put'>, pending: readonly PendingPurge[]) => {
    if (pending.length > maxPendingPurges || pending.some((p) => p.messages.length > maxPurgeMessages)) throw refused();
    return store.put(purgeNamespace, purgeRecordId, { format: purgeFormat, pending });
  };
  /** One delete's purge, journalled: the removed refs are retained before any pointer is nulled; done = its entry leaves. */
  const purge = async (store: Pick<DeviceStore, 'get' | 'put'>, pending: PendingPurge[], entry: PendingPurge) => {
    const removed = await ports.search().deleteConversation(entry.conversationId);
    if (removed.length > 0) { entry.messages = [...new Set([...entry.messages, ...removed])]; await writePurges(store, pending); }
    await nullMessageRecords(store, entry.messages);
    await ports.saveDraft(entry.conversationId, '', ports.now());
    await ports.callHistory?.()?.forgetConversation(entry.conversationId); // MSGR-15.15-DESKTOP: a throw leaves the journal naming the work
    pending.splice(pending.indexOf(entry), 1);
    await writePurges(store, pending);
  };
  /**
   * Completes every journalled purge whose chat is still hidden (one listed again, by a newer message or New message, has
   * only its retained message refs nulled and leaves the journal: purging its history now would take what arrived after
   * the delete). Failures leave the journal
   * naming the work for the next action; they never fail the action that drained.
   */
  const drain = async (store: Pick<DeviceStore, 'get' | 'put'>) => {
    try {
      const pending = readPurges(store);
      if (pending.length === 0) return;
      const shown = new Set(ports.chats().members().map((m) => m.id));
      for (const entry of [...pending]) {
        if (!shown.has(entry.conversationId)) { await purge(store, pending, entry); continue; }
        // Its retained refs name messages removed BEFORE the delete: nulling them cannot touch what arrived later.
        await nullMessageRecords(store, entry.messages);
        pending.splice(pending.indexOf(entry), 1);
        await writePurges(store, pending);
      }
    } catch { /* retried by the next action; the journal still names it */ }
  };
  return Object.freeze({
    pin: (ref: string, onTop: boolean) => serial(async () => {
      if (typeof onTop !== 'boolean') throw refused();
      const m = listed(ref), store = linked() ? ports.store() : null;
      if (!store || !m) return false;
      await drain(store);
      const state = readAccountState(store), id = pinTarget(m, ports.ownAci());
      if (!id) throw refused();
      if (m.row.pinned === onTop) return true;
      const stored = state.versions[`chatpin:${id.scope}:${id.target}`]?.[0] ?? -1;
      const outcome = await ports.emit({ v: 1, kind: 'convPinSync', timestamp: Math.max(ports.now(), stored + 1), scope: id.scope, target: id.target, pinned: onTop });
      if (outcome === 'refused') throw refused();
      return outcome === 'sent' || outcome === 'unsent' || outcome === 'unchanged';
    }),
    deleteLocal: (ref: string) => serial(async () => {
      const m = listed(ref), store = linked() ? ports.store() : null;
      if (!store || !m) return false;
      await drain(store);
      // MSGR-11.99-DESKTOP: journalled BEFORE the tombstone, so a purge that fails after the chat is hidden is retried.
      const pending = readPurges(store);
      let entry = pending.find((p) => p.conversationId === m.id);
      if (!entry) { entry = { conversationId: m.id, messages: [] }; pending.push(entry); await writePurges(store, pending); }
      const chats = ports.chats();
      await chats.removeLocal(m.id);
      await chats.settled();
      await purge(store, pending, entry);
      return true;
    }),
    deleteThrough: (id: string, cutoff: number) => serial(async () => {
      const store = ports.store();
      if (!store) throw refused();
      const journal = `direct-disband-purge/${id}`;
      const previous = store.get(purgeNamespace, journal) ?? [];
      if (!Array.isArray(previous) || !previous.every(isRef) || previous.length > maxPurgeMessages) throw refused();
      let removed: readonly string[] = previous;
      await ports.search().deleteConversation(id, cutoff, async (refs) => {
        removed = [...new Set([...previous, ...refs])];
        await store.put(purgeNamespace, journal, removed);
      });
      await nullMessageRecords(store, removed);
      await ports.saveDraft(id, '', ports.now());
      await ports.chats().removeLocal(id, cutoff);
      if (removed.length > 0) await store.put(purgeNamespace, journal, null);
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
