import type { MessageSearch } from './search.js';

/**
 * The production `live` port of attachments.ts (split out unchanged for its size gate, MSGR-14.14-DESKTOP; attachments.ts re-exports
 * it, so callers are unchanged): `messageRef` is the focused message of one chat the list shows now, in its live history
 * (a deleted or expired message is never there). ponytail: one transcript lookup per listed chat (an explicit Save / Try
 * again only); a messageRef -> chat index if that ever shows up in a profile.
 */
export function liveMessage(search: Pick<MessageSearch, 'transcript'>, chats: { rows(): readonly { ref: string }[] }, messageRef: string): boolean {
  return chats.rows().some((r) => { const t = search.transcript(r.ref, messageRef); return t !== null && t.focus >= 0 && t.messages[t.focus]?.messageRef === messageRef; });
}
