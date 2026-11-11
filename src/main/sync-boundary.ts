import { maxListedConversations, type CapabilityHandlersFor } from './security.js';
import type { InitialSync } from './sync.js';

/**
 * The synced-state capabilities (MSGR-12.7-DESKTOP), reached only through dispatchCapability(). READ-ONLY: they send and
 * write nothing and return no aci, number hash, profile key, group key, credential or key.
 *   - sync.status: the sync state and how many contacts, groups, listed conversations and message requests applied,
 *     plus two of the account-synced privacy switches the Conversations region shows (read receipts, link previews) and
 *     (MSGR-11.69-DESKTOP) a `revision` that moves whenever the listed titles, pin state or order move, so an unchanged
 *     poll needs no sync.conversations call (the MSGR-11.126-DESKTOP unchanged-poll bound);
 *   - sync.conversation {index}: one listed conversation (accepted only, pinned first then by id) as its title (empty
 *     when the phone has none; the renderer shows "Unknown", never an aci or number), kind and `onTop` (pinned to the
 *     top of the list), or found: false for an index outside the list;
 *   - sync.conversations (MSGR-11.126-DESKTOP): the same ordered rows, capped at 500, reconstructed once per call.
 *     No view cache: every call still validates the complete current snapshot, including rows beyond the cap.
 */
export { maxListedConversations };
export function syncBoundary(sync: () => InitialSync): CapabilityHandlersFor<'sync.status' | 'sync.conversation' | 'sync.conversations'> {
  return Object.freeze({
    'sync.status': () => {
      const s = sync().status();
      return { schemaVersion: 1, state: s.state, contacts: s.contacts, groups: s.groups, conversations: Math.min(s.conversations, maxListedConversations),
        requests: s.requests, readReceipts: s.readReceipts, linkPreviews: s.linkPreviews, revision: s.revision };
    },
    'sync.conversation': ({ index }: { index: number }) => {
      const row = Number.isInteger(index) && index >= 0 && index < maxListedConversations ? sync().conversations()[index] : undefined;
      return row ? { schemaVersion: 1, found: true, title: row.title, kind: row.kind, onTop: row.pinned }
        : { schemaVersion: 1, found: false, title: '', kind: '', onTop: false };
    },
    'sync.conversations': () => ({ schemaVersion: 1 as const,
      rows: sync().conversations().slice(0, maxListedConversations).map((row) => ({ title: row.title, kind: row.kind, onTop: row.pinned })) }),
  });
}
