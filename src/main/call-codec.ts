import { canonicalJson, isLowerUuid, pad, syncDocumentVersion, unpad } from './sync-codec.js';

/**
 * MSGR-15.9-DESKTOP: the published `call` content document (msgr-ios docs/content-schema.md "Calls", MSGR-8.3-IOS /
 * MSGR-8.2-ANDROID; pure, the desktop's single owner) and the MSGR-8.1-SERVER TURN credential answer
 * (msgr-server src/calling/routes.ts turnCredentialSchema). Nothing here is desktop-proposed:
 *   - {v: 1, kind: "call", callId (lowercase UUID), type offer | answer | ice | hangup | busy, video (always written),
 *     sdp (offer / answer only, non-empty), candidates (ice only, non-empty [{candidate, sdpMLineIndex, sdpMid}]),
 *     reason ("timeout", hangup only)}, written canonical (keys sorted at every level) and zero-padded to 160 bytes like every
 *     content document, so the bytes equal the producer's vectors (test/call-codec.test.mjs); read with the producer's rules
 *     (any key order, unknown keys ignored) and refused WHOLE (null) on anything else ("Anything else is Unsupported").
 *   - GET /v1/calling/turn 200 {username, password, uris (>= 2 turn: / turns: URIs), ttl}: exactly those four fields, else null.
 * The SDP carries the DTLS fingerprint that binds the media keys: secureSdp() is the main process's re-derivation that a
 * session description can only ever negotiate DTLS-SRTP (never plain RTP or SDES keys), and, for this computer's own
 * descriptions, only relay candidates (the desktop always relays: there is no direct path to fall back to).
 */
export const callKind = 'call';
export const callTypes = Object.freeze(['offer', 'answer', 'ice', 'hangup', 'busy'] as const);
export const callHangupReasons = Object.freeze(['timeout'] as const);
export const maxSdpLength = 32_768, maxCandidates = 32, maxCandidateLength = 1024, maxSdpMidLength = 64;
/** The wire field names the contract record pins (contracts/msgr-15-9-desktop.yaml dependsOn content-document-call). */
export const callWire = Object.freeze(['v', 'kind', 'callId', 'type', 'video', 'sdp', 'candidates', 'reason'] as const);
export const callOptional = Object.freeze(['sdp', 'candidates', 'reason'] as const);
export const turnWire = Object.freeze(['username', 'password', 'uris', 'ttl'] as const);
export const turnPath = '/v1/calling/turn';

export type CallType = typeof callTypes[number];
export type CallCandidate = Readonly<{ candidate: string; sdpMLineIndex: number; sdpMid: string }>;
export type CallDocument = Readonly<{ callId: string; type: CallType; video: boolean; sdp?: string; candidates?: readonly CallCandidate[];
  reason?: typeof callHangupReasons[number] }>;
export type TurnCredential = Readonly<{ username: string; password: string; uris: readonly string[]; ttl: number }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const index = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 64;
const sdpText = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= maxSdpLength;
function candidateOf(v: unknown): CallCandidate | null {
  if (!isObject(v) || typeof v.candidate !== 'string' || v.candidate === '' || v.candidate.length > maxCandidateLength || /[\r\n]/.test(v.candidate)
    || !index(v.sdpMLineIndex) || typeof v.sdpMid !== 'string' || v.sdpMid.length > maxSdpMidLength) return null;
  return Object.freeze({ candidate: v.candidate, sdpMLineIndex: v.sdpMLineIndex, sdpMid: v.sdpMid });
}
const candidateList = (v: unknown): CallCandidate[] | null => {
  if (!Array.isArray(v) || v.length === 0 || v.length > maxCandidates) return null;
  const out = v.map(candidateOf);
  return out.every((c) => c !== null) ? out as CallCandidate[] : null;
};

/** The producer's per-type rules over an already-typed value; null when any is broken. */
function checked(v: Record<string, unknown>): CallDocument | null {
  if (!isLowerUuid(v.callId) || !(callTypes as readonly unknown[]).includes(v.type) || typeof v.video !== 'boolean') return null;
  const type = v.type as CallType, has = (k: string) => v[k] !== undefined;
  if ((type === 'offer' || type === 'answer') !== has('sdp') || (type === 'ice') !== has('candidates')) return null;
  if (has('reason') && (type !== 'hangup' || !(callHangupReasons as readonly unknown[]).includes(v.reason))) return null;
  if (has('sdp') && !sdpText(v.sdp)) return null;
  const candidates = has('candidates') ? candidateList(v.candidates) : null;
  if (has('candidates') && !candidates) return null;
  return Object.freeze({ callId: v.callId, type, video: v.video, ...(has('sdp') ? { sdp: v.sdp as string } : {}),
    ...(candidates ? { candidates: Object.freeze(candidates) } : {}), ...(has('reason') ? { reason: 'timeout' as const } : {}) });
}

/** The padded canonical bytes of one call step; throws on any document the producer would not write. */
export function encodeCall(doc: CallDocument): Buffer {
  const value = isObject(doc) ? checked(doc as unknown as Record<string, unknown>) : null;
  if (!value) throw new Error('call refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: callKind, ...value }), 'utf8'));
}

/** One decrypted, padded content document read as a call step, or null when it is not a valid one (refused whole). */
export function decodeCall(padded: Uint8Array): CallDocument | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))); } catch { return null; }
  if (!isObject(value) || value.v !== syncDocumentVersion || value.kind !== callKind) return null;
  return checked(value);
}

/** GET /v1/calling/turn's 200 body, exactly the four fields (turn: / turns: URIs only, a plain and a TLS one), else null. */
export function decodeTurnCredential(body: Uint8Array): TurnCredential | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return null; }
  if (!isObject(value) || Object.keys(value).length !== turnWire.length || !turnWire.every((k) => Object.hasOwn(value, k))) return null;
  const { username, password, uris, ttl } = value;
  const uri = (u: unknown): u is string => typeof u === 'string' && u.length <= 512 && /^turns?:[^\s/?#]+(\?transport=(udp|tcp))?$/.test(u);
  if (typeof username !== 'string' || username === '' || username.length > 512 || typeof password !== 'string' || password === '' || password.length > 512
    || !Array.isArray(uris) || uris.length < 2 || uris.length > 8 || !uris.every(uri) || !uris.some((u) => u.startsWith('turn:'))
    || !uris.some((u) => u.startsWith('turns:')) || typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl <= 0) return null;
  return Object.freeze({ username, password, uris: Object.freeze([...uris]), ttl });
}

/**
 * Whether a session description can only negotiate DTLS-SRTP: at least one m= line, every m= line's profile
 * UDP/TLS/RTP/SAVPF (or a rejected port-0 line), a sha-256 DTLS fingerprint and a setup role, and no SDES a=crypto key. With
 * `relayOnly` (this computer's own descriptions) every candidate it carries must be a relay candidate.
 */
export function secureSdp(sdp: unknown, relayOnly: boolean): boolean {
  if (!sdpText(sdp)) return false;
  const lines = sdp.split(/\r?\n/).filter((l) => l !== '');
  const media = lines.filter((l) => l.startsWith('m='));
  if (media.length === 0 || lines.some((l) => l.startsWith('a=crypto:'))) return false;
  if (!media.every((m) => { const [, port, proto] = m.split(' '); return proto === 'UDP/TLS/RTP/SAVPF' || port === '0'; })) return false;
  if (!lines.some((l) => /^a=fingerprint:sha-256 [0-9A-F]{2}(:[0-9A-F]{2}){31}$/i.test(l)) || !lines.some((l) => /^a=setup:(actpass|active|passive)$/.test(l))) return false;
  return !relayOnly || lines.filter((l) => l.startsWith('a=candidate:')).every((l) => / typ relay( |$)/.test(l));
}
/** How many relay candidates a description carries (none = the relay produced nothing: TURN unavailable). */
export const relayCandidates = (sdp: string) => sdp.split(/\r?\n/).filter((l) => l.startsWith('a=candidate:') && / typ relay( |$)/.test(l)).length;
