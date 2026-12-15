/**
 * The screenshot-requirement capabilities' reviewed shapes (MSGR-33.11-DESKTOP), split out of security.ts for its size gate and
 * spread into its ONE registry (security.ts owns validation and dispatch; this file declares, bounds and owns every word the
 * renderer shows, so the renderer holds no copy). Pure: no import of security.ts.
 *   - screenshots.status {ref} -> {schemaVersion, found, kind, required, settable, locked, lockTitle, lockBody, banner, revision}:
 *     the listed chat under the opaque row ref NOW. kind `direct` | `group` (`''` when not found); `required` = this account's
 *     requirement of the peer (direct) or the group's flag (group), the switch's state; `settable` = the switch may be used (a
 *     direct chat always, a group only for an admin the STORED roster names); `locked` = this chat's requirement applies and this
 *     computer cannot block screenshots (screenshot-lock.ts), with the card's two sentences; `banner` = the peer's lock report
 *     sentence ('' when no device of the peer reports locked). `revision` moves when any of it changes.
 *   - screenshots.set {ref, on} -> {schemaVersion, done, state, note}: the switch. state applied | unchanged | forbidden | stale |
 *     offline | unavailable; note is '' except 'Only admins can change this' with forbidden.
 * No aci, group id, conversation id, key or device id crosses; every answer is re-derived here before it leaves the main process.
 */
export const lockTitle = 'This computer can\'t block screenshots';
export const directLockBody = (name: string) => `${name} only shares this chat with devices that block screenshots.`;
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
  'screenshots.status': Object.freeze({ request: Object.freeze({ ref: s }),
    response: Object.freeze({ schemaVersion: n, found: b, kind: s, required: b, settable: b, locked: b, lockTitle: s, lockBody: s, banner: s, revision: n }) }),
  'screenshots.set': Object.freeze({ request: Object.freeze({ ref: s, on: b }),
    response: Object.freeze({ schemaVersion: n, done: b, state: s, note: s }) }),
} as const);
export type ScreenshotStatus = Readonly<{ schemaVersion: number; found: boolean; kind: string; required: boolean; settable: boolean; locked: boolean;
  lockTitle: string; lockBody: string; banner: string; revision: number }>;
export type ScreenshotSet = Readonly<{ schemaVersion: number; done: boolean; state: string; note: string }>;
export interface ScreenshotsContract {
  'screenshots.status': { request: { ref: string }; response: ScreenshotStatus };
  'screenshots.set': { request: { ref: string; on: boolean }; response: ScreenshotSet };
}
const isRef = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const control = /[\u0000-\u001f\u007f-\u009f]/;
export function screenshotsRequestOk(channel: string, p: Record<string, unknown>): boolean {
  return !Object.hasOwn(screenshotCapabilities, channel) || (isRef(p.ref) && (channel === 'screenshots.status' || typeof p.on === 'boolean'));
}
const bounded = (v: unknown, tail: string) => typeof v === 'string' && v.length > tail.length && v.length <= maxLockName + tail.length && v.endsWith(tail) && !control.test(v);
export function screenshotsResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (!Object.hasOwn(screenshotCapabilities, channel)) return true;
  if (v.schemaVersion !== 1) return false;
  if (channel === 'screenshots.set') {
    return (setStates as readonly unknown[]).includes(v.state) && v.done === (v.state === 'applied' || v.state === 'unchanged')
      && v.note === (v.state === 'forbidden' ? adminsOnlyNote : '');
  }
  if (v.found !== true) {
    return v.kind === '' && v.required === false && v.settable === false && v.locked === false && v.lockTitle === '' && v.lockBody === '' && v.banner === '' && v.revision === 0;
  }
  const group = v.kind === 'group';
  if ((!group && v.kind !== 'direct') || !Number.isSafeInteger(v.revision) || Number(v.revision) < 0) return false;
  if (v.banner !== '' && (group || !bounded(v.banner, ' can\'t read this chat until they turn on Block screenshots.'))) return false;
  if (!v.locked) return v.lockTitle === '' && v.lockBody === '';
  return v.lockTitle === lockTitle && (group ? v.lockBody === groupLockBody : bounded(v.lockBody, ' only shares this chat with devices that block screenshots.'));
}
