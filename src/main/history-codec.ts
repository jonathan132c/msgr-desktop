import { hkdfSync } from 'node:crypto';
import { attachmentMaxBytes, nonceBytes, openChunked, openedLength, sealedDigest, sealedLength } from './attachments-codec.js';
import { canonicalJson, isLowerUuid, strictBase64 } from './sync-codec.js';

/**
 * The linked-device history transfer wire codec (MSGR-12.8-DESKTOP): pure, main process only, no I/O. Every shape is
 * TRANSCRIBED from the published producer, msgr-ios docs/history-transfer.md (MSGR-7.6-IOS) and its contract record
 * contracts/msgr-7-6-ios.yaml + contracts/schemas/linked-history-transfer-v1.json; nothing here is proposed.
 *   - decision envelope plaintext (sealed to the link-session key under HKDF info `msgr-history-transfer`, opened by
 *     link-native.ts openHistoryEnvelope): UTF-8 JSON in EXACTLY the key order v, decision, aci, deviceId, linkCode,
 *     archiveId, archiveKey, indexAttachmentId, indexDigest, expiresAt, no whitespace, `/` unescaped; decision `transfer`
 *     carries all five archive fields, `startFresh` none of them; an absent field is omitted, never null. Decoded strictly:
 *     the bytes must be exactly what this codec would write for the decoded value, so any reorder, extra key, null,
 *     whitespace or mistyped value refuses the whole decision.
 *   - archive parts: part 0 = the manifest, part n = the n-th media plaintext, the index part (key index 0xffffffff);
 *     part key = HKDF-SHA256(archiveKey, salt empty, info 'msgr-history-part' || index as big-endian uint32, 32 bytes),
 *     sealed with the MSGR-5.5-IOS chunked AEAD (attachments-codec.ts, reused unchanged) under the all-zero 12-byte base
 *     nonce, so a swapped, re-ordered, dropped or truncated part never opens.
 *   - index and manifest: canonical JSON (sorted keys, no whitespace, `/` unescaped), closed objects; decoded strictly the
 *     same way (the canonical re-encoding must equal the bytes).
 * The v1 provisioning envelope (link-codec.ts) is unchanged: it never carries an archive key. Nothing here logs; a refusal is null.
 * No I/O; partDigest() and verifyPart() are async only to yield the event loop between 1 MiB steps (MSGR-11.96-DESKTOP).
 */
export const historyVersion = 1;
export const historyTransferInfo = 'msgr-history-transfer';
export const historyPartInfo = 'msgr-history-part';
/** The index part's key index (uploaded last). */
export const indexPartIndex = 0xffffffff;
export const archiveKeyBytes = 32, digestBytes = 32;
/** Every part is sealed under its own key and this all-zero base nonce. */
export const partNonceHex = '0'.repeat(nonceBytes * 2);
export const mediaWindowDays = 45, dayMs = 86_400_000, expirySeconds = 86_400;
export const decisionValues = Object.freeze(['transfer', 'startFresh'] as const);
export type DecisionValue = (typeof decisionValues)[number];
/** The decision plaintext's fields, in the producer's exact serialization order. */
export const decisionFields = Object.freeze(['v', 'decision', 'aci', 'deviceId', 'linkCode', 'archiveId', 'archiveKey', 'indexAttachmentId', 'indexDigest', 'expiresAt'] as const);
export type DecisionField = (typeof decisionFields)[number];
/** Present only in a `transfer` decision (optional on the wire, never null). */
export const decisionOptional = Object.freeze(['archiveId', 'archiveKey', 'indexAttachmentId', 'indexDigest', 'expiresAt'] as const);
export const decisionNullable = Object.freeze([] as const);
/** contract field -> serialized name, nullability, optionality and exact enum spelling, as this decoder reads them. */
export const decisionWire: Readonly<Record<DecisionField, Readonly<{ name: string; nullable: boolean; optional: boolean; enum?: readonly string[] }>>> = Object.freeze(
  Object.fromEntries(decisionFields.map((f) => [f, Object.freeze({ name: f, nullable: false, optional: (decisionOptional as readonly string[]).includes(f),
    ...(f === 'decision' ? { enum: decisionValues } : {}) })])) as Record<DecisionField, { name: string; nullable: boolean; optional: boolean; enum?: readonly string[] }>);
export const indexFields = Object.freeze(['archiveId', 'parts', 'v'] as const);
export const indexPartFields = Object.freeze(['attachmentId', 'digest', 'index', 'size'] as const);
export const manifestFields = Object.freeze(['aci', 'archiveId', 'conversations', 'createdAt', 'deviceId', 'expiresAt', 'media', 'mediaCutoff', 'messages', 'v'] as const);
export const manifestConversationFields = Object.freeze({ required: ['id', 'kind'], optional: ['peerAci', 'title'] } as const);
export const manifestMediaFields = Object.freeze({ required: ['contentType', 'messageId', 'part', 'position', 'size'], optional: ['durationMs', 'fileName'] } as const);
export const manifestMessageFields = Object.freeze({ required: ['conversationId', 'direction', 'id', 'timestamp'], optional: ['body', 'senderAci'] } as const);
export const conversationKinds = Object.freeze(['direct', 'group', 'noteToSelf'] as const);
export const directions = Object.freeze(['incoming', 'outgoing'] as const);
/** Bounds a hostile archive cannot pass (a part is at most the object store's 100 MiB sealed cap). */
export const maxParts = 100_000, maxIndexBytes = 16 * 1_048_576, maxLinkCode = 256, maxIdLength = 128, maxTitle = 4096, maxBody = 65_536, maxContentType = 255, maxFileName = 255;

export type HistoryDecision = Readonly<{ decision: 'startFresh'; aci: string; deviceId: number; linkCode: string }
  | { decision: 'transfer'; aci: string; deviceId: number; linkCode: string; archiveId: string; archiveKey: Buffer; indexAttachmentId: string;
    indexDigest: Buffer; expiresAt: number }>;
export type IndexPart = Readonly<{ attachmentId: string; digest: Buffer; index: number; size: number }>;
export type HistoryIndex = Readonly<{ archiveId: string; parts: readonly IndexPart[] }>;
export type ManifestConversation = Readonly<{ id: string; kind: (typeof conversationKinds)[number]; peerAci: string | null; title: string | null }>;
export type ManifestMedia = Readonly<{ contentType: string; messageId: string; part: number; position: number; size: number; durationMs: number | null; fileName: string | null }>;
export type ManifestMessage = Readonly<{ id: string; conversationId: string; direction: (typeof directions)[number]; timestamp: number; body: string | null; senderAci: string | null }>;
export type HistoryManifest = Readonly<{ aci: string; archiveId: string; deviceId: number; createdAt: number; expiresAt: number; mediaCutoff: number;
  conversations: readonly ManifestConversation[]; media: readonly ManifestMedia[]; messages: readonly ManifestMessage[] }>;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const closed = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) =>
  required.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const optional = <T>(v: Record<string, unknown>, key: string, valid: (x: unknown) => x is T): T | null | undefined =>
  (!Object.hasOwn(v, key) ? null : valid(v[key]) ? v[key] as T : undefined);
/** Parses UTF-8 JSON; undefined on anything else. */
function parse(bytes: Uint8Array, limit: number): unknown {
  if (bytes.length === 0 || bytes.length > limit) return undefined;
  try { return JSON.parse(utf8.decode(bytes)); } catch { return undefined; }
}
/** The bytes are exactly the canonical encoding of what they parse to (no whitespace, sorted keys, `/` unescaped). */
const canonical = (bytes: Uint8Array, value: unknown) => { try { return Buffer.from(canonicalJson(value), 'utf8').equals(Buffer.from(bytes)); } catch { return false; } };

/** The decision plaintext the producer writes for `d` (also the strict decoder's reference form). */
export function encodeDecision(d: HistoryDecision): Buffer {
  const base = { v: historyVersion, decision: d.decision, aci: d.aci, deviceId: d.deviceId, linkCode: d.linkCode };
  const value = d.decision === 'transfer' ? { ...base, archiveId: d.archiveId, archiveKey: d.archiveKey.toString('base64'), indexAttachmentId: d.indexAttachmentId,
    indexDigest: d.indexDigest.toString('base64'), expiresAt: d.expiresAt } : base;
  return Buffer.from(JSON.stringify(value), 'utf8');
}
/**
 * One opened decision plaintext, or null: v 1, a decision of exactly `transfer` | `startFresh`, a lowercase aci, a device id
 * >= 2 (a linked device), a non-empty link code, and for `transfer` a lowercase archive id and index attachment id, a
 * 32-byte archive key, a 32-byte index digest and a ms-epoch expiresAt; for `startFresh` none of those. The bytes must be
 * exactly the producer's serialization of that value, so the binding fields cannot be smuggled in another form.
 */
export function decodeDecision(bytes: Uint8Array): HistoryDecision | null {
  const v = parse(bytes, 4096);
  if (!isObject(v) || v.v !== historyVersion || !(decisionValues as readonly unknown[]).includes(v.decision) || !isLowerUuid(v.aci)
    || !count(v.deviceId) || v.deviceId < 2 || v.deviceId > 0x7fffffff || !text(v.linkCode, maxLinkCode)) return null;
  const base = { aci: v.aci, deviceId: v.deviceId, linkCode: v.linkCode };
  let decision: HistoryDecision;
  if (v.decision === 'startFresh') {
    if (!closed(v, decisionFields.slice(0, 5))) return null;
    decision = { decision: 'startFresh', ...base };
  } else {
    if (!closed(v, decisionFields)) return null;
    const archiveKey = strictBase64(v.archiveKey, archiveKeyBytes), indexDigest = strictBase64(v.indexDigest, digestBytes);
    if (!isLowerUuid(v.archiveId) || !isLowerUuid(v.indexAttachmentId) || !archiveKey || !indexDigest || !count(v.expiresAt)) { archiveKey?.fill(0); return null; }
    decision = { decision: 'transfer', ...base, archiveId: v.archiveId, archiveKey, indexAttachmentId: v.indexAttachmentId, indexDigest, expiresAt: v.expiresAt };
  }
  const reference = encodeDecision(decision);
  const exact = reference.equals(Buffer.from(bytes));
  reference.fill(0);
  if (!exact) { if (decision.decision === 'transfer') decision.archiveKey.fill(0); return null; }
  return Object.freeze(decision);
}

/** The 32-byte key of part `index` (0 = manifest, n = media, indexPartIndex = the index). The caller zeroes it. */
export function partKey(archiveKey: Uint8Array, index: number): Buffer {
  if (archiveKey.length !== archiveKeyBytes || !Number.isInteger(index) || index < 0 || index > indexPartIndex) throw new Error('history part refused');
  const info = Buffer.alloc(historyPartInfo.length + 4);
  info.write(historyPartInfo, 0, 'utf8'); info.writeUInt32BE(index >>> 0, historyPartInfo.length);
  return Buffer.from(hkdfSync('sha256', archiveKey, Buffer.alloc(0), info, 32));
}
const zeroNonce = () => Buffer.alloc(nonceBytes);
/**
 * The SHA-256 of a part's ciphertext (what the index and indexDigest carry), hashed in 1 MiB slices with an event-loop turn
 * between them (MSGR-11.96-DESKTOP: a 100 MiB part never holds the main process for the whole hash).
 */
export const partDigest = (sealed: Uint8Array): Promise<Buffer> => sealedDigest(sealed);
/** Opens one whole part (in memory; the caller zeroes it); throws (no detail) on any tampered, truncated or swapped chunk. */
export function openPart(archiveKey: Uint8Array, index: number, sealed: Uint8Array): Buffer {
  const key = partKey(archiveKey, index);
  try { return openChunked(key, zeroNonce(), sealed); } finally { key.fill(0); }
}
/**
 * Verifies one part chunk by chunk without keeping its plaintext (each chunk zeroed, an event-loop turn after each): its
 * plaintext length, or null. The same yielding verify as attachments.ts (attachments-codec.ts openedLength).
 */
export async function verifyPart(archiveKey: Uint8Array, index: number, sealed: Uint8Array): Promise<number | null> {
  const key = partKey(archiveKey, index);
  try { return await openedLength(key, zeroNonce(), sealed); } finally { key.fill(0); }
}

/** The opened index part: {archiveId, parts: [{attachmentId, digest, index, size}], v: 1}, indices exactly 0..n-1 in order. */
export function decodeIndex(bytes: Uint8Array): HistoryIndex | null {
  const v = parse(bytes, maxIndexBytes);
  if (!isObject(v) || !closed(v, indexFields) || v.v !== historyVersion || !isLowerUuid(v.archiveId) || !Array.isArray(v.parts)
    || v.parts.length === 0 || v.parts.length > maxParts || !canonical(bytes, v)) return null;
  const parts: IndexPart[] = [];
  for (const [i, p] of (v.parts as unknown[]).entries()) {
    if (!isObject(p) || !closed(p, indexPartFields) || !isLowerUuid(p.attachmentId) || p.index !== i || !count(p.size) || p.size < 16 || p.size > attachmentMaxBytes) return null;
    const digest = strictBase64(p.digest, digestBytes);
    if (!digest) return null;
    parts.push(Object.freeze({ attachmentId: p.attachmentId, digest, index: i, size: p.size }));
  }
  if (new Set(parts.map((p) => p.attachmentId)).size !== parts.length) return null;
  return Object.freeze({ archiveId: v.archiveId, parts: Object.freeze(parts) });
}

function decodeConversation(c: unknown): ManifestConversation | null {
  if (!isObject(c) || !closed(c, manifestConversationFields.required, manifestConversationFields.optional) || !text(c.id, maxIdLength)
    || !(conversationKinds as readonly unknown[]).includes(c.kind)) return null;
  const peerAci = optional(c, 'peerAci', isLowerUuid), title = optional(c, 'title', (x): x is string => text(x, maxTitle));
  if (peerAci === undefined || title === undefined || (peerAci !== null) !== (c.kind === 'direct')) return null;
  return Object.freeze({ id: c.id, kind: c.kind as ManifestConversation['kind'], peerAci, title });
}
function decodeMedia(m: unknown, parts: number): ManifestMedia | null {
  if (!isObject(m) || !closed(m, manifestMediaFields.required, manifestMediaFields.optional) || !text(m.contentType, maxContentType) || !text(m.messageId, maxIdLength)
    || !count(m.part) || m.part < 1 || m.part >= parts || !count(m.position) || !count(m.size)) return null;
  const durationMs = optional(m, 'durationMs', count), fileName = optional(m, 'fileName', (x): x is string => text(x, maxFileName));
  if (durationMs === undefined || fileName === undefined) return null;
  return Object.freeze({ contentType: m.contentType, messageId: m.messageId, part: m.part, position: m.position, size: m.size, durationMs, fileName });
}
function decodeMessage(m: unknown): ManifestMessage | null {
  if (!isObject(m) || !closed(m, manifestMessageFields.required, manifestMessageFields.optional) || !text(m.id, maxIdLength) || !text(m.conversationId, maxIdLength)
    || !(directions as readonly unknown[]).includes(m.direction) || !count(m.timestamp)) return null;
  const body = optional(m, 'body', (x): x is string => typeof x === 'string' && x.length <= maxBody), senderAci = optional(m, 'senderAci', isLowerUuid);
  if (body === undefined || senderAci === undefined) return null;
  return Object.freeze({ id: m.id, conversationId: m.conversationId, direction: m.direction as ManifestMessage['direction'], timestamp: m.timestamp, body, senderAci });
}
/**
 * The opened manifest (part 0) of an index with `parts` parts, or null: the closed producer shape, every message in a listed
 * conversation, ids unique, every media file naming a listed message and a distinct part 1..parts-1, and a mediaCutoff
 * no earlier than 46 days (the 45-day window plus the decision's one-day expiry) before createdAt and not after it.
 * MSGR-11.96-DESKTOP: createdAt is tied to expiresAt by the producer's rule (schema policy.expiry: expiresAt = createdAt +
 * expirySeconds * 1000), so with history-import.ts pinning expiresAt to the decision's (itself bounded by this clock) the
 * cutoff check never rests on a createdAt the producer could set freely.
 */
export function decodeManifest(bytes: Uint8Array, parts: number): HistoryManifest | null {
  const v = parse(bytes, attachmentMaxBytes);
  if (!isObject(v) || !closed(v, manifestFields) || v.v !== historyVersion || !isLowerUuid(v.aci) || !isLowerUuid(v.archiveId) || !count(v.deviceId)
    || !count(v.createdAt) || !count(v.expiresAt) || !count(v.mediaCutoff) || !Array.isArray(v.conversations) || !Array.isArray(v.media) || !Array.isArray(v.messages)
    || v.expiresAt !== v.createdAt + expirySeconds * 1000
    || v.mediaCutoff > v.createdAt || v.mediaCutoff < v.createdAt - (mediaWindowDays + 1) * dayMs || !canonical(bytes, v)) return null;
  const conversations = (v.conversations as unknown[]).map(decodeConversation), messages = (v.messages as unknown[]).map(decodeMessage);
  const media = (v.media as unknown[]).map((m) => decodeMedia(m, parts));
  if (conversations.some((c) => c === null) || messages.some((m) => m === null) || media.some((m) => m === null)) return null;
  const convIds = new Set(conversations.map((c) => c!.id)), msgIds = new Set(messages.map((m) => m!.id));
  if (convIds.size !== conversations.length || msgIds.size !== messages.length || !messages.every((m) => convIds.has(m!.conversationId))
    || !media.every((m) => msgIds.has(m!.messageId)) || new Set(media.map((m) => m!.part)).size !== media.length) return null;
  return Object.freeze({ aci: v.aci, archiveId: v.archiveId, deviceId: v.deviceId, createdAt: v.createdAt, expiresAt: v.expiresAt, mediaCutoff: v.mediaCutoff,
    conversations: Object.freeze(conversations as ManifestConversation[]), media: Object.freeze(media as ManifestMedia[]), messages: Object.freeze(messages as ManifestMessage[]) });
}
/** Whether a media file's plaintext size matches its part's sealed size in the index. */
export const mediaFits = (media: ManifestMedia, sealedSize: number) => { try { return sealedLength(media.size) === sealedSize; } catch { return false; } };
