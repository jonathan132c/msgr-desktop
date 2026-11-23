import type { EmitResult } from './account-sync.js';
import { maxReadTimestamps, type LinkedEvent } from './account-sync-codec.js';
import { applyAccountEvent, messageKey, rankOf, readAccountState, receiptRank, type ActivityPort, type HistoryPort } from './account-sync-reducers.js';
import type { ChatMember, Chats } from './chats.js';
import type { PeerReceipt, ReceiptType } from './messages-codec.js';
import { blockedDirect, readReceiptsOn } from './messages-policy.js';
import type { MessageSearch } from './search.js';
import type { Ready, SyncPorts } from './sync.js';

/**
 * Delivery and read receipts (MSGR-14.2-DESKTOP), main process only, following the iOS contracts of record: the published
 * `receipt` content kind (msgr-ios docs/content-schema.md, MSGR-4.6-IOS; messages-codec.ts) between this account and a peer,
 * and msgr-linked-account-state-v1 `readSync` (MSGR-7.5-IOS; account-sync.ts) between this account's own devices. State
 * lives in ONE place, the forward-only `receipt:<author aci>:<timestamp>` keys of profile/account-state (account-sync-reducers.ts:
 * delivery < read, a deleted message never re-gains one), so a duplicate, a redelivery under a new guid, an out-of-order
 * delivery-after-read and an offline backlog all converge to one state.
 *   - applyPeer: a peer's receipt (already authorized before decryption and decrypted by messages.ts) names OUR messages.
 *     Only timestamps this account sent TO THAT PEER count (the `sent:<own aci>:<ts>` key, whose value is the destination,
 *     written by every sentSync: this computer's own sends and the phone's), so a peer can never mark another chat's message;
 *     they apply through the same readSync reducer (author = this account), and an applied change moves revision() once;
 *     MSGR-11.82-DESKTOP: revision(ids) moves only for the own messages whose state it changed, so messages.open folds in
 *     only its window's (another open chat's revision stays put).
 *   - markRead: the user read the ACTIVE chat (search.js calls messages.read for the visible, selected chat only; a preview
 *     column never does). The candidates are the incoming messages of the chat's live transcript window (expired / deleted
 *     ones are not in it) whose receipt rank is below read. They are ALWAYS recorded read through ONE own-device readSync
 *     (account-sync.ts emit: applied locally first, then sealed to the account's other devices), so the phone converges and
 *     a message read while read receipts were off stays read (protected): re-enabling never reports it, because only a rank
 *     below read is a candidate. ONLY when the synced privacy setting readReceipts is on (fail closed: an unreadable or
 *     missing setting is off) and the chat is an accepted (it is a listed row: chats.ts members()), unblocked direct chat
 *     does ONE `read` receipt naming exactly those timestamps go to the peer (messages.ts sendReceipt: the encrypted outbox,
 *     retained offline and re-sent on reconnect). The chat's unread count is cleared.
 *   - states: the display state of this account's own messages (sent / delivered / read) for messages.list.
 * Delivery receipts are sent by messages.ts as it records a received text from an accepted direct peer (never preference
 * gated, as iOS; never to a pending request). Named gaps: group receipts (none sent; a receipt inside a group envelope is
 * `unsupported`), and the receipts iOS sends at Accept for a request's held messages. Nothing here logs.
 */
export type ReceiptState = 'sent' | 'delivered' | 'read';
export interface ReceiptPorts extends Pick<SyncPorts, 'context' | 'store' | 'now'> {
  chats(): Pick<Chats, 'members' | 'activity' | 'recordConversationActivity'> | null;
  search(): Pick<MessageSearch, 'transcript'> | null;
  history(): HistoryPort | null;
  /** account-sync.ts emit: applied locally, then sealed to this account's other devices. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** messages.ts sendReceipt: one receipt document to the peer through the encrypted outbox; false when retained or refused. */
  send(peerAci: string, type: ReceiptType, timestamps: readonly number[]): Promise<boolean>;
}
export interface Receipts {
  /** A decrypted receipt from an authorized direct peer: 'applied' when it moved a state, else 'unchanged'. */
  applyPeer(peerAci: string, receipt: PeerReceipt): Promise<'applied' | 'unchanged'>;
  /** The user read the listed chat `chatRef`; throws on a ref no chat is listed under; false when unlinked or unreadable. */
  markRead(chatRef: string): Promise<boolean>;
  /** The display state of each of this account's own message ids (<own aci>:<timestamp>); 'sent' when none is recorded. */
  states(ids: readonly string[]): readonly ReceiptState[];
  /**
   * Moves exactly when an applied peer receipt changed a state (in memory). MSGR-11.82-DESKTOP: with `ids` (own message ids,
   * <own aci>:<timestamp>) only when the state of one of THEM changed (messages.open folds in only its window's): the newest
   * change among them (bounded: maxRevisionIds ids remembered, oldest forgotten; a forgotten one can only cause a repaint).
   */
  revision(ids?: readonly string[]): number;
}

const refused = () => new Error('receipt refused');
const shown: Readonly<Record<string, ReceiptState>> = Object.freeze({ delivery: 'delivered', read: 'read' });
/** MSGR-11.82-DESKTOP: how many own message ids keep the revision their state last changed at (revision(ids)). */
export const maxRevisionIds = 10_000;

export function createReceipts(ports: ReceiptPorts): Receipts {
  let revision = 0;
  const changed = new Map<string, number>(); // MSGR-11.82-DESKTOP: own message id -> the revision its state last changed at
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const member = (chatRef: string): ChatMember | null => {
    if (typeof chatRef !== 'string' || !/^[0-9a-f]{32}$/.test(chatRef)) return null;
    try { return ports.chats()?.members().find((m) => m.row.ref === chatRef) ?? null; } catch { return null; }
  };
  /** Blocked by THE block rule (MSGR-15.7-DESKTOP messages-policy.ts blockedDirect: the block:<aci> key decides when present, else the synced flag; fails closed). */
  const blocked = (r: Ready, aci: string) => blockedDirect(r, aci);
  return Object.freeze({
    async applyPeer(peerAci: string, receipt: PeerReceipt) {
      const r = ready();
      if (!r) return 'unchanged' as const;
      const own = r.ctx.aci, versions = readAccountState(r.store).versions;
      const timestamps = [...new Set(receipt.timestamps)].filter((ts) => versions[`sent:${messageKey(own, ts)}`]?.[1] === peerAci);
      if (timestamps.length === 0) return 'unchanged' as const;
      const outcome = await applyAccountEvent({ store: r.store, ownAci: own, history: ports.history(), activity: ports.chats() as ActivityPort | null },
        { v: 1, kind: 'readSync', timestamp: ports.now(), type: receipt.type, targetAuthorAci: own, timestamps });
      if (outcome !== 'applied') return outcome;
      revision++;
      let after: typeof versions | null = null;
      try { after = readAccountState(r.store).versions; } catch { /* unreadable: every named message counts as changed */ }
      for (const id of timestamps.map((ts) => messageKey(own, ts))) {
        if (after && after[`receipt:${id}`]?.[1] === versions[`receipt:${id}`]?.[1]) continue;
        changed.delete(id); changed.set(id, revision);
        if (changed.size > maxRevisionIds) changed.delete(changed.keys().next().value as string);
      }
      return outcome;
    },
    async markRead(chatRef: string) {
      const m = member(chatRef);
      if (!m) throw refused();
      const r = ready(), chats = ports.chats();
      if (!r || !chats) return false;
      if (m.row.kind === 'direct' && m.aci) {
        const aci = m.aci, prefix = `${aci}:`, t = ports.search()?.transcript(chatRef, null) ?? null;
        let versions: ReturnType<typeof readAccountState>['versions'];
        try { versions = readAccountState(r.store).versions; } catch { return false; }
        const candidates = [...new Set((t?.messages ?? []).filter((x) => !x.outgoing && x.id.startsWith(prefix)).map((x) => Number(x.id.slice(prefix.length)))
          .filter((ts) => Number.isSafeInteger(ts) && ts >= 0 && rankOf(versions[`receipt:${messageKey(aci, ts)}`]?.[1]) < receiptRank.read))]
          .sort((a, b) => a - b).slice(-maxReadTimestamps);
        if (candidates.length > 0) {
          const outcome = await ports.emit({ v: 1, kind: 'readSync', timestamp: ports.now(), type: 'read', targetAuthorAci: aci, timestamps: candidates });
          // Recorded read first (the protected-read guard); the peer hears of it only with read receipts on, in an accepted, unblocked chat.
          if ((outcome === 'sent' || outcome === 'unsent') && readReceiptsOn(r) && !blocked(r, aci)) await ports.send(aci, 'read', candidates);
        }
      }
      const before = chats.activity(m.id);
      if (before && before.unreadCount > 0) await chats.recordConversationActivity(m.id, { at: before.at, unreadCount: 0, mentioned: false });
      return true;
    },
    states(ids: readonly string[]) {
      const r = ready();
      let versions: ReturnType<typeof readAccountState>['versions'] = {};
      try { if (r) versions = readAccountState(r.store).versions; } catch { versions = {}; }
      return Object.freeze(ids.map((id) => shown[versions[`receipt:${id}`]?.[1] ?? ''] ?? 'sent'));
    },
    revision: (ids?: readonly string[]) => (ids === undefined ? revision : ids.reduce((n, id) => Math.max(n, changed.get(id) ?? 0), 0)),
  });
}
