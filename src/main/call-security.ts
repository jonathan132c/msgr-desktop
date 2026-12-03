/**
 * The call capabilities' reviewed shapes (MSGR-15.9-DESKTOP), split out of security.ts for its size gate and spread into its ONE
 * registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of
 * security.ts, so no runtime cycle. A call crosses only as the chat list's opaque row ref, state / reason words, a revision, the
 * call peer in the profiles.view shape and the relay-only media bridge (docs/adr/0004): no aci, protocol key or message.
 */
import { voiceRef } from './voice-record-security.js';
import { boundedProfileView, profileView, type ProfileView } from './profile-security.js';
const s = 'string', n = 'number', b = 'boolean';
const callView = Object.freeze({ schemaVersion: n, state: s, reason: s, revision: n });
export const callCapabilities = Object.freeze({
  'call.status': Object.freeze({ request: Object.freeze({}), response: callView }),
  'call.place': Object.freeze({ request: Object.freeze({ ref: s }), response: callView }),
  'call.accept': Object.freeze({ request: Object.freeze({}), response: callView }),
  'call.end': Object.freeze({ request: Object.freeze({}), response: callView }),
  'call.peer': Object.freeze({ request: Object.freeze({}), response: profileView }),
  'call.mediaTask': Object.freeze({ request: Object.freeze({}),
    response: Object.freeze({ schemaVersion: n, seq: n, task: s, sdp: s, candidates: s, relay: s }) }),
  'call.mediaReport': Object.freeze({ request: Object.freeze({ seq: n, task: s, sdp: s, candidates: s, state: s }),
    response: Object.freeze({ schemaVersion: n, accepted: b }) }),
} as const);
type CallView = { schemaVersion: number; state: string; reason: string; revision: number };
export interface CallContract {
  'call.status': { request: Record<string, never>; response: CallView };
  'call.place': { request: { ref: string }; response: CallView };
  'call.accept': { request: Record<string, never>; response: CallView };
  'call.end': { request: Record<string, never>; response: CallView };
  'call.peer': { request: Record<string, never>; response: ProfileView };
  'call.mediaTask': { request: Record<string, never>; response: { schemaVersion: number; seq: number; task: string; sdp: string; candidates: string; relay: string } };
  'call.mediaReport': { request: { seq: number; task: string; sdp: string; candidates: string; state: string }; response: { schemaVersion: number; accepted: boolean } };
}
/** Request bounds beyond the field types: call.place names an opaque row ref (call.ts re-derives it against the listed chats). */
export function callRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  return channel !== 'call.place' || voiceRef(payload.ref);
}
/** Response bounds: call.peer is the bounded profiles.view shape with no about text and no member count. */
export function callResponseOk(channel: string, value: Record<string, unknown>): boolean {
  return channel !== 'call.peer' || (boundedProfileView(value) && value.about === '' && value.members === 0);
}
