import type { BlockSync } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { BlockAnswer, ChatBlockClient } from './chat-block-ports.js';
import type { ChatMember, RequestMember } from './chats.js';
import { blockDecides } from './messages-policy.js';
import { isLowerUuid } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Block / Unblock a person (MSGR-15.7-DESKTOP), main process only. The behavior of record is MSGR-5.7-IOS
 * (msgr-ios ConversationRequestActions.block / unblock): the server's block list FIRST (PUT / DELETE /v1/accounts/blocks/<aci>,
 * MSGR-2.5, chat-block-ports.ts), and only after its 2xx the local block and ONE published msgr-linked-account-state-v1
 * blockSync (MSGR-7.5-IOS) to this account's other devices; a refused, limited (409) or unreachable server changes and sends
 * NOTHING, so this computer never claims a block the server does not hold. Then:
 *   - ONE blockSync {v, kind, timestamp: max(now, stored block:<aci> + 1), peerAci, blocked} through account-sync.ts emit():
 *     applied locally FIRST through the production reducer (block:<aci> '1' / '0', last-writer-wins, and the synced row's
 *     blocked flag), then sealed as one own-aci `sync` outbox entry to this account's OTHER devices (offline: retained, sent
 *     once on the next authenticated connect). The timestamp is past the stored one, so an unblock always beats the block it
 *     undoes (and the reverse). Nothing is ever addressed to the peer: no message, receipt, typing document or acceptance.
 *   - The relayed row ref is re-derived NOW against the chats listed (chats.ts members()) or the requests listed (pending()):
 *     only a DIRECT chat or a direct request; a group or Note to Self, or a malformed ref, refuses whole (throws); a ref no
 *     longer listed does nothing ('unavailable'). An off-schema account state refuses whole before any request.
 *   - Blocking a pending request never acknowledges it: no accept: key, no receipt, no typing (the request simply leaves both
 *     lists, chats.ts). Blocking or unblocking writes no history or system row; a peer whose request was REPORTED (MSGR-15.8)
 *     comes back after Unblock as a request with no messages: the purge is never undone (its tombstones stay).
 *   - The same state again ('unchanged') sends and writes nothing, so a duplicate or racing click converges once (serialized).
 * Unblock happens ONLY through this explicit action: nothing else here or elsewhere writes block:<aci> '0' (an incoming
 * message, an Accept or a send never unblocks). Named gaps: GET /v1/accounts/blocks (iOS's launch reconcile) is not called;
 * a blocked pending request is in neither list, so desktop offers no Unblock for it. Nothing here logs.
 */
export type BlockState = 'done' | 'unchanged' | 'offline' | 'limit' | 'unavailable';
export type BlockOutcome = Readonly<{ done: boolean; state: BlockState }>;
export interface ChatBlockPorts {
  store(): Pick<SyncStore, 'get'> | null;
  linked(): boolean;
  /** chats.ts members(): the listed chats with their peer (main process only). */
  members(): readonly ChatMember[];
  /** chats.ts pending(): the listed requests with their peer (main process only). */
  pending(): readonly RequestMember[];
  /** The MSGR-2.5 block-list client (chat-block-ports.ts); null when unconfigured (then nothing changes: `offline`). */
  client(): ChatBlockClient | null;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. Its ONLY account-state port. */
  emit(event: BlockSync): Promise<EmitResult>;
  now(): number;
}
export interface ChatBlock {
  /** Whether the direct chat or request listed under `ref` is blocked (`known` false when it is not listed); throws on a malformed ref. */
  status(ref: string): Readonly<{ known: boolean; blocked: boolean }>;
  block(ref: string): Promise<BlockOutcome>;
  unblock(ref: string): Promise<BlockOutcome>;
  settled(): Promise<void>;
}

const refused = () => new Error('block refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const outcome = (done: boolean, state: BlockState): BlockOutcome => Object.freeze({ done, state });

export function createChatBlock(ports: ChatBlockPorts): ChatBlock {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  const store = () => (linked() ? ports.store() : null);
  /** The peer of the direct chat / request listed under `ref` NOW, null when not listed; throws for a group / Note to Self. */
  const peerOf = (ref: string): string | null => {
    let member: ChatMember | undefined, request: RequestMember | undefined;
    try { member = ports.members().find((m) => m.row.ref === ref); request = member ? undefined : ports.pending().find((r) => r.ref === ref); } catch { return null; }
    const kind = member ? member.row.kind : request?.kind, aci = member ? member.aci : request?.aci ?? null;
    if (kind === undefined) return null;
    if (kind !== 'direct' || !isLowerUuid(aci)) throw refused();
    return aci;
  };
  /** The converged block (the block:<aci> key decides when present, else the synced row's flag); throws on an off-schema state. */
  const blockedNow = (s: Pick<SyncStore, 'get'>, aci: string) => blockDecides(readAccountState(s).versions, readApplied(s)?.conversations ?? [], aci);
  const change = (blocked: boolean) => (ref: string) => serial(async (): Promise<BlockOutcome> => {
    if (!isRef(ref)) throw refused();
    const s = store();
    if (!s) return outcome(false, 'unavailable');
    const state = readAccountState(s); // off-schema: refused whole, nothing requested, applied or sent (never overwritten)
    const aci = peerOf(ref);
    if (aci === null) return outcome(false, 'unavailable');
    if (blockedNow(s, aci) === blocked) return outcome(true, 'unchanged');
    const client = ports.client();
    // The server's block list first (MSGR-5.7-IOS): only its 2xx lets anything change or leave here.
    const answer: BlockAnswer = client ? await (blocked ? client.block(aci) : client.unblock(aci)) : 'offline';
    if (answer !== 'done') return outcome(false, answer);
    const stored = state.versions[`block:${aci}`]?.[0] ?? -1;
    const emitted = await ports.emit({ v: 1, kind: 'blockSync', timestamp: Math.max(ports.now(), stored + 1), peerAci: aci, blocked });
    if (emitted === 'refused') throw refused();
    return emitted === 'sent' || emitted === 'unsent' || emitted === 'unchanged' ? outcome(true, 'done') : outcome(false, 'unavailable');
  });
  return Object.freeze({
    status: (ref: string) => {
      if (!isRef(ref)) throw refused();
      const s = store();
      let aci: string | null = null;
      try { aci = s ? peerOf(ref) : null; } catch { aci = null; }
      if (!s || aci === null) return Object.freeze({ known: false, blocked: false });
      try { return Object.freeze({ known: true, blocked: blockedNow(s, aci) }); } catch { return Object.freeze({ known: false, blocked: false }); }
    },
    block: change(true),
    unblock: change(false),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
