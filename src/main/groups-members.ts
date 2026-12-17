import { createHmac, randomBytes } from 'node:crypto';
import type { Chats } from './chats.js';
import { encodeMembersPatchBody, encodePermissionsPatchBody, maxGroupMembers, openGroupState, permissionKeys, permissionLevels,
  type GroupRecord, type Permission, type Permissions, type RosterMember } from './groups-codec.js';
import { createGroupAdder, mayAdd } from './groups-add.js';
import { createGroupInvites, type GroupInvitePorts } from './groups-invite.js';
import { createGroupJoins } from './groups-join.js';
import type { GroupsClient } from './groups-ports.js';
import { infoFormat, infoRecordId, readInfoRecord } from './groups.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { PinLane } from './pins.js';
import type { MessageSearch } from './search-api.js';
import { isLowerUuid, type SyncedGroup } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * A group's members, roles, permissions and Leave (MSGR-15.4-DESKTOP), main process only; groups.ts keeps create / info / edit.
 * The rules are msgr-server's (src/groups/group-store.ts patch, MSGR-6.1): a PATCH roster is a FULL replacement; removing
 * yourself is allowed for any role; promoting, demoting or removing anyone else and changing a permission need admin; a
 * roster with active members and no admin is invalid (400); the revision guards every change (409 with the current one).
 *   - roster(ref, known): the listed group chat's WHOLE roster (stored order) for the details panel, only while this account is
 *     on the stored roster (a group it left or was removed from shows nobody): per row the display name (every other member's
 *     from ONE names() call over the SAME chat-state read as the group, "You" for this account, else Unknown), the role word and
 *     an opaque per-launch memberRef (HMAC-SHA256 of groupId + aci under an in-memory key, never an aci), plus this account's
 *     admin flag, the four permission levels and an opaque stamp that moves with the stored revision; while `known` is that
 *     stamp the rows are left out (nothing changed, no names resolved). MSGR-11.235-DESKTOP: an idle poll costs ONE chat-state
 *     read (chats.ts listedChat: the linked state decoded once, no chat rows built, sorted or named, no drafts read), and a
 *     moved stamp names the rows from that same read, not another.
 *   - setRole / remove / setPermission: THE privileged check comes first: this account's role is re-derived from the STORED
 *     roster here, and a non-admin answers `forbidden` with ZERO network calls, whatever the renderer sent (forged IPC
 *     included). Then the server's other refusals are mirrored before any request (a pending member is approved only by an
 *     invite flow, MSGR-15.5: `invalid`; no admin left: `invalid`; nothing to change: `unchanged`), and the change is PATCHed at
 *     the stored revision. 200 applies the answered roster / permissions at the answered revision into the applied linked state
 *     (on sync.ts's queue, `exclusive`), so chats.ts / messages-group.ts / groups.info read it unchanged; 409 re-GETs ONCE and
 *     applies the fresher record only when its sealed state authenticates under the held group key (a record that does not
 *     open applies nothing), answering `stale`; 403 `forbidden` and 400 `invalid` apply nothing; no answer `offline`.
 *   - leave(ref): any role. The sole admin of a group with other active members is told `admins` before any request (the
 *     relay's 400 says the same). ONE sealed journal inbox/group-leave msgr-group-leave/1 {format, groupId} is written BEFORE
 *     the PATCH of the roster minus this account; 200 empties the stored roster (members [], so no member name, role or aci of
 *     that group stays readable here) at the answered revision, which stops group sends and typing (messages-group.ts
 *     activeIn) and every member read, then drops the journal. A 403 is never taken as a leave on its own: ONE GET must show
 *     this account off the record (found without it, 404, or the GET handler's own 403 "not a member of this group" body,
 *     groups-ports `notMember`), emptied at the record's revision when one was read; still listed, unanswered or any other 403
 *     (one answered before the handler ran or by an edge, groups-ports.ts createNeverRan) keeps the journal and answers `offline`. An unanswered PATCH
 *     keeps the journal and resume() (every authenticated reconnect) GETs the record to settle it the same way. Phone and
 *     member convergence is the server record itself (the roster without this account at the bumped revision), which msgr-ios
 *     MSGR-6.3 refreshes; no account-sync kind is published for group membership (named gap, as for group state in 15.3).
 *   - MSGR-15.6-DESKTOP: roster() also answers `add` (groups-add.ts mayAdd over the stored roster), and addCandidates / addMembers
 *     / resume() reach groups-add.ts, composed here over the same ports (plus the optional lane / history / now / timer).
 * Off-schema records fail closed and are never overwritten; group keys are zeroed after use. Nothing logs.
 */
export const leaveRecordId = 'group-leave', leaveFormat = 'msgr-group-leave/1';
export type MemberAction = 'saved' | 'unchanged' | 'forbidden' | 'stale' | 'invalid' | 'offline' | 'unavailable';
export type LeaveState = 'left' | 'admins' | 'stale' | 'offline' | 'unavailable';
export type MemberRow = Readonly<{ name: string; role: RosterMember['role']; memberRef: string; mine: boolean }>;
/** `add` (MSGR-15.6-DESKTOP) = this account may add members NOW (groups-add.ts mayAdd over the stored roster): admins, or a member while addMembers is `members`. */
export type Roster = Readonly<{ count: number; manage: boolean; add: boolean; levels: string; stamp: string; rows: readonly MemberRow[] }>;
export type Ready = { store: SyncStore; aci: string };
/** The listed group's stored record and the names of the very read that found it (MSGR-11.235-DESKTOP). */
export type Found = { group: SyncedGroup; names(acis: readonly string[]): ReadonlyMap<string, string> };
/** MSGR-15.5-DESKTOP: the member service's internals the invite service builds on (see createGroupMembers' `kit`). */
export type MemberKit = Readonly<{
  act<T extends string>(ref: string, work: (r: Ready, found: Found) => Promise<T>): Promise<T | 'unavailable'>;
  patchAt(r: Ready, group: SyncedGroup, body: string, change: (g: SyncedGroup) => SyncedGroup): Promise<{ state: MemberAction; revision?: number }>;
  applyGroup(r: Ready, groupId: string, revision: number, change: (g: SyncedGroup) => SyncedGroup): Promise<boolean>;
  refetch(r: Ready, client: GroupsClient, group: SyncedGroup): Promise<void>;
  isAdmin(group: SyncedGroup, aci: string): boolean;
  target(group: SyncedGroup, ref: string): RosterMember;
  memberRef(groupId: string, aci: string): string;
  ready(): Ready | null;
  serial<T>(work: () => Promise<T>): Promise<T>;
}>;

export interface GroupMembersPorts {
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  chats(): Pick<Chats, 'listedChat' | 'members' | 'contacts' | 'offeredAcis' | 'memberNames'>;
  /** The MSGR-6.1 relay client (groups-ports.ts); null when unconfigured (nothing leaves: `offline`). */
  client(): GroupsClient | null;
  /** sync.ts exclusive(): the applied linked state is written on the initial sync's serial queue. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** MSGR-15.6-DESKTOP, Add members' own ports (groups-add.ts); absent = Confirm answers `unavailable`. */
  lane?(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  history?(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  now?(): number;
  timer?(fn: () => void, ms: number): () => void;
  /** MSGR-33.8-DESKTOP: forwarded to groups-add.ts (the Add members rows' allowsShots); absent = nobody. */
  shots?(): { allowsShots(acis: readonly string[]): ReadonlySet<string> } | null;
}

const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const active = (members: readonly RosterMember[]) => members.filter((m) => m.role !== 'pending');
/** group-store.ts: a roster with active members needs at least one admin. */
const adminKept = (members: readonly RosterMember[]) => active(members).length === 0 || members.some((m) => m.role === 'admin');

/** The journalled leave, null when none; throws when off-schema (fail closed, never overwritten). */
export function readLeaveRecord(store: Pick<SyncStore, 'get'>): string | null {
  const v = store.get('inbox', leaveRecordId);
  if (v === undefined || v === null) return null;
  if (object(v) && Object.keys(v).length === 2 && v.format === leaveFormat && isLowerUuid(v.groupId)) return v.groupId as string;
  throw new Error('group state unreadable');
}

export function createGroupMembers(ports: GroupMembersPorts) {
  const secret = randomBytes(32);
  let queue: Promise<unknown> = Promise.resolve(), stopped = false;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const mac = (...parts: string[]) => createHmac('sha256', secret).update(parts.join('\0')).digest('hex');
  // MSGR-15.6-DESKTOP: Add members, composed here so main.ts needs no new service (its candidates / Confirm / journal are groups-add.ts's).
  const adder = createGroupAdder({ store: () => ports.store(), context: () => ports.context(), chats: () => ports.chats(), client: () => ports.client(),
    exclusive: (work) => ports.exclusive(work), lane: () => ports.lane?.() ?? null, history: () => ports.history?.() ?? null, now: () => (ports.now ?? Date.now)(),
    shots: () => ports.shots?.() ?? null, ...(ports.timer ? { timer: ports.timer } : {}) });
  const memberRef = (groupId: string, aci: string) => mac('member', groupId, aci).slice(0, 32);
  function ready(): Ready | null {
    const store = ports.store(), ctx = ports.context();
    return !stopped && store && ctx.state === 'ready-for-initial-sync' ? { store, aci: ctx.aci } : null;
  }
  /** The listed GROUP chat under `ref` with its stored group (ONE chat-state read), null when not listed; throws for a malformed ref or another kind. */
  const groupOf = (ref: string): Found | null => {
    if (!isRef(ref)) throw refused();
    const m = ports.chats().listedChat(ref);
    if (!m) return null;
    if (m.kind !== 'group' || !m.groupId) throw refused();
    return m.group ? { group: m.group, names: m.names } : null;
  };
  /** Writes `change(current)` over the stored group on sync.ts's queue, unless the stored copy is already at `revision` or newer. */
  const applyGroup = (r: Ready, groupId: string, revision: number, change: (g: SyncedGroup) => SyncedGroup) => ports.exclusive(async () => {
    const applied = readApplied(r.store);
    const current = applied?.groups.find((g) => g.groupId === groupId);
    if (!applied || !current || current.revision >= revision) return false;
    const next = { ...change(current), revision };
    await r.store.put('profile', 'linked-state', { ...applied, groups: applied.groups.map((g) => (g.groupId === groupId ? next : g)) });
    return true;
  });
  /** An answered change that left the sealed state alone keeps the avatar this computer knew for the previous revision. */
  const carryInfo = async (r: Ready, groupId: string, from: number, to: number) => {
    let info: ReturnType<typeof readInfoRecord> = null;
    try { info = readInfoRecord(r.store, groupId); } catch { return; }
    if (info?.revision === from) await r.store.put('inbox', infoRecordId(groupId), { format: infoFormat, revision: to, avatarAttachmentId: info.avatarAttachmentId });
  };
  /** The 409 path: ONE re-GET, applied only when its sealed state authenticates under the held key (all of it at its revision). */
  const refetch = async (r: Ready, client: GroupsClient, group: SyncedGroup) => {
    const fresh = await client.get(group.groupId);
    if (fresh.state !== 'found') return;
    const record: GroupRecord = fresh.record, key = Buffer.from(group.key, 'base64');
    try {
      const state = openGroupState(record.stateCiphertext, key);
      if (!state) return; // fail closed: an unauthenticated record changes nothing
      await applyGroup(r, group.groupId, record.revision, (g) => {
        const { name: _name, ...rest } = g;
        return { ...rest, ...(state.name.trim() ? { name: state.name } : {}), description: state.description, timerSeconds: state.timerSeconds,
          permissions: record.permissions, inviteLinkApproval: record.inviteLinkApproval, members: record.members };
      });
    } finally { key.fill(0); }
  };
  /** PATCHes `body` at the stored revision and maps the answer (with the answered revision on a 200); `change` is applied only after a 200. */
  const patchAt = async (r: Ready, group: SyncedGroup, body: string, change: (g: SyncedGroup) => SyncedGroup): Promise<{ state: MemberAction; revision?: number }> => {
    const client = ports.client();
    if (!client) return { state: 'offline' };
    const answer = await client.patch(group.groupId, body);
    if (answer.state === 'forbidden' || answer.state === 'offline' || answer.state === 'invalid') return { state: answer.state };
    if (answer.state === 'stale') { await refetch(r, client, group); return { state: 'stale' }; }
    if (await applyGroup(r, group.groupId, answer.revision, change)) await carryInfo(r, group.groupId, group.revision, answer.revision);
    return { state: 'saved', revision: answer.revision };
  };
  const patch = async (r: Ready, group: SyncedGroup, body: string, change: (g: SyncedGroup) => SyncedGroup): Promise<MemberAction> => (await patchAt(r, group, body, change)).state;
  /** Runs `work` on the queue for the listed group under `ref`; a forged / malformed input rejects (refused whole). */
  const act = <T extends string>(ref: string, work: (r: Ready, found: Found) => Promise<T>): Promise<T | 'unavailable'> => serial(async () => {
    const r = ready();
    if (!r) return 'unavailable';
    try {
      const found = groupOf(ref);
      return found ? await work(r, found) : 'unavailable';
    } catch (error) { if ((error as Error).message === 'group refused') throw error; return 'unavailable'; }
  });
  /** The roster row a relayed memberRef names NOW; throws (refused whole) for a ref matching nobody. */
  const target = (group: SyncedGroup, ref: string) => {
    const m = group.members.find((x) => memberRef(group.groupId, x.aci) === ref);
    if (!m) throw refused();
    return m;
  };
  /** THE privileged check: this account's role from the STORED roster, before anything that could reach the network. */
  const isAdmin = (group: SyncedGroup, aci: string) => group.members.some((m) => m.aci === aci && m.role === 'admin');
  const emptyRoster = (r: Ready, groupId: string, revision: number) => applyGroup(r, groupId, revision, (g) => ({ ...g, members: [] }));
  /**
   * ONE GET of the record: off (with the record's revision when one was read) only when the server shows this account off it:
   * a record found without it, 404 (no record holds it), or the GET handler's OWN 403 "not a member of this group" (it answers
   * that only after reading the roster: groups-ports `notMember`); on when still listed; null when nothing was proven:
   * unanswered, or any other 403 (one answered before the handler ran or by an edge: groups-ports.ts createNeverRan), which is
   * never read as a leave.
   */
  const standing = async (r: Ready, client: GroupsClient, groupId: string) => {
    const fresh = await client.get(groupId);
    if (fresh.state === 'offline' || (fresh.state === 'forbidden' && fresh.notMember !== true)) return null;
    if (fresh.state !== 'found') return { off: true, revision: null };
    return { off: !fresh.record.members.some((m) => m.aci === r.aci), revision: fresh.record.revision };
  };
  /** Off: the stored roster emptied at the record's revision (no record to read: one past the held one, so it applies). */
  const leftAt = (r: Ready, group: SyncedGroup, revision: number | null) => emptyRoster(r, group.groupId, revision ?? group.revision + 1);
  /** Settles a journalled leave against the relay record: off it empties the roster; on it only drops the journal; unanswered keeps it. */
  async function settle(r: Ready, client: GroupsClient, groupId: string): Promise<boolean> {
    const held = readApplied(r.store)?.groups.find((g) => g.groupId === groupId);
    const s = await standing(r, client, groupId);
    if (!s) return false;
    if (s.off && held) await leftAt(r, held, s.revision);
    await r.store.put('inbox', leaveRecordId, null);
    return true;
  }

  return Object.freeze({
    /** MSGR-15.5-DESKTOP (main process only): the queue, the stored-roster checks and the PATCH / apply / re-GET steps groups-invite.ts shares, so there is ONE copy of each. */
    kit: Object.freeze({ act, patchAt, applyGroup, refetch, isAdmin, target, memberRef, ready, serial }) as MemberKit,
    /** The listed group's whole roster, its names from the same ONE chat-state read as the group (rows left out while `known` is the current stamp); null when not listed or not a member here. */
    roster(ref: string, known: string): Roster | null {
      if (!isRef(ref) || (known !== '' && !/^[0-9a-f]{16}$/.test(known))) throw refused();
      const r = ready();
      if (!r) return null;
      let found: Found | null;
      try { found = groupOf(ref); } catch (error) { if ((error as Error).message === 'group refused') throw error; return null; }
      if (!found || !found.group.members.some((m) => m.aci === r.aci)) return null;
      const { group } = found;
      const stamp = mac('stamp', group.groupId, String(group.revision)).slice(0, 16), members = group.members.slice(0, maxGroupMembers);
      let rows: MemberRow[] = [];
      if (stamp !== known) {
        let names: ReadonlyMap<string, string> | null = null;
        try { names = found.names(members.filter((m) => m.aci !== r.aci).map((m) => m.aci)); } catch { names = null; }
        rows = members.map((m) => Object.freeze({ name: m.aci === r.aci ? 'You' : names?.get(m.aci) || 'Unknown', role: m.role,
          memberRef: memberRef(group.groupId, m.aci), mine: m.aci === r.aci }));
      }
      return Object.freeze({ count: members.length, manage: isAdmin(group, r.aci), add: mayAdd(group, r.aci), levels: permissionKeys.map((k) => group.permissions[k]).join(' '), stamp,
        rows: Object.freeze(rows) });
    },
    /** Makes the member under `ref` an admin or a member (admins only). */
    setRole(ref: string, ref2: string, role: 'admin' | 'member'): Promise<MemberAction> {
      if (!isRef(ref) || !isRef(ref2) || (role !== 'admin' && role !== 'member')) throw refused();
      return act(ref, async (r, { group }) => {
        if (!isAdmin(group, r.aci)) return 'forbidden';
        const m = target(group, ref2);
        if (m.role === 'pending') return 'invalid'; // approving a join is the invite-link flow's (MSGR-15.5)
        if (m.role === role) return 'unchanged';
        const members = group.members.map((x) => (x.aci === m.aci ? { aci: x.aci, role } : x));
        if (!adminKept(members)) return 'invalid';
        return patch(r, group, encodeMembersPatchBody(group.revision, members), (g) => ({ ...g, members }));
      });
    },
    /** Removes the member under `ref2` (admins only; never this account: that is leave). */
    remove(ref: string, ref2: string): Promise<MemberAction> {
      if (!isRef(ref) || !isRef(ref2)) throw refused();
      return act(ref, async (r, { group }) => {
        if (!isAdmin(group, r.aci)) return 'forbidden';
        const m = target(group, ref2);
        if (m.aci === r.aci) return 'invalid';
        const members = group.members.filter((x) => x.aci !== m.aci);
        if (!adminKept(members)) return 'invalid';
        return patch(r, group, encodeMembersPatchBody(group.revision, members), (g) => ({ ...g, members }));
      });
    },
    /** Sets one of the four permissions to admins | members (admins only). */
    setPermission(ref: string, permission: string, level: string): Promise<MemberAction> {
      if (!isRef(ref) || !(permissionKeys as readonly string[]).includes(permission) || !(permissionLevels as readonly string[]).includes(level)) throw refused();
      const key = permission as keyof Permissions;
      return act(ref, async (r, { group }) => {
        if (!isAdmin(group, r.aci)) return 'forbidden';
        if (group.permissions[key] === level) return 'unchanged';
        const permissions: Permissions = { ...group.permissions, [key]: level as Permission };
        return patch(r, group, encodePermissionsPatchBody(group.revision, permissions), (g) => ({ ...g, permissions }));
      });
    },
    /** Leaves the listed group (any role); see the header for the journal and what is emptied. */
    leave(ref: string): Promise<LeaveState> {
      if (!isRef(ref)) throw refused();
      return act(ref, async (r, found): Promise<LeaveState> => {
        const client = ports.client(), pending = readLeaveRecord(r.store);
        if (pending !== null && !(client && await settle(r, client, pending))) return 'offline';
        // A settled journal may have changed this very group: read it again.
        const group = readApplied(r.store)?.groups.find((g) => g.groupId === found.group.groupId) ?? found.group;
        if (!group.members.some((m) => m.aci === r.aci)) return 'unavailable';
        const members = group.members.filter((m) => m.aci !== r.aci);
        if (!adminKept(members)) return 'admins';
        if (!client) return 'offline';
        await r.store.put('inbox', leaveRecordId, { format: leaveFormat, groupId: group.groupId }); // durable BEFORE the PATCH
        const answer = await client.patch(group.groupId, encodeMembersPatchBody(group.revision, members));
        if (answer.state === 'offline') return 'offline'; // the journal stays; resume() settles it against the record
        if (answer.state === 'forbidden') {
          // A 403 alone proves no leave: only a record showing this account off it does; otherwise the journal stays.
          const s = await standing(r, client, group.groupId);
          if (!s?.off) return 'offline';
          await leftAt(r, group, s.revision);
        } else if (answer.state === 'saved') await emptyRoster(r, group.groupId, answer.revision);
        else if (answer.state === 'stale') await refetch(r, client, group);
        await r.store.put('inbox', leaveRecordId, null);
        return answer.state === 'saved' || answer.state === 'forbidden' ? 'left' : answer.state === 'stale' ? 'stale' : 'admins';
      });
    },
    /** MSGR-15.6-DESKTOP: the Add members dialog's people for the listed group (allowed false, no rows, while this account may not add). */
    addCandidates: (ref: string) => adder.candidates(ref),
    /** MSGR-15.6-DESKTOP: adds the people under `refs` (the per-launch refs addCandidates handed out); groups-add.ts re-checks everything. */
    addMembers: (ref: string, refs: readonly string[]) => adder.add(ref, refs),
    /** Settles a journalled leave (and, MSGR-15.6-DESKTOP, a journalled add) whose PATCH went unanswered (every authenticated reconnect); nothing when none. */
    resume(): Promise<boolean | null> {
      const leaving = serial(async () => {
        const r = ready(), client = ports.client();
        if (!r || !client) return null;
        let pending: string | null;
        try { pending = readLeaveRecord(r.store); } catch { return null; }
        return pending === null ? null : settle(r, client, pending);
      }).catch(() => null);
      return leaving.then(async (settledLeave) => { await adder.resume(); return settledLeave; });
    },
    async settled(): Promise<void> { await queue.catch(() => undefined); await adder.settled(); },
    async stop(): Promise<void> { stopped = true; await queue.catch(() => undefined); await adder.stop(); },
  });
}
export type GroupMembers = ReturnType<typeof createGroupMembers>;

/**
 * MSGR-15.5-DESKTOP: the member service with the invite services built on its kit and the same relay client / queue (main.ts
 * composes ONE statement; the lane is messages.ts pinLane(), `origin` the validated server origin a link names, '' unconfigured).
 */
export function createGroupServices(ports: GroupMembersPorts & Pick<GroupInvitePorts, 'lane' | 'origin'>) {
  const members = createGroupMembers(ports);
  return Object.freeze({ members, invites: createGroupInvites(members.kit, ports), joins: createGroupJoins(ports) });
}
