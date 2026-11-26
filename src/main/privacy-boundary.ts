import type { Privacy } from './privacy.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The privacy screen's capabilities (MSGR-16.1-DESKTOP), reached only through dispatchCapability(). No aci, number, hash or
 * key crosses either way: the answer is four setting values and whether they are synced at all.
 *   - privacy.status {} -> {synced, readReceipts, indicators, numberVisibility, findByNumber}: the EFFECTIVE values the send paths enforce (privacy-state.ts: converged keys over the snapshot, fail closed to off / off / nobody /
 *     nobody with synced false while unlinked, not synced yet or unreadable). Read-only: nothing is written or sent.
 *   - privacy.set {setting, value}: setting readReceipts | typingIndicators (value on | off) or numberVisibility (nobody |
 *     myContacts | everyone) | findByNumber (everyone | nobody); anything else refuses the whole call. Applied locally first,
 *     then ONE sealed own-device privacySync / numberPrivacySync; done false while unlinked or not synced.
 */
export function privacyBoundary(service: () => Privacy): CapabilityHandlersFor<'privacy.status' | 'privacy.set'> {
  return Object.freeze({
    'privacy.status': () => {
      const s = service().status();
      // `indicators` (the typing indicators switch): capability field names never contain "pin", which "typing" does
      // (capabilities.test.mjs reserves it for a PIN).
      return { schemaVersion: 1, synced: s.synced, readReceipts: s.readReceipts, indicators: s.typingIndicators, numberVisibility: s.numberVisibility,
        findByNumber: s.findByNumber };
    },
    'privacy.set': async ({ setting, value }: { setting: string; value: string }) => ({ schemaVersion: 1, done: await service().set(setting, value) }),
  });
}
