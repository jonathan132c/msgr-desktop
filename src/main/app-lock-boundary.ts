import type { AppLock } from './app-lock.js';
import { availabilityNotes, lockHints, lockLabel, lockPresetLabelsText, lockPresetsText, setNotes, unlockNotes } from './app-lock-security.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The app-lock capabilities (MSGR-16.2-DESKTOP), reached only through dispatchCapability(); the four handlers over app-lock.ts. The renderer
 * is told only closed words and main's own closed copy (app-lock-security.ts); it supplies nothing that decides an unlock:
 *   - lock.status {} -> the lock's state, whether it is ARMED here and why not (availability + note), the switch and N, the labels.
 *   - lock.now {} -> {locked}: Lock now, the same lock Cmd/Ctrl+L takes.
 *   - lock.unlock {} -> asks main for ONE OS-owned prompt; the request has no field, so no credential or result can ride along.
 *   - lock.set {enabled, idleMinutes} -> {done, state, note}: switching OFF needs a fresh successful OS evaluation in main.
 * While the app is locked the gate (app-lock.ts gate()) refuses every other channel, including lock.set.
 */
export function appLockBoundary(lock: () => AppLock, method: () => string): CapabilityHandlersFor<'lock.status' | 'lock.now' | 'lock.unlock' | 'lock.set'> {
  return Object.freeze({
    'lock.status': () => {
      const s = lock().status();
      return { schemaVersion: 1, state: s.locked ? 'locked' as const : 'unlocked' as const, armed: s.armed, enabled: s.enabled, idleMinutes: s.idleMinutes, presets: lockPresetsText, presetLabels: lockPresetLabelsText,
        label: lockLabel(s.idleMinutes), hint: method() === 'touch-id' ? lockHints['touch-id'] : lockHints.other, availability: s.availability, note: availabilityNotes[s.availability], reason: s.reason, revision: s.revision };
    },
    'lock.now': () => ({ schemaVersion: 1, locked: lock().lockNow('manual') }),
    'lock.unlock': async () => {
      const a = await lock().unlock();
      return { schemaVersion: 1, state: a.state, reason: a.reason, note: unlockNotes[a.reason] };
    },
    'lock.set': async ({ enabled, idleMinutes }: { enabled: boolean; idleMinutes: number }) => {
      const state = await lock().setSettings({ enabled, idleMinutes: idleMinutes as 1 | 5 | 15 | 30 | 60 });
      return { schemaVersion: 1, done: state === 'saved' || state === 'unchanged', state, note: setNotes[state] };
    },
  });
}
