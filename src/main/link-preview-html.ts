/**
 * The link preview page parser (MSGR-14.16-DESKTOP; pure, single owner, loaded ONLY by media-worker.ts, so a hostile page is
 * read in the isolated media worker, never in the main process that holds the store and keys; test/link-preview-fetch.test.mjs
 * pins the single importer). The page is read as TEXT: no script runs, no DOM or WebView exists, nothing is fetched. One
 * forward scan (every skip moves forward, so the work is linear in the page, at most maxPageBytes) finds
 *   - the first <title> element's text, and the content of <meta property|name = og:title | twitter:title | og:description |
 *     description | twitter:description>;
 *   - comments and the content of script / style / noscript / template elements are skipped, never read as metadata.
 * The sending device decodes entities ONCE here, at ingest (content-schema.md "Link previews"): tags inside the title are
 * dropped, named (a small fixed set) and numeric references decoded, anything else kept literally; an invalid code point is
 * dropped. Each field is bounded to maxPreviewField code units so one reply stays bounded; the main process cleans and caps
 * it again (link-preview.ts cleanMeta). Nothing logs.
 */
export const maxPageBytes = 1_048_576, maxPreviewField = 1000;
export type PreviewMeta = Readonly<{ title: string | null; description: string | null }>;

const named: Readonly<Record<string, string>> = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™' });
/** One decoding pass: `&amp;lt;` becomes `&lt;`, never `<`. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (whole, ref: string) => {
    if (ref[0] !== '#') return named[ref.toLowerCase()] ?? whole;
    const cp = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
  });
}
const field = (raw: string | null): string | null => {
  if (raw === null) return null;
  // `[^<>]*` stops at the next `<` too, so a run of `<` with no `>` is scanned once (linear), never to the end per `<`.
  let s = decodeEntities(raw.replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (s.length > maxPreviewField) { s = s.slice(0, maxPreviewField); if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1); }
  return s === '' ? null : s;
};
const attributes = (tag: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = (m[1] as string).toLowerCase();
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
};
const skipped = new Set(['script', 'style', 'noscript', 'template']);

/** The page's title and description as plain text (null when absent), from at most maxPageBytes of `bytes`. */
export function parsePreviewHtml(bytes: Uint8Array): PreviewMeta {
  const html = new TextDecoder('utf-8').decode(bytes.subarray(0, maxPageBytes));
  // ASCII-only lowercasing keeps every index of `html` valid in `lower`.
  const lower = html.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  const meta = new Map<string, string>();
  let title: string | null = null, i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open < 0) break;
    if (lower.startsWith('<!--', open)) { const end = html.indexOf('-->', open + 4); i = end < 0 ? html.length : end + 3; continue; }
    const close = html.indexOf('>', open + 1);
    if (close < 0) break;
    const name = /^<([a-z][a-z0-9-]*)/.exec(lower.slice(open, Math.min(close, open + 32)))?.[1];
    i = close + 1;
    if (name === undefined) continue;
    if (skipped.has(name)) { const end = lower.indexOf(`</${name}`, i); i = end < 0 ? html.length : end; continue; }
    if (name === 'title' && title === null) {
      const end = lower.indexOf('</title', i);
      title = html.slice(i, end < 0 ? html.length : end);
      i = end < 0 ? html.length : end;
      continue;
    }
    if (name === 'meta') {
      const attrs = attributes(html.slice(open + 5, close));
      const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase(), content = attrs.get('content');
      if (content !== undefined && key !== '' && !meta.has(key)) meta.set(key, content);
    }
  }
  const pick = (...keys: string[]) => { for (const k of keys) { const v = field(meta.get(k) ?? null); if (v !== null) return v; } return null; };
  return Object.freeze({ title: pick('og:title', 'twitter:title') ?? field(title), description: pick('og:description', 'description', 'twitter:description') });
}
