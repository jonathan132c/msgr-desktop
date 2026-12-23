import { callEndReasons, callStates, cameraStates } from './call.js';
import { callWindowWords } from './call-window.js';

/**
 * MSGR-15.9-DESKTOP: the call channels' reviewed shapes and bounds, split out of security.ts for its size gate and spread into its
 * ONE registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds), plus the private media
 * host's request / permission predicates (call-media-electron.ts). Pure apart from the call.ts constants: no import of
 * security.ts, so no runtime cycle. A chat crosses only as the chat list's opaque 32-hex row ref (call.place); answers are state
 * words, flags and the call.peer view (the profiles.view shape: the MSGR-15.18-DESKTOP display name and the decrypted picture's
 * bounded RGBA, validated by profile-security.ts's boundedProfileView): no aci, call id, SDP, ICE candidate, TURN credential or key.
 */
const s = 'string', n = 'number', b = 'boolean';
/*
 * MSGR-15.10-DESKTOP widens call.status IN PLACE with video:b, camera:s (a closed word), remoteVideo:b and cameraRef:s ('' or the
 * opaque 32-hex camera ref shown checked), and call.place with video:b; it adds call.camera {on} / call.switchCamera {ref} (both open
 * the camera, so IPC reaches them only as call:trusted-camera / call:trusted-switch-camera) and call.videoArea {x, y, width, height}
 * (the rectangle of the workspace the video shows in; no capture, so an ordinary channel). No device ID, label or frame crosses.
 */
/*
 * MSGR-15.11-DESKTOP widens call.status IN PLACE with the REQUIRED closed word `window` (none | shown | minimized: whether the call has its own
 * OS window and whether it is minimized), and appends call.window {action: show | chat} -> {done, window} after call.videoArea. `show` is the main
 * window banner's Return to call, `chat` the call window's Back to chat; neither ends anything. No wire document, ref or handle crosses.
 */
/*
 * MSGR-16.3-DESKTOP widens call.status IN PLACE with the REQUIRED boolean `withheld` (the call window holds the peer's required video back: the
 * platform flag is not protection until the MSGR-12.2 decision allows) and `withheldNote`, the closed main-process copy ('' exactly when not withheld).
 * Voice goes on; only the video view is withheld.
 */
export const withheldNoteText = 'Video is hidden because this computer can\'t confirm screenshot blocking.';
/*
 * MSGR-15.12-DESKTOP widens call.status IN PLACE with the REQUIRED closed word `share` (off | on | denied | unavailable | gone | locked | withheld) and
 * `shareLabel` (the chosen source's bounded label, non-empty exactly while share is `on`), and appends call.shareList / call.shareSource / call.share /
 * call.shareStop after call.window. call.shareList and call.share open screen capture (or its OS consent), so IPC reaches them only as
 * call:trusted-share-list / call:trusted-share; no source id, window handle, thumbnail or frame ever crosses, only per-listing opaque 32-hex refs.
 */
const callView = Object.freeze({ schemaVersion: n, state: s, reason: s, incoming: b, muted: b, ringback: b, revision: n, video: b, camera: s, remoteVideo: b, cameraRef: s, window: s,
  withheld: b, withheldNote: s, share: s, shareLabel: s });
export const callCapabilities = Object.freeze({
  'call.status': Object.freeze({ request: Object.freeze({}), response: callView }),
  'call.place': Object.freeze({ request: Object.freeze({ ref: s, video: b }), response: Object.freeze({ schemaVersion: n, placed: b, state: s }) }),
  'call.accept': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, accepted: b, state: s }) }),
  'call.end': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, done: b, state: s }) }),
  'call.mute': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b, muted: b }) }),
  'call.peer': Object.freeze({ request: Object.freeze({}),
    response: Object.freeze({ schemaVersion: n, state: s, width: n, height: n, rgba: s, found: b, name: s, about: s, members: n, sharedName: s, username: s, allowsShots: b, revision: n }) }),
  // MSGR-15.10-DESKTOP: appended AFTER the six MSGR-15.9 channels, which stay one contiguous run.
  'call.camera': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b, camera: s }) }),
  'call.switchCamera': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, done: b, camera: s }) }),
  'call.videoArea': Object.freeze({ request: Object.freeze({ x: n, y: n, width: n, height: n }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  // MSGR-15.11-DESKTOP: appended AFTER call.videoArea.
  'call.window': Object.freeze({ request: Object.freeze({ action: s }), response: Object.freeze({ schemaVersion: n, done: b, window: s }) }),
  // MSGR-15.12-DESKTOP: appended AFTER call.window.
  'call.shareList': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s, count: n, revision: n }) }),
  'call.shareSource': Object.freeze({ request: Object.freeze({ index: n }), response: Object.freeze({ schemaVersion: n, found: b, ref: s, kind: s, label: s }) }),
  'call.share': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, done: b, share: s }) }),
  'call.shareStop': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, done: b, share: s }) }),
} as const);
/** MSGR-15.12-DESKTOP: the closed words. `share` is the call's own state; a listing answers shareListStates; a source row is a display or a window. */
export const shareStates = Object.freeze(['off', 'on', 'denied', 'unavailable', 'gone', 'locked', 'withheld'] as const);
export const shareListStates = Object.freeze(['ready', 'denied', 'unavailable', 'locked', 'withheld'] as const);
export const shareKinds = Object.freeze(['display', 'window'] as const);
/** At most this many sources are listed, each label at most maxShareLabel characters (control characters stripped in main). */
export const maxShareSources = 32, maxShareLabel = 96;
type CallStatusView = { schemaVersion: number; state: string; reason: string; incoming: boolean; muted: boolean; ringback: boolean; revision: number;
  video: boolean; camera: string; remoteVideo: boolean; cameraRef: string; window: string; withheld: boolean; withheldNote: string; share: string; shareLabel: string };
export type CallPeerView = { schemaVersion: number; state: string; width: number; height: number; rgba: string; found: boolean; name: string; about: string;
  members: number; sharedName: string; username: string; allowsShots: boolean; revision: number };
export interface CallContract {
  'call.status': { request: Record<string, never>; response: CallStatusView };
  'call.place': { request: { ref: string; video: boolean }; response: { schemaVersion: number; placed: boolean; state: string } };
  'call.camera': { request: { on: boolean }; response: { schemaVersion: number; done: boolean; camera: string } };
  'call.switchCamera': { request: { ref: string }; response: { schemaVersion: number; done: boolean; camera: string } };
  'call.videoArea': { request: { x: number; y: number; width: number; height: number }; response: { schemaVersion: number; done: boolean } };
  'call.window': { request: { action: string }; response: { schemaVersion: number; done: boolean; window: string } };
  'call.shareList': { request: Record<string, never>; response: { schemaVersion: number; state: string; count: number; revision: number } };
  'call.shareSource': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; kind: string; label: string } };
  'call.share': { request: { ref: string }; response: { schemaVersion: number; done: boolean; share: string } };
  'call.shareStop': { request: Record<string, never>; response: { schemaVersion: number; done: boolean; share: string } };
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
export const trustedCallRoutes: Readonly<Record<string, string>> = Object.freeze({ 'call.place': 'call:trusted-place', 'call.accept': 'call:trusted-accept',
  'call.camera': 'call:trusted-camera', 'call.switchCamera': 'call:trusted-switch-camera',
  'call.shareList': 'call:trusted-share-list', 'call.share': 'call:trusted-share' }); // MSGR-15.12-DESKTOP: both open screen capture (or its OS consent)
export const trustedCallOnly = (channel: unknown): channel is string => typeof channel === 'string' && Object.hasOwn(trustedCallRoutes, channel);
/**
 * MSGR-15.11-DESKTOP: the ONLY channels the call window's own sender may reach (a closed allowlist; voice-record-boundary.ts
 * bindWorkspaceCapabilities refuses every other channel from it, and call.place / call.accept are deliberately absent: a call is placed
 * and answered from the workspace window's trusted press only). call.camera / call.switchCamera / calls.allow stay trusted routes: the
 * call window's preload sends them from ITS trusted listeners, and only while that window is the current, focused one (calls.allow:
 * the camera only, the one consent a call needs).
 */
export const callWindowChannels: readonly string[] = Object.freeze(['call.status', 'call.peer', 'call.end', 'call.mute', 'call.videoArea', 'call.window',
  'call.camera', 'call.switchCamera', 'calls.devices', 'calls.device', 'calls.allow', 'lock.status', 'lock.unlock', 'lock.now',
  'call.shareList', 'call.shareSource', 'call.share', 'call.shareStop']); // MSGR-15.12-DESKTOP: screen sharing (shareList / share only as trusted routes). MSGR-16.2-DESKTOP: the call window reads the lock and may ask to unlock; never lock.set
export const mayCallWindowSender = (channel: unknown): boolean => typeof channel === 'string' && callWindowChannels.includes(channel);
const windowWord = (v: unknown) => (callWindowWords as readonly unknown[]).includes(v);
const shareWord = (v: unknown) => (shareStates as readonly unknown[]).includes(v);
/** A source label: at most maxShareLabel characters, no control characters; non-empty when `required` (while sharing) or for a listed source. */
// eslint-disable-next-line no-control-regex
const shareLabel = (v: unknown, required: boolean) => typeof v === 'string' && v.length <= maxShareLabel && !/[\u0000-\u001f\u007f-\u009f]/.test(v) && (!required || v.length > 0);
const rowRef = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const word = (v: unknown) => (callStates as readonly unknown[]).includes(v);
/** The largest rectangle edge or offset the workspace may report (a window is never wider; a bound, not a layout). */
export const maxVideoEdge = 16_384;
const edge = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= maxVideoEdge;
/** Request bounds beyond the field types (an IPC bound only; call.ts re-derives the ref against the listed chats / cameras). */
export function callRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (channel === 'call.place') return rowRef(payload.ref);
  if (channel === 'call.switchCamera') return rowRef(payload.ref);
  if (channel === 'call.videoArea') return edge(payload.x) && edge(payload.y) && edge(payload.width) && edge(payload.height);
  if (channel === 'call.window') return payload.action === 'show' || payload.action === 'chat';
  if (channel === 'call.shareSource') return Number.isSafeInteger(payload.index) && Number(payload.index) >= 0 && Number(payload.index) < maxShareSources;
  if (channel === 'call.share') return rowRef(payload.ref);
  return true;
}
/** Response bounds: schema version 1, a closed state word, a reason exactly when ended; MSGR-15.17-DESKTOP: `ringback` a boolean that is
 * true only while an outgoing call is `calling` (any other state or an incoming call claiming it is refused whole).
 * call.peer is bounded by profile-security.ts. */
export function callResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1 || channel === 'call.peer') return value.schemaVersion === 1;
  if (channel === 'call.mute' || channel === 'call.videoArea') return true;
  if (channel === 'call.window') return windowWord(value.window);
  if (channel === 'call.camera' || channel === 'call.switchCamera') return (cameraStates as readonly unknown[]).includes(value.camera);
  if (channel === 'call.share' || channel === 'call.shareStop') return shareWord(value.share);
  if (channel === 'call.shareList') return (shareListStates as readonly unknown[]).includes(value.state) && Number.isSafeInteger(value.count) && Number(value.count) >= 0
    && Number(value.count) <= maxShareSources && (value.count === 0 || value.state === 'ready') && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0;
  if (channel === 'call.shareSource') return value.found === false ? value.ref === '' && value.kind === '' && value.label === ''
    : rowRef(value.ref) && (shareKinds as readonly unknown[]).includes(value.kind) && shareLabel(value.label, true);
  if (!word(value.state)) return false;
  if (channel !== 'call.status') return true;
  // MSGR-15.11-DESKTOP: `window` is re-derived here, never trusted: a closed word, and no window while the call is idle / unlinked.
  return Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
    && windowWord(value.window) && (value.window === 'none' || (value.state !== 'idle' && value.state !== 'unlinked'))
    // MSGR-16.3-DESKTOP: re-derived here, never trusted: a boolean, only with a window, and the note is the closed copy exactly when withheld.
    // MSGR-11.289-DESKTOP: and only in a video call (the note says "Video is hidden"; a voice call has none).
    && typeof value.withheld === 'boolean' && (value.withheld === false || (value.window !== 'none' && value.video === true)) && value.withheldNote === (value.withheld ? withheldNoteText : '')
    && typeof value.ringback === 'boolean' && (value.ringback === false || (value.state === 'calling' && value.incoming === false))
    && (value.state === 'ended' ? (callEndReasons as readonly unknown[]).includes(value.reason) : value.reason === '')
    && (cameraStates as readonly unknown[]).includes(value.camera) && (value.cameraRef === '' || rowRef(value.cameraRef))
    && (value.camera === 'on' || value.cameraRef === '') && (value.video === true || (value.camera === 'off' && value.remoteVideo === false))
    // MSGR-15.12-DESKTOP: `share` is re-derived like `window`: a closed word, `on` only in a video call that is in media, and its label exactly then.
    && shareWord(value.share) && (value.share !== 'on' || (value.video === true && (value.state === 'connecting' || value.state === 'in-call' || value.state === 'signaling-reconnecting')))
    && (value.share === 'on' ? shareLabel(value.shareLabel, true) : value.shareLabel === '');
}

/** The private media host loads ONLY its own bundled entrypoint, script and the two theme files (no other file, no network URL). */
export function mayCallMediaRequest(url: string, entry: string): boolean {
  return entry.startsWith('file:///') && entry.endsWith('/call-media.html')
    && [entry, ...['./call-media.js', './tokens.css', './call.css'].map((file) => new URL(file, entry).href)].includes(url);
}
/**
 * The media host's permission (a request or a check), from its own main frame while its call is authorized, and only for `granted`
 * (MSGR-15.10-DESKTOP, the call-devices-security.ts form): 'audio' always for an authorized host (the default), 'video' only while
 * THIS call's camera consent was given, and 'speaker-selection' only with a chosen speaker. ONE media type per request: the host
 * opens the microphone and the camera in separate requests, so a combined audio+video request, a foreign frame and every other
 * permission stay refused.
 */
export function callMediaPermission(active: boolean, permission: string, entry: string, url: string | undefined, mainFrame: boolean,
  media: readonly unknown[] | undefined, granted: readonly string[] = ['audio']): boolean {
  if (!active || !mainFrame || url !== entry || !mayCallMediaRequest(entry, entry)) return false;
  if (permission === 'speaker-selection') return granted.includes('speaker');
  // MSGR-15.12-DESKTOP: a display capture only while THIS host holds the `display` grant (one chosen source, set by call-media-electron.ts share()).
  if (permission === 'display-capture') return granted.includes('display');
  return permission === 'media' && media?.length === 1 && (media[0] === 'audio' || media[0] === 'video') && granted.includes(media[0]);
}
