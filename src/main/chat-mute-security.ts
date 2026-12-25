import { mutePresetNames, muteRequestPresets } from './chat-mute.js';

/**
 * The chat mute capabilities' reviewed shapes (MSGR-16.7-DESKTOP), split out of security.ts for its size gate (the notification-security.ts
 * pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file declares, bounds and owns the
 * closed copy). Pure: no import of security.ts. Only the opaque 32-hex row ref crosses: no aci, groupId, conversation id or timestamp.
 *   - chats.mute {ref} -> {found, kind, state, mentionsOnly, mentionsAllowed, settable, label, value, presets, presetLabels}: what the
 *     Notifications row and the chat-row menu show. `value` is the row's value word ("All messages", "Mentions only", "Muted", "Muted until
 *     <time>"), `label` the row menu's item ("Mute notifications…" / "Unmute notifications"), `presets` the space-joined closed list and
 *     `presetLabels` the newline-joined words in the same order: main's copy, the renderer holds none. A found:false form is wholly empty.
 *   - chats.setMute {ref, preset, mentionsOnly} -> {done, state, announcement}: one preset from the closed list (or `keep`: change only
 *     mentionsOnly); state applied | unchanged |
 *     unsupported | unavailable, and the announcement is main's closed sentence for that outcome ('' unless applied or unchanged).
 *   - chats.list gains the REQUIRED closed word `notify` (all | mentions | muted), checked here for that channel.
 */
const s = 'string', b = 'boolean', n = 'number';
export const muteCapabilities = Object.freeze({
  'chats.mute': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, found: b, kind: s, state: s, mentionsOnly: b, mentionsAllowed: b,
    settable: b, label: s, value: s, presets: s, presetLabels: s }) }),
  'chats.setMute': Object.freeze({ request: Object.freeze({ ref: s, preset: s, mentionsOnly: b }), response: Object.freeze({ schemaVersion: n, done: b, state: s, announcement: s }) }),
} as const);
export interface MuteContract {
  'chats.mute': { request: { ref: string }; response: { schemaVersion: number; found: boolean; kind: string; state: string; mentionsOnly: boolean; mentionsAllowed: boolean;
    settable: boolean; label: string; value: string; presets: string; presetLabels: string } };
  'chats.setMute': { request: { ref: string; preset: string; mentionsOnly: boolean }; response: { schemaVersion: number; done: boolean; state: string; announcement: string } };
}

export const notifyWords = Object.freeze(['all', 'mentions', 'muted'] as const);
export const muteStatusStates = Object.freeze(['off', 'timed', 'always'] as const);
export const muteSetStates = Object.freeze(['applied', 'unchanged', 'unsupported', 'unavailable'] as const);
export const mutePresetLabels = Object.freeze({ off: 'Unmute', '1h': 'Mute for 1 hour', '8h': 'Mute for 8 hours', '1d': 'Mute for 1 day', '7d': 'Mute for 7 days', always: 'Always' } as const);
export const presetsText = mutePresetNames.join(' ');
export const presetLabelsText = mutePresetNames.map((p) => mutePresetLabels[p]).join('\n');
/** The Notifications row's closed value words (a timed mute appends its end, composed in main by timeLabel). */
export const muteValueWords = Object.freeze({ all: 'All messages', mentions: 'Mentions only', muted: 'Muted' } as const);
export const mutedUntilPrefix = 'Muted until ';
export const muteRowLabels = Object.freeze({ mute: 'Mute notifications…', unmute: 'Unmute notifications' } as const);
export const muteAnnouncements = Object.freeze({ applied: 'Notification setting saved.', unchanged: 'Notification setting unchanged.' } as const);

const has = (list: readonly unknown[], v: unknown) => list.includes(v);
const isRef = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** Request bounds beyond the field types: an opaque row ref, and for setMute one closed preset. */
export function muteRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (channel === 'chats.mute') return isRef(payload.ref);
  if (channel === 'chats.setMute') return isRef(payload.ref) && has(muteRequestPresets, payload.preset);
  return true;
}
const valueOk = (v: unknown) => typeof v === 'string' && (has(Object.values(muteValueWords), v) || (v.startsWith(mutedUntilPrefix) && v.length > mutedUntilPrefix.length && v.length <= 64 && !/[\u0000-\u001f]/.test(v)));
/** Response bounds: schema 1, closed words and exactly the closed copy for each word. */
export function muteResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (channel === 'chats.list') return has(notifyWords, v.notify);
  if (channel !== 'chats.mute' && channel !== 'chats.setMute') return true;
  if (v.schemaVersion !== 1) return false;
  if (channel === 'chats.setMute') {
    return has(muteSetStates, v.state) && v.done === (v.state === 'applied' || v.state === 'unchanged')
      && v.announcement === (v.state === 'applied' || v.state === 'unchanged' ? muteAnnouncements[v.state as 'applied' | 'unchanged'] : '');
  }
  if (v.found === false) {
    return v.kind === '' && v.state === 'off' && v.mentionsOnly === false && v.mentionsAllowed === false && v.settable === false && v.label === '' && v.value === ''
      && v.presets === '' && v.presetLabels === '';
  }
  return v.found === true && has(['direct', 'group', 'noteToSelf'], v.kind) && has(muteStatusStates, v.state) && typeof v.mentionsOnly === 'boolean'
    && v.mentionsAllowed === (v.kind === 'group') && (v.mentionsOnly === false || v.mentionsAllowed === true) && typeof v.settable === 'boolean'
    && has(Object.values(muteRowLabels), v.label) && valueOk(v.value) && v.presets === presetsText && v.presetLabels === presetLabelsText;
}
