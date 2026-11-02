import { canonicalJson, isLowerUuid, pad, syncDocumentVersion, unpad } from './sync-codec.js';

/**
 * The peer content codec (MSGR-14.1-DESKTOP): pure, main process only. Every shape is transcribed from the implemented
 * producer, msgr-ios docs/content-schema.md (MSGR-4.6-IOS 1:1 text, MSGR-5.3-IOS timers, MSGR-6.3-IOS groups), never
 * guessed. A document is canonical JSON (keys sorted, no whitespace, `/` unescaped) zero-padded to the next multiple of 160
 * (sync-codec canonicalJson / pad / unpad, the same writer the own-device documents use) and travels only as libsignal
 * ciphertext: 1:1 in envelope type `prekey` / `ciphertext` (the CiphertextMessage's own type), a group message as one
 * sender-key `ciphertext` the relay tags with `groupId`.
 *   - text {v, kind, timestamp, body[, expireTimerSeconds]}: what this computer writes. `timestamp` is the message's
 *     identity and equals the PUT /v1/messages batch timestamp; the optional quote / profileKey / linkPreview fields are
 *     other tickets' and are never written here.
 *   - reading follows the producer's "Reading" rules: any key order, unknown fields ignored; a text needs v 1, an integer
 *     timestamp and a string body; a present expireTimerSeconds must be a non-negative integer (else Unsupported).
 *   - senderKeyDistribution {v, kind, groupId, distributionMessage}: always 1:1, the sender's SenderKeyDistributionMessage
 *     for distribution id = groupId (link-native.ts peerSessions distribution()).
 *   - typing {v, kind, action, timestamp} (MSGR-14.3-DESKTOP, content-schema.md "Typing started" / "Typing stopped"): action
 *     `started` | `stopped`; written canonical/padded like a text and read with the same rules (unknown fields ignored; any
 *     other action or a non-integer timestamp makes it null, which the caller counts `malformed`).
 * Every other kind is `other` (receipts, reactions, calls ...: their tickets apply them); nothing here logs.
 */
export const textKind = 'text', distributionKind = 'senderKeyDistribution', typingKind = 'typing';
/** The two typing actions, as the producer spells them. */
export const typingActions = Object.freeze(['started', 'stopped'] as const);
export type TypingAction = (typeof typingActions)[number];
/** The longest body this computer sends or stores (the on-device history's slot, search.ts maxTextLength). */
export const maxSendLength = 4096;
/** The text document's fields as this producer writes them (contract field -> serialized name), and the optional one. */
export const textWire = Object.freeze({ v: 'v', 'text.kind': 'kind', 'text.timestamp': 'timestamp', 'text.body': 'body',
  'text.expireTimerSeconds': 'expireTimerSeconds' } as const);
export const textOptional = Object.freeze(['text.expireTimerSeconds'] as const);

export type PeerText = Readonly<{ kind: 'text'; timestamp: number; body: string; expireTimerSeconds: number | null }>;
export type PeerTyping = Readonly<{ kind: 'typing'; action: TypingAction; timestamp: number }>;
export type PeerDocument = PeerText | PeerTyping | Readonly<{ kind: 'senderKeyDistribution'; groupId: string; distributionMessage: string }> | Readonly<{ kind: 'other' }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** The padded canonical bytes of one outgoing text; throws on an empty or oversized body or a bad timer. */
export function encodeText(timestamp: number, body: string, expireTimerSeconds = 0): Buffer {
  if (!count(timestamp) || typeof body !== 'string' || body.trim() === '' || body.length > maxSendLength || !count(expireTimerSeconds)) throw new Error('text refused');
  const doc = { v: syncDocumentVersion, kind: textKind, timestamp, body, ...(expireTimerSeconds > 0 ? { expireTimerSeconds } : {}) };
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

/** One decrypted, padded peer document, or null when it is not a v1 document at all (or a text / distribution that mistypes a field). */
export function decodePeerDocument(padded: Uint8Array): PeerDocument | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))); } catch { return null; }
  if (!isObject(value) || value.v !== syncDocumentVersion || typeof value.kind !== 'string') return null;
  if (value.kind === textKind) {
    const timer = value.expireTimerSeconds;
    if (!count(value.timestamp) || typeof value.body !== 'string' || !(timer === undefined || count(timer))) return null;
    return Object.freeze({ kind: 'text', timestamp: value.timestamp, body: value.body, expireTimerSeconds: timer === undefined || timer === 0 ? null : timer });
  }
  if (value.kind === typingKind) {
    if (!(typingActions as readonly unknown[]).includes(value.action) || !count(value.timestamp)) return null;
    return Object.freeze({ kind: 'typing', action: value.action as TypingAction, timestamp: value.timestamp });
  }
  if (value.kind === distributionKind) {
    if (!isLowerUuid(value.groupId) || typeof value.distributionMessage !== 'string' || value.distributionMessage === '') return null;
    return Object.freeze({ kind: 'senderKeyDistribution', groupId: value.groupId, distributionMessage: value.distributionMessage });
  }
  return Object.freeze({ kind: 'other' });
}
