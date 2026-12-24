import type { ChatMember } from './chats.js';
import type { PeerReaction } from './messages-codec.js';
import { unknownLabel } from './quotes.js';
import { lockedNotificationBody } from './screenshot-security.js';
import { lockedNotificationTitle } from './app-lock-security.js';
import { messageRef, type MessageSearch } from './search.js';

/**
 * Reaction notifications (MSGR-19.6-DESKTOP), main process only; pure policy over injected ports. messages.ts hands over every
 * decrypted 1:1 peer reaction with applyPeerReaction()'s outcome (after authorize-before-decrypt); this decides, composes and
 * routes the notification:
 *   - WHO: only an `applied` add (never a remove, a replay / older one (`unchanged`) or a `dropped` one), only by a peer (never
 *     this account), only to a message whose author is THIS account. The target is RE-DERIVED from the encrypted history (a
 *     live, outgoing, non-system message <own aci>:<targetTimestamp> of the peer's listed direct chat), never read from the
 *     relayed document beyond its timestamp. So a peer reacting to its own message, or this account's own reaction (the send
 *     lane and the phone's sentSync never reach here), notifies nobody.
 *   - WHAT: title = the reactor's name by quotes.ts's direct-chat rule (the chat's synced title, else Unknown); body
 *     "<name> liked your comment" for a text, "... photo" for an image attachment, "... file" for any other attachment (the
 *     kind read from the target's own sealed attachment record, attachments.ts attachmentKind, never from the reaction).
 *   - WHERE: decided at emit time. The window unfocused (hidden, minimized or another app in front): ONE OS notification through
 *     the injected `notify` port (main.ts: Electron's main-process Notification). Focused: ONE pending item for the renderer's
 *     in-window toast (notify.next, notify-boundary.ts), which drops it when that chat is on screen. An item goes to exactly one
 *     surface, so it is never repeated on the other; at most maxPendingNotes wait (oldest dropped), cleared by reset() (a wipe).
 *   - MSGR-33.14-DESKTOP cancel(refs): the `notify` port may answer a handle ({close()}); the last maxTrackedHandles handles are
 *     kept by the chat row ref they were shown for, and cancel() closes those of the given rows and drops their pending in-window
 *     items (a wiped group's notifications; group-wipe.ts). A handle that throws on close changes nothing else.
 * Any doubt (no history, an unreadable record, an unlisted chat) notifies nothing. Nothing here logs.
 */
export const maxPendingNotes = 8, maxTrackedHandles = 32;
export type ReactionNoun = 'comment' | 'photo' | 'file';
export const reactionBody = (name: string, noun: ReactionNoun) => `${name} liked your ${noun}`;
export type PendingNote = Readonly<{ ref: string; title: string; body: string }>;
export type ReactionOutcome = 'applied' | 'unchanged' | 'dropped';
export interface ReactionNotifyPorts {
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** The encrypted history (search.ts), or null. */
  history(): Pick<MessageSearch, 'quotable'> | null;
  /** The message's attachment kind from its sealed record (attachments.ts attachmentKind): null = no attachment (a text); throws on an unreadable one. */
  attachmentKind(messageRef: string): 'image' | 'file' | null;
  /** MSGR-16.7-DESKTOP, REQUIRED: the direct chat is muted (or its level could not be read) NOW; true notifies nothing. */
  muted(member: ChatMember): boolean;
  /** The app window is focused and shown (main.ts: BrowserWindow focus / visibility). */
  focused(): boolean;
  /** Shows one OS notification (main.ts: Electron Notification); never called while focused. MSGR-33.14-DESKTOP: it may answer the shown notification's handle. */
  notify(title: string, body: string): void | { close(): void };
  /** MSGR-33.11-DESKTOP: the chat is LOCKED now (screenshot-lock.ts); its notification body is "New message". A throw notifies nothing. */
  locked?(member: ChatMember): boolean;
  /** MSGR-16.2-DESKTOP: the whole app is LOCKED now (app-lock.ts): the title is "Messenger" too, so no name leaves a locked app. A throw counts as locked. */
  generic?(): boolean;
}
export interface ReactionNotifier {
  /** messages.ts receive: a peer's decrypted 1:1 reaction in `conversationId` and applyPeerReaction()'s outcome. Never throws. */
  reacted(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, outcome: ReactionOutcome): void;
  /** The oldest pending in-window item, taken (so never delivered twice), or null. */
  next(): PendingNote | null;
  /** Drops every pending item and closes every tracked OS notification (a wipe, unlink or idle expiry). */
  reset(): void;
  /** MSGR-33.14-DESKTOP: closes the OS notifications shown for the chat rows `refs` and drops their pending in-window items. Never throws. */
  cancel(refs: readonly string[]): void;
}

export function createReactionNotifier(ports: ReactionNotifyPorts): ReactionNotifier {
  let pending: PendingNote[] = [];
  const shown: { ref: string; handle: { close(): void } }[] = [];
  const close = (entry: (typeof shown)[number]) => { try { entry.handle.close(); } catch { /* a notification already gone */ } };
  /** The title and body for this reaction, or null when it must not notify. */
  const compose = (conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction): PendingNote | null => {
    if (doc.remove || senderAci === ownAci || doc.targetAuthorAci !== ownAci) return null;
    const m = ports.members().find((x) => x.id === conversationId && x.row.kind === 'direct' && x.aci === senderAci), history = ports.history();
    if (!m || !history) return null;
    // MSGR-16.7-DESKTOP: a MUTED direct chat shows neither an OS notification nor an in-window item; a doubt (a throw) is muted. Reactions are direct-only, so mentions-only never applies.
    let silenced = true;
    try { silenced = ports.muted(m) !== false; } catch { silenced = true; }
    if (silenced) return null;
    // MSGR-11.196-DESKTOP: use the indexed message lookup so another chat's cached transcript stays in place.
    const id = `${ownAci}:${doc.targetTimestamp}`, target = history.quotable(m.row.ref, messageRef(conversationId, id));
    if (!target || target.id !== id || !target.outgoing || target.system !== null) return null;
    const kind = ports.attachmentKind(target.messageRef), name = m.row.title || unknownLabel;
    let generic = false;
    try { generic = ports.generic?.() === true; } catch { generic = true; }
    if (generic) return Object.freeze({ ref: m.row.ref, title: lockedNotificationTitle, body: lockedNotificationBody });
    // MSGR-33.11-DESKTOP: a LOCKED chat's notification (OS or in-window) says only "New message": no name, emoji or message kind in the body.
    if (ports.locked?.(m) === true) return Object.freeze({ ref: m.row.ref, title: name, body: lockedNotificationBody });
    return Object.freeze({ ref: m.row.ref, title: name, body: reactionBody(name, kind === 'image' ? 'photo' : kind === 'file' ? 'file' : 'comment') });
  };
  return Object.freeze({
    reacted(conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, outcome: ReactionOutcome) {
      if (outcome !== 'applied') return;
      try {
        const note = compose(conversationId, senderAci, ownAci, doc);
        if (!note) return;
        if (!ports.focused()) {
          const handle = ports.notify(note.title, note.body);
          if (handle && typeof handle.close === 'function') { shown.push({ ref: note.ref, handle }); if (shown.length > maxTrackedHandles) shown.shift(); }
          return;
        }
        pending.push(note);
        if (pending.length > maxPendingNotes) pending.shift();
      } catch { /* fail closed: no notification */ }
    },
    next: () => pending.shift() ?? null,
    reset() { pending = []; for (const entry of shown.splice(0)) close(entry); },
    cancel(refs: readonly string[]) {
      const gone = new Set(refs);
      pending = pending.filter((p) => !gone.has(p.ref));
      for (let i = shown.length - 1; i >= 0; i--) {
        const entry = shown[i] as (typeof shown)[number];
        if (!gone.has(entry.ref)) continue;
        shown.splice(i, 1);
        close(entry);
      }
    },
  });
}
