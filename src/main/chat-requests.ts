import type { AcceptSync } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { RequestMember } from './chats.js';
import { isLowerUuid } from './sync-codec.js';
import type { SyncStore } from './sync.js';

/**
 * Message requests (MSGR-13.6-DESKTOP), main process only. The behavior of record is MSGR-5.7-IOS: a conversation an unknown
 * sender started is a REQUEST, listed only in the separate requests list (never among the chats), and nothing reaches the
 * sender before an explicit Accept: no read receipt, typing indicator, delivery receipt or acceptance metadata. On desktop that
 * holds by construction: this module and the list it serves are reads of the encrypted store (chats.ts pending()), the
 * MSGR-14.3-DESKTOP typing sender (typing.ts over messages.ts typing()) addresses only chats the chat list shows (accepted
 * rows, never a request ref), and the desktop has no receipt sender yet (named gap: that ticket must gate it the same way on
 * the accepted state chats.ts derives). Accept is the only write:
 *   - the relayed row ref is re-derived HERE against the requests listed NOW (only a direct one; a group request is listed
 *     but cannot be accepted in this ticket), never an index or an identity from the renderer; anything else refuses whole;
 *   - it hands ONE acceptSync {v, kind, timestamp: now, peerAci} to account-sync.ts emit(): applied locally first through the
 *     production reducer (the accept: key in profile/account-state, the synced row's requestState -> 'accepted', persisted),
 *     then sealed as one own-aci `sync` outbox entry to this account's OTHER devices only (offline: retained, re-sent on the
 *     next authenticated connect). Nothing is ever addressed to the sender's aci.
 * Accepting is once: a ref that is no longer a request (already accepted here, synced from another device, gone) accepts
 * nothing and emits nothing (`false`), and the reducer makes a replayed or concurrent acceptSync a no-op. Writes are
 * serialized; unlinked or a closed store answers false; an off-schema account state refuses. Nothing here logs (a title is content).
 */
export interface ChatRequestsPorts {
  /** The open device store, or null (closed, wiping): Accept refuses on an unreadable account state, before anything is sent. */
  store(): Pick<SyncStore, 'get'> | null;
  linked(): boolean;
  /** chats.ts pending(): the listed requests with their peer (main process only). */
  pending(): readonly RequestMember[];
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. */
  emit(event: AcceptSync): Promise<EmitResult>;
  now(): number;
}
/** What the renderer may see of one request: the opaque row ref, the title ('' -> "Unknown"), the kind, and whether Accept applies. */
export type RequestView = Readonly<{ ref: string; title: string; kind: RequestMember['kind']; acceptable: boolean }>;
export interface ChatRequests {
  linked(): boolean;
  /** The requests, newest first; [] when unlinked or unreadable. */
  list(): readonly RequestView[];
  /** Accepts the direct request listed under `ref` now: true once applied here (sent, or retained for a later send). */
  accept(ref: string): Promise<boolean>;
  settled(): Promise<void>;
}

const refused = () => new Error('request accept refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

export function createChatRequests(ports: ChatRequestsPorts): ChatRequests {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  const pending = (): readonly RequestMember[] => { try { return linked() ? ports.pending() : []; } catch { return []; } };
  return Object.freeze({
    linked,
    list: () => Object.freeze(pending().map((r) => Object.freeze({ ref: r.ref, title: r.title, kind: r.kind, acceptable: r.kind === 'direct' && isLowerUuid(r.aci) }))),
    accept: (ref: string) => serial(async () => {
      if (!isRef(ref)) throw refused();
      const store = linked() ? ports.store() : null;
      if (!store) return false;
      // An off-schema account state fails closed: refused whole, nothing applied or sent (never overwritten).
      readAccountState(store);
      // Re-derived against the requests listed NOW: one that is no longer a request accepts (and sends) nothing.
      const request = pending().find((r) => r.ref === ref);
      if (!request) return false;
      if (request.kind !== 'direct' || !isLowerUuid(request.aci)) throw refused();
      const outcome = await ports.emit({ v: 1, kind: 'acceptSync', timestamp: ports.now(), peerAci: request.aci });
      if (outcome === 'refused') throw refused();
      return outcome === 'sent' || outcome === 'unsent';
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
