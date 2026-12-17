import type { GroupMembers } from './groups-members.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The group member capabilities (MSGR-15.4-DESKTOP), reached only through dispatchCapability() (shapes and bounds in
 * groups-security.ts beside the MSGR-15.3 four). A group chat crosses as the chat list's opaque row ref and a member only as
 * the opaque per-launch memberRef groups.members handed out; answers are display strings and closed words, never an aci,
 * groupId, key or revision.
 *   - groups.members {ref, stamp} -> {found, count, manage, add, levels, stamp, rows [{name, role admin | member | pending,
 *     memberRef, mine}]}: the WHOLE roster in one read while this account is on the stored roster (found false, all empty,
 *     otherwise); `manage` = this account is an admin; MSGR-15.6-DESKTOP `add` = this account may add members now (an admin, or a
 *     member while addMembers is `members`; the stored roster decides); `levels` = addMembers sendMessages editInfo pinMessages as
 *     admins | members, space-joined; `stamp` an opaque token that moves with the stored revision: asked with the current stamp,
 *     rows is [] (unchanged), else all `count` rows in stored order;
 *   - groups.setRole {ref, memberRef, role admin | member} / groups.remove {ref, memberRef} / groups.setPermission {ref,
 *     permission, level} -> {state saved | unchanged | forbidden | stale | invalid | offline | unavailable}: re-checked against
 *     the STORED roster in groups-members.ts before any network call (a non-admin's forged call answers forbidden);
 *   - groups.leave {ref} -> {state left | admins | stale | offline | unavailable};
 *   - MSGR-15.6-DESKTOP groups.addCandidates {ref} -> {found, allowed, count, rows [{ref, name, line, tab recent | contacts, member, allowsShots}]}:
 *     the Add members dialog's people by opaque per-launch person refs (one per person, the same on both tabs); `allowed` false and no
 *     rows while this account may not add; groups.addMembers {ref, refs} (refs space-joined person refs) -> {state added | forbidden
 *     | stale | invalid | offline | unavailable, notice}: groups-add.ts re-checks the STORED roster FIRST (a forged call from a caller who
 *     may not add answers forbidden with no request) and re-derives every ref; `notice` is the "You added ..." sentence only on `added`.
 * A malformed or forged ref / memberRef, a non-group chat or a word off its list refuses whole (`capability refused`).
 * With no service (unlinked, wiping) everything answers unavailable / not found.
 */
export { groupInviteBoundary } from './groups-invite-boundary.js'; // MSGR-15.5-DESKTOP: re-exported so main.ts's import line only widens
type Channels = 'groups.members' | 'groups.setRole' | 'groups.remove' | 'groups.setPermission' | 'groups.leave' | 'groups.addCandidates' | 'groups.addMembers';
const none = Object.freeze({ schemaVersion: 1, found: false, count: 0, manage: false, add: false, levels: '', stamp: '', rows: Object.freeze([]) });
const noPeople = Object.freeze({ schemaVersion: 1, found: false, allowed: false, count: 0, rows: Object.freeze([]) });

export function groupMembersBoundary(members: () => GroupMembers | null): CapabilityHandlersFor<Channels> {
  const answer = async (work: (m: GroupMembers) => Promise<string>) => {
    const m = members();
    return { schemaVersion: 1, state: m ? await work(m) : 'unavailable' };
  };
  return Object.freeze({
    'groups.members': ({ ref, stamp }: { ref: string; stamp: string }) => {
      const roster = members()?.roster(ref, stamp) ?? null;
      return roster ? { schemaVersion: 1, found: true, ...roster } : none;
    },
    'groups.setRole': ({ ref, memberRef, role }: { ref: string; memberRef: string; role: string }) =>
      answer((m) => m.setRole(ref, memberRef, role as 'admin' | 'member')),
    'groups.remove': ({ ref, memberRef }: { ref: string; memberRef: string }) => answer((m) => m.remove(ref, memberRef)),
    'groups.setPermission': ({ ref, permission, level }: { ref: string; permission: string; level: string }) =>
      answer((m) => m.setPermission(ref, permission, level)),
    'groups.leave': ({ ref }: { ref: string }) => answer((m) => m.leave(ref)),
    'groups.addCandidates': ({ ref }: { ref: string }) => {
      const people = members()?.addCandidates(ref);
      return people && people.found ? { schemaVersion: 1, ...people, count: people.rows.length } : noPeople;
    },
    'groups.addMembers': async ({ ref, refs }: { ref: string; refs: string }) => {
      const m = members();
      const done = m ? await m.addMembers(ref, refs.split(' ')) : null;
      return { schemaVersion: 1, state: done?.state ?? 'unavailable', notice: done?.notice ?? '' };
    },
  });
}
