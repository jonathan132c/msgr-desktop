import { maxListedConversations, type CapabilityHandlersFor } from './security.js';
import { displayName, type Profiles } from './profile.js';
import { readApplied, type InitialSync, type SyncStore } from './sync.js';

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
type People = { store(): Pick<SyncStore, 'get'> | null; profiles(): Pick<Profiles, 'name'> | null };
/** MSGR-15.18: the summary uses the same fallback as the workspace, preserving the initial sync's order and accepted-only set. */
export function syncBoundary(sync: () => InitialSync, people?: People): CapabilityHandlersFor<'sync.status' | 'sync.conversation' | 'sync.conversations'> {
  const rows = () => {
    if (!people) return sync().conversations();
    if (sync().status().state !== 'applied') return [];
    try {
      const store = people.store(), state = store ? readApplied(store) : null, profiles = people.profiles();
      if (!state) return [];
      const usernames = new Map(state.contacts.map((c) => [c.aci, c.username]));
      return state.conversations.filter((c) => c.requestState === 'accepted')
        .sort((a, b) => a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        .map((c) => ({ kind: c.kind, pinned: c.pinned, title: c.kind === 'direct' && c.recipientAci
          ? displayName(profiles?.name(c.recipientAci), usernames.get(c.recipientAci), c.title) : c.title ?? '' }));
    } catch { return []; }
  };
  const revision = (source: number) => {
    if (!people) return source;
    let h = source;
    for (const c of JSON.stringify(rows().slice(0, maxListedConversations))) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return h;
  };
  return Object.freeze({
    'sync.status': () => {
      const s = sync().status();
      return { schemaVersion: 1, state: s.state, contacts: s.contacts, groups: s.groups, conversations: Math.min(s.conversations, maxListedConversations),
        requests: s.requests, readReceipts: s.readReceipts, linkPreviews: s.linkPreviews, revision: s.state === 'applied' ? revision(s.revision) : s.revision };
    },
    'sync.conversation': ({ index }: { index: number }) => {
      const row = Number.isInteger(index) && index >= 0 && index < maxListedConversations ? rows()[index] : undefined;
      return row ? { schemaVersion: 1, found: true, title: row.title, kind: row.kind, onTop: row.pinned }
        : { schemaVersion: 1, found: false, title: '', kind: '', onTop: false };
    },
    'sync.conversations': () => ({ schemaVersion: 1 as const,
      rows: rows().slice(0, maxListedConversations).map((row) => ({ title: row.title, kind: row.kind, onTop: row.pinned })) }),
  });
}
