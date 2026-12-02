import type { Chats } from './chats.js';
import { allowedLinkUrl, messageLinks } from './links.js';
import type { MessageSearch } from './search.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * messages.openUrl (MSGR-14.15-DESKTOP), reached only through dispatchCapability(): the renderer asks to open the
 * `index`-th link of one stored message, named by the opaque refs messages.open / messages.list gave it
 * {chatRef, messageRef, index}. The request carries NO URL: the handler re-derives everything here, in the main process,
 * and refuses the whole call ('links refused', no detail) unless
 *   - chatRef is a chat the chat list shows now (chats.ts rows; a message request or an unknown chat is refused),
 *   - messageRef is a live message of that chat in the encrypted history (search.ts transcript(); a deleted, expired or
 *     foreign message is refused),
 *   - the message's text has that many links (links.ts messageLinks(), the grammar the renderer mirrors), and
 *   - allowedLinkUrl() accepts the link (http/https, a host, no credentials, bounded length).
 * Only then is the parsed URL handed to the injected `open` port (main.ts binds shell.openExternal: the OS default
 * browser; the app window never navigates). A forged request can therefore only ever open a web link that is already
 * inside a listed chat's stored message, never a file, command or custom scheme. At most one open per minOpenIntervalMs
 * (`now` is monotonic): a renderer looping the call cannot flood the OS with browser tabs; a throttled or failed open
 * answers opened: false. Nothing logs the URL, the text or the refs.
 */
export const minOpenIntervalMs = 1000;
const isRef = (v: string) => /^[0-9a-f]{32}$/.test(v);
const refused = () => new Error('links refused');

/** One OS-browser budget for both stored-link surfaces. Callers still resolve their own live record. */
export function storedLinkOpener(open: (url: string) => Promise<void>, now: () => number) {
  let last = Number.NEGATIVE_INFINITY;
  return async (url: string) => {
    const at = now();
    if (at - last < minOpenIntervalMs) return false;
    last = at;
    try { await open(url); return true; } catch { return false; }
  };
}

export function linksBoundary(search: () => MessageSearch, chats: () => Chats, open: (url: string) => Promise<void>, now: () => number)
  : CapabilityHandlersFor<'messages.openUrl'> {
  return messageLinksBoundary(search, chats, storedLinkOpener(open, now));
}

export function messageLinksBoundary(search: () => MessageSearch, chats: () => Chats, open: (url: string) => Promise<boolean>)
  : CapabilityHandlersFor<'messages.openUrl'> {
  return Object.freeze({
    'messages.openUrl': async ({ chatRef, messageRef, index }: { chatRef: string; messageRef: string; index: number }) => {
      if (!isRef(chatRef) || !isRef(messageRef) || !Number.isSafeInteger(index) || index < 0) throw refused();
      if (!chats().rows().some((r) => r.ref === chatRef)) throw refused();
      const t = search().transcript(chatRef, messageRef);
      const m = t !== null && t.focus >= 0 ? t.messages[t.focus] : undefined;
      if (m === undefined || m.messageRef !== messageRef) throw refused();
      const link = messageLinks(m.text)[index];
      const url = link === undefined ? null : allowedLinkUrl(link.url);
      if (url === null) throw refused();
      return { schemaVersion: 1, opened: await open(url) };
    },
  });
}
