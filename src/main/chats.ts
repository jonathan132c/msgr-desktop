import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { acceptedPeers } from './account-sync-reducers.js';
import type { Namespace } from './device-store.js';
import type { Draft } from './outbox.js';
import type { SyncedConversation } from './sync-codec.js';
import { isLowerUuid } from './sync-codec.js';
import { readApplied, type AppliedState } from './sync.js';

/**
 * The desktop chat list and New message (MSGR-13.2-DESKTOP), main process only, over the encrypted device store. The iOS
 * behavior of record is MSGR-4.5-IOS: accepted conversations pinned first, then newest by last activity (iOS
 * last_message_at), a stable id tie-break; message requests are counted, never listed; a title or "Unknown", never an aci
 * or number. A row composes three local sources, none of which leaves the machine:
 *   - the phone-synced conversations and contacts (sync.ts readApplied, msgr-linked-initial-state-v1, which stays CLOSED:
 *     this module never extends that wire schema);
 *   - the drafts outbox.ts keeps (session/drafts msgr-drafts/1), shown as a one-line preview;
 *   - session/chat-activity msgr-chat-activity/1: per conversation the last activity time, the unread count and whether
 *     it mentions the user, written ONLY through recordConversationActivity(). Its production callers are the account-state
 *     reducers (MSGR-12.11-DESKTOP: this account's own sent copies) and, since MSGR-14.1-DESKTOP, messages.ts (a sent text,
 *     and each received text: unread + 1, read through activity()); mentions stay unset until a ticket parses them.
 * New message (start) resolves a picked contact IN THIS PROCESS against the synced conversations: a contact that already
 * has an accepted direct conversation gets that thread back; otherwise exactly one local direct conversation is recorded
 * (session/chat-started msgr-chat-started/1, idempotent per contact, writes serialized). A later phone snapshot that brings
 * a direct conversation for the same contact supersedes the local one, so a contact never has two threads. The picker only
 * reads already-synced contacts: no directory lookup, search query or other request exists here. Contacts with a pending
 * (message request) or blocked direct conversation are not offered. A picker contact is named by an opaque `ref` (an HMAC
 * of its aci under a key that never leaves this process and changes every launch, so it is neither the aci nor a stable
 * hash of one), and start() resolves that ref, never a list position: a contact list that changed while the picker was
 * open cannot turn a pick into someone else (a ref no longer offered starts nothing). Records are validated on every read and fail closed:
 * an off-schema record yields no rows, refuses starts and writes, and is never overwritten. Nothing here logs.
 * MSGR-13.6-DESKTOP: message requests (as iOS MSGR-5.7-IOS: pending and not blocked; a blocked request is in neither list)
 * are listed by pending() for the separate requests list, never among the rows, and counted by requests(). A direct
 * conversation counts as ACCEPTED once its synced requestState is 'accepted' OR this account's converged account state holds
 * its peer's accept: key (account-sync-reducers.ts acceptedPeers(): the local or synced acceptSync), so a later phone
 * snapshot still saying pending can never move an accepted chat back to the requests. An unreadable account state accepts
 * nobody: the request stays a request (nothing is sent for one).
 */
export const chatsNamespace = 'session';
export const activityRecordId = 'chat-activity', activityFormat = 'msgr-chat-activity/1';
export const startedRecordId = 'chat-started', startedFormat = 'msgr-chat-started/1';
/** Bounds on the local records (a relay or a bug cannot grow them without limit). */
export const maxActivityRecords = 5000, maxStartedConversations = 5000, maxUnread = 1_000_000;

export type ChatKind = SyncedConversation['kind'];
/** `ref` is an opaque, stable per-conversation handle (a digest of the conversation id), safe to give the renderer. */
export type ChatRow = Readonly<{ ref: string; title: string; kind: ChatKind; pinned: boolean; lastActivityAt: number | null;
  unreadCount: number; mentioned: boolean; draft: string }>;
/** `ref` is an opaque per-launch contact handle (see above), safe to give the renderer. */
export type PickerContact = Readonly<{ ref: string; name: string }>;
export type Activity = Readonly<{ at: number; unreadCount: number; mentioned: boolean }>;
/**
 * MSGR-13.4-DESKTOP: one listed row with the identity a chat folder names it by (a direct chat's peer aci, a group chat's
 * groupId; both null for Note to Self, which chat-folders.ts names by this account's own aci). MAIN PROCESS ONLY: the folder
 * service resolves the renderer's opaque row ref to these here, and no boundary ever returns them.
 */
export type ChatMember = Readonly<{ row: ChatRow; aci: string | null; groupId: string | null;
  /** MSGR-14.1-DESKTOP: the conversation id the message path writes history, activity and drafts under (main process only). */
  id: string; timerSeconds: number }>;
/**
 * MSGR-13.6-DESKTOP: one listed message request, newest first. `ref` is the same opaque row ref the chat row gets once
 * accepted; `aci` is the peer a DIRECT request is accepted for (null for a group request, which this ticket lists but cannot
 * accept). MAIN PROCESS ONLY: chat-requests.ts resolves the renderer's ref to the peer here; no boundary returns the aci.
 */
export type RequestMember = Readonly<{ ref: string; title: string; kind: ChatKind; aci: string | null }>;
export interface ChatsStore { get(namespace: Namespace, id: string): unknown; put(namespace: Namespace, id: string, value: unknown): Promise<void> }
export interface ChatsPorts {
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
  /** This computer is linked (msgr-linked-device-context-v1 ready-for-initial-sync). */
  linked(): boolean;
  /** outbox.ts drafts (msgr-drafts/1). */
  drafts(): readonly Draft[];
  now(): number;
}
export interface Chats {
  linked(): boolean;
  /** Accepted conversations (plus local starts), pinned first then newest; [] when unlinked or unreadable. */
  rows(): readonly ChatRow[];
  /** The rows (same order) with their folder identity (MSGR-13.4-DESKTOP; main process only); [] when unlinked or unreadable. */
  members(): readonly ChatMember[];
  /** How many message requests pending() lists (never among the rows). */
  requests(): number;
  /** MSGR-13.6-DESKTOP: the message requests (pending, not blocked, not accepted), newest first; [] when unlinked or unreadable. */
  pending(): readonly RequestMember[];
  /** The New message picker's contacts, display name and opaque ref only, sorted by name. */
  contacts(): readonly PickerContact[];
  /** linked + rows + requests + contacts from ONE read of the store (what a status poll needs). */
  overview(): Readonly<{ linked: boolean; rows: readonly ChatRow[]; requests: number; contacts: readonly PickerContact[] }>;
  /** Opens the conversation of the contact currently offered under `contactRef`: the existing thread or exactly one new
   * one; its row ref, or null (unknown ref, contact no longer offered, unreadable state). */
  start(contactRef: string): Promise<string | null>;
  /** The typed production writer of a conversation's local activity (a later time never moves back). */
  recordConversationActivity(conversationId: string, activity: Activity): Promise<void>;
  /** MSGR-14.1-DESKTOP: one conversation's recorded activity (what a received message adds its unread count to), or null. */
  activity(conversationId: string): Activity | null;
  /** Resolves when every queued write has finished. */
  settled(): Promise<void>;
}

type ActivityEntry = { conversationId: string; lastActivityAt: number; unreadCount: number; mentioned: boolean };
type Started = { id: string; recipientAci: string; startedAt: number };
type Contact = { aci: string; ref: string; name: string };
type View = { store: ChatsStore; applied: AppliedState | null; activity: ActivityEntry[]; started: Started[]; accepted: ReadonlySet<string> };
type Conversation = AppliedState['conversations'][number];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const conversationId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const unreadable = () => new Error('chat state unreadable');
const validActivity = (v: unknown): v is ActivityEntry => isObject(v) && keysAre(v, ['conversationId', 'lastActivityAt', 'unreadCount', 'mentioned'])
  && conversationId(v.conversationId) && time(v.lastActivityAt) && time(v.unreadCount) && v.unreadCount <= maxUnread && typeof v.mentioned === 'boolean';
const validStarted = (v: unknown): v is Started => isObject(v) && keysAre(v, ['id', 'recipientAci', 'startedAt'])
  && conversationId(v.id) && isLowerUuid(v.recipientAci) && time(v.startedAt);
/** missing -> []; off-schema -> throws (fail closed, never overwritten). */
function readList<T>(store: ChatsStore, id: string, format: string, field: string, valid: (v: unknown) => boolean, max: number): T[] {
  const v = store.get(chatsNamespace, id);
  if (v === undefined) return [];
  if (!isObject(v) || !keysAre(v, ['format', field]) || v.format !== format || !Array.isArray(v[field]) || (v[field] as unknown[]).length > max
    || !(v[field] as unknown[]).every(valid)) throw unreadable();
  return v[field] as T[];
}
/** The renderer's opaque row handle: never the conversation id itself (an id may embed anything the phone chose). */
export const chatRef = (id: string) => createHash('sha256').update(`msgr-chat-ref/1\0${id}`, 'utf8').digest('hex').slice(0, 32);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

export function createChats(ports: ChatsPorts): Chats {
  let queue: Promise<unknown> = Promise.resolve();
  /** The per-launch contact-ref key: in memory only, never stored, logged or sent. */
  const refKey = randomBytes(32);
  const contactRef = (aci: string) => createHmac('sha256', refKey).update(`msgr-contact-ref/1\0${aci}`, 'utf8').digest('hex').slice(0, 32);
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** Throws on an off-schema record; null when unlinked or the store is closed. */
  const view = (): View | null => {
    const store = ports.linked() ? ports.store() : null;
    if (!store) return null;
    return { store, applied: readApplied(store), activity: readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords),
      started: readList<Started>(store, startedRecordId, startedFormat, 'started', validStarted, maxStartedConversations), accepted: acceptedPeers(store) };
  };
  /** Accepted on the phone (synced) or by this account's acceptSync (MSGR-13.6-DESKTOP). */
  const accepted = (v: View, c: Conversation) => c.requestState === 'accepted'
    || (c.kind === 'direct' && c.recipientAci !== undefined && v.accepted.has(c.recipientAci));
  const isRequest = (v: View, c: Conversation) => c.requestState === 'pending' && !c.blocked && !accepted(v, c);
  const safe = <T>(read: (v: View) => T, none: T): T => { try { const v = view(); return v ? read(v) : none; } catch { return none; } };
  const drafts = (): readonly Draft[] => { try { return ports.drafts(); } catch { return []; } };
  /** Acis that already have a phone-synced direct conversation (any state): a local start for one is superseded. */
  const directAcis = (v: View) => new Set((v.applied?.conversations ?? []).flatMap((c) => (c.kind === 'direct' && c.recipientAci ? [c.recipientAci] : [])));
  function membersOf(v: View): ChatMember[] {
    const activity = new Map(v.activity.map((a) => [a.conversationId, a])), draftText = new Map(drafts().map((d) => [d.conversationId, d.text]));
    // One aci -> username map per build, so titling the local starts is linear, not started x contacts.
    const username = new Map((v.applied?.contacts ?? []).map((c) => [c.aci, c.username ?? '']));
    const synced = (v.applied?.conversations ?? []).filter((c) => accepted(v, c))
      .map((c) => ({ id: c.id, title: c.title ?? '', kind: c.kind, pinned: c.pinned, since: null as number | null,
        aci: c.recipientAci ?? null, groupId: c.groupId ?? null, timerSeconds: c.timerSeconds }));
    const taken = directAcis(v);
    const local = v.started.filter((s) => !taken.has(s.recipientAci))
      .map((s) => ({ id: s.id, title: username.get(s.recipientAci) ?? '', kind: 'direct' as ChatKind, pinned: false, since: s.startedAt as number | null,
        aci: s.recipientAci as string | null, groupId: null as string | null, timerSeconds: v.applied?.settings.defaultTimerSeconds ?? 0 }));
    const rows = [...synced, ...local].map((c) => {
      const a = activity.get(c.id);
      return { id: c.id, timerSeconds: c.timerSeconds, aci: c.kind === 'direct' ? c.aci : null, groupId: c.kind === 'group' ? c.groupId : null,
        row: Object.freeze({ ref: chatRef(c.id), title: c.title, kind: c.kind, pinned: c.pinned,
          lastActivityAt: a ? Math.max(a.lastActivityAt, c.since ?? 0) : c.since, unreadCount: a?.unreadCount ?? 0, mentioned: a?.mentioned ?? false,
          draft: draftText.get(c.id) ?? '' }) };
    });
    // Pinned first; then newest (never-active last); then the conversation id, so equal times never reorder by arrival.
    rows.sort((x, y) => (x.row.pinned !== y.row.pinned ? (x.row.pinned ? -1 : 1)
      : (y.row.lastActivityAt ?? -1) - (x.row.lastActivityAt ?? -1) || byText(x.id, y.id)));
    return rows.map((r) => Object.freeze({ row: r.row, aci: r.aci, groupId: r.groupId, id: r.id, timerSeconds: r.timerSeconds }));
  }
  const rowsOf = (v: View): ChatRow[] => membersOf(v).map((m) => m.row);
  function contactsOf(v: View): Contact[] {
    const conversations = v.applied?.conversations ?? [];
    const excluded = new Set(conversations.filter((c) => c.kind === 'direct' && c.recipientAci && (c.blocked || !accepted(v, c))).map((c) => c.recipientAci));
    const titled = new Map(conversations.filter((c) => c.kind === 'direct' && c.recipientAci && c.title).map((c) => [c.recipientAci, c.title as string]));
    return (v.applied?.contacts ?? []).filter((c) => !excluded.has(c.aci)).map((c) => ({ aci: c.aci, ref: contactRef(c.aci), name: titled.get(c.aci) ?? c.username ?? '' }))
      .sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()) || byText(a.aci, b.aci));
  }
  function pendingOf(v: View): RequestMember[] {
    const activity = new Map(v.activity.map((a) => [a.conversationId, a.lastActivityAt]));
    return (v.applied?.conversations ?? []).filter((c) => isRequest(v, c))
      .sort((x, y) => (activity.get(y.id) ?? -1) - (activity.get(x.id) ?? -1) || byText(x.id, y.id))
      .map((c) => Object.freeze({ ref: chatRef(c.id), title: c.title ?? '', kind: c.kind, aci: c.kind === 'direct' ? c.recipientAci ?? null : null }));
  }
  const requestsOf = (v: View) => (v.applied?.conversations ?? []).filter((c) => isRequest(v, c)).length;
  const namesOf = (v: View) => contactsOf(v).map((c) => Object.freeze({ ref: c.ref, name: c.name }));
  return Object.freeze({
    linked: () => ports.linked(),
    rows: () => Object.freeze(safe(rowsOf, [])),
    members: () => Object.freeze(safe(membersOf, [])),
    requests: () => safe(requestsOf, 0),
    pending: () => Object.freeze(safe(pendingOf, [])),
    contacts: () => Object.freeze(safe(namesOf, [])),
    overview: () => {
      const linked = ports.linked();
      const seen = linked ? safe<{ rows: ChatRow[]; requests: number; contacts: PickerContact[] } | null>(
        (v) => ({ rows: rowsOf(v), requests: requestsOf(v), contacts: namesOf(v) }), null) : null;
      return Object.freeze({ linked, rows: Object.freeze(seen?.rows ?? []), requests: seen?.requests ?? 0, contacts: Object.freeze(seen?.contacts ?? []) });
    },
    start: (pick: string) => serial(async () => {
      if (!isRef(pick)) return null;
      let v: View | null;
      try { v = view(); } catch { return null; }
      if (!v) return null;
      // Resolved against the contacts offered NOW: a contact that is gone, pending or blocked starts nothing.
      const contact = contactsOf(v).find((c) => c.ref === pick);
      if (!contact) return null;
      const existing = v.applied?.conversations.find((c) => c.kind === 'direct' && c.recipientAci === contact.aci && accepted(v, c));
      if (existing) return chatRef(existing.id);
      const known = v.started.find((s) => s.recipientAci === contact.aci);
      if (known) return chatRef(known.id);
      if (v.started.length >= maxStartedConversations) return null;
      const started: Started = { id: `desktop-${randomUUID()}`, recipientAci: contact.aci, startedAt: ports.now() };
      await v.store.put(chatsNamespace, startedRecordId, { format: startedFormat, started: [...v.started, started] });
      return chatRef(started.id);
    }),
    recordConversationActivity: (id: string, activity: Activity) => serial(async () => {
      const at: unknown = activity?.at, unread: unknown = activity?.unreadCount, mentioned: unknown = activity?.mentioned;
      if (!conversationId(id) || !time(at) || !time(unread) || unread > maxUnread || typeof mentioned !== 'boolean') throw new Error('activity refused');
      const store = ports.store();
      if (!store) throw new Error('device store closed');
      const list = readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords);
      const previous = list.find((a) => a.conversationId === id);
      const next: ActivityEntry = { conversationId: id, lastActivityAt: Math.max(at, previous?.lastActivityAt ?? 0), unreadCount: unread, mentioned };
      const rest = list.filter((a) => a.conversationId !== id);
      if (!previous && rest.length >= maxActivityRecords) throw new Error('activity refused');
      await store.put(chatsNamespace, activityRecordId, { format: activityFormat, activity: [...rest, next] });
    }),
    activity: (id: string) => safe((v) => {
      const a = v.activity.find((x) => x.conversationId === id);
      return a ? Object.freeze({ at: a.lastActivityAt, unreadCount: a.unreadCount, mentioned: a.mentioned }) : null;
    }, null),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
