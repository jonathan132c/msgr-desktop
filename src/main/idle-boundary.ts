import type { IdleExpiry } from './idle-expiry.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The idle-expiry status capability (MSGR-12.10-DESKTOP), reached only through dispatchCapability(). READ-ONLY: it takes
 * no input, writes nothing (status() persists no record and renews nothing) and returns only a state
 * ('unlinked' | 'ok' | 'warning' | 'expired') and whole days left, never a timestamp, id, credential or key.
 */
export type IdleView = { schemaVersion: number; state: string; daysLeft: number };

export function idleBoundary(idle: () => IdleExpiry): CapabilityHandlersFor<'idle.status'> {
  return Object.freeze({
    'idle.status': (): IdleView => {
      const { state, daysLeft } = idle().status();
      return { schemaVersion: 1, state, daysLeft };
    },
  });
}
