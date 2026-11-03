import { attachmentKind, decodeAttachmentValue, type PeerAttachment } from './attachments-codec.js';
import { canonicalJson, isLowerUuid, pad, syncDocumentVersion, unpad } from './sync-codec.js';

/**
 * The peer content codec (MSGR-14.1-DESKTOP): pure, main process only. Every shape is transcribed from the implemented
 * producer, msgr-ios docs/content-schema.md (MSGR-4.6-IOS 1:1 text, MSGR-5.3-IOS timers, MSGR-6.3-IOS groups), never
 * guessed. A document is canonical JSON (keys sorted, no whitespace, `/` unescaped) zero-padded to the next multiple of 160
 * (sync-codec canonicalJson / pad / unpad, the same writer the own-device documents use) and travels only as libsignal
 * ciphertext: 1:1 in envelope type `prekey` / `ciphertext` (the CiphertextMessage's own type), a group message as one
 * sender-key `ciphertext` the relay tags with `groupId`.
 *   - text {v, kind, timestamp, body[, expireTimerSeconds][, quote]}: what this computer writes. `timestamp` is the message's
 *     identity and equals the PUT /v1/messages batch timestamp; the optional profileKey / linkPreview fields are other
 *     tickets' and are never written here. MSGR-14.4-DESKTOP: `quote` = {timestamp, authorAci, text} (content-schema.md
 *     "Text with a quote", MSGR-4.6-IOS): names the quoted message by its timestamp and author aci and repeats its text;
 *     written canonical (its keys sorted too) and padded by the same 160-byte rule, absent when nothing is quoted.
 *   - reading follows the producer's "Reading" rules: any key order, unknown fields ignored; a text needs v 1, an integer
 *     timestamp and a string body; a present expireTimerSeconds must be a non-negative integer (else Unsupported); a present
 *     quote must be the producer's strict Quote (an object with an integer timestamp, a lowercase-uuid authorAci and a
 *     string text; iOS decodes it as a required-field Codable), else the document is Unsupported (null). The quote's
 *     repeated text is returned to the caller but messages.ts never stores it (MSGR-14.4-DESKTOP: reference-only quotes).
 *   - senderKeyDistribution {v, kind, groupId, distributionMessage}: always 1:1, the sender's SenderKeyDistributionMessage
 *     for distribution id = groupId (link-native.ts peerSessions distribution()).
 *   - typing {v, kind, action, timestamp} (MSGR-14.3-DESKTOP, content-schema.md "Typing started" / "Typing stopped"): action
 *     `started` | `stopped`; written canonical/padded like a text and read with the same rules (unknown fields ignored; any
 *     other action or a non-integer timestamp makes it null, which the caller counts `malformed`).
 *   - attachment (MSGR-14.10-DESKTOP): read by attachments-codec.ts decodeAttachmentValue (the MSGR-5.5-IOS file pointers);
 *     an off-shape one is null (Unsupported); written by attachments-codec.ts encodeAttachment.
 *   - receipt {v, kind, type, timestamps} (MSGR-14.2-DESKTOP, MSGR-4.6-IOS): `type` is "delivery" | "read" and `timestamps`
 *     names the RECEIVER's messages (their text timestamps) delivered to / read on the sending device; one read receipt
 *     lists every unread timestamp. Written by encodeReceipt(); read strictly: a mistyped type, a non-array, an empty list,
 *     more than maxReceiptTimestamps entries or a non-integer timestamp is null (malformed), never guessed.
 *   - edit {v, kind, timestamp, targetTimestamp, body} (MSGR-14.6-DESKTOP, content-schema.md `edit`, MSGR-5.7-IOS; the same
 *     nested document MSGR-7.5-IOS sentSync carries): the sender replaced the body of ITS OWN message at `targetTimestamp`;
 *     `timestamp` is the edit's own send time. Written by encodeEdit() canonical/padded; read strictly: a non-integer
 *     timestamp / targetTimestamp or a non-string / empty body is null (malformed), never guessed. Who may edit and the
 *     24 h window are the receiver's rules (message-edit.ts), not the codec's.
 * Every other kind is `other` (reactions, calls ...: their tickets apply them); nothing here logs.
 */
export const textKind = 'text', distributionKind = 'senderKeyDistribution', typingKind = 'typing', receiptKind = 'receipt', editKind = 'edit';
/** MSGR-14.6-DESKTOP: the edit document's fields (contract field -> serialized name); it has no optional field. */
export const editWire = Object.freeze({ v: 'v', 'edit.kind': 'kind', 'edit.timestamp': 'timestamp', 'edit.targetTimestamp': 'targetTimestamp', 'edit.body': 'body' } as const);
export const editOptional = Object.freeze([] as const);
/** The two typing actions, as the producer spells them. */
export const typingActions = Object.freeze(['started', 'stopped'] as const);
export type TypingAction = (typeof typingActions)[number];
/** The receipt types of the published content schema, exact spellings. */
export const receiptTypes = Object.freeze(['delivery', 'read'] as const);
export type ReceiptType = (typeof receiptTypes)[number];
/** A bound a relay or a bug cannot exceed (the schema has none; it only refuses, never truncates): the readSync codec's own. */
export const maxReceiptTimestamps = 1000;
/** The receipt document's fields (contract field -> serialized name); it has no optional field. */
export const receiptWire = Object.freeze({ v: 'v', 'receipt.kind': 'kind', 'receipt.type': 'type', 'receipt.timestamps': 'timestamps' } as const);
export const receiptOptional = Object.freeze([] as const);
/** The longest body this computer sends or stores (the on-device history's slot, search.ts maxTextLength). */
export const maxSendLength = 4096;
/** The text document's fields as this producer writes them (contract field -> serialized name), and the optional one. */
export const textWire = Object.freeze({ v: 'v', 'text.kind': 'kind', 'text.timestamp': 'timestamp', 'text.body': 'body',
  'text.expireTimerSeconds': 'expireTimerSeconds', 'text.quote': 'quote' } as const);
export const textOptional = Object.freeze(['text.expireTimerSeconds', 'text.quote'] as const);
/** MSGR-14.4-DESKTOP: the quote object's fields (contract field -> serialized name); none is optional or nullable. */
export const quoteWire = Object.freeze({ 'quote.timestamp': 'timestamp', 'quote.authorAci': 'authorAci', 'quote.text': 'text' } as const);

/** The quoted message: its content timestamp, its author's aci and its text, exactly as content-schema.md names them. */
export type PeerQuote = Readonly<{ timestamp: number; authorAci: string; text: string }>;
/** `quote` is present only when the document carries one. */
export type PeerText = Readonly<{ kind: 'text'; timestamp: number; body: string; expireTimerSeconds: number | null; quote?: PeerQuote }>;
export type PeerTyping = Readonly<{ kind: 'typing'; action: TypingAction; timestamp: number }>;
export type PeerReceipt = Readonly<{ kind: 'receipt'; type: ReceiptType; timestamps: readonly number[] }>;
export type PeerEdit = Readonly<{ kind: 'edit'; timestamp: number; targetTimestamp: number; body: string }>;
export type PeerDocument = PeerText | PeerTyping | PeerAttachment | PeerReceipt | PeerEdit |Readonly<{ kind: 'senderKeyDistribution'; groupId: string; distributionMessage: string }> | Readonly<{ kind: 'other' }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A quote as the producer reads it: exactly the three typed fields (unknown keys inside it ignored, as everywhere). */
const asQuote = (v: unknown): PeerQuote | null => (isObject(v) && count(v.timestamp) && isLowerUuid(v.authorAci) && typeof v.text === 'string'
  ? Object.freeze({ timestamp: v.timestamp, authorAci: v.authorAci, text: v.text }) : null);

/** The padded canonical bytes of one outgoing text (MSGR-14.4-DESKTOP: optionally quoting one); throws on an empty or oversized body, a bad timer or quote. */
export function encodeText(timestamp: number, body: string, expireTimerSeconds = 0, quote: PeerQuote | null = null): Buffer {
  if (!count(timestamp) || typeof body !== 'string' || body.trim() === '' || body.length > maxSendLength || !count(expireTimerSeconds)) throw new Error('text refused');
  const q = quote === null ? null : asQuote(quote);
  if (quote !== null && (q === null || q.text.length > maxSendLength)) throw new Error('text refused');
  const doc = { v: syncDocumentVersion, kind: textKind, timestamp, body, ...(expireTimerSeconds > 0 ? { expireTimerSeconds } : {}),
    ...(q ? { quote: { timestamp: q.timestamp, authorAci: q.authorAci, text: q.text } } : {}) };
  return pad(Buffer.from(canonicalJson(doc), 'utf8'));
}

/** The padded canonical bytes of this device's senderKeyDistribution for `groupId` (sent 1:1 before its group messages). */
export function encodeDistribution(groupId: string, distributionMessage: string): Buffer {
  if (!isLowerUuid(groupId) || typeof distributionMessage !== 'string' || distributionMessage === '') throw new Error('distribution refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: distributionKind, groupId, distributionMessage }), 'utf8'));
}

/** The padded canonical bytes of one typing indicator (MSGR-14.3-DESKTOP); throws on an unknown action or a bad timestamp. */
export function encodeTyping(action: TypingAction, timestamp: number): Buffer {
  if (!(typingActions as readonly unknown[]).includes(action) || !count(timestamp)) throw new Error('typing refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: typingKind, action, timestamp }), 'utf8'));
}

const receiptList = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= maxReceiptTimestamps && v.every(count);
/** The padded canonical bytes of one receipt naming the PEER's messages `timestamps` (in the order given); throws on a bad type or list. */
export function encodeReceipt(type: ReceiptType, timestamps: readonly number[]): Buffer {
  if (!(receiptTypes as readonly unknown[]).includes(type) || !receiptList(timestamps)) throw new Error('receipt refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: receiptKind, type, timestamps: [...timestamps] }), 'utf8'));
}

/** MSGR-14.6-DESKTOP: the padded canonical bytes of one edit of this account's message `targetTimestamp`; throws on an empty or oversized body. */
export function encodeEdit(timestamp: number, targetTimestamp: number, body: string): Buffer {
  if (!count(timestamp) || !count(targetTimestamp) || typeof body !== 'string' || body.trim() === '' || body.length > maxSendLength) throw new Error('edit refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: editKind, timestamp, targetTimestamp, body }), 'utf8'));
}

/** One decrypted, padded peer document, or null when it is not a v1 document at all (or a text / distribution that mistypes a field). */
export function decodePeerDocument(padded: Uint8Array): PeerDocument | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))); } catch { return null; }
  if (!isObject(value) || value.v !== syncDocumentVersion || typeof value.kind !== 'string') return null;
  if (value.kind === textKind) {
    const timer = value.expireTimerSeconds;
    if (!count(value.timestamp) || typeof value.body !== 'string' || !(timer === undefined || count(timer))) return null;
    const quote = value.quote === undefined ? null : asQuote(value.quote);
    if (value.quote !== undefined && quote === null) return null;
    return Object.freeze({ kind: 'text', timestamp: value.timestamp, body: value.body, expireTimerSeconds: timer === undefined || timer === 0 ? null : timer,
      ...(quote ? { quote } : {}) });
  }
  if (value.kind === typingKind) {
    if (!(typingActions as readonly unknown[]).includes(value.action) || !count(value.timestamp)) return null;
    return Object.freeze({ kind: 'typing', action: value.action as TypingAction, timestamp: value.timestamp });
  }
  if (value.kind === distributionKind) {
    if (!isLowerUuid(value.groupId) || typeof value.distributionMessage !== 'string' || value.distributionMessage === '') return null;
    return Object.freeze({ kind: 'senderKeyDistribution', groupId: value.groupId, distributionMessage: value.distributionMessage });
  }
  if (value.kind === attachmentKind) return decodeAttachmentValue(value);
  if (value.kind === receiptKind) {
    if (!(receiptTypes as readonly unknown[]).includes(value.type) || !receiptList(value.timestamps)) return null;
    return Object.freeze({ kind: 'receipt', type: value.type as ReceiptType, timestamps: Object.freeze([...value.timestamps]) });
  }
  if (value.kind === editKind) {
    if (!count(value.timestamp) || !count(value.targetTimestamp) || typeof value.body !== 'string' || value.body === '') return null;
    return Object.freeze({ kind: 'edit', timestamp: value.timestamp, targetTimestamp: value.targetTimestamp, body: value.body });
  }
  return Object.freeze({ kind: 'other' });
}
