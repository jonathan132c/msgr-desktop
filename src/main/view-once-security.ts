import { viewEdge } from './media-decoder.js';

/**
 * The view-once capabilities' reviewed shapes (MSGR-14.14-DESKTOP), split out of security.ts for its size gate (the
 * nickname-security.ts pattern) and spread into its ONE registry unchanged (security.ts owns validation and dispatch; this file
 * only declares and bounds, and owns the closed copy). A message crosses only as the transcript's opaque 32-hex ref.
 *   - viewOnce.status {messageRef} -> {state, note}: unopened | consumed | refused | protected | transport | decrypt | none;
 *     messageRef '' is the protection-only form (protected | none). It decrypts and decodes nothing, and consumes nothing.
 *   - viewOnce.open {messageRef} -> {state, note, width, height, rgba}: ONE ask of the protected viewer. `ready` carries the
 *     rendition (long edge <= viewEdge) as raw RGBA, standard base64 (painted with putImageData, never a URL); every other state
 *     carries width 0, height 0 and rgba ''. Only `ready` (and `consumed`, the item already spent) follow the consume record.
 * `note` is closed main-process copy (the renderer holds none): a response with any other text is refused by the dispatcher.
 */
/**
 * MSGR-11.287-DESKTOP nit 2: viewOnce.open consumes the item, so it reaches main only over this private route, which the preload sends
 * once, right after the user's own trusted Open / Try again click (voice-record-boundary.ts answers it only for the current, focused
 * workspace window). The generic 'viewOnce.open' IPC handler is not registered.
 */
export const viewOnceOpenRoute = 'view-once:trusted-open';
const s = 'string', n = 'number';
export const viewOnceCapabilities = Object.freeze({
  'viewOnce.status': Object.freeze({ request: Object.freeze({ messageRef: s }), response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
  'viewOnce.open': Object.freeze({ request: Object.freeze({ messageRef: s }), response: Object.freeze({ schemaVersion: n, state: s, note: s, width: n, height: n, rgba: s }) }),
} as const);
export interface ViewOnceContract {
  'viewOnce.status': { request: { messageRef: string }; response: { schemaVersion: number; state: string; note: string } };
  'viewOnce.open': { request: { messageRef: string }; response: { schemaVersion: number; state: string; note: string; width: number; height: number; rgba: string } };
}
export const viewOnceStatusStates = Object.freeze(['unopened', 'consumed', 'refused', 'protected', 'transport', 'decrypt', 'none'] as const);
export const viewOnceOpenStates = Object.freeze(['ready', 'consumed', 'refused', 'protected', 'transport', 'decrypt', 'failed', 'none'] as const);
export type ViewOnceStatusState = (typeof viewOnceStatusStates)[number];
export type ViewOnceOpenState = (typeof viewOnceOpenStates)[number];
export type ViewOnceState = ViewOnceStatusState | ViewOnceOpenState;

/** The copy per state; `refused` has its own three (why protected display was withheld), chosen by the 12.2 deny reason. */
const notes = Object.freeze({ unopened: '', ready: '', consumed: 'This view-once item has already been opened.',
  protected: 'Protected while the window is hidden, the screen is locked or the chat is locked.', transport: "Couldn't download. Try again.",
  decrypt: "Couldn't open attachment", failed: "Couldn't show the item. Open it again to retry.", none: "This item can't be shown." } as const);
export const refusedNotes = Object.freeze({
  unverified: 'This computer cannot confirm that view-once media is protected from screen capture, so it is not shown.',
  unsupported: 'This computer cannot protect view-once media from screen capture, so it is not shown.',
  unprotected: 'Screen capture is not blocked on this computer, so view-once media is not shown.',
} as const);
export function viewOnceNote(state: ViewOnceState, reason = ''): string {
  if (state === 'refused') return refusedNotes[reason === 'unsupported' || reason === 'unprotected' ? reason : 'unverified'];
  return notes[state];
}

const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** Request bounds beyond the field types: a 32-hex ref (status alone also takes '', the protection-only form). */
export const viewOnceRequestOk = (channel: string, payload: Record<string, unknown>): boolean => ref(payload.messageRef) || (channel === 'viewOnce.status' && payload.messageRef === '');
const noteOk = (state: string, note: unknown) => (state === 'refused' ? (Object.values(refusedNotes) as unknown[]).includes(note) : note === (notes as Record<string, string>)[state]);
/** Response bounds: schema 1, a closed state word with its closed copy, and pixels only on `ready`, exactly width x height x 4 bytes. */
export function viewOnceResponseOk(channel: string, value: Record<string, unknown>): boolean {
  if (value.schemaVersion !== 1) return false;
  if (channel === 'viewOnce.status') return (viewOnceStatusStates as readonly unknown[]).includes(value.state) && noteOk(value.state as string, value.note);
  if (!(viewOnceOpenStates as readonly unknown[]).includes(value.state) || !noteOk(value.state as string, value.note)) return false;
  if (value.state !== 'ready') return value.width === 0 && value.height === 0 && value.rgba === '';
  const w = value.width, h = value.height, b64 = value.rgba;
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || (w as number) < 1 || (h as number) < 1 || (w as number) > viewEdge || (h as number) > viewEdge || typeof b64 !== 'string') return false;
  return b64.length === 4 * Math.ceil(((w as number) * (h as number) * 4) / 3) && /^[A-Za-z0-9+/]*={0,2}$/.test(b64);
}
