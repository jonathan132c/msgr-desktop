/**
 * The screenshot-requirement capabilities' reviewed shapes (MSGR-33.11-DESKTOP), split out of security.ts for its size gate and
 * spread into its ONE registry (security.ts owns validation and dispatch; this file declares, bounds and owns every word the
 * renderer shows, so the renderer holds no copy). Pure: no import of security.ts.
 *   - screenshots.status {ref, open} -> {schemaVersion, found, kind, required, settable, locked, lockTitle, lockBody, banner, revision,
 *     shielded}: the listed chat under the opaque row ref NOW (`ref` '' = no chat selected: found false). MSGR-33.12-DESKTOP: `open` is
 *     '' or 1..3 distinct row refs, space-joined, of the chats shown in the OTHER columns (never `ref`); `shielded` (REQUIRED, a boolean in
 *     every form, never true with `locked`) = this window's content protection is on now because the requirement of `ref` or of any `open`
 *     chat applies on a computer that can block screenshots (macOS, Windows). The report is how main learns which protected chats are shown. kind `direct` | `group` (`''` when not found); `required` = this account's
 *     requirement of the peer (direct) or the group's flag (group), the switch's state; `settable` = the switch may be used (a
 *     direct chat always, a group only for an admin the STORED roster names); `locked` = this chat's requirement applies and this
 *     computer cannot block screenshots (screenshot-lock.ts), with the card's two sentences; `banner` = the peer's lock report
 *     sentence ('' when no device of the peer reports locked). `revision` moves when any of it changes.
 *     MSGR-16.3-DESKTOP: `locked` also holds on macOS / Windows until the MSGR-12.2 decision allows (observed and certified; MSGR-16.14), with
 *     lockTitle = unverifiedLockTitle there (lockTitle stays the no-OS-API copy); the answer gains the REQUIRED `lockedOpen` (the subset of `open`
 *     main finds locked, space-joined, '' when none) and `openNote` (the closed title for them, '' exactly when lockedOpen is '').
 *   - screenshots.set {ref, on} -> {schemaVersion, done, state, note}: the switch. state applied | unchanged | forbidden | stale |
 *     offline | unavailable; note is '' except 'Only admins can change this' with forbidden.
 * No aci, group id, conversation id, key or device id crosses; every answer is re-derived here before it leaves the main process.
 */
export const lockTitle = 'This computer can\'t block screenshots';
/** MSGR-16.3-DESKTOP: the title while the OS API exists but protection is not verified (no observed, certified evidence, or the flag could not be applied). */
export const unverifiedLockTitle = 'This computer can\'t confirm screenshot blocking';
export const directLockBody =(name: string) => `${name} only shares this chat with devices that block screenshots.`;
export const groupLockBody = 'This group\'s admins only share it with devices that block screenshots.';
export const bannerText = (name: string) => `${name} can't read this chat until they turn on Block screenshots.`;
export const adminsOnlyNote = 'Only admins can change this';
/** The locked chat's chat-list preview (chats.js reads it from the row's `locked`, never builds it from content). */
export const lockedPreview = 'Locked: screenshots allowed';
/** The OS notification / in-window item body of a locked chat. */
export const lockedNotificationBody = 'New message';
export const setStates = Object.freeze(['applied', 'unchanged', 'forbidden', 'stale', 'offline', 'unavailable'] as const);
export type SetState = (typeof setStates)[number];
export const maxLockName = 512;

const s = 'string', n = 'number', b = 'boolean';
export const screenshotCapabilities = Object.freeze({
  'screenshots.status': Object.freeze({ request: Object.freeze({ ref: s, open: s }),
    response: Object.freeze({ schemaVersion: n, found: b, kind: s, required: b, settable: b, locked: b, lockTitle: s, lockBody: s, banner: s, revision: n, shielded: b, lockedOpen: s, openNote: s }) }),
  'screenshots.set': Object.freeze({ request: Object.freeze({ ref: s, on: b }),
    response: Object.freeze({ schemaVersion: n, done: b, state: s, note: s }) }),
} as const);
export type ScreenshotStatus = Readonly<{ schemaVersion: number; found: boolean; kind: string; required: boolean; settable: boolean; locked: boolean;
  lockTitle: string; lockBody: string; banner: string; revision: number; shielded: boolean; lockedOpen: string; openNote: string }>;
export type ScreenshotSet = Readonly<{ schemaVersion: number; done: boolean; state: string; note: string }>;
export interface ScreenshotsContract {
  'screenshots.status': { request: { ref: string; open: string }; response: ScreenshotStatus };
  'screenshots.set': { request: { ref: string; on: boolean }; response: ScreenshotSet };
}
const isRef = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const control = /[\u0000-\u001f\u007f-\u009f]/;
/** `open`: '' or 1..maxOpenRefs distinct row refs, space-joined, none equal to `ref` (the chats shown in other columns). */
export const maxOpenRefs = 3;
function openOk(ref: string, open: unknown): boolean {
  if (typeof open !== 'string') return false;
  if (open === '') return true;
  const refs = open.split(' ');
  return refs.length <= maxOpenRefs && refs.every(isRef) && new Set(refs).size === refs.length && !refs.includes(ref);
}
export function screenshotsRequestOk(channel: string, p: Record<string, unknown>): boolean {
  if (!Object.hasOwn(screenshotCapabilities, channel)) return true;
  if (channel === 'screenshots.status') return (p.ref === '' || isRef(p.ref)) && openOk(p.ref as string, p.open);
  return isRef(p.ref) && typeof p.on === 'boolean';
}
const bounded = (v: unknown, tail: string) => typeof v === 'string' && v.length > tail.length && v.length <= maxLockName + tail.length && v.endsWith(tail) && !control.test(v);
export function screenshotsResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (!Object.hasOwn(screenshotCapabilities, channel)) return true;
  if (v.schemaVersion !== 1) return false;
  if (channel === 'screenshots.set') {
    return (setStates as readonly unknown[]).includes(v.state) && v.done === (v.state === 'applied' || v.state === 'unchanged')
      && v.note === (v.state === 'forbidden' ? adminsOnlyNote : '');
  }
  if (typeof v.shielded !== 'boolean') return false;
  // MSGR-16.3-DESKTOP: the OTHER columns' locked chats, re-derived by main: 0..3 distinct refs; the note is a closed title exactly when any is locked.
  const lockedOpen = v.lockedOpen;
  if (typeof lockedOpen !== 'string') return false;
  const refs = lockedOpen === '' ? [] : lockedOpen.split(' ');
  if (refs.length > maxOpenRefs || !refs.every(isRef) || new Set(refs).size !== refs.length) return false;
  if (refs.length === 0 ? v.openNote !== '' : v.openNote !== lockTitle && v.openNote !== unverifiedLockTitle) return false;
  if (v.found !== true) {
    return v.kind === '' && v.required === false && v.settable === false && v.locked === false && v.lockTitle === '' && v.lockBody === '' && v.banner === '' && v.revision === 0;
  }
  if (v.locked === true && v.shielded === true) return false; // a chat is locked (cannot be protected) or shielded (can be), never both
  const group = v.kind === 'group';
  if ((!group && v.kind !== 'direct') || !Number.isSafeInteger(v.revision) || Number(v.revision) < 0) return false;
  if (v.banner !== '' && (group || !bounded(v.banner, ' can\'t read this chat until they turn on Block screenshots.'))) return false;
  if (!v.locked) return v.lockTitle === '' && v.lockBody === '';
  return (v.lockTitle === lockTitle || v.lockTitle === unverifiedLockTitle) && (group ? v.lockBody === groupLockBody : bounded(v.lockBody, ' only shares this chat with devices that block screenshots.'));
}
