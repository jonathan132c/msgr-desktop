import { isCiphertext, isGuid, maxDeviceId, maxRegistrationId, messagesPath } from './delivery-codec.js';

/**
 * The call wire codec (MSGR-15.9-DESKTOP): pure and strict, main process only. Every name is transcribed from the
 * implemented producers, never invented:
 *   - the `call` content document (MSGR-8.2-ANDROID, contracts/msgr-8-2-android.yaml content-document-call; msgr-android
 *     core/content/CallJson.kt + docs/content-schema.md vectors call-offer / call-ice / call-hangup): canonical JSON in
 *     the order v, kind, callId, type, sdp?, candidates?, video, reason?, zero-padded to the next multiple of 160 bytes
 *     before libsignal SessionCipher encrypts it; envelope type `call` whatever libsignal's message type.
 *   - GET /v1/calling/turn (MSGR-8.1-SERVER, msgr-server src/calling/routes.ts turnCredentialSchema): exactly
 *     {username, password, uris (at least 2: a plain turn: and a TLS turns: URI), ttl}; 503 UNAVAILABLE when TURN is unset.
 *   - PUT /v1/messages/:aci items with the optional per-item `callOffer` flag (MSGR-8.1-SERVER, src/messages/routes.ts):
 *     true only on a `call` envelope carrying an offer; it drives the push wake only and is never stored.
 *   - GET /v1/keys/:aci/:deviceId (MSGR-1.5-SERVER, src/keys/routes.ts): {identityKey, devices: [{deviceId,
 *     registrationId, signedPreKey, preKey?, pqPreKey}]}, Kyber keys raw (no 0x08 type byte, MSGR-1.10-SERVER).
 * SDP and ICE lines name network addresses: nothing here logs, echoes or returns them to the renderer except through
 * the reviewed media task (call-media.ts).
 */
export const callDocumentVersion = 1;
export const callKind = 'call';
/** The content document's fields in canonical order (content-document-call). */
export const callDocumentFields = Object.freeze(['v', 'kind', 'callId', 'type', 'sdp', 'candidates', 'video', 'reason'] as const);
export const callDocumentOptional = Object.freeze(['sdp', 'candidates', 'reason'] as const);
export const callMessageTypes = Object.freeze(['offer', 'answer', 'ice', 'hangup', 'busy'] as const);
export type CallMessageType = (typeof callMessageTypes)[number];
export const callEndReasons = Object.freeze(['normal', 'timeout', 'declined', 'failed'] as const);
export type CallEndReason = (typeof callEndReasons)[number];
export const candidateFields = Object.freeze(['sdpMid', 'sdpMLineIndex', 'candidate'] as const);
export type IceCandidate = Readonly<{ sdpMid: string; sdpMLineIndex: number; candidate: string }>;
export type CallDocument = Readonly<{ v: 1; kind: 'call'; callId: string; type: CallMessageType; sdp?: string;
  candidates?: readonly IceCandidate[]; video: boolean; reason?: CallEndReason }>;
/** msgr-android ContentCodec.PADDING_BLOCK. */
export const paddingBlock = 160;
/** CallJson MAX_CALL_ID; SDP and candidate bounds keep one document well under the server's MAX_CONTENT_BYTES. */
export const maxCallId = 128;
export const maxSdpChars = 64 * 1024;
export const maxCandidates = 64;
export const maxCandidateChars = 1024;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) => {
  const keys = Object.keys(v);
  return required.every((k) => keys.includes(k)) && keys.every((k) => required.includes(k) || optional.includes(k));
};
const parseJson = (bytes: Uint8Array | string): unknown => {
  try { return JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return undefined; }
};
const boundedString = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
function validCandidate(c: unknown): c is IceCandidate {
  return isObject(c) && exactKeys(c, candidateFields) && typeof c.sdpMid === 'string' && c.sdpMid.length <= 64
    && typeof c.sdpMLineIndex === 'number' && Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex <= 255
    && boundedString(c.candidate, maxCandidateChars);
}
/** True when `doc` is exactly a call document an msgr peer reads (CallJson.read + complete()). */
export function validCallDocument(doc: unknown): doc is CallDocument {
  if (!isObject(doc) || !exactKeys(doc, ['v', 'kind', 'callId', 'type', 'video'], callDocumentOptional)) return false;
  const { v, kind, callId, type, sdp, candidates, video, reason } = doc;
  if (v !== callDocumentVersion || kind !== callKind || !boundedString(callId, maxCallId) || typeof video !== 'boolean') return false;
  if (!(callMessageTypes as readonly unknown[]).includes(type)) return false;
  if (sdp !== undefined && !boundedString(sdp, maxSdpChars)) return false;
  if (candidates !== undefined && !(Array.isArray(candidates) && candidates.length <= maxCandidates && candidates.every(validCandidate))) return false;
  if (reason !== undefined && !(callEndReasons as readonly unknown[]).includes(reason)) return false;
  if (type === 'offer' || type === 'answer') return sdp !== undefined;
  if (type === 'ice') return Array.isArray(candidates) && candidates.length > 0;
  return true;
}
/** The canonical JSON (field order fixed, optional fields omitted), or a throw for an invalid document. */
export function encodeCallDocument(doc: CallDocument): string {
  if (!validCallDocument(doc)) throw new Error('call document refused');
  const out: Record<string, unknown> = { v: doc.v, kind: doc.kind, callId: doc.callId, type: doc.type };
  if (doc.sdp !== undefined) out.sdp = doc.sdp;
  if (doc.candidates !== undefined) out.candidates = doc.candidates.map((c) => ({ sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, candidate: c.candidate }));
  out.video = doc.video;
  if (doc.reason !== undefined) out.reason = doc.reason;
  return JSON.stringify(out);
}
/** `bytes` zero-padded to the next multiple of 160 (an exact multiple, and empty input to one block). */
export function pad(bytes: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bytes.length / paddingBlock));
  const out = new Uint8Array(blocks * paddingBlock);
  out.set(bytes);
  return out;
}
/** `padded` without its trailing zero bytes (JSON text never ends in one). */
export function unpad(padded: Uint8Array): Uint8Array {
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end--;
  return padded.subarray(0, end);
}
/** The padded plaintext SessionCipher encrypts. */
export const callPlaintext = (doc: CallDocument): Uint8Array => pad(new TextEncoder().encode(encodeCallDocument(doc)));
/** A decrypted, padded content document as a call document, or null (another kind, a later version, off-schema). */
export function decodeCallPlaintext(padded: Uint8Array): CallDocument | null {
  const value = parseJson(unpad(padded));
  return validCallDocument(value) ? Object.freeze({ ...value }) as CallDocument : null;
}

/** True for a candidate line gathered through the TURN relay (`typ relay`); host, srflx and prflx lines are not. */
export const isRelayCandidate = (c: IceCandidate): boolean => / typ relay(?: |$)/.test(c.candidate);
/** Always relay (AC2): only relay candidates are ever signaled or applied. */
export const relayOnly = (candidates: readonly IceCandidate[]): IceCandidate[] => candidates.filter((c) => validCandidate(c) && isRelayCandidate(c));
/** An SDP with every non-relay `a=candidate:` line removed (a gathered-then-serialized description may embed candidates). */
export function relayOnlySdp(sdp: string): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  return sdp.split(eol).filter((line) => !line.startsWith('a=candidate:') || / typ relay(?: |$)/.test(line)).join(eol);
}

export const turnPath = '/v1/calling/turn';
export const turnFields = Object.freeze(['username', 'password', 'uris', 'ttl'] as const);
export type TurnCredential = Readonly<{ username: string; password: string; uris: readonly string[]; ttl: number }>;
export type TurnAnswer = Readonly<{ kind: 'ok'; credential: TurnCredential } | { kind: 'unavailable' } | { kind: 'failed' }>;
/** msgr-server TURN_URI_PATTERN (src/config.ts), verbatim. */
export const turnUriPattern = /^turns?:[A-Za-z0-9.-]+(:[0-9]{1,5})?(\?transport=(udp|tcp))?$/;
const turnUri = turnUriPattern;
/**
 * GET /v1/calling/turn: 200 with exactly the schema's fields is `ok`; the server's 503 {error: {code: UNAVAILABLE}} is
 * `unavailable` (TURN not configured); anything else (an off-schema 200, a 401/429/5xx, a non-turn URI) is `failed`.
 * Neither failure ever yields a direct or unrelayed configuration.
 */
export function decodeTurnAnswer(status: number, body: Uint8Array | string): TurnAnswer {
  const value = parseJson(body);
  if (status === 503 && isObject(value) && isObject(value.error) && value.error.code === 'UNAVAILABLE') return Object.freeze({ kind: 'unavailable' });
  if (status !== 200 || !isObject(value) || !exactKeys(value, turnFields)) return Object.freeze({ kind: 'failed' });
  const { username, password, uris, ttl } = value;
  if (!boundedString(username, 512) || !boundedString(password, 512) || !Number.isSafeInteger(ttl) || (ttl as number) <= 0
    || !Array.isArray(uris) || uris.length < 2 || uris.length > 8 || !uris.every((u) => typeof u === 'string' && u.length <= 256 && turnUri.test(u))
    || !uris.some((u: string) => u.startsWith('turn:')) || !uris.some((u: string) => u.startsWith('turns:'))) {
    return Object.freeze({ kind: 'failed' });
  }
  return Object.freeze({ kind: 'ok', credential: Object.freeze({ username, password, uris: Object.freeze([...uris as string[]]), ttl: ttl as number }) });
}
/** The relay-only RTCConfiguration a call's media peer is built from: one ICE server with exactly the returned URIs. */
export type RelayConfiguration = Readonly<{ iceTransportPolicy: 'relay'; iceServers: readonly [Readonly<{ urls: readonly string[]; username: string; credential: string }>] }>;
export const relayConfiguration = (c: TurnCredential): RelayConfiguration => Object.freeze({ iceTransportPolicy: 'relay',
  iceServers: Object.freeze([Object.freeze({ urls: Object.freeze([...c.uris]), username: c.username, credential: c.password })] as const) });

/** One sealed call item for PUT /v1/messages/:aci; `callOffer` only on an offer (the server refuses it elsewhere). */
export type CallItem = Readonly<{ destinationDeviceId: number; destinationRegistrationId: number; content: string }>;
export function encodeCallSendBody(timestamp: number, items: readonly CallItem[], offer: boolean): string {
  const devices = new Set(items.map((m) => m?.destinationDeviceId));
  const valid = (m: CallItem) => Number.isInteger(m.destinationDeviceId) && m.destinationDeviceId >= 1 && m.destinationDeviceId <= maxDeviceId
    && Number.isInteger(m.destinationRegistrationId) && m.destinationRegistrationId >= 0 && m.destinationRegistrationId <= maxRegistrationId
    && isCiphertext(m.content);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || items.length === 0 || items.length > 50 || devices.size !== items.length || !items.every(valid)) {
    throw new Error('send refused');
  }
  return JSON.stringify({ timestamp, messages: items.map((m) => ({ destinationDeviceId: m.destinationDeviceId,
    destinationRegistrationId: m.destinationRegistrationId, type: callKind, content: m.content, ...(offer ? { callOffer: true } : {}) })) });
}
export const callMessagesPath = (aci: string): string => {
  if (!isGuid(aci)) throw new Error('request refused');
  return `${messagesPath}/${aci.toLowerCase()}`;
};

export const keysPath = (aci: string, device: number | '*'): string => {
  if (!isGuid(aci) || !(device === '*' || (Number.isInteger(device) && device >= 1 && device <= maxDeviceId))) throw new Error('request refused');
  return `/v1/keys/${aci.toLowerCase()}/${device}`;
};
type WireKey = { keyId: number; publicKey: Uint8Array; signature?: Uint8Array };
export type BundleDevice = Readonly<{ deviceId: number; registrationId: number; signedPreKey: Required<WireKey>; preKey?: WireKey; pqPreKey: Required<WireKey> }>;
export type PeerBundles = Readonly<{ identityKey: Uint8Array; devices: readonly BundleDevice[] }>;
const b64 = (v: unknown, bytes?: number): Uint8Array | null => {
  if (!isCiphertext(v)) return null;
  const out = new Uint8Array(Buffer.from(v, 'base64'));
  return bytes === undefined || out.length === bytes ? out : null;
};
const keyId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffff;
function wireKey(v: unknown, signed: boolean, bytes: number): WireKey | null {
  if (!isObject(v) || !exactKeys(v, signed ? ['keyId', 'publicKey', 'signature'] : ['keyId', 'publicKey']) || !keyId(v.keyId)) return null;
  const publicKey = b64(v.publicKey, bytes), signature = signed ? b64(v.signature, 64) : undefined;
  if (!publicKey || signature === null) return null;
  return signature ? { keyId: v.keyId, publicKey, signature } : { keyId: v.keyId, publicKey };
}
/** GET /v1/keys/:aci/:deviceId 200, exactly (EC keys 33 bytes, Kyber keys raw 1568 bytes), or null. */
export function decodeBundles(status: number, body: Uint8Array | string): PeerBundles | null {
  const value = parseJson(body);
  if (status !== 200 || !isObject(value) || !exactKeys(value, ['identityKey', 'devices']) || !Array.isArray(value.devices)) return null;
  const identityKey = b64(value.identityKey, 33);
  if (!identityKey || value.devices.length === 0 || value.devices.length > 16) return null;
  const devices: BundleDevice[] = [];
  for (const d of value.devices) {
    if (!isObject(d) || !exactKeys(d, ['deviceId', 'registrationId', 'signedPreKey', 'pqPreKey'], ['preKey'])) return null;
    const { deviceId, registrationId } = d;
    if (!Number.isInteger(deviceId) || (deviceId as number) < 1 || (deviceId as number) > maxDeviceId
      || !Number.isInteger(registrationId) || (registrationId as number) < 0 || (registrationId as number) > maxRegistrationId) return null;
    const signedPreKey = wireKey(d.signedPreKey, true, 33), pqPreKey = wireKey(d.pqPreKey, true, 1568);
    const preKey = d.preKey === undefined ? undefined : wireKey(d.preKey, false, 33);
    if (!signedPreKey || !pqPreKey || preKey === null) return null;
    devices.push(Object.freeze({ deviceId: deviceId as number, registrationId: registrationId as number,
      signedPreKey: signedPreKey as Required<WireKey>, pqPreKey: pqPreKey as Required<WireKey>, ...(preKey ? { preKey } : {}) }));
  }
  return Object.freeze({ identityKey, devices: Object.freeze(devices) });
}
