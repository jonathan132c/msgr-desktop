import type { ContactProfile } from './contact-profile.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The contact profile's capability (MSGR-18.3-DESKTOP), reached only through dispatchCapability():
 *   - chats.profile {ref} -> {username}: the Username row of a DIRECT chat listed now, by the chat list's opaque 32-hex row
 *     ref (contact-profile.ts re-derives it; a malformed, unknown, group or Note to Self ref refuses the whole call and the
 *     dispatcher answers `capability refused`). The username is a deliberate, ticket-typed widening: chats.list never returns
 *     it for a titled chat. The panel's timer, Verify safety number and Block / Unblock use the existing channels and flows.
 * No aci, conversation id, number hash, profile key or identity key crosses.
 */
export function contactProfileBoundary(profile: () => ContactProfile): CapabilityHandlersFor<'chats.profile'> {
  return Object.freeze({
    'chats.profile': ({ ref }: { ref: string }) => ({ schemaVersion: 1, ...profile().profile(ref) }),
  });
}
