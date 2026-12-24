import { muteRequestPresets, type MuteRequestPreset } from './chat-mute.js';
import { muteAnnouncements, mutedUntilPrefix, muteRowLabels, muteValueWords, presetLabelsText, presetsText } from './chat-mute-security.js';
import type { ChatMute } from './chat-mute-service.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * chats.mute / chats.setMute (MSGR-16.7-DESKTOP): the two handlers over chat-mute-service.ts, reached only through dispatchCapability().
 * The renderer names a chat by its opaque row ref and a mute by one closed preset NAME; every word it shows (the row's value, the menu's
 * item, the preset labels, the announcement) is main's closed copy (chat-mute-security.ts), so the renderer holds none and no aci, groupId,
 * conversation id or time crosses. An unlinked computer, a closed store or a ref the list no longer shows answers the wholly empty form.
 */
const two = (n: number) => String(n).padStart(2, '0');
/** "14:05" for an end later today, else "Dec 25, 14:05" (local time; the end of a timed mute is always ahead of `now`). */
export function untilLabel(until: number, now: number): string {
  const d = new Date(until), t = new Date(now), clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate()) return clock;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()] ?? ''} ${d.getDate()}, ${clock}`;
}
const none = Object.freeze({ schemaVersion: 1, found: false, kind: '', state: 'off', mentionsOnly: false, mentionsAllowed: false, settable: false, label: '', value: '', presets: '', presetLabels: '' });

export function chatMuteBoundary(mute: () => ChatMute | null, now: () => number, applied: (ref: string) => void = () => undefined): CapabilityHandlersFor<'chats.mute' | 'chats.setMute'> {
  return Object.freeze({
    'chats.mute': ({ ref }: { ref: string }) => {
      let s: ReturnType<ChatMute['status']> = null;
      try { s = mute()?.status(ref) ?? null; } catch { s = null; }
      if (!s) return none;
      const value = s.level === 'muted' ? (s.until > 0 ? `${mutedUntilPrefix}${untilLabel(s.until, now())}` : muteValueWords.muted) : muteValueWords[s.level];
      return { schemaVersion: 1, found: true, kind: s.kind, state: s.state, mentionsOnly: s.mentionsOnly, mentionsAllowed: s.mentionsAllowed, settable: s.settable,
        label: s.level === 'muted' ? muteRowLabels.unmute : muteRowLabels.mute, value, presets: presetsText, presetLabels: presetLabelsText };
    },
    'chats.setMute': async ({ ref, preset, mentionsOnly }: { ref: string; preset: string; mentionsOnly: boolean }) => {
      const known = (muteRequestPresets as readonly string[]).includes(preset) ? preset as MuteRequestPreset : null;
      let state: 'applied' | 'unchanged' | 'unsupported' | 'unavailable' = 'unavailable';
      try { const m = mute(); if (m && known) state = await m.set(ref, known, mentionsOnly); } catch { state = 'unavailable'; }
      if (state === 'applied') { try { applied(ref); } catch { /* a notification that could not be closed changes nothing else */ } }
      const done = state === 'applied' || state === 'unchanged';
      return { schemaVersion: 1, done, state, announcement: done ? muteAnnouncements[state as 'applied' | 'unchanged'] : '' };
    },
  });
}
