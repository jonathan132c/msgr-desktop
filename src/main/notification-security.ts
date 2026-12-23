import { lockedNotificationTitle } from './app-lock-security.js';
import { contentLevels } from './notification-settings.js';
import { lockedNotificationBody } from './screenshot-security.js';

/**
 * The notification-content capabilities' reviewed shapes (MSGR-16.6-DESKTOP), split out of security.ts for its size gate (the
 * app-lock-security.ts pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file only
 * declares, bounds and owns the closed copy). Pure: no import of security.ts. No aci, id, name, message text or key crosses either way.
 *   - notifications.status {} -> {level, levels, labels, state, note}: what Settings > Notifications shows. `levels` is the space-joined
 *     closed list, `labels` the newline-joined words in the same order (main's copy: the renderer holds none). state ready | unavailable.
 *   - notifications.set {level} -> {done, state}: one choice from the closed list; state saved | unchanged | unavailable.
 * The OS notification itself is main-process only (message-notify.ts): there is NO renderer notification permission and no channel
 * that carries a notification's text. messageNotifyCopy is the CLOSED copy a notification may carry besides a chat's own title and text.
 */
const s = 'string', b = 'boolean', n = 'number';
export const notificationCapabilities = Object.freeze({
  'notifications.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, level: s, levels: s, labels: s, state: s, note: s }) }),
  'notifications.set': Object.freeze({ request: Object.freeze({ level: s }), response: Object.freeze({ schemaVersion: n, done: b, state: s }) }),
} as const);
export interface NotificationsContract {
  'notifications.status': { request: Record<string, never>; response: { schemaVersion: number; level: string; levels: string; labels: string; state: string; note: string } };
  'notifications.set': { request: { level: string }; response: { schemaVersion: number; done: boolean; state: string } };
}

export const levelLabels = Object.freeze({ nameAndMessage: 'Name and message', name: 'Name only', nothing: 'No name or message' } as const);
export const levelsText = contentLevels.join(' ');
export const levelLabelsText = contentLevels.map((l) => levelLabels[l]).join('\n');
export const notificationStates = Object.freeze(['ready', 'unavailable'] as const);
export const setStates = Object.freeze(['saved', 'unchanged', 'unavailable'] as const);
export const stateNotes = Object.freeze({ ready: '', unavailable: 'Notification settings are not available on this computer right now.' } as const);
/** The closed words a message notification may carry beside a chat's title and a message's own text. */
export const messageNotifyCopy = Object.freeze({
  genericTitle: lockedNotificationTitle, genericBody: lockedNotificationBody, photo: 'Photo', file: 'File', replyPlaceholder: 'Reply', markRead: 'Mark as read',
} as const);

const has = (list: readonly unknown[], v: unknown) => list.includes(v);
/** Request bounds beyond the field types: notifications.set's level is one of the closed levels. */
export const notificationRequestOk = (channel: string, payload: Record<string, unknown>): boolean => channel !== 'notifications.set' || has(contentLevels, payload.level);
/** Response bounds: schema 1, closed words, and exactly the closed copy for each word. */
export function notificationResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (v.schemaVersion !== 1) return false;
  if (channel === 'notifications.set') return has(setStates, v.state) && v.done === (v.state === 'saved' || v.state === 'unchanged');
  return has(contentLevels, v.level) && v.levels === levelsText && v.labels === levelLabelsText && has(notificationStates, v.state) && v.note === (stateNotes as Record<string, string>)[v.state as string];
}
