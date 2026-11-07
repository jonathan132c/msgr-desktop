import { timerLabel, type Disappearing } from './disappearing.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The disappearing-message timer capabilities (MSGR-14.9-DESKTOP), reached only through dispatchCapability(). A chat crosses
 * ONLY as the chat list's opaque 32-hex row ref; no aci, conversation id, message id or key is accepted or returned.
 *   - chats.timer {ref}: the timer of the chat listed under that ref NOW, in seconds, with the board's label ("1 hour", "Off"),
 *     whether this chat's timer can be changed here (`settable`: direct chats only) and the account default; found false when
 *     it is no longer listed or this computer is unlinked. A malformed ref refuses whole. ref '' is the default-only form for
 *     Settings: found false, `settable` true once a default is synced (its label and seconds in label / defaultSeconds).
 *   - chats.setTimer {ref, seconds}: sets that chat's timer to one of the phone's presets (anything else refuses whole); done
 *     false when it is no longer listed or not a direct chat. Applied locally (one timer-change system row), then ONE sealed
 *     own-device sentSync timerUpdate.
 *   - settings.setDefaultTimer {seconds}: the default for NEW chats, a preset; ONE sealed own-device privacySync.
 */
export function disappearingBoundary(service: () => Disappearing): CapabilityHandlersFor<'chats.timer' | 'chats.setTimer' | 'settings.setDefaultTimer'> {
  return Object.freeze({
    'chats.timer': ({ ref }: { ref: string }) => {
      // ref '' is the default-only form (Settings): found false, the default when one is synced.
      if (ref === '') { const d = service().defaultTimer(); return { schemaVersion: 1, found: false, seconds: 0, label: d === null ? '' : timerLabel(d), settable: d !== null, defaultSeconds: d ?? 0 }; }
      const t = service().timer(ref);
      return t ? { schemaVersion: 1, found: true, seconds: t.seconds, label: timerLabel(t.seconds), settable: t.settable, defaultSeconds: t.defaultSeconds }
        : { schemaVersion: 1, found: false, seconds: 0, label: '', settable: false, defaultSeconds: 0 };
    },
    'chats.setTimer': async ({ ref, seconds }: { ref: string; seconds: number }) => ({ schemaVersion: 1, done: await service().setChatTimer(ref, seconds) }),
    'settings.setDefaultTimer': async ({ seconds }: { seconds: number }) => ({ schemaVersion: 1, done: await service().setDefaultTimer(seconds) }),
  });
}
