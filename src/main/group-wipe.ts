import { accountNamespace, accountStateFormat, accountStateRecordId, conversationPinKey, draftKey, readAccountState, type Version } from './account-sync-reducers.js';
import { attachmentNamespace, attachmentRecordId, storedAttachmentId } from './attachments.js';
import { maxPurgeMessages, nullMessageRecords } from './chat-actions.js';
import { chatRef, type Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { dropInviteRecords } from './groups-invite-records.js';
import { peerStateRecordId, senderKeysRecordId } from './link-native.js';
import { windowed } from './messages-group.js';
import { isGroupItem, readMessagesProgress, writeMessagesProgress } from './messages-progress.js';
import type { Mailbox } from './outbox.js';
import type { MessageSearch } from './search.js';
import type { Stories } from './stories.js';
import { linkedStateRecordId, readApplied, syncNamespace } from './sync.js';
import { isLowerUuid, unpad } from './sync-codec.js';

/**
 * THE one local wipe of a disbanded group (MSGR-33.14-DESKTOP), main process only; MSGR-33.5-DESKTOP's disband reuses wipe(groupId)
 * unchanged. It deletes the group's conversation(s), every message (history, postings, the history records themselves), reaction, pin,
 * edit, draft, attachment pointer / thumbnail / file, the group key, every sender key (this device's own and the members'), the
 * group's unsent sealed sends and the stories naming it, and closes its OS notifications; it writes NO system row, emits nothing and
 * logs nothing (no name, text, key or id ever reaches a log). A group's keys and messages are reached only from what is stored for
 * it: the synced group and conversation(s) naming its id, the journal below, and the key-suffixed records.
 *
 * Idempotent and resumable: ONE sealed journal inbox/group-wipe msgr-group-wipe/1 {format, pending: [{groupId, conversations,
 * messages (opaque message refs), ids (message ids, which name the account-state keys)}]} is written BEFORE any destructive step and
 * again, with the removed messages, before the history is purged (search.purgeConversation's beforeWrite); the entry leaves only once
 * every step finished. resume() (main.ts: every authenticated reconnect, through group-disband.ts) finishes an interrupted wipe from
 * it. An off-schema journal makes wipe() answer `unavailable` and is never overwritten. Wipes are single-flight per group.
 * Order: (A, on the sync queue) journal, the synced group + conversations (and with them the group key), the group's small records
 * (group-info, and the group-create / group-leave / group-add journals when they name it; MSGR-11.247-DESKTOP nit 1: the literal id
 * 'group-add', since groups-add.ts imports chats and sync), the message progress's group state; (A2, off the queue) sender keys; (B) every conversation's history; (C, on the queue) the
 * account-state keys of ids no other chat holds live; (D) attachment files no other live pointer names, then their pointers and thumbnails; (E) draft and unsent sends; (F) chat activity, stories, notifications; (G) the entry.
 * Named residuals: delivered ciphertext envelopes in the mailbox stay until their bounded rotation (undecryptable once the keys go);
 * a search manifest slot keeps the conversation's id with 0 segments (numbering is append-only); sealed 1:1 hand-offs already queued in
 * the outbox may still flush (harmless without the group); the legacy protocol/sender-keys map of an earlier build is never rewritten,
 * its entries are only tombstoned in the per-record layout, so nothing reads them; an add() that read the group before the wipe may
 * write its group-add journal again afterwards, which resume() ends with one GET (404: end, add nothing).
 */
export const wipeNamespace = 'inbox', wipeRecordId = 'group-wipe', wipeFormat = 'msgr-group-wipe/1';
/** Bounds: groups journalled at once, conversations one group may name, and (maxPurgeMessages, as chat-actions) messages per group; resume() runs at most resumeConcurrency wipes at a time. */
export const maxPendingWipes = 100, maxWipeConversations = 16, resumeConcurrency = 4;
export type WipeOutcome = 'wiped' | 'absent' | 'unavailable';
export type WipeStore = Pick<DeviceStore, 'get' | 'put' | 'ids' | 'deleteAttachment' | 'recordToken'>;
export interface GroupWipePorts {
  /** The open device store, or null (closed, wiping). */
  store(): WipeStore | null;
  /** The initial sync's serial queue (sync.ts exclusive): the jobs that rewrite the shared linked-state, progress and account-state records. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  search(): Pick<MessageSearch, 'purgeConversation' | 'liveIds'> | null;
  chats(): Pick<Chats, 'forget'> | null;
  mailbox(): Pick<Mailbox, 'saveDraft' | 'discardGroup'> | null;
  stories(): Pick<Stories, 'dropGroup'> | null;
  /** Closes the OS notifications and drops the in-window ones of these chat row refs (reaction-notify.ts cancel). */
  cancel(refs: readonly string[]): void;
  now(): number;
}
export interface GroupWipe {
  /** Wipes group `groupId` from this computer: `wiped`, `absent` (nothing held or journalled: nothing written), or `unavailable` (journalled; retried by resume()). Never throws. */
  wipe(groupId: string): Promise<WipeOutcome>;
  /** Finishes every journalled wipe (an interrupted one). Never throws. */
  resume(): Promise<void>;
  settled(): Promise<void>;
}
type Entry = { groupId: string; conversations: string[]; messages: string[]; ids: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const refused = () => new Error('group wipe refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const ident = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const strings = (v: unknown, valid: (s: unknown) => boolean, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every(valid);
/** missing / null -> none; off-schema -> throws (fail closed, never overwritten). */
export function readWipes(store: Pick<WipeStore, 'get'>): Entry[] {
  const v = store.get(wipeNamespace, wipeRecordId);
  if (v === undefined || v === null) return [];
  if (!isObject(v) || Object.keys(v).join() !== 'format,pending' || v.format !== wipeFormat || !Array.isArray(v.pending) || v.pending.length > maxPendingWipes) throw refused();
  const valid = (p: unknown): p is Entry => isObject(p) && Object.keys(p).join() === 'groupId,conversations,messages,ids' && isLowerUuid(p.groupId)
    && strings(p.conversations, ident, maxWipeConversations) && strings(p.messages, isRef, maxPurgeMessages) && strings(p.ids, ident, maxPurgeMessages);
  const pending = v.pending as unknown[];
  if (!pending.every(valid) || new Set(pending.map((p) => p.groupId)).size !== pending.length) throw refused();
  return pending.map((p) => ({ groupId: p.groupId, conversations: [...p.conversations], messages: [...p.messages], ids: [...p.ids] }));
}
/** True when the synced state holds the group or a group conversation naming it (read only; throws when the state is unreadable). */
export function groupHeld(store: Pick<WipeStore, 'get'>, groupId: string): boolean {
  const applied = readApplied(store);
  return !!applied && (applied.groups.some((g) => g.groupId === groupId) || applied.conversations.some((c) => c.kind === 'group' && c.groupId === groupId));
}
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
/** A retained 1:1 document (base64, padded) that hands the group's key or sender key to a member. */
const handsOff = (doc: string, groupId: string): boolean => {
  try {
    const v: unknown = JSON.parse(unpad(Buffer.from(doc, 'base64')).toString('utf8'));
    return isObject(v) && (v.kind === 'groupKey' || v.kind === 'senderKeyDistribution') && v.groupId === groupId;
  } catch { return false; }
};
const held = (v: unknown) => v !== undefined && v !== null; // a null put leaves null behind, never undefined

export function createGroupWipe(ports: GroupWipePorts): GroupWipe {
  const flights = new Map<string, Promise<WipeOutcome>>(), inFlight = new Set<Promise<unknown>>();
  const open = (): WipeStore => { const s = ports.store(); if (!s) throw new Error('device store closed'); return s; };
  const save = async (store: WipeStore, entry: Entry, drop = false) => {
    const pending = [...readWipes(store).filter((e) => e.groupId !== entry.groupId), ...(drop ? [] : [entry])];
    if (pending.length > maxPendingWipes || entry.conversations.length > maxWipeConversations || entry.messages.length > maxPurgeMessages || entry.ids.length > maxPurgeMessages) throw refused();
    await store.put(wipeNamespace, wipeRecordId, { format: wipeFormat, pending });
  };
  /** (A) on the sync queue: journal, then the synced group (its key with it) and conversations, the sender keys and small records, the message progress. */
  const destroyState = async (gid: string): Promise<boolean> => {
    const store = open(), applied = readApplied(store), journalled = readWipes(store).find((e) => e.groupId === gid);
    const convs = (applied?.conversations ?? []).filter((c) => c.kind === 'group' && c.groupId === gid), group = (applied?.groups ?? []).some((g) => g.groupId === gid);
    if (!journalled && !group && convs.length === 0) return false;
    const entry = journalled ?? { groupId: gid, conversations: [], messages: [], ids: [] };
    entry.conversations = union(entry.conversations, convs.map((c) => c.id));
    await save(store, entry); // BEFORE any destructive step
    if (applied && (group || convs.length > 0)) {
      await store.put(syncNamespace, linkedStateRecordId, { ...applied, groups: applied.groups.filter((g) => g.groupId !== gid),
        conversations: applied.conversations.filter((c) => !(c.kind === 'group' && c.groupId === gid)) });
    }
    const forget = async (id: string) => { if (held(store.get('inbox', id))) await store.put('inbox', id, null); };
    await forget(`group-info/${gid}`);
    for (const id of ['group-create', 'group-leave', 'group-add']) { const v = store.get('inbox', id); if (isObject(v) && v.groupId === gid) await forget(id); }
    await dropInviteRecords(store, gid); // MSGR-15.5-DESKTOP: the minted link record and the group's entries in the approve / join journals
    const progress = readMessagesProgress(store), outbound = progress.outbound.filter((o) => !(isGroupItem(o) ? o.groupId === gid : handsOff(o.doc, gid)));
    const changed = outbound.length !== progress.outbound.length || Object.hasOwn(progress.absent, gid) || Object.hasOwn(progress.distributed, gid);
    if (changed) { progress.outbound = outbound; delete progress.absent[gid]; delete progress.distributed[gid]; await writeMessagesProgress(store, progress); }
    return true;
  };
  /**
   * (A2) off the sync queue: sender keys, this device's own and every member's, by their `<aci>.<device>.<group id>` record ids, each
   * its own sealed record (members x devices of them), so the message lane never waits behind them; nothing reads them once (A) dropped
   * the group. An earlier build's map entries (read only, never rewritten) are shadowed by a null record in the per-record layout,
   * which the reader never falls back from. An interrupted run is finished by the next wipe of the journalled group.
   */
  const dropSenderKeys = async (gid: string): Promise<void> => {
    const store = open(), ids = new Set<string>();
    for (const id of store.ids('inbox')) if (id.startsWith(peerStateRecordId('sender-key', '')) && id.endsWith(`.${gid}`)) ids.add(id);
    const legacy = store.get('protocol', senderKeysRecordId);
    if (isObject(legacy) && isObject(legacy.keys)) for (const key of Object.keys(legacy.keys)) if (key.endsWith(`.${gid}`)) ids.add(peerStateRecordId('sender-key', key));
    for (const id of ids) if (held(store.get('inbox', id))) await store.put('inbox', id, null);
  };
  /** (B) every conversation's history, its removed messages journalled before anything is tombstoned. */
  const purgeHistory = async (gid: string): Promise<Entry> => {
    const store = open(), search = ports.search();
    if (!search) throw new Error('search unavailable');
    const entry = readWipes(store).find((e) => e.groupId === gid);
    if (!entry) throw refused();
    for (const conversation of entry.conversations) {
      await search.purgeConversation(conversation, async (removed) => {
        entry.messages = union(entry.messages, removed.map((m) => m.messageRef)); entry.ids = union(entry.ids, removed.map((m) => m.id));
        await save(store, entry);
      });
    }
    return entry;
  };
  /**
   * (C) on the sync queue: the account-state keys of the removed messages and of the group's own chat state. reaction: / pin: / edit:
   * keys are global per <author>:<ts> (the author picks the ts), so an id another chat still holds live (`kept`, search.ts liveIds,
   * read once the group's history is gone) keeps its keys, as message-delete.ts's sole-holder rule.
   */
  const dropAccountKeys = async (entry: Entry, kept: ReadonlySet<string>): Promise<void> => {
    const store = open(), versions: Record<string, Version> = { ...readAccountState(store).versions };
    let changed = false;
    for (const key of [...entry.ids.filter((id) => !kept.has(id)).flatMap((id) => [`reaction:${id}`, `pin:${id}`, `edit:${id}`]), draftKey('group', entry.groupId),
      conversationPinKey('group', entry.groupId), `timer:${entry.groupId}`]) if (Object.hasOwn(versions, key)) { delete versions[key]; changed = true; }
    if (changed) await store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions });
  };
  /**
   * (D) each message's attachment files (the pointer names them), then the pointers and thumbnails. A file is keyed by its relay
   * attachmentId alone (the peer's document names it), so a file another message's live pointer also names stays.
   */
  const dropAttachments = async (entry: Entry): Promise<void> => {
    const store = open(), removed = new Set(entry.messages.map(attachmentRecordId));
    const filesOf = (record: unknown): string[] => (isObject(record) && Array.isArray(record.files)
      ? record.files.flatMap((file: unknown) => (isObject(file) && typeof file.attachmentId === 'string' ? [file.attachmentId] : [])) : []);
    const shared = new Set<string>();
    for (const id of store.ids(attachmentNamespace)) if (id.startsWith(attachmentRecordId('')) && !removed.has(id)) for (const a of filesOf(store.get(attachmentNamespace, id))) shared.add(a);
    for (const ref of entry.messages) {
      for (const a of filesOf(store.get(attachmentNamespace, attachmentRecordId(ref)))) if (!shared.has(a)) await store.deleteAttachment(storedAttachmentId(a));
    }
    await nullMessageRecords(store, entry.messages);
  };
  async function run(gid: string): Promise<WipeOutcome> {
    const store = open();
    // Read only first: nothing held and nothing journalled is no work, no lane job and no write.
    if (!readWipes(store).some((e) => e.groupId === gid) && !groupHeld(store, gid)) return 'absent';
    if (!await ports.exclusive(() => destroyState(gid))) return 'absent';
    await dropSenderKeys(gid);
    const entry = await purgeHistory(gid), search = ports.search();
    if (!search) throw new Error('search unavailable');
    const kept = new Set(entry.ids.length > 0 ? await search.liveIds(entry.ids) : []);
    await ports.exclusive(() => dropAccountKeys(entry, kept));
    await dropAttachments(entry);
    const mailbox = ports.mailbox(), chats = ports.chats(), stories = ports.stories();
    if (!mailbox || !chats || !stories) throw new Error('group wipe services unavailable');
    for (const conversation of entry.conversations) await mailbox.saveDraft(conversation, '', ports.now());
    await mailbox.discardGroup(gid);
    for (const conversation of entry.conversations) await chats.forget(conversation);
    await stories.dropGroup(gid);
    ports.cancel(entry.conversations.map(chatRef));
    await save(open(), entry, true);
    return 'wiped';
  }
  const wipe = (groupId: string): Promise<WipeOutcome> => {
    if (!isLowerUuid(groupId)) return Promise.resolve('absent');
    const running = flights.get(groupId);
    if (running) return running;
    const flight = run(groupId).catch((): WipeOutcome => 'unavailable').finally(() => { flights.delete(groupId); });
    flights.set(groupId, flight); inFlight.add(flight);
    void flight.finally(() => inFlight.delete(flight));
    return flight;
  };
  return Object.freeze({
    wipe,
    resume: async () => {
      let entries: Entry[];
      try { const store = ports.store(); entries = store ? readWipes(store) : []; } catch { return; }
      // At most resumeConcurrency wipes at once, so a reconnect never starts every journalled wipe together.
      await windowed(entries, resumeConcurrency, (e) => wipe(e.groupId), () => false);
    },
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
  });
}
