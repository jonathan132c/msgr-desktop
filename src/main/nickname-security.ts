/**
 * The nickname capabilities' reviewed shapes (MSGR-18.6-DESKTOP), split out of security.ts for its size gate (the
 * groups-security.ts pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file
 * only declares and bounds). Pure: no import of security.ts, so no runtime cycle. A contact crosses only as the chat list's
 * opaque row ref; answers are display strings and a closed state word: no aci, number, key or conversation id.
 *   - nicknames.status {ref} -> {found, nickname, original, shown}: the nickname ('' none), the name it replaces and the name shown.
 *   - nicknames.set {ref, nickname} -> {done, state}: '' removes; state saved | removed | unchanged | refused | unavailable.
 */
const s = 'string', n = 'number', b = 'boolean';
export const nicknameCapabilities = Object.freeze({
  'nicknames.status': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, found: b, nickname: s, original: s, shown: s }) }),
  'nicknames.set': Object.freeze({ request: Object.freeze({ ref: s, nickname: s }), response: Object.freeze({ schemaVersion: n, done: b, state: s }) }),
} as const);
export interface NicknamesContract {
  'nicknames.status': { request: { ref: string }; response: { schemaVersion: number; found: boolean; nickname: string; original: string; shown: string } };
  'nicknames.set': { request: { ref: string; nickname: string }; response: { schemaVersion: number; done: boolean; state: string } };
}
export const nicknameStates = Object.freeze(['saved', 'removed', 'unchanged', 'refused', 'unavailable'] as const);
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const bounded = (v: unknown, max = 4096) => typeof v === 'string' && v.length <= max;
/** Request bounds beyond the field types (an IPC bound only; nicknames.ts re-derives the ref and validates the text). */
export function nicknameRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  return ref(payload.ref) && (channel !== 'nicknames.set' || bounded(payload.nickname, 1024));
}
/** Response bounds: schema version 1, bounded strings, '' everywhere when not found, a closed state word done exactly on a change. */
export function nicknameResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1) return false;
  if (channel === 'nicknames.status') {
    return bounded(value.nickname, 1024) && bounded(value.original) && bounded(value.shown)
      && (value.found === true ? value.shown !== '' : value.nickname === '' && value.original === '' && value.shown === '');
  }
  return (nicknameStates as readonly unknown[]).includes(value.state) && value.done === (value.state === 'saved' || value.state === 'removed' || value.state === 'unchanged');
}
