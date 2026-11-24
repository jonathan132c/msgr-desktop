/**
 * The delivery wire codec (MSGR-12.12-DESKTOP): pure and strict, main process only. Every name below is transcribed from
 * the implemented msgr-server code, never from a hypothetical endpoint:
 *   - msgr-protocol-compatibility-v1 (MSGR-1.11-SERVER, src/compat/policy.ts): the optional x-msgr-protocol (decimal
 *     integer) and x-msgr-client (bounded product/version tokens) request headers this client sends on the delivery
 *     socket upgrade and every delivery request, and the 426 refusal {error: {code: PROTOCOL_INCOMPATIBLE, message,
 *     requestId}, compat: {acceptedMin, acceptedMax, updateUrl|null}}. The client never omits x-msgr-protocol (absent
 *     means the legacy protocol 1 on the server) and never retries with another version: a refusal is terminal here.
 *   - the delivery socket frames (MSGR-1.7-SERVER, src/delivery/websocket.ts + src/messages/message-store.ts): the
 *     server pushes {guid, type, sourceAci, sourceDeviceId, timestamp, content[, groupId]} and deletes an envelope only
 *     on the client's exact {"ack": "<guid>"}, redelivering every unacked one on the next connect.
 *   - PUT /v1/messages/:aci (MSGR-1.6-SERVER, src/messages/routes.ts): body {timestamp, messages: [{destinationDeviceId,
 *     destinationRegistrationId, type, content}]}, answered 200 {} / 409 {error, missingDevices, extraDevices} / 410
 *     {error, staleDevices}.
 *   - PUT /v1/groups/:id/messages (MSGR-6.1-SERVER, src/groups/routes.ts; MSGR-14.1-DESKTOP group send): below.
 * Content stays opaque ciphertext (base64); nothing here decrypts, logs or echoes a value.
 */
export const protocolVersion = 1;
export const protocolHeader = 'x-msgr-protocol';
export const clientHeader = 'x-msgr-client';
/** The server's x-msgr-client rule (CLIENT_PATTERN, MAX_CLIENT_METADATA_LENGTH). */
export const clientPattern = /^[A-Za-z0-9._/+-]+( [A-Za-z0-9._/+-]+)*$/;
export const maxClientMetadataLength = 64;
export const incompatibleStatus = 426;
export const incompatibleCode = 'PROTOCOL_INCOMPATIBLE';
/** The msgr-protocol-compatibility-v1 fields this client sends or decodes, as contract field -> serialized name. */
export const compatWire = Object.freeze({
  'x-msgr-protocol': 'x-msgr-protocol', 'x-msgr-client': 'x-msgr-client', 'error.code': 'code', 'error.message': 'message',
  'error.requestId': 'requestId', 'compat.acceptedMin': 'acceptedMin', 'compat.acceptedMax': 'acceptedMax', 'compat.updateUrl': 'updateUrl',
} as const);
/** Fields whose value may be JSON null (only the update destination: MSGR_COMPAT_UPDATE_URL unset). */
export const compatNullable = Object.freeze(['compat.updateUrl'] as const);
/** Request headers the server treats as optional (it reads their absence as legacy protocol 1); this client always sends both. */
export const compatOptional = Object.freeze(['x-msgr-protocol', 'x-msgr-client'] as const);
/** The exact, case-sensitive error.code values this client decodes as an incompatibility. */
export const compatErrorCodes = Object.freeze([incompatibleCode] as const);

export type CompatAdvice = Readonly<{ acceptedMin: number; acceptedMax: number; updateUrl: string | null }>;

/** The two compatibility headers for this build, or null when the metadata would break the server's rule. */
export function protocolHeaders(appVersion: string, platform: string): Record<string, string> | null {
  const client = `msgr-desktop/${appVersion} ${platform}`;
  if (client.length > maxClientMetadataLength || !clientPattern.test(client)) return null;
  return { [protocolHeader]: String(protocolVersion), [clientHeader]: client };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) => {
  const keys = Object.keys(v);
  return required.every((k) => keys.includes(k)) && keys.every((k) => required.includes(k) || optional.includes(k));
};
const parseJson = (bytes: Uint8Array | string): unknown => {
  try { return JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return undefined; }
};
const protocolNumber = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9999;

/**
 * Decodes the 426 incompatibility result exactly, or null. A 426 whose body is not exactly the server's envelope is NOT
 * an incompatibility (null): the caller treats it as an unreachable server and keeps its queue, it never downgrades.
 */
export function decodeCompatRefusal(status: number, body: Uint8Array | string): CompatAdvice | null {
  if (status !== incompatibleStatus) return null;
  const value = parseJson(body);
  if (!isObject(value) || !exactKeys(value, ['error', 'compat'])) return null;
  const { error, compat } = value;
  if (!isObject(error) || !exactKeys(error, ['code', 'message', 'requestId']) || error.code !== incompatibleCode
    || typeof error.message !== 'string' || typeof error.requestId !== 'string') return null;
  if (!isObject(compat) || !exactKeys(compat, ['acceptedMin', 'acceptedMax', 'updateUrl'])) return null;
  const { acceptedMin, acceptedMax, updateUrl } = compat;
  if (!protocolNumber(acceptedMin) || !protocolNumber(acceptedMax) || (updateUrl !== null && typeof updateUrl !== 'string')) return null;
  return Object.freeze({ acceptedMin, acceptedMax, updateUrl });
}

/** The server's envelope type vocabulary (msgr-server src/messages/envelope-type.ts ENVELOPE_TYPES, in order; MSGR-23.4-DESKTOP: `story`, MSGR-23.1-SERVER code 7). */
export const envelopeTypes = Object.freeze(['prekey', 'ciphertext', 'receipt', 'typing', 'sync', 'call', 'story'] as const);
export type EnvelopeType = (typeof envelopeTypes)[number];
/** The pushed frame's required fields, in the server's order, and its one optional field. */
export const envelopeFields = Object.freeze(['guid', 'type', 'sourceAci', 'sourceDeviceId', 'timestamp', 'content'] as const);
export const envelopeOptionalFields = Object.freeze(['groupId'] as const);
export type DeliveredEnvelope = Readonly<{ guid: string; type: EnvelopeType; sourceAci: string | null; sourceDeviceId: number | null;
  timestamp: number; content: string; groupId?: string }>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
/** Non-empty canonical base64 (the server's decodeContent rule): the bytes must round-trip, padding aside. */
export function isCiphertext(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return false;
  const bytes = Buffer.from(v, 'base64');
  return bytes.length > 0 && bytes.toString('base64').replace(/=+$/, '') === v.replace(/=+$/, '');
}
const safeTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** The server's MAX_BATCH_MESSAGES, MAX_DEVICE_ID, MAX_REGISTRATION_ID and MAX_CONTENT_BYTES. */
export const maxBatchMessages = 50;
export const maxDeviceId = 32767;
export const maxRegistrationId = 2147483647;
export const maxContentBytes = 256 * 1024;
/** Base64 text longer than this cannot decode to at most maxContentBytes, so it is refused before any decode. */
const maxContentChars = Math.ceil(maxContentBytes / 3) * 4;
const boundedCiphertext = (v: unknown): v is string => typeof v === 'string' && v.length <= maxContentChars && isCiphertext(v)
  && Buffer.byteLength(v, 'base64') <= maxContentBytes;

/**
 * One pushed envelope frame, exactly (unknown keys, a wrong type, non-canonical content or content over the server's
 * MAX_CONTENT_BYTES refuse it), or null.
 */
export function decodeEnvelope(value: unknown): DeliveredEnvelope | null {
  if (!isObject(value) || !exactKeys(value, envelopeFields, envelopeOptionalFields)) return null;
  const { guid, type, sourceAci, sourceDeviceId, timestamp, content, groupId } = value;
  if (!isGuid(guid) || !(envelopeTypes as readonly unknown[]).includes(type) || !(sourceAci === null || isGuid(sourceAci))
    || !(sourceDeviceId === null || (typeof sourceDeviceId === 'number' && Number.isInteger(sourceDeviceId) && sourceDeviceId >= 1))
    || !safeTime(timestamp) || !boundedCiphertext(content) || !(groupId === undefined || (typeof groupId === 'string' && groupId.length > 0))) return null;
  return Object.freeze({ guid: guid.toLowerCase(), type: type as EnvelopeType, sourceAci, sourceDeviceId, timestamp, content,
    ...(groupId === undefined ? {} : { groupId }) });
}
/** A text frame as the socket hands it over; anything but one JSON envelope is null. */
export const decodeEnvelopeFrame = (data: unknown): DeliveredEnvelope | null => (typeof data === 'string' ? decodeEnvelope(parseJson(data)) : null);
/** The only frame a client sends: {"ack": "<guid>"}. */
export function encodeAck(guid: string): string {
  if (!isGuid(guid)) throw new Error('ack refused');
  return JSON.stringify({ ack: guid.toLowerCase() });
}

export const messagesPath = '/v1/messages';
/** PUT /v1/messages/:aci item fields, in the server's schema order. */
export const outgoingFields = Object.freeze(['destinationDeviceId', 'destinationRegistrationId', 'type', 'content'] as const);
export type OutgoingMessage = Readonly<{ destinationDeviceId: number; destinationRegistrationId: number; type: EnvelopeType; content: string }>;
export function validOutgoing(m: unknown): m is OutgoingMessage {
  if (!isObject(m) || !exactKeys(m, outgoingFields)) return false;
  const { destinationDeviceId: d, destinationRegistrationId: r, type, content } = m;
  return typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId && typeof r === 'number' && Number.isInteger(r)
    && r >= 0 && r <= maxRegistrationId && (envelopeTypes as readonly unknown[]).includes(type) && boundedCiphertext(content);
}
/** The exact PUT body; refuses an empty, oversized or malformed batch or a repeated device. */
export function encodeSendBody(timestamp: number, messages: readonly OutgoingMessage[]): string {
  const devices = new Set(messages.map((m) => m?.destinationDeviceId));
  if (!safeTime(timestamp) || messages.length === 0 || messages.length > maxBatchMessages || devices.size !== messages.length
    || !messages.every(validOutgoing)) throw new Error('send refused');
  return JSON.stringify({ timestamp, messages: messages.map((m) => ({ destinationDeviceId: m.destinationDeviceId,
    destinationRegistrationId: m.destinationRegistrationId, type: m.type, content: m.content })) });
}

/**
 * MSGR-14.1-DESKTOP group send, transcribed from msgr-server src/groups/routes.ts (MSGR-6.1-SERVER): PUT
 * /v1/groups/:id/messages {timestamp, messages: [{destinationAci, destinationDeviceId, destinationRegistrationId, type,
 * content}]} answered 200 {} / 409 {error, missingDevices, extraDevices} / 410 {error, staleDevices}, each list of {aci,
 * deviceId}; 403 (may not send) / 404 (no such group). One (destinationAci, destinationDeviceId) at most once.
 */
export const groupsPath = '/v1/groups';
export const groupOutgoingFields = Object.freeze(['destinationAci', ...outgoingFields] as const);
/** This client's own bound on one group batch (the server's is MAX_GROUP_MEMBERS * MAX_DEVICES under a 17 MiB body). */
export const maxGroupMessages = 1000;
export type GroupOutgoingMessage = OutgoingMessage & Readonly<{ destinationAci: string }>;
export type DeviceAddress = Readonly<{ aci: string; deviceId: number }>;
export function validGroupOutgoing(m: unknown): m is GroupOutgoingMessage {
  if (!isObject(m) || !exactKeys(m, groupOutgoingFields) || !isGuid(m.destinationAci) || m.destinationAci !== m.destinationAci.toLowerCase()) return false;
  return validOutgoing(Object.fromEntries(outgoingFields.map((k) => [k, m[k]])));
}
const addressKey = (m: { destinationAci: string; destinationDeviceId: number }) => `${m.destinationAci}.${m.destinationDeviceId}`;
/** True when `messages` is a well-formed group batch: 1..maxGroupMessages items, each address once. */
export const validGroupBatch = (messages: readonly unknown[]): messages is readonly GroupOutgoingMessage[] => messages.length > 0
  && messages.length <= maxGroupMessages && messages.every(validGroupOutgoing)
  && new Set((messages as readonly GroupOutgoingMessage[]).map(addressKey)).size === messages.length;
/** The exact PUT /v1/groups/:id/messages body; refuses an empty, oversized or malformed batch or a repeated address. */
export function encodeGroupSendBody(timestamp: number, messages: readonly unknown[]): string {
  if (!safeTime(timestamp) || !validGroupBatch(messages)) throw new Error('send refused');
  return JSON.stringify({ timestamp, messages: messages.map((m) => ({ destinationAci: m.destinationAci, destinationDeviceId: m.destinationDeviceId,
    destinationRegistrationId: m.destinationRegistrationId, type: m.type, content: m.content })) });
}

/** What one PUT /v1/messages/:aci (or PUT /v1/groups/:id/messages: the `*Addresses` lists, device lists empty) answered. */
export type SendAnswer = Readonly<{ kind: 'sent' } | { kind: 'mismatched-devices'; missingDevices: number[]; extraDevices: number[];
    missingAddresses?: readonly DeviceAddress[]; extraAddresses?: readonly DeviceAddress[] }
  | { kind: 'stale-devices'; staleDevices: number[]; staleAddresses?: readonly DeviceAddress[] } | { kind: 'unknown-recipient' } | { kind: 'refused' }
  | { kind: 'incompatible'; advice: CompatAdvice } | { kind: 'retry' }>;
const deviceList = (v: unknown): v is number[] => Array.isArray(v) && v.length <= 256 && v.every((d) => typeof d === 'number' && Number.isInteger(d));
/**
 * Maps the server's answer: 200 sent; 409/410 with their exact device lists; 404 unknown recipient; 400 refused; 426
 * with the exact envelope incompatible. Everything else (401, 429, 5xx, an off-schema 409/410/426 body) is `retry`:
 * the entry stays queued and nothing is dropped. A 401 is never decided here; the revocation watcher owns that.
 */
export function decodeSendAnswer(status: number, body: Uint8Array | string): SendAnswer {
  if (status === 200) return Object.freeze({ kind: 'sent' });
  const advice = decodeCompatRefusal(status, body);
  if (advice) return Object.freeze({ kind: 'incompatible', advice });
  if (status === 404) return Object.freeze({ kind: 'unknown-recipient' });
  if (status === 400) return Object.freeze({ kind: 'refused' });
  const value = parseJson(body);
  if (status === 409 && isObject(value) && exactKeys(value, ['error', 'missingDevices', 'extraDevices'])
    && deviceList(value.missingDevices) && deviceList(value.extraDevices)) {
    return Object.freeze({ kind: 'mismatched-devices', missingDevices: [...value.missingDevices], extraDevices: [...value.extraDevices] });
  }
  if (status === 410 && isObject(value) && exactKeys(value, ['error', 'staleDevices']) && deviceList(value.staleDevices)) {
    return Object.freeze({ kind: 'stale-devices', staleDevices: [...value.staleDevices] });
  }
  return Object.freeze({ kind: 'retry' });
}
const addressList = (v: unknown): v is DeviceAddress[] => Array.isArray(v) && v.length <= maxGroupMessages * 4 && v.every((a) => isObject(a)
  && exactKeys(a, ['aci', 'deviceId']) && isGuid(a.aci) && typeof a.deviceId === 'number' && Number.isInteger(a.deviceId));
const addresses = (list: DeviceAddress[]) => Object.freeze(list.map((a) => Object.freeze({ aci: a.aci.toLowerCase(), deviceId: a.deviceId })));
/**
 * Maps the group route's answer like decodeSendAnswer: 200 sent; 409/410 with their exact {aci, deviceId} lists; 404 (no
 * such group) unknown recipient; 400 and 403 (may not send to this group) refused; the exact 426 incompatible; else retry.
 */
export function decodeGroupSendAnswer(status: number, body: Uint8Array | string): SendAnswer {
  if (status === 200) return Object.freeze({ kind: 'sent' });
  const advice = decodeCompatRefusal(status, body);
  if (advice) return Object.freeze({ kind: 'incompatible', advice });
  if (status === 404) return Object.freeze({ kind: 'unknown-recipient' });
  if (status === 400 || status === 403) return Object.freeze({ kind: 'refused' });
  const value = parseJson(body);
  if (status === 409 && isObject(value) && exactKeys(value, ['error', 'missingDevices', 'extraDevices'])
    && addressList(value.missingDevices) && addressList(value.extraDevices)) {
    return Object.freeze({ kind: 'mismatched-devices', missingDevices: [], extraDevices: [], missingAddresses: addresses(value.missingDevices),
      extraAddresses: addresses(value.extraDevices) });
  }
  if (status === 410 && isObject(value) && exactKeys(value, ['error', 'staleDevices']) && addressList(value.staleDevices)) {
    return Object.freeze({ kind: 'stale-devices', staleDevices: [], staleAddresses: addresses(value.staleDevices) });
  }
  return Object.freeze({ kind: 'retry' });
}
