import type { ChatMember } from './chats.js';
import { encodeMembersPatchBody, permissionKeys, permissionLevels, type GroupRecord, type Permission, type Permissions, type RosterMember } from './groups-codec.js';
import type { GroupsClient } from './groups-ports.js';
import type { SyncedGroup } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * A group's members, roles, permissions and Leave (MSGR-15.4-DESKTOP), main process only, composed by groups.ts createGroups()
 * over its own seams (the edit queue, groupOf() row-ref re-derivation, applyGroup() / applyFresh() into the applied linked state)
 * so every change rides the same serial queue as an info edit. The behavior of record is MSGR-6.3-IOS (msgr-ios GroupManager
 * update / leave) over msgr-server's MSGR-6.1 PATCH /v1/groups/:id, whose `members` is the FULL replacement roster
 * (group-store.ts patch(): adding an aci needs addMembers and admin to add an admin; a role change, removing someone else and
 * any permissions change need admin; any member, a pending joiner included, may remove only itself; a roster with active members
 * but no admin is invalid (400); the last active member leaving deletes the group).
 *   - Authorization is re-derived HERE from the STORED group record (manageRights) before anything leaves: a non-admin's role
 *     change / removal / permission change answers `forbidden` with ZERO network calls, however the request arrived (the
 *     renderer hiding the controls is no authority). The relay's 403 is the same distinct `forbidden`, its 400 `refused`.
 *   - A change PATCHes at the revision this computer holds; a 409 re-GETs once, applies the fresh record (the newer roster and
 *     permissions, under the key held) and answers `stale`; on 200 the new roster / permissions are applied into the linked state,
 *     so chats.ts, messages-group.ts activeIn() / sendableGroup() and messages.ts read them unchanged.
 *   - leave(): the roster without this account. A sole admin of a group that still has other active members is refused HERE
 *     (`sole-admin`, zero network: the relay would answer 400; msgr-ios sends it anyway and fails). On 200 the group is applied
 *     with an EMPTY roster (this account left: no member list is kept or shown, and messages-group.ts sendableGroup() refuses
 *     every later group send before anything is written or fetched; inbound sender-key hand-offs need an active sender).
 *   - Convergence: no account-sync kind is published for group state, so this account's phone and the other members read the
 *     relay's revisioned record (as msgr-ios refresh does); nothing here emits any account-sync document.
 * Pending joins are listed read-only (approving one is MSGR-15.5, invite links); adding members is MSGR-15.6. Nothing logs.
 */
export type ManageState = 'saved' | 'unchanged' | 'forbidden' | 'sole-admin' | 'stale' | 'offline' | 'refused' | 'unavailable';
export type LeaveState = 'left' | 'sole-admin' | 'forbidden' | 'stale' | 'offline' | 'refused' | 'unavailable';
export type PermissionKey = (typeof permissionKeys)[number];
export type MemberRole = 'admin' | 'member' | 'pending' | 'none';
export type MemberRow = Readonly<{ aci: string; role: RosterMember['role']; name: string; you: boolean }>;
export type MembersView = Readonly<{ groupId: string; role: MemberRole; canManage: boolean; canLeave: boolean; soleAdmin: boolean;
  members: readonly MemberRow[]; permissions: Permissions }>;

/** The member-side seams groups.ts hands over (its own functions, unchanged). */
export interface MemberSeams<R extends Readonly<{ store: SyncStore; aci: string }>> {
  ready(): R | null;
  /** The listed GROUP chat under `ref` and its stored group; null when not listed; throws `group refused` on a malformed / non-group ref. */
  groupOf(r: R, ref: string): Readonly<{ group: SyncedGroup; title: string }> | null;
  applyGroup(r: R, group: SyncedGroup): Promise<string>;
  applyFresh(r: R, group: SyncedGroup, record: GroupRecord, key: Buffer): Promise<boolean>;
  serial<T>(work: () => Promise<T>): Promise<T>;
  client(): GroupsClient | null;
  /** The chats listed now (a direct chat's title names its peer). */
  listed(): readonly ChatMember[];
}

const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const roleRank = Object.freeze({ admin: 0, member: 1, pending: 2 } as const);
export const youLabel = 'You', someoneLabel = 'Someone';

/** Active members remain but none is an admin: group-store.ts refuses such a roster as invalid. */
export const headless = (roster: readonly RosterMember[]): boolean => roster.some((m) => m.role !== 'pending') && !roster.some((m) => m.role === 'admin');
/** What `aci` may do with the members (MSGR-6.1: role / removal / permissions admin-only; leaving needs any roster role). */
export function manageRights(group: Pick<SyncedGroup, 'members'>, aci: string) {
  const role: MemberRole = group.members.find((m) => m.aci === aci)?.role ?? 'none';
  return { role, canManage: role === 'admin', canLeave: role !== 'none', soleAdmin: role === 'admin' && headless(group.members.filter((m) => m.aci !== aci)) } as const;
}

export function createGroupMembers<R extends Readonly<{ store: SyncStore; aci: string }>>(s: MemberSeams<R>) {
  /** `work` on the edit queue over the listed group `ref`; a malformed / forged ref throws (refused whole), any other failure is unavailable. */
  const run = <T extends string>(ref: string, work: (r: R, group: SyncedGroup) => Promise<T>): Promise<T | 'unavailable'> => {
    if (!isRef(ref)) throw refused();
    return s.serial(async () => {
      const r = s.ready();
      if (!r) return 'unavailable';
      try {
        const found = s.groupOf(r, ref);
        return found ? await work(r, found.group) : 'unavailable';
      } catch (error) { if ((error as Error).message === 'group refused') throw error; return 'unavailable'; }
    });
  };
  /** ONE PATCH at the held revision; `next` applied on 200; a 409 re-reads and applies the relay's record once. */
  async function send(r: R, group: SyncedGroup, change: Parameters<typeof encodeMembersPatchBody>[1], next: SyncedGroup) {
    const client = s.client();
    if (!client) return 'offline' as const;
    const answer = await client.patch(group.groupId, encodeMembersPatchBody(group.revision, change));
    if (answer.state === 'forbidden' || answer.state === 'offline' || answer.state === 'refused') return answer.state;
    if (answer.state === 'stale') {
      const fresh = await client.get(group.groupId);
      if (fresh.state === 'found') {
        const key = Buffer.from(group.key, 'base64');
        try { await s.applyFresh(r, group, fresh.record, key); } finally { key.fill(0); }
      }
      return 'stale' as const;
    }
    await s.applyGroup(r, { ...next, revision: answer.revision });
    return 'saved' as const;
  }
  /** The roster member `aci` re-derived NOW; a forged / gone one refuses whole. */
  const target = (group: SyncedGroup, aci: string) => {
    const m = group.members.find((x) => x.aci === aci);
    if (!m) throw refused();
    return m;
  };
  const namer = (r: R) => {
    const titles = new Map<string, string>();
    for (const x of s.listed()) if (x.row.kind === 'direct' && x.aci && !titles.has(x.aci)) titles.set(x.aci, x.row.title);
    let contacts: readonly { aci: string; username?: string }[] = [];
    try { contacts = readApplied(r.store)?.contacts ?? []; } catch { contacts = []; }
    return (aci: string) => (aci === r.aci ? youLabel : titles.get(aci) || contacts.find((c) => c.aci === aci)?.username || someoneLabel);
  };

  return Object.freeze({
    /** The listed group's members for the details panel; null when not listed / unlinked; throws on a malformed or non-group ref.
     *  This account off the roster (left, removed) lists NOBODY: no prior member data is shown. */
    view(ref: string): MembersView | null {
      if (!isRef(ref)) throw refused();
      const r = s.ready();
      if (!r) return null;
      let found: ReturnType<MemberSeams<R>['groupOf']>;
      try { found = s.groupOf(r, ref); } catch (error) { if ((error as Error).message === 'group refused') throw error; return null; }
      if (!found) return null;
      const { group } = found, rights = manageRights(group, r.aci), name = namer(r);
      const members = rights.role === 'none' ? [] : group.members.map((m) => Object.freeze({ aci: m.aci, role: m.role, name: name(m.aci), you: m.aci === r.aci }))
        .sort((a, b) => roleRank[a.role] - roleRank[b.role] || Number(b.you) - Number(a.you) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return Object.freeze({ groupId: group.groupId, ...rights, members: Object.freeze(members), permissions: group.permissions });
    },
    /** Makes the active member `aci` an admin or a member (admin only). */
    setRole(ref: string, aci: string, role: 'admin' | 'member'): Promise<ManageState> {
      if (role !== 'admin' && role !== 'member') throw refused();
      return run(ref, async (r, group) => {
        const m = target(group, aci);
        if (m.role === 'pending') throw refused(); // approving a join is MSGR-15.5
        if (!manageRights(group, r.aci).canManage) return 'forbidden'; // THE privileged check, before any network call
        if (m.role === role) return 'unchanged';
        const members = group.members.map((x) => (x.aci === aci ? Object.freeze({ aci, role }) : x));
        if (headless(members)) return 'sole-admin';
        return send(r, group, { members }, { ...group, members });
      });
    },
    /** Removes another member (or rejects a pending join) (admin only); this account leaves through leave(). */
    removeMember(ref: string, aci: string): Promise<ManageState> {
      return run(ref, async (r, group) => {
        target(group, aci);
        if (aci === r.aci) throw refused();
        if (!manageRights(group, r.aci).canManage) return 'forbidden'; // THE privileged check, before any network call
        const members = group.members.filter((x) => x.aci !== aci);
        return send(r, group, { members }, { ...group, members });
      });
    },
    /** Sets one permission to admins | members (admin only). */
    setPermission(ref: string, key: string, level: string): Promise<ManageState> {
      if (!(permissionKeys as readonly string[]).includes(key) || !(permissionLevels as readonly string[]).includes(level)) throw refused();
      return run(ref, async (r, group) => {
        if (!manageRights(group, r.aci).canManage) return 'forbidden'; // THE privileged check, before any network call
        if (group.permissions[key as PermissionKey] === level) return 'unchanged';
        const permissions: Permissions = Object.freeze({ ...group.permissions, [key]: level as Permission });
        return send(r, group, { permissions }, { ...group, permissions });
      });
    },
    /** Leaves the group: the roster without this account; on 200 the group is kept with an empty roster (nothing more is sent). */
    leave(ref: string): Promise<LeaveState> {
      return run(ref, async (r, group) => {
        const rights = manageRights(group, r.aci);
        if (!rights.canLeave) return 'forbidden';
        if (rights.soleAdmin) return 'sole-admin'; // the relay refuses a roster with active members and no admin
        const answer = await send(r, group, { members: group.members.filter((m) => m.aci !== r.aci) }, { ...group, members: [] });
        return answer === 'saved' ? 'left' : answer;
      });
    },
  });
}
export type GroupMembers = ReturnType<typeof createGroupMembers>;
