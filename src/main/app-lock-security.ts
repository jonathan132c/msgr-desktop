/**
 * The app-lock capabilities' reviewed shapes (MSGR-16.2-DESKTOP), split out of security.ts for its size gate (the view-once-security.ts /
 * nickname-security.ts pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file only declares,
 * bounds and owns the closed copy). Pure: no import of security.ts. No credential, result, nonce, method, timestamp or key crosses either way.
 *   - lock.status {} -> {state, armed, enabled, idleMinutes, presets, presetLabels, label, hint, availability, note, reason, revision}: what
 *     Settings shows and what the cover reads. `presets` is the space-joined closed minutes, `presetLabels` the newline-joined words.
 *   - lock.now {} -> {locked}: Lock now (the same lock Cmd/Ctrl+L takes; `locked` false only when the lock cannot engage here).
 *   - lock.unlock {} -> {state, reason, note}: asks main for ONE OS-owned prompt. The request admits NO field at all, so a password, a result,
 *     a nonce or a method from the renderer is refused whole (malformed-request). The answer is a closed state and reason word.
 *   - lock.set {enabled, idleMinutes} -> {done, state, note}: the switch and N (a closed preset); switching OFF needs a fresh successful OS
 *     evaluation in main (`unconfirmed` otherwise).
 * Every label, hint and note is CLOSED main-process copy: a response carrying any other text is refused by the dispatcher.
 */
const s = 'string', n = 'number', b = 'boolean';
export const appLockCapabilities = Object.freeze({
  'lock.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s, armed: b, enabled: b, idleMinutes: n, presets: s, presetLabels: s, label: s, hint: s, availability: s, note: s, reason: s, revision: n }) }),
  'lock.now': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, locked: b }) }),
  'lock.unlock': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s, reason: s, note: s }) }),
  'lock.set': Object.freeze({ request: Object.freeze({ enabled: b, idleMinutes: n }), response: Object.freeze({ schemaVersion: n, done: b, state: s, note: s }) }),
} as const);
export interface AppLockContract {
  'lock.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; armed: boolean; enabled: boolean; idleMinutes: number; presets: string; presetLabels: string; label: string; hint: string; availability: string; note: string; reason: string; revision: number } };
  'lock.now': { request: Record<string, never>; response: { schemaVersion: number; locked: boolean } };
  'lock.unlock': { request: Record<string, never>; response: { schemaVersion: number; state: string; reason: string; note: string } };
  'lock.set': { request: { enabled: boolean; idleMinutes: number }; response: { schemaVersion: number; done: boolean; state: string; note: string } };
}

/** N in minutes: desktop-PROPOSED (the board has no chooser artboard, a named gap). The unit of app-lock-state.ts idlePresets, restated as the one copy. */
export const lockPresets = Object.freeze([1, 5, 15, 30, 60] as const);
export const lockStates = Object.freeze(['locked', 'unlocked'] as const);
export const lockReasons = Object.freeze(['idle', 'manual', 'launch', 'system', 'none'] as const);
export const lockAvailabilities = Object.freeze(['ready', 'uncertified', 'unavailable', 'unsupported'] as const);
export const unlockWords = Object.freeze(['none', 'cancelled', 'failed', 'unavailable', 'stale', 'simulated', 'not-authentication', 'uncertified', 'host-mismatch', 'unknown'] as const);
export const setStates = Object.freeze(['saved', 'unchanged', 'refused', 'unconfirmed', 'unavailable'] as const);

export const lockPresetsText = lockPresets.join(' ');
const minutesWord = (m: number) => (m === 1 ? '1 minute' : `${m} minutes`);
export const lockPresetLabelsText = lockPresets.map(minutesWord).join('\n');
/** The Settings row label (DesktopSettings.dc.html Privacy: 'Lock after 5 minutes idle'). */
export const lockLabel = (minutes: number): string => `Lock after ${minutesWord(minutes)} idle`;
// MSGR-11.288-DESKTOP nit 5, a NAMED GAP: DesktopSettings.dc.html says 'Ask for your computer password to reopen', a macOS artboard. macOS always takes
// the 'touch-id' hint here (app-lock-compose.ts method), so `other` shows only on Windows (Windows Hello: a PIN or biometric, not necessarily a
// password) and Linux, where 'sign-in' is the accurate word. The closed copy is unchanged, so the dispatcher's list stays valid.
export const lockHints = Object.freeze({ 'touch-id': 'Ask for Touch ID to reopen', other: 'Ask for your computer sign-in to reopen' } as const);
export const availabilityNotes = Object.freeze({
  ready: '',
  uncertified: 'Unavailable on this computer: its sign-in is not yet verified',
  unavailable: 'Unavailable on this computer: its sign-in prompt cannot be shown',
  unsupported: 'Unavailable on this computer: it has no supported sign-in prompt',
} as const);
export const unlockNotes = Object.freeze({
  none: '', cancelled: 'Unlock cancelled', failed: "Couldn't unlock. Try again.", unavailable: 'Unlock is unavailable on this computer',
  stale: 'That sign-in is out of date. Try again.',
  simulated: 'This computer cannot confirm your sign-in, so Messenger stays locked', 'not-authentication': 'This computer cannot confirm your sign-in, so Messenger stays locked',
  uncertified: 'This computer cannot confirm your sign-in, so Messenger stays locked', 'host-mismatch': 'This computer cannot confirm your sign-in, so Messenger stays locked',
  unknown: 'This computer cannot confirm your sign-in, so Messenger stays locked',
} as const);
export const setNotes = Object.freeze({
  saved: '', unchanged: '', refused: "That setting can't be changed right now", unconfirmed: 'Not changed: the sign-in was not confirmed', unavailable: 'Not changed: the lock is unavailable',
} as const);
/** The generic title a locked app's OS notification carries (no name); its body is screenshot-security.ts lockedNotificationBody, "New message". */
export const lockedNotificationTitle = 'Messenger';

const has = (list: readonly unknown[], v: unknown) => list.includes(v);
/** Request bounds beyond the field types: lock.set's N is one of the closed presets. */
export const appLockRequestOk = (channel: string, payload: Record<string, unknown>): boolean => channel !== 'lock.set' || has(lockPresets, payload.idleMinutes);
/** Response bounds: schema 1, closed words, and exactly the closed copy for each word. */
export function appLockResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (v.schemaVersion !== 1) return false;
  if (channel === 'lock.now') return true;
  if (channel === 'lock.unlock') {
    return has(lockStates, v.state) && has(unlockWords, v.reason) && (v.state === 'unlocked' ? v.reason === 'none' : v.reason !== 'none') && v.note === (unlockNotes as Record<string, string>)[v.reason as string];
  }
  if (channel === 'lock.set') return has(setStates, v.state) && v.note === (setNotes as Record<string, string>)[v.state as string] && v.done === (v.state === 'saved' || v.state === 'unchanged');
  const minutes = v.idleMinutes as number;
  return has(lockStates, v.state) && has(lockReasons, v.reason) && (v.state === 'locked' ? v.reason !== 'none' : v.reason === 'none') && has(lockPresets, minutes)
    && has(lockAvailabilities, v.availability) && v.note === (availabilityNotes as Record<string, string>)[v.availability as string]
    && v.armed === (v.enabled === true && v.availability === 'ready') && v.presets === lockPresetsText && v.presetLabels === lockPresetLabelsText && v.label === lockLabel(minutes)
    && has(Object.values(lockHints), v.hint) && Number.isSafeInteger(v.revision) && (v.revision as number) >= 0;
}
