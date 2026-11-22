import type { SafetyNumbers } from './safety-numbers.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The safety-number capabilities (MSGR-15.2-DESKTOP), reached only through dispatchCapability(). A chat is named only by the
 * chat list's opaque 32-hex row ref (direct chats only; anything else refuses the whole call):
 *   - safety.status {ref} -> {state unavailable | unverified | verified | changed, digits (the 60-digit safety number, '' when
 *     none can be computed), qr (the QR module matrix of the scannable fingerprint, rows of 0/1 joined by '/', as link.status)}.
 *     While `changed` the digits and QR are those of the NEW key the change named ('' until the server's bundle names it).
 *   - safety.verify {ref, digits} -> {done}: Mark as verified, only for the number shown now (any other digits refuse whole).
 *   - safety.accept {ref, digits} -> {done}: accept the changed safety number shown now (re-derived from the stored candidate in
 *     the main process); held messages to the peer are then sent. done false when unlinked or nothing is to be accepted.
 * No aci, identity key, conversation id or fingerprint bytes cross: the digits and the QR matrix are what the screen shows.
 * MSGR-11.92-DESKTOP nit 1 (main-side trusted-activation check for Accept) is DECLINED, reason below: "only on a trusted activation" (event.isTrusted) is a renderer rule (safety.js): the main process
 * cannot observe it, and a renderer-asserted flag would be an authorization it cannot re-derive. The main-side guarantee
 * is the re-derived one above: verify / accept act only for the digits derived NOW from the stored pinned key / candidate.
 */
export function safetyBoundary(safety: () => SafetyNumbers): CapabilityHandlersFor<'safety.status' | 'safety.verify' | 'safety.accept'> {
  return Object.freeze({
    'safety.status': ({ ref }: { ref: string }) => ({ schemaVersion: 1, ...safety().status(ref) }),
    'safety.verify': async ({ ref, digits }: { ref: string; digits: string }) => ({ schemaVersion: 1, done: await safety().verify(ref, digits) }),
    'safety.accept': async ({ ref, digits }: { ref: string; digits: string }) => ({ schemaVersion: 1, done: await safety().accept(ref, digits) }),
  });
}
