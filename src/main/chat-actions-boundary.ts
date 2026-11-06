import type { ChatActions } from './chat-actions.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The chat row's conversation-action capabilities (MSGR-13.7-DESKTOP), reached only through dispatchCapability(). A chat crosses
 * ONLY as the chat list's opaque 32-hex row ref; no aci, groupId, conversation id, message id or key is accepted or returned.
 *   - chats.pin {ref, onTop}: pins (onTop true) or unpins the chat listed under that ref NOW (re-derived in chat-actions.ts); a
 *     malformed ref refuses whole (the dispatcher answers `capability refused`); `done` is false when it is no longer listed,
 *     unlinked or the store is closed. Applied locally, then ONE sealed own-device convPinSync; nothing goes to a peer.
 *   - chats.delete {ref}: Delete (this device only) of the chat listed under that ref NOW: its local history, index, attachment
 *     records, draft and activity are purged and a local tombstone keeps it hidden; NOTHING is sent anywhere (the phone and this
 *     account's other devices keep the chat). `done` as above.
 * Mark as read and Open in new window add no channel: the menu reuses messages.read (MSGR-14.2-DESKTOP) and the multi-chat
 * columns' own chats.layout / chats.setLayout (MSGR-13.8-DESKTOP).
 */
export function chatActionsBoundary(actions: () => ChatActions): CapabilityHandlersFor<'chats.pin' | 'chats.delete'> {
  return Object.freeze({
    'chats.pin': async ({ ref, onTop }: { ref: string; onTop: boolean }) => ({ schemaVersion: 1, done: await actions().pin(ref, onTop) }),
    'chats.delete': async ({ ref }: { ref: string }) => ({ schemaVersion: 1, done: await actions().deleteLocal(ref) }),
  });
}
