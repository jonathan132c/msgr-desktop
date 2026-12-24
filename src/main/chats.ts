import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { acceptKey, chatAccountState, readAccountState } from './account-sync-reducers.js';
import { blockDecides } from './messages-policy.js';
import type { RecordingStep, RecordingBatch } from './recording-publication.js';
import type { Namespace } from './device-store.js';
import type { Draft } from './outbox.js';
import { privacyOver } from './privacy-state.js';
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
 * nobody: the request stays a request (nothing is sent for one). MSGR-15.8-DESKTOP: a request whose peer the converged
 * account state blocks (block:<aci> '1': a Report here, or a blockSync from another device) is a request no more, in neither
 * list, even while a later phone snapshot still says unblocked; a newer unblock (block:<aci> '0') lists it again, even while a
 * later snapshot still says blocked (MSGR-15.7-DESKTOP: where a block:<aci> key exists it decides, messages-policy.ts blockDecides).
 * MSGR-13.7-DESKTOP: a row's `pinned` is the converged account-state chat pin (account-sync-reducers.ts conversationPins: the
 * local or synced convPinSync, last writer wins) when one exists for its identity, in BOTH directions (so unpinning a chat the
 * phone pinned holds against every later snapshot), else the snapshot's own `pinned` (false for a local start). Delete (this
 * device only) is removeLocal(): ONE local tombstone, session/chat-removed msgr-chat-removed/1 {format, removed: [{conversationId,
 * removedAt}]}, hides the conversation from the rows (and every reader of members()/pending()) until it has activity NEWER than
 * the removal (a new message), so a later phone snapshot still listing it cannot bring it back; its activity entry goes in the
 * same write. New message for that contact (start) shows it again by dropping its tombstone. Nothing here is ever synced.
 * MSGR-11.235-DESKTOP (review nits 1 and 2): THE listing rule (listedOf) is shared by members() and listedChat(ref), the main-process
 * lookup a group roster needs: ONE view, no row built, titled, sorted or drafted, and the names of that SAME read. memberNames() builds
 * its first-direct-chat and first-contact maps once per call (find()'s first-one-wins), so it is linear however many acis are asked.
 */
export const chatsNamespace = 'session';
export const activityRecordId = 'chat-activity', activityFormat = 'msgr-chat-activity/1';
export const startedRecordId = 'chat-started', startedFormat = 'msgr-chat-started/1';
export const removedRecordId = 'chat-removed', removedFormat = 'msgr-chat-removed/1';
/** Bounds on the local records (a relay or a bug cannot grow them without limit). */
export const maxActivityRecords = 5000, maxStartedConversations = 5000, maxUnread = 1_000_000, maxRemovedConversations = 5000;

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
 * MSGR-15.8-DESKTOP: `id` is the conversation id Report purges this computer's copy of the request's messages under.
 */
export type RequestMember = Readonly<{ ref: string; title: string; kind: ChatKind; aci: string | null; id: string }>;
/**
 * MSGR-11.235-DESKTOP: what a group roster needs of ONE listed chat, all from the same read of the chat state: its kind, its groupId
 * (null unless a group), the stored group of that read (null when the state holds none) and names() = memberNames over that read.
 * MAIN PROCESS ONLY: groups-members.ts resolves the renderer's opaque row ref to it; no boundary returns it.
 */
export type ListedChat = Readonly<{ kind: ChatKind; groupId: string | null; group: AppliedState['groups'][number] | null;
  /** MSGR-33.11-DESKTOP: a direct chat's peer aci (null otherwise), so the screenshot lock reads one chat without a row build. */
  aci: string | null;
  names(acis: readonly string[]): ReadonlyMap<string, string> }>;
export interface ChatsStore { get(namespace: Namespace, id: string): unknown; put(namespace: Namespace, id: string, value: unknown, batch?: RecordingBatch): Promise<void> }
import { displayedName, phoneLabels } from './profile.js';

export interface ChatsPorts {
  profileName?(aci: string): string | undefined;
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
  /** This computer is linked (msgr-linked-device-context-v1 ready-for-initial-sync). */
  linked(): boolean;
  /** outbox.ts drafts (msgr-drafts/1). */
  drafts(): readonly Draft[];
  now(): number;
  /**
   * MSGR-16.8-DESKTOP (main process only; carries nothing): called after every successful write of the activity record (an incoming
   * message, a read, an expiry, a delete, Delete for this device, a forgotten group), so the unread badge follows the synchronized state.
   * A throw is swallowed: a badge never fails a write.
   */
  changed?(): void;
}
export interface Chats {
  linked(): boolean;
  /** Accepted conversations (plus local starts), pinned first then newest; [] when unlinked or unreadable. */
  rows(): readonly ChatRow[];
  /** The rows (same order) with their folder identity (MSGR-13.4-DESKTOP; main process only); [] when unlinked or unreadable. */
  members(): readonly ChatMember[];
  directIds(peer: string): readonly string[];
  /** Current typing switch, listed direct peer and the shared block rule (blockDecides), without deriving rows; main process only, fail closed. */
  typingMayLeave(peerAci: string): boolean;
  /** MSGR-11.213-DESKTOP: the peers of `peerAcis` typingMayLeave admits, over ONE fresh read for all of them (main process only, fail closed). */
  typingMayShow(peerAcis: readonly string[]): ReadonlySet<string>;
  /**
   * MSGR-22.3-DESKTOP (main process only, fail closed, one fresh read per call): the effective Typing indicators switch on and
   * the synced group `groupId` listed as an accepted, unblocked, visible group chat (typingMayLeave's reads and hidden rule).
   * messages.ts re-checks it on the lane before a group typing seal and its 409/410 re-send (with this account's own active
   * membership, messages-group.ts sendableGroup); typingMayShowGroups() is its chat-list form over ONE read.
   */
  typingMayLeaveGroup(groupId: string): boolean;
  typingMayShowGroups(groupIds: readonly string[]): ReadonlySet<string>;
  /**
   * MSGR-22.3-DESKTOP (main process only): each aci's name the way the group surfaces name a member (quotes.ts's rule): its
   * synced direct chat's title, else the synced contact's username; absent when neither is known (the caller says "Someone").
   */
  memberNames(acis: readonly string[]): ReadonlyMap<string, string>;
  /**
   * MSGR-11.235-DESKTOP (main process only, fail closed): the chat members() lists under the opaque row `ref`, from ONE read of the
   * chat state and members()'s listing rule without its work (no row built, sorted or titled, no drafts read); null when no listed
   * chat has that ref or the state is unreadable. groups-members.ts reads a group's roster and its names through it.
   */
  listedChat(ref: string): ListedChat | null;
  /**
   * MSGR-11.283-DESKTOP nit 2 (main process only, fail closed; the MSGR-11.235 listedChat precedent): exactly the ChatMember
   * `members().find((m) => m.row.ref === ref)` finds, built from ONE read with the one row's own title and draft (no other row
   * titled, nothing sorted); null when unlinked, unreadable, unlisted or malformed. call-ring.ts names a ringing chat through it.
   */
  listedMember(ref: string): ChatMember | null;
  /** How many message requests pending() lists (never among the rows). */
  requests(): number;
  /** MSGR-13.6-DESKTOP: the message requests (pending, not blocked, not accepted), newest first; [] when unlinked or unreadable. */
  pending(): readonly RequestMember[];
  /** The New message picker's contacts, display name and opaque ref only, sorted by name. */
  contacts(): readonly PickerContact[];
  /** MSGR-15.3-DESKTOP (main process only): the acis of the contacts offered NOW under `refs`, in order; null when any is not offered. */
  offeredAcis(refs: readonly string[]): readonly string[] | null;
  /** linked + rows + requests + contacts from ONE read of the store (what a status poll needs); MSGR-11.213-DESKTOP: also the
   * members() list the rows were built from (main process only), so the poll's typing read builds no second list.
   * MSGR-30.3-DESKTOP: also `contactAcis`, the picker contacts' acis (main process only; aligned with `contacts`, same read), so the
   * verified badge is asked once for rows and picker contacts. */
  overview(): Readonly<{ linked: boolean; rows: readonly ChatRow[]; members: readonly ChatMember[]; requests: number; contacts: readonly PickerContact[];
    contactAcis: readonly string[] }>;
  /** Opens the conversation of the contact currently offered under `contactRef`: the existing thread or exactly one new
   * one; its row ref, or null (unknown ref, contact no longer offered, unreadable state). */
  start(contactRef: string): Promise<string | null>;
  /** The typed production writer of a conversation's local activity (a later time never moves back). */
  recordConversationActivity(conversationId: string, activity: Activity, commit?: RecordingStep): Promise<void>;
  /** MSGR-14.1-DESKTOP: one conversation's recorded activity (what a received message adds its unread count to), or null. */
  activity(conversationId: string): Activity | null;
  /**
   * MSGR-13.7-DESKTOP: Delete (this device only): the local tombstone of `conversationId` at now (hidden until newer activity) and
   * its activity entry dropped, in one write. Throws on an off-schema record (never overwritten) or a closed store.
   */
  removeLocal(conversationId: string, through?: number): Promise<void>;
  /**
   * MSGR-33.14-DESKTOP (group-wipe.ts): a wiped group's conversation leaves no trace here: its activity, chat-removed and chat-started
   * entries are dropped (each only when present, so a re-run writes nothing) and NO tombstone is written. Throws on an off-schema record
   * (never overwritten) or a closed store.
   */
  forget(conversationId: string): Promise<void>;
  /** Resolves when every queued write has finished. */
  settled(): Promise<void>;
}

type ActivityEntry = { conversationId: string; lastActivityAt: number; unreadCount: number; mentioned: boolean };
type Started = { id: string; recipientAci: string; startedAt: number; timerSeconds?: number };
type Contact = { aci: string; ref: string; name: string };
type Removed = { conversationId: string; removedAt: number };
/** One conversation the list shows (listedOf): the identity and ordering inputs of a row, before any title, draft or sort. */
type Listed = { id: string; title: string; kind: ChatKind; pinned: boolean; since: number | null; aci: string | null; groupId: string | null; timerSeconds: number };
type View = { store: ChatsStore; applied: AppliedState | null; activity: ActivityEntry[]; started: Started[]; accepted: ReadonlySet<string>;
  pins: ReadonlyMap<string, boolean>; removed: Removed[]; timers: ReadonlyMap<string, number>; blocks: ReadonlyMap<string, boolean>;
  /** MSGR-18.6-DESKTOP: the converged private nicknames (peer aci -> nickname), over every name this module gives a person. */ nicknames: ReadonlyMap<string, string> };
type Conversation = AppliedState['conversations'][number];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const conversationId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const unreadable = () => new Error('chat state unreadable');
const validActivity = (v: unknown): v is ActivityEntry => isObject(v) && keysAre(v, ['conversationId', 'lastActivityAt', 'unreadCount', 'mentioned'])
  && conversationId(v.conversationId) && time(v.lastActivityAt) && time(v.unreadCount) && v.unreadCount <= maxUnread && typeof v.mentioned === 'boolean';
// MSGR-14.9-DESKTOP: a start recorded since then also carries the default timer it inherited (an earlier record stays readable).
const validStarted = (v: unknown): v is Started => isObject(v) && (keysAre(v, ['id', 'recipientAci', 'startedAt']) || (keysAre(v, ['id', 'recipientAci', 'startedAt', 'timerSeconds'])
  && time(v.timerSeconds))) && conversationId(v.id) && isLowerUuid(v.recipientAci) && time(v.startedAt);
const validRemoved = (v: unknown): v is Removed => isObject(v) && keysAre(v, ['conversationId', 'removedAt']) && conversationId(v.conversationId) && time(v.removedAt);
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
  // MSGR-11.292-DESKTOP nit 1: a write marks `changed` only when it can move the unread total, and the signal fires once per queue DRAIN
  // (search.ts's MSGR-11.186 shape): in the finally of the job still at the tail, so a burst costs the badge one rebuild, and a failed last
  // job still delivers an earlier job's mark.
  let marked = false;
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(async () => { try { return await work(); } finally { if (queue === tail && marked) { marked = false; changed(); } } });
    const tail = next.catch(() => undefined); queue = tail; return next;
  };
  const changed = (): void => { try { ports.changed?.(); } catch { /* a badge never fails a write */ } };
  /** Throws on an off-schema record; null when unlinked or the store is closed. */
  const view = (): View | null => {
    const store = ports.linked() ? ports.store() : null;
    if (!store) return null;
    // ONE account-state read (MSGR-11.99-DESKTOP) for the accepts, chat pins, timers and block keys.
    const { accepted, pins, timers, blocks, nicknames } = chatAccountState(store);
    return { store, applied: readApplied(store), activity: readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords),
      started: readList<Started>(store, startedRecordId, startedFormat, 'started', validStarted, maxStartedConversations), accepted,
      pins, removed: readList<Removed>(store, removedRecordId, removedFormat, 'removed', validRemoved, maxRemovedConversations),
      timers, blocks, nicknames };
  };
  /** MSGR-18.6-DESKTOP: a person's name by profile.ts displayedName (nickname first), or, with no profile resolver, nickname || `plain`. */
  const nameOf = (v: Pick<View, 'nicknames'>, aci: string | null | undefined, username: string | undefined, contact: string | undefined, plain: string) => {
    const nickname = aci ? v.nicknames.get(aci) : undefined;
    return ports.profileName && aci ? displayedName(nickname, ports.profileName(aci), username, contact) : nickname || plain;
  };
  /** MSGR-13.7-DESKTOP: removed here and nothing newer happened in it since (a new message shows it again). */
  const hiddenIn = (v: Pick<View, 'removed'>) => {
    const at = new Map(v.removed.map((r) => [r.conversationId, r.removedAt]));
    return (id: string, lastActivityAt: number | null) => { const removedAt = at.get(id); return removedAt !== undefined && (lastActivityAt ?? -1) <= removedAt; };
  };
  /** MSGR-13.7-DESKTOP: the converged chat pin (both directions) over the snapshot's own flag. */
  const pinnedIn = (v: View, kind: ChatKind, aci: string | null, groupId: string | null, fallback: boolean) => {
    const key = kind === 'direct' ? `direct:${aci}` : kind === 'group' ? `group:${groupId}` : 'noteToSelf:';
    return v.pins.get(key) ?? fallback;
  };
  /** Accepted on the phone (synced) or by this account's acceptSync (MSGR-13.6-DESKTOP). */
  const accepted = (v: Pick<View, 'accepted'>, c: Conversation) => c.requestState === 'accepted'
    || (c.kind === 'direct' && c.recipientAci !== undefined && v.accepted.has(c.recipientAci));
  /**
   * MSGR-15.8-DESKTOP / MSGR-15.7-DESKTOP: blocked by THE block rule (messages-policy.ts blockDecides): the converged block:<aci>
   * key decides whenever one exists (a Report or Block holds against a stale snapshot, and so does a newer Unblock), else the
   * synced row's flag.
   */
  const blockedIn = (v: View, c: Conversation) => (c.kind === 'direct' && c.recipientAci !== undefined && v.blocks.has(c.recipientAci)
    ? v.blocks.get(c.recipientAci) === true : c.blocked);
  const isRequest = (v: View, c: Conversation) => c.requestState === 'pending' && !blockedIn(v, c) && !accepted(v, c);
  const safe = <T>(read: (v: View) => T, none: T): T => { try { const v = view(); return v ? read(v) : none; } catch { return none; } };
  const drafts = (): readonly Draft[] => { try { return ports.drafts(); } catch { return []; } };
  /** Acis that already have a phone-synced direct conversation (any state): a local start for one is superseded. */
  const directAcis = (v: View) => new Set((v.applied?.conversations ?? []).flatMap((c) => (c.kind === 'direct' && c.recipientAci ? [c.recipientAci] : [])));
  const lastActivity = (a: ActivityEntry | undefined, since: number | null) => a ? Math.max(a.lastActivityAt, since ?? 0) : since;
  /**
   * MSGR-11.104-DESKTOP: fresh on every seal/retry, never cached. Validate each eligibility record once, sharing the list's
   * acceptance, activity and removal rules without drafts, row projections or sorting. Full snapshot validation still scans.
   * MSGR-11.213-DESKTOP nit 1: the reads are typingReads() (one fresh read per CALL, null = nobody may show typing) and the
   * per-peer rule typingAdmits(), so typingMayShow() checks a whole chat list's typing peers over ONE read while
   * typingMayLeave() keeps its own fresh read per seal.
   */
  const typingReads = () => {
    const store = ports.linked() ? ports.store() : null;
    if (!store) return null;
    const applied = readApplied(store);
    if (!applied) return null;
    const versions = readAccountState(store).versions;
    // MSGR-16.1-DESKTOP: the EFFECTIVE switch (privacy-state.ts: converged privacySync over the snapshot, a pending restrictive
    // change or an unapplied retry fails closed), never the snapshot alone; over the two records already read here.
    if (privacyOver(store, applied, versions)?.typingIndicators !== true) return null;
    const activity = new Map(readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords)
      .map((a) => [a.conversationId, a]));
    const started = readList<Started>(store, startedRecordId, startedFormat, 'started', validStarted, maxStartedConversations);
    const removed = readList<Removed>(store, removedRecordId, removedFormat, 'removed', validRemoved, maxRemovedConversations);
    return { applied, versions, activity, started, hidden: hiddenIn({ removed }) };
  };
  const typingAdmits = (r: NonNullable<ReturnType<typeof typingReads>>, aci: string): boolean => {
    if (!isLowerUuid(aci)) return false;
    const direct = r.applied.conversations.filter((c) => c.kind === 'direct' && c.recipientAci === aci);
    // THE shared block rule: an existing block:<aci> key decides, so a newer Unblock wins over a stale snapshot flag.
    if (blockDecides(r.versions, r.applied.conversations, aci)) return false;
    const accepts = { accepted: new Set(r.versions[acceptKey(aci)] !== undefined ? [aci] : []) };
    const visible = (id: string, since: number | null) => !r.hidden(id, lastActivity(r.activity.get(id), since));
    // ANY synced direct conversation supersedes a local start, including a pending or removed one.
    return direct.length > 0 ? direct.some((c) => accepted(accepts, c) && visible(c.id, null))
      : r.started.some((s) => s.recipientAci === aci && visible(s.id, s.startedAt));
  };
  const typingMayLeave = (aci: string): boolean => {
    try {
      if (!isLowerUuid(aci)) return false;
      const r = typingReads();
      return r !== null && typingAdmits(r, aci);
    } catch { return false; }
  };
  const typingMayShow = (acis: readonly string[]): ReadonlySet<string> => {
    const shown = new Set<string>();
    try {
      const r = typingReads();
      if (r !== null) for (const aci of acis) { try { if (typingAdmits(r, aci)) shown.add(aci); } catch { /* fail closed: this peer not shown */ } }
    } catch { /* fail closed: nobody shown */ }
    return shown;
  };
  /** MSGR-22.3-DESKTOP: a group chat may carry typing: listed (accepted on the phone), not blocked, not removed here. */
  const typingGroupAdmits = (r: NonNullable<ReturnType<typeof typingReads>>, groupId: string): boolean => r.applied.conversations
    .some((c) => c.kind === 'group' && c.groupId === groupId && c.requestState === 'accepted' && !c.blocked && !r.hidden(c.id, lastActivity(r.activity.get(c.id), null)));
  const typingMayShowGroups = (groupIds: readonly string[]): ReadonlySet<string> => {
    const shown = new Set<string>();
    try {
      const r = typingReads();
      if (r !== null) for (const id of groupIds) { try { if (typeof id === 'string' && typingGroupAdmits(r, id)) shown.add(id); } catch { /* fail closed */ } }
    } catch { /* fail closed: no group shown */ }
    return shown;
  };
  /**
   * MSGR-11.235-DESKTOP nit 2: each aci's name as a chat row names the person (membersOf), over ONE already-read view. The first direct
   * chat and the first contact of an aci are collected once per call (a key is never overwritten: find()'s first-one-wins, a contact
   * with no username giving ''), so asking for N acis walks the state once, not N times.
   */
  const namesIn = (v: View, acis: readonly string[]): ReadonlyMap<string, string> => {
    const conversations = v.applied?.conversations ?? [], out = new Map<string, string>();
    const labels = ports.profileName ? phoneLabels(conversations) : null;
    const direct = new Map<string, Conversation>(), username = new Map<string, string>();
    for (const c of conversations) if (c.kind === 'direct' && c.recipientAci !== undefined && !direct.has(c.recipientAci)) direct.set(c.recipientAci, c);
    for (const c of v.applied?.contacts ?? []) if (!username.has(c.aci)) username.set(c.aci, c.username ?? '');
    for (const aci of acis) {
      if (out.has(aci) || !isLowerUuid(aci)) continue;
      const chat = direct.get(aci), user = username.get(aci) ?? '';
      // As a chat row names the person (membersOf): the profile name when known, then the synced title / username.
      const name = v.nicknames.get(aci) || (ports.profileName ? ports.profileName(aci) || user || chat?.title || labels?.get(aci) || '' : chat?.title || user);
      if (name) out.set(aci, name);
    }
    return out;
  };
  const memberNames = (acis: readonly string[]): ReadonlyMap<string, string> => safe((v) => namesIn(v, acis), new Map<string, string>());
  /**
   * MSGR-11.235-DESKTOP nit 1: THE listing rule, shared by membersOf (which builds the rows) and listedChat (one lookup): the accepted
   * synced conversations, then the local starts no synced direct chat supersedes, minus what Delete (this device only) hides on the
   * latest activity. Unsorted and untitled but for `startTitle(aci)`, the title a local start shows; no draft is read.
   */
  const listedOf = (v: View, activity: ReadonlyMap<string, ActivityEntry>, startTitle: (aci: string) => string): Listed[] => {
    const synced: Listed[] = (v.applied?.conversations ?? []).filter((c) => accepted(v, c))
      .map((c) => ({ id: c.id, title: c.title ?? '', kind: c.kind, pinned: c.pinned, since: null,
        aci: c.recipientAci ?? null, groupId: c.groupId ?? null,
        // MSGR-14.9-DESKTOP: a direct chat's converged timer (timer:<aci>, LWW) over the snapshot's, so an older snapshot cannot undo a change.
        timerSeconds: c.kind === 'direct' && c.recipientAci ? v.timers.get(c.recipientAci) ?? c.timerSeconds : c.timerSeconds }));
    const taken = directAcis(v);
    // MSGR-14.9-DESKTOP: a local start keeps the default it inherited when it was started (a later default change applies to NEW chats only).
    const local: Listed[] = v.started.filter((s) => !taken.has(s.recipientAci))
      .map((s) => ({ id: s.id, title: startTitle(s.recipientAci), kind: 'direct', pinned: false, since: s.startedAt,
        aci: s.recipientAci, groupId: null,
        timerSeconds: v.timers.get(s.recipientAci) ?? s.timerSeconds ?? v.applied?.settings.defaultTimerSeconds ?? 0 }));
    const hidden = hiddenIn(v);
    return [...synced, ...local].filter((c) => !hidden(c.id, lastActivity(activity.get(c.id), c.since)));
  };
  /**
   * MSGR-11.283-DESKTOP nit 2: THE row rule (title, pin, activity, draft) shared by membersOf (every listed chat) and listedMember
   * (one) over ONE view: byte-identical rows, the drafts read at most once per call (on first use).
   */
  const rowRule = (v: View) => {
    const activity = new Map(v.activity.map((a) => [a.conversationId, a]));
    let draftText: Map<string, string> | null = null;
    // One aci -> username map per build, so titling the local starts is linear, not started x contacts.
    const username = new Map((v.applied?.contacts ?? []).map((c) => [c.aci, c.username ?? '']));
    const labels = ports.profileName ? phoneLabels(v.applied?.conversations ?? []) : null;
    const listed = () => listedOf(v, activity, (aci) => username.get(aci) ?? '');
    const build = (c: Listed) => {
      const a = activity.get(c.id), aci = c.kind === 'direct' ? c.aci : null, groupId = c.kind === 'group' ? c.groupId : null;
      draftText ??= new Map(drafts().map((d) => [d.conversationId, d.text]));
      // Note to Self keeps its label (Desktop.dc.html); the profile fallback names people only.
      const title = c.kind === 'noteToSelf' ? c.title || 'Note to Self'
        : nameOf(v, aci, username.get(aci ?? ''), c.title || labels?.get(aci ?? ''), c.title);
      return { id: c.id, timerSeconds: c.timerSeconds, aci, groupId,
        row: Object.freeze({ ref: chatRef(c.id), title, kind: c.kind, pinned: pinnedIn(v, c.kind, aci, groupId, c.pinned),
          lastActivityAt: lastActivity(a, c.since), unreadCount: a?.unreadCount ?? 0, mentioned: a?.mentioned ?? false,
          draft: draftText.get(c.id) ?? '' }) };
    };
    return { listed, build };
  };
  const frozenMember = (r: ReturnType<ReturnType<typeof rowRule>['build']>): ChatMember => Object.freeze({ row: r.row, aci: r.aci, groupId: r.groupId, id: r.id, timerSeconds: r.timerSeconds });
  function membersOf(v: View): ChatMember[] {
    const { listed, build } = rowRule(v);
    const rows = listed().map(build);
    // Pinned first; then newest (never-active last); then the conversation id, so equal times never reorder by arrival.
    rows.sort((x, y) => (x.row.pinned !== y.row.pinned ? (x.row.pinned ? -1 : 1)
      : (y.row.lastActivityAt ?? -1) - (x.row.lastActivityAt ?? -1) || byText(x.id, y.id)));
    return rows.map(frozenMember);
  }
  const rowsOf = (v: View): ChatRow[] => membersOf(v).map((m) => m.row);
  function contactsOf(v: View): Contact[] {
    const conversations = v.applied?.conversations ?? [];
    const excluded = new Set(conversations.filter((c) => c.kind === 'direct' && c.recipientAci && (blockedIn(v, c) || !accepted(v, c))).map((c) => c.recipientAci));
    const titled = ports.profileName ? phoneLabels(conversations)
      : new Map(conversations.filter((c) => c.kind === 'direct' && c.recipientAci && c.title).map((c) => [c.recipientAci, c.title as string]));
    return (v.applied?.contacts ?? []).filter((c) => !excluded.has(c.aci)).map((c) => ({ aci: c.aci, ref: contactRef(c.aci),
      name: nameOf(v, c.aci, c.username, titled.get(c.aci), titled.get(c.aci) ?? c.username ?? '') }))
      .sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()) || byText(a.aci, b.aci));
  }
  /** The listed requests, unsorted and untitled (requestsOf only counts them). */
  function requestRowsOf(v: View) {
    const activity = new Map(v.activity.map((a) => [a.conversationId, a.lastActivityAt])), hidden = hiddenIn(v);
    return { activity, requests: (v.applied?.conversations ?? []).filter((c) => isRequest(v, c) && !hidden(c.id, activity.get(c.id) ?? null)) };
  }
  function pendingOf(v: View): RequestMember[] {
    const { activity, requests } = requestRowsOf(v);
    const labels = ports.profileName ? phoneLabels(v.applied?.conversations ?? []) : null;
    // MSGR-11.204-DESKTOP nit 4: one aci -> username map per call (first contact wins, as find() did), as membersOf builds.
    const username = new Map<string, string | undefined>();
    if (ports.profileName) for (const c of v.applied?.contacts ?? []) if (!username.has(c.aci)) username.set(c.aci, c.username);
    return requests.sort((x, y) => (activity.get(y.id) ?? -1) - (activity.get(x.id) ?? -1) || byText(x.id, y.id))
      .map((c) => Object.freeze({ ref: chatRef(c.id), title: nameOf(v, c.kind === 'direct' ? c.recipientAci : null, username.get(c.recipientAci ?? ''),
        c.title || labels?.get(c.recipientAci ?? ''), c.title ?? ''), kind: c.kind, aci: c.kind === 'direct' ? c.recipientAci ?? null : null, id: c.id }));
  }
  const requestsOf = (v: View) => requestRowsOf(v).requests.length;
  /** MSGR-13.7-DESKTOP: New message re-opens a chat removed here: its tombstone goes (one write), so the row shows again. */
  const reopen = async (v: View, id: string) => {
    if (!v.removed.some((r) => r.conversationId === id)) return;
    await v.store.put(chatsNamespace, removedRecordId, { format: removedFormat, removed: v.removed.filter((r) => r.conversationId !== id) });
  };
  const pickersOf = (cs: readonly Contact[]) => cs.map((c) => Object.freeze({ ref: c.ref, name: c.name }));
  const namesOf = (v: View) => pickersOf(contactsOf(v));
  return Object.freeze({
    linked: () => ports.linked(),
    rows: () => Object.freeze(safe(rowsOf, [])),
    members: () => Object.freeze(safe(membersOf, [])),
    directIds: (peer: string) => {
      const v = view();
      if (!v) return [];
      return [...new Set([...(v.applied?.conversations ?? []).filter((c) => c.kind === 'direct' && c.recipientAci === peer).map((c) => c.id),
        ...v.started.filter((c) => c.recipientAci === peer).map((c) => c.id)])];
    },
    typingMayLeave,
    typingMayShow,
    typingMayLeaveGroup: (groupId: string) => typingMayShowGroups([groupId]).has(groupId),
    typingMayShowGroups,
    memberNames,
    listedChat: (ref: string) => safe<ListedChat | null>((v) => {
      const c = listedOf(v, new Map(v.activity.map((a) => [a.conversationId, a])), () => '').find((x) => chatRef(x.id) === ref);
      if (!c) return null;
      const groupId = c.kind === 'group' ? c.groupId : null;
      return Object.freeze({ kind: c.kind, groupId, group: groupId ? v.applied?.groups.find((g) => g.groupId === groupId) ?? null : null, aci: c.kind === 'direct' ? c.aci : null,
        // The names of THIS read; never throws, as memberNames never does.
        names: (acis: readonly string[]) => { try { return namesIn(v, acis); } catch { return new Map<string, string>(); } } });
    }, null),
    listedMember: (ref: string) => safe<ChatMember | null>((v) => {
      const { listed, build } = rowRule(v), c = listed().find((x) => chatRef(x.id) === ref);
      return c ? frozenMember(build(c)) : null;
    }, null),
    requests: () => safe(requestsOf, 0),
    pending: () => Object.freeze(safe(pendingOf, [])),
    contacts: () => Object.freeze(safe(namesOf, [])),
    offeredAcis: (refs: readonly string[]) => safe((v) => {
      const offered = new Map(contactsOf(v).map((c) => [c.ref, c.aci]));
      const acis = refs.map((r) => (isRef(r) ? offered.get(r) : undefined));
      return acis.every((a): a is string => a !== undefined) ? Object.freeze(acis) : null;
    }, null),
    overview: () => {
      const linked = ports.linked();
      // MSGR-30.3-DESKTOP: contactAcis is the picker contacts' acis from the SAME contactsOf() read, aligned with `contacts`.
      const seen = linked ? safe<{ members: ChatMember[]; requests: number; contacts: PickerContact[]; acis: string[] } | null>(
        (v) => { const cs = contactsOf(v); return { members: membersOf(v), requests: requestsOf(v), contacts: pickersOf(cs), acis: cs.map((c) => c.aci) }; }, null) : null;
      const members = seen?.members ?? [];
      return Object.freeze({ linked, rows: Object.freeze(members.map((m) => m.row)), members: Object.freeze(members), requests: seen?.requests ?? 0,
        contacts: Object.freeze(seen?.contacts ?? []), contactAcis: Object.freeze(seen?.acis ?? []) });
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
      if (existing) { await reopen(v, existing.id); return chatRef(existing.id); }
      const known = v.started.find((s) => s.recipientAci === contact.aci);
      if (known) { await reopen(v, known.id); return chatRef(known.id); }
      if (v.started.length >= maxStartedConversations) return null;
      const started: Started = { id: `desktop-${randomUUID()}`, recipientAci: contact.aci, startedAt: ports.now(), timerSeconds: v.applied?.settings.defaultTimerSeconds ?? 0 };
      await v.store.put(chatsNamespace, startedRecordId, { format: startedFormat, started: [...v.started, started] });
      return chatRef(started.id);
    }),
    recordConversationActivity: (id: string, activity: Activity, commit?: RecordingStep) => serial(async () => {
      const at: unknown = activity?.at, unread: unknown = activity?.unreadCount, mentioned: unknown = activity?.mentioned;
      if (!conversationId(id) || !time(at) || !time(unread) || unread > maxUnread || typeof mentioned !== 'boolean') throw new Error('activity refused');
      const store = ports.store();
      if (!store) throw new Error('device store closed');
      const list = readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords);
      const previous = list.find((a) => a.conversationId === id);
      const next: ActivityEntry = { conversationId: id, lastActivityAt: Math.max(at, previous?.lastActivityAt ?? 0), unreadCount: unread, mentioned };
      const rest = list.filter((a) => a.conversationId !== id);
      if (!previous && rest.length >= maxActivityRecords) throw new Error('activity refused');
      await store.put(chatsNamespace, activityRecordId, { format: activityFormat, activity: [...rest, next] }, commit?.batch);
      if (commit) await commit.finish();
      // The listed total moves with the unread count, or when an unread chat's newer activity brings a removed chat back (removedFilter).
      if ((previous?.unreadCount ?? 0) !== unread || (unread > 0 && previous?.lastActivityAt !== next.lastActivityAt)) marked = true;
    }),
    // MSGR-14.9-DESKTOP: read from the open store whether or not the link already reports ready (the launch expiry sweep runs
    // before it does, and lowers the unread count of what expired); the writer below never needed the link either.
    activity: (id: string) => {
      try {
        const store = ports.store();
        const a = store ? readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords).find((x) => x.conversationId === id) : undefined;
        return a ? Object.freeze({ at: a.lastActivityAt, unreadCount: a.unreadCount, mentioned: a.mentioned }) : null;
      } catch { return null; }
    },
    removeLocal: (id: string, through?: number) => serial(async () => {
      if (!conversationId(id)) throw new Error('remove refused');
      const store = ports.store();
      if (!store) throw new Error('device store closed');
      const removed = readList<Removed>(store, removedRecordId, removedFormat, 'removed', validRemoved, maxRemovedConversations);
      const activity = readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords);
      // Bounded: past the cap the oldest tombstone goes (a chat removed that long ago is the one least likely to be re-sent).
      if (through !== undefined && activity.some((a) => a.conversationId === id && a.lastActivityAt > through)) return;
      const removedAt = Math.max(through ?? ports.now(), removed.find((r) => r.conversationId === id)?.removedAt ?? 0);
      const next = [...removed.filter((r) => r.conversationId !== id), { conversationId: id, removedAt }].slice(-maxRemovedConversations);
      // The tombstone lands first: an interrupted delete still hides the chat; the activity entry (unread, time) goes next.
      await store.put(chatsNamespace, removedRecordId, { format: removedFormat, removed: next });
      if (activity.some((a) => a.conversationId === id)) await store.put(chatsNamespace, activityRecordId, { format: activityFormat, activity: activity.filter((a) => a.conversationId !== id) });
      if (activity.some((a) => a.conversationId === id && a.unreadCount > 0)) marked = true;
    }),
    forget: (id: string) => serial(async () => {
      if (!conversationId(id)) throw new Error('forget refused');
      const store = ports.store();
      if (!store) throw new Error('device store closed');
      const activity = readList<ActivityEntry>(store, activityRecordId, activityFormat, 'activity', validActivity, maxActivityRecords);
      const removed = readList<Removed>(store, removedRecordId, removedFormat, 'removed', validRemoved, maxRemovedConversations);
      const started = readList<Started>(store, startedRecordId, startedFormat, 'started', validStarted, maxStartedConversations);
      if (activity.some((a) => a.conversationId === id)) await store.put(chatsNamespace, activityRecordId, { format: activityFormat, activity: activity.filter((a) => a.conversationId !== id) });
      if (removed.some((r) => r.conversationId === id)) await store.put(chatsNamespace, removedRecordId, { format: removedFormat, removed: removed.filter((r) => r.conversationId !== id) });
      if (started.some((s) => s.id === id)) await store.put(chatsNamespace, startedRecordId, { format: startedFormat, started: started.filter((s) => s.id !== id) });
      if (activity.some((a) => a.conversationId === id && a.unreadCount > 0)) marked = true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
