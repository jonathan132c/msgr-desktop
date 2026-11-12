import { maxBatchMessages, maxDeviceId, maxGroupMessages, type DeliveredEnvelope, type GroupOutgoingMessage, type OutgoingMessage,
  type SendAnswer } from './delivery-codec.js';
import type { DraftScope, LinkedEvent } from './account-sync-codec.js';
import type { EmitResult } from './account-sync.js';
import { acceptedPeers, draftKey, messageKey, readAccountState, type DraftPort } from './account-sync-reducers.js';
import type { ChatMember, Chats } from './chats.js';
import type { PeerSessions } from './link-native.js';
import type { PeerAttachment } from './attachments-codec.js';
import { decodePeerDocument, encodeDistribution, encodeEdit, encodeReceipt, encodeText, encodeTyping, linkPreviewValue, maxReceiptTimestamps, maxSendLength,
  type ReceiptType, type TypingAction } from './messages-codec.js';
import { receivedCard, storedCard, type LinkPreviews } from './link-preview.js';
import { applyPeerEdit, findEditTarget, validEditText } from './message-edit.js';
import { activeIn, devicesOf, membersOf, needInstall, rosterOf, sendableGroup, windowed } from './messages-group.js';
import { accountVersions, blockDecides, blockedDirect, typingMayLeave, type AccountVersions } from './messages-policy.js';
import { device, emptyProgress as empty, isGroupItem, maxGroups, maxPeers, maxRetained, maxRoster, messagesRecordId, readMessagesProgress, sameItem, type Outbound,
  type Progress, type Retained, type RetainedGroup } from './messages-progress.js';
import { maxDraftLength, type Mailbox } from './outbox.js';
import { quoteOf } from './quotes.js';
import { applyPeerReaction, replayOwnReaction, sendReaction, type ReactLane, type ReactResult } from './reactions.js';
import { applyPeerPin, type PinLane } from './pins.js';
import type { Receipts } from './receipts.js';
import type { SafetyGate } from './safety-numbers.js';
import { messageRef, type MessageSearch, type StoredPreview } from './search.js';
import type { WireBundle } from './sync-codec.js';
import { readApplied, syncNamespace, type Ready, type SyncPorts } from './sync.js';

/**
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
 *     Named gaps: no sentSync (the published MSGR-7.3-IOS inventory has no group destination), and this account's other
 *     devices get no hand-off of this device's sender key (no own-device kind carries one), so the phone receives the copy
 *     the server requires but cannot open it; sender-key rotation on a member's removal is the group-management ticket's.
 *   - receive: every pushed envelope of type prekey / ciphertext (or typing: MSGR-14.23-DESKTOP) the delivery session persisted (the encrypted inbox is
 *     the durable source; own replay cursor + bounded guid window, as sync.ts) is authorized BEFORE decryption: never from
 *     this account's own aci (own devices use `sync`, sync.ts), never from a blocked peer, and only from a peer this
 *     computer knows (a direct conversation, a pending request's peer, or an active member of a synced, unblocked group: the
 *     1:1 sender-key hand-off); a group envelope only from an active member of that synced, unblocked group. A refusal
 *     before decryption writes nothing. Then libsignal decrypts it (`identity` vs `decrypt`, distinct; a group message whose
 *     sender-key distribution id is not its group tag is `decrypt`); a text lands in the history of ITS chat
 *     (id <sender aci>:<timestamp>, so a redelivery under a new guid, a replay or a resent entry renders once) and the
 *     chat's activity (unread + 1); a senderKeyDistribution is stored only for a synced, unblocked group the sender is an
 *     active member of (else `unknown-sender`); anything else is `unsupported`. MSGR-14.10-DESKTOP: a 1:1 attachment document
 *     (never a group one) goes to the `attachments` sink (its pointers, sealed) before its row, downloading unasked only for
 *     an accepted or locally started chat (a pending request's file waits for an explicit Try again); sendAttachment() sends one
 *     1:1 through the same sealed path as a text (no sentSync: no published own-device kind carries an attachment).
 *   - drafts: per chat in outbox.ts msgr-drafts/1, by row ref, on every save; the chat's latest draft also leaves as ONE
 *     desktop-PROPOSED draftSync (account-sync-codec.ts, msgr-linked-draft-v1) through emit once typing paused for
 *     draftSyncIdleMs (injected timer), at once on a switch to another chat or a clear, stamped past the stored version.
 *   - typing (MSGR-14.3-DESKTOP; when and whether to signal is typing.ts's): typing() seals one content-schema.md typing
 *     document to a listed, unblocked DIRECT chat's peer devices as ONE batch sealed as a text, every item (re-sends too) tagged
 *     envelope type `typing`, never prekey/ciphertext, so the relay never wakes the peer for it (MSGR-14.23-DESKTOP) (accepted rows only, so
 *     never to a message request), but EPHEMERAL: it leaves only through the delivery session's sendNow (never the persisted
 *     outbox, never `sends`/`outbound`; sealed on the lane, its round trip awaited only after the lane is released), a 409/410 corrects the device set with the same bounded immediate re-send, and a
 *     failed or refused send is gone, so no later reconnect, flush or 200 can send it. MSGR-14.18-DESKTOP: seal() re-checks the
    switch, the listed direct row and the block on the lane right before each seal (re-send too; messages-policy.ts typingMayLeave), and drops it on any change. A received typing document (a typing-tagged envelope of either byte form, or an older peer's prekey/ciphertext one; a typing tag on any other document is `unsupported`), authorized before decryption like a text, goes to the `typing` port with its chat;
 *     a received text from that sender ends it (`stopped`). Named gap: no group typing is sent (none is published for groups).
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
 *     received 1:1 reaction is the envelope sender's, applied only to a live message of its own chat (applyPeerReaction); MSGR-14.8-DESKTOP pins likewise (pins.ts over pinLane(), applyPeerPin).
 *   - link previews (MSGR-14.16-DESKTOP; the policy is link-preview.ts's): every send consumes the chat's staged card (`previews`
 *     take: only while its url is still the text's first https link; a group text never carries one) into the sealed text and
 *     the sentSync content; a received card is recorded (sanitized, search.ts `preview`) only when its url is one of the body's links.
 * All session use runs on the initial sync's serial queue (`exclusive`), never nested in an emit. Nothing logs.
 */
export { maxGroups, maxPeers, maxRetained, maxRoster, messagesFormat, messagesRecordId, readMessagesProgress } from './messages-progress.js';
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
/** A chat's draft syncs once the user paused typing this long (or at once on a switch to another chat or a clear). */
export const draftSyncIdleMs = 3000, typingSendDeadlineMs = 10_000; // MSGR-11.134-DESKTOP: one typing round trip's own deadline (sendStaged)
export interface MessagePorts extends Pick<SyncPorts, 'context' | 'store' | 'fetchBundle' | 'enqueue' | 'received' | 'now' | 'timer'> {
  /** The peer session layer for this linked device over this store (link-native.ts peerSessions), or null. */
  peers(ready: Ready): PeerSessions | null;
  /** MSGR-14.6-DESKTOP: editMessage + transcript serve edits (absent: an edit is `unavailable`, a received one dropped). */
  history(): (Pick<MessageSearch, 'recordMessageHistory' | 'quotable'> & Partial<Pick<MessageSearch, 'editMessage' | 'transcript' | 'reactToMessage'>>) | null;
  chats(): Pick<Chats, 'members' | 'recordConversationActivity' | 'activity'> | null;
  mailbox(): Pick<Mailbox, 'saveDraft' | 'drafts'> | null;
  /** account-sync.ts emit: a change made here, applied locally then sent to this account's other devices. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** The initial sync's serial queue (sync.ts exclusive). */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** MSGR-14.10-DESKTOP: where a received 1:1 attachment pointer lands (attachments.ts), before its history row; null = refused. */
  attachments?(): AttachmentSink | null;
  /**
   * MSGR-14.3-DESKTOP delivery.ts sendNow: one EPHEMERAL sealed batch sent once, now, never written to the persisted outbox; the
   * server's answer, or null when nothing was sent. REQUIRED: a typing document has no other way out (never `enqueue`).
   */
  sendNow(input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }): Promise<SendAnswer | null>;
  /** MSGR-14.3-DESKTOP typing.ts received(): an authorized peer's typing in the chat `conversationId` (`sentAt`: its envelope time). */
  typing(conversationId: string, senderAci: string, action: TypingAction, sentAt: number): void;
  /** MSGR-14.2-DESKTOP: where a peer's decrypted receipt is applied (receipts.ts); absent, a receipt is `unavailable`. */
  receipts?(): Pick<Receipts, 'applyPeer'> | null;
  /** MSGR-15.2-DESKTOP safety-numbers.ts: holds every 1:1 seal to a changed, previously verified peer; records the change it sees. */
  safety?(): SafetyGate | null;
  /** MSGR-14.16-DESKTOP link-preview.ts: take() consumes the chat's staged card, only while its url is still the text's first https link. */
  previews?(): Pick<LinkPreviews, 'take'> | null;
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
export interface Messages {
  /** Sends `text` to the listed chat `rowRef` (MSGR-14.4-DESKTOP: quoting its live message `quoteRef`, '' = none); throws on an unknown ref or quote, an empty/oversized text (refused whole). */
  send(rowRef: string, text: string, quoteRef?: string): Promise<SendResult>;
  /**
   * MSGR-14.10-DESKTOP: sends the attachment document `encode` builds for the message's (timestamp, timer) to the listed DIRECT
   * chat `rowRef` through the same sealed outbox path as a text (409/410-corrected, retained offline); `recorded` runs with
   * the message ref before the history row is written. A group or Note to Self is `unsupported` (named gaps).
   */
  sendAttachment(rowRef: string, caption: string, encode: (timestamp: number, timer: number) => Buffer, recorded: (messageRef: string) => Promise<void>): Promise<SendResult>;
  /** MSGR-14.6-DESKTOP: replaces the text of this account's message `messageRef` in the listed chat `rowRef`; throws on any doubt. */
  edit(rowRef: string, messageRef: string, text: string): Promise<EditResult>;
  /** MSGR-14.5-DESKTOP (reactions.ts sendReaction): reacts to (or `remove`s this account's reaction to) the live message `messageRef` of the listed chat `rowRef`; throws on any doubt. */
  react(rowRef: string, messageRef: string, emoji: string, remove: boolean): Promise<ReactResult>;
  /** MSGR-14.8-DESKTOP: the 1:1 send lane pins.ts seals its content-schema pin documents through (this path's queue, stamps and block rule). */ pinLane(): PinLane;
  /** The chat's saved draft ('' when none); null when `rowRef` is not a chat listed now. */
  draft(rowRef: string): string | null;
  /** Saves (or clears with '') the chat's draft and syncs it; throws on an unknown ref or an oversized text. */
  saveDraft(rowRef: string, text: string): Promise<boolean>;
  /** MSGR-14.3-DESKTOP: seals one typing document to the listed direct chat `rowRef` and sends it now (ephemeral); false when it did not reach the relay. */
  typing(rowRef: string, action: TypingAction): Promise<boolean>;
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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A peer envelope this module decrypts: prekey / ciphertext, or (MSGR-14.23-DESKTOP) `typing`, whose bytes are either form. */
const peerEnvelope = (e: DeliveredEnvelope) => e.type === 'prekey' || e.type === 'ciphertext' || e.type === 'typing';
const sortedSet = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);

export function createMessages(ports: MessagePorts): Messages {
  let stopped = false, immediate = 0, lastSent = 0, gap = true, handled: string | null = null;
  const inFlight = new Set<Promise<unknown>>();
  let draftSaves: Promise<unknown> = Promise.resolve();
  const counts = Object.fromEntries(messageRefusals.map((r) => [r, 0])) as Record<MessageRefusal, number>;
  const sent = new Map<string, Outbound>();
  // MSGR-14.3-DESKTOP: typing items: sent through sendNow (never the outbox), re-sent at once after a 409/410 like a text (bounded), never retained.
  const transient = new WeakSet<Outbound>();
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const lane = <T>(work: () => Promise<T>): Promise<T> => (stopped ? Promise.reject(new Error('messages stopped')) : track(ports.exclusive(work)));
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const members = (): readonly ChatMember[] => { try { return ports.chats()?.members() ?? []; } catch { return []; } };
  const member = (rowRef: string) => (typeof rowRef === 'string' && /^[0-9a-f]{32}$/.test(rowRef) ? members().find((m) => m.row.ref === rowRef) ?? null : null);
  const scopeOf = (m: ChatMember, own: string): [DraftScope, string] | null => (m.row.kind === 'group' ? (m.groupId ? ['group', m.groupId] : null)
    : m.row.kind === 'noteToSelf' ? ['noteToSelf', own] : m.aci ? ['direct', m.aci] : null);
  const save = (r: Ready, progress: Progress) => r.store.put(syncNamespace, messagesRecordId, progress);

  // Why the last deliver/deliverGroup returned false: a refused install never succeeds later (retired), offline stops a drain.
  // MSGR-15.2-DESKTOP `held-offline`: held (said `held`) because a candidate-less change's bundle could not be fetched: offline to a drain.
  let failure: 'retire' | 'offline' | 'held' | 'held-offline' | 'other' = 'other';
  const offline = () => failure === 'offline' || failure === 'held-offline';
  const fail = (reason: MessageRefusal, kind: typeof failure = 'other') => { counts[reason]++; failure = kind; return false; };
  type Bundles = Map<string, Promise<WireBundle | null>>;
  const fetchOnce = (r: Ready, bundles: Bundles, aci: string, d: number) => {
    const key = `${aci}.${d}`;
    if (!bundles.has(key)) bundles.set(key, ports.fetchBundle(r.ctx.deviceAuth(), aci, d).catch(() => null));
    return bundles.get(key) as Promise<WireBundle | null>;
  };
  type Sealed = { devices: readonly number[]; messages: OutgoingMessage[]; sends: number };
  const none = (reason: MessageRefusal, kind: typeof failure = 'other'): null => { fail(reason, kind); return null; };
  /** Seals `item` to every device of its peer (installing sessions first); null (with `failure` set) when it cannot. Runs on the lane. */
  async function seal(r: Ready, item: Retained, bundles: Bundles): Promise<Sealed | null> {
    // MSGR-14.18-DESKTOP: a typing item (first send or 409/410 re-send) re-checks the switch, the listed row and the block NOW,
    // on the lane: a change applied since the request drops it silently (never retained, so nothing about it leaves later).
    if (transient.has(item) && !typingMayLeave(r, item.peerAci, members())) { failure = 'other'; return null; }
    const peers = ports.peers(r);
    if (!peers) return none('session-failed');
    const before = readMessagesProgress(r.store), aci = item.peerAci, devices = before.devices[aci] ?? [1], gate = ports.safety?.() ?? null;
    // MSGR-15.2-DESKTOP: every 1:1 seal (text, attachment, edit, receipt, typing, a group hand-off) waits while the peer's change is unaccepted
    // (a group text itself is held in deliverGroup, before any hand-off or groupSeal).
    const hold = gate ? await gate.held(aci) : false;
    if (hold) return none('identity', hold === 'offline' ? 'held-offline' : 'held');
    for (const d of await needInstall(peers, before, aci)) {
      const bundle = await fetchOnce(r, bundles, aci, d);
      if (!bundle) return none('network', 'offline');
      const installed = await peers.install(aci, bundle);
      if (installed === 'foreign-identity' && gate && await gate.changed(aci, bundle.identityKey)) return none('identity', 'held');
      if (installed !== 'installed') return none(installed === 'foreign-identity' ? 'foreign-identity' : 'session-failed', 'retire');
    }
    const doc = Buffer.from(item.doc, 'base64'), messages: OutgoingMessage[] = [];
    for (const d of devices) {
      const sealed = await peers.seal(aci, d, doc);
      if (!sealed) return none('session-failed');
      // MSGR-14.23-DESKTOP: a typing item is tagged `typing` whatever its bytes are (the relay wakes on prekey/ciphertext only).
      messages.push({ destinationDeviceId: d, destinationRegistrationId: sealed.registrationId, type: transient.has(item) ? 'typing' : sealed.type, content: sealed.content });
    }
    doc.fill(0);
    return { devices, messages, sends: before.sends };
  }
  /** Seals `item` to every device of its peer and queues ONE outbox entry; false when nothing could be queued. Runs on the lane. */
  async function deliver(r: Ready, item: Retained, bundles: Bundles = new Map()): Promise<boolean> {
    const s = await seal(r, item, bundles);
    if (!s) return false;
    const aci = item.peerAci, { devices, messages } = s;
    // A typing item's 409/410 re-send (resend, on the lane): staged here, its network wait never holds the lane.
    if (transient.has(item)) { await stageNow(r, item, devices); void sendOrdered(item, messages); return true; }
    const id = `${messageIdPrefix}${item.timestamp}-${s.sends + 1}`;
    try { await ports.enqueue({ id, destinationAci: aci, timestamp: item.timestamp, messages }); } catch { return fail('network', 'offline'); }
    remember(id, item);
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.refresh[aci] = (progress.refresh[aci] ?? []).filter((d) => !devices.includes(d));
    if (progress.refresh[aci].length === 0) delete progress.refresh[aci];
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  /** A sent entry's item, kept (bounded) so its 409/410 answer can re-send it. */
  function remember(id: string, item: Outbound) {
    sent.set(id, item);
    for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) sent.delete(old);
  }
  /**
   * MSGR-14.3-DESKTOP: a typing item leaves through the delivery session's ephemeral sendNow, never the persisted outbox, and
   * touches no retained state (no `sends`, no `outbound`): a failed or refused send is simply gone, so no later reconnect or
   * flush can send it. Sealing and this staging run on the lane (session and progress state); the round trip does NOT
   * (sendStaged, after the lane is released), so a slow relay never holds texts, receipts or inbound decrypts behind a typing
   * signal. Staging remembers the item so a 409/410 answer finds it for the bounded immediate re-send, and records the device
   * refresh its (re)installed sessions satisfied, as a text's enqueue does (protocol state, nothing of typing). Runs on the lane.
   */
  async function stageNow(r: Ready, item: Retained, devices: readonly number[]) {
    const aci = item.peerAci;
    remember(typingId(item), item);
    const progress = readMessagesProgress(r.store), refresh = progress.refresh[aci] ?? [];
    if (refresh.some((d) => devices.includes(d))) {
      const left = refresh.filter((d) => !devices.includes(d));
      if (left.length === 0) delete progress.refresh[aci]; else progress.refresh[aci] = left;
      await save(r, progress);
    }
  }
  const typingId = (item: Retained) => `${messageIdPrefix}typing-${item.timestamp}`;
  /** The staged typing batch's one send, OFF the lane (tracked for stop()). True when it reached the relay: a 200, or a 409/410 whose corrected re-send follows (answered). MSGR-11.134-DESKTOP: false once typingSendDeadlineMs pass unanswered (injected timer, cancelled when the round trip settles first), as a failed send: never retained or re-sent; the round trip stays tracked. */
  function sendStaged(item: Retained, messages: OutgoingMessage[]): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    const trip = track(ports.sendNow({ id: typingId(item), destinationAci: item.peerAci, timestamp: item.timestamp, messages })
      .then((answer) => answer !== null && (answer.kind === 'sent' || answer.kind === 'mismatched-devices' || answer.kind === 'stale-devices'), () => false));
    let cancel = (): void => undefined;
    return Promise.race([trip, new Promise<boolean>((resolve) => { cancel = ports.timer(() => resolve(false), typingSendDeadlineMs); })]).finally(() => cancel());
  }
  /** MSGR-14.17-DESKTOP: one peer's typing round trips (first sends, 409/410 re-sends) START one after another, off the lane; a failed one never blocks the next, nor (MSGR-11.134-DESKTOP) one stalled past its deadline, so a later stopped may then reach the relay before its stalled started: the receiver ignores a started not newer than the sender's last stop (MSGR-14.17-DESKTOP). */
  const typingTail = new Map<string, Promise<boolean>>();
  function sendOrdered(item: Retained, messages: OutgoingMessage[]): Promise<boolean> {
    const aci = item.peerAci, next = track((typingTail.get(aci) ?? Promise.resolve(false)).catch(() => false).then(() => sendStaged(item, messages)));
    typingTail.set(aci, next); void next.finally(() => { if (typingTail.get(aci) === next) typingTail.delete(aci); }).catch(() => undefined);
    return next;
  }
  /**
   * Hands this device's sender key to every member device lacking it (1:1), then queues ONE group entry of the text
   * groupEncrypt-ed once; false when nothing could be queued yet (retained). Runs on the lane.
   */
  async function deliverGroup(r: Ready, item: RetainedGroup): Promise<boolean> {
    const peers = ports.peers(r);
    if (!peers) return fail('session-failed');
    const own = r.ctx.aci, groupId = item.groupId, before = readMessagesProgress(r.store), roster = rosterOf(r, before, groupId);
    const drop = async () => { counts.unsupported++; const p = readMessagesProgress(r.store); p.outbound = p.outbound.filter((o) => !sameItem(o, item)); await save(r, p); return true; };
    if (!roster || roster.length > maxRoster) return drop();
    // MSGR-15.2-DESKTOP: a group text waits (retained, `held`, nothing sealed or sent to anyone) while ANY active member is a
    // previously verified peer whose changed identity is unaccepted, whether or not that member already holds this device's sender key.
    const gate = ports.safety?.() ?? null;
    if (gate) for (const aci of roster) {
      const hold = aci === own ? false : await gate.held(aci);
      if (hold) return fail('identity', hold === 'offline' ? 'held-offline' : 'held');
    }
    // One progress read for the whole roster; the members still lacking this device's sender key get it 1:1. Their bundles
    // are prefetched in a sliding window of bundleConcurrency ahead of the member being handed off (installs and seals stay
    // serial: they rewrite the shared session records), so a member that fails wastes at most one window of fetched bundles.
    const held = new Set(before.distributed[groupId] ?? []), bundles: Bundles = new Map();
    const lacking = roster.filter((aci) => aci !== own && !devicesOf(before, aci).every((d) => held.has(`${aci}.${d}`)));
    const installs: [string, number][] = [], owned = new Map<string, number>();
    for (const aci of lacking) { const ds = await needInstall(peers, before, aci); owned.set(aci, ds.length); for (const d of ds) installs.push([aci, d]); }
    let ahead = 0, handed = 0;
    const skdm = lacking.length > 0 ? await peers.ownDistribution(groupId) : null;
    if (lacking.length > 0 && !skdm) return fail('session-failed');
    for (const aci of lacking) {
      const mine = owned.get(aci) ?? 0;
      for (const end = Math.min(installs.length, handed + Math.max(mine, bundleConcurrency)); ahead < end; ahead++) void fetchOnce(r, bundles, ...(installs[ahead] as [string, number]));
      handed += mine;
      const doc = encodeDistribution(groupId, skdm as string), handoff: Retained = { peerAci: aci, timestamp: item.timestamp, doc: doc.toString('base64') };
      doc.fill(0);
      if (!(await deliver(r, handoff, bundles))) return false;
      const p = readMessagesProgress(r.store), reached = devicesOf(p, aci).map((d) => `${aci}.${d}`);
      p.distributed[groupId] = [...new Set([...(p.distributed[groupId] ?? []), ...reached])].sort();
      await save(r, p);
    }
    const padded = Buffer.from(item.doc, 'base64'), content = await peers.groupSeal(groupId, padded);
    padded.fill(0);
    if (!content) return fail('session-failed');
    const latest = readMessagesProgress(r.store), targets: { aci: string; d: number; registrationId: number | null }[] = [];
    for (const aci of roster) {
      const stale = latest.refresh[aci] ?? [];
      for (const d of devicesOf(latest, aci)) {
        if (aci !== own || d !== r.ctx.deviceId) targets.push({ aci, d, registrationId: stale.includes(d) ? null : await peers.registration(aci, d) });
      }
    }
    // Devices without a held session: their registration ids from bundles fetched bundleConcurrency at a time, not one round trip each.
    const missing = targets.filter((t) => t.registrationId === null);
    const fetched = await windowed(missing, bundleConcurrency, (t) => ports.fetchBundle(r.ctx.deviceAuth(), t.aci, t.d).catch(() => null), (b) => !b);
    if (fetched.length < missing.length || fetched.some((b) => !b)) return fail('network', 'offline');
    missing.forEach((t, i) => { t.registrationId = (fetched[i] as WireBundle).registrationId; });
    const messages: GroupOutgoingMessage[] = targets.map((t) => ({ destinationAci: t.aci, destinationDeviceId: t.d, destinationRegistrationId: t.registrationId as number, type: 'ciphertext', content }));
    if (messages.length > maxGroupMessages) return drop();
    const id = `${messageIdPrefix}group-${item.timestamp}-${latest.sends + 1}`;
    if (messages.length > 0) {
      try { await ports.enqueue({ id, destinationAci: groupId, timestamp: item.timestamp, messages, group: true }); } catch { return fail('network', 'offline'); }
      sent.set(id, item);
      for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) sent.delete(old);
    }
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  /** Seals and queues `item` on the lane, else retains it (re-sent on reconnect / 200): queued or waiting. */
  const queue = (r: Ready, item: Outbound): Promise<SendState> => lane(async () => {
    if (await deliverAny(r, item)) return 'queued' as const;
    await retain(r, item); return failure === 'held' || failure === 'held-offline' ? 'held' as const : 'waiting' as const;
  }).catch(() => 'waiting' as const);
  async function retain(r: Ready, item: Outbound) {
    const progress = readMessagesProgress(r.store);
    if (progress.outbound.some((o) => sameItem(o, item))) return;
    if (progress.outbound.length >= maxRetained) { counts.unavailable++; progress.outbound.shift(); }
    progress.outbound.push(item);
    await save(r, progress);
  }
  // In memory: an item that last failed offline waits until `at` (backoff doubling to maxOfflineRetryMs) before a
  // 200-triggered drain tries it again, so one unreachable device never turns every 200 into a refetch burst.
  const retryAfter = new Map<string, { at: number; wait: number }>();
  const itemKey = (o: Outbound) => (isGroupItem(o) ? `g:${o.groupId}:${o.timestamp}` : `p:${o.peerAci}:${o.timestamp}`);
  async function deliverAny(r: Ready, item: Outbound): Promise<boolean> {
    failure = 'other' as typeof failure;
    const ok = await (isGroupItem(item) ? deliverGroup(r, item) : deliver(r, item)), key = itemKey(item);
    if (ok || !offline()) { retryAfter.delete(key); return ok; }
    const wait = Math.min(retryAfter.has(key) ? (retryAfter.get(key) as { wait: number }).wait * 2 : offlineRetryMs, maxOfflineRetryMs);
    retryAfter.delete(key); retryAfter.set(key, { at: ports.now() + wait, wait });
    for (const old of [...retryAfter.keys()].slice(0, Math.max(0, retryAfter.size - maxRetained))) retryAfter.delete(old);
    return false;
  }
  /**
   * Re-sends retained texts oldest first. One that can never go (its peer's bundle is refused: a changed identity or an
   * uninstallable bundle) is retired, so it neither blocks the texts behind it nor costs a fetch on every 200 / reconnect;
   * one that failed for another reason is skipped; one still cooling down after an offline failure is skipped; offline
   * stops the pass. Runs on the lane.
   */
  async function drain(r: Ready) {
    for (const item of readMessagesProgress(r.store).outbound) {
      if ((retryAfter.get(itemKey(item))?.at ?? 0) > ports.now()) continue;
      if (await deliverAny(r, item)) continue;
      if (offline()) return;
      if (failure === 'retire') { const p = readMessagesProgress(r.store); p.outbound = p.outbound.filter((o) => !sameItem(o, item)); await save(r, p); }
    }
  }
  /** The bounded immediate re-send of a refused entry's item (it reached no device), else it is retained (a typing item never is). */
  async function resend(r: Ready, id: string) {
    const item = sent.get(id);
    if (!item) return;
    if (immediate >= maxImmediateResends) { if (!transient.has(item)) await retain(r, item); return; }
    immediate++;
    if (!(await deliverAny(r, item)) && !transient.has(item)) await retain(r, item);
  }
  /**
   * A group entry's 409/410: the per-account device sets corrected from the {aci, deviceId} lists, ONLY for acis of the
   * synced group's active membership. The relay cannot add a reader: an aci the synced group lacks is ignored (never
   * fetched, handed this device's sender key or addressed); membership changes only through a group sync.
   */
  async function correctGroup(r: Ready, entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer) {
    const progress = readMessagesProgress(r.store), groupId = entry.destinationAci, own = r.ctx.aci, members = new Set(membersOf(r, groupId) ?? []);
    const ours = (a: { aci: string; deviceId: number }) => device(a.deviceId) && members.has(a.aci);
    const held = new Set(progress.distributed[groupId] ?? []), absent = new Set(progress.absent[groupId] ?? []);
    let relevant = false;
    if (answer.kind === 'mismatched-devices') {
      for (const a of (answer.missingAddresses ?? []).filter(ours)) {
        // A member a 409 left with no device starts from the devices the server names, never the default device 1.
        const known = progress.devices[a.aci] ?? (absent.has(a.aci) ? [] : [1]);
        absent.delete(a.aci); relevant = true;
        progress.devices[a.aci] = sortedSet([...known, a.deviceId]).slice(0, maxBatchMessages);
      }
      const extra = new Map<string, number[]>();
      for (const a of (answer.extraAddresses ?? []).filter(ours)) extra.set(a.aci, [...(extra.get(a.aci) ?? []), a.deviceId]);
      for (const [aci, ids] of extra) {
        const kept = devicesOf(progress, aci).filter((d) => !ids.includes(d));
        relevant = true;
        if (kept.length === 0 && aci !== own) absent.add(aci);
        else progress.devices[aci] = kept;
      }
    } else if (answer.kind === 'stale-devices') {
      for (const a of (answer.staleAddresses ?? []).filter(ours)) {
        progress.refresh[a.aci] = sortedSet([...(progress.refresh[a.aci] ?? []), a.deviceId]);
        held.delete(`${a.aci}.${a.deviceId}`); relevant = true;
      }
    }
    // Nothing about a member: nothing to correct, and no re-send a relay could loop on.
    if (!relevant) return;
    progress.distributed[groupId] = [...held].sort();
    if (absent.size > 0) progress.absent[groupId] = [...absent].sort(); else delete progress.absent[groupId];
    await save(r, progress);
    await resend(r, entry.id);
  }
  async function correct(entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) {
    const r = ready();
    if (!r) return;
    if (answer.kind === 'sent') { immediate = 0; await drain(r); return; }
    if (entry.group === true) { await correctGroup(r, entry, answer); return; }
    if (answer.kind !== 'mismatched-devices' && answer.kind !== 'stale-devices') return;
    const progress = readMessagesProgress(r.store), aci = entry.destinationAci, valid = (ids: readonly number[]) => ids.filter(device);
    const devices = progress.devices[aci] ?? [1], refresh = progress.refresh[aci] ?? [];
    let nextDevices = devices, nextRefresh = refresh;
    if (answer.kind === 'mismatched-devices') {
      const extra = new Set(valid(answer.extraDevices)), missing = valid(answer.missingDevices);
      nextDevices = sortedSet([...devices.filter((d) => !extra.has(d)), ...missing]).slice(0, maxBatchMessages);
      nextRefresh = sortedSet([...refresh.filter((d) => !extra.has(d)), ...missing]);
    } else nextRefresh = sortedSet([...refresh, ...valid(answer.staleDevices).filter((d) => devices.includes(d))]);
    if (nextDevices.length === 0) return;
    if (nextDevices.join() === devices.join() && nextRefresh.join() === refresh.join()) return;
    progress.devices[aci] = nextDevices; progress.refresh[aci] = nextRefresh;
    await save(r, progress);
    // The refused entry stays parked, so the text reached no device: re-sent at once (bounded), else retained.
    await resend(r, entry.id);
  }

  /**
   * The chat an authorized sender's 1:1 text belongs to, or a refusal reason (decided BEFORE anything is decrypted).
   * `trusted`: the chat is accepted (synced requestState 'accepted' or this account's accept: key, as chats.ts derives it) or
   * was started locally; a pending request's peer is authorized but never trusted (fails closed on an unreadable state).
   */
  function authorize(r: Ready, e: DeliveredEnvelope): { conversation: string | null; group: string | null; timer: number; trusted: boolean } | MessageRefusal {
    if (e.sourceAci === null || e.sourceDeviceId === null || e.sourceAci === r.ctx.aci) return 'foreign-sender';
    let applied: ReturnType<typeof readApplied>, account: ReturnType<typeof readAccountState>;
    try { applied = readApplied(r.store); account = readAccountState(r.store); } catch { return 'unavailable'; }
    const aci = e.sourceAci, convs = applied?.conversations ?? [];
    // A blocked peer's every envelope is refused, group ones included: MSGR-15.7-DESKTOP blockDecides (the block:<aci> key decides
    // when present, else its direct conversation's flag), so a stale snapshot flag never outlives a newer Unblock.
    if (blockDecides(account.versions, convs, aci)) return 'blocked';
    const direct = convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
    if (e.groupId !== undefined) {
      const conv = convs.find((c) => c.kind === 'group' && c.groupId === e.groupId);
      if (!conv || !activeIn(applied, e.groupId, aci)) return 'unknown-sender';
      return { conversation: conv.id, group: e.groupId, timer: conv.timerSeconds, trusted: false };
    }
    const local = direct ? null : members().find((m) => m.row.kind === 'direct' && m.aci === aci) ?? null;
    const conversation = direct?.id ?? local?.id ?? null;
    // Without a chat, only an active member of a synced, unblocked group (its sender-key hand-off) is known.
    if (conversation === null && !(applied?.groups ?? []).some((g) => activeIn(applied, g.groupId, aci))) return 'unknown-sender';
    const trusted = direct ? direct.requestState === 'accepted' || acceptedPeers(r.store).has(aci) : local !== null;
    return { conversation, group: null, timer: direct?.timerSeconds ?? local?.timerSeconds ?? 0, trusted };
  }
  async function record(conversationId: string, author: string, timestamp: number, body: string, timer: number, quote: string | null = null, viewOnce = false,
    preview: StoredPreview | null = null, versions: AccountVersions | null = null) {
    const history = ports.history(), chats = ports.chats();
    if (!history || !chats) { counts.unavailable++; return; }
    const r = ready(), msg = messageKey(author, timestamp), state = versions ?? accountVersions(r); // ONE read: the delete check + the reaction replay
    // MSGR-14.7-DESKTOP: a message this account deleted (here or on the phone, even before it arrived) is never stored again.
    if (state?.[`delete:${msg}`] !== undefined) return;
    const fresh = await history.recordMessageHistory([{ conversationId, id: msg, at: timestamp, outgoing: false,
      text: body.slice(0, maxSendLength), expiresAt: timer > 0 ? ports.now() + timer * 1000 : null, quote, ...(viewOnce ? { viewOnce: true } : {}), ...(preview ? { preview } : {}) }]);
    if (fresh === 0) return;
    // MSGR-14.5-DESKTOP: this account's reaction to it, synced before it arrived (an out-of-order backlog), lands now.
    try { if (r && state) await replayOwnReaction(state, history, conversationId, msg, r.ctx.aci); } catch { /* fail closed: none */ }
    const before = chats.activity(conversationId);
    await chats.recordConversationActivity(conversationId, { at: timestamp, unreadCount: (before?.unreadCount ?? 0) + 1, mentioned: before?.mentioned ?? false });
    // MSGR-14.2-DESKTOP: acknowledged only to a peer whose direct chat is listed (accepted): nothing reaches a pending requester.
    if (members().some((m) => m.row.kind === 'direct' && m.aci === author && m.id === conversationId)) {
      const list = deliveries.get(author) ?? []; if (list.length < maxReceiptTimestamps) deliveries.set(author, [...list, timestamp]); }
  }
  // Delivery receipts owed for the texts this handled batch recorded, per peer (sent once the batch is through, on the lane).
  const deliveries = new Map<string, number[]>();
  /** One unique stamp per outgoing document (a text and a receipt in the same millisecond never share an outbox identity). */
  const stamp = () => { const t = Math.max(ports.now(), lastSent + 1); lastSent = t; return t; };
  /** Seals one receipt to `peerAci` and queues it (else retains it). Runs on the lane. */
  async function receipt(r: Ready, peerAci: string, type: ReceiptType, timestamps: readonly number[]): Promise<boolean> {
    if (blockedDirect(r, peerAci)) { counts.unsupported++; return false; }
    const doc = encodeReceipt(type, [...new Set(timestamps)].sort((a, b) => a - b));
    const item: Retained = { peerAci, timestamp: stamp(), doc: doc.toString('base64') }; doc.fill(0);
    if (await deliverAny(r, item)) return true;
    await retain(r, item);
    return false;
  }
  async function flushDeliveries(): Promise<void> {
    const r = ready(), owed = [...deliveries]; deliveries.clear();
    if (r) for (const [aci, timestamps] of owed) await receipt(r, aci, 'delivery', timestamps).catch(() => false);
  }
  async function process(e: DeliveredEnvelope): Promise<void> {
    const r = ready();
    if (!r || !peerEnvelope(e)) { gap = true; return; }
    let progress: Progress;
    try { progress = readMessagesProgress(r.store); } catch { counts.unavailable++; gap = true; return; }
    if (progress.processed.includes(e.guid)) { if (!gap) handled = e.guid; return; }
    const verdict = authorize(r, e);
    // Refused before decryption: nothing written; only the in-memory cursor passes it (it lands with the next write).
    if (typeof verdict === 'string') { counts[verdict]++; if (!gap) handled = e.guid; return; }
    const peers = ports.peers(r);
    if (!peers) { counts['session-failed']++; gap = true; return; }
    const aci = e.sourceAci as string, from = e.sourceDeviceId as number;
    const opened = verdict.group !== null ? await peers.groupOpen(aci, from, verdict.group, e.content) : await peers.open(aci, from, e.content);
    let refusal: MessageRefusal | null = opened.ok ? null : opened.reason;
    // MSGR-15.2-DESKTOP: a 1:1 message under another key from a previously verified peer records the change (its key comes from the next bundle).
    if (refusal === 'identity' && verdict.group === null) await ports.safety?.()?.changed(aci, null).catch(() => false);
    if (opened.ok) {
      const doc = decodePeerDocument(opened.plaintext);
      opened.plaintext.fill(0);
      // MSGR-14.23-DESKTOP: the no-wake `typing` tag carries only a typing document (a text must never arrive silently under it).
      if (e.type === 'typing' && doc?.kind !== 'typing') refusal = doc === null ? 'malformed' : 'unsupported';
      else try {
        if (doc?.kind === 'text' && verdict.conversation !== null) {
          // MSGR-14.4-DESKTOP: a quote is kept as the quoted id only; its repeated text is never stored. MSGR-14.16-DESKTOP: a card
          // only when its url is one of the body's links (sanitized, its image pointer never fetched: nothing contacts the linked site).
          await record(verdict.conversation, aci, doc.timestamp, doc.body, doc.expireTimerSeconds ?? verdict.timer, doc.quote ? messageKey(doc.quote.authorAci, doc.quote.timestamp) : null,
            false, doc.linkPreview ? receivedCard(doc.body, doc.linkPreview) : null);
          // A text from the sender ends its typing indicator in that chat (MSGR-14.3-DESKTOP).
          ports.typing(verdict.conversation, aci, 'stopped', e.timestamp);
          // Typing, like a receipt, only outside a group envelope: content-schema.md makes a group non-`text` doc Unsupported.
        } else if (doc?.kind === 'typing' && verdict.conversation !== null && verdict.group === null) ports.typing(verdict.conversation, aci, doc.action, e.timestamp);
        else if (doc?.kind === 'attachment' && verdict.conversation !== null && verdict.group === null) {
          // MSGR-14.10-DESKTOP: the pointers (keys inside the sealed store) land first, then the row, once per <author>:<timestamp>.
          const sink = ports.attachments?.() ?? null, versions = sink ? accountVersions(r) : null;
          if (!sink) refusal = 'unavailable';
          else if (versions?.[`delete:${messageKey(aci, doc.timestamp)}`] !== undefined) { /* MSGR-14.7-DESKTOP: deleted for this account: no pointer, no row */ }
          // Only an accepted (or locally started) chat downloads unasked; a request's file waits for the user's Try again.
          else { await sink.received(messageRef(verdict.conversation, messageKey(aci, doc.timestamp)), doc, verdict.trusted);
            // MSGR-14.4-DESKTOP: a view-once file marks its row view-once: never quotable, never resolved through a quote (the same state read).
            await record(verdict.conversation, aci, doc.timestamp, doc.body ?? '', doc.expireTimerSeconds ?? verdict.timer, null, doc.attachments.some((a) => a.viewOnce), null, versions); }
          // MSGR-14.17-DESKTOP: an accepted attachment message ends the sender's typing as a text does (also when deleted for me: they sent it); never a refused one.
          if (sink) ports.typing(verdict.conversation, aci, 'stopped', e.timestamp);
        } else if (doc?.kind === 'edit' && verdict.conversation !== null && verdict.group === null) {
          // MSGR-14.6-DESKTOP: only the ENVELOPE sender's own message, within the producer's 24 h document window (message-edit.ts).
          if (await applyPeerEdit(ports.history(), verdict.conversation, aci, doc) === 'dropped') refusal = 'unsupported';
        } else if ((doc?.kind === 'reaction' || doc?.kind === 'pin') && verdict.conversation !== null && verdict.group === null) {
          // MSGR-14.5-DESKTOP / MSGR-14.8-DESKTOP: the ENVELOPE sender's reaction / pin, only to a live message of its own chat (reactions.ts, pins.ts).
          if (await (doc.kind === 'reaction' ? applyPeerReaction(ports.history(), verdict.conversation, aci, r.ctx.aci, doc) : applyPeerPin(ports.history(), r.store, verdict.conversation, aci, r.ctx.aci, doc, ports.now())) === 'dropped') refusal = 'unsupported';
        } else if (doc?.kind === 'receipt' && verdict.group === null) {
          const receipts = ports.receipts?.() ?? null;
          if (receipts) await receipts.applyPeer(aci, doc); else refusal = 'unavailable';
        } else if (doc?.kind === 'senderKeyDistribution' && verdict.group === null) {
          // Stored only for a synced, unblocked group the sender is an active member of (bounded by the synced groups).
          refusal = !activeIn(readApplied(r.store), doc.groupId, aci) ? 'unknown-sender'
            : await peers.distribution(aci, from, doc.groupId, doc.distributionMessage) ? null : 'malformed';
        } else refusal = doc === null ? 'malformed' : doc.kind === 'text' || (doc.kind === 'typing' && verdict.group === null) ? 'unknown-sender' : 'unsupported';
      } catch { refusal = 'unavailable'; }
    }
    if (refusal) counts[refusal]++;
    const latest = readMessagesProgress(r.store);
    latest.processed = [...latest.processed, e.guid].slice(-rememberedEnvelopes);
    if (!gap) { latest.cursor = e.guid; handled = e.guid; }
    await save(r, latest);
  }

  const draftEmits = new Map<string, { scope: DraftScope; target: string; text: string }>();
  let emitting: Promise<void> | null = null;
  /** Emits the latest pending draft of each chat as ONE draftSync, stamped past its stored version (coalesced, never nested in the lane). */
  const flushDrafts = (): Promise<void> => (emitting ??= (async () => {
    try {
      for (let next = draftEmits.entries().next(); !next.done && !stopped; next = draftEmits.entries().next()) {
        const [key, d] = next.value;
        draftEmits.delete(key);
        const r = ready();
        if (!r) return;
        let stored = 0;
        try { stored = readAccountState(r.store).versions[draftKey(d.scope, d.target)]?.[0] ?? 0; } catch { counts.unavailable++; continue; }
        await ports.emit({ v: 1, kind: 'draftSync', timestamp: Math.max(ports.now(), stored + 1), scope: d.scope, target: d.target, text: d.text }).catch(() => 'refused');
      }
    } finally { emitting = null; }
  })());
  // The chat being typed in: its latest draft waits for a pause of draftSyncIdleMs (one draftSync per pause, not per
  // keystroke save); a switch to another chat or a clear (a send) moves it on at once.
  let typing: { key: string; scope: DraftScope; target: string; text: string } | null = null, cancelIdle: (() => void) | null = null;
  const settleTyping = () => { cancelIdle?.(); cancelIdle = null; if (typing) { draftEmits.set(typing.key, typing); typing = null; } };
  const queueDraft = (m: ChatMember, own: string, text: string) => {
    const scope = scopeOf(m, own);
    if (!scope) return;
    const key = scope.join(':'), next = { key, scope: scope[0], target: scope[1], text };
    if (typing?.key !== key) settleTyping();
    cancelIdle?.(); cancelIdle = null;
    if (text === '') { typing = null; draftEmits.set(key, next); } else {
      typing = next;
      cancelIdle = ports.timer(() => { cancelIdle = null; settleTyping(); if (!stopped) void track(flushDrafts()); }, draftSyncIdleMs);
    }
    if (draftEmits.size > 0) void track(flushDrafts());
  };
  const sendLane = (): ReactLane => ({ member, ready: () => (stopped ? null : ready()), history: () => ports.history(), blocked: blockedDirect, stamp, queue, // reactions.ts + pins.ts
    emit: (event) => { void track(ports.emit(event).catch(() => 'refused')); }, unsupported: () => { counts.unsupported++; } });

  return Object.freeze({
    async send(rowRef: string, text: string, quoteRef = ''): Promise<SendResult> {
      const m = member(rowRef);
      if (!m || typeof text !== 'string' || text.trim() === '' || text.length > maxSendLength || typeof quoteRef !== 'string') throw new Error('send refused');
      const r = ready(), history = ports.history(), chats = ports.chats();
      if (!r || !history || !chats || stopped) return Object.freeze({ state: 'unavailable', messageRef: '' });
      if ((m.row.kind === 'group' && !sendableGroup(r, m.groupId)) || (m.row.kind === 'direct' && (!m.aci || blockedDirect(r, m.aci)))) {
        counts.unsupported++; return Object.freeze({ state: 'unsupported', messageRef: '' });
      }
      // MSGR-14.4-DESKTOP: the quote re-derived from this chat's live history (throws: refused whole, before anything is written).
      const quote = quoteRef === '' ? null : quoteOf(history.quotable(m.row.ref, quoteRef));
      // MSGR-14.16-DESKTOP: the chat's staged card is consumed by every send; a group text carries none (the published rule).
      const taken = ports.previews?.()?.take(m.row.ref, text) ?? null, card = m.row.kind === 'direct' ? taken : null;
      const own = r.ctx.aci, timestamp = stamp(), timer = m.timerSeconds;
      const doc = encodeText(timestamp, text, timer, quote, card), id = messageKey(own, timestamp);
      await history.recordMessageHistory([{ conversationId: m.id, id, at: timestamp, outgoing: true, text, expiresAt: timer > 0 ? timestamp + timer * 1000 : null,
        quote: quote ? messageKey(quote.authorAci, quote.timestamp) : null, ...(card ? { preview: storedCard(card) } : {}) }]);
      await chats.recordConversationActivity(m.id, { at: timestamp, unreadCount: 0, mentioned: false });
      const mailbox = ports.mailbox();
      if (mailbox?.drafts().some((d) => d.conversationId === m.id)) { await mailbox.saveDraft(m.id, '', timestamp); queueDraft(m, own, ''); }
      let state: SendState = 'queued';
      if (m.row.kind === 'direct' && m.aci) state = await queue(r, { peerAci: m.aci, timestamp, doc: doc.toString('base64') });
      else if (m.row.kind === 'group' && m.groupId) state = await queue(r, { groupId: m.groupId, timestamp, doc: doc.toString('base64') });
      doc.fill(0);
      // Named gap: the published sentSync has no group destination, so a group send leaves no own copy for the phone.
      if (m.row.kind === 'group') return Object.freeze({ state, messageRef: messageRef(m.id, id) });
      // The account's other devices get this account's own copy (the published MSGR-7.3-IOS sentSync), never nested in the lane.
      const content = { v: 1 as const, kind: 'text' as const, timestamp, body: text, ...(timer > 0 ? { expireTimerSeconds: timer } : {}), ...(quote ? { quote } : {}),
        ...(card ? { linkPreview: linkPreviewValue(card) } : {}) };
      void track(ports.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci ?? own, timestamp, content }).catch(() => 'refused'));
      return Object.freeze({ state, messageRef: messageRef(m.id, id) });
    },
    async sendAttachment(rowRef: string, caption: string, encode: (timestamp: number, timer: number) => Buffer, recorded: (messageRef: string) => Promise<void>): Promise<SendResult> {
      const m = member(rowRef);
      if (!m || typeof caption !== 'string' || caption.length > maxSendLength || typeof encode !== 'function') throw new Error('send refused');
      const r = ready(), history = ports.history(), chats = ports.chats();
      if (!r || !history || !chats || stopped) return Object.freeze({ state: 'unavailable', messageRef: '' });
      // Named gaps: a group message carries only text (MSGR-6.3-IOS) and no published own-device kind carries an attachment.
      if (m.row.kind !== 'direct' || !m.aci || blockedDirect(r, m.aci)) { counts.unsupported++; return Object.freeze({ state: 'unsupported', messageRef: '' }); }
      const timestamp = Math.max(ports.now(), lastSent + 1), timer = m.timerSeconds, id = messageKey(r.ctx.aci, timestamp), ref = messageRef(m.id, id);
      lastSent = timestamp;
      const doc = encode(timestamp, timer);
      await recorded(ref);
      await history.recordMessageHistory([{ conversationId: m.id, id, at: timestamp, outgoing: true, text: caption, expiresAt: timer > 0 ? timestamp + timer * 1000 : null }]);
      await chats.recordConversationActivity(m.id, { at: timestamp, unreadCount: 0, mentioned: false });
      const state = await queue(r, { peerAci: m.aci, timestamp, doc: doc.toString('base64') });
      doc.fill(0);
      return Object.freeze({ state, messageRef: ref });
    },
    async edit(rowRef: string, ref: string, text: string): Promise<EditResult> {
      const m = member(rowRef);
      if (!m || typeof ref !== 'string' || !/^[0-9a-f]{32}$/.test(ref) || !validEditText(text)) throw new Error('edit refused');
      const r = ready(), history = ports.history();
      if (!r || !history?.transcript || !history.editMessage || stopped) return Object.freeze({ state: 'unavailable' });
      // Named gap: a group envelope carries only text (content-schema.md), so a group message is not edited; never a blocked peer.
      if (m.row.kind === 'group' || (m.row.kind === 'direct' && (!m.aci || blockedDirect(r, m.aci)))) { counts.unsupported++; return Object.freeze({ state: 'unsupported' }); }
      // An attachment message is never edited: the attachment service says whether the target holds a record (true on any
      // doubt). No service composed (main.ts always composes one) means none was ever recorded through it.
      const files = ports.attachments?.() ?? null, attachment = (target: string) => files?.holds(target) ?? false;
      const own = r.ctx.aci, target = findEditTarget(history as Pick<MessageSearch, 'transcript'>, m.row.ref, ref, own, ports.now(), attachment);
      if (target === null) throw new Error('edit refused');
      if (target === 'expired') return Object.freeze({ state: 'expired' });
      // Never before its target (a receiver drops an edit older than what it edits).
      const timestamp = Math.max(stamp(), target.at), doc = encodeEdit(timestamp, target.at, text);
      await history.editMessage(m.id, target.id, text, timestamp, true);
      const state = m.row.kind === 'direct' && m.aci ? await queue(r, { peerAci: m.aci, timestamp, doc: doc.toString('base64') }) : 'queued';
      doc.fill(0);
      // This account's other devices get the published sentSync edit (applied locally first: the same edit, a no-op here).
      const content = { v: 1 as const, kind: 'edit' as const, timestamp, targetTimestamp: target.at, body: text };
      void track(ports.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci ?? own, timestamp, content }).catch(() => 'refused'));
      return Object.freeze({ state });
    },
    react: (rowRef: string, ref: string, emoji: string, remove: boolean) => sendReaction(sendLane(), rowRef, ref, emoji, remove),
    pinLane: () => sendLane(),
    draft(rowRef: string): string | null {
      const m = member(rowRef);
      if (!m) return null;
      try { return ports.mailbox()?.drafts().find((d) => d.conversationId === m.id)?.text ?? ''; } catch { return ''; }
    },
    saveDraft(rowRef: string, text: string): Promise<boolean> {
      // The mailbox cache changes only after persistence. Serialize the unchanged check too: a later revert must not
      // be acknowledged against the old value while an explicit Generate snapshot is still being written.
      const next = draftSaves.then(async () => {
        const m = member(rowRef);
        if (!m || typeof text !== 'string' || text.length > maxDraftLength) throw new Error('draft refused');
        const r = ready(), mailbox = ports.mailbox();
        if (!r || !mailbox || stopped) return false;
        const current = mailbox.drafts().find((d) => d.conversationId === m.id)?.text ?? '';
        if (current === text) return true;
        await mailbox.saveDraft(m.id, text, ports.now());
        queueDraft(m, r.ctx.aci, text);
        return true;
      });
      draftSaves = next.catch(() => undefined);
      return track(next);
    },
    async typing(rowRef: string, action: TypingAction): Promise<boolean> {
      const m = member(rowRef);
      if (!m || (action !== 'started' && action !== 'stopped')) throw new Error('typing refused');
      const r = ready();
      // Direct chats only (named gap: groups), never a blocked peer; the row being listed already excludes message requests.
      if (!r || stopped || m.row.kind !== 'direct' || !m.aci || blockedDirect(r, m.aci)) return false;
      const timestamp = Math.max(ports.now(), lastSent + 1), doc = encodeTyping(action, timestamp);
      lastSent = timestamp;
      const item: Retained = { peerAci: m.aci, timestamp, doc: doc.toString('base64') };
      doc.fill(0); transient.add(item);
      // Sealed and staged on the lane; the network round trip after the lane is released.
      const staged = await lane(async () => {
        const s = await seal(r, item, new Map());
        if (s) await stageNow(r, item, s.devices);
        return s;
      }).catch(() => null);
      return staged ? sendOrdered(item, staged.messages) : false;
    },
    draftPort: (): DraftPort => Object.freeze({
      conversationFor: (scope: DraftScope, target: string) => {
        const own = ready()?.ctx.aci ?? null;
        return members().find((m) => (scope === 'group' ? m.row.kind === 'group' && m.groupId === target
          : scope === 'noteToSelf' ? m.row.kind === 'noteToSelf' && target === own : m.row.kind === 'direct' && m.aci === target))?.id ?? null;
      },
      saveDraft: async (id: string, text: string, at: number) => { await ports.mailbox()?.saveDraft(id, text, at); },
      listed: () => members().map((m) => m.id),
    }),
    start: () => lane(async () => {
      const r = ready();
      if (!r) return;
      const progress = readMessagesProgress(r.store), all = ports.received(), cursor = progress.cursor;
      gap = false; handled = cursor;
      for (const e of all.slice(cursor ? all.findIndex((x) => x.guid === cursor) + 1 : 0)) if (peerEnvelope(e)) await process(e);
      if (handled !== null && handled !== cursor) { const latest = readMessagesProgress(r.store); if (latest.cursor !== handled) await save(r, { ...latest, cursor: handled }); }
      await flushDeliveries();
    }).catch(() => undefined),
    received: (e: DeliveredEnvelope) => {
      if (peerEnvelope(e)) void lane(async () => { try { await process(e); } finally { await flushDeliveries(); } }).catch(() => undefined);
    },
    answered: (entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) => {
      if (typeof entry?.id === 'string' && entry.id.startsWith(messageIdPrefix)) void lane(() => correct(entry, answer)).catch(() => undefined);
    },
    // A real (re)connect retries every retained text once, cooling down or not.
    resume: () => lane(async () => { retryAfter.clear(); const r = ready(); if (r) await drain(r); }).catch(() => undefined),
    sendReceipt: (peerAci: string, type: ReceiptType, timestamps: readonly number[]) => lane(async () => {
      const r = ready();
      return r !== null && typeof peerAci === 'string' && peerAci !== r.ctx.aci ? receipt(r, peerAci, type, timestamps) : false;
    }).catch(() => false),
    refusals: () => Object.freeze({ ...counts }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; cancelIdle?.(); cancelIdle = null; typing = null; sent.clear(); draftEmits.clear(); retryAfter.clear(); deliveries.clear(); typingTail.clear(); },
  });
}
