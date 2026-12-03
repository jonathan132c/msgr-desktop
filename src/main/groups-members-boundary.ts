import { createHmac, randomBytes } from 'node:crypto';
import { permissionKeys } from './groups-codec.js';
import type { MembersView } from './groups-members.js';
import type { Groups } from './groups.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The group member capabilities (MSGR-15.4-DESKTOP), reached only through dispatchCapability() (shapes and bounds in
 * groups-members-security.ts). A group chat crosses as the chat list's opaque row ref; a member as an opaque per-launch member ref
 * (HMAC-SHA256 of groupId:aci under an in-memory key made at composition, 32 hex), resolved on every call against the roster
 * the main process holds NOW (an unknown, stale or forged ref refuses whole); answers carry no aci, groupId, key or revision.
 *   - groups.members {ref} -> {found, count, role admin | member | pending | none, canManage, canLeave, soleAdmin, permissions
 *     ("addMembers:<level> sendMessages:<level> editInfo:<level> pinMessages:<level>"), digest (8 hex, moves when a row changes)};
 *     found false (all empty) when the chat is no longer listed OR this account is no longer on the roster (left / removed);
 *   - groups.member {ref, index} -> {found, memberRef, name, role, you} (admins first, then members, then pending joins);
 *   - groups.setRole {ref, memberRef, role admin | member} / groups.removeMember {ref, memberRef} / groups.setPermission {ref,
 *     permission addMembers | sendMessages | editInfo | pinMessages, level admins | members} -> {state saved | unchanged | forbidden | sole-admin | stale | offline | refused | unavailable};
 *   - groups.leave {ref} -> {state left | sole-admin | forbidden | stale | offline | refused | unavailable}.
 * Authorization is re-derived in groups-members.ts from the stored group (a non-admin's forged action answers forbidden with
 * zero network calls). With no service (unlinked, wiping) everything answers not found / unavailable.
 */
const empty = Object.freeze({ schemaVersion: 1, found: false, count: 0, role: 'none', canManage: false, canLeave: false, soleAdmin: false, permissions: '', digest: '' });
const noRow = Object.freeze({ schemaVersion: 1, found: false, memberRef: '', name: '', role: '', you: false });
const refused = () => new Error('group refused');
/** FNV-1a over the shown rows: a change signal only. */
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };

export function groupsMembersBoundary(groups: () => Groups | null, key: Buffer = randomBytes(32)): CapabilityHandlersFor<'groups.members' | 'groups.member'
  | 'groups.setRole' | 'groups.removeMember' | 'groups.setPermission' | 'groups.leave'> {
  const memberRef = (groupId: string, aci: string) => createHmac('sha256', key).update(`${groupId}:${aci}`).digest('hex').slice(0, 32);
  /** The listed group's view, null when there is none or this account is off its roster (nothing of the roster crosses then). */
  const shown = (ref: string): MembersView | null => { const v = groups()?.members.view(ref) ?? null; return v && v.role !== 'none' ? v : null; };
  /** The roster member under `ref` NOW; refused whole when the ref names nobody on it. */
  const resolve = (v: MembersView, ref: string) => {
    const m = v.members.find((x) => memberRef(v.groupId, x.aci) === ref);
    if (!m) throw refused();
    return m.aci;
  };
  return Object.freeze({
    'groups.members': ({ ref }: { ref: string }) => {
      const v = shown(ref);
      return v ? { schemaVersion: 1, found: true, count: v.members.length, role: v.role, canManage: v.canManage, canLeave: v.canLeave, soleAdmin: v.soleAdmin,
        permissions: permissionKeys.map((k) => `${k}:${v.permissions[k]}`).join(' '),
        digest: fnv(v.members.map((m) => `${memberRef(v.groupId, m.aci)}|${m.role}|${m.name}`).join('\n')) } : empty;
    },
    'groups.member': ({ ref, index }: { ref: string; index: number }) => {
      const v = shown(ref), m = v?.members[index];
      return v && m ? { schemaVersion: 1, found: true, memberRef: memberRef(v.groupId, m.aci), name: m.name, role: m.role, you: m.you } : noRow;
    },
    'groups.setRole': async ({ ref, memberRef: who, role }: { ref: string; memberRef: string; role: string }) => {
      const g = groups(), v = g ? shown(ref) : null;
      return { schemaVersion: 1, state: g && v ? await g.members.setRole(ref, resolve(v, who), role as 'admin' | 'member') : 'unavailable' };
    },
    'groups.removeMember': async ({ ref, memberRef: who }: { ref: string; memberRef: string }) => {
      const g = groups(), v = g ? shown(ref) : null;
      return { schemaVersion: 1, state: g && v ? await g.members.removeMember(ref, resolve(v, who)) : 'unavailable' };
    },
    'groups.setPermission': async ({ ref, permission, level }: { ref: string; permission: string; level: string }) => {
      const g = groups();
      return { schemaVersion: 1, state: g ? await g.members.setPermission(ref, permission, level) : 'unavailable' };
    },
    'groups.leave': async ({ ref }: { ref: string }) => {
      const g = groups();
      return { schemaVersion: 1, state: g ? await g.members.leave(ref) : 'unavailable' };
    },
  });
}
