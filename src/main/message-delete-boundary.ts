import type { MessageDeletes } from './message-delete.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The Delete for me capability (MSGR-14.7-DESKTOP), reached only through dispatchCapability():
 *   - messages.delete {ref, messageRef}: deletes, for this account, the live message the transcript shows under the opaque
 *     `messageRef` in the chat the chat list lists under the opaque row ref `ref`. Both are re-derived in the main process
 *     (chats.ts members(), search.ts transcript(); message-delete.ts): a malformed or unknown ref, a message of another chat or
 *     one already deleted or disappeared refuses the WHOLE call (the dispatcher answers `capability refused`, payload-free).
 *     `state` is deleted (removed here and synced to this account's other devices as ONE sealed deleteSync, retained offline),
 *     unavailable (unlinked, store closed, the account state unreadable: nothing removed) or unsupported (a message whose id
 *     this account's deleteSync cannot name); `deleted` is true only for deleted. Nothing is sent to the peer, who keeps the
 *     message.
 * No aci, message id, conversation id, timestamp or key crosses either way.
 */
export function messageDeleteBoundary(deletes: () => MessageDeletes): CapabilityHandlersFor<'messages.delete'> {
  return Object.freeze({
    'messages.delete': async ({ ref, messageRef }: { ref: string; messageRef: string }) => {
      const result = await deletes().deleteForMe(ref, messageRef);
      return { schemaVersion: 1, deleted: result.state === 'deleted', state: result.state };
    },
  });
}
