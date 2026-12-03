/**
 * The contact profile capability's reviewed shape (MSGR-18.3-DESKTOP), split out of security.ts for its size gate and spread into
 * its ONE registry unchanged, exactly as groups-security.ts is (security.ts owns validation and dispatch). Pure: no import of
 * security.ts, so no runtime cycle.
 * chats.profile (contact-profile-boundary.ts, kept just before chats.status): READ-ONLY; the contact profile's Username row for a
 * DIRECT chat by the chat list's opaque row ref (re-derived against the chats listed now; anything else refuses whole): the
 * phone-synced contact's username, '' when unknown (the ticket's deliberate widening). The panel's other rows use the existing
 * channels. No aci, conversation id, hash or key crosses.
 */
export const contactProfileCapabilities = Object.freeze({
  'chats.profile': Object.freeze({ request: Object.freeze({ ref: 'string' }), response: Object.freeze({ schemaVersion: 'number', username: 'string' }) }),
} as const);
export interface ContactProfileContract {
  'chats.profile': { request: { ref: string }; response: { schemaVersion: number; username: string } };
}
