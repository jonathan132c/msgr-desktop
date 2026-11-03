import { maxSendLength, type PeerEdit } from './messages-codec.js';
import type { MessageSearch, TranscriptMessage } from './search.js';

/** The message id <author aci>:<timestamp> (account-sync-reducers.ts messageKey, restated so the reducers can import this module). */
const messageKey = (authorAci: string, timestamp: number) => `${authorAci}:${timestamp}`;

/**
 * Editing an own message (MSGR-14.6-DESKTOP), main process only: the rules both seats apply, over the published content-schema
 * `edit` document (msgr-ios docs/content-schema.md, MSGR-5.7-IOS: {v, kind, timestamp, targetTimestamp, body}, the same
 * nested document an MSGR-7.5-IOS sentSync carries) and search.ts editMessage() (the text replaced in place: same slot, id
 * and opaque message ref, so a message renders once and keeps its identity).
 *   - SENDING (messages.ts edit(), from messages.edit): the target is re-derived in the main process from the encrypted
 *     history of the listed chat by its opaque message ref, never from the renderer: only a live, unexpired message this
 *     account authored (outgoing, id <own aci>:<at>) is editable, and only while `now - at < editWindowMs` on the injected
 *     clock (the AC's "refused at/after 24 h": exactly 24 h is refused). Anything else names no editable message: an unknown
 *     ref or another sender's message refuses the WHOLE call (a forged request), a too-old one is the typed state `expired`
 *     with nothing written or sent.
 *   - RECEIVING (messages.ts process(), after authorize-before-decrypt, 1:1 envelopes only: a group envelope carries only text):
 *     the producer's rule: applied ONLY to the message of the ENVELOPE's sender (id <source aci>:<targetTimestamp>, never a
 *     payload-named author, so a peer can never reach this account's or a third party's message) and only when the edit's
 *     own timestamp is no more than 24 h (86 400 000 ms) after the target (document timestamps, not arrival time, so a late but
 *     legitimate edit still converges); else it is dropped and nothing is written. A redelivery, a replay or an older edit
 *     changes nothing (editMessage applies only a newer edit). Named gap: iOS's `editArrivalSlack` (a second window on local
 *     receipt time) needs a per-message arrival record this store does not keep.
 *   - OWN DEVICES (account-sync-reducers.ts `edit`): a phone's (or this computer's own, applied locally first) sentSync edit
 *     replaces this account's message by the same document rule and last-writer-wins order.
 * Named gaps: group edits (no group envelope carries anything but text), an edit history ("Edited" is shown, the prior text is
 * not kept: keeping it would retain the very plaintext an edit replaces). Nothing here logs.
 */
export const editWindowMs = 86_400_000;
/** What a sender-side lookup found: the editable target, a too-old own message, or nothing editable (refused whole). */
export type EditTarget = Readonly<{ id: string; at: number }> | 'expired' | null;

/** The producer's receiver rule: the edit's own time is not before its target and at most 24 h after it. */
export const editInWindow = (editTimestamp: number, targetTimestamp: number) =>
  editTimestamp >= targetTimestamp && editTimestamp - targetTimestamp <= editWindowMs;

/**
 * Sender-side: this account may still edit `m` at `now` (own, outgoing, under 24 h old). A message stamped a few ms past now
 * (messages.ts stamp() keeps every outgoing stamp unique) is editable, as is any message whose age is under the window.
 */
export const editableNow = (m: Pick<TranscriptMessage, 'id' | 'at' | 'outgoing'>, ownAci: string, now: number) =>
  m.outgoing && m.id === messageKey(ownAci, m.at) && now - m.at < editWindowMs;

/** A text the composer may save as an edit: non-blank, within the send limit. */
export const validEditText = (text: unknown): text is string => typeof text === 'string' && text.trim() !== '' && text.length <= maxSendLength;

/**
 * The message `messageRef` of the listed chat `chatRef` as an edit target, re-derived from the encrypted history (live and
 * unexpired only). Another sender's message, an unknown ref or an attachment message (`attachment`: it holds an attachment
 * record, attachments.ts; a caption is not editable) are all null (refused whole).
 */
export function findEditTarget(history: Pick<MessageSearch, 'transcript'>, chatRef: string, messageRef: string, ownAci: string, now: number,
  attachment: (messageRef: string) => boolean): EditTarget {
  const t = history.transcript(chatRef, messageRef), m = t && t.focus >= 0 ? t.messages[t.focus] ?? null : null;
  if (!m || m.messageRef !== messageRef || !m.outgoing || m.id !== messageKey(ownAci, m.at) || attachment(m.messageRef)) return null;
  return editableNow(m, ownAci, now) ? Object.freeze({ id: m.id, at: m.at }) : 'expired';
}

/**
 * Receiver-side: applies a peer's decrypted edit to ITS OWN message in `conversationId` (author = the envelope's sender).
 * `applied` when the text changed; `unchanged` when the sender holds no such live message here, or it is an older edit or a
 * replay; `dropped` when the producer's rule refuses it (outside the 24 h document window, a blank body) or no history is open.
 */
export async function applyPeerEdit(history: Partial<Pick<MessageSearch, 'editMessage'>> | null, conversationId: string, senderAci: string, doc: PeerEdit)
  : Promise<'applied' | 'unchanged' | 'dropped'> {
  if (!history?.editMessage || !editInWindow(doc.timestamp, doc.targetTimestamp) || doc.body.trim() === '') return 'dropped';
  const changed = await history.editMessage(conversationId, messageKey(senderAci, doc.targetTimestamp), doc.body.slice(0, maxSendLength), doc.timestamp, false);
  return changed ? 'applied' : 'unchanged';
}
