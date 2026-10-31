/**
 * The linked-device initial-state codec (MSGR-12.7-DESKTOP): pure and strict, main process only. Every name below is
 * transcribed from the implemented producer, never guessed: msgr-linked-initial-state-v1 (MSGR-7.4-IOS,
 * docs/linked-initial-state.md and contracts/schemas/linked-initial-state-v1.json in msgr-ios; producer bytes in
 * Tests/Fixtures/linked-initial-state-vector.json, retained here as test/fixtures/sync/ios-vector.json) and the content
 * document rules both clients share (msgr-ios docs/content-schema.md: canonical JSON, 160-byte zero padding).
 *   - snapshotRequest {v: 1, kind, timestamp}: what this computer sends the phone (device 1) in a `sync` envelope
 *     (every other own device gets the filler in the same batch, as the server requires the whole own-device set);
 *   - snapshotChunk {v: 1, kind, timestamp, snapshotId, index, total, data}: one consecutive byte range (1..32768 bytes,
 *     standard padded base64) of the canonical snapshot; `total` (1..1024) is the bounded completion marker;
 *   - the filler {"v":1}: what every other own device receives in the phone's batch; it reads as nothing;
 *   - the snapshot document itself: CLOSED at every level (an unknown property, a null for an omitted optional, a wrong
 *     type, an unknown enum spelling or a repeated merge key refuses the WHOLE document, so nothing partially applies).
 * Nothing here decrypts, logs or echoes a value.
 */
export const syncDocumentVersion = 1;
export const requestKind = 'snapshotRequest', chunkKind = 'snapshotChunk';
/** Content documents are zero-padded to the NEXT multiple of this many bytes before encryption. */
export const paddingBlock = 160;
/** snapshotChunk.data decodes to 1..maxChunkBytes bytes; total is 1..maxChunks. */
export const maxChunkBytes = 32768, maxChunks = 1024;
/** The transport documents' exact fields, in canonical (sorted) order. */
export const requestFields = Object.freeze(['kind', 'timestamp', 'v'] as const);
export const chunkFields = Object.freeze(['data', 'index', 'kind', 'snapshotId', 'timestamp', 'total', 'v'] as const);

/**
 * msgr-linked-initial-state-v1 as this consumer decodes it: contract field -> serialized name. Mirrors the published
 * MSGR-7.4-IOS record field for field; test/sync-contract.test.mjs pins these constants against the proposal
 * (contracts/msgr-12-7-desktop.yaml) and against the retained producer vector.
 */
export const linkedStateWire = Object.freeze({
  v: 'v', contacts: 'contacts', 'contacts.aci': 'aci', 'contacts.numberHashes': 'numberHashes', 'contacts.profileKey': 'profileKey',
  'contacts.username': 'username', groups: 'groups', 'groups.groupId': 'groupId', 'groups.key': 'key', 'groups.revision': 'revision',
  'groups.name': 'name', 'groups.description': 'description', 'groups.timerSeconds': 'timerSeconds', 'groups.permissions': 'permissions',
  'groups.permissions.addMembers': 'addMembers', 'groups.permissions.editInfo': 'editInfo', 'groups.permissions.pinMessages': 'pinMessages',
  'groups.permissions.sendMessages': 'sendMessages', 'groups.inviteLinkId': 'inviteLinkId', 'groups.inviteLinkApproval': 'inviteLinkApproval',
  'groups.members': 'members', 'groups.members.aci': 'aci', 'groups.members.role': 'role', conversations: 'conversations',
  'conversations.id': 'id', 'conversations.kind': 'kind', 'conversations.recipientAci': 'recipientAci', 'conversations.groupId': 'groupId',
  'conversations.title': 'title', 'conversations.timerSeconds': 'timerSeconds', 'conversations.pinned': 'pinned',
  'conversations.blocked': 'blocked', 'conversations.requestState': 'requestState', settings: 'settings',
  'settings.readReceipts': 'readReceipts', 'settings.typingIndicators': 'typingIndicators', 'settings.linkPreviews': 'linkPreviews',
  'settings.defaultTimerSeconds': 'defaultTimerSeconds', 'settings.numberVisibility': 'numberVisibility',
  'settings.findByNumber': 'findByNumber', 'settings.username': 'username',
  'snapshotRequest.kind': 'kind', 'snapshotRequest.timestamp': 'timestamp',
  'snapshotChunk.kind': 'kind', 'snapshotChunk.timestamp': 'timestamp', 'snapshotChunk.snapshotId': 'snapshotId',
  'snapshotChunk.index': 'index', 'snapshotChunk.total': 'total', 'snapshotChunk.data': 'data',
} as const);
/** Fields the producer omits when absent (never null). Every other field is required. */
export const linkedStateOptional = Object.freeze(['contacts.profileKey', 'contacts.username', 'groups.name', 'groups.inviteLinkId',
  'conversations.recipientAci', 'conversations.groupId', 'conversations.title', 'settings.username'] as const);
/** No field of this contract may be JSON null. */
export const linkedStateNullable = Object.freeze([] as const);
/** The exact, case-sensitive enum spellings this decoder accepts. */
export const linkedStateEnums = Object.freeze({
  'groups.permissions.addMembers': Object.freeze(['admins', 'members'] as const),
  'groups.permissions.editInfo': Object.freeze(['admins', 'members'] as const),
  'groups.permissions.pinMessages': Object.freeze(['admins', 'members'] as const),
  'groups.permissions.sendMessages': Object.freeze(['admins', 'members'] as const),
  'groups.members.role': Object.freeze(['admin', 'member', 'pending'] as const),
  'conversations.kind': Object.freeze(['direct', 'group', 'noteToSelf'] as const),
  'conversations.requestState': Object.freeze(['accepted', 'pending'] as const),
  'settings.numberVisibility': Object.freeze(['nobody', 'myContacts', 'everyone'] as const),
  'settings.findByNumber': Object.freeze(['everyone', 'nobody'] as const),
  'snapshotRequest.kind': Object.freeze([requestKind] as const),
  'snapshotChunk.kind': Object.freeze([chunkKind] as const),
} as const);

type Enum<K extends keyof typeof linkedStateEnums> = (typeof linkedStateEnums)[K][number];
export type Permission = Enum<'groups.permissions.addMembers'>;
export type SyncedContact = Readonly<{ aci: string; numberHashes: readonly string[]; profileKey?: string; username?: string }>;
export type SyncedGroup = Readonly<{ groupId: string; key: string; revision: number; name?: string; description: string; timerSeconds: number;
  permissions: Readonly<{ addMembers: Permission; editInfo: Permission; pinMessages: Permission; sendMessages: Permission }>;
  inviteLinkId?: string; inviteLinkApproval: boolean; members: readonly Readonly<{ aci: string; role: Enum<'groups.members.role'> }>[] }>;
export type SyncedConversation = Readonly<{ id: string; kind: Enum<'conversations.kind'>; recipientAci?: string; groupId?: string; title?: string;
  timerSeconds: number; pinned: boolean; blocked: boolean; requestState: Enum<'conversations.requestState'> }>;
export type SyncedSettings = Readonly<{ readReceipts: boolean; typingIndicators: boolean; linkPreviews: boolean; defaultTimerSeconds: number;
  numberVisibility: Enum<'settings.numberVisibility'>; findByNumber: Enum<'settings.findByNumber'>; username?: string }>;
export type LinkedState = Readonly<{ v: 1; contacts: readonly SyncedContact[]; groups: readonly SyncedGroup[];
  conversations: readonly SyncedConversation[]; settings: SyncedSettings }>;
export type SnapshotChunk = Readonly<{ timestamp: number; snapshotId: string; index: number; total: number; data: Buffer }>;
/** One decrypted sync document: the only kinds this consumer acts on, plus `other` (recorded, never applied). */
export type SyncDocument = Readonly<{ kind: 'request'; timestamp: number } | ({ kind: 'chunk' } & SnapshotChunk) | { kind: 'filler' } | { kind: 'other' }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A lowercase UUID (the producer's aci / groupId / snapshotId form). */
export const isLowerUuid = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
/** Standard padded base64 that round-trips exactly; `bytes` pins the decoded length when given. */
export function strictBase64(v: unknown, bytes?: number): Buffer | null {
  if (typeof v !== 'string' || v.length === 0 || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  const decoded = Buffer.from(v, 'base64');
  if (decoded.toString('base64') !== v || (bytes !== undefined && decoded.length !== bytes)) return null;
  return decoded;
}
/** Exactly the required keys plus any of the optional ones; nothing else. */
const closed = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) =>
  required.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const oneOf = <K extends keyof typeof linkedStateEnums>(field: K, v: unknown): v is Enum<K> => (linkedStateEnums[field] as readonly unknown[]).includes(v);
const optional = (v: Record<string, unknown>, key: string, valid: (x: unknown) => boolean) => !Object.hasOwn(v, key) || valid(v[key]);

/** Canonical UTF-8 JSON (docs/content-schema.md): keys sorted at every level, no whitespace, `/` unescaped. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('canonical json refused');
  return JSON.stringify(value);
}
/** Zero-pads to the next multiple of paddingBlock (a 160-byte document becomes 320). */
export function pad(bytes: Uint8Array): Buffer {
  const out = Buffer.alloc((Math.floor(bytes.length / paddingBlock) + 1) * paddingBlock);
  out.set(bytes);
  return out;
}
/** Strips every trailing 0x00 (a JSON document never ends in one). */
export function unpad(bytes: Uint8Array): Buffer {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return Buffer.from(bytes.subarray(0, end));
}
/** The padded bytes of {"kind":"snapshotRequest","timestamp":<ms>,"v":1}, ready for the Signal session. */
export function encodeRequest(timestamp: number): Buffer {
  if (!count(timestamp)) throw new Error('request refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: requestKind, timestamp }), 'utf8'));
}
/** The padded bytes of the filler {"v":1}: what every other own device gets in this computer's request batch. */
export function encodeFiller(): Buffer {
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion }), 'utf8'));
}
const parseUtf8Json = (bytes: Uint8Array): unknown => {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return undefined; }
};

/**
 * One decrypted, padded sync document, read with the content-document rules (any key order; unknown fields ignored for
 * the transport kinds): a request, a chunk within every bound, the filler, `other` (a v1 document of another kind, e.g.
 * a sentSync), or null (not JSON, v != 1, or a request/chunk that lacks or mistypes a field, or is out of range).
 */
export function decodeSyncDocument(padded: Uint8Array): SyncDocument | null {
  const value = parseUtf8Json(unpad(padded));
  if (!isObject(value) || value.v !== syncDocumentVersion) return null;
  if (!Object.hasOwn(value, 'kind')) return Object.keys(value).length === 1 ? Object.freeze({ kind: 'filler' }) : null;
  if (value.kind === requestKind) return count(value.timestamp) ? Object.freeze({ kind: 'request', timestamp: value.timestamp }) : null;
  if (value.kind !== chunkKind) return typeof value.kind === 'string' ? Object.freeze({ kind: 'other' }) : null;
  const { timestamp, snapshotId, index, total, data } = value;
  if (!count(timestamp) || !isLowerUuid(snapshotId) || !count(total) || total < 1 || total > maxChunks || !count(index) || index >= total) return null;
  const bytes = strictBase64(data);
  if (!bytes || bytes.length > maxChunkBytes) return null;
  return Object.freeze({ kind: 'chunk', timestamp, snapshotId, index, total, data: bytes });
}

function contact(v: unknown): v is SyncedContact {
  return isObject(v) && closed(v, ['aci', 'numberHashes'], ['profileKey', 'username']) && isLowerUuid(v.aci)
    && Array.isArray(v.numberHashes) && v.numberHashes.every((h) => strictBase64(h) !== null)
    && optional(v, 'profileKey', (k) => strictBase64(k, 32) !== null) && optional(v, 'username', (u) => text(u, 64));
}
function group(v: unknown): v is SyncedGroup {
  if (!isObject(v) || !closed(v, ['groupId', 'key', 'revision', 'description', 'timerSeconds', 'permissions', 'inviteLinkApproval', 'members'],
    ['name', 'inviteLinkId'])) return false;
  const p = v.permissions;
  return isLowerUuid(v.groupId) && strictBase64(v.key, 32) !== null && count(v.revision) && typeof v.description === 'string'
    && v.description.length <= 4096 && count(v.timerSeconds) && typeof v.inviteLinkApproval === 'boolean'
    && optional(v, 'name', (n) => text(n)) && optional(v, 'inviteLinkId', (n) => text(n, 128))
    && isObject(p) && closed(p, ['addMembers', 'editInfo', 'pinMessages', 'sendMessages'])
    && oneOf('groups.permissions.addMembers', p.addMembers) && oneOf('groups.permissions.editInfo', p.editInfo)
    && oneOf('groups.permissions.pinMessages', p.pinMessages) && oneOf('groups.permissions.sendMessages', p.sendMessages)
    && Array.isArray(v.members) && v.members.every((m) => isObject(m) && closed(m, ['aci', 'role']) && isLowerUuid(m.aci) && oneOf('groups.members.role', m.role));
}
function conversation(v: unknown, groupIds: ReadonlySet<string>): v is SyncedConversation {
  if (!isObject(v) || !closed(v, ['id', 'kind', 'timerSeconds', 'pinned', 'blocked', 'requestState'], ['recipientAci', 'groupId', 'title'])) return false;
  const { kind } = v;
  return text(v.id, 128) && oneOf('conversations.kind', kind) && count(v.timerSeconds) && typeof v.pinned === 'boolean'
    && typeof v.blocked === 'boolean' && oneOf('conversations.requestState', v.requestState) && optional(v, 'title', (t) => text(t))
    // recipientAci only for direct, groupId only for group and always one of groups[].groupId.
    && (kind === 'direct' ? isLowerUuid(v.recipientAci) : !Object.hasOwn(v, 'recipientAci'))
    && (kind === 'group' ? typeof v.groupId === 'string' && groupIds.has(v.groupId) : !Object.hasOwn(v, 'groupId'));
}
function settings(v: unknown): v is SyncedSettings {
  return isObject(v) && closed(v, ['readReceipts', 'typingIndicators', 'linkPreviews', 'defaultTimerSeconds', 'numberVisibility', 'findByNumber'], ['username'])
    && typeof v.readReceipts === 'boolean' && typeof v.typingIndicators === 'boolean' && typeof v.linkPreviews === 'boolean'
    && count(v.defaultTimerSeconds) && oneOf('settings.numberVisibility', v.numberVisibility) && oneOf('settings.findByNumber', v.findByNumber)
    && optional(v, 'username', (u) => text(u, 64));
}
const unique = <T>(rows: readonly T[], key: (row: T) => string) => new Set(rows.map(key)).size === rows.length;

/**
 * The reassembled snapshot bytes as a closed msgr-linked-initial-state-v1 document, or null. A document that is not v1,
 * has any unknown/null/mistyped field or unknown enum spelling, or repeats a merge key (contacts.aci, groups.groupId,
 * conversations.id) is refused whole: nothing of it applies.
 */
export function decodeLinkedState(bytes: Uint8Array): LinkedState | null {
  const value = parseUtf8Json(bytes);
  if (!isObject(value) || !closed(value, ['v', 'contacts', 'groups', 'conversations', 'settings']) || value.v !== syncDocumentVersion) return null;
  const { contacts, groups, conversations } = value;
  if (!Array.isArray(contacts) || !contacts.every(contact) || !unique(contacts, (c) => c.aci)) return null;
  if (!Array.isArray(groups) || !groups.every(group) || !unique(groups, (g) => g.groupId)) return null;
  const groupIds = new Set(groups.map((g) => g.groupId));
  if (!Array.isArray(conversations) || !conversations.every((c) => conversation(c, groupIds)) || !unique(conversations, (c) => c.id)) return null;
  if (!settings(value.settings)) return null;
  return value as unknown as LinkedState;
}

/**
 * GET /v1/keys/:aci/:deviceId (msgr-server MSGR-1.5, src/keys/routes.ts): {identityKey, devices: [{deviceId,
 * registrationId, signedPreKey {keyId, publicKey, signature}, preKey? {keyId, publicKey}, pqPreKey {keyId, publicKey,
 * signature}}]}, base64 fields. Curve keys travel serialized (33 bytes, 0x05 first); the Kyber key RAW (1568 bytes, no
 * 0x08 type byte, msgr-prekey-upload-v1). Exactly one device, the requested one, else null.
 */
export const keysBundlePath = (aci: string, deviceId: number) => `/v1/keys/${aci}/${deviceId}`;
export type WireBundle = Readonly<{ identityKey: Buffer; deviceId: number; registrationId: number;
  signedPreKey: Readonly<{ keyId: number; publicKey: Buffer; signature: Buffer }>; preKey: Readonly<{ keyId: number; publicKey: Buffer }> | null;
  pqPreKey: Readonly<{ keyId: number; publicKey: Buffer; signature: Buffer }> }>;
export const bundleWire = Object.freeze({ curveBytes: 33, curveType: 0x05, kyberRawBytes: 1568, signatureBytes: 64 });
export function decodeKeyBundle(body: Uint8Array, deviceId: number): WireBundle | null {
  const value = parseUtf8Json(body);
  if (!isObject(value) || !closed(value, ['identityKey', 'devices']) || !Array.isArray(value.devices) || value.devices.length !== 1) return null;
  const identityKey = strictBase64(value.identityKey, bundleWire.curveBytes), d = value.devices[0];
  if (!identityKey || identityKey[0] !== bundleWire.curveType || !isObject(d)
    || !closed(d, ['deviceId', 'registrationId', 'signedPreKey', 'pqPreKey'], ['preKey']) || d.deviceId !== deviceId || !count(d.registrationId)) return null;
  const key = (k: unknown, bytes: number, signed: boolean) => {
    if (!isObject(k) || !closed(k, signed ? ['keyId', 'publicKey', 'signature'] : ['keyId', 'publicKey']) || !count(k.keyId)) return null;
    const publicKey = strictBase64(k.publicKey, bytes), signature = signed ? strictBase64(k.signature, bundleWire.signatureBytes) : null;
    return publicKey && (!signed || signature) ? { keyId: k.keyId, publicKey, signature } : null;
  };
  const signedPreKey = key(d.signedPreKey, bundleWire.curveBytes, true), pqPreKey = key(d.pqPreKey, bundleWire.kyberRawBytes, true);
  const preKey = Object.hasOwn(d, 'preKey') ? key(d.preKey, bundleWire.curveBytes, false) : null;
  if (!signedPreKey?.signature || !pqPreKey?.signature || (Object.hasOwn(d, 'preKey') && !preKey)) return null;
  return Object.freeze({ identityKey, deviceId, registrationId: d.registrationId,
    signedPreKey: Object.freeze({ keyId: signedPreKey.keyId, publicKey: signedPreKey.publicKey, signature: signedPreKey.signature }),
    preKey: preKey ? Object.freeze({ keyId: preKey.keyId, publicKey: preKey.publicKey }) : null,
    pqPreKey: Object.freeze({ keyId: pqPreKey.keyId, publicKey: pqPreKey.publicKey, signature: pqPreKey.signature }) });
}
