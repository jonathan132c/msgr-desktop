import { backgroundHint, backgroundLabelFor, backgroundNotes, loginLabel } from './background-security.js';
import type { Presence } from './background-presence.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * Settings > Notifications' background switches (MSGR-16.8-DESKTOP), reached only through dispatchCapability():
 *   - background.status {} -> {enabled, openAtLogin, loginSupported, label, loginLabel, hint, state, note}: both switches as the main process
 *     holds them (the login one re-read from the OS) and main's closed copy; with no presence composed, a closed store or an off-schema
 *     record it answers `unavailable` with both OFF.
 *   - background.set {enabled, openAtLogin} -> {done, state}: both booleans at once. saved | unchanged | unavailable (the sealed record
 *     could not be saved) | refused (saved, but the OS refused the login registration: the record's login switch is reverted).
 * Booleans and closed words only: no count, name, path or key crosses. Nothing logs.
 */
export function backgroundBoundary(presence: () => Presence | null, platform: () => string): CapabilityHandlersFor<'background.status' | 'background.set'> {
  return Object.freeze({
    'background.status': () => {
      const s = presence()?.status() ?? null, state = s?.ready === true ? 'ready' as const : 'unavailable' as const;
      return { schemaVersion: 1, enabled: s?.ready === true && s.enabled, openAtLogin: s?.ready === true && s.openAtLogin, loginSupported: s?.loginSupported === true,
        label: backgroundLabelFor(platform()), loginLabel, hint: backgroundHint, state, note: backgroundNotes[state] };
    },
    'background.set': async ({ enabled, openAtLogin }: { enabled: boolean; openAtLogin: boolean }) => {
      const p = presence();
      const state = p ? await p.set(enabled === true, openAtLogin === true).catch(() => 'unavailable' as const) : 'unavailable' as const;
      return { schemaVersion: 1, done: state === 'saved' || state === 'unchanged', state };
    },
  });
}
