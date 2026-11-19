import type { AppearanceService } from './appearance.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The appearance capabilities (MSGR-16.5-DESKTOP), reached only through dispatchCapability():
 *   - appearance.status {}: this computer's stored mode, 'system' | 'light' | 'dark' ('system' when none is stored, the
 *     store is closed or the record is off-schema);
 *   - appearance.set {mode}: persists it. The mode is re-derived against the closed set in the main process (appearance.ts):
 *     anything else refuses the whole call (the dispatcher answers `capability refused`); `saved` is false when the store
 *     is closed or the stored record is off-schema.
 * Neither sends anything (appearance never syncs to the phone or another computer), nor returns or accepts an aci, id or key.
 */
export function appearanceBoundary(appearance: () => AppearanceService): CapabilityHandlersFor<'appearance.status' | 'appearance.set'> {
  return Object.freeze({
    'appearance.status': () => ({ schemaVersion: 1, mode: appearance().restore() }),
    'appearance.set': async ({ mode }: { mode: string }) => ({ schemaVersion: 1, saved: await appearance().save(mode) }),
  });
}
