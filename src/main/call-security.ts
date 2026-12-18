import { callEndReasons, callStates } from './call.js';

/**
 * MSGR-15.9-DESKTOP: the call channels' reviewed shapes and bounds, split out of security.ts for its size gate and spread into its
 * ONE registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds), plus the private media
 * host's request / permission predicates (call-media-electron.ts). Pure apart from the call.ts constants: no import of
 * security.ts, so no runtime cycle. A chat crosses only as the chat list's opaque 32-hex row ref (call.place); answers are state
 * words, flags and the call.peer view (the profiles.view shape: the MSGR-15.18-DESKTOP display name and the decrypted picture's
 * bounded RGBA, validated by profile-security.ts's boundedProfileView): no aci, call id, SDP, ICE candidate, TURN credential or key.
 */
const s = 'string', n = 'number', b = 'boolean';
const callView = Object.freeze({ schemaVersion: n, state: s, reason: s, incoming: b, muted: b, ringback: b, revision: n });
export const callCapabilities = Object.freeze({
  'call.status': Object.freeze({ request: Object.freeze({}), response: callView }),
  'call.place': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, placed: b, state: s }) }),
  'call.accept': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, accepted: b, state: s }) }),
  'call.end': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, done: b, state: s }) }),
  'call.mute': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b, muted: b }) }),
  'call.peer': Object.freeze({ request: Object.freeze({}),
    response: Object.freeze({ schemaVersion: n, state: s, width: n, height: n, rgba: s, found: b, name: s, about: s, members: n, sharedName: s, username: s, allowsShots: b, revision: n }) }),
} as const);
type CallStatusView = { schemaVersion: number; state: string; reason: string; incoming: boolean; muted: boolean; ringback: boolean; revision: number };
export type CallPeerView = { schemaVersion: number; state: string; width: number; height: number; rgba: string; found: boolean; name: string; about: string;
  members: number; sharedName: string; username: string; allowsShots: boolean; revision: number };
export interface CallContract {
  'call.status': { request: Record<string, never>; response: CallStatusView };
  'call.place': { request: { ref: string }; response: { schemaVersion: number; placed: boolean; state: string } };
  'call.accept': { request: Record<string, never>; response: { schemaVersion: number; accepted: boolean; state: string } };
  'call.end': { request: Record<string, never>; response: { schemaVersion: number; done: boolean; state: string } };
  'call.mute': { request: { on: boolean }; response: { schemaVersion: number; done: boolean; muted: boolean } };
  'call.peer': { request: Record<string, never>; response: CallPeerView };
}
/**
 * call.place / call.accept open the microphone and stream it to the peer, so (as MSGR-14.13's voice.recordStart) window.msgr.invoke
 * refuses them and IPC reaches them ONLY through these routes, called by the preload's own trusted-gesture listeners on #call-place /
 * #call-accept; voice-record-boundary.ts bindWorkspaceCapabilities sets dispatchCapability's trustedCall for them alone, from the
 * focused workspace window's main frame, and security.ts refuses either channel without it.
 */
export const trustedCallRoutes: Readonly<Record<string, string>> = Object.freeze({ 'call.place': 'call:trusted-place', 'call.accept': 'call:trusted-accept' });
export const trustedCallOnly = (channel: unknown): channel is string => typeof channel === 'string' && Object.hasOwn(trustedCallRoutes, channel);
const rowRef = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const word = (v: unknown) => (callStates as readonly unknown[]).includes(v);
/** Request bounds beyond the field types (an IPC bound only; call.ts re-derives the ref against the listed chats). */
export function callRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  return channel !== 'call.place' || rowRef(payload.ref);
}
/** Response bounds: schema version 1, a closed state word, a reason exactly when ended; MSGR-15.17-DESKTOP: `ringback` a boolean that is
 * true only while an outgoing call is `calling` (any other state or an incoming call claiming it is refused whole).
 * call.peer is bounded by profile-security.ts. */
export function callResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1 || channel === 'call.peer') return value.schemaVersion === 1;
  if (channel === 'call.mute') return true;
  if (!word(value.state)) return false;
  if (channel !== 'call.status') return true;
  return Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
    && typeof value.ringback === 'boolean' && (value.ringback === false || (value.state === 'calling' && value.incoming === false))
    && (value.state === 'ended' ? (callEndReasons as readonly unknown[]).includes(value.reason) : value.reason === '');
}

/** The private media host loads ONLY its own bundled entrypoint and script (no other file, no network URL). */
export function mayCallMediaRequest(url: string, entry: string): boolean {
  return entry.startsWith('file:///') && entry.endsWith('/call-media.html') && [entry, new URL('./call-media.js', entry).href].includes(url);
}
/** Only an audio-only media request from the host's own main frame, while its call is authorized. */
export function callMediaPermission(active: boolean, permission: string, entry: string, url: string | undefined, mainFrame: boolean,
  media: readonly unknown[] | undefined): boolean {
  return active && permission === 'media' && mainFrame && url === entry && mayCallMediaRequest(entry, entry) && media?.length === 1 && media[0] === 'audio';
}
