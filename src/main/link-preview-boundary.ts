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
 *     of a listed chat (search.ts transcript()), as plain text, and `index` = its link's index in the message's text (for the
 *     existing messages.openUrl, which re-derives the URL itself); -1 / '' when the message has no card.
 * Every ref is re-derived; a malformed or unknown one refuses the whole call ('preview refused', no detail). Nothing logs.
 */
const isRef = (v: string) => /^[0-9a-f]{32}$/.test(v);
const refused = () => new Error('preview refused');

export function linkPreviewBoundary(previews: () => LinkPreviews, search: () => MessageSearch, chats: () => Chats)
  : CapabilityHandlersFor<'preview.generate' | 'preview.cancel' | 'preview.card'> {
  return Object.freeze({
    'preview.generate': async ({ ref, text }: { ref: string; text: string }) => {
      if (!isRef(ref)) throw refused();
      const a = await previews().generate(ref, text);
      return { schemaVersion: 1, state: a.state, title: a.title, description: a.description };
    },
    'preview.cancel': ({ ref }: { ref: string }) => {
      if (!isRef(ref)) throw refused();
      previews().cancel(ref);
      return { schemaVersion: 1, done: true };
    },
    'preview.card': ({ chatRef, messageRef }: { chatRef: string; messageRef: string }) => {
      if (!isRef(chatRef) || !isRef(messageRef) || !chats().rows().some((r) => r.ref === chatRef)) throw refused();
      const t = search().transcript(chatRef, messageRef), m = t !== null && t.focus >= 0 ? t.messages[t.focus] : undefined;
      if (m === undefined || m.messageRef !== messageRef) throw refused();
      const p = m.preview ?? null, index = p === null ? -1 : messageLinks(m.text).findIndex((l) => l.url === p.url);
      if (p === null || index < 0) return { schemaVersion: 1, state: 'none', title: '', description: '', index: -1 };
      return { schemaVersion: 1, state: 'card', title: p.title ?? '', description: p.description ?? '', index };
    },
  });
}
