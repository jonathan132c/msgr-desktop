import type { Messages } from './messages.js';
import type { Receipts } from './receipts.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The compose capabilities (MSGR-14.1-DESKTOP), reached only through dispatchCapability():
 *   - messages.send {ref, text}: sends `text` to the chat the chat list lists under the opaque row ref `ref` (re-derived in the
 *     main process, messages.ts); an unknown or malformed ref, or an empty or oversized text, refuses the whole call. `state`
 *     is queued (sealed into the encrypted outbox), waiting (kept until the relay is reachable), unsupported (a group this
 *     account is not an active member of, or a blocked one), held (MSGR-15.2-DESKTOP: written and kept, sealed only once the changed
 *     safety number of a previously verified peer is accepted) or unavailable (unlinked, store closed); `messageRef` is the opaque ref messages.list shows it under ('' when
 *     nothing was written); MSGR-14.4-DESKTOP `quoteRef`: '' sends no quote, else the opaque message ref (messages.list) of a
 *     LIVE message of the same chat, re-derived from the encrypted history (search.ts quotable, quotes.ts quoteOf): an unknown,
 *     foreign-chat, deleted or disappeared one refuses the whole call before anything is written or sent;
 *   - drafts.get {ref}: the chat's saved draft (`found` false for a ref no chat is listed under);
 *   - drafts.set {ref, text}: saves ('' clears) the chat's draft in the encrypted store and syncs it to this account's other
 *     computers; refused whole on an unknown ref or an oversized text; `saved` false when unlinked or the store is closed.
 *   - messages.read {chatRef} (MSGR-14.2-DESKTOP): the user read the ACTIVE chat (the renderer asks only for the visible,
 *     selected chat); the ref is re-derived against the chats listed now (receipts.ts markRead) and an unknown or malformed
 *     one refuses the whole call. Its unread incoming messages are recorded read (one own-device readSync) and, only with read
 *     receipts on in an accepted, unblocked direct chat, the peer gets ONE sealed read receipt; `done` false when unlinked.
 *   - messages.edit {ref, messageRef, text} (MSGR-14.6-DESKTOP): replaces the text of THIS account's message `messageRef` (the
 *     opaque ref messages.list shows) in the chat listed under `ref`. Both refs are re-derived in the main process from the
 *     chat list and the encrypted history (messages.ts edit, message-edit.ts): an unknown or malformed ref, another sender's
 *     message, an empty or oversized text refuses the whole call. `state` is queued / waiting (as a send), expired (an own
 *     message at/after 24 h: nothing written or sent), unsupported (a group, a blocked peer) or unavailable; `edited` is
 *     true for queued / waiting.
 * None returns or accepts an aci, number, hash, conversation id, message id or key; the text is the user's own.
 */
export function messagesBoundary(messages: () => Messages, receipts: () => Pick<Receipts, 'markRead'> | null = () => null)
  : CapabilityHandlersFor<'messages.send' | 'messages.edit' | 'drafts.get' | 'drafts.set' | 'messages.read'> {
  return Object.freeze({
    'messages.send': async ({ ref, text, quoteRef }: { ref: string; text: string; quoteRef: string }) => {
      const result = await messages().send(ref, text, quoteRef);
      // MSGR-15.2-DESKTOP `held`: taken (written, retained) but not sealed until the changed safety number is accepted.
      return { schemaVersion: 1, sent: result.state === 'queued' || result.state === 'waiting' || result.state === 'held', state: result.state, messageRef: result.messageRef };
    },
    'messages.edit': async ({ ref, messageRef, text }: { ref: string; messageRef: string; text: string }) => {
      const result = await messages().edit(ref, messageRef, text);
      return { schemaVersion: 1, edited: result.state === 'queued' || result.state === 'waiting' || result.state === 'held', state: result.state };
    },
    'drafts.get': ({ ref }: { ref: string }) => {
      const text = messages().draft(ref);
      return { schemaVersion: 1, found: text !== null, text: text ?? '' };
    },
    'drafts.set': async ({ ref, text }: { ref: string; text: string }) => ({ schemaVersion: 1, saved: await messages().saveDraft(ref, text) }),
    'messages.read': async ({ chatRef }: { chatRef: string }) => {
      const r = receipts();
      if (!r) throw new Error('read refused');
      return { schemaVersion: 1, done: await r.markRead(chatRef) };
    },
  });
}
