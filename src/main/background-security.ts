/**
 * The background-presence capabilities' reviewed shapes (MSGR-16.8-DESKTOP), split out of security.ts for its size gate (the
 * notification-security.ts pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file only
 * declares, bounds and owns the closed copy). Pure: no import of security.ts. Booleans and closed words only: no aci, id, name, count,
 * message text, path or key crosses either way (the unread count and the tray never reach the renderer).
 *   - background.status {} -> {enabled, openAtLogin, loginSupported, label, loginLabel, hint, state, note}: what Settings shows. The label
 *     is chosen HERE by platform (the menu bar on macOS, the tray elsewhere): the renderer holds no copy. state ready | unavailable.
 *   - background.set {enabled, openAtLogin} -> {done, state}: both switches at once, booleans only. state saved | unchanged | unavailable
 *     (the record could not be saved) | refused (the record saved but the OS refused the login registration: a different failure).
 * The tray, its menu, the badge and the login item are main-process only; trayCopy is the CLOSED copy the tray may carry.
 */
const s = 'string', b = 'boolean', n = 'number';
export const backgroundCapabilities = Object.freeze({
  'background.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, enabled: b, openAtLogin: b, loginSupported: b, label: s, loginLabel: s, hint: s, state: s, note: s }) }),
  'background.set': Object.freeze({ request: Object.freeze({ enabled: b, openAtLogin: b }), response: Object.freeze({ schemaVersion: n, done: b, state: s }) }),
} as const);
export interface BackgroundContract {
  'background.status': { request: Record<string, never>; response: { schemaVersion: number; enabled: boolean; openAtLogin: boolean; loginSupported: boolean; label: string; loginLabel: string; hint: string; state: string; note: string } };
  'background.set': { request: { enabled: boolean; openAtLogin: boolean }; response: { schemaVersion: number; done: boolean; state: string } };
}

export const backgroundLabels = Object.freeze({ darwin: 'Keep Messenger in the menu bar when closed', other: 'Keep Messenger in the tray when closed' } as const);
export const backgroundLabelFor = (platform: string): string => (platform === 'darwin' ? backgroundLabels.darwin : backgroundLabels.other);
export const loginLabel = 'Open Messenger when you sign in to this computer';
export const backgroundHint = 'Messages and calls keep arriving while the window is closed. Quit Messenger from its menu to stop.';
export const backgroundStates = Object.freeze(['ready', 'unavailable'] as const);
export const backgroundSetStates = Object.freeze(['saved', 'unchanged', 'unavailable', 'refused'] as const);
export const backgroundNotes = Object.freeze({ ready: '', unavailable: 'Background settings are not available on this computer right now.' } as const);
/** The closed words the tray and its menu may carry: no count, name or message text, ever. */
export const trayCopy = Object.freeze({ tooltip: 'Messenger', open: 'Open Messenger', quit: 'Quit Messenger' } as const);

const has = (list: readonly unknown[], v: unknown) => list.includes(v);
/** Request bounds beyond the field types: none (two booleans), so a missing, extra or mistyped field is refused by the dispatcher. */
export const backgroundRequestOk = (_channel: string, _payload: Record<string, unknown>): boolean => true;
/** Response bounds: schema 1, closed words with exactly the closed copy, and an unavailable state reads OFF / OFF. */
export function backgroundResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (v.schemaVersion !== 1) return false;
  if (channel === 'background.set') return has(backgroundSetStates, v.state) && v.done === (v.state === 'saved' || v.state === 'unchanged');
  return has([backgroundLabels.darwin, backgroundLabels.other], v.label) && v.loginLabel === loginLabel && v.hint === backgroundHint && has(backgroundStates, v.state)
    && v.note === (backgroundNotes as Record<string, string>)[v.state as string] && (v.state === 'ready' || (v.enabled === false && v.openAtLogin === false));
}
