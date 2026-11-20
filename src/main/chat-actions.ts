import type { ConvPinSync, DraftScope } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { ChatMember, Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { MessageSearch } from './search.js';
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

export function createChatActions(ports: ChatActionsPorts): ChatActions {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  /** The member listed under `ref` NOW (undefined: no longer listed); throws on a malformed ref. */
  const listed = (ref: unknown): ChatMember | undefined => {
    if (!isRef(ref)) throw refused();
    return ports.chats().members().find((m) => m.row.ref === ref);
  };
  return Object.freeze({
    pin: (ref: string, onTop: boolean) => serial(async () => {
      if (typeof onTop !== 'boolean') throw refused();
      const m = listed(ref), store = linked() ? ports.store() : null;
      if (!store || !m) return false;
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
      const chats = ports.chats();
      await chats.removeLocal(m.id);
      await chats.settled();
      await purgeConversationMessages(store, ports.search(), (id, text, at) => ports.saveDraft(id, text, at), m.id, ports.now());
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
