import type { CapabilityHandlersFor } from './security.js';
import type { Typing } from './typing.js';

/**
 * The typing-indicator capabilities (MSGR-14.3-DESKTOP), reached only through dispatchCapability():
 *   - typing.set {ref, active}: the composer of the chat listed under the opaque row ref `ref` changed (`active` true) or was
 *     emptied, sent or left (false). typing.ts decides whether a signal leaves (the synced Typing indicators switch, online,
 *     a listed unblocked direct chat, the phone's 10 s / 5 s rhythm); `signalled` says whether one was queued. An unknown
 *     or malformed ref refuses the whole call.
 *   - typing.status {ref}: whether someone is typing in that chat now and the one phrase to show and announce
 *     ("<Name> is typing", '' when not); a ref no chat is listed under answers inactive.
 * Neither returns or accepts an aci, number, hash, conversation id or key, nor anything the user typed.
 */
export function typingBoundary(typing: () => Typing): CapabilityHandlersFor<'typing.set' | 'typing.status'> {
  return Object.freeze({
    'typing.set': async ({ ref, active }: { ref: string; active: boolean }) => ({ schemaVersion: 1, signalled: await typing().local(ref, active) }),
    'typing.status': ({ ref }: { ref: string }) => { const s = typing().status(ref); return { schemaVersion: 1, active: s.active, phrase: s.phrase }; },
  });
}
