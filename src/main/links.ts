/**
 * Message link policy (MSGR-14.15-DESKTOP), pure and single-owner. A message's text is split on whitespace; each word,
 * minus the punctuation that commonly wraps or ends it (a leading `(`, `[`, `<`, `"` or `'`; trailing `.,;:!?'">]`, and a
 * `)` only when it closes nothing inside the word), is a link only when it matches `linkGrammar` in full:
 *   - the scheme is http or https (any case); javascript:, file:, data:, ftp:, msgr: and every other scheme stay text;
 *   - the host is ASCII DNS labels (letters, digits, inner hyphens; no empty label), an optional port of at most 65535;
 *     no user name, password or `@` before the path, no IPv6 literal and no non-ASCII host (named gap: IDN hosts stay text);
 *     the final label is never all digits or a 0x hex number, which the URL parser would read as an IPv4 address (so
 *     `http://0x7f000001/` would show one host and open 127.0.0.1): every IPv4 form stays text (named gap, like IPv6);
 *   - the rest is printable ASCII without `"` or `\`, so no control, bidi, zero-width or whitespace character is in it;
 *   - at most maxLinkLength characters.
 * src/renderer/search.js mirrors messageLinks() verbatim for display only (test/fixtures/links/corpus.mjs pins both against
 * one corpus); it is never trusted. The main process re-derives the link from the stored message (links-boundary.ts) and
 * allowedLinkUrl() additionally requires the WHATWG URL parser to agree (http:/https:, a host, no credentials) before
 * anything reaches the OS. MSGR-14.16-DESKTOP: link-preview.ts picks a draft's first https link with the same two functions
 * (the only fetch of a link is that sending-side preview; opening a link fetches nothing). Nothing here logs.
 */
export const maxLinkLength = 2048;
export const linkGrammar = /^https?:\/\/(?!(?:[a-z0-9-]+\.)*(?:\d+|0x[0-9a-f]*)(?:[:/?#]|$))(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?::(\d{1,5}))?(?:[/?#][\x21\x23-\x5b\x5d-\x7e]*)?$/i;
export type MessageLink = Readonly<{ start: number; end: number; url: string }>;

const leading = '("\'<[', trailing = '.,;:!?\'">]';
const count = (s: string, c: string) => s.split(c).length - 1;

/** The links of one message's text, in order, with their UTF-16 offsets; every other character is plain text. */
export function messageLinks(text: string): readonly MessageLink[] {
  const found: MessageLink[] = [];
  for (const word of text.matchAll(/\S+/g)) {
    const w = word[0], at = word.index ?? 0;
    let s = 0, e = w.length;
    while (s < e && leading.includes(w[s] as string)) s++;
    // The parentheses are counted once; each trimmed `)` lowers the close count, so the trim is linear in the word.
    const opens = count(w.slice(s, e), '(');
    let closes = count(w.slice(s, e), ')');
    for (;;) {
      const last = w[e - 1] as string;
      if (e > s && trailing.includes(last)) e--;
      else if (e > s && last === ')' && opens < closes) { closes--; e--; } else break;
    }
    const core = w.slice(s, e), m = core.length <= maxLinkLength ? linkGrammar.exec(core) : null;
    if (m !== null && (m[1] === undefined || Number(m[1]) <= 65_535)) found.push(Object.freeze({ start: at + s, end: at + e, url: core }));
  }
  return Object.freeze(found);
}

/** The exact URL handed to the OS for a grammar link, or null: the WHATWG parser must agree it is a credential-free http(s) URL. */
export function allowedLinkUrl(link: string): string | null {
  if (link.length > maxLinkLength || !linkGrammar.test(link)) return null;
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.hostname === '' || url.username !== '' || url.password !== '') return null;
  return url.href.length <= maxLinkLength ? url.href : null;
}
