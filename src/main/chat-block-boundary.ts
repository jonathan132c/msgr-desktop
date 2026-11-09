import type { ChatBlock } from './chat-block.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The Block / Unblock capability (MSGR-15.7-DESKTOP), reached only through dispatchCapability(). A person crosses ONLY as the
 * chat list's or the requests list's opaque 32-hex row ref; no aci, number, hash, conversation id or key is accepted or
 * returned (the answers are flags and a state word).
 *   - chats.blockStatus {ref} -> {known, blocked}: whether the direct chat / request listed under that ref NOW is blocked
 *     (`known` false when it is not listed, or is a group / Note to Self); read-only, nothing written or sent.
 *   - chats.block / chats.unblock {ref} -> {done, state}: the server's block list first (MSGR-2.5), then the local block and ONE
 *     sealed own-device blockSync (chat-block.ts). state: done | unchanged | offline | limit | unavailable. A malformed ref or a
 *     group / Note to Self refuses whole (the dispatcher answers `capability refused`). Nothing is ever sent to the peer.
 * The renderer asks block / unblock only after its own confirm (block.js #block-confirm: trusted clicks only; Cancel / Escape
 * send nothing).
 */
export function chatBlockBoundary(blocks: () => ChatBlock): CapabilityHandlersFor<'chats.blockStatus' | 'chats.block' | 'chats.unblock'> {
  return Object.freeze({
    'chats.blockStatus': ({ ref }: { ref: string }) => { const s = blocks().status(ref); return { schemaVersion: 1, known: s.known, blocked: s.blocked }; },
    'chats.block': async ({ ref }: { ref: string }) => { const o = await blocks().block(ref); return { schemaVersion: 1, done: o.done, state: o.state }; },
    'chats.unblock': async ({ ref }: { ref: string }) => { const o = await blocks().unblock(ref); return { schemaVersion: 1, done: o.done, state: o.state }; },
  });
}
