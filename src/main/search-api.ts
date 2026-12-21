import type { RecordingStep, RecordingBatch } from './recording-publication.js';
import type { Namespace } from './device-store.js';
import type { SlotReactions } from './reactions.js';

/**
 * search.ts's public types (MSGR-13.3-DESKTOP), split out unchanged for the size gate and re-exported by search.ts, so
 * callers are unchanged. The module contract, its constants and the implementation stay in search.ts.
 */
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
/**
 * MSGR-23.7-DESKTOP: the story a text replies to (a text row only; absent = a plain text, so an older slot reads as before). `authorAci`
 * and `timestamp` name the story (the author is the OTHER person for an outgoing reply, this account for an incoming one); `excerpt` is
 * the story's first line, 'Photo' or 'Video' for the sender, the own story's excerpt resolved at write time for a receiver ('' when it
 * was not held here). Never indexed; goes with the message's tombstone.
 */
export type StoredStory = Readonly<{ authorAci: string; timestamp: number; excerpt: string }>;
/** MSGR-14.9-DESKTOP: `system` (optional) marks a timer-change system row: the chat's new timer in seconds (0 = off). Such a
 * slot carries no text (never indexed, never searched), never expires, and is never quoted, edited or reacted to. */
export type MessageInput = Readonly<{ conversationId: string; id: string; at: number; outgoing: boolean; text: string; expiresAt: number | null; quote?: string | null;
  viewOnce?: boolean; preview?: StoredPreview | null; system?: number | null; sending?: true; story?: StoredStory | null;
  /** MSGR-15.6-DESKTOP: a notice system row ("You added Mara"): text '', never indexed, incoming, never expires, never quoted, edited or reacted to. */
  notice?: string | null }>;
/** MSGR-14.9-DESKTOP: one message the sweep removed. `incomingRank` is its position among the chat's incoming (non-system)
 * stored messages, newest first (0 = newest), read before the sweep wrote anything; null for an outgoing one. */
export type PrunedMessage = Readonly<{ conversationId: string; messageRef: string; incomingRank: number | null }>;
/** MSGR-33.14-DESKTOP: one message purgeConversation removed (its opaque ref, and its id the account-state keys are named by). */
export type PurgedMessage = Readonly<{ messageRef: string; id: string }>;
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
  system: number | null;
  /** MSGR-15.6-DESKTOP: a notice system row's sentence, else null. */
  notice: string | null;
  /** MSGR-23.7-DESKTOP: the story this text replies to (read time resolves its quote words), else null. */
  story: StoredStory | null }>;
/** `sequence` is the whole chat's append frontier, including slots outside the window and tombstones. `focus` is the
 * index of the asked-for message in `messages`, -1 when none was asked for or it is gone. `revision` is
 * opaque and cheap: equal revisions of one chat derive the same messages (it moves only when what they show changed).
 * MSGR-34.3-DESKTOP: `before` is the send time of the live message just before the window (null = the window starts at the
 * conversation's first message), the previous message of row 0 for the time-gap rule (time-gaps.ts). */
export type Transcript = Readonly<{ messages: readonly TranscriptMessage[]; focus: number; revision: string; sequence: number; before: number | null }>;
export interface SearchStore {
  get(namespace: Namespace, id: string): unknown;
  put(namespace: Namespace, id: string, value: unknown, batch?: RecordingBatch): Promise<void>;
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
  /** MSGR-33.11-DESKTOP: `messageRef` is a LIVE message of the chat `chatRef`, view-once and system rows included (the lock's lookup); builds no view. */
  holds(chatRef: string, messageRef: string): boolean;
  /** MSGR-15.15-DESKTOP: holds() for several refs of ONE chat, over ONE derive that is never cached (a poll never evicts the open chat's);
   * null when the chat could not be read (unlinked, closed, off-schema), so a caller never takes that for a dead row. */
  holdsMany(chatRef: string, messageRefs: readonly string[]): readonly boolean[] | null;
  /** MSGR-15.15-DESKTOP: ONE chat's change stamp: element-wise equal stamps of a chat mean its history records were not rewritten since, so
   * every holds() answer still stands. Built from the chat's manifest slot and its segments' record tokens (no segment read, nothing
   * decrypted); a store without record tokens stamps with every history write instead. null when unreadable or the ref is malformed. */
  chatStamp(chatRef: string): readonly unknown[] | null;
  /** Main-process only: identity of the current live derive (store, writes and natural expiry); builds no transcript window. */
  liveToken(chatRef: string): symbol | null;
  /** The typed production writer of message history and its index; resolves to how many messages were new. */
  recordMessageHistory(messages: readonly MessageInput[], commitRecording?: RecordingStep): Promise<number>;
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
  /** MSGR-33.14-DESKTOP: which of `messageIds` any conversation still holds live (ONE read-only pass over every chat, on the write queue). */
  liveIds(messageIds: readonly string[]): Promise<readonly string[]>;
  /**
   * MSGR-13.7-DESKTOP Delete (this device only): tombstones EVERY live message of `conversationId` and drops their postings (the
   * explicit delete's machinery, so a re-delivered or re-imported id is never stored again); resolves to the removed messages'
   * opaque refs (the attachment records keyed by them go next), [] for a conversation with no history.
   */
  deleteConversation(conversationId: string, through?: number,
    beforeWrite?: (removed: readonly string[]) => Promise<void>): Promise<readonly string[]>;
  /**
   * MSGR-33.14-DESKTOP (group-wipe.ts): deleteConversation, then the chat leaves no history record at all: its manifest slot is kept
   * with 0 segments (numbering is append-only) and every `search-history-<n>-<s>` record is set to null, descending, so a re-run after
   * a failure finds whatever is left. `beforeWrite` runs after validation, before any destructive write, on the search queue (must
   * not call search writers) with each live message's ref and id, so the wipe journals them first. Idempotent; resolves to the
   * messages this call removed ([] when none), nothing logged.
   */
  purgeConversation(conversationId: string, beforeWrite?: (removed: readonly PurgedMessage[]) => Promise<void>): Promise<readonly PurgedMessage[]>;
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
