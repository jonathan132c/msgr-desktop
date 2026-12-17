import type { DraftScope } from './account-sync-codec.js';
import { acceptedPeers, readAccountState, type AccountState } from './account-sync-reducers.js';
import { directCutoff } from './conversation-cutoff.js';
import type { ChatMember } from './chats.js';
import { maxBatchMessages, type DeliveredEnvelope, type SendAnswer } from './delivery-codec.js';
import type { MessageRefusal } from './messages-api.js';
import { decodePeerDocument } from './messages-codec.js';
import { activeIn, sendableGroup } from './messages-group.js';
import { device, type Progress } from './messages-progress.js';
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

/** Decrypt old mail to advance the ratchet, then keep it out of the disbanded chat. */
export function disbandedMessage(r: Ready, peer: string, doc: ReturnType<typeof decodePeerDocument>, group: string | null): boolean {
  return group === null && (doc?.kind === 'text' || doc?.kind === 'attachment')
    && doc.timestamp <= (directCutoff(r.store, peer) ?? -1);
}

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
 * MSGR-6.13-DESKTOP: where an attachment to the listed chat `m` may go NOW, else null (the send is `unsupported`, nothing written,
 * fetched or uploaded; fail closed, so an unreadable state is null). A group: one this account is an active (not pending) member
 * of, whose conversation is unblocked (messages-group.ts sendableGroup); a direct chat: an unblocked peer; never Note to Self, and
 * never a voice recording to a group (`recording`: the recorder is direct-only, as voice-record-boundary.ts canRecordVoice).
 */
export function attachmentDestination(r: Ready, m: ChatMember, recording: boolean): Readonly<{ groupId: string }> | Readonly<{ peerAci: string }> | null {
  if (m.row.kind === 'group' && m.groupId && !recording && sendableGroup(r, m.groupId)) return Object.freeze({ groupId: m.groupId });
  if (m.row.kind === 'direct' && m.aci && !blockedDirect(r, m.aci)) return Object.freeze({ peerAci: m.aci });
  return null;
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
/**
 * A direct entry's 409/410 answer applied to `progress`'s device set for `aci` (messages.ts correct(), split out so MSGR-23.20-DESKTOP's
 * story fan-out corrects exactly as a message does): 409 drops the extra devices and adds the missing ones (to be installed), 410
 * marks the named known devices for a fresh session. False (nothing changed, so nothing to re-send) when the answer changes
 * nothing or would leave no device.
 */
export function correctDirectDevices(progress: Pick<Progress, 'devices' | 'refresh'>, aci: string, answer: SendAnswer): boolean {
  if (answer.kind !== 'mismatched-devices' && answer.kind !== 'stale-devices') return false;
  const valid = (ids: readonly number[]) => ids.filter(device), sorted = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);
  const devices = progress.devices[aci] ?? [1], refresh = progress.refresh[aci] ?? [];
  let nextDevices = devices, nextRefresh = refresh;
  if (answer.kind === 'mismatched-devices') {
    const extra = new Set(valid(answer.extraDevices)), missing = valid(answer.missingDevices);
    nextDevices = sorted([...devices.filter((d) => !extra.has(d)), ...missing]).slice(0, maxBatchMessages);
    nextRefresh = sorted([...refresh.filter((d) => !extra.has(d)), ...missing]);
  } else nextRefresh = sorted([...refresh, ...valid(answer.staleDevices).filter((d) => devices.includes(d))]);
  if (nextDevices.length === 0 || (nextDevices.join() === devices.join() && nextRefresh.join() === refresh.join())) return false;
  progress.devices[aci] = nextDevices; progress.refresh[aci] = nextRefresh;
  return true;
}
/**
 * The chat an authorized sender's 1:1 text belongs to, or a refusal reason (decided BEFORE anything is decrypted; messages.ts
 * authorize(), split out unchanged for the size gate). `trusted`: the chat is accepted (synced requestState 'accepted' or this
 * account's accept: key, as chats.ts derives it) or was started locally; a pending request's peer is authorized but never
 * trusted (fails closed on an unreadable state). MSGR-6.13-DESKTOP: a group's `trusted` is its own synced requestState 'accepted'
 * (a group this account created writes it, groups.ts), so a pending group request's file, like a 1:1 request's, waits for Try again.
 * MSGR-15.5-DESKTOP: a 1:1 envelope from a sender with no chat and no shared active group stays `unknown-sender`, EXCEPT while this
 * account has a link join awaiting its key (`joining()`, groups-join.ts pending(senderAci), asked ONLY in this branch: non-empty): it
 * is then admitted as `joinOnly` (no conversation, never trusted) so messages.ts decrypts it for ONE purpose, a groupKey candidate the
 * join verifies against the relay's record; any other document under joinOnly is refused there with only the guid recorded. At most
 * groups-join.ts maxJoinOnlySenders distinct senders are admitted per open window; the window closes when the journal empties or, at
 * the latest, once every journalled join is older than groups-join.ts joinTtlMs (24 h).
 */
export function authorizeEnvelope(r: Ready, e: DeliveredEnvelope, members: () => readonly ChatMember[], joining: () => readonly string[] = () => []):
  { conversation: string | null; group: string | null; timer: number; trusted: boolean; joinOnly?: true } | MessageRefusal {
  if (e.sourceAci === null || e.sourceDeviceId === null || e.sourceAci === r.ctx.aci) return 'foreign-sender';
  let applied: ReturnType<typeof readApplied>, account: ReturnType<typeof readAccountState>;
  try { applied = readApplied(r.store); account = readAccountState(r.store); } catch { return 'unavailable'; }
  const aci = e.sourceAci, convs = applied?.conversations ?? [];
  // A blocked peer's every envelope is refused, group ones included: MSGR-15.7-DESKTOP blockDecides (the block:<aci> key decides
  // when present, else its direct conversation's flag), so a stale snapshot flag never outlives a newer Unblock.
  if (blockDecides(account.versions, convs, aci)) return 'blocked';
  const direct = convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
  if (e.groupId !== undefined) {
    const conv = convs.find((c) => c.kind === 'group' && c.groupId === e.groupId);
    if (!conv || !activeIn(applied, e.groupId, aci)) return 'unknown-sender';
    return { conversation: conv.id, group: e.groupId, timer: conv.timerSeconds, trusted: conv.requestState === 'accepted' };
  }
  const local = direct ? null : members().find((m) => m.row.kind === 'direct' && m.aci === aci) ?? null;
  const conversation = direct?.id ?? local?.id ?? null;
  // Without a chat, only an active member of a synced, unblocked group (its sender-key hand-off) is known.
  if (conversation === null && !(applied?.groups ?? []).some((g) => activeIn(applied, g.groupId, aci))) {
    return joining().length > 0 ? { conversation: null, group: null, timer: 0, trusted: false, joinOnly: true } : 'unknown-sender';
  }
  const trusted = direct ? direct.requestState === 'accepted' || acceptedPeers(r.store).has(aci) : local !== null;
  return { conversation, group: null, timer: direct?.timerSeconds ?? local?.timerSeconds ?? 0, trusted };
}
// messages.ts's two pure reads, moved here unchanged for the size gate.
/** A peer envelope messages.ts decrypts: prekey / ciphertext, or `typing` (MSGR-14.23-DESKTOP) / `story` (MSGR-23.4-DESKTOP) / `call` (MSGR-15.9-DESKTOP), whose bytes are either form. */
export const peerEnvelope = (e: DeliveredEnvelope) => e.type === 'prekey' || e.type === 'ciphertext' || e.type === 'typing' || e.type === 'story' || e.type === 'call';
/** A chat row's draft scope and target (its group id, the own aci for Note to Self, the peer aci), null when it has none. */
export const scopeOf = (m: ChatMember, own: string): [DraftScope, string] | null => (m.row.kind === 'group' ? (m.groupId ? ['group', m.groupId] : null)
  : m.row.kind === 'noteToSelf' ? ['noteToSelf', own] : m.aci ? ['direct', m.aci] : null);
