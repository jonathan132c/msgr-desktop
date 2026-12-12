import { callKinds, callStates, closedNotices, isCallKind, maxCallDevices, maxCallLabel, type CallDevice, type CallState, type CallView } from './call-devices.js';
import { integerBetween, voiceRef } from './voice-record-security.js';

/**
 * The call-device capabilities' reviewed shapes (MSGR-15.14-DESKTOP), split out of security.ts for its size gate and spread into
 * its ONE registry (security.ts owns validation and dispatch; this file declares and bounds). Pure: no import of security.ts.
 *   - calls.devices {revision} -> the view: one state word per kind (unasked | ready | denied | unavailable | protected), the count
 *     of listed devices per kind, the selected row per kind (-1 System default, -2 OFF for a microphone or camera whose chosen
 *     device is gone), main's closed notice and a revision (a long-poll: it waits at most a second for a change).
 *   - calls.device {kind, index} -> {found, ref, label, selected}: one listed device by an opaque per-launch ref.
 *   - calls.allow {kind} -> {state}: the in-context ask (OS consent, then the list); only the user's own click reaches it (the preload's
 *     trusted Choose gesture, then the calls:trusted-allow route, refused unless the workspace window is current and focused).
 *   - calls.choose {kind, ref} -> the view: persists the user's explicit choice ('' = System default).
 * No device ID, group ID, path or key crosses; every answer is re-derived here before it leaves the main process.
 */
const s = 'string', n = 'number', b = 'boolean';
const view = Object.freeze({ schemaVersion: n, microphoneState: s, speakerState: s, cameraState: s, microphones: n, speakers: n, cameras: n,
  microphone: n, speaker: n, camera: n, notice: s, revision: n });
export const callCapabilities = Object.freeze({
  'calls.devices': Object.freeze({ request: Object.freeze({ revision: n }), response: view }),
  'calls.device': Object.freeze({ request: Object.freeze({ kind: s, index: n }), response: Object.freeze({ schemaVersion: n, found: b, ref: s, label: s, selected: b }) }),
  'calls.allow': Object.freeze({ request: Object.freeze({ kind: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'calls.choose': Object.freeze({ request: Object.freeze({ kind: s, ref: s }), response: view }),
} as const);
export interface CallsContract {
  'calls.devices': { request: { revision: number }; response: CallView };
  'calls.device': { request: { kind: string; index: number }; response: CallDevice };
  'calls.allow': { request: { kind: string }; response: { schemaVersion: number; state: CallState } };
  'calls.choose': { request: { kind: string; ref: string }; response: CallView };
}
export function callsRequestOk(channel: string, p: Record<string, unknown>): boolean {
  switch (channel) {
    case 'calls.devices': return integerBetween(p.revision, -1);
    case 'calls.device': return isCallKind(p.kind) && integerBetween(p.index, 0, maxCallDevices - 1);
    case 'calls.allow': return isCallKind(p.kind);
    case 'calls.choose': return isCallKind(p.kind) && (p.ref === '' || voiceRef(p.ref));
    default: return true;
  }
}
const state = (v: unknown) => (callStates as readonly unknown[]).includes(v);
export function callsResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (!Object.hasOwn(callCapabilities, channel)) return true;
  if (v.schemaVersion !== 1) return false;
  if (channel === 'calls.allow') return state(v.state);
  if (channel === 'calls.device') {
    return v.found === true ? voiceRef(v.ref) && typeof v.label === 'string' && v.label.length <= maxCallLabel && !/[\u0000-\u001f\u007f-\u009f]/.test(v.label)
      : v.ref === '' && v.label === '' && v.selected === false;
  }
  if (!state(v.microphoneState) || !state(v.speakerState) || !state(v.cameraState) || !integerBetween(v.revision, 0)
    || typeof v.notice !== 'string' || !closedNotices.has(v.notice)) return false;
  return callKinds.every((kind) => {
    const count = v[`${kind}s`], index = v[kind], listed = v[`${kind}State`] === 'ready';
    return integerBetween(count, 0, maxCallDevices) && (listed || count === 0)
      && integerBetween(index, kind === 'speaker' ? -1 : -2, Number(count) - 1) && (listed || index === -1);
  });
}

/** The listing and acquiring hosts' own bundled files only; every other request is cancelled. */
export function mayCallMediaRequest(url: string, entry: string): boolean {
  return entry.startsWith('file:///') && entry.endsWith('/call-devices-media.html') &&
    [entry, new URL('./call-devices-media.js', entry).href].includes(url);
}
/**
 * The host's permission predicate. `granted` names what the host's current purpose may use: 'audio' and 'video' media types, and
 * 'speaker' (output selection). A media request or check is granted only for its own entrypoint's main frame, only while the
 * purpose is authorized, and only when EVERY requested media type is one of `granted`; an empty or unknown list is refused.
 */
export function callMediaPermission(active: boolean, permission: string, entry: string, url: string | undefined,
  mainFrame: boolean, media: readonly unknown[] | undefined, granted: readonly string[]): boolean {
  if (!active || !mainFrame || url !== entry || !mayCallMediaRequest(entry, entry)) return false;
  if (permission === 'speaker-selection') return granted.includes('speaker');
  return permission === 'media' && !!media && media.length >= 1 && media.length <= 2
    && media.every((type) => (type === 'audio' || type === 'video') && granted.includes(type));
}
