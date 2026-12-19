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
  // MSGR-15.6-DESKTOP: `add` (this account may add members now) widens the answer, REQUIRED like every field.
  'groups.members': Object.freeze({ request: Object.freeze({ ref: s, stamp: s }),
    response: Object.freeze({ schemaVersion: n, found: b, count: n, manage: b, add: b, levels: s, stamp: s, rows: 'memberRows' }) }),
  'groups.setRole': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s, role: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.remove': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.setPermission': Object.freeze({ request: Object.freeze({ ref: s, permission: s, level: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.leave': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  // MSGR-33.5-DESKTOP (group-disband-boundary.ts): an admin disbands the group; LAST in the registry, as every later piece appends.
  'groups.disband': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  // MSGR-15.6-DESKTOP (groups-members-boundary.ts): Add members' people (opaque per-launch person refs) and Confirm; appended after groups.disband.
  'groups.addCandidates': Object.freeze({ request: Object.freeze({ ref: s }),
    response: Object.freeze({ schemaVersion: n, found: b, allowed: b, count: n, rows: 'addRows' }) }),
  'groups.addMembers': Object.freeze({ request: Object.freeze({ ref: s, refs: s }), response: Object.freeze({ schemaVersion: n, state: s, notice: s }) }),
  // MSGR-15.5-DESKTOP (groups-invite-boundary.ts): the invite link row, create / reset / disable, the approval switch, Approve / Refuse
  // of a pending joiner and Join with link; appended after groups.addMembers so they land last in the registry.
  'groups.invite': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, found: b, manage: b, enabled: b, approval: b, link: s }) }),
  'groups.inviteSet': Object.freeze({ request: Object.freeze({ ref: s, action: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.inviteApproval': Object.freeze({ request: Object.freeze({ ref: s, on: b }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.approve': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.refuse': Object.freeze({ request: Object.freeze({ ref: s, memberRef: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.join': Object.freeze({ request: Object.freeze({ link: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  // MSGR-6.15-DESKTOP (groups-boundary.ts): the group's photo thumbnail (a state word, its size and RGBA); appended LAST.
  // MSGR-11.280-DESKTOP: the request gains the painted `stamp` ('' or 16 hex), the groups.members rule; a matching one answers `unchanged`.
  'groups.avatar': Object.freeze({ request: Object.freeze({ ref: s, stamp: s }), response: Object.freeze({ schemaVersion: n, found: b, state: s, width: n, height: n, rgba: s, stamp: s }) }),
} as const);
type GroupChange = { schemaVersion: number; state: string };
type MemberRowView = Readonly<{ name: string; role: string; memberRef: string; mine: boolean }>;
/** One groups.members roster row's exact fields (security.ts's closed-record check reads it for every row). */
export const memberRowSpec = Object.freeze({ name: s, role: s, memberRef: s, mine: b });
/** Only a dense, ordinary array of at most 1,000 closed roster rows; `exactRow` is security.ts's closed-record check. Never invokes an accessor. */
export function memberRows(value: unknown, exactRow: (row: unknown) => boolean): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 1000
    || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, String(i));
    if (!field || !('value' in field) || !exactRow(field.value)) return false;
    const row = field.value as Record<string, unknown>;
    if (!bounded(row.name) || row.name === '' || !['admin', 'member', 'pending'].includes(row.role as string) || !ref(row.memberRef)) return false;
  }
  return true;
}
type AddRowView = Readonly<{ ref: string; name: string; line: string; tab: string; member: boolean; allowsShots: boolean }>;
/** One groups.addCandidates row's exact fields (security.ts's closed-record check reads it for every row; MSGR-33.8-DESKTOP: allowsShots). */
export const addRowSpec = Object.freeze({ ref: s, name: s, line: s, tab: s, member: b, allowsShots: b });
/** MSGR-15.6-DESKTOP: the closed line words of an Add members row (groups-add.ts: msgr-ios AddMembersPresenter's). */
const addLines = ['Messaged today', 'Messaged yesterday', 'Messaged this week', 'Messaged last week', 'Messaged a while ago', 'In your contacts', 'Already in this group'];
export const maxAddRowsAnswered = 2000;
/** Only a dense, ordinary array of at most 2,000 closed rows: a 32-hex person ref, a bounded non-empty name, a closed tab and line word
 *  (the member flag exactly when the line says Already in this group). Never invokes an accessor. */
export function addRows(value: unknown, exactRow: (row: unknown) => boolean): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maxAddRowsAnswered
    || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, String(i));
    if (!field || !('value' in field) || !exactRow(field.value)) return false;
    const row = field.value as Record<string, unknown>;
    if (!ref(row.ref) || !bounded(row.name) || row.name === '' || !['recent', 'contacts'].includes(row.tab as string) || !addLines.includes(row.line as string)
      || row.member !== (row.line === 'Already in this group')) return false;
  }
  return true;
}
export interface GroupsContract {
  'groups.create': { request: { refs: string; name: string }; response: { schemaVersion: number; created: boolean; state: string; ref: string } };
  'groups.info': { request: { ref: string }; response: { schemaVersion: number; found: boolean; name: string; about: string; picture: string; membersLabel: string;
    role: string; canEdit: boolean; timerLabel: string } };
  'groups.pickPicture': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'groups.edit': { request: { ref: string; name: string; about: string; picture: string }; response: { schemaVersion: number; state: string } };
  'groups.members': { request: { ref: string; stamp: string }; response: { schemaVersion: number; found: boolean; count: number; manage: boolean; add: boolean;
    levels: string; stamp: string; rows: readonly MemberRowView[] } };
  'groups.setRole': { request: { ref: string; memberRef: string; role: string }; response: GroupChange };
  'groups.remove': { request: { ref: string; memberRef: string }; response: GroupChange };
  'groups.setPermission': { request: { ref: string; permission: string; level: string }; response: GroupChange };
  'groups.leave': { request: { ref: string }; response: GroupChange };
  'groups.disband': { request: { ref: string }; response: GroupChange };
  'groups.addCandidates': { request: { ref: string }; response: { schemaVersion: number; found: boolean; allowed: boolean; count: number; rows: readonly AddRowView[] } };
  'groups.addMembers': { request: { ref: string; refs: string }; response: { schemaVersion: number; state: string; notice: string } };
  'groups.invite': { request: { ref: string }; response: { schemaVersion: number; found: boolean; manage: boolean; enabled: boolean; approval: boolean; link: string } };
  'groups.inviteSet': { request: { ref: string; action: string }; response: GroupChange };
  'groups.inviteApproval': { request: { ref: string; on: boolean }; response: GroupChange };
  'groups.approve': { request: { ref: string; memberRef: string }; response: GroupChange };
  'groups.refuse': { request: { ref: string; memberRef: string }; response: GroupChange };
  'groups.join': { request: { link: string }; response: GroupChange };
  'groups.avatar': { request: { ref: string; stamp: string }; response: { schemaVersion: number; found: boolean; state: string; width: number; height: number; rgba: string; stamp: string } };
}
const memberChange = ['saved', 'unchanged', 'forbidden', 'stale', 'invalid', 'offline', 'unavailable'];
/** The closed state words each channel may answer. */
export const groupStates: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'groups.create': ['created', 'pending', 'offline', 'unconfirmed', 'refused', 'unavailable'],
  'groups.pickPicture': ['picked', 'none', 'refused', 'unsupported', 'heic', 'failed', 'unavailable'],
  'groups.edit': ['saved', 'forbidden', 'stale', 'offline', 'refused', 'picture', 'upload', 'unavailable'],
  'groups.setRole': memberChange, 'groups.remove': memberChange, 'groups.setPermission': memberChange,
  'groups.leave': ['left', 'admins', 'stale', 'offline', 'unavailable'],
  'groups.disband': ['disbanded', 'forbidden', 'offline', 'gone', 'unavailable'],
  'groups.addMembers': ['added', 'forbidden', 'stale', 'invalid', 'offline', 'unavailable'],
  'groups.inviteSet': ['saved', 'forbidden', 'offline', 'gone', 'unavailable'],
  'groups.inviteApproval': memberChange, 'groups.approve': memberChange, 'groups.refuse': memberChange,
  'groups.join': ['joined', 'pending', 'expired', 'full', 'invalid', 'offline', 'unavailable'] });
/** groups-codec.ts permissionKeys / permissionLevels (msgr-server GROUP_PERMISSION_KEYS / PERMISSION_LEVELS), as IPC words. */
const permissionWords = ['addMembers', 'sendMessages', 'editInfo', 'pinMessages'], levelWords = ['admins', 'members'];
const levelsOk = (v: unknown) => typeof v === 'string' && /^(admins|members)( (admins|members)){3}$/.test(v);
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const bounded = (v: unknown, max = 4096) => typeof v === 'string' && v.length <= max;
const stampOk = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
/** MSGR-6.15-DESKTOP: the photo thumbnail's long edge (mirrors image-decode.ts thumbEdge, which only the worker imports). */
const maxAvatarEdge = 160;
/** Request bounds beyond the field types (an IPC bound only; groups.ts re-derives every ref and validates the text). */
export function groupRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (channel === 'groups.create') {
    const refs = typeof payload.refs === 'string' ? payload.refs.split(' ') : [];
    return refs.length >= 1 && refs.length < 1000 && refs.every(ref) && bounded(payload.name);
  }
  if (channel === 'groups.info') return ref(payload.ref);
  if (channel === 'groups.avatar') return ref(payload.ref) && (payload.stamp === '' || stampOk(payload.stamp));
  if (channel === 'groups.edit') return ref(payload.ref) && bounded(payload.name) && bounded(payload.about) && ['keep', 'new', 'remove'].includes(payload.picture as string);
  if (channel === 'groups.members') return ref(payload.ref) && (payload.stamp === '' || stampOk(payload.stamp));
  if (channel === 'groups.setRole') return ref(payload.ref) && ref(payload.memberRef) && ['admin', 'member'].includes(payload.role as string);
  if (channel === 'groups.remove') return ref(payload.ref) && ref(payload.memberRef);
  if (channel === 'groups.setPermission') return ref(payload.ref) && permissionWords.includes(payload.permission as string) && levelWords.includes(payload.level as string);
  if (channel === 'groups.leave' || channel === 'groups.disband' || channel === 'groups.addCandidates' || channel === 'groups.invite') return ref(payload.ref);
  if (channel === 'groups.addMembers') {
    const refs = typeof payload.refs === 'string' ? payload.refs.split(' ') : [];
    return ref(payload.ref) && refs.length >= 1 && refs.length < 1000 && refs.every(ref) && new Set(refs).size === refs.length;
  }
  if (channel === 'groups.inviteSet') return ref(payload.ref) && ['create', 'reset', 'disable'].includes(payload.action as string);
  if (channel === 'groups.inviteApproval') return ref(payload.ref) && typeof payload.on === 'boolean';
  if (channel === 'groups.approve' || channel === 'groups.refuse') return ref(payload.ref) && ref(payload.memberRef);
  if (channel === 'groups.join') return bounded(payload.link, 512);
  return true;
}
/** MSGR-15.5-DESKTOP: a shown invite link is exactly https://<host>/g/<32 lowercase hex>, at most 512 characters. */
const shownLink = (v: unknown) => typeof v === 'string' && v.length <= 512 && /^https:\/\/[^/?#\s]+\/g\/[0-9a-f]{32}$/.test(v);
/** Response bounds: schema version 1, a closed state word, bounded strings, the info's closed picture / role words. */
export function groupResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1) return false;
  // MSGR-6.15-DESKTOP: a `ready` photo is 1..160 px a side with RGBA of exactly width x height x 4 bytes (strict base64) and a 16-hex stamp;
  // every other state, and a found:false answer (state none), is wholly empty (0, 0, '', ''). MSGR-11.280-DESKTOP: `unchanged` (the asked
  // stamp is still current) is found:true, 0, 0, '' and the 16-hex stamp: the renderer keeps what it painted.
  if (channel === 'groups.avatar') {
    const w = value.width as number, h = value.height as number, rgba = value.rgba, blank = w === 0 && h === 0 && rgba === '' && value.stamp === '';
    if (!['ready', 'unchanged', 'none', 'protected', 'transport', 'decrypt', 'failed'].includes(value.state as string)) return false;
    if (value.found !== true) return value.found === false && value.state === 'none' && blank;
    if (value.state === 'unchanged') return w === 0 && h === 0 && rgba === '' && stampOk(value.stamp);
    if (value.state !== 'ready') return blank;
    const edge = (v: number) => Number.isSafeInteger(v) && v >= 1 && v <= maxAvatarEdge;
    return edge(w) && edge(h) && typeof rgba === 'string' && rgba.length === 4 * Math.ceil((w * h * 4) / 3) && Buffer.from(rgba, 'base64').length === w * h * 4
      && Buffer.from(rgba, 'base64').toString('base64') === rgba && stampOk(value.stamp);
  }
  if (channel === 'groups.info') {
    const empty = value.name === '' && value.about === '' && value.membersLabel === '' && value.timerLabel === '' && value.canEdit === false;
    return bounded(value.name) && bounded(value.about) && bounded(value.membersLabel, 64) && bounded(value.timerLabel, 64)
      && ['none', 'set', 'unknown'].includes(value.picture as string) && ['admin', 'member', 'pending', 'none'].includes(value.role as string)
      && (value.found === true || empty);
  }
  // MSGR-15.4-DESKTOP: the roster's rows (display name, closed role word, opaque ref; memberRows) are all `count` of them, or none
  // while the asked stamp is current (unchanged), with at most one row this account's; nothing at all while not found.
  if (channel === 'groups.members') {
    const count = value.count as number, rows = value.rows as readonly Record<string, unknown>[];
    // MSGR-15.6-DESKTOP: `add` is false while not found, and an admin (manage) may always add.
    return value.found === true
      ? Number.isSafeInteger(count) && count >= 1 && count <= 1000 && levelsOk(value.levels) && stampOk(value.stamp)
        && (rows.length === 0 || rows.length === count) && rows.filter((r) => r.mine === true).length <= 1 && (value.manage !== true || value.add === true)
      : count === 0 && rows.length === 0 && value.manage === false && value.add === false && value.levels === '' && value.stamp === '';
  }
  // MSGR-15.6-DESKTOP: not found or not allowed answers are wholly empty; an allowed one counts exactly its rows.
  if (channel === 'groups.addCandidates') {
    const count = value.count as number, rows = value.rows as readonly unknown[];
    return value.found === true && value.allowed === true ? count === rows.length : value.found === true ? value.allowed === false && count === 0 && rows.length === 0
      : value.allowed === false && count === 0 && rows.length === 0;
  }
  // MSGR-15.5-DESKTOP: a found:false invite answer is wholly empty; `link` is '' unless this account manages the group AND a link is
  // enabled (an enabled link only for an admin); a shown link is always this server's shape.
  if (channel === 'groups.invite') {
    if (value.found !== true) return value.found === false && value.manage === false && value.enabled === false && value.approval === false && value.link === '';
    return (value.enabled !== true || value.manage === true) && (value.link === '' || (value.manage === true && value.enabled === true && shownLink(value.link)));
  }
  if (!groupStates[channel]?.includes(value.state as string)) return false;
  // The notice is the "You added ..." sentence on `added` and nothing else.
  if (channel === 'groups.addMembers') return value.state === 'added' ? typeof value.notice === 'string' && value.notice.startsWith('You added ') && bounded(value.notice) : value.notice === '';
  return channel !== 'groups.create' || (value.created === (value.state === 'created') && (value.state === 'created' ? ref(value.ref) : value.ref === ''));
}
