import type { Messages } from './messages.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The compose capabilities (MSGR-14.1-DESKTOP), reached only through dispatchCapability():
 *   - messages.send {ref, text}: sends `text` to the chat the chat list lists under the opaque row ref `ref` (re-derived in the
 *     main process, messages.ts); an unknown or malformed ref, or an empty or oversized text, refuses the whole call. `state`
 *     is queued (sealed into the encrypted outbox), waiting (kept until the relay is reachable), unsupported (a group this
 *     account is not an active member of, or a blocked one) or unavailable (unlinked, store closed); `messageRef` is the opaque ref messages.list shows it under ('' when
 *     nothing was written);
 *   - drafts.get {ref}: the chat's saved draft (`found` false for a ref no chat is listed under);
 *   - drafts.set {ref, text}: saves ('' clears) the chat's draft in the encrypted store and syncs it to this account's other
 *     computers; refused whole on an unknown ref or an oversized text; `saved` false when unlinked or the store is closed.
 * None returns or accepts an aci, number, hash, conversation id, message id or key; the text is the user's own.
 */
export function messagesBoundary(messages: () => Messages): CapabilityHandlersFor<'messages.send' | 'drafts.get' | 'drafts.set'> {
  return Object.freeze({
    'messages.send': async ({ ref, text }: { ref: string; text: string }) => {
      const result = await messages().send(ref, text);
      return { schemaVersion: 1, sent: result.state === 'queued' || result.state === 'waiting', state: result.state, messageRef: result.messageRef };
    },
    'drafts.get': ({ ref }: { ref: string }) => {
      const text = messages().draft(ref);
      return { schemaVersion: 1, found: text !== null, text: text ?? '' };
    },
    'drafts.set': async ({ ref, text }: { ref: string; text: string }) => ({ schemaVersion: 1, saved: await messages().saveDraft(ref, text) }),
  });
}
