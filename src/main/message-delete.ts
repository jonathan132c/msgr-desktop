import type { DeleteSync } from './account-sync-codec.js';
import type { EmitResult } from './account-sync.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { Activity, ChatMember } from './chats.js';
import { messageRef, type MessageSearch } from './search.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * Delete for me (MSGR-14.7-DESKTOP), main process only: the phone's account-scoped message deletion, over the PUBLISHED
 * msgr-linked-account-state-v1 deleteSync {v, kind, timestamp, targetAuthorAci, targetTimestamp} (MSGR-7.5-IOS; no kind or
 * field is added). It never reaches a peer: the peer keeps its copy, and nothing is addressed to anyone but this account's
 * other devices. Conversation deletion stays separate and device-local (MSGR-13.7-DESKTOP chat-actions.ts).
 *   - findDeleteTarget(): the renderer names the message only by the chat list's opaque row ref and the transcript's opaque
 *     message ref; the target is re-derived HERE from the encrypted history of that listed chat (search.ts transcript()):
 *     ANY live message (own or a peer's, a text or an attachment message, any age; unlike an edit). An unknown ref, a
 *     message of another chat or a deleted / disappeared one is null: the whole call is refused (a forged request).
 *   - deleteForMe(): applied locally FIRST through the account-sync reducers (account-sync.ts emit: the deleteSync reducer
 *     records delete:<author>:<timestamp> once, drops the message's reaction / edit / pin / receipt state and runs
 *     purgeDeleted() below), then ONE sealed own-aci outbox entry to this account's other devices (offline it is retained and
 *     re-sent once on reconnect). The reducer's purge is confined to the chat it was deleted from (an id is unique only per
 *     chat, so the same <author>:<ts> elsewhere is never touched); only when it did not remove it there is that chat purged
 *     directly, so a target the reducer cannot place is still removed here, and a placed one costs no second history pass.
 *   - purgeDeleted(): the deletion's local effect, the SAME for this computer's own delete and the phone's: the history slot
 *     tombstoned and its index postings dropped (search.ts deleteMessage; a tombstoned id is never stored again), the
 *     message's attachment pointer and protected thumbnail records set to null (the pointer held the only key to the stored
 *     ciphertext; the chat-actions.ts deleteLocal idiom), and, for an incoming message this account had not read, its one
 *     unread count taken off the chat's activity (the only notification-like state this computer keeps; an unread mention
 *     clears with the last unread). A quote of it resolves as unavailable at read time (quotes are references only).
 * Resurrection: every writer that can store a message consults the delete:<author>:<timestamp> key first (messages.ts
 * record(), the account-state text reducer, history-import.ts), so a redelivered, replayed, re-imported or late-arriving
 * copy, even one that arrives after the phone deleted it, is never stored. Named gaps: there is no OS notification to
 * dismiss (no notification code exists on desktop; tray/notifications are not built), and the stored attachment
 * ciphertext stays until the one wipe (unopenable: its pointer is gone). Nothing here logs.
 */
export type DeleteState = 'deleted' | 'unavailable' | 'unsupported';
export type DeleteResult = Readonly<{ state: DeleteState }>;
export type DeleteTarget = Readonly<{ id: string; authorAci: string; timestamp: number }>;

/** <author aci>:<timestamp> (account-sync-reducers.ts messageKey) split back; null for anything else. */
export function parseMessageId(id: string): DeleteTarget | null {
  const at = id.lastIndexOf(':'), authorAci = id.slice(0, at), digits = id.slice(at + 1);
  if (at < 1 || !isLowerUuid(authorAci) || !/^(0|[1-9]\d{0,15})$/.test(digits)) return null;
  const timestamp = Number(digits);
  return Number.isSafeInteger(timestamp) ? Object.freeze({ id, authorAci, timestamp }) : null;
}
/**
 * The live message `messageRef` of the listed chat `chatRef` as a delete target, re-derived from the encrypted history. null =
 * nothing deletable there (refused whole); 'unsupported' = a live message whose id is not <author aci>:<timestamp>.
 */
export function findDeleteTarget(history: Pick<MessageSearch, 'transcript'>, chatRef: string, ref: string): DeleteTarget | 'unsupported' | null {
  const t = history.transcript(chatRef, ref), m = t && t.focus >= 0 ? t.messages[t.focus] ?? null : null;
  if (!m || m.messageRef !== ref) return null;
  return parseMessageId(m.id) ?? 'unsupported';
}

/** The store as far as the purge writes it: the per-record `inbox` namespace's attachment / thumbnail records. */
export interface PurgeStore { get(namespace: 'inbox', id: string): unknown; put(namespace: 'inbox', id: string, value: unknown): Promise<void> }
export interface PurgePorts {
  store: PurgeStore;
  history: Pick<MessageSearch, 'deleteMessage' | 'holders'> | null;
  activity: Readonly<{ recordConversationActivity(id: string, a: Activity): Promise<void>; activity?(id: string): Activity | null }> | null;
}
/** A history slot: ids are unique only within one conversation (search.ts), so a purge is named by both. */
const slot = (conversationId: string, id: string) => `${conversationId}\n${id}`;
/** The slot each history port's last successful purge removed (main.ts hands the reducers and the service the same search). */
const lastPurged = new WeakMap<object, string>();
/** While deleteForMe() emits, the one slot the user deleted: the reducer's purge of that id is confined to that chat. */
const placed = new WeakMap<object, Readonly<{ conversationId: string; id: string }>>();
/**
 * Removes the message `id` from the one of `conversations` that holds it live (history, index, attachment pointer + thumbnail,
 * one unread when `unread`); true when one did. Idempotent: an already-removed message changes nothing. During this computer's
 * own Delete for me, only the chat it was deleted from is purged: the same <author>:<ts> live in another chat (a peer
 * controls its timestamps) is another message and stays.
 * MSGR-11.112-DESKTOP nit 2: without that hint (the phone's deleteSync names no chat), more than one candidate is first asked
 * which chats hold the id live (search.ts holders(), one read-only pass); when more than one does, the deleted copy cannot
 * be told apart, so NONE is purged (never the wrong chat's message); the delete: key still keeps every later copy out.
 * Nit 3 declined: a candidate that does not hold the id still costs one read of its history segments (now in holders(),
 * which writes nothing); ids are not indexed by chat, and a cheaper check needs a new persistent id index (a second thesis).
 */
export async function purgeDeleted(ports: PurgePorts, conversations: readonly string[], id: string, unread: boolean): Promise<boolean> {
  if (!ports.history) return false;
  const hint = placed.get(ports.history);
  let targets = hint?.id === id ? [hint.conversationId] : conversations;
  if (targets.length > 1) { targets = await ports.history.holders(targets, id); if (targets.length !== 1) return false; }
  for (const conversationId of targets) {
    if (!(await ports.history.deleteMessage(conversationId, id))) continue;
    lastPurged.set(ports.history, slot(conversationId, id));
    const ref = messageRef(conversationId, id), { store } = ports;
    if (store.get(attachmentNamespace, attachmentRecordId(ref)) !== undefined) await store.put(attachmentNamespace, attachmentRecordId(ref), null);
    if (store.get(thumbNamespace, thumbRecordId(ref)) !== undefined) await store.put(thumbNamespace, thumbRecordId(ref), null);
    const before = unread ? ports.activity?.activity?.(conversationId) ?? null : null;
    if (before && before.unreadCount > 0) {
      const left = before.unreadCount - 1;
      await ports.activity?.recordConversationActivity(conversationId, { at: before.at, unreadCount: left, mentioned: left > 0 && before.mentioned });
    }
    return true;
  }
  return false;
}

export interface MessageDeletePorts {
  /** This account's aci and the open store while linked, else null. */
  ready(): Readonly<{ ownAci: string; store: PurgeStore }> | null;
  /** chats.ts members(): the chats listed now (the renderer's row refs resolve only against these). */
  members(): readonly ChatMember[];
  /** search.ts: transcript() re-derives the target, deleteMessage() purges it. */
  history(): Pick<MessageSearch, 'transcript' | 'deleteMessage' | 'holders'> | null;
  /** chats.ts activity writer. */
  activity(): PurgePorts['activity'];
  /** account-sync.ts emit(): applied locally, then one sealed own-device send. */
  emit(event: DeleteSync): Promise<EmitResult>;
  now(): number;
}
export interface MessageDeletes {
  /** Deletes the live message `messageRef` of the chat listed under `rowRef` for this account; throws on any doubt (refused whole). */
  deleteForMe(rowRef: string, messageRef: string): Promise<DeleteResult>;
  settled(): Promise<void>;
}

const refused = () => new Error('delete refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

export function createMessageDeletes(ports: MessageDeletePorts): MessageDeletes {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const result = (state: DeleteState): DeleteResult => Object.freeze({ state });
  return Object.freeze({
    deleteForMe: (rowRef: string, ref: string) => serial(async () => {
      if (!isRef(rowRef) || !isRef(ref)) throw refused();
      const r = ports.ready(), history = ports.history();
      if (!r || !history) return result('unavailable');
      const m = ports.members().find((x) => x.row.ref === rowRef);
      if (!m) throw refused();
      const target = findDeleteTarget(history, m.row.ref, ref);
      if (target === null) throw refused();
      if (target === 'unsupported') return result('unsupported');
      lastPurged.delete(history);
      placed.set(history, Object.freeze({ conversationId: m.id, id: target.id }));
      let outcome: EmitResult;
      try {
        outcome = await ports.emit({ v: 1, kind: 'deleteSync', timestamp: ports.now(), targetAuthorAci: target.authorAci, targetTimestamp: target.timestamp });
      } finally { placed.delete(history); }
      if (outcome === 'refused' || outcome === 'unlinked') return result('unavailable');
      // The reducer purged it from the chat it was deleted from (confined there above); only when it did not is that chat purged
      // here (a second pass over an already tombstoned slot would read the chat's whole history to find nothing).
      if (lastPurged.get(history) !== slot(m.id, target.id)) await purgeDeleted({ store: r.store, history, activity: ports.activity() }, [m.id], target.id, false);
      return result('deleted');
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
