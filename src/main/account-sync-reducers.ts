import { directCutoff } from './conversation-cutoff.js';
import { canonicalJson } from './sync-codec.js';
import { backupStatusConsistent, familyOf, validNickname, syncedLinkIdPattern, syncedLinkKeyPattern, syncedUsernamePattern, type BackupPlan, type BackupState, type DraftScope, type Folder,
  type LinkedEvent, type LinkedFamily } from './account-sync-codec.js';
import type { MessageSearch } from './search.js';
import type { Chats } from './chats.js';
import { editInWindow } from './message-edit.js';
import { replayOwnReaction, validEmoji } from './reactions.js';
import { purgeDeleted } from './message-delete.js';
import { groupSentChange } from './group-sent-sync.js';
import { mutePrefix, muteKey, muteValue } from './chat-mute.js';
import { linkedStateRecordId, readApplied, syncNamespace, type AppliedState, type SyncStore } from './sync.js';

/**
 * The production reducer registry of msgr-linked-account-state-v1 (MSGR-12.11-DESKTOP), main process only: ONE reducer per
 * event family, applying the producer's ordering rules (MSGR-7.5-IOS docs/linked-account-state.md) to the encrypted store:
 *   - last-writer-wins per state key: reaction (per message, value the emoji, "" when removed), pin (per message, "1"/"0"),
 *     timer (per chat, decimal seconds), block (per peer, "1"/"0"), folders (the whole list, canonical JSON with members
 *     sorted), privacy (the whole set, canonical JSON), edit (per own message, the body): a change applies only when its
 *     timestamp is larger than the stored one, or equal and its value sorts later by UTF-8 bytes; an equal one is a no-op;
 *   - read / delivered state only moves forward (delivery < read) per message; MSGR-14.2-DESKTOP: a read of a peer's
 *     messages also clears that peer's listed direct chat's unread count (its time unchanged), and receipts.ts applies a
 *     peer's receipt about OUR messages through this same reducer (author = this account, no unread effect);
 *   - a delete removes once: the message's reaction / edit / pin / receipt state goes and nothing later re-adds it;
 *   - a sent-message copy already held at its timestamp is only recorded once.
 * The ordering state is ONE sealed record, profile/account-state msgr-account-state/1 {format, versions: {key: [timestamp,
 * value]}} (the closed msgr-linked-initial-state-v1 snapshot is never extended). Where the store already holds the state
 * the producer describes, the reducer also writes it there: a sent text copy into the on-device history (search.ts
 * recordMessageHistory) and the chat's activity (chats.ts recordConversationActivity), an account-scoped delete through
 * search.ts deleteMessage, a block / timer into the synced direct conversation's `blocked` / `timerSeconds`, privacy into the
 * synced settings (the existing AppliedState row shapes, one put). A change naming a chat or message this computer does not
 * hold is recorded without inventing state. Visible UI for these states belongs to the later feature tickets.
 * Side effects run before the ordering record is written, and every one is idempotent, so an interrupted apply re-runs
 * safely. Records are validated on each committed replacement and fail closed: an off-schema record refuses the apply and is never
 * overwritten. Nothing here logs.
 */
export const accountNamespace = syncNamespace;
export const accountStateRecordId = 'account-state', accountStateFormat = 'msgr-account-state/1';
/** How many state keys are kept; past it the oldest message-scoped keys go first (the account-wide keys always stay). */
export const maxVersions = 50_000;
export type Version = readonly [timestamp: number, value: string];
export type AccountState = Readonly<{ format: typeof accountStateFormat; versions: Readonly<Record<string, Version>> }>;
/** MSGR-14.6-DESKTOP: `editMessage` (when given) lets a synced edit replace the text shown. */
export type HistoryPort = Pick<MessageSearch, 'recordMessageHistory' | 'deleteMessage' | 'holders'> & Partial<Pick<MessageSearch, 'editMessage' | 'reactToMessage'>>;
/** MSGR-14.2-DESKTOP: `activity` (when given) lets a readSync clear the read chat's unread count without moving its time. */
export type ActivityPort = Pick<Chats, 'recordConversationActivity'> & Partial<Pick<Chats, 'activity'>>;
/** MSGR-14.1-DESKTOP: where a draftSync lands: the listed chat it names (chats.ts members(), local starts included) and outbox.ts drafts. */
export interface DraftPort {
  conversationFor(scope: DraftScope, target: string): string | null;
  saveDraft(conversationId: string, text: string, updatedAt: number): Promise<void>;
  /** MSGR-14.7-DESKTOP: every listed chat's conversation id (where a deleted message of this account may be). */
  listed?(): readonly string[];
}
export interface ReducerPorts {
  store: SyncStore;
  /** This account's aci: the author of every sent copy and edit. */
  ownAci: string;
  history: HistoryPort | null;
  activity: ActivityPort | null;
  drafts?: DraftPort | null;
}
/** What one reducer decides: keys to set or drop, plus the idempotent store write it implies (run before the record lands). */
export type Change = Readonly<{ set: Readonly<Record<string, Version>>; drop: readonly string[]; effect: ((ports: ReducerPorts) => Promise<void>) | null }>;
export type Reducer = (state: AccountState, event: LinkedEvent, ownAci: string) => Change | null;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const refused = () => new Error('account state refused');
const empty: AccountState = Object.freeze({ format: accountStateFormat, versions: Object.freeze({}) });
type AccountReader = Pick<SyncStore, 'get' | 'recordToken'>;
const snapshots = new WeakMap<AccountReader, { token: symbol; state: AccountState }>();
/** missing -> empty; off-schema -> throws (fail closed, never overwritten). */
export function readAccountState(store: AccountReader): AccountState {
  // The optional hook describes COMMITTED, readable state. Calling it even on a hit checks that the store is still open.
  let token: symbol | undefined;
  try { token = store.recordToken?.(accountNamespace, accountStateRecordId); } catch (error) { snapshots.delete(store); throw error; }
  const cached = snapshots.get(store);
  if (token !== undefined && cached?.token === token) return cached.state;
  snapshots.delete(store);
  const v = store.get(accountNamespace, accountStateRecordId);
  let state = empty;
  if (v !== undefined) {
    if (!isObject(v) || Object.keys(v).join() !== 'format,versions' || v.format !== accountStateFormat || !isObject(v.versions)) throw refused();
    const versions = Object.entries(v.versions);
    if (versions.length > maxVersions || !versions.every(([, x]) => Array.isArray(x) && x.length === 2 && count(x[0]) && typeof x[1] === 'string')) throw refused();
    // Own the snapshot even for readers whose get() returns a shared value; nobody can mutate a cached version tuple.
    const owned = Object.fromEntries(versions.map(([k, x]) => { const [at, value] = x as Version; return [k, Object.freeze([at, value] as const)]; }));
    state = Object.freeze({ format: accountStateFormat, versions: Object.freeze(owned) });
  }
  if (token !== undefined) snapshots.set(store, { token, state });
  return state;
}
/** Private selector caches; public Map/Set results are copies so callers cannot poison another reader's view. */
type Selectors = { accepted: Set<string>; blocked: Set<string>; blocks: Map<string, boolean>; pins: Map<string, boolean>; timers: Map<string, number>;
  /** MSGR-18.6-DESKTOP: the set nicknames (peer aci -> nickname; a removed one, '', is absent). */ nicknames: Map<string, string> };
const selectors = new WeakMap<AccountState, Selectors>();
function chatSelectors(store: AccountReader): Selectors {
  const state = readAccountState(store), cached = selectors.get(state);
  if (cached) return cached;
  const out: Selectors = { accepted: new Set(), blocked: new Set(), blocks: new Map(), pins: new Map(), timers: new Map(), nicknames: new Map() };
  let note: Version | null = null;
  for (const [k, x] of Object.entries(state.versions)) {
    if (k.startsWith('accept:')) out.accepted.add(k.slice(7));
    else if (k.startsWith('block:')) { out.blocks.set(k.slice(6), x[1] === '1'); if (x[1] === '1') out.blocked.add(k.slice(6)); }
    else if (k.startsWith('timer:') && /^\d{1,10}$/.test(x[1])) out.timers.set(k.slice(6), Number(x[1]));
    else if (k.startsWith(nicknamePrefix) && x[1] !== '' && validNickname(x[1])) out.nicknames.set(k.slice(nicknamePrefix.length), x[1]);
    else if (k.startsWith('chatpin:')) {
      const id = k.slice(8);
      out.pins.set(id, x[1] === '1');
      if (id.startsWith('noteToSelf:') && (note === null || supersedes(note, x))) note = x;
    }
  }
  if (note !== null) out.pins.set('noteToSelf:', note[1] === '1');
  selectors.set(state, out);
  return out;
}
/** Last-writer-wins: newer timestamp, or equal and the value sorts later by UTF-8 bytes. */
export function supersedes(stored: Version | undefined, next: Version): boolean {
  if (!stored) return true;
  return next[0] > stored[0] || (next[0] === stored[0] && Buffer.compare(Buffer.from(next[1], 'utf8'), Buffer.from(stored[1], 'utf8')) > 0);
}
export const messageKey = (authorAci: string, timestamp: number) => `${authorAci}:${timestamp}`;
const lww = (state: AccountState, key: string, next: Version, effect: Change['effect'] = null): Change | null =>
  (supersedes(state.versions[key], next) ? { set: { [key]: next }, drop: [], effect } : null);
const deleted = (state: AccountState, msg: string) => state.versions[`delete:${msg}`] !== undefined;
/** The canonical folder-list value: array order kept, members sorted. */
export const foldersValue = (folders: readonly Folder[]) => canonicalJson(folders.map((f) => ({ id: f.id, name: f.name,
  memberAcis: [...f.memberAcis].sort(), memberGroupIds: [...f.memberGroupIds].sort() })));
/** Forward-only receipt order (MSGR-14.2-DESKTOP reads it too): none 0 < delivery 1 < read 2. */
export const receiptRank = { delivery: 1, read: 2 } as const;
export const rankOf = (value: string | undefined): number => (value === 'delivery' || value === 'read' ? receiptRank[value] : 0);
/** The synced direct conversation with this peer, if the snapshot holds one. */
const directWith = (applied: AppliedState | null, aci: string) => applied?.conversations.find((c) => c.kind === 'direct' && c.recipientAci === aci) ?? null;
const appliedOrNull = (store: SyncStore) => { try { return readApplied(store); } catch { return null; } };
/** One put of the applied snapshot with `edit` applied, only when something changed (the row shapes never change). */
async function updateApplied(store: SyncStore, edit: (a: AppliedState) => AppliedState) {
  const applied = appliedOrNull(store);
  if (!applied) return;
  const next = edit(applied);
  if (JSON.stringify(next) !== JSON.stringify(applied)) await store.put(syncNamespace, linkedStateRecordId, next);
}
const conversationField = (aci: string, field: 'blocked' | 'timerSeconds' | 'requestState', value: boolean | number | 'accepted') => (ports: ReducerPorts) =>
  updateApplied(ports.store, (a) => ({ ...a, conversations: a.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === aci ? { ...c, [field]: value } : c)) }));
/**
 * MSGR-14.7-DESKTOP: the chats a deleted message <author>:<ts> can be in, most specific first. A 1:1 text this account sent (its
 * sent: key, written only by a 1:1 sentSync text) is in that ONE chat: Note to Self when sent to this account, else the direct
 * chat with that peer (synced, or listed: a locally started chat). Otherwise: the direct chat with the peer that wrote it, Note
 * to Self for this account's own, then every listed synced group, and for this account's own message (an attachment or group
 * message has no sent: key) every listed chat and synced direct chat. The deleteSync names no chat; purgeDeleted() purges the
 * candidate holding it only when exactly ONE does (MSGR-11.112-DESKTOP nit 2: an <author>:<ts> held in two chats is ambiguous,
 * and neither is touched), so each candidate costs a read-only scan of its history: the list is kept to where it can be.
 */
function deleteCandidates(ports: ReducerPorts, author: string, sentTo: string | null, own: string): string[] {
  const applied = appliedOrNull(ports.store), d = ports.drafts ?? null, peer = sentTo ?? (author === own ? null : author);
  const ids = sentTo === own ? [d?.conversationFor('noteToSelf', own) ?? null]
    : [peer === null ? null : directWith(applied, peer)?.id ?? null, peer === null ? null : d?.conversationFor('direct', peer) ?? null,
      ...(sentTo !== null ? [] : [author === own ? d?.conversationFor('noteToSelf', own) ?? null : null,
        ...(applied?.groups ?? []).map((g) => d?.conversationFor('group', g.groupId) ?? null),
        ...(author === own ? [...(d?.listed?.() ?? []), ...(applied?.conversations ?? []).map((c) => c.id)] : [])])];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}
/**
 * MSGR-14.7-DESKTOP: every message id this account deleted (history-import.ts skips them). MSGR-11.112-DESKTOP: throws when the
 * account state is unreadable (fails closed): the import's apply then stops before writing anything and is retried later.
 */
export function deletedIds(store: Pick<SyncStore, 'get'>): ReadonlySet<string> {
  return new Set(Object.keys(readAccountState(store).versions).filter((k) => k.startsWith('delete:')).map((k) => k.slice(7)));
}
/** MSGR-13.6-DESKTOP: the account-state key of an accepted message request (one per peer, account-wide, never evicted). */
export const acceptKey = (peerAci: string) => `accept:${peerAci}`;

/** The registry: exactly one reducer per event family of the closed inventory (plus the desktop-proposed extensions). */
export const accountReducers: Readonly<Record<LinkedFamily, Reducer>> = Object.freeze({
  text: (state, e, own) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'text') return null;
    const content = e.content, { destinationAci, timestamp } = e, msg = messageKey(own, timestamp), key = `sent:${msg}`;
    if (state.versions[key] || deleted(state, msg)) return null;
    return { set: { [key]: [timestamp, destinationAci] }, drop: [], effect: async (ports) => {
      if (timestamp <= (directCutoff(ports.store, destinationAci) ?? -1)) return;
      const conversation = directWith(appliedOrNull(ports.store), destinationAci);
      if (!conversation) return;
      const expiresAt = content.expireTimerSeconds ? timestamp + content.expireTimerSeconds * 1000 : null;
      // MSGR-14.4-DESKTOP: a quote the phone sent is kept as the quoted id only (never its repeated text), as a received one.
      await ports.history?.recordMessageHistory([{ conversationId: conversation.id, id: msg, at: timestamp, outgoing: true, text: content.body.slice(0, 4096), expiresAt,
        quote: content.quote ? messageKey(content.quote.authorAci, content.quote.timestamp) : null }]);
      // MSGR-14.6-DESKTOP: an edit that arrived before its text (an out-of-order backlog) is applied once the text lands.
      const edit = state.versions[`edit:${msg}`];
      if (edit && editInWindow(edit[0], timestamp) && edit[1].trim() !== '') await ports.history?.editMessage?.(conversation.id, msg, edit[1].slice(0, 4096), edit[0], true);
      // MSGR-14.5-DESKTOP: so is this account's reaction to it that arrived first.
      await replayOwnReaction(state.versions, ports.history, conversation.id, msg, own);
      await ports.activity?.recordConversationActivity(conversation.id, { at: timestamp, unreadCount: 0, mentioned: false });
    } };
  },
  // MSGR-14.5-DESKTOP: a winning reaction of THIS account (the phone's, or this computer's own applied locally first) is also
  // written to the target's history slot as this account's entry (reactions.ts, per-reactor last-writer-wins), when this
  // computer holds the chat it names (the synced direct chat or a listed one; Note to Self: the destination is the own aci) and
  // the message is live there; idempotent, so a re-run or the local echo changes nothing. A deleted message gains none.
  reaction: (state, e, own) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'reaction') return null;
    const content = e.content, destination = e.destinationAci, msg = messageKey(content.targetAuthorAci, content.targetTimestamp);
    const emoji = content.remove ? null : content.emoji;
    // MSGR-11.132-DESKTOP: an invalid addition is no change at all, including ordering state; it must not suppress a
    // legitimate older reaction or poison reaction-before-text replay. Removal ignores the wire emoji as before.
    if (emoji !== null && !validEmoji(emoji)) return null;
    const effect = async (ports: ReducerPorts) => {
      const id = (destination === own ? null : directWith(appliedOrNull(ports.store), destination)?.id)
        ?? ports.drafts?.conversationFor(destination === own ? 'noteToSelf' : 'direct', destination) ?? null;
      if (id !== null && (content.targetAuthorAci === own || content.targetAuthorAci === destination)) {
        await ports.history?.reactToMessage?.(id, msg, own, emoji, content.timestamp);
      }
    };
    return deleted(state, msg) ? null : lww(state, `reaction:${msg}`, [content.timestamp, emoji ?? ''], effect);
  },
  // MSGR-14.6-DESKTOP: a winning edit of THIS account's message (the key is always <own aci>:<target>, so no sentSync can reach a
  // peer's message) also replaces the text shown, in place, when the edit is within the producer's 24 h of its target (document
  // timestamps, so a late but legitimate edit still converges) and this computer holds the chat: the synced direct chat or a
  // listed one (Note to Self: the destination is the own aci). A deleted message keeps no edit (its key was dropped).
  edit: (state, e, own) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'edit') return null;
    const content = e.content, destination = e.destinationAci, msg = messageKey(own, content.targetTimestamp);
    // Outside the producer's window an edit is not this account's change at all (docs/linked-account-state.md: "within 24 h of
    // it"): nothing is recorded, so it can never out-rank a legitimate edit.
    if (deleted(state, msg) || !editInWindow(content.timestamp, content.targetTimestamp)) return null;
    const effect = content.body.trim() === '' ? null : async (ports: ReducerPorts) => {
      const id = (destination === own ? null : directWith(appliedOrNull(ports.store), destination)?.id)
        ?? ports.drafts?.conversationFor(destination === own ? 'noteToSelf' : 'direct', destination) ?? null;
      if (id !== null) await ports.history?.editMessage?.(id, msg, content.body.slice(0, 4096), content.timestamp, true);
    };
    return lww(state, `edit:${msg}`, [content.timestamp, content.body], effect);
  },
  pin: (state, e) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'pin') return null;
    const msg = messageKey(e.content.targetAuthorAci, e.content.targetTimestamp);
    return deleted(state, msg) ? null : lww(state, `pin:${msg}`, [e.content.timestamp, e.content.unpin ? '0' : '1']);
  },
  // MSGR-14.9-DESKTOP: a WINNING timer change (local or synced) also writes ONE timer-change system row into the chat it names,
  // when this computer holds it (the synced direct chat or a listed local start), under the deterministic id
  // system-timer:<timestamp>:<seconds>: a replay, the phone's echo of the same change or a re-run re-records nothing (a known id
  // is never stored again), and an older change loses the LWW above, so it adds no row and changes nothing. No existing
  // message's expiresAt is ever rewritten: a timer applies to messages sent or received after it.
  timerUpdate: (state, e) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'timerUpdate') return null;
    const seconds = e.content.expireTimerSeconds, at = e.content.timestamp, destination = e.destinationAci;
    return lww(state, `timer:${destination}`, [at, String(seconds)], async (ports) => {
      if (at <= (directCutoff(ports.store, destination) ?? -1)) return;
      await conversationField(destination, 'timerSeconds', seconds)(ports);
      const id = directWith(appliedOrNull(ports.store), destination)?.id ?? ports.drafts?.conversationFor('direct', destination) ?? null;
      if (id !== null) await ports.history?.recordMessageHistory([{ conversationId: id, id: systemTimerId(at, seconds), at, outgoing: false, text: '', expiresAt: null, system: seconds }]);
    });
  },
  // MSGR-33.11-DESKTOP: this ACCOUNT's own screenshot requirement of one peer (the published sentSync content screenshotPolicy;
  // this computer's own switch is applied through here first, so the phone's echo of the same change is a no-op): stored at a
  // STRICTLY newer timestamp only (an equal one changes nothing, overriding the generic UTF-8 tie-break), under shotsreq:<peer>.
  // It writes ONE "You required / stopped requiring screenshot blocking" notice row only when the stored value changes: a first-ever
  // false (no stored value, off) is no change and adds no row. The PEER's requirement (screenshot-state.ts) is a separate direction and is never touched here.
  screenshotPolicy: (state, e) => {
    if (e.kind !== 'sentSync' || e.content.kind !== 'screenshotPolicy') return null;
    const at = e.content.timestamp, on = e.content.blockScreenshotters, peer = e.destinationAci, stored = state.versions[shotsReqKey(peer)];
    if (stored && at <= stored[0]) return null;
    const changed = (stored?.[1] === '1') !== on;
    return { set: { [shotsReqKey(peer)]: [at, on ? '1' : '0'] }, drop: [], effect: !changed ? null : async (ports) => {
      if (at <= (directCutoff(ports.store, peer) ?? -1)) return;
      const id = directWith(appliedOrNull(ports.store), peer)?.id ?? ports.drafts?.conversationFor('direct', peer) ?? null;
      if (id !== null) await ports.history?.recordMessageHistory([{ conversationId: id, id: `system-shots-own:${peer}:${at}`, at, outgoing: false, text: '', expiresAt: null,
        notice: on ? 'You required screenshot blocking' : 'You stopped requiring screenshot blocking' }]);
    } };
  },
  readSync: (state, e, own) => {
    if (e.kind !== 'readSync') return null;
    const set: Record<string, Version> = {};
    for (const ts of new Set(e.timestamps)) {
      const msg = messageKey(e.targetAuthorAci, ts), key = `receipt:${msg}`, stored = state.versions[key];
      if (deleted(state, msg) || rankOf(stored?.[1]) >= receiptRank[e.type]) continue;
      set[key] = [e.timestamp, e.type];
    }
    if (Object.keys(set).length === 0) return null;
    // MSGR-14.2-DESKTOP: this account read a peer's messages (on the phone or here): the peer's direct chat this computer lists
    // has nothing unread any more (idempotent; its activity time never moves). A receipt about OUR messages has no such effect.
    const effect = e.type !== 'read' || e.targetAuthorAci === own ? null : async (ports: ReducerPorts) => {
      const id = directWith(appliedOrNull(ports.store), e.targetAuthorAci)?.id ?? ports.drafts?.conversationFor('direct', e.targetAuthorAci) ?? null;
      const before = id === null ? null : ports.activity?.activity?.(id) ?? null;
      if (id !== null && before && before.unreadCount > 0) await ports.activity?.recordConversationActivity(id, { at: before.at, unreadCount: 0, mentioned: false });
    };
    return { set, drop: [], effect };
  },
  // MSGR-14.7-DESKTOP: the same effect for the phone's delete and this computer's own (message-delete.ts emits it): the message
  // is purged from the chat that holds it (a direct chat, synced or locally started, Note to Self or a group), with its
  // attachment records and, for an unread incoming one, its unread count; the key stops every writer from storing it again.
  // MSGR-11.112-DESKTOP: only when exactly one candidate holds it (nit 2); nit 3 (a scan per candidate) declined, see purgeDeleted().
  deleteSync: (state, e, own) => {
    if (e.kind !== 'deleteSync') return null;
    const msg = messageKey(e.targetAuthorAci, e.targetTimestamp);
    if (deleted(state, msg)) return null;
    const unread = e.targetAuthorAci !== own && rankOf(state.versions[`receipt:${msg}`]?.[1]) < receiptRank.read;
    const sentTo = state.versions[`sent:${msg}`]?.[1] ?? null;
    return { set: { [`delete:${msg}`]: [e.timestamp, '1'] }, drop: ['reaction', 'edit', 'pin', 'receipt'].map((k) => `${k}:${msg}`), effect: async (ports) => {
      await purgeDeleted(ports, deleteCandidates(ports, e.targetAuthorAci, sentTo, own), msg, unread);
    } };
  },
  blockSync: (state, e) => (e.kind !== 'blockSync' ? null
    : lww(state, `block:${e.peerAci}`, [e.timestamp, e.blocked ? '1' : '0'], conversationField(e.peerAci, 'blocked', e.blocked))),
  folderSync: (state, e) => (e.kind !== 'folderSync' ? null : lww(state, 'folders', [e.timestamp, foldersValue(e.folders)])),
  privacySync: (state, e) => {
    if (e.kind !== 'privacySync') return null;
    const { readReceipts, typingIndicators, linkPreviews, defaultTimerSeconds } = e;
    return lww(state, 'privacy', [e.timestamp, canonicalJson({ readReceipts, typingIndicators, linkPreviews, defaultTimerSeconds })], (ports) =>
      updateApplied(ports.store, (a) => ({ ...a, settings: { ...a.settings, readReceipts, typingIndicators, linkPreviews, defaultTimerSeconds } })));
  },
  // MSGR-13.6-DESKTOP: accepting is ONCE per peer. The first acceptSync (local or synced) records the key and flips the synced
  // direct conversation's requestState to 'accepted' (an existing enum value; the row shape never changes); every later one,
  // however stamped, is a no-op, so a replay, a restart or a concurrent accept on another device converges with no repeated
  // effect. The chat list reads the key itself too (chats.ts), so a later snapshot still saying pending cannot revive it.
  acceptSync: (state, e) => (e.kind !== 'acceptSync' || state.versions[acceptKey(e.peerAci)] ? null
    : { set: { [acceptKey(e.peerAci)]: [e.timestamp, '1'] }, drop: [], effect: conversationField(e.peerAci, 'requestState', 'accepted') }),
  // MSGR-14.1-DESKTOP: a chat's draft is last-writer-wins per chat identity (draft:<scope>:<target>); the winning text lands in
  // the msgr-drafts/1 record of the chat it names, when this computer lists one (else it is only recorded, inventing nothing).
  draftSync: (state, e) => (e.kind !== 'draftSync' ? null : lww(state, draftKey(e.scope, e.target), [e.timestamp, e.text], async (ports) => {
    if (e.scope === 'direct' && e.timestamp <= (directCutoff(ports.store, e.target) ?? -1)) return;
    const id = ports.drafts?.conversationFor(e.scope, e.target) ?? null;
    if (id !== null) await ports.drafts?.saveDraft(id, e.text, e.timestamp);
  })),
  // MSGR-15.2-DESKTOP: the identity key this account verified for a peer, last-writer-wins per peer (verify:<peerAci>, value the
  // key's base64), so duplicates, replays and an offline backlog converge once. safety-numbers.ts reads it: verified while it
  // equals the peer's pinned key; "previously verified" (a later change holds sends) while it is set at all. MSGR-30.3-DESKTOP:
  // a later '' (verification turned off on an own device) wins the same way and reads as never verified.
  verifySync: (state, e) => (e.kind !== 'verifySync' ? null : lww(state, verifyKey(e.peerAci), [e.timestamp, e.identityKey])),
  // MSGR-13.7-DESKTOP: a chat's pinned state is last-writer-wins per chat identity (chatpin:<scope>:<target>, "1" / "0"; never the
  // message-scoped pin:<author>:<ts> keys above). chats.ts reads it as an overlay over the snapshot's `pinned` (conversationPins).
  convPinSync: (state, e) => (e.kind !== 'convPinSync' ? null : lww(state, conversationPinKey(e.scope, e.target), [e.timestamp, e.pinned ? '1' : '0'])),
  // MSGR-16.7-DESKTOP: a chat's mute / mentions-only preference, last-writer-wins per chat (mute:<scope>:<target>, chat-mute.ts muteValue; never evicted).
  muteSync: (state, e) => (e.kind !== 'muteSync' ? null : lww(state, muteKey(e.scope, e.target), [e.timestamp, muteValue({ state: e.state, until: e.until, mentionsOnly: e.mentionsOnly })])),
  // MSGR-16.4-DESKTOP: this account's username, last-writer-wins on the one account-wide key `username` (value nickname.NN).
  // username.ts reads it FIRST (syncedUsername), over the snapshot's settings.username, so a later snapshot cannot bring back an
  // older name; the closed initial-state schema is never rewritten.
  usernameSync: (state, e) => (e.kind !== 'usernameSync' ? null : lww(state, usernameStateKey, [e.timestamp, e.username])),
  // MSGR-16.4-DESKTOP: the account's ONE opaque username link, last-writer-wins on the account-wide key `usernameLink` (value the
  // canonical JSON {username, linkId, key}); username.ts shows, copies and draws the newest link of this or any own computer.
  usernameLinkSync: (state, e) => (e.kind !== 'usernameLinkSync' ? null
    : lww(state, usernameLinkStateKey, [e.timestamp, canonicalJson({ username: e.username, linkId: e.linkId, key: e.key })])),
  // MSGR-16.9-DESKTOP: the phone's secure-backup status, last-writer-wins on the one account-wide key `backupStatus` (value the
  // canonical JSON {lastSuccessAt, plan, state}, nulls kept); backups.ts reads it for Settings > Secure backups. No side effect:
  // this computer holds nothing of a backup, so the status is only ever shown.
  backupStatusSync: (state, e) => (e.kind !== 'backupStatusSync' ? null
    : lww(state, backupStatusKey, [e.timestamp, canonicalJson({ state: e.state, plan: e.plan, lastSuccessAt: e.lastSuccessAt })])),
  // MSGR-16.1-DESKTOP: who can see / find this account by number, last-writer-wins as ONE value (numberPrivacy, canonical JSON of
  // both settings, account-wide), written into the synced settings in the same one-put shape as privacySync's effect.
  // MSGR-6.20-DESKTOP: a group text / attachment this account sent (group-sent-sync.ts): one outgoing row per groupsent:<own>:<ts>.
  groupSentSync: (state, e, own) => (e.kind !== 'groupSentSync' ? null : groupSentChange(state, e, own, { messageKey, deleted, replayOwnReaction })),
  numberPrivacySync: (state, e) => {
    if (e.kind !== 'numberPrivacySync') return null;
    const { numberVisibility, findByNumber } = e;
    return lww(state, numberPrivacyKey, [e.timestamp, canonicalJson({ findByNumber, numberVisibility })], (ports) =>
      updateApplied(ports.store, (a) => ({ ...a, settings: { ...a.settings, numberVisibility, findByNumber } })));
  },
  // MSGR-18.6-DESKTOP: a contact's private nickname, newest timestamp wins per peer (nickname:<peerAci>, value the nickname, ''
  // once removed). Unlike lww(), an EQUAL timestamp is ignored (msgr-nickname-sync-v1: never a value tie-break). No side effect:
  // every surface reads the converged key (chats.ts through chatAccountState, main.ts through nicknameOf).
  nicknameSync: (state, e) => {
    if (e.kind !== 'nicknameSync') return null;
    const key = nicknameKey(e.peerAci), stored = state.versions[key];
    return stored && e.timestamp <= stored[0] ? null : { set: { [key]: [e.timestamp, e.nickname] }, drop: [], effect: null };
  },
});
/** MSGR-18.6-DESKTOP: the account-state key of one contact's private nickname (account-wide, never evicted). */
export const nicknamePrefix = 'nickname:';
export const nicknameKey = (peerAci: string) => `${nicknamePrefix}${peerAci}`;
/**
 * MSGR-18.6-DESKTOP: one contact's converged nickname and its last-change time, or null (none ever set); a removed one is
 * [timestamp, '']. Throws as readAccountState on an unreadable state; an off-schema value reads as none.
 */
export function storedNickname(store: AccountReader, peerAci: string): Version | null {
  const v = readAccountState(store).versions[nicknameKey(peerAci)];
  return v && validNickname(v[1]) ? v : null;
}
/** MSGR-18.6-DESKTOP: a contact's set nickname, '' when none (an unreadable account state names none: the profile name shows). */
export function nicknameOf(store: AccountReader, peerAci: string): string {
  try { return chatSelectors(store).nicknames.get(peerAci) ?? ''; } catch { return ''; }
}
/** MSGR-16.1-DESKTOP: the account-state key of the converged number privacy (account-wide: no ':' so never evicted). */
export const numberPrivacyKey = 'numberPrivacy';
/** MSGR-16.9-DESKTOP: the account-state key of the phone's backup status (account-wide: no ':', never evicted). */
export const backupStatusKey = 'backupStatus';
export type SyncedBackupStatus = Readonly<{ timestamp: number; state: BackupState; plan: BackupPlan | null; lastSuccessAt: number | null }>;
/**
 * MSGR-16.9-DESKTOP: the converged backup status and the time the phone reported it, or null when none was ever synced. Throws
 * (fail closed, as readAccountState) on an unreadable account state AND on an off-schema stored value: an unreadable status is
 * never read as a success.
 */
export function syncedBackupStatus(store: Pick<SyncStore, 'get'>): SyncedBackupStatus | null {
  const v = readAccountState(store).versions[backupStatusKey];
  if (!v) return null;
  let x: unknown;
  try { x = JSON.parse(v[1]); } catch { throw refused(); }
  if (!isObject(x) || Object.keys(x).join() !== 'lastSuccessAt,plan,state' || !backupStatusConsistent(x.state, x.plan, x.lastSuccessAt, v[0])) throw refused();
  return { timestamp: v[0], state: x.state as BackupState, plan: x.plan as BackupPlan | null, lastSuccessAt: x.lastSuccessAt as number | null };
}
/** MSGR-16.4-DESKTOP: the account-state key of this account's username (account-wide: no ':', never evicted). */
export const usernameStateKey = 'username';
/** MSGR-16.4-DESKTOP: the account-state key of this account's current opaque link (account-wide: no ':', never evicted). */
export const usernameLinkStateKey = 'usernameLink';
/** MSGR-16.4-DESKTOP: the converged username and its time, or null (none synced; an unreadable account state throws). */
export function syncedUsername(store: Pick<SyncStore, 'get'>): Version | null {
  return readAccountState(store).versions[usernameStateKey] ?? null;
}
export type SyncedLink = Readonly<{ timestamp: number; username: string; linkId: string; key: string }>;
/** MSGR-16.4-DESKTOP: the converged link and its time, or null (none synced, or an off-schema value: no link from it); throws as readAccountState. */
export function syncedUsernameLink(store: Pick<SyncStore, 'get'>): SyncedLink | null {
  return usernameLinkOf(readAccountState(store));
}
/** MSGR-11.113-DESKTOP: syncedUsernameLink over an account state already read (username.ts status(): ONE read per poll). */
export function usernameLinkOf(state: AccountState): SyncedLink | null {
  const v = state.versions[usernameLinkStateKey];
  if (!v) return null;
  let x: unknown;
  try { x = JSON.parse(v[1]); } catch { return null; }
  if (!isObject(x) || Object.keys(x).join() !== 'key,linkId,username' || typeof x.username !== 'string' || !syncedUsernamePattern.test(x.username)
    || typeof x.linkId !== 'string' || !syncedLinkIdPattern.test(x.linkId) || typeof x.key !== 'string' || !syncedLinkKeyPattern.test(x.key)) return null;
  return { timestamp: v[0], username: x.username, linkId: x.linkId, key: x.key };
}
/** MSGR-13.7-DESKTOP: the account-state key of one chat's pinned state (account-wide, never evicted). */
export const conversationPinKey = (scope: DraftScope, target: string) => `chatpin:${scope}:${target}`;
/**
 * MSGR-13.7-DESKTOP: the converged chat pins, `<scope>:<target>` -> pinned, with Note to Self also under `noteToSelf:` (only this
 * account's own devices can write a noteToSelf key, so the newest one is this account's Note to Self, whatever aci it names). An
 * unreadable account state pins nothing here (fail closed: the snapshot's own `pinned` stays what the list shows).
 */
export function conversationPins(store: AccountReader): ReadonlyMap<string, boolean> {
  try { return new Map(chatSelectors(store).pins); } catch { return new Map(); }
}
/** MSGR-33.11-DESKTOP: the account-state key of THIS account's screenshot requirement of one peer (account-wide, never evicted). */
export const shotsReqKey = (peerAci: string) => `shotsreq:${peerAci}`;
/** MSGR-33.11-DESKTOP: whether this account requires `peerAci` to block screenshots; an unreadable account state is false (nothing is stated). */
export function ownShotsRequired(store: AccountReader, peerAci: string): boolean {
  try { return readAccountState(store).versions[shotsReqKey(peerAci)]?.[1] === '1'; } catch { return false; }
}
/** MSGR-14.9-DESKTOP: the history id of the timer-change system row of one converged timerUpdate. */
export const systemTimerId = (timestamp: number, seconds: number) => `system-timer:${timestamp}:${seconds}`;
/** MSGR-14.9-DESKTOP: the converged per-chat timers (timer:<peer aci>, LWW), peer aci -> seconds; unreadable = none (fail closed). */
export function conversationTimers(store: AccountReader): ReadonlyMap<string, number> {
  try { return new Map(chatSelectors(store).timers); } catch { return new Map(); }
}
/** MSGR-15.2-DESKTOP: the account-state key of one peer's verified identity (account-wide, never evicted). */
export const verifyKey = (peerAci: string) => `verify:${peerAci}`;
/** MSGR-14.1-DESKTOP: the account-state key of one chat's draft. */
export const draftKey = (scope: DraftScope, target: string) => `draft:${scope}:${target}`;

const accountWide = (key: string) => !key.includes(':') || key.startsWith('block:') || key.startsWith('timer:') || key.startsWith('accept:') || key.startsWith('verify:')
  || key.startsWith('chatpin:') || key.startsWith('shotsreq:') || key.startsWith(nicknamePrefix) || key.startsWith(mutePrefix);
/** Applies one decoded event: 'applied' when it changed state (one record put), 'unchanged' when the rules made it a no-op. */
export async function applyAccountEvent(ports: ReducerPorts, event: LinkedEvent): Promise<'applied' | 'unchanged'> {
  const state = readAccountState(ports.store);
  const change = accountReducers[familyOf(event)](state, event, ports.ownAci);
  if (!change) return 'unchanged';
  if (change.effect) await change.effect(ports);
  const versions: Record<string, Version> = { ...state.versions, ...change.set };
  for (const key of change.drop) delete versions[key];
  const keys = Object.keys(versions);
  if (keys.length > maxVersions) {
    const evict = keys.filter((k) => !accountWide(k) && !Object.hasOwn(change.set, k)).sort((a, b) => (versions[a] as Version)[0] - (versions[b] as Version)[0]);
    for (const key of evict.slice(0, keys.length - maxVersions)) delete versions[key];
  }
  await ports.store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions });
  return 'applied';
}

/** The converged account state as plain data (what later feature tickets read; the tests assert convergence on it). */
export type AccountView = Readonly<{ sent: Record<string, string>; reactions: Record<string, string>; edits: Record<string, string>;
  pins: readonly string[]; receipts: Record<string, string>; deleted: readonly string[]; timers: Record<string, number>;
  blocks: Record<string, boolean>; folders: readonly Folder[] | null; privacy: Readonly<Record<string, unknown>> | null;
  /** MSGR-13.6-DESKTOP: the peers whose message request this account accepted, sorted. */
  accepts: readonly string[];
  /** MSGR-16.1-DESKTOP: the converged {findByNumber, numberVisibility}, or null. */
  numberPrivacy: Readonly<Record<string, unknown>> | null }>;
export function accountView(store: Pick<SyncStore, 'get'>): AccountView {
  const v = readAccountState(store).versions;
  const of = (prefix: string) => Object.entries(v).filter(([k]) => k.startsWith(`${prefix}:`)).map(([k, x]) => [k.slice(prefix.length + 1), x] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.freeze({
    sent: Object.fromEntries(of('sent').map(([k, x]) => [k, x[1]])),
    reactions: Object.fromEntries(of('reaction').filter(([, x]) => x[1] !== '').map(([k, x]) => [k, x[1]])),
    edits: Object.fromEntries(of('edit').map(([k, x]) => [k, x[1]])),
    pins: of('pin').filter(([, x]) => x[1] === '1').map(([k]) => k),
    receipts: Object.fromEntries(of('receipt').map(([k, x]) => [k, x[1]])),
    deleted: of('delete').map(([k]) => k),
    timers: Object.fromEntries(of('timer').map(([k, x]) => [k, Number(x[1])])),
    blocks: Object.fromEntries(of('block').map(([k, x]) => [k, x[1] === '1'])),
    folders: v.folders ? (JSON.parse(v.folders[1]) as Folder[]) : null,
    privacy: v.privacy ? (JSON.parse(v.privacy[1]) as Record<string, unknown>) : null,
    accepts: of('accept').map(([k]) => k),
    numberPrivacy: v[numberPrivacyKey] ? (JSON.parse(v[numberPrivacyKey][1]) as Record<string, unknown>) : null,
  });
}
/** MSGR-13.6-DESKTOP: the accepted peers; an unreadable account state accepts nobody (fail closed: a request stays a request). */
export function acceptedPeers(store: AccountReader): ReadonlySet<string> {
  try { return new Set(chatSelectors(store).accepted); } catch { return new Set(); }
}
/**
 * MSGR-15.8-DESKTOP: the peers the converged account state says are blocked (block:<aci> = '1', the blockSync reducer's
 * last-writer-wins key: a local Report or Block, or one synced from another device). An unreadable account state blocks
 * nobody here (the request list reads it; every SEND path fails closed through messages-policy.ts blockedDirect instead).
 */
export function blockedPeers(store: AccountReader): ReadonlySet<string> {
  try { return new Set(chatSelectors(store).blocked); } catch { return new Set(); }
}
/**
 * MSGR-15.7-DESKTOP: every peer a blockSync ever named, with its converged state (block:<aci> '1' = true, '0' = false). Where a
 * key exists it decides over the synced row's flag (messages-policy.ts blockDecides). Unreadable: none.
 */
export function blockKeys(store: AccountReader): ReadonlyMap<string, boolean> {
  try { return new Map(chatSelectors(store).blocks); } catch { return new Map(); }
}
/**
 * MSGR-11.99-DESKTOP: acceptedPeers + conversationPins + conversationTimers + blockKeys from ONE account-state read (the chat
 * list's view), each failing closed exactly as those do: an unreadable account state yields all four empty.
 */
export function chatAccountState(store: AccountReader): Readonly<{ accepted: ReadonlySet<string>; pins: ReadonlyMap<string, boolean>;
  timers: ReadonlyMap<string, number>; blocks: ReadonlyMap<string, boolean>; nicknames: ReadonlyMap<string, string> }> {
  try {
    const s = chatSelectors(store);
    return { accepted: new Set(s.accepted), pins: new Map(s.pins), timers: new Map(s.timers), blocks: new Map(s.blocks), nicknames: new Map(s.nicknames) };
  } catch { return { accepted: new Set(), pins: new Map(), timers: new Map(), blocks: new Map(), nicknames: new Map() }; }
}
