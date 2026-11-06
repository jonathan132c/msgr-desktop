import type { Messages } from './messages.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The reaction capability (MSGR-14.5-DESKTOP), reached only through dispatchCapability():
 *   - messages.react {ref, messageRef, emoji, remove}: this account reacts with `emoji` (exactly one emoji grapheme, at most 64
 *     UTF-8 bytes) to the message the transcript shows under the opaque message ref `messageRef` in the chat listed under the
 *     opaque row ref `ref`, or (remove: true, emoji '' or the emoji shown) clears its reaction. Both refs are re-derived in the
 *     main process (messages.ts react -> reactions.ts sendReaction: the chats listed NOW, so never a pending request; a LIVE
 *     message of that chat in the encrypted history, so never a deleted or disappeared one): an unknown or malformed ref,
 *     another chat's message, a stale target or an emoji that is not one emoji refuses the WHOLE call, nothing written or sent.
 *     `state` is queued / waiting / held (as a send: applied here, the sealed reaction in the outbox, kept offline or while a
 *     changed safety number is unaccepted; `reacted` true), unsupported (a group: the named gap; a blocked peer) or
 *     unavailable (unlinked, store closed).
 * It returns no aci, number, hash, conversation id, message id, reactor or key. Nothing logs.
 */
export function reactionsBoundary(messages: () => Messages): CapabilityHandlersFor<'messages.react'> {
  return Object.freeze({
    'messages.react': async ({ ref, messageRef, emoji, remove }: { ref: string; messageRef: string; emoji: string; remove: boolean }) => {
      const result = await messages().react(ref, messageRef, emoji, remove);
      return { schemaVersion: 1, reacted: result.state === 'queued' || result.state === 'waiting' || result.state === 'held', state: result.state };
    },
  });
}
