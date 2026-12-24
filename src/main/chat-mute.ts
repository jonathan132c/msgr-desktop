import type { DraftScope } from './account-sync-codec.js';

/**
 * Chat mute and mentions-only (MSGR-16.7-DESKTOP): the PURE policy, main process only (no electron import, nothing logs).
 * One chat's notification preference is ONE account-wide, never-evicted account-state key `mute:<scope>:<target>` (scope and target as
 * draftSync / convPinSync name a chat), valued `<off|timed|always>:<until>:<0|1>` (state, the absolute end of a timed mute in ms, mentions only),
 * converged last-writer-wins by the desktop-PROPOSED `muteSync` (account-sync-codec.ts).
 *   - A mute is evaluated AT ALERT TIME against the injected clock, never by a timer: muted while state = always, or state = timed and
 *     now < until (AT until the chat alerts again). Nothing is posted at expiry for what arrived while muted.
 *   - Mute WINS over mentions-only: while muted no message alerts, a mention included. After expiry the stored mentionsOnly decides: a
 *     group answers `mentions` when set, else `all`. mentionsOnly exists for a group only (a direct chat or Note to Self never has it).
 *   - A message REQUEST has no preference: it is always `all`.
 *   - An unreadable or off-schema value reads `muted`: a doubt fails toward no alert.
 *   - mentionsMe(): a valid mention is a TEXT in a GROUP envelope (the caller checks the group, after authorize-before-decrypt) whose
 *     `mentions` names this account's aci.
 */
export const muteStates = Object.freeze(['off', 'timed', 'always'] as const);
export type MuteState = (typeof muteStates)[number];
export const mutePresetNames = Object.freeze(['off', '1h', '8h', '1d', '7d', 'always'] as const);
export type MutePreset = (typeof mutePresetNames)[number];
/**
 * What chats.setMute may NAME: the shown presets plus `keep` (leave the mute as it is and change only mentionsOnly: an active timed mute
 * keeps its end, an expired or absent one stays off). The renderer never knows a time, so it could not resend a timed preset to toggle
 * mentions-only without restarting the timer. `keep` is not offered as a menu item.
 */
export const muteRequestPresets = Object.freeze([...mutePresetNames, 'keep'] as const);
export type MuteRequestPreset = (typeof muteRequestPresets)[number];
/** The timed presets' durations in ms (off and always have none). */
export const mutePresets = Object.freeze({ '1h': 3_600_000, '8h': 28_800_000, '1d': 86_400_000, '7d': 604_800_000 } as const);
export type NotifyLevel = 'all' | 'mentions' | 'muted';
export type MuteKind = 'direct' | 'group' | 'noteToSelf' | 'request';
export type MutePref = Readonly<{ state: MuteState; until: number; mentionsOnly: boolean }>;

export const mutePrefix = 'mute:';
export const muteKey = (scope: DraftScope, target: string) => `${mutePrefix}${scope}:${target}`;
/** The stored value; throws on a value the wire rules refuse (until 0 unless timed and > 0 when timed; mentionsOnly a boolean). */
export function muteValue(pref: MutePref): string {
  if (!validPref(pref)) throw new Error('mute refused');
  return `${pref.state}:${pref.until}:${pref.mentionsOnly ? 1 : 0}`;
}
function validPref(p: MutePref): boolean {
  return (muteStates as readonly unknown[]).includes(p.state) && Number.isSafeInteger(p.until) && p.until >= 0 && typeof p.mentionsOnly === 'boolean'
    && (p.state === 'timed' ? p.until > 0 : p.until === 0);
}
const valuePattern = /^(off|timed|always):(0|[1-9]\d{0,15}):([01])$/;
/** One stored value, or null when it is off-schema (the caller then reads `muted`). */
export function decodeMute(value: unknown): MutePref | null {
  const m = typeof value === 'string' ? valuePattern.exec(value) : null;
  if (!m) return null;
  const pref: MutePref = { state: m[1] as MuteState, until: Number(m[2]), mentionsOnly: m[3] === '1' };
  return validPref(pref) ? Object.freeze(pref) : null;
}
/** Whether the chat is muted at `now` (timed: strictly before its end). */
export const mutedAt = (pref: MutePref, now: number): boolean => pref.state === 'always' || (pref.state === 'timed' && now < pref.until);

/**
 * What a chat of `kind` does with an incoming message at `now`. `pref` is the stored preference (null = never set) or `'unreadable'`
 * (the stored value, or the account state, could not be read: muted).
 */
export function effectiveNotify(pref: MutePref | null | 'unreadable', kind: MuteKind, now: number): NotifyLevel {
  if (kind === 'request') return 'all';
  if (pref === 'unreadable') return 'muted';
  if (pref === null) return 'all';
  if (mutedAt(pref, now)) return 'muted';
  return pref.mentionsOnly && kind === 'group' ? 'mentions' : 'all';
}

/** A valid mention of `ownAci` in one decoded peer document: a text whose readable `mentions` names it. The group envelope is the caller's check. */
export function mentionsMe(doc: { readonly kind?: string; readonly mentions?: readonly string[] } | null | undefined, ownAci: string | null | undefined): boolean {
  return doc?.kind === 'text' && typeof ownAci === 'string' && ownAci !== '' && Array.isArray(doc.mentions) && doc.mentions.includes(ownAci);
}
