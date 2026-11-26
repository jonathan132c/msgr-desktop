import { readAccountState, type AccountState } from './account-sync-reducers.js';
import { decodePeerDocument } from './messages-codec.js';
import { readPrivacySettings } from './privacy-state.js';
import { readApplied, type Ready } from './sync.js';

// messages.ts's pure send-policy reads (blockedDirect split out unchanged; MSGR-11.82-DESKTOP the retained-receipt gate), over the store as it is NOW; every one fails
// closed (an unreadable state = blocked / may not leave).

export type AccountVersions = AccountState['versions'];
/**
 * The account state's versions, or null when unlinked (no store). MSGR-11.112-DESKTOP: an UNREADABLE (off-schema) state throws
 * instead of reading as null: the caller cannot tell which messages were deleted, so it refuses to store (fails closed),
 * never treating "unknown" as "none deleted".
 */
export const accountVersions = (r: Ready | null): AccountVersions | null => (r ? readAccountState(r.store).versions : null);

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
 * MSGR-14.2-DESKTOP: the synced readReceipts switch (receipts.ts markRead, retainedReceiptGated); anything unreadable is OFF (no
 * read signal leaves on doubt). MSGR-16.1-DESKTOP: the EFFECTIVE value (privacy-state.ts readPrivacySettings: converged privacySync
 * over the snapshot, pending restrictive intent applied), the same reading Settings > Privacy shows.
 */
export const readReceiptsOn = (r: Ready): boolean => readPrivacySettings(r.store)?.readReceipts === true;
/**
 * MSGR-11.82-DESKTOP: whether a retained 1:1 item is a receipt that may no longer leave NOW: its peer blocked (blockedDirect), or
 * a `read` one while the synced readReceipts switch is off (a `delivery` receipt is never preference gated, receipts.ts). The
 * stored document is decoded (and its bytes zeroed); anything that is not a receipt is not gated here (texts drain as before).
 */
export function retainedReceiptGated(r: Ready, item: Readonly<{ peerAci: string; doc: string }>): boolean {
  const bytes = Buffer.from(item.doc, 'base64'), doc = decodePeerDocument(bytes);
  bytes.fill(0);
  return doc?.kind === 'receipt' && (blockedDirect(r, item.peerAci) || (doc.type === 'read' && !readReceiptsOn(r)));
}
