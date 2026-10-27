import type { CapabilityHandlersFor } from './security.js';
import type { Updater } from './updater.js';

/**
 * The update capability handlers (MSGR-16.17-DESKTOP), deliberately separate from the key-adjacent native
 * protocol/storage seam (it imports nothing from it). Reached only through dispatchCapability() in security.ts, which validates the request and
 * re-checks each response against the reviewed schema. update.status answers from the updater's snapshot, which
 * carries an offered version and release notes only for an offer whose signed manifest AND artifact verified;
 * update.install asks the updater to hand that verified staged artifact to the OS installer. No key material.
 */
export function updateBoundary(updater: Pick<Updater, 'snapshot' | 'install'>): CapabilityHandlersFor<'update.status' | 'update.install'> {
  return Object.freeze({
    'update.status': () => {
      const { state, reason, offeredVersion, notes } = updater.snapshot();
      return { schemaVersion: 1, state, reason, offeredVersion, notes };
    },
    'update.install': async () => ({ schemaVersion: 1, state: (await updater.install()).state }),
  });
}
