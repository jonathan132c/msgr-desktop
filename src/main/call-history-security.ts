import { callOutcomes } from './call.js';

/** call-history.ts maxCallHistory (kept equal by test/call-history-contract.test.mjs; not imported, so this file never pulls the chat / search graph into security.ts). */
const maxCallHistory = 500;

/**
 * The call history capabilities' reviewed shapes (MSGR-15.15-DESKTOP), split out of security.ts for its size gate and spread into its
 * ONE registry (security.ts owns validation and dispatch; this file declares and bounds). The only runtime import is the closed outcome
 * words and the row cap; it never imports security.ts.
 *   - callHistory.status {} -> {state ready | unavailable, count, revision}: the rows listed now (a long-poll-free snapshot the renderer paints);
 *     `unavailable` (unlinked, store closed, off-schema record) carries count 0 and revision 0.
 *   - callHistory.row {index} -> {found, chatRef, messageRef, title, label, timeLabel, outcome, direction, video}: one row of the last
 *     callHistory.status snapshot. chatRef is the chat list's opaque row ref; messageRef is a missed call's system row (else ''); no aci, callId,
 *     conversation id, SDP or key crosses, and a found:false row is wholly empty.
 */
const s = 'string', n = 'number', b = 'boolean';
export const callHistoryCapabilities = Object.freeze({
  'callHistory.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, state: s, count: n, revision: n }) }),
  'callHistory.row': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, chatRef: s, messageRef: s, title: s, label: s, timeLabel: s, outcome: s, direction: s, video: b }) }),
} as const);
export interface CallHistoryContract {
  'callHistory.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; count: number; revision: number } };
  'callHistory.row': { request: { index: number }; response: { schemaVersion: number; found: boolean; chatRef: string; messageRef: string; title: string; label: string;
    timeLabel: string; outcome: string; direction: string; video: boolean } };
}
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const bounded = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
export function callHistoryRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  return channel !== 'callHistory.row' || int(payload.index, 0, maxCallHistory - 1);
}
export function callHistoryResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (!Object.hasOwn(callHistoryCapabilities, channel)) return true;
  if (v.schemaVersion !== 1) return false;
  if (channel === 'callHistory.status') {
    return (v.state === 'ready' || v.state === 'unavailable') && int(v.count, 0, maxCallHistory) && int(v.revision, 0, 0xffffffff) && (v.state === 'ready' || (v.count === 0 && v.revision === 0));
  }
  if (v.found !== true) {
    return v.found === false && v.chatRef === '' && v.messageRef === '' && v.title === '' && v.label === '' && v.timeLabel === '' && v.outcome === '' && v.direction === '' && v.video === false;
  }
  return ref(v.chatRef) && (v.messageRef === '' || ref(v.messageRef)) && bounded(v.title, 4096) && typeof v.title === 'string' && bounded(v.label, 128) && v.label !== ''
    && bounded(v.timeLabel, 128) && (callOutcomes as readonly unknown[]).includes(v.outcome) && (v.direction === 'incoming' || v.direction === 'outgoing')
    && typeof v.video === 'boolean' && (v.messageRef === '' || v.outcome === 'missed');
}
