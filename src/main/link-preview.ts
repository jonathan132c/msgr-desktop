import { allowedLinkUrl, messageLinks } from './links.js';
import { maxSendLength, type PeerLinkPreview } from './messages-codec.js';
import { maxPreviewDescription, maxPreviewTitle, type StoredPreview } from './search.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Private link previews (MSGR-14.16-DESKTOP), the single owner of the policy and of the staged cards; main process only.
 * Follows the phone of record (msgr-ios docs/content-schema.md "Link previews", MSGR-5.13-IOS):
 *   - a card is built ONLY on the sending computer, only after an explicit Generate preview (preview.generate) and only while
 *     the account's synced "Generate link previews" setting (settings.linkPreviews) is on; unknown or unreadable = off;
 *   - its target is the draft's FIRST https link (previewTarget: links.ts messageLinks() + allowedLinkUrl(); an http link
 *     never gets a card); a group chat gets none (the published rule: group composers send plain text);
 *   - the page is fetched by link-preview-ports.ts (https only, every hop's resolved address validated before any byte is
 *     requested, <= 3 redirects, 10 s, 1 MiB) and parsed as TEXT only in the isolated media worker (link-preview-html.ts,
 *     purpose `preview`); the main process re-checks the reply and cleans it here (cleanMeta: control / format (zero-width,
 *     bidi) / private-use characters removed, whitespace collapsed, title <= 200 / description <= 300 code units), never
 *     parsing tags or decoding entities again;
 *   - at most ONE staged card per chat, in memory only: a newer generate replaces it, preview.cancel (Remove, Escape, a chat
 *     switch) drops it and aborts its fetch, and messages.send consumes it (take): it rides the text only when its url is
 *     still char-for-char the text's first https link. A send never waits for a fetch: one still running is aborted and the
 *     text goes plain. Every failure (refusal, timeout, worker failure) is a payload-free `failed` that never blocks a send;
 *   - a RECEIVED card is kept only when its url is one of the body's links (receivedCard), cleaned the same way; its image
 *     pointer is never fetched (named gap: this computer neither sends nor shows a card image), so neither the relay nor a
 *     receiving computer ever contacts the linked site.
 * Nothing here logs: no URL, host, title, description or text reaches a log or an error.
 */
export const maxRefs = 64;
export type PreviewState = 'ready' | 'failed' | 'off' | 'none' | 'cancelled';
export type PreviewAnswer = Readonly<{ state: PreviewState; title: string; description: string }>;
export type PageMeta = Readonly<{ title: string | null; description: string | null }>;
export interface PreviewPorts {
  /** The synced settings.linkPreviews switch; false when unknown or unreadable. */
  enabled(): boolean;
  /** Whether the chat list row `rowRef` is a DIRECT chat listed now; null when it is not a listed row at all (refused whole). */
  direct(rowRef: string): boolean | null;
  /** link-preview-ports.ts: the page's first bytes (validated fetch); rejects on any refusal or failure, or once `signal` aborts. */
  fetchPage(url: string, signal: AbortSignal): Promise<Uint8Array>;
  /** The isolated media worker's text-only parse (media-decoder.ts preview()); rejects on any worker failure. */
  parse(html: Uint8Array): Promise<PageMeta>;
}
export interface LinkPreviews {
  /** Builds the chat's card for the draft `text` (replacing any staged one); throws only on a malformed call or an unknown row. */
  generate(rowRef: string, text: string): Promise<PreviewAnswer>;
  /** Drops the chat's staged card and aborts its page request: Remove, Escape or a chat switch. */
  cancel(rowRef: string): void;
  /** messages.send: consumes the chat's staged card; the card only when its url is still the text's first https link. */
  take(rowRef: string, text: string): PeerLinkPreview | null;
  /** Drops every staged card (main.ts: the unlink / idle wipe). */
  reset(): void;
  stop(): void;
}

const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** The account's synced "Generate link previews" switch (settings.linkPreviews); off when unknown, unreadable or no store (fail closed). */
export function linkPreviewsOn(store: Pick<SyncStore, 'get'> | null): boolean {
  if (!store) return false;
  try { return readApplied(store)?.settings.linkPreviews === true; } catch { return false; }
}
/** The draft's first https link, exactly as it stands in the text (the card's url), or null. */
export function previewTarget(text: string): string | null {
  for (const link of messageLinks(text)) {
    const url = allowedLinkUrl(link.url);
    if (url !== null && url.startsWith('https:')) return link.url;
  }
  return null;
}
/** Plain metadata as every boundary after ingest keeps it: no control / format / private-use characters, whitespace collapsed, capped; '' -> null. */
export function cleanMeta(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  let s = v.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').replace(/\s+/gu, ' ').trim();
  if (s.length > max) { s = s.slice(0, max); if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1); s = s.trimEnd(); }
  return s === '' ? null : s;
}
/** The card as the history keeps it (no image pointer). */
export const storedCard = (p: PeerLinkPreview): StoredPreview => Object.freeze({ url: p.url, title: cleanMeta(p.title, maxPreviewTitle),
  description: cleanMeta(p.description, maxPreviewDescription) });
/** A received card, kept only when its url is char-for-char one of the body's links (else dropped; the text is always kept). */
export function receivedCard(body: string, p: PeerLinkPreview): StoredPreview | null {
  return messageLinks(body).some((l) => l.url === p.url) ? storedCard(p) : null;
}

type Slot = { id: number; url: string; controller: AbortController; card: PeerLinkPreview | null };
const answer = (state: PreviewState, title = '', description = ''): PreviewAnswer => Object.freeze({ state, title, description });

export function createLinkPreviews(ports: PreviewPorts): LinkPreviews {
  const slots = new Map<string, Slot>();
  let next = 0, stopped = false;
  const drop = (ref: string) => { const s = slots.get(ref); if (s) { slots.delete(ref); s.controller.abort(); } };
  return Object.freeze({
    async generate(rowRef: string, text: string): Promise<PreviewAnswer> {
      if (!isRef(rowRef) || typeof text !== 'string' || text.length > maxSendLength) throw new Error('preview refused');
      const direct = ports.direct(rowRef);
      if (direct === null) throw new Error('preview refused');
      drop(rowRef);
      if (stopped || !ports.enabled()) return answer('off');
      const url = previewTarget(text), target = url === null ? null : allowedLinkUrl(url);
      if (!direct || url === null || target === null) return answer('none');
      // One staged card per chat (and a bounded number of chats): the oldest slot gives way.
      while (slots.size >= maxRefs) { const oldest = slots.keys().next().value as string; drop(oldest); }
      const slot: Slot = { id: ++next, url, controller: new AbortController(), card: null };
      slots.set(rowRef, slot);
      const current = () => slots.get(rowRef) === slot;
      let meta: PageMeta;
      try {
        const page = await ports.fetchPage(target, slot.controller.signal);
        if (!current()) return answer('cancelled');
        try { meta = await ports.parse(page); } finally { page.fill(0); }
      } catch {
        if (!current()) return answer('cancelled');
        slots.delete(rowRef); return answer('failed');
      }
      if (!current()) return answer('cancelled');
      const title = cleanMeta(meta.title, maxPreviewTitle), description = cleanMeta(meta.description, maxPreviewDescription);
      // A page that names nothing has no card to show: the text goes plain.
      if (title === null && description === null) { slots.delete(rowRef); return answer('failed'); }
      slot.card = Object.freeze({ url, title, description, image: null });
      return answer('ready', title ?? '', description ?? '');
    },
    cancel(rowRef: string) {
      if (!isRef(rowRef)) throw new Error('preview refused');
      drop(rowRef);
    },
    take(rowRef: string, text: string): PeerLinkPreview | null {
      const slot = slots.get(rowRef);
      drop(rowRef);
      return slot?.card && typeof text === 'string' && previewTarget(text) === slot.card.url ? slot.card : null;
    },
    reset() { for (const ref of [...slots.keys()]) drop(ref); },
    stop() { stopped = true; for (const ref of [...slots.keys()]) drop(ref); },
  });
}
