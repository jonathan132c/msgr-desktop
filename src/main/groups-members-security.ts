/**
 * The group member channels' reviewed shapes (MSGR-15.4-DESKTOP), folded into groups-security.ts's groupCapabilities (and so into
 * security.ts's ONE registry, unchanged). Pure: no import of security.ts. A group chat crosses only as the chat list's opaque row
 * ref and a member only as an opaque per-launch member ref (groups-members-boundary.ts); answers are state words, closed role /
 * permission words and display names: never an aci, groupId, key or revision (no field is named after key material either:
 * the permission's name crosses as `permission`).
 */
const s = 'string', n = 'number', b = 'boolean';
export const memberCapabilities = Object.freeze({
  'groups.members': Object.freeze({ request: Object.freeze({ ref: s }),
    response: Object.freeze({ schemaVersion: n, found: b, count: n, role: s, canManage: b, canLeave: b, soleAdmin: b, permissions: s, digest: s }) }),
  'groups.member': Object.freeze({ request: Object.freeze({ ref: s, index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, memberRef: s, name: s, role: s, you: b }) }),
  'groups.setRole': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s, role: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.removeMember': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.setPermission': Object.freeze({ request: Object.freeze({ ref: s, permission: s, level: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.leave': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
} as const);
type State = { schemaVersion: number; state: string };
export interface MembersContract {
  'groups.members': { request: { ref: string }; response: { schemaVersion: number; found: boolean; count: number; role: string; canManage: boolean;
    canLeave: boolean; soleAdmin: boolean; permissions: string; digest: string } };
  'groups.member': { request: { ref: string; index: number }; response: { schemaVersion: number; found: boolean; memberRef: string; name: string; role: string; you: boolean } };
  'groups.setRole': { request: { ref: string; memberRef: string; role: string }; response: State };
  'groups.removeMember': { request: { ref: string; memberRef: string }; response: State };
  'groups.setPermission': { request: { ref: string; permission: string; level: string }; response: State };
  'groups.leave': { request: { ref: string }; response: State };
}
const manage = ['saved', 'unchanged', 'forbidden', 'sole-admin', 'stale', 'offline', 'refused', 'unavailable'];
/** The closed state words each action channel may answer. */
export const memberStates: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'groups.setRole': manage, 'groups.removeMember': manage, 'groups.setPermission': manage,
  'groups.leave': ['left', 'sole-admin', 'forbidden', 'stale', 'offline', 'refused', 'unavailable'] });
/** groups-codec.ts permissionKeys / permissionLevels (mirrored: this file imports nothing). */
export const memberPermissionKeys = Object.freeze(['addMembers', 'sendMessages', 'editInfo', 'pinMessages'] as const);
const levels = ['admins', 'members'], maxRows = 1000;
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const permissionsLine = new RegExp(`^${memberPermissionKeys.map((k) => `${k}:(admins|members)`).join(' ')}$`);

/** Request bounds beyond the field types (an IPC bound only; groups-members.ts re-derives every ref and checks the role). */
export function memberRequestOk(channel: string, p: Record<string, unknown>): boolean {
  if (!ref(p.ref)) return false;
  if (channel === 'groups.member') return Number.isSafeInteger(p.index) && (p.index as number) >= 0 && (p.index as number) < maxRows;
  if (channel === 'groups.setRole') return ref(p.memberRef) && (p.role === 'admin' || p.role === 'member');
  if (channel === 'groups.removeMember') return ref(p.memberRef);
  if (channel === 'groups.setPermission') return (memberPermissionKeys as readonly unknown[]).includes(p.permission) && levels.includes(p.level as string);
  return true;
}
/** Response bounds: schema version 1, closed words, bounded strings; a not-found answer carries nothing. */
export function memberResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (v.schemaVersion !== 1) return false;
  if (channel === 'groups.members') {
    if (v.found !== true) return v.count === 0 && v.role === 'none' && v.canManage === false && v.canLeave === false && v.soleAdmin === false && v.permissions === '' && v.digest === '';
    return Number.isSafeInteger(v.count) && (v.count as number) >= 0 && (v.count as number) <= maxRows && ['admin', 'member', 'pending'].includes(v.role as string)
      && permissionsLine.test(v.permissions as string) && /^[0-9a-f]{8}$/.test(v.digest as string) && (v.canManage === false || v.role === 'admin');
  }
  if (channel === 'groups.member') {
    if (v.found !== true) return v.memberRef === '' && v.name === '' && v.role === '' && v.you === false;
    return ref(v.memberRef) && typeof v.name === 'string' && v.name.length <= 4096 && ['admin', 'member', 'pending'].includes(v.role as string);
  }
  return memberStates[channel]?.includes(v.state as string) ?? false;
}
