import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { nonceBytes, openChunked, sealChunked, sealedLength } from './attachments-codec.js';
import { canonicalJson, isLowerUuid, strictBase64 } from './sync-codec.js';

/**
 * The group wire codec (MSGR-15.3-DESKTOP): pure and strict, main process only, nothing logs or echoes a value. Every name below
 * is TRANSCRIBED from an implemented producer, never guessed:
 *   - the relay's group routes, msgr-server src/groups/routes.ts (MSGR-6.1-SERVER; the server-owned records
 *     msgr-server-create-group-request-v1 / -patch-group-request-v1 / -group-record-response-v1 of MSGR-1.14-SERVER):
 *     POST /v1/groups {members [{aci, role admin|member}], stateCiphertext, permissions {addMembers, sendMessages, editInfo,
 *     pinMessages: admins|members}, inviteLinkApproval?} -> 200 {id, revision} (the caller is always an admin);
 *     GET /v1/groups/:id -> 200 {id, revision, members [{aci, role admin|member|pending}], permissions, stateCiphertext,
 *     inviteLinkApproval} (403 for a non-member); PATCH /v1/groups/:id {revision, members?, permissions?, stateCiphertext?,
 *     inviteLinkApproval?} -> 200 {revision} | 409 {error: REVISION_MISMATCH, revision: <current>} | 403 FORBIDDEN | 400
 *     VALIDATION_FAILED (group-store.ts `invalid`, e.g. a roster with active members and no admin; MSGR-15.4-DESKTOP).
 *     stateCiphertext is standard padded base64 of at most 65536 bytes. The route takes NO client idempotency key.
 *   - the encrypted group state, msgr-ios docs/content-schema.md "Group state" (MSGR-6.3-IOS GroupStateCipher.swift; the same
 *     bytes msgr-android GroupStateCipher.kt writes): the canonical JSON {avatarAttachmentId?, description, name, timerSeconds}
 *     (avatarAttachmentId omitted when there is none, timerSeconds 0 = off) sealed with AES-256-GCM under the 32-byte group key
 *     and written as nonce (12 random bytes) || ciphertext || tag (16 bytes). No padding, no associated data.
 *   - desktop-PROPOSED (contracts/msgr-15-3-desktop.yaml, named gap): the published state names the avatar only by an
 *     attachment id and no published document carries its file key, so a member could never open it. groupAvatarKey() derives
 *     that key from what every member holds: HKDF-SHA256(group key, no salt, info "msgr-group-avatar-v1" 0x00 attachmentId),
 *     the file sealed with attachments-codec.ts's chunked AEAD under a fresh random 12-byte base nonce that leads the uploaded
 *     blob (nonce || chunked AEAD), so a relay that repeats an attachment id never gets two avatars under one key and nonce.
 */
export const groupsPath = '/v1/groups';
export const groupPath = (groupId: string) => `${groupsPath}/${groupId}`;
/** msgr-server routes.ts CREATE_GROUP_FIELDS / PATCH_GROUP_FIELDS / GROUP_RECORD_FIELDS, in schema order. */
export const createGroupFields = Object.freeze(['members', 'stateCiphertext', 'permissions', 'inviteLinkApproval', 'blockScreenshotters'] as const);
export const patchGroupFields = Object.freeze(['revision', 'members', 'permissions', 'stateCiphertext', 'inviteLinkApproval', 'blockScreenshotters'] as const);
/** MSGR-33.11-DESKTOP: the GET record always carries the plaintext `blockScreenshotters` (msgr-server MSGR-33.18, default false), so the exact-field decoder requires it. */
export const groupRecordFields = Object.freeze(['id', 'revision', 'members', 'permissions', 'stateCiphertext', 'inviteLinkApproval', 'blockScreenshotters'] as const);
/** routes.ts CREATE_MEMBER_ROLES / ROSTER_MEMBER_ROLES / PERMISSION_LEVELS; group-store.ts GROUP_PERMISSION_KEYS. */
export const createMemberRoles = Object.freeze(['admin', 'member'] as const);
export const rosterMemberRoles = Object.freeze(['admin', 'member', 'pending'] as const);
export const permissionLevels = Object.freeze(['admins', 'members'] as const);
export const permissionKeys = Object.freeze(['addMembers', 'sendMessages', 'editInfo', 'pinMessages'] as const);
/** group-store.ts MAX_STATE_CIPHERTEXT_BYTES / MAX_GROUP_MEMBERS (the creator included). */
export const maxStateCiphertextBytes = 65_536, maxGroupMembers = 1000;
/** A new group's permissions, as msgr-ios GroupPermissions.defaults: anyone adds and sends, only admins edit the info and pin. */
export const defaultPermissions = Object.freeze({ addMembers: 'members', sendMessages: 'members', editInfo: 'admins', pinMessages: 'admins' } as const);
/** content-schema.md "Group state": the sealed document's fields in canonical (sorted) order; avatarAttachmentId optional. */
export const groupStateFields = Object.freeze(['avatarAttachmentId', 'description', 'name', 'timerSeconds'] as const);
export const groupStateOptional = Object.freeze(['avatarAttachmentId'] as const);
export const groupKeyBytes = 32, stateNonceBytes = 12, stateTagBytes = 16;
/** desktop-PROPOSED: the HKDF info prefix of a group avatar's file key (named gap: no published avatar key transport). */
export const groupAvatarInfo = 'msgr-group-avatar-v1';
/** A group name / description bound: the applied linked-state schema's own text bound (sync-codec.ts). */
export const maxGroupText = 4096;

export type Permission = (typeof permissionLevels)[number];
export type Permissions = Readonly<Record<(typeof permissionKeys)[number], Permission>>;
export type RosterMember = Readonly<{ aci: string; role: (typeof rosterMemberRoles)[number] }>;
export type GroupState = Readonly<{ name: string; description: string; avatarAttachmentId: string | null; timerSeconds: number }>;
export type GroupRecord = Readonly<{ id: string; revision: number; members: readonly RosterMember[]; permissions: Permissions;
  stateCiphertext: Buffer; inviteLinkApproval: boolean; blockScreenshotters: boolean }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactly = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const revisionOk = (v: unknown): v is number => count(v) && v >= 1 && v <= 2_147_483_647;
const parse = (body: Uint8Array): unknown => {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown; } catch { return undefined; }
};
const permissionsOf = (v: unknown): Permissions | null => (isObject(v) && exactly(v, permissionKeys)
  && permissionKeys.every((k) => (permissionLevels as readonly unknown[]).includes(v[k])) ? Object.freeze({ ...(v as Permissions) }) : null);

/** The POST /v1/groups body (schema order): `members` the invited acis as role member (the server adds the caller as admin). */
export function encodeCreateBody(members: readonly string[], stateCiphertext: Uint8Array, permissions: Permissions = defaultPermissions): string {
  if (members.length + 1 > maxGroupMembers || new Set(members).size !== members.length || !members.every(isLowerUuid)
    || stateCiphertext.length < 1 || stateCiphertext.length > maxStateCiphertextBytes || !permissionsOf(permissions)) throw new Error('group create refused');
  return JSON.stringify({ members: members.map((aci) => ({ aci, role: 'member' })), stateCiphertext: Buffer.from(stateCiphertext).toString('base64'),
    permissions: Object.fromEntries(permissionKeys.map((k) => [k, permissions[k]])), inviteLinkApproval: false,
    // MSGR-33.11-DESKTOP: a new group never requires screenshot blocking (the server default, written explicitly; the admin sets it later with a PATCH).
    blockScreenshotters: false });
}
/** POST 200 {id, revision}, re-derived whole (a lowercase uuid id, a positive revision), else null. */
export function decodeCreateAnswer(body: Uint8Array): Readonly<{ id: string; revision: number }> | null {
  const v = parse(body);
  return isObject(v) && exactly(v, ['id', 'revision']) && isLowerUuid(v.id) && revisionOk(v.revision) ? Object.freeze({ id: v.id, revision: v.revision }) : null;
}
/** The PATCH /v1/groups/:id body changing only the sealed state at the revision the change was made against. */
export function encodePatchBody(revision: number, stateCiphertext: Uint8Array): string {
  if (!revisionOk(revision) || stateCiphertext.length < 1 || stateCiphertext.length > maxStateCiphertextBytes) throw new Error('group patch refused');
  return JSON.stringify({ revision, stateCiphertext: Buffer.from(stateCiphertext).toString('base64') });
}
/**
 * MSGR-15.4-DESKTOP: the PATCH body replacing the WHOLE roster at `revision` (group-store.ts patch: the members list is a full
 * replacement; a removed aci is simply absent). Each row {aci, role admin | member | pending} in routes.ts memberSchema order.
 */
export function encodeMembersPatchBody(revision: number, members: readonly RosterMember[]): string {
  if (!revisionOk(revision) || members.length > maxGroupMembers || new Set(members.map((m) => m.aci)).size !== members.length
    || !members.every((m) => isLowerUuid(m.aci) && (rosterMemberRoles as readonly unknown[]).includes(m.role))) throw new Error('group patch refused');
  return JSON.stringify({ revision, members: members.map((m) => ({ aci: m.aci, role: m.role })) });
}
/** MSGR-15.4-DESKTOP: the PATCH body replacing the four permissions at `revision` (keys in GROUP_PERMISSION_KEYS order). */
export function encodePermissionsPatchBody(revision: number, permissions: Permissions): string {
  if (!revisionOk(revision) || !permissionsOf(permissions)) throw new Error('group patch refused');
  return JSON.stringify({ revision, permissions: Object.fromEntries(permissionKeys.map((k) => [k, permissions[k]])) });
}
/** MSGR-33.11-DESKTOP: the admin-only PATCH body setting the group's plaintext screenshot requirement at `revision`. */
export function encodeScreenshotPatchBody(revision: number, on: boolean): string {
  if (!revisionOk(revision) || typeof on !== 'boolean') throw new Error('group patch refused');
  return JSON.stringify({ revision, blockScreenshotters: on });
}
/** PATCH 200 {revision} or 409 {error, revision}: the revision, else null. */
export function decodeRevision(body: Uint8Array, conflict: boolean): number | null {
  const v = parse(body);
  if (!isObject(v) || !exactly(v, conflict ? ['error', 'revision'] : ['revision']) || !revisionOk(v.revision)) return null;
  if (conflict && !(isObject(v.error) && v.error.code === 'REVISION_MISMATCH')) return null;
  return v.revision;
}
/**
 * MSGR-15.4-DESKTOP: a GET 403 answered by the route's own handler after it read the roster (msgr-server routes.ts get:
 * sendError 403 FORBIDDEN "not a member of this group", envelope {error: {code, message, requestId}}). Any other 403 body (a
 * refusal before the handler ran, an edge's) is not this and proves nothing about the roster.
 */
export function decodeNotMember(body: Uint8Array): boolean {
  const v = parse(body);
  return isObject(v) && exactly(v, ['error']) && isObject(v.error) && exactly(v.error, ['code', 'message', 'requestId'])
    && v.error.code === 'FORBIDDEN' && v.error.message === 'not a member of this group' && typeof v.error.requestId === 'string';
}
/**
 * MSGR-33.14-DESKTOP: a 404 answered by a group route's own handler for a group the relay does not hold (msgr-server routes.ts
 * get / patch / invite-link: sendError 404 NOT_FOUND "no such group", envelope {error: {code, message, requestId}}), which is
 * what a disband leaves behind. The router's own route-not-found 404 (app.ts) and a bare or edge 404 are not this and prove
 * nothing about the group.
 */
export function decodeNoSuchGroup(body: Uint8Array): boolean {
  const v = parse(body);
  return isObject(v) && exactly(v, ['error']) && isObject(v.error) && exactly(v.error, ['code', 'message', 'requestId'])
    && v.error.code === 'NOT_FOUND' && v.error.message === 'no such group' && typeof v.error.requestId === 'string';
}
/** GET 200: the closed record (exactly its fields, a known roster role and permission level, strict base64 state), else null. */
export function decodeGroupRecord(body: Uint8Array, groupId: string): GroupRecord | null {
  const v = parse(body);
  if (!isObject(v) || !exactly(v, groupRecordFields) || v.id !== groupId || !revisionOk(v.revision) || typeof v.inviteLinkApproval !== 'boolean'
    || typeof v.blockScreenshotters !== 'boolean' || !Array.isArray(v.members) || v.members.length > maxGroupMembers) return null;
  const members = v.members.every((m) => isObject(m) && exactly(m, ['aci', 'role']) && isLowerUuid(m.aci) && (rosterMemberRoles as readonly unknown[]).includes(m.role))
    ? (v.members as RosterMember[]).map((m) => Object.freeze({ aci: m.aci, role: m.role })) : null;
  const permissions = permissionsOf(v.permissions), state = strictBase64(v.stateCiphertext);
  if (!members || new Set(members.map((m) => m.aci)).size !== members.length || !permissions || !state || state.length > maxStateCiphertextBytes) return null;
  return Object.freeze({ id: groupId, revision: v.revision, members: Object.freeze(members), permissions, stateCiphertext: state,
    inviteLinkApproval: v.inviteLinkApproval, blockScreenshotters: v.blockScreenshotters });
}

const text = (v: unknown, empty: boolean): v is string => typeof v === 'string' && v.length <= maxGroupText && (empty || v.trim() !== '') && !v.includes('\0');
/** The canonical state document's bytes (content-schema.md: sorted keys, no whitespace, avatarAttachmentId omitted when null). */
export function encodeGroupState(state: GroupState): Buffer {
  if (!text(state.name, false) || !text(state.description, true) || !count(state.timerSeconds)
    || !(state.avatarAttachmentId === null || isLowerUuid(state.avatarAttachmentId))) throw new Error('group state refused');
  return Buffer.from(canonicalJson({ name: state.name, description: state.description, timerSeconds: state.timerSeconds,
    ...(state.avatarAttachmentId === null ? {} : { avatarAttachmentId: state.avatarAttachmentId }) }), 'utf8');
}
/** A state document read closed (exactly the published fields; an empty name is the phone's, read as given), else null. */
export function decodeGroupState(bytes: Uint8Array): GroupState | null {
  const v = parse(bytes);
  if (!isObject(v) || !Object.keys(v).every((k) => (groupStateFields as readonly string[]).includes(k))
    || !['description', 'name', 'timerSeconds'].every((k) => Object.hasOwn(v, k))) return null;
  if (!text(v.name, true) || !text(v.description, true) || !count(v.timerSeconds)
    || (Object.hasOwn(v, 'avatarAttachmentId') && !isLowerUuid(v.avatarAttachmentId))) return null;
  return Object.freeze({ name: v.name, description: v.description, timerSeconds: v.timerSeconds, avatarAttachmentId: (v.avatarAttachmentId as string | undefined) ?? null });
}
/** nonce || AES-256-GCM(canonical state) || tag under the 32-byte group key (a fresh random nonce per seal). */
export function sealGroupState(state: GroupState, key: Uint8Array, nonce: Uint8Array = randomBytes(stateNonceBytes)): Buffer {
  if (key.length !== groupKeyBytes || nonce.length !== stateNonceBytes) throw new Error('group state refused');
  const plain = encodeGroupState(state);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const sealed = Buffer.concat([Buffer.from(nonce), cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    if (sealed.length > maxStateCiphertextBytes) throw new Error('group state refused');
    return sealed;
  } finally { plain.fill(0); }
}
/** The state `sealed` holds under `key`, or null (a wrong key, altered bytes, or not a group state). */
export function openGroupState(sealed: Uint8Array, key: Uint8Array): GroupState | null {
  if (key.length !== groupKeyBytes || sealed.length < stateNonceBytes + stateTagBytes) return null;
  let plain: Buffer | null = null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, stateNonceBytes));
    decipher.setAuthTag(sealed.subarray(sealed.length - stateTagBytes));
    plain = Buffer.concat([decipher.update(sealed.subarray(stateNonceBytes, sealed.length - stateTagBytes)), decipher.final()]);
    return decodeGroupState(plain);
  } catch { return null; } finally { plain?.fill(0); }
}
/** desktop-PROPOSED: the file key of the group avatar stored under `attachmentId` (see the header; never used without a fresh nonce). */
export function groupAvatarKey(groupKey: Uint8Array, attachmentId: string): Buffer {
  if (groupKey.length !== groupKeyBytes || !isLowerUuid(attachmentId)) throw new Error('group avatar refused');
  return Buffer.from(hkdfSync('sha256', groupKey, Buffer.alloc(0), Buffer.from(`${groupAvatarInfo}\0${attachmentId}`, 'utf8'), groupKeyBytes));
}
/** desktop-PROPOSED: the uploaded avatar blob's length for a `size`-byte JPEG (the leading nonce + the chunked AEAD). */
export const groupAvatarLength = (size: number): number => nonceBytes + sealedLength(size);
/** desktop-PROPOSED: the avatar blob, nonce (12 random bytes) || chunked AEAD under groupAvatarKey; the file key is zeroed after use. */
export function sealGroupAvatar(groupKey: Uint8Array, attachmentId: string, jpeg: Uint8Array, nonce: Uint8Array = randomBytes(nonceBytes)): Buffer {
  if (nonce.length !== nonceBytes) throw new Error('group avatar refused');
  const key = groupAvatarKey(groupKey, attachmentId);
  try { return Buffer.concat([Buffer.from(nonce), sealChunked(key, nonce, jpeg)]); } finally { key.fill(0); }
}
/** desktop-PROPOSED: the JPEG a member opens from the avatar blob stored under `attachmentId`; throws on any doubt. */
export function openGroupAvatar(groupKey: Uint8Array, attachmentId: string, blob: Uint8Array): Buffer {
  if (blob.length < nonceBytes) throw new Error('group avatar refused');
  const key = groupAvatarKey(groupKey, attachmentId);
  try { return openChunked(key, blob.subarray(0, nonceBytes), blob.subarray(nonceBytes)); } finally { key.fill(0); }
}
/** The 1:1 groupKey content document (content-schema.md, MSGR-6.3-IOS), canonical; sync-codec.ts pad() before sealing. */
export function encodeGroupKeyDocument(groupId: string, key: Uint8Array, revision: number): Buffer {
  if (!isLowerUuid(groupId) || key.length !== groupKeyBytes || !count(revision)) throw new Error('group key refused');
  return Buffer.from(canonicalJson({ v: 1, kind: 'groupKey', groupId, key: Buffer.from(key).toString('base64'), revision }), 'utf8');
}

/**
 * MSGR-15.5-DESKTOP: invite links, TRANSCRIBED from msgr-server src/groups/routes.ts (216-218, 534-609) and group-store.ts
 * (INVITE_LINK_ID_BYTES, mintInviteLink, join): POST /v1/groups/:id/invite-link (no body, admins only) -> 200 {linkId} (16 random
 * bytes as 32 lowercase hex; minting REPLACES the stored hash, so the earlier id answers 404); POST /v1/groups/join/:linkId ->
 * 200 {id, role admin|member|pending, revision} (pending exactly while inviteLinkApproval), 404 NOT_FOUND "no such invite link"
 * for an unknown or replaced id, 409 GROUP_FULL. Neither route is in contracts/msgr-1-14-server.yaml (a named gap): this file and
 * test/groups-contract.test.mjs (while the sibling checkout is present) are the only pins.
 */
export const inviteLinkIdBytes = 16, inviteLinkIdHexLength = 32;
export const inviteLinkPath = (groupId: string) => `${groupPath(groupId)}/invite-link`;
export const joinPath = (linkId: string) => `${groupsPath}/join/${linkId}`;
export const isInviteLinkId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
export type JoinedGroup = Readonly<{ id: string; role: (typeof rosterMemberRoles)[number]; revision: number }>;
/** POST invite-link 200 {linkId}: exactly that field, 32 lowercase hex, else null. */
export function decodeInviteLinkAnswer(body: Uint8Array): string | null {
  const v = parse(body);
  return isObject(v) && exactly(v, ['linkId']) && isInviteLinkId(v.linkId) ? v.linkId : null;
}
/** POST join 200 {id, role, revision}: exactly those fields, a lowercase uuid, a known role, a positive revision, else null. */
export function decodeJoinAnswer(body: Uint8Array): JoinedGroup | null {
  const v = parse(body);
  if (!isObject(v) || !exactly(v, ['id', 'role', 'revision']) || !isLowerUuid(v.id) || !(rosterMemberRoles as readonly unknown[]).includes(v.role) || !revisionOk(v.revision)) return null;
  return Object.freeze({ id: v.id, role: v.role as JoinedGroup['role'], revision: v.revision });
}
/** The handler's own 404 for an unknown or replaced link (routes.ts join: NOT_FOUND "no such invite link"); nothing else is an expired link. */
export function decodeNoSuchLink(body: Uint8Array): boolean {
  const v = parse(body);
  return isObject(v) && exactly(v, ['error']) && isObject(v.error) && exactly(v.error, ['code', 'message', 'requestId'])
    && v.error.code === 'NOT_FOUND' && v.error.message === 'no such invite link' && typeof v.error.requestId === 'string';
}
/** The PATCH body changing only inviteLinkApproval at `revision` (admins only; group-store.ts patch). */
export function encodeApprovalPatchBody(revision: number, on: boolean): string {
  if (!revisionOk(revision) || typeof on !== 'boolean') throw new Error('group patch refused');
  return JSON.stringify({ revision, inviteLinkApproval: on });
}
/**
 * The groupKey document read from an already parsed value (msgr-ios content-schema.md, the exact inverse of encodeGroupKeyDocument):
 * exactly {v 1, kind groupKey, groupId, key (32 bytes, canonical base64), revision}; anything off-shape is null. `key` stays base64.
 */
export function groupKeyOfValue(v: unknown): Readonly<{ groupId: string; key: string; revision: number }> | null {
  if (!isObject(v) || !exactly(v, ['v', 'kind', 'groupId', 'key', 'revision']) || v.v !== 1 || v.kind !== 'groupKey' || !isLowerUuid(v.groupId) || !count(v.revision)) return null;
  const key = typeof v.key === 'string' ? strictBase64(v.key) : null;
  if (!key || key.length !== groupKeyBytes) return null;
  const canonical = Buffer.from(key).toString('base64');
  key.fill(0);
  return canonical === v.key ? Object.freeze({ groupId: v.groupId, key: canonical, revision: v.revision }) : null;
}
/** encodeGroupKeyDocument's inverse over its canonical (unpadded) bytes: the group id, the 32-byte key and the revision, else null. */
export function decodeGroupKeyDocument(bytes: Uint8Array): Readonly<{ groupId: string; key: Buffer; revision: number }> | null {
  const doc = groupKeyOfValue(parse(bytes));
  return doc ? Object.freeze({ groupId: doc.groupId, key: Buffer.from(doc.key, 'base64'), revision: doc.revision }) : null;
}
