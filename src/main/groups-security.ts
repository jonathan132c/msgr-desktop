/**
 * The group capabilities' reviewed shapes (MSGR-15.3-DESKTOP; MSGR-15.4-DESKTOP adds groups.members / setRole / remove /
 * setPermission / leave, where a member crosses only as the opaque per-launch memberRef), split out of security.ts for its size gate and spread into its ONE
 * registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of
 * security.ts, so no runtime cycle. A person or group crosses only as the opaque per-launch contact refs (space-joined) and the
 * chat list's row ref; answers are state words and display strings: no aci, groupId, key, revision or conversation id.
 */
const s = 'string', n = 'number', b = 'boolean';
export const groupCapabilities = Object.freeze({
  'groups.create': Object.freeze({ request: Object.freeze({ refs: s, name: s }), response: Object.freeze({ schemaVersion: n, created: b, state: s, ref: s }) }),
  'groups.info': Object.freeze({ request: Object.freeze({ ref: s }),
    response: Object.freeze({ schemaVersion: n, found: b, name: s, about: s, picture: s, membersLabel: s, role: s, canEdit: b, timerLabel: s }) }),
  'groups.pickPicture': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.edit': Object.freeze({ request: Object.freeze({ ref: s, name: s, about: s, picture: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  // MSGR-15.4-DESKTOP (groups-members-boundary.ts): the roster rows, admin-only role / removal / permission changes and Leave.
  'groups.members': Object.freeze({ request: Object.freeze({ ref: s, index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, count: n, name: s, role: s, memberRef: s, mine: b, manage: b, levels: s, stamp: s }) }),
  'groups.setRole': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s, role: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.remove': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.setPermission': Object.freeze({ request: Object.freeze({ ref: s, permission: s, level: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.leave': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
} as const);
type GroupChange = { schemaVersion: number; state: string };
export interface GroupsContract {
  'groups.create': { request: { refs: string; name: string }; response: { schemaVersion: number; created: boolean; state: string; ref: string } };
  'groups.info': { request: { ref: string }; response: { schemaVersion: number; found: boolean; name: string; about: string; picture: string; membersLabel: string;
    role: string; canEdit: boolean; timerLabel: string } };
  'groups.pickPicture': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'groups.edit': { request: { ref: string; name: string; about: string; picture: string }; response: { schemaVersion: number; state: string } };
  'groups.members': { request: { ref: string; index: number }; response: { schemaVersion: number; found: boolean; count: number; name: string; role: string;
    memberRef: string; mine: boolean; manage: boolean; levels: string; stamp: string } };
  'groups.setRole': { request: { ref: string; memberRef: string; role: string }; response: GroupChange };
  'groups.remove': { request: { ref: string; memberRef: string }; response: GroupChange };
  'groups.setPermission': { request: { ref: string; permission: string; level: string }; response: GroupChange };
  'groups.leave': { request: { ref: string }; response: GroupChange };
}
const memberChange = ['saved', 'unchanged', 'forbidden', 'stale', 'invalid', 'offline', 'unavailable'];
/** The closed state words each channel may answer. */
export const groupStates: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'groups.create': ['created', 'pending', 'offline', 'unconfirmed', 'refused', 'unavailable'],
  'groups.pickPicture': ['picked', 'none', 'refused', 'unsupported', 'failed', 'unavailable'],
  'groups.edit': ['saved', 'forbidden', 'stale', 'offline', 'refused', 'picture', 'upload', 'unavailable'],
  'groups.setRole': memberChange, 'groups.remove': memberChange, 'groups.setPermission': memberChange,
  'groups.leave': ['left', 'admins', 'stale', 'offline', 'unavailable'] });
/** groups-codec.ts permissionKeys / permissionLevels (msgr-server GROUP_PERMISSION_KEYS / PERMISSION_LEVELS), as IPC words. */
const permissionWords = ['addMembers', 'sendMessages', 'editInfo', 'pinMessages'], levelWords = ['admins', 'members'];
const levelsOk = (v: unknown) => typeof v === 'string' && /^(admins|members)( (admins|members)){3}$/.test(v);
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const bounded = (v: unknown, max = 4096) => typeof v === 'string' && v.length <= max;
/** Request bounds beyond the field types (an IPC bound only; groups.ts re-derives every ref and validates the text). */
export function groupRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (channel === 'groups.create') {
    const refs = typeof payload.refs === 'string' ? payload.refs.split(' ') : [];
    return refs.length >= 1 && refs.length < 1000 && refs.every(ref) && bounded(payload.name);
  }
  if (channel === 'groups.info') return ref(payload.ref);
  if (channel === 'groups.edit') return ref(payload.ref) && bounded(payload.name) && bounded(payload.about) && ['keep', 'new', 'remove'].includes(payload.picture as string);
  if (channel === 'groups.members') return ref(payload.ref) && Number.isSafeInteger(payload.index) && Number(payload.index) >= 0 && Number(payload.index) < 1000;
  if (channel === 'groups.setRole') return ref(payload.ref) && ref(payload.memberRef) && ['admin', 'member'].includes(payload.role as string);
  if (channel === 'groups.remove') return ref(payload.ref) && ref(payload.memberRef);
  if (channel === 'groups.setPermission') return ref(payload.ref) && permissionWords.includes(payload.permission as string) && levelWords.includes(payload.level as string);
  if (channel === 'groups.leave') return ref(payload.ref);
  return true;
}
/** Response bounds: schema version 1, a closed state word, bounded strings, the info's closed picture / role words. */
export function groupResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1) return false;
  if (channel === 'groups.info') {
    const empty = value.name === '' && value.about === '' && value.membersLabel === '' && value.timerLabel === '' && value.canEdit === false;
    return bounded(value.name) && bounded(value.about) && bounded(value.membersLabel, 64) && bounded(value.timerLabel, 64)
      && ['none', 'set', 'unknown'].includes(value.picture as string) && ['admin', 'member', 'pending', 'none'].includes(value.role as string)
      && (value.found === true || empty);
  }
  // MSGR-15.4-DESKTOP: a roster row is a display name, a closed role word and an opaque ref; nothing at all while not found.
  if (channel === 'groups.members') {
    const count = value.count as number;
    return value.found === true
      ? Number.isSafeInteger(count) && count >= 1 && count <= 1000 && bounded(value.name) && value.name !== ''
        && ['admin', 'member', 'pending'].includes(value.role as string) && ref(value.memberRef) && levelsOk(value.levels) && /^[0-9a-f]{16}$/.test(value.stamp as string)
      : count === 0 && value.name === '' && value.role === '' && value.memberRef === '' && value.mine === false && value.manage === false
        && value.levels === '' && value.stamp === '';
  }
  if (!groupStates[channel]?.includes(value.state as string)) return false;
  return channel !== 'groups.create' || (value.created === (value.state === 'created') && (value.state === 'created' ? ref(value.ref) : value.ref === ''));
}
