import { createHash } from 'node:crypto';
import { chatRef } from './chats.js';
import type { Namespace } from './device-store.js';
import { nextReactions, validReactions, type SlotReactions } from './reactions.js';

/**
 * On-device search of the encrypted message history (MSGR-13.3-DESKTOP), main process only. Nothing here can reach the
 * network: the module takes only {store, linked, now} ports (no sender, connection or lookup exists to call), so no query,
 * term or result ever leaves the machine. Every record lives in the device store's per-record `inbox` namespace, i.e. one
 * AES-256-GCM sealed file per record (MSGR-12.4-DESKTOP), so the history AND its index are encrypted at rest and a write
 * re-seals only the records it changes:
 *   - search-manifest            msgr-search-manifest/1: the indexed conversations in index order {id, segments}; a
 *                                conversation's number is its position (append-only);
 *   - search-history-<n>-<s>     msgr-message-history/1: segment s of conversation n, at most segmentSize slots, each a
 *                                message {id, at, outgoing, text, expiresAt[, quote][, viewOnce][, preview][, editedAt]} or a tombstone
 *                                {id} (deleted or pruned, so a re-delivered id is never stored again); MSGR-14.4-DESKTOP
 *                                `quote` is the quoted message's id only (never its text), resolved against the live history
 *                                at read time, and `viewOnce` (true only) marks a view-once message, which is never quotable
 *                                and never resolves through a quote; MSGR-14.6-DESKTOP `editedAt` is the last edit's timestamp;
 *                                MSGR-14.5-DESKTOP `reactions` {<reactor aci>: [at, emoji | '']}, never indexed;
 *                                MSGR-14.25-DESKTOP trailing `sending: true` until a local text's relay ack;
 *   - search-index-<shard>       msgr-search-index/1: the inverted index, [token, locators] pairs; a token's shard is a
 *                                hash of its first two code points, so every token sharing a prefix sits in ONE shard and a
 *                                prefix query reads one shard per term. A locator is `<at, 11-digit base36>.<n>.<s>.<slot>`.
 * Tokens are NFKD-folded, mark-stripped, lowercased letter/digit runs. A query term matches a token exactly, or as its
 * prefix when the term has two or more code points; every term must match (AND). Results are newest first, at most
 * maxResults, each re-verified against the sealed message it names (a stale or crashed-write posting never surfaces).
 * Writers (all serialized): recordMessageHistory() is the typed production writer of history + index (fed by the
 * account-state reducers, MSGR-12.11-DESKTOP, and by messages.ts, MSGR-14.1-DESKTOP: every text sent or received
 * here, under <author aci>:<timestamp>), deleteMessage() (explicit delete: tombstone + postings
 * removed), editMessage() (MSGR-14.6-DESKTOP: a live message's text replaced IN PLACE, the same slot, id and ref, its old
 * text's postings dropped and the new text's added, `editedAt` recorded; a newer edit wins, an older or equal one is a no-op)
 * MSGR-14.5-DESKTOP reactToMessage() (one reactor's reaction in the slot, last-writer-wins per reactor, reactions.ts; a
 * tombstoned or expired message refuses and nothing is written), MSGR-13.7-DESKTOP deleteConversation() (Delete, this device only: the explicit delete for every message of one chat)
 * and pruneExpired() (disappearing-message timer: tombstones every message whose expiresAt has passed; MSGR-14.9-DESKTOP
 * sweepExpired() is the same, naming what went, for disappearing.ts, the one scheduler; a timer-change system row is a slot
 * {id, at, outgoing, text '', expiresAt null, system: <seconds>}, never indexed). Timer
 * expiry needs no write to take effect: a message whose expiresAt is not after now() is excluded from every query and
 * transcript at once; pruneExpired() then removes its text and postings. Write order is segments, then index, then the
 * manifest, and every read happens before the first write. Records are validated on every read and fail closed: an
 * off-schema record yields no results, refuses writes and is never overwritten. Results carry opaque refs only: chats.ts
 * chatRef() for the chat and a digest messageRef() for the message, never a conversation or message id. Nothing logs.
 */
export const searchNamespace: Namespace = 'inbox';
export const manifestRecordId = 'search-manifest', manifestFormat = 'msgr-search-manifest/1';
export const historyFormat = 'msgr-message-history/1', indexFormat = 'msgr-search-index/1';
export const segmentSize = 256, indexShards = 256;
/** Bounds (a relay or a bug cannot grow the records or a call without limit). */
export const maxConversations = 10_000, maxSegments = 4096, maxBatch = 10_000, maxTextLength = 4096, maxTokenLength = 64,
  maxTokensPerMessage = 256, maxQueryLength = 256, maxQueryTokens = 8, maxResults = 100, maxTranscript = 200;
/** How often main.ts sweeps disappeared messages out of the store (they are excluded from results at once regardless). */
export const pruneIntervalMs = 60_000;
export const historyRecordId =(conversation: number, segment: number) => `search-history-${conversation}-${segment}`;
export const indexRecordId = (shard: number) => `search-index-${shard}`;

/**
 * MSGR-14.4-DESKTOP: `quote` (optional) is the id <author aci>:<timestamp> of the message this one quotes, a REFERENCE only:
 * the quoted text is never stored with it (no plaintext snapshot), so deleting or expiring the original leaves nothing to
 * reappear; the field is never indexed and lives in the quoting message's own slot (it goes with that message's tombstone).
 * `viewOnce` (optional) marks a view-once message (a received attachment document with a viewOnce file): it is never
 * quotable (quotable() = null, so messages.send refuses it whole) and a quote that names it resolves as unavailable, live or
 * not, so its text can never surface through a quote, before or after MSGR-14.14-DESKTOP consumes it.
 */
/**
 * MSGR-14.16-DESKTOP: `preview` (optional) is a message's link preview card, already sanitized (link-preview.ts): its url is
 * one of the text's links, title / description plain text within maxPreviewTitle / maxPreviewDescription (null when absent).
 * It lives in the message's own sealed slot (never indexed), goes with its tombstone, and an edit drops it (the card named the
 * old text's link). The card's image pointer is never stored here (named gap: no card image is fetched on this computer).
 */
export type StoredPreview = Readonly<{ url: string; title: string | null; description: string | null }>;
export const maxPreviewUrl = 2048, maxPreviewTitle = 200, maxPreviewDescription = 300;
/** MSGR-14.9-DESKTOP: `system` (optional) marks a timer-change system row: the chat's new timer in seconds (0 = off). Such a
 * slot carries no text (never indexed, never searched), never expires, and is never quoted, edited or reacted to. */
export type MessageInput = Readonly<{ conversationId: string; id: string; at: number; outgoing: boolean; text: string; expiresAt: number | null; quote?: string | null;
  viewOnce?: boolean; preview?: StoredPreview | null; system?: number | null; sending?: true }>;
/** MSGR-14.9-DESKTOP: one message the sweep removed. `incomingRank` is its position among the chat's incoming (non-system)
 * stored messages, newest first (0 = newest), read before the sweep wrote anything; null for an outgoing one. */
export type PrunedMessage = Readonly<{ conversationId: string; messageRef: string; incomingRank: number | null }>;
export type SearchHit = Readonly<{ chatRef: string; messageRef: string; at: number; text: string }>;
/**
 * MSGR-14.4-DESKTOP: a quoting message's reference resolved at READ time against the chat's live history: `messageRef` and
 * `text` are the original's while it is live (not deleted, pruned or expired) and not view-once, else `messageRef` is null
 * and `text` ''.
 */
export type TranscriptQuote = Readonly<{ id: string; messageRef: string | null; text: string }>;
/** `id` (MSGR-14.2-DESKTOP) is the message id <author aci>:<timestamp> receipts key on: MAIN PROCESS ONLY, no boundary returns it. */
export type TranscriptMessage = Readonly<{ messageRef: string; id: string; at: number; text: string; outgoing: boolean; edited: boolean; quote: TranscriptQuote | null;
  /** MSGR-14.25-DESKTOP: this computer's text has not yet received its relay acknowledgement. */
  sending?: true;
  /** MSGR-14.24-DESKTOP: the message's expiry (ms), or null; voice playback ends at it. */
  expiresAt: number | null;
  /** MSGR-19.3-DESKTOP: immutable per-chat append position (1-based), derived from the history slot, never stored anew. */
  sequence: number;
  /** MSGR-14.4-DESKTOP: false for a view-once message (never quotable). */
  quotable: boolean;
  /** MSGR-14.16-DESKTOP: the stored link preview card, or null. */
  preview: StoredPreview | null;
  /** MSGR-14.5-DESKTOP: per reactor aci [at, emoji] ('' = removed), or null: MAIN PROCESS ONLY (search-boundary.ts summarizes). */
  reactions: SlotReactions | null;
  /** MSGR-14.9-DESKTOP: a timer-change system row's new timer in seconds, else null. */
  system: number | null }>;
/** `sequence` is the whole chat's append frontier, including slots outside the window and tombstones. `focus` is the
 * index of the asked-for message in `messages`, -1 when none was asked for or it is gone. `revision` is
 * opaque and cheap: equal revisions of one chat derive the same messages (it moves only when what they show changed). */
export type Transcript = Readonly<{ messages: readonly TranscriptMessage[]; focus: number; revision: string; sequence: number }>;
export interface SearchStore {
  get(namespace: Namespace, id: string): unknown;
  put(namespace: Namespace, id: string, value: unknown): Promise<void>;
  recordToken?(namespace: Namespace, id: string): symbol;
}
export interface SearchPorts {
  /** The open device store, or null (closed, wiping). */
  store(): SearchStore | null;
  /** This computer is linked. */
  linked(): boolean;
  now(): number;
  /** Invalidate active protected output after any history write, including a failed partial write. */
  changed?(): void;
}
export interface MessageSearch {
  /** Matching messages, newest first (at most maxResults), in every chat or only `scope.chatRef`'s; [] when unreadable. */
  query(text: string, scope?: Readonly<{ chatRef?: string }>): readonly SearchHit[];
  /** One chat's live messages, oldest first (at most maxTranscript, around `messageRef` when given); null if unknown. */
  transcript(chatRef: string, messageRef: string | null): Transcript | null;
  /** MSGR-14.4-DESKTOP: one LIVE (not deleted, pruned or expired), non-view-once message of the chat `chatRef` by its opaque ref, else null. */
  quotable(chatRef: string, messageRef: string): TranscriptMessage | null;
  /** Main-process only: identity of the current live derive (store, writes and natural expiry); builds no transcript window. */
  liveToken(chatRef: string): symbol | null;
  /** The typed production writer of message history and its index; resolves to how many messages were new. */
  recordMessageHistory(messages: readonly MessageInput[]): Promise<number>;
  /** Clears a local text's persisted sending marker after a relay 200; never revives a deleted or expired row. */
  markSent(conversationId: string, messageId: string): Promise<boolean>;
  /** Startup recovery: clears acknowledged markers in one pass per affected conversation, including absent receipt targets. */
  markSentBatch(messages: readonly Pick<MessageInput, 'conversationId' | 'id'>[]): Promise<number>;
  /**
   * MSGR-14.6-DESKTOP: replaces the text of the live, unexpired message `messageId` of `conversationId` in place (same slot,
   * id and ref; its postings rewritten) when its direction is `outgoing` and `editedAt` is newer than its last edit (equal:
   * the text sorting later by UTF-8 bytes wins, as the account-state edit order does). True when the text changed.
   */
  editMessage(conversationId: string, messageId: string, text: string, editedAt: number, outgoing: boolean): Promise<boolean>;
  /**
   * MSGR-14.5-DESKTOP: `reactorAci`'s reaction (`emoji`, null = removed) at `at` on the live, unexpired message `messageId` of
   * `conversationId`, last-writer-wins per reactor. `refused` (nothing written) when the message is not live here (unknown,
   * deleted, pruned, expired) or holds maxReactors others; `unchanged` for an older or equal one.
   */
  reactToMessage(conversationId: string, messageId: string, reactorAci: string, emoji: string | null, at: number): Promise<'applied' | 'unchanged' | 'refused'>;
  /** Explicit delete: true when a live message was removed (its text and postings). */
  deleteMessage(conversationId: string, messageId: string): Promise<boolean>;
  /** MSGR-11.112-DESKTOP: which of `conversationIds` hold `messageId` live (read only, on the write queue; nothing written). */
  holders(conversationIds: readonly string[], messageId: string): Promise<readonly string[]>;
  /**
   * MSGR-13.7-DESKTOP Delete (this device only): tombstones EVERY live message of `conversationId` and drops their postings (the
   * explicit delete's machinery, so a re-delivered or re-imported id is never stored again); resolves to the removed messages'
   * opaque refs (the attachment records keyed by them go next), [] for a conversation with no history.
   */
  deleteConversation(conversationId: string): Promise<readonly string[]>;
  /** Removes every message whose disappearing timer has passed; resolves to how many. */
  pruneExpired(): Promise<number>;
  /** MSGR-14.9-DESKTOP: names only newly tombstoned messages. Optional beforeWrite runs after validation, before any
   * destructive write, on the search queue (must not call search writers); disappearing.ts retains cleanup refs there.
   * limit bounds new tombstones to available cleanup capacity; zero skips history/index work. Unselected expiry stays
   * hidden at read time and is eligible on the next sweep. Without a limit, removes every expired message. */
  sweepExpired(beforeWrite?: (messages: readonly PrunedMessage[]) => Promise<void>, limit?: number): Promise<readonly PrunedMessage[]>;
  /** Resolves when every queued write has finished. */
  settled(): Promise<void>;
  /** MSGR-11.76-DESKTOP: forgets every cached derive (a chat's whole decrypted live history), window, manifest lookup and
   * pending-text location, and with them the store they were read from; main.ts's wipe calls it as it closes the store. */
  release(): void;
}

type Stored = { id: string; at: number; outgoing: boolean; text: string; expiresAt: number | null; quote?: string; viewOnce?: true; preview?: StoredPreview; editedAt?: number;
  reactions?: SlotReactions; system?: number; sending?: true };
type Sequenced = Stored & { sequence: number };
type Tombstone = { id: string };
type Slot = Stored | Tombstone;
type Segment = { format: string; conversationId: string; messages: Slot[] };
type Conversation = { id: string; segments: number };
type Locator = { at: number; n: number; s: number; slot: number; text: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const ident = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const refused = () => new Error('search state refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const isLive = (m: Slot): m is Stored => 'text' in m;
// MSGR-14.4-DESKTOP: a message may carry `quote` (the quoted id) and then `viewOnce` (true only), in that order, after the
// five base keys; MSGR-14.6-DESKTOP: an edited message carries a trailing editedAt (the edit's own timestamp), after those.
// MSGR-14.16-DESKTOP: then an optional `preview` card (before editedAt; an edit drops it, so both never meet in practice).
// MSGR-14.5-DESKTOP: then an optional `reactions` map; MSGR-14.25-DESKTOP: finally `sending: true` for a local unacked text.
// The marker lives with the message (never indexed), survives restart, and goes with its tombstone. Older records stay readable.
// MSGR-14.9-DESKTOP: a timer-change system row is exactly the five base keys + `system` (no other optional key ever joins it).
const storedShapes = [[], ['quote'], ['viewOnce'], ['quote', 'viewOnce']].flatMap((tail) => [tail, [...tail, 'preview']])
  .flatMap((tail) => [tail, [...tail, 'editedAt']]).flatMap((tail) => [tail, [...tail, 'reactions']])
  .flatMap((tail) => [tail, [...tail, 'sending']]).concat([['system']])
  .map((tail) => ['id', 'at', 'outgoing', 'text', 'expiresAt', ...tail]);
const bounded = (v: unknown, max: number) => v === null || (typeof v === 'string' && v.length > 0 && v.length <= max);
export const validPreview = (v: unknown): v is StoredPreview => isObject(v) && keysAre(v, ['url', 'title', 'description']) && typeof v.url === 'string'
  && v.url.length > 0 && v.url.length <= maxPreviewUrl && bounded(v.title, maxPreviewTitle) && bounded(v.description, maxPreviewDescription);
const validStored = (v: unknown): v is Stored => isObject(v) && storedShapes.some((shape) => keysAre(v, shape))
  && (v.quote === undefined || ident(v.quote)) && (v.viewOnce === undefined || v.viewOnce === true) && (v.editedAt === undefined || time(v.editedAt))
  && (v.preview === undefined || validPreview(v.preview)) && (v.reactions === undefined || validReactions(v.reactions))
  && (v.sending === undefined || (v.sending === true && v.outgoing === true))
  && (v.system === undefined || (time(v.system) && v.text === '' && v.expiresAt === null))
  && ident(v.id) && time(v.at)
  && typeof v.outgoing === 'boolean' && typeof v.text === 'string' && v.text.length <= maxTextLength && (v.expiresAt === null || time(v.expiresAt));
const validSlot = (v: unknown): v is Slot => validStored(v) || (isObject(v) && keysAre(v, ['id']) && ident(v.id));
const locatorList = /^[0-9a-z]{11}\.\d{1,5}\.\d{1,4}\.\d{1,3}(?: [0-9a-z]{11}\.\d{1,5}\.\d{1,4}\.\d{1,3})*$/;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** NFKD-folded, mark-stripped, lowercased letter/digit runs, unique, in order; tokens over maxTokenLength are dropped. */
export function tokenize(text: string, max = maxTokensPerMessage): string[] {
  const out = new Set<string>();
  for (const t of text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (out.size >= max) break;
    if (t !== '' && t.length <= maxTokenLength) out.add(t);
  }
  return [...out];
}
/** 32-bit FNV-1a of the token's first two code points: tokens sharing a 2-code-point prefix share a shard. */
export function shardOf(token: string): number {
  const head = Array.from(token).slice(0, 2).join('');
  let h = 0x811c9dc5;
  for (let i = 0; i < head.length; i++) h = Math.imul(h ^ head.charCodeAt(i), 0x01000193) >>> 0;
  return h % indexShards;
}
/** The renderer's opaque message handle: a digest, never the message or conversation id. */
export const messageRef = (conversationId: string, id: string) =>
  createHash('sha256').update(`msgr-message-ref/1\0${conversationId}\0${id}`, 'utf8').digest('hex').slice(0, 32);
/** `at` is fixed-width base36 (11 digits hold any safe integer), so sorting locator strings sorts them by time. */
const locator = (at: number, n: number, s: number, slot: number) => `${at.toString(36).padStart(11, '0')}.${n}.${s}.${slot}`;
const parse = (text: string): Locator => { const [at, n, s, slot] = text.split('.'); return { at: parseInt(at ?? '', 36), n: Number(n), s: Number(s), slot: Number(slot), text }; };
/** A term matches a token exactly, or as its prefix once the term has two or more code points (its shard holds them all). */
const matches = (term: string, token: string) => token === term || (Array.from(term).length >= 2 && token.startsWith(term));
const expired = (m: Stored, now: number) => m.expiresAt !== null && m.expiresAt <= now;
/** A listed chat no message was recorded for yet: live and empty; revision 0 is below every derived one (they start at 1). */
const emptyTranscript: Transcript = Object.freeze({ messages: Object.freeze([]), focus: -1, revision: '0', sequence: 0 });

/** missing -> []; off-schema -> throws (fail closed, never overwritten). */
function readManifest(store: SearchStore): Conversation[] {
  const v = store.get(searchNamespace, manifestRecordId);
  if (v === undefined) return [];
  if (!isObject(v) || !keysAre(v, ['format', 'conversations']) || v.format !== manifestFormat || !Array.isArray(v.conversations)
    || v.conversations.length > maxConversations) throw refused();
  const list = v.conversations as unknown[];
  if (!list.every((c) => isObject(c) && keysAre(c, ['id', 'segments']) && ident(c.id) && time(c.segments) && c.segments <= maxSegments)
    || new Set(list.map((c) => (c as Conversation).id)).size !== list.length) throw refused();
  return list as Conversation[];
}
function readSegment(store: SearchStore, n: number, s: number, conversationId: string): Segment {
  const v = store.get(searchNamespace, historyRecordId(n, s));
  if (v === undefined) return { format: historyFormat, conversationId, messages: [] };
  if (!isObject(v) || !keysAre(v, ['format', 'conversationId', 'messages']) || v.format !== historyFormat || v.conversationId !== conversationId
    || !Array.isArray(v.messages) || v.messages.length > segmentSize || !(v.messages as unknown[]).every(validSlot)) throw refused();
  return v as Segment;
}
function readShard(store: SearchStore, shard: number): Map<string, string> {
  const v = store.get(searchNamespace, indexRecordId(shard));
  if (v === undefined) return new Map();
  if (!isObject(v) || !keysAre(v, ['format', 'postings']) || v.format !== indexFormat || !Array.isArray(v.postings)
    || !(v.postings as unknown[]).every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && p[0] !== '' && p[0].length <= maxTokenLength
      && typeof p[1] === 'string' && locatorList.test(p[1]))) throw refused();
  const map = new Map(v.postings as [string, string][]);
  if (map.size !== (v.postings as unknown[]).length) throw refused();
  return map;
}
const validInput = (m: unknown): m is MessageInput => isObject(m) && ident(m.conversationId) && ident(m.id) && time(m.at) && typeof m.outgoing === 'boolean'
  && typeof m.text === 'string' && m.text.length <= maxTextLength && (m.expiresAt === null || time(m.expiresAt)) && (m.quote === undefined || m.quote === null || ident(m.quote))
  && (m.viewOnce === undefined || typeof m.viewOnce === 'boolean') && (m.preview === undefined || m.preview === null || validPreview(m.preview))
  && (m.sending === undefined || (m.sending === true && m.outgoing === true))
  && (m.system === undefined || m.system === null || (time(m.system) && m.text === '' && m.expiresAt === null && !m.quote && m.viewOnce !== true && !m.preview && !m.sending));

/** Transcript revisions are numbered across every search instance of the process (a relink composes a new one), so a
 * revision a renderer or boundary saw is never reused for other messages. */
let revisions = 0;

export function createMessageSearch(ports: SearchPorts): MessageSearch {
  let queue: Promise<unknown> = Promise.resolve();
  // A full acknowledgement scan also locates the remaining pending texts. After restart the outbox has no document
  // kinds: every absent receipt target must not scan the same history again. Keep only pending ids, never content.
  let sendingLocations: { store: SearchStore; chats: Map<string, Map<string, number>> } | null = null;
  // MSGR-11.85-DESKTOP: the last few chats' ids -> history segment, each from editMessage's complete walk of that chat (see there),
  // keyed by its segment count and last segment's record token; ids only, never content.
  type EditIds = { segments: number; token: symbol; ids: Map<string, number> };
  let editIds: { store: SearchStore; chats: Map<string, EditIds> } | null = null;
  const maxEditChats = 4;
  // `generation` moves once each write (successful or not) has finished, so a derive cached before or during it is dropped.
  let generation = 0;
  // MSGR-11.161-DESKTOP: a write forgets only the chats it names (`touches`), so another chat's receive between post-restart
  // receipt acks costs no rescan; a writer of unknown scope ('all': expiry sweeps) and a failed write forget every chat. An
  // acknowledgement ('ack') only clears markers, so it keeps them.
  const serial = <T>(work: () => Promise<T>, touches: 'ack' | 'all' | readonly unknown[] = 'all'): Promise<T> => {
    const next = queue.then(async () => {
      if (touches === 'all') sendingLocations = null;
      else if (touches !== 'ack') for (const id of touches) sendingLocations?.chats.delete(String(id));
      try { return await work(); } catch (error) { sendingLocations = null; throw error; } finally { generation++; ports.changed?.(); }
    });
    queue = next.catch(() => undefined); return next;
  };
  // MSGR-13.10-DESKTOP: the last chat derived (its live messages sorted, with their refs). The renderer re-derives the open
  // chat's newest window every second; while nothing was written, the store is the same and no timer has passed, that is
  // served from here instead of re-reading, re-sorting and re-digesting the whole history. `until` is the earliest expiresAt
  // among the cached messages: from then on one of them is excluded, so the chat is derived again. `revision` moves only
  // when a re-derive yields different messages (a write to another chat re-derives this one unchanged, keeping it), and
  // `located` keeps the manifest lookup (a chat's number and segment count) under the same store + generation, so an
  // unchanged re-derive reads no record at all; `framed` keeps the last window built from the cache.
  // MSGR-14.4-DESKTOP: `byId` (built on the first quote resolution of a derive) maps a live id to its index, so a quote is
  // resolved against exactly the live set this derive shows: a deleted, pruned or expired original resolves to nothing, and
  // since the live set changing is what moves `revision`, a disappeared original repaints its quoting rows (no extra state).
  type Derived = { store: SearchStore; generation: number; manifestToken: symbol | undefined; token: symbol; id: string; segments: number;
    live: Sequenced[]; refs: string[]; byRef: Map<string, number>; until: number; revision: number; sequence: number; byId?: Map<string, number> };
  // MSGR-11.163-DESKTOP: lifecycle of the decrypted live arrays: at most maxDerived chats; an entry a write (or another store /
  // manifest) made stale is dropped by the next derive; everything goes with the store in release() (MSGR-11.76-DESKTOP).
  const derived = new Map<string, Derived>(), maxDerived = 4;
  // MSGR-11.163-DESKTOP: each chat's last revision with the sha-256 of what it showed (ids + digests, never text), kept past the
  // derive LRU, so a chat evicted by reading four others keeps its revision when it re-derives unchanged (no full row refetch).
  const shown = new Map<string, { digest: string; revision: number }>(), maxShown = 1024;
  const digestOf = (live: readonly Stored[]) => live.reduce((h, m) => h.update(JSON.stringify([m.id, m.at, m.text, m.outgoing, m.editedAt, m.sending, m.reactions])),
    createHash('sha256')).digest('base64');
  let located: { store: SearchStore; generation: number; manifestToken: symbol | undefined; ref: string; n: number; c: Conversation } | null = null;
  let framed: { revision: number; sequence: number; focusRef: string | null; result: Transcript } | null = null;
  const readable = () => (ports.linked() ? ports.store() : null);
  const writable = () => { const store = ports.store(); if (!store) throw new Error('device store closed'); return store; };
  /** Reads every shard a postings change touches, applies it, and returns the records to write (nothing written yet). */
  const reindex = (store: SearchStore, changes: Map<number, Map<string, { add: string[]; drop: Set<string> }>>) => {
    const out: [number, Map<string, string>][] = [];
    for (const [shard, tokens] of changes) {
      const postings = readShard(store, shard);
      for (const [token, { add, drop }] of tokens) {
        const kept = (postings.get(token)?.split(' ') ?? []).filter((l) => !drop.has(l)).concat(add);
        if (kept.length) postings.set(token, kept.join(' ')); else postings.delete(token);
      }
      out.push([shard, postings]);
    }
    return out;
  };
  const change = (changes: Map<number, Map<string, { add: string[]; drop: Set<string> }>>, token: string) => {
    const shard = shardOf(token), tokens = changes.get(shard) ?? new Map<string, { add: string[]; drop: Set<string> }>();
    changes.set(shard, tokens);
    const entry = tokens.get(token) ?? { add: [], drop: new Set<string>() };
    tokens.set(token, entry);
    return entry;
  };
  const writeAll = async (store: SearchStore, segments: Map<string, Segment>, shards: [number, Map<string, string>][], manifest: Conversation[] | null) => {
    for (const [id, segment] of segments) await store.put(searchNamespace, id, segment);
    for (const [shard, postings] of shards) await store.put(searchNamespace, indexRecordId(shard), { format: indexFormat, postings: [...postings] });
    if (manifest) await store.put(searchNamespace, manifestRecordId, { format: manifestFormat, conversations: manifest });
  };
  const markSentBatch = (messages: readonly Pick<MessageInput, 'conversationId' | 'id'>[]) => serial(async () => {
    if (!Array.isArray(messages) || messages.length > maxBatch || !messages.every((m) => isObject(m) && ident(m.conversationId) && ident(m.id))) throw refused();
    if (messages.length === 0) return 0;
    const targets = new Map<string, Set<string>>();
    for (const m of messages) {
      const ids = targets.get(m.conversationId) ?? new Set<string>(); ids.add(m.id); targets.set(m.conversationId, ids);
    }
    const store = writable(), manifest = readManifest(store), segments = new Map<string, Segment>(), now = ports.now();
    if (sendingLocations?.store !== store) sendingLocations = { store, chats: new Map() };
    let marked = 0;
    for (const [n, c] of manifest.entries()) {
      const ids = targets.get(c.id);
      if (!ids) continue;
      const known = sendingLocations.chats.get(c.id), locations = known ?? new Map<string, number>();
      const selected = known ? [...new Set([...ids].flatMap((id) => { const s = known.get(id); return s === undefined ? [] : [s]; }))].sort((a, b) => b - a)
        : Array.from({ length: c.segments }, (_, i) => c.segments - i - 1);
      // Newest first keeps live text acks cheap. Only a COMPLETE scan can prove later receipt targets absent; a known
      // pending text still re-reads and validates its segment before clearing anything, including after expiry/deletion.
      for (const s of selected) {
        const segment = readSegment(store, n, s, c.id);
        for (const [slot, m] of segment.messages.entries()) {
          if (!known && isLive(m) && m.sending === true) locations.set(m.id, s);
          if (!ids.delete(m.id) || !isLive(m) || expired(m, now) || m.sending !== true) continue;
          const { sending: _sending, ...sent } = m;
          segment.messages[slot] = sent; marked++;
          locations.delete(m.id);
          segments.set(historyRecordId(n, s), segment);
        }
        if (!known && s === 0) sendingLocations.chats.set(c.id, locations);
        if (ids.size === 0) break;
      }
    }
    // Validate every selected segment before writing any, and seal each changed segment only once. No index changes.
    await writeAll(store, segments, [], null);
    return marked;
  }, 'ack');
  /** Tombstones the slots `pick` selects (all reads first), removing each message's postings; resolves to how many. */
  const tombstone = async (store: SearchStore, targets: readonly { n: number; c: Conversation }[], pick: (m: Stored) => boolean, one: boolean, ids: string[] = [],
    beforeWrite?: () => Promise<void>, limit = Number.MAX_SAFE_INTEGER) => {
    const segments = new Map<string, Segment>(), changes = new Map<number, Map<string, { add: string[]; drop: Set<string> }>>();
    const bound = one ? 1 : limit;
    let removed = 0;
    scan: for (const { n, c } of targets) {
      for (let s = 0; s < c.segments; s++) {
        const segment = readSegment(store, n, s, c.id);
        segment.messages.forEach((m, slot) => {
          if (removed >= bound) return;
          if (!isLive(m) || !pick(m)) return;
          segment.messages[slot] = { id: m.id };
          const loc = locator(m.at, n, s, slot);
          for (const token of tokenize(m.text)) change(changes, token).drop.add(loc);
          segments.set(historyRecordId(n, s), segment); removed++; ids.push(m.id);
        });
        if (removed >= bound) break scan;
      }
    }
    if (removed === 0) return 0;
    const shards = reindex(store, changes);
    await beforeWrite?.();
    // The tombstone lands before the index changes: a query re-verifies the slot, so a failed index write still hides it.
    await writeAll(store, segments, shards, null);
    return removed;
  };

  /** The chat's live messages (cached, see above); 'empty' for a chat with no history yet; null when unreadable/unknown. Throws on off-schema. */
  const derive = (ref: string): Derived | 'empty' | null => {
    const store = readable();
    if (!store) { derived.clear(); shown.clear(); located = null; framed = null; return null; }
    if (!isRef(ref)) return null;
    const manifestToken = store.recordToken?.(searchNamespace, manifestRecordId);
    if (located === null || located.store !== store || located.generation !== generation || located.manifestToken !== manifestToken || located.ref !== ref) {
      const manifest = readManifest(store), n = manifest.findIndex((c) => chatRef(c.id) === ref), c = manifest[n];
      // MSGR-14.1-DESKTOP: a chat with no history yet is an empty transcript (its first sent or received message then
      // moves the revision), not an unknown one; whether the chat is listed at all is the boundary's decision.
      if (!c) return 'empty';
      located = { store, generation, manifestToken, ref, n, c };
    }
    const { n, c } = located, now = ports.now();
    // MSGR-19.3-DESKTOP: the last few chats derived are kept by id, so an in-app notification's read of another chat neither
    // evicts the open chat's derive nor moves its revision (which would make the renderer re-fetch its whole window).
    let cached = derived.get(c.id) ?? null;
    if (cached === null || cached.store !== store || cached.generation !== generation || cached.manifestToken !== manifestToken
      || cached.segments !== c.segments || now >= cached.until) {
      const live: Sequenced[] = [];
      let sequence = 0;
      for (let s = 0; s < c.segments; s++) {
        const messages = readSegment(store, n, s, c.id).messages;
        sequence = s * segmentSize + messages.length;
        for (const [slot, m] of messages.entries()) if (isLive(m) && !expired(m, now)) live.push({ ...m, sequence: s * segmentSize + slot + 1 });
      }
      live.sort((a, b) => a.at - b.at || byText(a.id, b.id));
      const until = live.reduce((min, m) => (m.expiresAt !== null && m.expiresAt < min ? m.expiresAt : min), Infinity);
      const digest = digestOf(live), prior = shown.get(c.id), revision = prior?.digest === digest ? prior.revision : ++revisions;
      shown.delete(c.id); shown.set(c.id, { digest, revision });
      for (const id of shown.keys()) { if (shown.size <= maxShown) break; shown.delete(id); }
      const refs = live.map((m) => messageRef(c.id, m.id));
      cached = { store, generation, manifestToken, token: Symbol(), id: c.id, segments: c.segments, live, refs,
        byRef: new Map(refs.map((r, i) => [r, i])), until, revision, sequence };
    }
    for (const [id, d] of derived) if (d.store !== store || d.generation !== generation || d.manifestToken !== manifestToken) derived.delete(id);
    derived.delete(c.id); derived.set(c.id, cached);
    for (const id of derived.keys()) { if (derived.size <= maxDerived) break; derived.delete(id); }
    return cached;
  };
  /** One transcript message; its quote (if any) resolved against the same derive's live set, never from a stored copy. A
   * view-once original never resolves (unavailable, no text), however live it still is. */
  const view = (d: Derived, m: Sequenced, ref: string): TranscriptMessage => {
    let quote: TranscriptQuote | null = null;
    if (m.quote !== undefined) {
      const byId = d.byId ??= new Map(d.live.map((x, i) => [x.id, i])), i = byId.get(m.quote), original = i === undefined ? undefined : d.live[i];
      quote = Object.freeze(original && original.viewOnce !== true ? { id: m.quote, messageRef: d.refs[i as number] as string, text: original.text }
        : { id: m.quote, messageRef: null, text: '' });
    }
    return Object.freeze({ messageRef: ref, id: m.id, at: m.at, sequence: m.sequence, text: m.text, outgoing: m.outgoing, edited: m.editedAt !== undefined, quote,
      expiresAt: m.expiresAt,
      quotable: m.viewOnce !== true && m.system === undefined, preview: m.preview ?? null, reactions: m.reactions ?? null, system: m.system ?? null,
      ...(m.sending === true ? { sending: true as const } : {}) });
  };

  return Object.freeze({
    query: (text: string, scope: Readonly<{ chatRef?: string }> = {}) => {
      const none: readonly SearchHit[] = Object.freeze([]);
      if (typeof text !== 'string' || text.length > maxQueryLength) return none;
      const terms = tokenize(text, maxQueryTokens);
      if (terms.length === 0) return none;
      try {
        const store = readable();
        if (!store) return none;
        const manifest = readManifest(store);
        let only: number | null = null;
        if (scope.chatRef !== undefined) {
          only = isRef(scope.chatRef) ? manifest.findIndex((c) => chatRef(c.id) === scope.chatRef) : -1;
          if (only < 0) return none;
        }
        const shards = new Map<number, Map<string, string>>();
        const sets = terms.map((term) => {
          const shard = shardOf(term), postings = shards.get(shard) ?? readShard(store, shard);
          shards.set(shard, postings);
          const found = new Set<string>();
          for (const [token, list] of postings) {
            if (!matches(term, token)) continue;
            for (const l of list.split(' ')) if (only === null || l.split('.')[1] === String(only)) found.add(l);
          }
          return found;
        }).sort((a, b) => a.size - b.size);
        let found = sets[0] ?? new Set<string>();
        for (const other of sets.slice(1)) found = new Set([...found].filter((l) => other.has(l)));
        // Newest first by a plain string sort (fixed-width time prefix); only the locators actually visited are parsed.
        const ordered = [...found].sort().reverse();
        const segments = new Map<string, Segment>(), hits: SearchHit[] = [], now = ports.now();
        for (const text of ordered) {
          if (hits.length >= maxResults) break;
          const l = parse(text);
          const c = manifest[l.n];
          if (!c || l.s >= c.segments) continue;
          const id = historyRecordId(l.n, l.s), segment = segments.get(id) ?? readSegment(store, l.n, l.s, c.id);
          segments.set(id, segment);
          const m = segment.messages[l.slot];
          if (!m || !isLive(m) || m.at !== l.at || expired(m, now)) continue;
          const own = tokenize(m.text);
          if (!terms.every((term) => own.some((token) => matches(term, token)))) continue;
          hits.push(Object.freeze({ chatRef: chatRef(c.id), messageRef: messageRef(c.id, m.id), at: m.at, text: m.text }));
        }
        return Object.freeze(hits);
      } catch { return none; }
    },
    transcript: (ref: string, focusRef: string | null) => {
      try {
        const d = derive(ref);
        if (d === null || d === 'empty') return d === null ? null : emptyTranscript;
        if (framed !== null && framed.revision === d.revision && framed.sequence === d.sequence && framed.focusRef === focusRef) return framed.result;
        const { live, refs } = d, at = focusRef === null ? -1 : refs.indexOf(focusRef);
        const start = at < 0 ? Math.max(0, live.length - maxTranscript)
          : Math.max(0, Math.min(at - Math.floor(maxTranscript / 2), live.length - maxTranscript));
        const messages = live.slice(start, start + maxTranscript).map((m, i) => view(d, m, refs[start + i] as string));
        const result: Transcript = Object.freeze({ messages: Object.freeze(messages), focus: at < 0 ? -1 : at - start, revision: String(d.revision), sequence: d.sequence });
        framed = { revision: d.revision, sequence: d.sequence, focusRef, result };
        return result;
      } catch { return null; }
    },
    quotable: (ref: string, focusRef: string) => {
      try {
        const d = isRef(focusRef) ? derive(ref) : null;
        if (d === null || d === 'empty') return null;
        const i = d.byRef.get(focusRef), m = i === undefined ? undefined : d.live[i];
        return m && m.viewOnce !== true && m.system === undefined ? view(d, m, focusRef) : null;
      } catch { return null; }
    },
    liveToken: (ref: string) => {
      try { const d = derive(ref); return d === null ? null : d === 'empty' ? null : d.token; } catch { return null; }
    },
    recordMessageHistory: (batch: readonly MessageInput[]) => serial(async () => {
      if (!Array.isArray(batch) || batch.length === 0 || batch.length > maxBatch || !batch.every(validInput)) throw new Error('history refused');
      const store = writable();
      const manifest = readManifest(store).map((c) => ({ ...c })), numbers = new Map(manifest.map((c, n) => [c.id, n]));
      const grouped = new Map<string, MessageInput[]>();
      for (const m of batch) { const list = grouped.get(m.conversationId); if (list) list.push(m); else grouped.set(m.conversationId, [m]); }
      const segments = new Map<string, Segment>(), changes = new Map<number, Map<string, { add: string[]; drop: Set<string> }>>();
      let added = 0;
      for (const [conversationId, messages] of grouped) {
        let n = numbers.get(conversationId);
        if (n === undefined) {
          if (manifest.length >= maxConversations) throw new Error('history refused');
          n = manifest.push({ id: conversationId, segments: 0 }) - 1; numbers.set(conversationId, n);
        }
        const c = manifest[n] as Conversation, known = new Set<string>();
        let last: Segment | null = null;
        for (let s = 0; s < c.segments; s++) { last = readSegment(store, n, s, conversationId); for (const m of last.messages) known.add(m.id); }
        for (const m of messages) {
          // A known id (live, deleted or pruned) is never stored again: a re-delivered deleted message stays deleted.
          if (known.has(m.id)) continue;
          known.add(m.id);
          if (!last || last.messages.length >= segmentSize) {
            if (c.segments >= maxSegments) throw new Error('history refused');
            last = { format: historyFormat, conversationId, messages: [] }; c.segments++;
          }
          const s = c.segments - 1, slot = last.messages.length;
          last.messages.push({ id: m.id, at: m.at, outgoing: m.outgoing, text: m.text, expiresAt: m.expiresAt, ...(m.quote ? { quote: m.quote } : {}),
            ...(m.viewOnce === true ? { viewOnce: true as const } : {}), ...(m.preview ? { preview: { url: m.preview.url, title: m.preview.title, description: m.preview.description } } : {}),
            ...(typeof m.system === 'number' ? { system: m.system } : {}), ...(m.sending === true ? { sending: true as const } : {}) });
          segments.set(historyRecordId(n, s), last);
          const loc = locator(m.at, n, s, slot);
          for (const token of tokenize(m.text)) change(changes, token).add.push(loc);
          added++;
        }
      }
      if (added === 0) return 0;
      await writeAll(store, segments, reindex(store, changes), manifest);
      return added;
    }, Array.isArray(batch) ? batch.map((m) => m?.conversationId) : 'all'),
    markSent: async (conversationId: string, id: string) => (await markSentBatch([{ conversationId, id }])) > 0,
    markSentBatch,
    editMessage: (conversationId: string, id: string, text: string, editedAt: number, outgoing: boolean) => serial(async () => {
      if (!ident(conversationId) || !ident(id) || typeof text !== 'string' || text.trim() === '' || text.length > maxTextLength || !time(editedAt)
        || typeof outgoing !== 'boolean') throw new Error('edit refused');
      const store = writable(), manifest = readManifest(store), n = manifest.findIndex((c) => c.id === conversationId), c = manifest[n], now = ports.now();
      if (!c) return false;
      // MSGR-11.85-DESKTOP: segments hold arrival order, not `at` order (a history-archive or late message lands after newer ones), so no
      // age bound can end the walk early. Instead a walk that missed remembers the chat's ids -> segment; ids are only ever
      // appended to the last segment (tombstones keep theirs), so while the chat's segment count and last segment are unchanged a
      // forged id reads nothing and a known one reads only its own segment. Other chats' writes (and the manifest) never touch them.
      const token = store.recordToken?.(searchNamespace, historyRecordId(n, c.segments - 1));
      if (editIds?.store !== store) editIds = { store, chats: new Map() };
      const entry = editIds.chats.get(c.id);
      const known = entry !== undefined && token !== undefined && entry.segments === c.segments && entry.token === token ? entry.ids : null;
      if (known) { editIds.chats.delete(c.id); editIds.chats.set(c.id, entry as EditIds); }
      const order = known ? (known.has(id) ? [known.get(id) as number] : []) : Array.from({ length: c.segments }, (_, i) => c.segments - 1 - i), seen = new Map<string, number>();
      let refused = false;
      // Newest segment first: every edit path is bounded to a target under 24 h old, so it is almost always in the last one or two.
      for (const s of order) {
        const segment = readSegment(store, n, s, c.id), slot = refused ? -1 : segment.messages.findIndex((m) => m.id === id), m = segment.messages[slot];
        if (!known) segment.messages.forEach((x) => seen.set(x.id, s));
        if (m === undefined) continue;
        // A tombstoned, expired, other-direction or not-newer target changes nothing (a replayed or older edit converges). A first
        // walk still completes, so the refused id (and every other) is remembered rather than walked to again on each call.
        if (!isLive(m) || expired(m, now) || m.system !== undefined || m.outgoing !== outgoing || m.text === text
          || (m.editedAt !== undefined && !(editedAt > m.editedAt
          || (editedAt === m.editedAt && Buffer.compare(Buffer.from(text, 'utf8'), Buffer.from(m.text, 'utf8')) > 0)))) {
          if (known) return false;
          refused = true; continue;
        }
        const changes = new Map<number, Map<string, { add: string[]; drop: Set<string> }>>(), loc = locator(m.at, n, s, slot);
        for (const token of tokenize(m.text)) change(changes, token).drop.add(loc);
        for (const token of tokenize(text)) change(changes, token).add.push(loc);
        // MSGR-14.4-DESKTOP: an edit keeps the message's quote reference and view-once mark (key order: quote, viewOnce, editedAt);
        // MSGR-14.16-DESKTOP: it drops a link preview card, whose url belonged to the old text.
        segment.messages[slot] = { id: m.id, at: m.at, outgoing: m.outgoing, text, expiresAt: m.expiresAt, ...(m.quote !== undefined ? { quote: m.quote } : {}),
          ...(m.viewOnce === true ? { viewOnce: true as const } : {}), editedAt, ...(m.reactions ? { reactions: m.reactions } : {}), ...(m.sending ? { sending: true as const } : {}) };
        // The segment lands before the index: a query re-verifies the slot's text, so a failed index write never surfaces the old text.
        await writeAll(store, new Map([[historyRecordId(n, s), segment]]), reindex(store, changes), null);
        // An in-place edit moves no id: a remembered chat stays valid across its own write.
        const moved = store.recordToken?.(searchNamespace, historyRecordId(n, c.segments - 1));
        if (known && entry && moved !== undefined) entry.token = moved;
        return true;
      }
      if (!known && token !== undefined) {
        editIds.chats.delete(c.id); editIds.chats.set(c.id, { segments: c.segments, token, ids: seen });
        for (const key of editIds.chats.keys()) { if (editIds.chats.size <= maxEditChats) break; editIds.chats.delete(key); }
      }
      return false;
    }, [conversationId]),
    reactToMessage: (conversationId: string, id: string, reactor: string, emoji: string | null, at: number) => serial(async () => {
      if (!ident(conversationId) || !ident(id) || !(emoji === null || typeof emoji === 'string') || !time(at)) throw new Error('reaction refused');
      const store = writable(), manifest = readManifest(store), n = manifest.findIndex((c) => c.id === conversationId), c = manifest[n];
      for (let s = (c?.segments ?? 0) - 1; c && s >= 0; s--) {
        const segment = readSegment(store, n, s, c.id), slot = segment.messages.findIndex((m) => m.id === id), m = segment.messages[slot];
        if (m === undefined) continue;
        // A tombstoned (deleted / pruned) or expired message never gains a reaction: refused, nothing written (no prune write either).
        if (!isLive(m) || expired(m, ports.now()) || m.system !== undefined) return 'refused' as const;
        const reactions = nextReactions(m.reactions, reactor, emoji ?? '', at);
        if (typeof reactions === 'string') return reactions;
        const { reactions: _old, sending, ...rest } = m;
        segment.messages[slot] = { ...rest, reactions, ...(sending ? { sending: true as const } : {}) };
        await writeAll(store, new Map([[historyRecordId(n, s), segment]]), [], null);
        return 'applied' as const;
      }
      return 'refused' as const;
    }, [conversationId]),
    deleteMessage: (conversationId: string, id: string) => serial(async () => {
      if (!ident(conversationId) || !ident(id)) throw new Error('delete refused');
      const store = writable(), manifest = readManifest(store), n = manifest.findIndex((c) => c.id === conversationId), c = manifest[n];
      if (!c) return false;
      return (await tombstone(store, [{ n, c }], (m) => m.id === id, true)) > 0;
    }, [conversationId]),
    holders: (conversationIds: readonly string[], id: string) => serial(async () => {
      if (!Array.isArray(conversationIds) || !conversationIds.every(ident) || !ident(id)) throw new Error('delete refused');
      const store = writable(), out: string[] = [];
      // Newest segment first, stopping at the id (a slot is never re-used); a chat without it is still read whole (no id index).
      for (const [n, c] of readManifest(store).entries()) if (conversationIds.includes(c.id)) for (let s = c.segments - 1; s >= 0; s--) {
        const m = readSegment(store, n, s, c.id).messages.find((x) => x.id === id);
        if (m) { if (isLive(m)) out.push(c.id); break; }
      }
      return Object.freeze(out);
    }, []),
    deleteConversation: (conversationId: string) => serial(async () => {
      if (!ident(conversationId)) throw new Error('delete refused');
      const store = writable(), manifest = readManifest(store), n = manifest.findIndex((c) => c.id === conversationId), c = manifest[n], ids: string[] = [];
      if (!c) return Object.freeze([]);
      // Every live message (expired ones too: their text is still stored) is tombstoned and its postings dropped, in one write.
      await tombstone(store, [{ n, c }], () => true, false, ids);
      return Object.freeze(ids.map((id) => messageRef(c.id, id)));
    }, [conversationId]),
    pruneExpired: () => serial(async () => {
      const store = writable(), now = ports.now();
      return tombstone(store, readManifest(store).map((c, n) => ({ n, c })), (m) => expired(m, now), false);
    }),
    // MSGR-14.9-DESKTOP: the same tombstoning, one write, after a read-only pass that ranks each affected chat's incoming
    // messages newest first (so the sweep can take exactly the expired ones' share out of the chat's unread count).
    sweepExpired: (beforeWrite?: (messages: readonly PrunedMessage[]) => Promise<void>, limit = Number.MAX_SAFE_INTEGER) => serial(async () => {
      if (!time(limit)) throw refused();
      if (limit === 0) return Object.freeze([]);
      const store = writable(), now = ports.now(), targets: { n: number; c: Conversation }[] = [], out: PrunedMessage[] = [];
      for (const [n, c] of readManifest(store).entries()) {
        if (out.length === limit) break;
        const all: Stored[] = [];
        for (let s = 0; s < c.segments; s++) for (const m of readSegment(store, n, s, c.id).messages) if (isLive(m)) all.push(m);
        if (!all.some((m) => expired(m, now))) continue;
        targets.push({ n, c });
        const ranks = new Map(all.filter((m) => !m.outgoing && m.system === undefined)
          .sort((a, b) => b.at - a.at || byText(b.id, a.id)).map((m, i) => [m.id, i]));
        for (const m of all) {
          if (out.length === limit) break;
          if (expired(m, now)) out.push(Object.freeze({ conversationId: c.id, messageRef: messageRef(c.id, m.id), incomingRank: ranks.get(m.id) ?? null }));
        }
      }
      const removed = Object.freeze(out);
      // ONE shared reindex/writeAll across every conversation, even when they share tokens or shard prefixes.
      // Both passes select in history order, so the bound preserves exactly the refs retained by beforeWrite.
      await tombstone(store, targets, (m) => expired(m, now), false, [], beforeWrite ? () => beforeWrite(removed) : undefined, removed.length);
      return removed;
    }),
    settled: async () => { await queue.catch(() => undefined); },
    // MSGR-11.76-DESKTOP: derive() purges only when it runs unreadable, and after an unlink nothing runs it until a chat is
    // opened again, so the wipe purges explicitly; expiry and write invalidation are unchanged.
    release: () => { derived.clear(); shown.clear(); located = null; framed = null; sendingLocations = null; editIds = null; },
  });
}
