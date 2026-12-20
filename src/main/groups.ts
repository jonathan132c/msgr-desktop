import { randomBytes, randomUUID } from 'node:crypto';
import type { AttachmentRoutes, PickedFile, SignedTransfer } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import { chatRef, type Chats } from './chats.js';
import { timerLabel } from './disappearing.js';
import { handOffDeadlineMs, handOffGroupKey } from './group-key-handoff.js';
import { defaultPermissions, encodeCreateBody, encodePatchBody, groupAvatarLength, groupKeyBytes, maxGroupMembers,
  maxGroupText, openGroupState, sealGroupAvatar, sealGroupState, type GroupRecord, type GroupState } from './groups-codec.js';
import type { GroupsClient } from './groups-ports.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { createGroupAvatars, type AvatarAnswer } from './groups-avatar.js';
import { isHeifPhoto, kindPrefix, type MediaDecoder } from './media-decoder.js';
import type { PinLane } from './pins.js';
import { isLowerUuid, strictBase64, type SyncedGroup } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Create a group and edit its information (MSGR-15.3-DESKTOP), main process only. The behavior of record is MSGR-6.3-IOS
 * (msgr-ios GroupManager): a fresh 32-byte group key, the name / description / avatar / timer only as the AES-256-GCM sealed
 * state (groups-codec.ts), the relay's MSGR-6.1 routes (groups-ports.ts) and the key to each member 1:1 in a groupKey document.
 *   - create(contactRefs, name): every relayed contact ref is re-derived NOW against the picker contacts chats.ts offers (refused
 *     whole on any doubt, before anything is written). POST /v1/groups takes NO client idempotency key, so the idempotency is
 *     here: ONE durable sealed record inbox/group-create msgr-group-create/1 {format, createId, key, members, name,
 *     stateCiphertext, phase pending} is written BEFORE the POST; creates are single-flight (a call while one is unanswered
 *     answers `pending` and sends nothing); only an `offline` answer (groups-ports: provably nothing created) keeps the record
 *     re-sendable, and the next Create of the same people and name (or resume()) re-POSTs the SAME record; a different create
 *     waits (`pending`) until it finished. An answer that MAY have created a group (a lost / timed-out answer after a connection,
 *     a 5xx, an off-shape 200) makes the record phase unconfirmed: never POSTed again by anything (resume() and the same Create
 *     answer `unconfirmed`), only a different group replaces it. On the 200 the record becomes phase created {groupId, revision}
 *     BEFORE anything else, so an interrupted apply finishes without a second POST; after the apply it is phase handoff until
 *     the message lane took every member's groupKey (a down lane keeps it owed for resume() / the next Create). Residual (named
 *     in the contract): a crash after the POST left and before its 200 was recorded leaves a pending record that is re-POSTed.
 *     Then the group is applied into the SAME applied linked state sync.ts writes (on its
 *     serial queue, `exclusive`: groups keyed by groupId + a kind group conversation) and its activity recorded, so chats.ts,
 *     messages-group.ts activeIn() / sendableGroup() and stories.ts read it unchanged and group sends take the existing
 *     sender-key lane; the key goes to each member in ONE sealed 1:1 groupKey document over the message path's lane.
 *   - info(ref) / edit(ref, name, about, picture keep|new|remove): the row ref re-derived against the listed chats NOW. edit
 *     re-checks authorization HERE from the stored group record (permissions.editInfo vs this account's role) and answers
 *     `forbidden` with ZERO network calls; the relay's 403 is the same distinct `forbidden`. An authorized edit seals the new
 *     state and PATCHes {revision, stateCiphertext} at the revision the user saw; a 409 re-GETs once, applies the fresh record
 *     and answers `stale` (nothing silently overwritten). Members converge by reading the relay record under the key they hold
 *     (no account-sync kind is published for group state): msgr-ios refreshes it on Group info and before each group send, and
 *     here info() re-reads it at most every refreshEveryMs and applies a newer revision. Keep re-sends the avatar this computer knows for the shown revision
 *     (else one GET reads it). A new picture is the main-process picker's file, checked + metadata-stripped in the isolated
 *     media worker (a sanitized JPEG only), sealed under groupAvatarKey with a fresh random nonce (desktop-PROPOSED) and uploaded over MSGR-5.1's
 *     upload-url route; `upload` / `offline` / `refused` / `picture` distinct.
 *   - MSGR-6.15-DESKTOP: a JPEG or a PNG may be picked (a PNG is decoded, composited over white and re-encoded to a sanitized JPEG in
 *     the media worker; a HEIC photo answers `heic`, never reaching the worker), and avatar(ref) shows the stored photo (groups-avatar.ts:
 *     download, AEAD open, isolated decode, thumbnail only, behind media protection) in the chat row, header and Group info.
 * Off-schema records fail closed and are never overwritten; everything is wiped with the store. Keys and buffers are zeroed.
 * Nothing logs. Roles, removal, permissions and leave are groups-members.ts (MSGR-15.4-DESKTOP); out of scope (15.5): invite links.
 */
export const createRecordId = 'group-create', createFormat = 'msgr-group-create/1';
export const infoRecordId = (groupId: string) => `group-info/${groupId}`;
export const infoFormat = 'msgr-group-info/1';
export type CreateState = 'created' | 'pending' | 'offline' | 'unconfirmed' | 'refused' | 'unavailable';
/** How long a group's relay record read for the details panel stands before info() reads it again (member convergence). */
export const refreshEveryMs = 30_000;
/** The ONE bound on how long Create (or resume()) waits for the lane to take a new group's keys (group-key-handoff.ts owns it). */
export { handOffDeadlineMs };
export type EditState = 'saved' | 'forbidden' | 'stale' | 'offline' | 'refused' | 'picture' | 'upload' | 'unavailable';
export type PickState = 'picked' | 'none' | 'refused' | 'unsupported' | 'heic' | 'failed' | 'unavailable';
export type PictureChoice = 'keep' | 'new' | 'remove';
export type GroupInfo = Readonly<{ name: string; about: string; picture: 'none' | 'set' | 'unknown'; members: number; role: 'admin' | 'member' | 'pending' | 'none';
  canEdit: boolean; timerLabel: string }>;
type CreateRecord = Readonly<{ format: typeof createFormat; createId: string; key: string; members: readonly string[]; name: string; stateCiphertext: string }
  & ({ phase: 'pending' | 'unconfirmed' } | { phase: 'created' | 'handoff'; groupId: string; revision: number })>;
type InfoRecord = Readonly<{ format: typeof infoFormat; revision: number; avatarAttachmentId: string | null }>;
type Ready = { store: SyncStore; aci: string; ctx: Extract<LinkedDeviceContext, { state: 'ready-for-initial-sync' }> };

export interface GroupsPorts {
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  chats(): Pick<Chats, 'members' | 'listedChat' | 'offeredAcis' | 'recordConversationActivity'>;
  /** The MSGR-6.1 relay client (groups-ports.ts); null when unconfigured (nothing leaves: `offline`). */
  client(): GroupsClient | null;
  /** sync.ts exclusive(): the applied linked state is written on the initial sync's serial queue, never beside its apply. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** messages.ts pinLane(): the 1:1 seal-and-queue lane the groupKey hand-off rides; null while the message path is down. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  media: Pick<MediaDecoder, 'prepare' | 'avatarJpeg'>;
  pick(): Promise<string | null>;
  read(path: string): Promise<PickedFile | null>;
  attachments(): AttachmentRoutes | null;
  transfer: Pick<SignedTransfer, 'put' | 'get'>;
  /** MSGR-6.15-DESKTOP: media-protection.ts revealAllowed(): REQUIRED, so a composition that forgets it cannot compile (a photo is never revealed while protected). */
  allowed(): boolean;
  now(): number;
  /** Arms `fn` after `ms` (the hand-off deadline); returns its cancel. Defaults to an unref'd setTimeout. */
  timer?(fn: () => void, ms: number): () => void;
}

const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const revisionOk = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;
const nameOk = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= maxGroupText && !v.includes('\0');
const aboutOk = (v: unknown): v is string => typeof v === 'string' && v.length <= maxGroupText && !v.includes('\0');
const byKey = <T>(rows: readonly T[], next: T, key: (r: T) => string) => [...rows.filter((r) => key(r) !== key(next)), next]
  .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

/** The pending create, null when none; throws when off-schema (fail closed, never overwritten). */
export function readCreateRecord(store: Pick<SyncStore, 'get'>): CreateRecord | null {
  const v = store.get('inbox', createRecordId);
  if (v === undefined || v === null) return null;
  const base = ['format', 'createId', 'key', 'members', 'name', 'stateCiphertext', 'phase'];
  if (object(v) && v.format === createFormat && typeof v.createId === 'string' && isLowerUuid(v.createId) && strictBase64(v.key, groupKeyBytes)
    && Array.isArray(v.members) && v.members.length < maxGroupMembers && v.members.every(isLowerUuid) && new Set(v.members).size === v.members.length
    && nameOk(v.name) && strictBase64(v.stateCiphertext) && (v.phase === 'pending' || v.phase === 'unconfirmed' ? keysAre(v, base)
      : (v.phase === 'created' || v.phase === 'handoff') && keysAre(v, [...base, 'groupId', 'revision']) && isLowerUuid(v.groupId) && revisionOk(v.revision))) return v as CreateRecord;
  throw new Error('group state unreadable');
}
/** What this computer knows of a group's avatar at a revision, null when absent; throws when off-schema. */
export function readInfoRecord(store: Pick<SyncStore, 'get'>, groupId: string): InfoRecord | null {
  const v = store.get('inbox', infoRecordId(groupId));
  if (v === undefined || v === null) return null;
  if (object(v) && keysAre(v, ['format', 'revision', 'avatarAttachmentId']) && v.format === infoFormat && revisionOk(v.revision)
    && (v.avatarAttachmentId === null || isLowerUuid(v.avatarAttachmentId))) return v as InfoRecord;
  throw new Error('group state unreadable');
}
/** The role `aci` holds and whether it may edit the group's info (MSGR-6.1: editInfo admins | members; a pending member never). */
export function editRights(group: Pick<SyncedGroup, 'members' | 'permissions'>, aci: string) {
  const role = group.members.find((m) => m.aci === aci)?.role ?? 'none';
  return { role, canEdit: role === 'admin' || (role === 'member' && group.permissions.editInfo === 'members') } as const;
}

async function readWhole(file: PickedFile): Promise<Buffer | null> {
  if (file.size < 1 || file.size > maxImageBytes) return null;
  const whole = Buffer.alloc(file.size);
  let at = 0;
  try {
    for await (const chunk of file.chunks()) {
      if (at + chunk.length > whole.length) { whole.fill(0); return null; }
      chunk.copy(whole, at); at += chunk.length;
    }
  } catch { whole.fill(0); return null; }
  if (at !== whole.length) { whole.fill(0); return null; }
  return whole;
}

export function createGroups(ports: GroupsPorts) {
  let creating: Promise<CreateState> | null = null, picked: { store: SyncStore; jpeg: Buffer } | null = null, stopped = false, created = '';
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const drop = () => { picked?.jpeg.fill(0); picked = null; };
  const avatars = createGroupAvatars({ allowed: () => ports.allowed(), routes: () => ports.attachments(), auth: () => ready()?.ctx.deviceAuth() ?? null,
    transfer: ports.transfer, media: ports.media, now: () => ports.now(), retryEveryMs: refreshEveryMs });
  function ready(): Ready | null {
    if (stopped) return null;
    const store = ports.store(), ctx = ports.context();
    return store && ctx.state === 'ready-for-initial-sync' ? { store, aci: ctx.aci, ctx } : null;
  }
  /** The listed GROUP chat under `ref` with its stored group, null when not listed; throws for a malformed ref or another kind. */
  const groupOf = (r: Ready, ref: string) => {
    if (!isRef(ref)) throw refused();
    const m = ports.chats().members().find((x) => x.row.ref === ref);
    if (!m) return null;
    if (m.row.kind !== 'group' || !m.groupId) throw refused();
    const group = readApplied(r.store)?.groups.find((g) => g.groupId === m.groupId);
    return group ? { group, title: m.row.title } : null;
  };
  /** groupOf without the title, for the per-row avatar poll: ONE chats.ts listedChat lookup (no chat list built, the linked state read once).
   *  MSGR-11.280-DESKTOP nit 3 DECLINED (a memo of the listed chat, or one batched lookup for every row): the linked state carries no write
   *  epoch, so a memo fails OPEN, a deleted, left, disbanded or wiped group answering its photo until the memo lapsed (the reason
   *  MSGR-11.269 nit 2 and MSGR-11.271 nit 1 were declined); a batched groups.avatar needs a new list-shaped answer of up to 500 x 136 KB
   *  and a multi-ref lookup in chats.ts (its own size gate and MSGR-11.235 tests). The `unchanged` answer already removes the per-poll
   *  pixel encode, validation and IPC copy; the read that remains is the same fresh listedChat read every per-row boundary makes, bounded
   *  by the visible page and the poll's 3 s backoff. Pinned by MSGR-11.280 N3. */
  const listedGroup = (ref: string) => {
    if (!isRef(ref)) throw refused();
    const m = ports.chats().listedChat(ref);
    if (!m) return null;
    if (m.kind !== 'group' || !m.groupId) throw refused();
    return m.group;
  };
  /** Writes `group` (and its conversation's title) into the applied linked state on the initial sync's queue; its conversation id. */
  const applyGroup = (r: Ready, group: SyncedGroup) => ports.exclusive(async () => {
    const applied = readApplied(r.store);
    if (!applied) throw new Error('group state unavailable');
    const known = applied.conversations.find((c) => c.kind === 'group' && c.groupId === group.groupId);
    const { title: _old, ...rest } = known ?? { id: `desktop-group-${group.groupId}`, kind: 'group' as const, groupId: group.groupId,
      timerSeconds: group.timerSeconds, pinned: false, blocked: false, requestState: 'accepted' as const };
    const conversation = { ...rest, ...(group.name ? { title: group.name } : {}) };
    await r.store.put('profile', 'linked-state', { ...applied, groups: byKey(applied.groups, group, (g) => g.groupId),
      conversations: byKey(applied.conversations, conversation, (c) => c.id) });
    return conversation.id;
  });
  const withState = (group: SyncedGroup, state: GroupState, revision: number, record?: GroupRecord): SyncedGroup => {
    const { name: _name, ...rest } = group;
    return { ...rest, ...(state.name.trim() ? { name: state.name } : {}), description: state.description, timerSeconds: state.timerSeconds, revision,
      ...(record ? { permissions: record.permissions, inviteLinkApproval: record.inviteLinkApproval, members: record.members } : {}) };
  };
  const writeInfo = (r: Ready, groupId: string, revision: number, avatarAttachmentId: string | null) =>
    r.store.put('inbox', infoRecordId(groupId), { format: infoFormat, revision, avatarAttachmentId });
  /** Applies a freshly read relay record whose state opens under `key`; false when it does not open. */
  const applyFresh = async (r: Ready, group: SyncedGroup, record: GroupRecord, key: Buffer) => {
    const state = openGroupState(record.stateCiphertext, key);
    if (!state) return false;
    await applyGroup(r, withState(group, state, record.revision, record));
    await writeInfo(r, group.groupId, record.revision, state.avatarAttachmentId);
    return true;
  };
  /** The groupKey document 1:1 to each member over the message path's lane: group-key-handoff.ts (MSGR-15.6-DESKTOP moved it there
   *  unchanged, with its MSGR-11.212-DESKTOP nit-1 note, so Add members hands the key to only the newly added people the same way). */
  const handOff = (groupId: string, key: Buffer, revision: number, members: readonly string[]) => handOffGroupKey(ports, groupId, key, revision, members);

  async function finish(r: Ready, record: CreateRecord): Promise<CreateState> {
    let done = record;
    // The server may hold a group from this record (lost answer, 5xx, off-shape 200): never POSTed again, by anything.
    if (done.phase === 'unconfirmed') return 'unconfirmed';
    if (done.phase === 'pending') {
      const client = ports.client();
      if (!client) return 'offline';
      const answer = await client.create(encodeCreateBody(done.members, Buffer.from(done.stateCiphertext, 'base64')));
      if (answer.state === 'offline') return 'offline'; // provably not created: the next Create of the same people re-POSTs THIS one
      if (answer.state === 'unconfirmed') { await r.store.put('inbox', createRecordId, { ...done, phase: 'unconfirmed' }); return 'unconfirmed'; }
      if (answer.state === 'refused') { await r.store.put('inbox', createRecordId, null); return 'refused'; }
      done = { ...done, phase: 'created', groupId: answer.id, revision: answer.revision };
      await r.store.put('inbox', createRecordId, done); // recorded before anything else: an interrupted apply never re-POSTs
    }
    if (done.phase === 'handoff') {
      // Applied already; only the members' groupKey is still owed (the lane was down): hand it over, then the record ends.
      const key = Buffer.from(done.key, 'base64');
      try {
        if (!(await handOff(done.groupId, key, done.revision, done.members))) return 'pending';
        await r.store.put('inbox', createRecordId, null);
        return 'created';
      } finally { key.fill(0); }
    }
    if (done.phase !== 'created') return 'unavailable';
    const key = Buffer.from(done.key, 'base64');
    try {
      const group: SyncedGroup = { groupId: done.groupId, key: done.key, revision: done.revision, name: done.name, description: '', timerSeconds: 0,
        permissions: { ...defaultPermissions }, inviteLinkApproval: false,
        members: [{ aci: r.aci, role: 'admin' }, ...done.members.map((aci) => ({ aci, role: 'member' as const }))] };
      const id = await applyGroup(r, group);
      await ports.chats().recordConversationActivity(id, { at: ports.now(), unreadCount: 0, mentioned: false });
      await writeInfo(r, done.groupId, done.revision, null);
      created = chatRef(id);
      // The key is owed until the lane took it: a down lane keeps the record (phase handoff) for resume() / the next Create.
      await r.store.put('inbox', createRecordId, { ...done, phase: 'handoff' });
      if (await handOff(done.groupId, key, done.revision, done.members)) await r.store.put('inbox', createRecordId, null);
      return 'created';
    } finally { key.fill(0); }
  }
  /** Member convergence (as msgr-ios GroupManager.refresh on Group info / before a send): the details panel's info() reads the
   *  relay record at most every refreshEveryMs per group OFF the edit queue (a slow GET never holds a Save back), then applies it
   *  on the edit queue when its revision is newer than the record held then and its state opens under that key, so an edit
   *  another member made shows here without any notice being sent. At the SAME revision with no info record for it (a group
   *  synced from the phone) only the avatar id is recorded, so info()'s picture leaves `unknown` after the first read. */
  const refreshedAt = new Map<string, number>(), refreshing = new Set<Promise<void>>();
  const heldGroup = (r: Ready, groupId: string) => (ready()?.store === r.store ? readApplied(r.store)?.groups.find((g) => g.groupId === groupId) : undefined);
  const refreshSoon = (r: Ready, groupId: string) => {
    const last = refreshedAt.get(groupId), now = ports.now();
    if (last !== undefined && now - last < refreshEveryMs) return;
    refreshedAt.set(groupId, now);
    const run = (async () => {
      const client = ports.client(), held = heldGroup(r, groupId);
      if (!client || !held) return;
      const fresh = await client.get(groupId);
      if (fresh.state !== 'found') return;
      // MSGR-11.280-DESKTOP nit 4: an older answer, or the same revision whose info record is already held, needs no serial() slot and no
      // second decode of the linked state; serial()'s own re-check below stays (the group may have moved while the GET was in flight).
      if (fresh.record.revision < held.revision) return;
      if (fresh.record.revision === held.revision && readInfoRecord(r.store, groupId)?.revision === held.revision) return;
      await serial(async () => {
        const current = heldGroup(r, groupId);
        if (!current || fresh.record.revision < current.revision) return;
        // The SAME revision changes no group; it only records what this computer did not know yet: the avatar (a phone-synced group).
        if (fresh.record.revision === current.revision && readInfoRecord(r.store, groupId)?.revision === current.revision) return;
        const key = Buffer.from(current.key, 'base64');
        try {
          if (fresh.record.revision > current.revision) { await applyFresh(r, current, fresh.record, key); return; }
          const state = openGroupState(fresh.record.stateCiphertext, key);
          if (state) await writeInfo(r, groupId, current.revision, state.avatarAttachmentId);
        } finally { key.fill(0); }
      });
    })().catch(() => undefined).finally(() => refreshing.delete(run));
    refreshing.add(run);
  };
  const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const run = (work: () => Promise<CreateState>): Promise<CreateState> => {
    const p = work().catch(() => 'unavailable' as const).finally(() => { if (creating === p) creating = null; });
    creating = p;
    return p;
  };

  async function upload(r: Ready, groupKey: Buffer, jpeg: Buffer): Promise<string | null> {
    const routes = ports.attachments();
    if (!routes) return null;
    let sealed: Buffer | null = null;
    try {
      // A fresh random nonce per upload (groups-codec.ts sealGroupAvatar): a relay-chosen id that repeats never reuses key + nonce.
      const ticket = await routes.uploadTicket(r.ctx.deviceAuth(), groupAvatarLength(jpeg.length));
      sealed = sealGroupAvatar(groupKey, ticket.attachmentId, jpeg);
      await ports.transfer.put(ticket.uploadUrl, ticket.uploadHeaders, sealed);
      return ticket.attachmentId;
    } catch { return null; } finally { sealed?.fill(0); }
  }

  async function publish(r: Ready, ref: string, name: string, about: string, picture: PictureChoice): Promise<EditState> {
    const found = groupOf(r, ref);
    if (!found) return 'unavailable';
    const { group } = found;
    // THE privileged check: the stored record's editInfo against this account's role, before any network call.
    if (!editRights(group, r.aci).canEdit) return 'forbidden';
    if (picture === 'new' && picked?.store !== r.store) return 'picture';
    const client = ports.client();
    if (!client) return 'offline';
    const key = Buffer.from(group.key, 'base64');
    try {
      let avatar: string | null = null;
      if (picture === 'keep') {
        const info = readInfoRecord(r.store, group.groupId);
        if (info && info.revision === group.revision) avatar = info.avatarAttachmentId;
        else {
          const fresh = await client.get(group.groupId);
          if (fresh.state === 'forbidden') return 'forbidden';
          if (fresh.state !== 'found') return fresh.state === 'missing' ? 'unavailable' : 'offline';
          const state = openGroupState(fresh.record.stateCiphertext, key);
          if (!state) return 'unavailable';
          if (fresh.record.revision !== group.revision) return (await applyFresh(r, group, fresh.record, key)) ? 'stale' : 'unavailable';
          avatar = state.avatarAttachmentId;
        }
      } else if (picture === 'new' && picked) {
        avatar = await upload(r, key, picked.jpeg);
        if (avatar === null) return 'upload';
      }
      let sealed: Buffer;
      const state: GroupState = { name, description: about, timerSeconds: group.timerSeconds, avatarAttachmentId: avatar };
      try { sealed = sealGroupState(state, key); } catch { return 'refused'; }
      const answer = await client.patch(group.groupId, encodePatchBody(group.revision, sealed));
      if (answer.state === 'forbidden' || answer.state === 'offline') return answer.state;
      if (answer.state === 'invalid') return 'refused'; // MSGR-15.4-DESKTOP: the relay's 400 refused the change; nothing written
      if (answer.state === 'stale') {
        const fresh = await client.get(group.groupId);
        if (fresh.state === 'found') await applyFresh(r, group, fresh.record, key);
        return 'stale';
      }
      await applyGroup(r, withState(group, state, answer.revision));
      await writeInfo(r, group.groupId, answer.revision, avatar);
      if (picture === 'new') drop();
      return 'saved';
    } finally { key.fill(0); }
  }

  return Object.freeze({
    /** Creates ONE group of the contacts offered under `contactRefs` named `name`; throws (refused whole) on any malformed input. */
    create(contactRefs: readonly string[], name: string): Promise<Readonly<{ state: CreateState; ref: string }>> {
      if (!Array.isArray(contactRefs) || contactRefs.length < 1 || contactRefs.length >= maxGroupMembers || !contactRefs.every(isRef)
        || new Set(contactRefs).size !== contactRefs.length || !nameOk(name)) throw refused();
      const answer = (state: CreateState) => Object.freeze({ state, ref: state === 'created' ? created : '' });
      if (creating) return Promise.resolve(answer('pending')); // single-flight: a duplicate while one is unanswered sends nothing
      const r = ready();
      if (!r) return Promise.resolve(answer('unavailable'));
      const offered = ports.chats().offeredAcis(contactRefs);
      if (!offered) throw refused();
      const members = offered.filter((aci) => aci !== r.aci);
      if (members.length === 0) throw refused();
      return run(async () => {
        const existing = readCreateRecord(r.store), same = existing !== null && existing.name === name && sameSet(existing.members, members);
        if (existing?.phase === 'handoff') { if ((await finish(r, existing)) !== 'created') return 'pending'; } // the owed key first
        // An unconfirmed create is never re-sent: the same people and name answer unconfirmed again; a different group replaces it.
        else if (existing?.phase === 'unconfirmed') { if (same) return 'unconfirmed'; }
        else if (existing) return existing.phase === 'created' || same ? finish(r, existing) : 'pending';
        const key = randomBytes(groupKeyBytes);
        try {
          let sealed: Buffer;
          try { sealed = sealGroupState({ name, description: '', timerSeconds: 0, avatarAttachmentId: null }, key); } catch { return 'refused'; }
          const record: CreateRecord = { format: createFormat, createId: randomUUID(), key: key.toString('base64'), members, name,
            stateCiphertext: sealed.toString('base64'), phase: 'pending' };
          await r.store.put('inbox', createRecordId, record); // durable BEFORE the POST
          return await finish(r, record);
        } finally { key.fill(0); }
      }).then(answer);
    },
    /** Finishes a retained create (relaunch / reconnect): at most the SAME record's one POST; nothing when none or one is running. */
    resume(): Promise<CreateState | null> {
      const r = ready();
      if (creating || !r) return Promise.resolve(null);
      let record: CreateRecord | null;
      try { record = readCreateRecord(r.store); } catch { return Promise.resolve(null); }
      return record ? run(() => finish(r, record)) : Promise.resolve(null);
    },
    /** The listed group chat's info for the details panel; null when not listed; throws on a malformed ref or a non-group chat. */
    info(ref: string): GroupInfo | null {
      const r = ready();
      if (!isRef(ref)) throw refused();
      if (!r) return null;
      let found: ReturnType<typeof groupOf>;
      try { found = groupOf(r, ref); } catch (error) { if ((error as Error).message === 'group refused') throw error; return null; }
      if (!found) return null;
      const { group, title } = found, rights = editRights(group, r.aci);
      let info: InfoRecord | null = null;
      try { info = readInfoRecord(r.store, group.groupId); } catch { info = null; }
      const picture = info?.revision === group.revision ? (info.avatarAttachmentId ? 'set' : 'none') : 'unknown';
      refreshSoon(r, group.groupId);
      return Object.freeze({ name: group.name ?? title, about: group.description, picture, members: group.members.filter((m) => m.role !== 'pending').length,
        role: rights.role, canEdit: rights.canEdit, timerLabel: timerLabel(group.timerSeconds) });
    },
    async pickPicture(): Promise<PickState> {
      const r = ready();
      if (!r) return 'unavailable';
      let path: string | null;
      try { path = await ports.pick(); } catch { return 'failed'; }
      if (path === null) return 'none';
      const file = await ports.read(path).catch(() => null);
      const raw = file ? await readWhole(file) : null;
      if (!raw) return 'refused';
      // MSGR-6.15-DESKTOP: a HEIC photo has its own answer (no worker call, nothing sent); a PNG is re-encoded to a sanitized JPEG in the worker.
      if (isHeifPhoto(raw.subarray(0, kindPrefix))) { raw.fill(0); return 'heic'; }
      let result: Awaited<ReturnType<MediaDecoder['avatarJpeg']>>;
      try { result = await ports.media.avatarJpeg(raw); } catch { return 'failed'; } finally { raw.fill(0); }
      if (!result.ok) return result.reason === 'unsupported' ? 'unsupported' : 'refused';
      const jpeg = Buffer.from(result.bytes);
      if (result.bytes instanceof Uint8Array) result.bytes.fill(0);
      if (result.format !== 'jpeg') { jpeg.fill(0); return 'unsupported'; }
      if (ready()?.store !== r.store) { jpeg.fill(0); return 'unavailable'; }
      drop();
      picked = { store: r.store, jpeg };
      return 'picked';
    },
    /** MSGR-6.15-DESKTOP: the listed group's photo as a thumbnail (groups-avatar.ts); null when not listed / unlinked; throws on a malformed ref or a non-group chat. */
    async avatar(ref: string): Promise<AvatarAnswer | null> {
      const r = ready();
      if (!isRef(ref)) throw refused();
      if (!r) return null;
      let group: ReturnType<typeof listedGroup>;
      try { group = listedGroup(ref); } catch (error) { if ((error as Error).message === 'group refused') throw error; return null; }
      if (!group) return null;
      let info: InfoRecord | null = null;
      try { info = readInfoRecord(r.store, group.groupId); } catch { info = null; }
      // Member convergence: the relay record is read at most every refreshEveryMs per group (info()'s own gate), so a photo another member
      // set shows after this computer's next refresh even while Group info is closed; the chat row's poll costs no request in between.
      // MSGR-11.280-DESKTOP nit 4 (the cadence DECLINED): this per-row refresh is MSGR-6.15's convergence path (group-avatar.test.mjs AC1
      // refresh, AC2, AC4 drive groups.avatar only with Group info closed). The relay has no batched or change-feed route, and the renderer
      // does not tell main which group is selected or visible, so limiting it to the selected group would leave a row's photo stale. The cost
      // is one GET per group per refreshEveryMs, only while the page is visible and media protection is off; what is fixed is refreshSoon's
      // unchanged-revision answer, which no longer takes a serial() slot or decodes the linked state twice.
      if (ports.allowed()) refreshSoon(r, group.groupId); // protected: no read, no network
      return avatars.avatar({ store: r.store, groupId: group.groupId, groupKey: group.key, revision: group.revision, info, live: () => ready()?.store === r.store });
    },
    /** Edits the listed group's name / about / picture; throws (refused whole) on a malformed input. */
    edit(ref: string, name: string, about: string, picture: PictureChoice): Promise<EditState> {
      if (!isRef(ref) || !nameOk(name) || !aboutOk(about) || !['keep', 'new', 'remove'].includes(picture)) throw refused();
      return serial(async () => {
        const r = ready();
        if (!r) return 'unavailable';
        try { return await publish(r, ref, name, about, picture); } catch (error) { if ((error as Error).message === 'group refused') throw error; return 'unavailable'; }
      });
    },
    async settled(): Promise<void> { await Promise.all([...refreshing]); await queue.catch(() => undefined); await creating?.catch(() => undefined); },
    /** Drops the staged picture (zeroed) and waits for running work; the wipe recomposes the service. */
    async stop(): Promise<void> { stopped = true; drop(); avatars.clear(); await queue.catch(() => undefined); await creating?.catch(() => undefined); },
  });
}
export type Groups = ReturnType<typeof createGroups>;
