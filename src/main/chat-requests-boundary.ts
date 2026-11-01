import type { ChatRequests, RequestView } from './chat-requests.js';
import { maxListedChats } from './chats-boundary.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The message-request capabilities (MSGR-13.6-DESKTOP), reached only through dispatchCapability(). A request crosses as the
 * same opaque 32-hex row ref its chat row gets once accepted, its title ('' when the phone has none; the renderer shows
 * "Unknown"), its kind and whether Accept applies to it (direct requests only). No aci, number, hash, conversation id or key
 * crosses, and none is accepted.
 *   - chats.requests {}: linked, how many requests and a `revision` that changes whenever what the list shows changes;
 *   - chats.request {index}: one request of that snapshot (newest first), found: false outside it;
 *   - chats.accept {ref}: accepts the direct request listed under that ref NOW (re-derived in chat-requests.ts; a malformed
 *     ref or a group request refuses whole, the dispatcher answers `capability refused`); `done` is false when it is no longer
 *     a request (already accepted, gone), unlinked or the store is closed. The only write: applied locally, then synced to
 *     this account's other devices as one sealed acceptSync; nothing is ever sent to the requester.
 * Each chats.requests derives the list ONCE and keeps it as the snapshot chats.request indexes into; an accept drops it.
 */
type View = CapabilityContract['chats.request']['response'];
const missing: View = Object.freeze({ schemaVersion: 1, found: false, ref: '', title: '', kind: '', acceptable: false });
/** 32-bit FNV-1a: a change detector over what the list shows, not a secret. */
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };
const viewOf = (r: RequestView): View => ({ schemaVersion: 1, found: true, ref: r.ref, title: r.title, kind: r.kind, acceptable: r.acceptable });

export function chatRequestsBoundary(requests: () => ChatRequests): CapabilityHandlersFor<'chats.requests' | 'chats.request' | 'chats.accept'> {
  let snapshot: readonly View[] = [];
  return Object.freeze({
    'chats.requests': () => {
      const r = requests(), linked = r.linked();
      snapshot = linked ? r.list().slice(0, maxListedChats).map(viewOf) : [];
      return { schemaVersion: 1, linked, count: snapshot.length, revision: fnv(JSON.stringify(snapshot)) };
    },
    'chats.request': ({ index }: { index: number }) => (Number.isInteger(index) && index >= 0 ? snapshot[index] : undefined) ?? missing,
    'chats.accept': async ({ ref }: { ref: string }) => {
      const done = await requests().accept(ref);
      snapshot = [];
      return { schemaVersion: 1, done };
    },
  });
}
