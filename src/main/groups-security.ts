import { memberCapabilities, memberRequestOk, memberResponseOk, memberStates, type MembersContract } from './groups-members-security.js';

/**
 * The group capabilities' reviewed shapes (MSGR-15.3-DESKTOP), split out of security.ts for its size gate and spread into its ONE
 * registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of
 * security.ts, so no runtime cycle. A person or group crosses only as the opaque per-launch contact refs (space-joined) and the
 * chat list's row ref; answers are state words and display strings: no aci, groupId, key, revision or conversation id.
 * MSGR-15.4-DESKTOP: the member channels (groups-members-security.ts) are folded in after the four, through the same predicates.
 */
const s = 'string', n = 'number', b = 'boolean';
export const groupCapabilities = Object.freeze({
  'groups.create': Object.freeze({ request: Object.freeze({ refs: s, name: s }), response: Object.freeze({ schemaVersion: n, created: b, state: s, ref: s }) }),
  'groups.info': Object.freeze({ request: Object.freeze({ ref: s }),
    response: Object.freeze({ schemaVersion: n, found: b, name: s, about: s, picture: s, membersLabel: s, role: s, canEdit: b, timerLabel: s }) }),
  'groups.pickPicture': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'groups.edit': Object.freeze({ request: Object.freeze({ ref: s, name: s, about: s, picture: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  ...memberCapabilities,
} as const);
export interface GroupsContract extends MembersContract {
  'groups.create': { request: { refs: string; name: string }; response: { schemaVersion: number; created: boolean; state: string; ref: string } };
  'groups.info': { request: { ref: string }; response: { schemaVersion: number; found: boolean; name: string; about: string; picture: string; membersLabel: string;
    role: string; canEdit: boolean; timerLabel: string } };
  'groups.pickPicture': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'groups.edit': { request: { ref: string; name: string; about: string; picture: string }; response: { schemaVersion: number; state: string } };
}
/** The closed state words each channel may answer. */
export const groupStates: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'groups.create': ['created', 'pending', 'offline', 'unconfirmed', 'refused', 'unavailable'],
  'groups.pickPicture': ['picked', 'none', 'refused', 'unsupported', 'failed', 'unavailable'],
  'groups.edit': ['saved', 'forbidden', 'stale', 'offline', 'refused', 'picture', 'upload', 'unavailable'], ...memberStates });
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const bounded = (v: unknown, max = 4096) => typeof v === 'string' && v.length <= max;
const member = (channel: string) => Object.hasOwn(memberCapabilities, channel);
/** Request bounds beyond the field types (an IPC bound only; groups.ts re-derives every ref and validates the text). */
export function groupRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (member(channel)) return memberRequestOk(channel, payload);
  if (channel === 'groups.create') {
    const refs = typeof payload.refs === 'string' ? payload.refs.split(' ') : [];
    return refs.length >= 1 && refs.length < 1000 && refs.every(ref) && bounded(payload.name);
  }
  if (channel === 'groups.info') return ref(payload.ref);
  if (channel === 'groups.edit') return ref(payload.ref) && bounded(payload.name) && bounded(payload.about) && ['keep', 'new', 'remove'].includes(payload.picture as string);
  return true;
}
/** Response bounds: schema version 1, a closed state word, bounded strings, the info's closed picture / role words. */
export function groupResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (member(channel)) return memberResponseOk(channel, value);
  if (value.schemaVersion !== 1) return false;
  if (channel === 'groups.info') {
    const empty = value.name === '' && value.about === '' && value.membersLabel === '' && value.timerLabel === '' && value.canEdit === false;
    return bounded(value.name) && bounded(value.about) && bounded(value.membersLabel, 64) && bounded(value.timerLabel, 64)
      && ['none', 'set', 'unknown'].includes(value.picture as string) && ['admin', 'member', 'pending', 'none'].includes(value.role as string)
      && (value.found === true || empty);
  }
  if (!groupStates[channel]?.includes(value.state as string)) return false;
  return channel !== 'groups.create' || (value.created === (value.state === 'created') && (value.state === 'created' ? ref(value.ref) : value.ref === ''));
}
