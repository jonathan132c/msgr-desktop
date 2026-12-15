import { timeLabel } from './chats-boundary.js';
import type { Pins } from './pins.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The pin capabilities (MSGR-14.8-DESKTOP), reached only through dispatchCapability():
 *   - messages.pin {ref, messageRef, on, replace}: this account pins (on true) or unpins the message the transcript shows
 *     under the opaque message ref `messageRef` in the chat listed under the opaque row ref `ref`. Both refs are re-derived in
 *     the main process (pins.ts: the chats listed NOW, so never a pending request; a LIVE message of that chat in the
 *     encrypted history, so never a deleted or disappeared one): an unknown or malformed ref or another chat's message refuses
 *     the WHOLE call, nothing written or sent. With maxPins (3) pinned already, a pin answers `limit` and changes nothing
 *     unless `replace` (sent only after the user's explicit confirm), which first unpins the oldest-pinned message EXPLICITLY.
 *     `state` is queued / waiting / held (applied here, synced to this account's devices, the sealed pin in the outbox; kept
 *     offline or while a changed safety number is unaccepted; `applied` true), limit, unsupported (a group: the named gap; a
 *     blocked peer) or unavailable (unlinked, store closed).
 *   - messages.pins {ref, index}: the pinned banner of the listed chat `ref`: `count` (at most 3) of its live pinned messages,
 *     newest-pinned first, a `revision` that moves only when they change, and the one at `index` (found false outside):
 *     its opaque message ref (for messages.open's navigation), its text and its time label. Read only: nothing is written.
 * It returns no aci, number, hash, conversation id, message id or key. Nothing logs.
 */
const missing = { found: false, messageRef: '', text: '', timeLabel: '' } as const;
/** `locked` (MSGR-33.11-DESKTOP): a LOCKED chat's pinned banner is empty (no count, text or ref) and a pin there is `unavailable`. */
export function pinsBoundary(pins: () => Pins, now: () => number, locked: (ref: string) => boolean = () => false): CapabilityHandlersFor<'messages.pin' | 'messages.pins'> {
  return Object.freeze({
    'messages.pin': async ({ ref, messageRef, on, replace }: { ref: string; messageRef: string; on: boolean; replace: boolean }) => {
      if (locked(ref)) return { schemaVersion: 1, applied: false, state: 'unavailable' };
      const { state } = await pins().pin(ref, messageRef, on, replace);
      return { schemaVersion: 1, applied: state === 'queued' || state === 'waiting' || state === 'held', state };
    },
    'messages.pins': ({ ref, index }: { ref: string; index: number }) => {
      if (!Number.isInteger(index) || index < 0) throw new Error('pins refused');
      if (locked(ref)) return { schemaVersion: 1, count: 0, revision: '0', ...missing };
      const { items, revision } = pins().view(ref), m = items[index];
      return { schemaVersion: 1, count: items.length, revision, ...(m ? { found: true, messageRef: m.messageRef, text: m.text, timeLabel: timeLabel(m.at, now()) } : missing) };
    },
  });
}
