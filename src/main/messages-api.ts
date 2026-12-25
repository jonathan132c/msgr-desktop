import type { RecordingStep, RecordingSend } from './recording-publication.js';
import type { DeliveredEnvelope, GroupOutgoingMessage, OutgoingMessage, SendAnswer } from './delivery-codec.js';
import type { CallDocument } from './call-codec.js';
import type { LinkedEvent } from './account-sync-codec.js';
import type { EmitResult } from './account-sync.js';
import type { DraftPort } from './account-sync-reducers.js';
import type { Chats } from './chats.js';
import type { PeerSessions } from './link-native.js';
import type { PeerAttachment } from './attachments-codec.js';
import type { PeerGroupDisband, PeerGroupKey, PeerReaction, PeerScreenshotLock, PeerScreenshotPolicy, PeerStory, ReceiptType, TypingAction } from './messages-codec.js';
import type { LinkPreviews } from './link-preview.js';
import type { Mailbox } from './outbox.js';
import type { ReactResult } from './reactions.js';
import type { PinLane } from './pins.js';
import type { Receipts } from './receipts.js';
import type { SafetyGate } from './safety-numbers.js';
import type { MessageSearch } from './search.js';
import type { Ready, SyncPorts } from './sync.js';

/**
 * messages.ts's public surface (its constants, ports and the Messages interface), split out unchanged for the size gate;
 * messages.ts re-exports all of it, so every caller still imports from messages.js.
 *
 * Encrypted 1:1 and group text (MSGR-14.1-DESKTOP), main process only, over the shared Signal wire contracts (msgr-ios
 * docs/content-schema.md: MSGR-4.6-IOS text, MSGR-6.3-IOS group sender keys, MSGR-7.3-IOS sentSync). The renderer reaches it
 * only through messages-boundary.ts by the chat list's opaque row refs; no aci, conversation id or key ever crosses.
 *   - send: the relayed row ref is re-derived against the chats listed NOW (chats.ts members()); the text is written to the
 *     on-device history (search.ts recordMessageHistory, id <own aci>:<timestamp>) and the chat's activity first, the
 *     chat's draft cleared, then the canonical padded text is sealed with the PEER session (link-native.ts peerSessions) to
 *     every device of the persisted per-peer set (initially device 1) and queued as ONE PUT /v1/messages/<peer aci> outbox
 *     entry (envelope type prekey / ciphertext, id prefix message-). A session is installed only from a GET
 *     /v1/keys/<peer aci>/<deviceId> bundle, under the peer's pinned identity. The set is corrected only from the server's
 *     409 (missing added, extra dropped) / 410 (stale re-installed) answers to OUR entries, with a bounded immediate
 *     re-send; the refused entry stays parked like any parked send. A text that could not be sealed or queued (offline when a
 *     session must be installed) is retained in this module's sealed record and re-sent on resume() (every authenticated
 *     (re)connect) and after any 200 answer; one whose peer bundle is refused (a changed identity) is retired then, so it
 *     never blocks the texts behind it. Finally the account's other devices get the published MSGR-7.3-IOS sentSync
 *     through account-sync.ts emit (Note to Self: the sentSync only).
 *   - group send (MSGR-6.3-IOS over MSGR-6.1-SERVER PUT /v1/groups/:id/messages): only to a synced, unblocked group this
 *     account is an active member of (else `unsupported`, nothing written). The roster is ALWAYS the synced group's active
 *     members; the group route's 409/410 answers to OUR group entries correct only those members' device sets (a member left
 *     with no device is persisted in `absent`), never add an aci the synced group lacks. Every member device
 *     that does not yet hold this device's sender key first gets the senderKeyDistribution 1:1 (the peer path above, so a
 *     session is installed only from a bundle under the pinned identity; recorded in `distributed`, dropped for a device a
 *     410 names); then the padded text is groupEncrypt-ed ONCE and queued as ONE group outbox entry addressing every device
 *     of every active member (this account's other devices included, as the server requires; this device omitted), envelope
 *     type `ciphertext`, registration ids from the held session (else the device's bundle). Only a member device that
 *     processed the hand-off can open it. 409 (missing added, extra dropped; an aci with every device extra leaves the
 *     roster) / 410 (stale: re-handed-off) correct it with the same bounded re-send; offline it is retained like a 1:1 text.
 *     MSGR-6.13-DESKTOP: a group attachment (sendAttachment) takes this same lane: the document names the group (msgr-ios
 *     MSGR-6.12-IOS), ONE upload was made before it, and it is groupEncrypt-ed ONCE into ONE batch addressing every active
 *     member device but this one (messages-policy.ts attachmentDestination).
 *     MSGR-6.20-DESKTOP: an ACCEPTED group text or attachment also emits msgr-ios's MSGR-6.19-IOS group sentSync (group-sent-sync.ts)
 *     to this account's other devices, never to this one. Named gaps: no sender-key hand-off to this account's own devices (so
 *     they cannot open the group batch itself, only that copy), and an attachment copy writes no row on a receiver; sender-key
 *     rotation on a member's removal is the group-management ticket's.
 *   - receive: every pushed envelope of type prekey / ciphertext (or typing: MSGR-14.23-DESKTOP; or story: MSGR-23.4-DESKTOP, its story handed to stories.ts accept(), never a row) the delivery session persisted (the encrypted inbox is
 *     the durable source; own replay cursor + bounded guid window, as sync.ts) is authorized BEFORE decryption: never from
 *     this account's own aci (own devices use `sync`, sync.ts), never from a blocked peer, and only from a peer this
 *     computer knows (a direct conversation, a pending request's peer, or an active member of a synced, unblocked group: the
 *     1:1 sender-key hand-off); a group envelope only from an active member of that synced, unblocked group. A refusal
 *     before decryption writes nothing. Then libsignal decrypts it (`identity` vs `decrypt`, distinct; a group message whose
 *     sender-key distribution id is not its group tag is `decrypt`); a text lands in the history of ITS chat
 *     (id <sender aci>:<timestamp>, so a redelivery under a new guid, a replay or a resent entry renders once) and the
 *     chat's activity (unread + 1); a senderKeyDistribution is stored only for a synced, unblocked group the sender is an
 *     active member of (else `unknown-sender`); anything else is `unsupported`. MSGR-14.10-DESKTOP: an attachment document goes
 *     to the `attachments` sink (its pointers, sealed) before its row, downloading unasked only for an accepted or locally
 *     started chat (a pending request's file waits for an explicit Try again); sendAttachment() sends one 1:1 through the same
 *     sealed path as a text (no sentSync: no published own-device kind carries an attachment). MSGR-6.13-DESKTOP: one naming
 *     a group (`groupId`) is applied ONLY from an envelope tagged with that same group, after the authorization above (a
 *     non-member, an unknown group or a pending member is refused before decryption, nothing written); a document naming
 *     another group, none in a group envelope, or a group in a 1:1 envelope is `unsupported` after decryption (only the
 *     guid is recorded: no pointer, no row). A group attachment earns no 1:1 delivery receipt.
 *   - drafts: per chat in outbox.ts msgr-drafts/1, by row ref, on every save; the chat's latest draft also leaves as ONE
 *     desktop-PROPOSED draftSync (account-sync-codec.ts, msgr-linked-draft-v1) through emit once typing paused for
 *     draftSyncIdleMs (injected timer), at once on a switch to another chat or a clear, stamped past the stored version.
 *   - typing (MSGR-14.3-DESKTOP; when and whether to signal is typing.ts's): typing() seals one content-schema.md typing
 *     document to a listed, unblocked DIRECT chat's peer devices as ONE batch sealed as a text, every item (re-sends too) tagged
 *     envelope type `typing`, never prekey/ciphertext, so the relay never wakes the peer for it (MSGR-14.23-DESKTOP) (accepted rows only, so
 *     never to a message request), but EPHEMERAL: it leaves only through the delivery session's sendNow (never the persisted
 *     outbox, never `sends`/`outbound`; sealed on the lane, its round trip awaited only after the lane is released), a 409/410 corrects the device set with the same bounded immediate re-send, and a
 *     failed or refused send is gone, so no later reconnect, flush or 200 can send it. MSGR-14.18-DESKTOP: seal() re-checks the
    switch, the listed direct row and the block on the lane right before each seal (re-send too; chats.ts typingMayLeave, MSGR-11.104-DESKTOP), and drops it on any change. A received typing document (a typing-tagged envelope of either byte form, or an older peer's prekey/ciphertext one; a typing tag on any other document is `unsupported`), authorized before decryption like a text, goes to the `typing` port with its chat;
 *     a received text from that sender ends it (`stopped`). MSGR-22.3-DESKTOP: a group row's typing carries its groupId and
 *     leaves through the group form (sender-key hand-offs, ONE groupSeal, every item tagged `typing`, sendNow group: true),
 *     re-checked on the lane (chats.ts typingMayLeaveGroup + own active membership) before the seal and any 409/410 re-send;
 *     a received groupId typing goes only to that synced group's conversation from an active member (messages-group.ts
 *     groupTypingConversation; an unknown group, a non-member or another group's envelope changes nothing), never a 1:1 one.
 *   - receipts (MSGR-14.2-DESKTOP): a decrypted `receipt` from an authorized 1:1 sender goes to receipts.ts applyPeer (in a
 *     group envelope it is `unsupported`); each NEW text recorded from a peer whose direct chat is listed (accepted, so never
 *     a pending request) is acknowledged with ONE `delivery` receipt per peer per handled batch (not preference gated, as
 *     iOS); sendReceipt() is the one way a receipt leaves: the 1:1 path above under its own unique stamp, retained offline.
 *   - quotes (MSGR-14.4-DESKTOP): send(rowRef, text, quoteRef) re-derives the opaque quoteRef against the SAME listed chat's
 *     live history (search.ts quotable() -> quotes.ts quoteOf(); none = refused whole, nothing written or sent); the quote's
 *     text is taken from the history here, written into the sealed text (1:1 and group) and the sentSync content alike; a
 *     received text's quote is recorded as the quoted id only (search.ts `quote`), never its repeated text.
 *   - edits (MSGR-14.6-DESKTOP; the rules are message-edit.ts's): edit() re-derives the target from the encrypted history (own,
 *     live, under 24 h on the injected clock; else refused whole or `expired`), replaces its text in place (search.ts
 *     editMessage), seals the content-schema `edit` document through the same 1:1 outbox path as a text (Note to Self: none),
 *     then emits the published sentSync edit; a received 1:1 edit applies only to the envelope sender's own message.
 *   - reactions (MSGR-14.5-DESKTOP; the rules and the send lane are reactions.ts's): react() = sendReaction() over this lane; a
 *     received 1:1 reaction is the envelope sender's, applied only to a live message of its own chat (applyPeerReaction), then handed with its outcome to the optional `reactionNotify` port (MSGR-19.6-DESKTOP); MSGR-14.8-DESKTOP pins likewise (pins.ts over pinLane(), applyPeerPin).
 *   - link previews (MSGR-14.16-DESKTOP; the policy is link-preview.ts's): every send consumes the chat's staged card (`previews`
 *     take: only while its url is still the text's first https link; a group text never carries one) into the sealed text and
 *     the sentSync content; a received card is recorded (sanitized, search.ts `preview`) only when its url is one of the body's links.
 * All session use runs on the initial sync's serial queue (`exclusive`), never nested in an emit. Nothing logs.
 */
export { legacyMessagesNamespace, legacyMessagesRecordId, maxGroups, maxPeers, maxRetained, maxRoster, messagesFormat, messagesNamespace, messagesRecordId,
  readMessagesProgress } from './messages-progress.js';
/** Every message outbox entry id starts with this; answered() acts only on such entries. */
export const messageIdPrefix = 'message-';
export const maxImmediateResends = 4, rememberedSends = 64, rememberedEnvelopes = 256;
export const messageRefusals = Object.freeze(['foreign-sender', 'unknown-sender', 'blocked', 'identity', 'decrypt', 'malformed', 'unsupported',
  'session-failed', 'foreign-identity', 'network', 'unavailable'] as const);
export type MessageRefusal = (typeof messageRefusals)[number];
/** MSGR-15.2-DESKTOP `held`: written and retained unsealed, a previously verified peer's identity changed (released by Accept). */
export type SendState = 'queued' | 'waiting' | 'held' | 'unsupported' | 'unavailable';
export type SendResult = Readonly<{ state: SendState; messageRef: string }>;
/** MSGR-14.6-DESKTOP: `expired` = an own message at/after its 24 h edit window (nothing written or sent). */
export type EditResult = Readonly<{ state: SendState | 'expired' }>;
/** At most this many GET /v1/keys bundle fetches of one group send are in flight (a failure wastes at most one window). */
export const bundleConcurrency = 8;
/** A retained text that last failed offline is not re-tried by a 200-triggered drain for this long (doubling to the cap); a reconnect retries it once. */
export const offlineRetryMs = 30_000, maxOfflineRetryMs = 600_000;
/** MSGR-11.79-DESKTOP: one that last failed for another reason (no peer session layer, a seal that failed: kind `other`) waits likewise, doubling to the cap; a reconnect retries it once. */
export const failedRetryMs = 30_000, maxFailedRetryMs = 600_000;
/**
 * MSGR-11.79-DESKTOP: a send's FIRST attempt waits at most this long for a GET /v1/keys session bundle (injected timer); past it the
 * text is retained (`waiting`), the send answers and the lane is freed, while the fetch goes on and, once it brings a bundle,
 * re-tries that text on the lane with the fetched bundle (no second request).
 */
export const firstFetchWaitMs = 2000;
/** A chat's draft syncs once the user paused typing this long (or at once on a switch to another chat or a clear). */
export const draftSyncIdleMs = 3000, typingSendDeadlineMs = 10_000; // MSGR-11.134-DESKTOP: one typing round trip's own deadline (sendStaged)
export interface MessagePorts extends Pick<SyncPorts, 'context' | 'store' | 'fetchBundle' | 'received' | 'now' | 'timer'> {
  enqueue(input: Parameters<SyncPorts['enqueue']>[0] & { commit?: RecordingStep }): Promise<unknown>;
  learnedProfile?(aci: string, key: string): Promise<void>;
  /** The peer session layer for this linked device over this store (link-native.ts peerSessions), or null. */
  peers(ready: Ready): PeerSessions | null;
  /** MSGR-14.6-DESKTOP: editMessage + transcript serve edits (absent: an edit is `unavailable`, a received one dropped). */
  history(): (Pick<MessageSearch, 'recordMessageHistory' | 'quotable'> & Partial<Pick<MessageSearch, 'deleteMessage' | 'editMessage' | 'transcript' | 'reactToMessage' | 'markSent' | 'markSentBatch'>>) | null;
  /** MSGR-22.3-DESKTOP: `typingMayLeaveGroup` is the group typing re-check (absent = a group typing never leaves, fail closed). */
  chats(): (Pick<Chats, 'members' | 'typingMayLeave' | 'recordConversationActivity' | 'activity'> & Partial<Pick<Chats, 'typingMayLeaveGroup'>>) | null;
  mailbox(): (Pick<Mailbox, 'saveDraft' | 'drafts'> & Partial<Pick<Mailbox, 'history'>>) | null;
  /** account-sync.ts emit: a change made here, applied locally then sent to this account's other devices. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** The initial sync's serial queue (sync.ts exclusive). */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** MSGR-14.10-DESKTOP: where a received 1:1 attachment pointer lands (attachments.ts), before its history row; null = refused. */
  attachments?(): AttachmentSink | null;
  /**
   * MSGR-14.3-DESKTOP delivery.ts sendNow: one EPHEMERAL sealed batch sent once, now, never written to the persisted outbox; the
   * server's answer, or null when nothing was sent. REQUIRED: a typing document has no other way out (never `enqueue`).
   * MSGR-22.3-DESKTOP: `group: true` = a group typing batch (destinationAci the groupId, items carry their member aci), group route.
   */
  sendNow(input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[]; group?: true }): Promise<SendAnswer | null>;
  /** MSGR-14.3-DESKTOP typing.ts received(): an authorized peer's typing in the chat `conversationId` (`sentAt`: its envelope time). */
  typing(conversationId: string, senderAci: string, action: TypingAction, sentAt: number): void;
  /** MSGR-14.2-DESKTOP: where a peer's decrypted receipt is applied (receipts.ts); absent, a receipt is `unavailable`. */
  receipts?(): Pick<Receipts, 'applyPeer'> | null;
  /** MSGR-15.2-DESKTOP safety-numbers.ts: holds every 1:1 seal to a changed, previously verified peer; records the change it sees. */
  safety?(): SafetyGate | null;
  /** MSGR-14.16-DESKTOP link-preview.ts: take() consumes the chat's staged card, only while its url is still the text's first https link. */
  previews?(): Pick<LinkPreviews, 'take'> | null;
  /** MSGR-19.6-DESKTOP reaction-notify.ts reacted(): every decrypted 1:1 peer reaction that was not dropped, with applyPeerReaction()'s outcome (it decides whether to notify). */
  reactionNotify?(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, outcome: 'applied' | 'unchanged'): void;
  /** MSGR-16.6-DESKTOP: one FRESH incoming message was recorded (record()'s `fresh !== 0`: never a duplicate, a deleted message, an edit, a reaction, typing or an imported history); message-notify.ts re-derives everything it shows from storage. Must not throw. */
  messageNotify?(conversationId: string, authorAci: string, timestamp: number, mentioned: boolean): void;
  /**
   * MSGR-23.7-DESKTOP story-reply.ts receivedStoryReaction(): a decrypted 1:1 reaction with `story: true`, never a reactions-table entry or a
   * reaction notification; `dropped` (also when absent) = `unsupported`. storyExcerpt(): the first line (or Photo / Video) of this account's OWN
   * held story posted at `timestamp`, '' when none is held, stored with a received text whose storyContext names this account.
   */
  storyReaction?(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction): Promise<'applied' | 'unchanged' | 'dropped'>;
  storyExcerpt?(timestamp: number): string;
  /** MSGR-15.9-DESKTOP call.ts received(): a decrypted `call` step from the envelope sender of an ACCEPTED, unblocked direct chat (any 1:1 envelope type; never a group copy), with its envelope timestamp; never recorded as a message row. Absent = `unsupported`. */
  calls?(senderAci: string, doc: CallDocument, sentAt: number): void;
  /** MSGR-23.4-DESKTOP stories.ts accept(): where a decrypted story goes (its acceptance rule is there; null = kept or dropped silently); absent = `unavailable`. */ stories?(): { accept(aci: string, story: PeerStory, groupTag: string | null): Promise<MessageRefusal | null> } | null;
  /**
   * MSGR-33.14-DESKTOP group-disband.ts received(): where a decrypted groupDisband goes (messages-group.ts handOffDocument), after
   * authorize-before-decrypt. It records no history, activity, receipt or request; it only journals a check of the relay (null =
   * accepted or dropped; `unsupported` inside a group envelope). Absent = `unavailable`.
   */
  groupDisband?(): { received(senderAci: string, doc: PeerGroupDisband, groupTag: string | null): Promise<MessageRefusal | null> } | null;
  /**
   * MSGR-15.5-DESKTOP groups-join.ts: a link joiner's journal. keyOffered() takes a decrypted 1:1 groupKey (messages-group.ts
   * handOffDocument; it journals the candidate and verifies it against the relay record before anything is applied), pending(senderAci)
   * names the journalled groups for that sender (none past maxJoinOnlySenders distinct senders): messages-policy.ts authorizeEnvelope
   * admits an otherwise unknown sender's 1:1 envelope ONLY while it is non-empty (and then only for a groupKey). Absent = `unavailable` / nobody admitted.
   */
  groupJoins?(): { keyOffered(senderAci: string, doc: PeerGroupKey): Promise<MessageRefusal | null>; pending(senderAci?: string): readonly string[] } | null;
  /**
   * MSGR-33.11-DESKTOP screenshot-compose.ts: REQUIRED (a composition that left it out would silently never apply a requirement, relay a
   * lock or stamp a text; null = not available yet, which sends nothing and refuses a received document as `unavailable`).
   */
  screenshots(): ScreenshotsPort | null;
}
/**
 * MSGR-33.11-DESKTOP: what messages.ts hands the screenshot service, all after authorize-before-decrypt. `received` / `lockReceived` take a
 * 1:1 envelope's document only (messages-group.ts handOffDocument refuses a group-tagged one `unsupported` first); `relearn` is a text
 * that restated the sender's requirement; `ownRequired(peer)` is whether this account requires the peer, stamped on every outgoing 1:1 text.
 */
export interface ScreenshotsPort {
  received(aci: string, doc: PeerScreenshotPolicy): Promise<'applied' | 'unchanged'>;
  lockReceived(aci: string, deviceId: number, doc: PeerScreenshotLock): Promise<'applied' | 'unchanged'>;
  relearn(aci: string, timestamp: number): Promise<void>;
  ownRequired(peerAci: string): boolean;
}
/**
 * Records one received attachment message's pointers under its opaque message ref (idempotent: a redelivery changes nothing).
 * `auto` (required): the chat is accepted or locally started, so the download may start unasked; false = recorded only.
 */
export interface AttachmentSink {
  received(messageRef: string, doc: PeerAttachment, auto: boolean): Promise<void>;
  /** MSGR-14.6-DESKTOP: the message holds an attachment record (sent or received); true on any doubt, so an edit fails closed. */
  holds(messageRef: string): boolean;
}
/**
 * MSGR-23.20-DESKTOP: one story's way out, used by stories-post.ts only. seal(): the padded story document (the caller's bytes,
 * never zeroed or retained here) sealed on the lane to every device of `aci` messages.ts knows (sessions installed first, as a
 * text's), each item tagged `story`; null when it cannot be (no session layer, not linked, this account's own aci, a blocked
 * peer, a held identity change, offline bundle fetch). correct(): a 409/410 answer applied to that peer's device set exactly as
 * a message's (messages-policy.ts correctDirectDevices), true when it changed (re-seal and re-send). send(): delivery.ts sendNow
 * (ephemeral, never the outbox; null when offline).
 */
export type StoryLane = Readonly<{
  seal(aci: string, doc: Buffer): Promise<Readonly<{ messages: readonly OutgoingMessage[]; devices: readonly number[] }> | null>;
  correct(aci: string, answer: SendAnswer): Promise<boolean>;
  /**
   * MSGR-23.10-DESKTOP (story-lane.ts): a story to a GROUP the way a group text is sealed: this device's sender key 1:1 to each member
   * device lacking it (documents of kind senderKeyDistribution, never a story), then `doc` groupEncrypt-ed ONCE into the batch of group
   * items, every one tagged `story`. null when not ready, when this account is not an active member of the unblocked synced group, or
   * when a seal fails or a safety-number hold applies. Nothing is queued, retained or counted; `doc` is never zeroed or kept; `timestamp`
   * is the story's, which the 1:1 hand-offs carry.
   */
  sealGroup(groupId: string, doc: Buffer, timestamp: number): Promise<Readonly<{ messages: readonly GroupOutgoingMessage[] }> | null>;
  /** MSGR-23.10-DESKTOP: a group send's 409/410 applied to the group's device sets (messages-group.ts correctGroupDevices); true when it changed (re-seal and re-send). */
  correctGroup(groupId: string, answer: SendAnswer): Promise<boolean>;
  send: MessagePorts['sendNow'];
}>;
export interface Messages {
  /** Sends `text` to the listed chat `rowRef` (MSGR-14.4-DESKTOP: quoting its live message `quoteRef`, '' = none); throws on an unknown ref or quote, an empty/oversized text (refused whole). */
  send(rowRef: string, text: string, quoteRef?: string): Promise<SendResult>;
  /**
   * MSGR-14.10-DESKTOP: sends the attachment document `encode` builds for the message's (timestamp, timer) to the listed chat
   * `rowRef` through the same sealed outbox path as a text (409/410-corrected, retained offline); `recorded` runs with the
   * message ref before the history row is written. MSGR-6.13-DESKTOP: `encode` also gets the group's id (null for a direct
   * chat), which the document must carry; a group goes through the group lane (ONE group batch). Note to Self, a group this
   * account is not an active member of, a blocked chat and a voice recording to a group are `unsupported`.
   */
  sendAttachment(rowRef: string, caption: string, encode: (timestamp: number, timer: number, groupId: string | null) => Buffer,
    recorded: (messageRef: string) => Promise<void>, recording?: RecordingSend, expiryCap?: number): Promise<SendResult>;
  /**
   * MSGR-6.13-DESKTOP: true ONLY when the listed chat `rowRef` is known not to take an attachment now (attachmentDestination:
   * Note to Self, a group this account left or is pending in, a blocked chat), so attachments.ts refuses BEFORE any upload. False
   * when not ready, stopped or `rowRef` is unknown: those keep sendAttachment's own `unavailable` / refused answers.
   */
  attachmentRefused(rowRef: string): boolean;
  /** MSGR-14.6-DESKTOP: replaces the text of this account's message `messageRef` in the listed chat `rowRef`; throws on any doubt. */
  edit(rowRef: string, messageRef: string, text: string): Promise<EditResult>;
  /** MSGR-14.5-DESKTOP (reactions.ts sendReaction): reacts to (or `remove`s this account's reaction to) the live message `messageRef` of the listed chat `rowRef`; throws on any doubt. */
  react(rowRef: string, messageRef: string, emoji: string, remove: boolean): Promise<ReactResult>;
  /** MSGR-14.8-DESKTOP: the 1:1 send lane pins.ts seals its content-schema pin documents through (this path's queue, stamps and block rule). */ pinLane(): PinLane;
  /** MSGR-23.20-DESKTOP: the lane stories-post.ts fans a story out through (seal per peer device as envelope type `story`, the shared 409/410 correction, sendNow). */ storyLane(): StoryLane;
  /** The chat's saved draft ('' when none); null when `rowRef` is not a chat listed now. */
  draft(rowRef: string): string | null;
  /** Saves (or clears with '') the chat's draft and syncs it; throws on an unknown ref or an oversized text. */
  saveDraft(rowRef: string, text: string): Promise<boolean>;
  /** MSGR-14.3-DESKTOP: seals one typing document to the listed direct chat `rowRef` and sends it now (ephemeral); false when it did not reach the relay. */
  typing(rowRef: string, action: TypingAction): Promise<boolean>;
  /** MSGR-15.9-DESKTOP: seals one call step to every device of the unblocked peer `peerAci` and sends it now (envelope type `call`, ephemeral: never the outbox, never retained; a 409/410 corrects and re-sends it like a typing item); false when it did not reach the relay. */
  callSignal(peerAci: string, doc: CallDocument): Promise<boolean>;
  /** Where an applied draftSync lands (account-sync.ts drafts port). */
  draftPort(): DraftPort;
  /** Replays every not-yet-handled message envelope of the inbox (after the persisted cursor). */
  start(): Promise<void>;
  /** The delivery session's hook: one envelope persisted to the inbox. */
  received(envelope: DeliveredEnvelope): void;
  /** The delivery session's hook: the server's answer to one flushed entry (only our message- entries count; `group` = a group batch). */
  answered(entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer): void;
  /** Re-sends retained texts (main.ts: on every authenticated (re)connect). */
  resume(): Promise<void>;
  /** MSGR-14.2-DESKTOP: one receipt to an unblocked direct peer; true when queued, false when retained (offline) or refused. */
  sendReceipt(peerAci: string, type: ReceiptType, timestamps: readonly number[]): Promise<boolean>;
  refusals(): Readonly<Record<MessageRefusal, number>>;
  settled(): Promise<void>;
  stop(): void;
}
