import { readAccountState, type AccountState } from './account-sync-reducers.js';
import type { ChatMember } from './chats.js';
import type { DeliveredEnvelope } from './delivery-codec.js';
import { readApplied, type Ready } from './sync.js';
import { typingIndicatorsOn } from './typing.js';

// messages.ts's pure send-policy reads (blockedDirect split out unchanged), over the store as it is NOW; every one fails
// closed (an unreadable state = blocked / may not leave).

/** A peer envelope messages.ts decrypts: prekey / ciphertext, or (MSGR-14.23-DESKTOP) `typing`, whose bytes are either form (moved here unchanged). */
export const peerEnvelope = (e: DeliveredEnvelope) => e.type === 'prekey' || e.type === 'ciphertext' || e.type === 'typing';
export type AccountVersions = AccountState['versions'];
/** The account state's versions, or null when unlinked or unreadable (then nothing counts as deleted and no reaction replays). */
export const accountVersions = (r: Ready | null): AccountVersions | null => { try { return r ? readAccountState(r.store).versions : null; } catch { return null; } };

type Conversations = NonNullable<ReturnType<typeof readApplied>>['conversations'];
/**
 * MSGR-15.7-DESKTOP: THE block rule every reader shares (authorize(), the senders below, receipts.ts, chats.ts, chat-block.ts).
 * The converged block:<aci> account-state key (blockSync, last-writer-wins) DECIDES whenever it exists, in both directions; the
 * synced direct conversation's `blocked` flag decides only for a peer no blockSync ever named. So a later phone snapshot still
 * carrying a stale flag can neither undo a newer Unblock (block:<aci> '0') nor a newer Block (named regression R1).
 */
export function blockDecides(versions: AccountVersions, conversations: Conversations, aci: string): boolean {
  const key = versions[`block:${aci}`];
  if (key !== undefined) return key[1] === '1';
  return conversations.some((c) => c.kind === 'direct' && c.recipientAci === aci && c.blocked);
}
/** A direct peer this computer must not send to, by the same rule authorize() refuses on (fails closed: blocked). */
export function blockedDirect(r: Ready, aci: string): boolean {
  try { return blockDecides(readAccountState(r.store).versions, readApplied(r.store)?.conversations ?? [], aci); } catch { return true; }
}
/**
 * MSGR-14.18-DESKTOP: whether a typing document may leave to `aci` NOW, re-checked on the lane immediately before it is sealed
 * (its first send and its bounded 409/410 re-send alike), never only when it was requested: the synced Typing indicators
 * switch is on (typing.ts typingIndicatorsOn), `aci` is still the peer of a direct chat the chat list shows (`listed`: chats.ts
 * members(), so accepted) and it is not blocked.
 */
export function typingMayLeave(r: Ready, aci: string, listed: readonly ChatMember[]): boolean {
  return typingIndicatorsOn(r.store) && listed.some((m) => m.row.kind === 'direct' && m.aci === aci) && !blockedDirect(r, aci);
}
