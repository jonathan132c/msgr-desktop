import type { Chats } from './chats.js';
import type { LinkPreviews } from './link-preview.js';
import { messageLinks } from './links.js';
import type { MessageSearch } from './search.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The link preview capabilities (MSGR-14.16-DESKTOP), reached only through dispatchCapability(); no URL ever crosses IPC in
 * either direction (the renderer already owns the draft text it sends):
 *   - preview.generate {ref, text} -> {state ready | failed | off | none | cancelled, title, description}: the user's explicit
 *     Generate preview for the draft of the listed chat `ref`; link-preview.ts decides everything (the synced setting, the
 *     first https link, a direct chat) and stages the card in main-process memory for the next messages.send of that chat;
 *   - preview.cancel {ref} -> {done}: Remove / Escape / a chat switch drops the staged card and aborts its fetch;
 *   - preview.card {chatRef, messageRef} -> {state card | none, title, description, index}: a STORED card of one live message
 *     of a listed chat (search.ts quotable(), which leaves the transcript() frame alone), as plain text, and `index` = its
 *     link's index in the message's text (for the existing messages.openUrl, which re-derives the URL itself); -1 / '' when
 *     the message has no card or its card names nothing (no title and no description).
 * Generation must match the listed chat's authoritative saved draft exactly. URLs are derived from that saved value by
 * link-preview.ts, never from an independent renderer URL. One allowance per boundary per second (monotonic clock), reserved
 * before generation starts: concurrent calls, cancellation, changed text and other chats cannot bypass it. Throttling answers
 * failed without detail. Every ref is re-derived; an unknown ref or draft mismatch refuses the whole call. Nothing logs.
 */
const isRef = (v: string) => /^[0-9a-f]{32}$/.test(v);
const refused = () => new Error('preview refused');
const minGenerateIntervalMs = 1000;

export function linkPreviewBoundary(previews: () => LinkPreviews, search: () => MessageSearch, chats: () => Chats,
  draft: (ref: string) => string | null, now: () => number,
  /** MSGR-33.11-DESKTOP: a LOCKED chat's stored card is refused whole (its message is never read). */
  locked: (chatRef: string) => boolean = () => false)
  : CapabilityHandlersFor<'preview.generate' | 'preview.cancel' | 'preview.card'> {
  let last = Number.NEGATIVE_INFINITY;
  return Object.freeze({
    'preview.generate': async ({ ref, text }: { ref: string; text: string }) => {
      if (!isRef(ref) || !chats().rows().some((r) => r.ref === ref)) throw refused();
      const saved = draft(ref);
      if (saved === null || saved !== text) throw refused();
      const at = now();
      if (!Number.isFinite(at) || at - last < minGenerateIntervalMs) return { schemaVersion: 1, state: 'failed', title: '', description: '' };
      last = at;
      const a = await previews().generate(ref, saved);
      return { schemaVersion: 1, state: a.state, title: a.title, description: a.description };
    },
    'preview.cancel': ({ ref }: { ref: string }) => {
      if (!isRef(ref)) throw refused();
      previews().cancel(ref);
      return { schemaVersion: 1, done: true };
    },
    'preview.card': ({ chatRef, messageRef }: { chatRef: string; messageRef: string }) => {
      if (!isRef(chatRef) || !isRef(messageRef) || !chats().rows().some((r) => r.ref === chatRef) || locked(chatRef)) throw refused();
      // One stored message, read without re-framing the open transcript (a card ask never evicts messages.open's frame). A
      // view-once message (an attachment, never asked for a card) is not readable here and is refused like an unknown one.
      const m = search().quotable(chatRef, messageRef);
      if (m === null || m.messageRef !== messageRef) throw refused();
      const p = m.preview ?? null, index = p === null ? -1 : messageLinks(m.text).findIndex((l) => l.url === p.url);
      // A card that names nothing (no title, no description) is no card: never an empty link in the bubble.
      if (p === null || index < 0 || ((p.title ?? '') === '' && (p.description ?? '') === '')) return { schemaVersion: 1, state: 'none', title: '', description: '', index: -1 };
      return { schemaVersion: 1, state: 'card', title: p.title ?? '', description: p.description ?? '', index };
    },
  });
}
