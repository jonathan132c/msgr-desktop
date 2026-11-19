import { messageKey } from './account-sync-reducers.js';
import type { ChatMember } from './chats.js';
import { decodePeerDocument } from './messages-codec.js';
import type { Outbound } from './messages-progress.js';
import type { Mailbox } from './outbox.js';
import type { MessageInput, MessageSearch } from './search.js';

type SentEntry = Readonly<{ id: string; destinationAci: string; group?: true }>;
function textTarget(own: string, members: readonly ChatMember[], entry: SentEntry): Pick<MessageInput, 'conversationId' | 'id'> | null {
  const stamp = /^message-(?:group-)?(\d+)-\d+$/.exec(entry.id), timestamp = Number(stamp?.[1]);
  if (!stamp || !Number.isSafeInteger(timestamp)) return null;
  const m = members.find((m) => entry.group === true ? m.groupId === entry.destinationAci : m.aci === entry.destinationAci);
  return m ? { conversationId: m.id, id: messageKey(own, timestamp) } : null;
}

/** MSGR-14.25-DESKTOP: a relay 200 (not an enqueue/IPC answer) acknowledges a locally authored text. Resolve its
 * history target from the durable outbox identity, so an offline backlog still settles after restart or correction-cache
 * eviction. Known non-text documents (receipts, typing, sender-key hand-offs, edits) need no history lookup or write.
 * The history owns the persisted sending marker and refuses to revive a deleted or expired row. Nothing logs. */
export async function acknowledgeText(history: Partial<Pick<MessageSearch, 'markSent'>> | null, own: string,
  members: () => readonly ChatMember[], entry: SentEntry, item?: Outbound): Promise<void> {
  if (!history?.markSent) return;
  if (item) {
    const doc = Buffer.from(item.doc, 'base64');
    try { if (decodePeerDocument(doc)?.kind !== 'text') return; } finally { doc.fill(0); }
  }
  const target = textTarget(own, members(), entry);
  if (target) await history.markSent(target.conversationId, target.id);
}

/** A crash can land the outbox's sent write before the message lane clears its marker. Startup also recovers a 200
 * received before the message consumer attached. Only the bounded, durably sent history is used; pending is never acked.
 * Ciphertext-only history includes receipts: batch candidates so absent text targets cannot multiply history scans. */
export async function recoverSentTexts(history: Partial<Pick<MessageSearch, 'markSentBatch'>> | null, own: string,
  members: () => readonly ChatMember[], mailbox: Partial<Pick<Mailbox, 'history'>> | null): Promise<void> {
  if (!history?.markSentBatch) return;
  const targets: Pick<MessageInput, 'conversationId' | 'id'>[] = [], listed = members();
  for (const entry of mailbox?.history?.().sent ?? []) {
    const target = entry.state === 'sent' ? textTarget(own, listed, entry) : null;
    if (target) targets.push(target);
  }
  if (targets.length > 0) await history.markSentBatch(targets);
}
