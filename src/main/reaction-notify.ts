import type { ChatMember } from './chats.js';
import type { PeerReaction } from './messages-codec.js';
import { unknownLabel } from './quotes.js';
import { messageRef, type MessageSearch } from './search.js';

/**
 * Reaction notifications (MSGR-19.6-DESKTOP), main process only; pure policy over injected ports. messages.ts hands over every
 * decrypted 1:1 peer reaction with applyPeerReaction()'s outcome (after authorize-before-decrypt); this decides, composes and
 * routes the notification:
 *   - WHO: only an `applied` add (never a remove, a replay / older one (`unchanged`) or a `dropped` one), only by a peer (never
 *     this account), only to a message whose author is THIS account. The target is RE-DERIVED from the encrypted history (a
 *     live, outgoing, non-system message <own aci>:<targetTimestamp> of the peer's listed direct chat), never read from the
 *     relayed document beyond its timestamp. So a peer reacting to its own message, or this account's own reaction (the send
 *     lane and the phone's sentSync never reach here), notifies nobody. MSGR-11.196-DESKTOP: the target is read through
 *     search.ts quotable() (one message over the chat's cached derive, as pins.ts does), never transcript(): no 200-message
 *     window is built per applied reaction, so messages.open's single cached window is never replaced. quotable() also
 *     excludes a view-once message; in production an own (outgoing) message is never view-once (messages.ts record() marks
 *     only received rows, this computer's sends and the history import write viewOnce false), so the notified set is
 *     unchanged, and a view-once target, should one ever exist, notifies nothing (a "liked your photo" for a view-once
 *     picture would be the leakier choice; quotes and pins exclude it the same way).
 *   - WHAT: title = the reactor's name by quotes.ts's direct-chat rule (the chat's synced title, else Unknown); body
 *     "<name> liked your comment" for a text, "... photo" for an image attachment, "... file" for any other attachment (the
 *     kind read from the target's own sealed attachment record, attachments.ts attachmentKind, never from the reaction).
 *   - WHERE: decided at emit time. The window unfocused (hidden, minimized or another app in front): ONE OS notification through
 *     the injected `notify` port (main.ts: Electron's main-process Notification). Focused: ONE pending item for the renderer's
 *     in-window toast (notify.next, notify-boundary.ts), which drops it when that chat is on screen. An item goes to exactly one
 *     surface, so it is never repeated on the other; at most maxPendingNotes wait (oldest dropped), cleared by reset() (a wipe).
 * Any doubt (no history, an unreadable record, an unlisted chat) notifies nothing. Nothing here logs.
 */
export const maxPendingNotes = 8;
export type ReactionNoun = 'comment' | 'photo' | 'file';
export const reactionBody = (name: string, noun: ReactionNoun) => `${name} liked your ${noun}`;
export type PendingNote = Readonly<{ ref: string; title: string; body: string }>;
export type ReactionOutcome = 'applied' | 'unchanged' | 'dropped';
export interface ReactionNotifyPorts {
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** The encrypted history (search.ts; quotable() only, never a transcript window), or null. */
  history(): Pick<MessageSearch, 'quotable'> | null;
  /** The message's attachment kind from its sealed record (attachments.ts attachmentKind): null = no attachment (a text); throws on an unreadable one. */
  attachmentKind(messageRef: string): 'image' | 'file' | null;
  /** The app window is focused and shown (main.ts: BrowserWindow focus / visibility). */
  focused(): boolean;
  /** Shows one OS notification (main.ts: Electron Notification); never called while focused. */
  notify(title: string, body: string): void;
}
export interface ReactionNotifier {
  /** messages.ts receive: a peer's decrypted 1:1 reaction in `conversationId` and applyPeerReaction()'s outcome. Never throws. */
  reacted(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, outcome: ReactionOutcome): void;
  /** The oldest pending in-window item, taken (so never delivered twice), or null. */
  next(): PendingNote | null;
  /** Drops every pending item (a wipe). */
  reset(): void;
}

export function createReactionNotifier(ports: ReactionNotifyPorts): ReactionNotifier {
  const pending: PendingNote[] = [];
  /** The title and body for this reaction, or null when it must not notify. */
  const compose = (conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction): PendingNote | null => {
    if (doc.remove || senderAci === ownAci || doc.targetAuthorAci !== ownAci) return null;
    const m = ports.members().find((x) => x.id === conversationId && x.row.kind === 'direct' && x.aci === senderAci), history = ports.history();
    if (!m || !history) return null;
    const id = `${ownAci}:${doc.targetTimestamp}`, target = history.quotable(m.row.ref, messageRef(conversationId, id));
    if (!target || target.id !== id || !target.outgoing || target.system !== null) return null;
    const kind = ports.attachmentKind(target.messageRef), name = m.row.title || unknownLabel;
    return Object.freeze({ ref: m.row.ref, title: name, body: reactionBody(name, kind === 'image' ? 'photo' : kind === 'file' ? 'file' : 'comment') });
  };
  return Object.freeze({
    reacted(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, outcome: ReactionOutcome) {
      if (outcome !== 'applied') return;
      try {
        const note = compose(conversationId, senderAci, ownAci, doc);
        if (!note) return;
        if (!ports.focused()) { ports.notify(note.title, note.body); return; }
        pending.push(note);
        if (pending.length > maxPendingNotes) pending.shift();
      } catch { /* fail closed: no notification */ }
    },
    next: () => pending.shift() ?? null,
    reset() { pending.length = 0; },
  });
}
