// TEST BUILD ONLY (MSGR-14.15-DESKTOP): the ONE message-link corpus both sides are pinned against. test/links.test.mjs runs
// it through the main process's src/main/links.ts (messageLinks + allowedLinkUrl, compiled dist) and test/links-ui.test.mjs
// through the verbatim renderer src/renderer/search.js, so the grammar the renderer mirrors for display cannot drift from
// the one the main process enforces: a case listed here is asserted on BOTH sides. Each case is a message text and the
// exact link substrings it holds, in order ([] = the whole text stays plain).

/** Message texts whose links are allowed web links (each is opened as `new URL(link).href`). */
export const allowed = Object.freeze([
  { name: 'bare https link', text: 'https://example.com', links: ['https://example.com'] },
  { name: 'http link in a sentence, trailing period', text: 'see http://example.org/a/b?q=1&r=2#frag.', links: ['http://example.org/a/b?q=1&r=2#frag'] },
  { name: 'wrapped in parentheses, with a balanced pair inside', text: 'docs (https://en.wikipedia.org/wiki/Foo_(bar)) here',
    links: ['https://en.wikipedia.org/wiki/Foo_(bar)'] },
  { name: 'upper-case scheme and host, a port', text: 'HTTPS://Example.COM:8443/X', links: ['HTTPS://Example.COM:8443/X'] },
  { name: 'two links and punctuation', text: 'a https://a.example, b "http://b.example/c"! end', links: ['https://a.example', 'http://b.example/c'] },
  { name: 'an @ in the path is not a credential', text: 'https://social.example/@quokka', links: ['https://social.example/@quokka'] },
  { name: 'surplus closing parentheses are trimmed, the balanced pair kept', text: '(see https://x.example/a_(b))))))',
    links: ['https://x.example/a_(b)'] },
  { name: 'digit-led labels with a non-numeric final label', text: 'https://1password.example/x https://123.example',
    links: ['https://1password.example/x', 'https://123.example'] },
  { name: 'a link beside a hostile one on another line', text: 'ok https://ok.example/x\nnot javascript:alert(1) nor file:///etc/passwd',
    links: ['https://ok.example/x'] },
]);

/** Message texts that hold NO allowed link: every character stays plain, harmless text and nothing can be opened. */
export const hostile = Object.freeze([
  { name: 'javascript: scheme', text: 'javascript:alert(document.cookie)' },
  { name: 'javascript: with slashes', text: 'JaVaScRiPt://example.com/%0aalert(1)' },
  { name: 'file: URL', text: 'file:///etc/passwd' },
  { name: 'data: URL', text: 'data:text/html,<script>alert(1)</script>' },
  { name: 'custom app scheme', text: 'msgr://link?code=x vscode://file/etc/hosts smb://host/share' },
  { name: 'ftp scheme', text: 'ftp://example.com/file' },
  { name: 'credentials', text: 'https://user:pass@example.com/' },
  { name: 'user name only', text: 'https://user@example.com/' },
  { name: 'port trick into credentials', text: 'https://example.com:443@evil.example/' },
  { name: 'backslash authority confusion', text: 'https://example.com\\@evil.example/' },
  { name: 'NUL control character', text: 'https://exa\u0000mple.com/' },
  { name: 'escape control character in the path', text: 'https://example.com/\u001b[2J' },
  { name: 'bidi override in the path', text: 'https://example.com/‮gnp.exe' },
  { name: 'zero-width space in the host', text: 'https://exa​mple.com' },
  { name: 'non-ASCII host (named gap: IDN stays text)', text: 'https://exämple.com' },
  { name: 'over-long link', text: `https://${'a'.repeat(2040)}.com` },
  { name: 'scheme with no host', text: 'http://' },
  { name: 'empty label', text: 'https://a..b/' },
  { name: 'leading hyphen label', text: 'https://-a.example/' },
  { name: 'leading dot', text: 'https://.example' },
  { name: 'port out of range', text: 'https://example.com:99999/' },
  { name: 'IPv6 literal (named gap)', text: 'http://[::1]/' },
  // A numeric or hex final label makes the URL parser read the host as IPv4 (http://0x7f000001/ opens 127.0.0.1), so what
  // shows would not be what opens: every IPv4 form stays text (named gap, like IPv6).
  { name: 'hex host the parser normalizes to IPv4', text: 'http://0x7f000001/admin' },
  { name: 'decimal host the parser normalizes to IPv4', text: 'http://2130706433/' },
  { name: 'bare hex prefix final label', text: 'https://a.0x:80/' },
  { name: 'numeric final label after a DNS label', text: 'https://example.0x10/' },
  { name: 'dotted IPv4 (named gap)', text: 'http://127.0.0.1/ and HTTP://10.0.0.1:8080/x' },
  { name: 'quote breaking out of an attribute', text: 'https://example.com/"onmouseover=alert(1)' },
  { name: 'no scheme', text: 'www.example.com and example.com' },
  { name: 'scheme glued to a word', text: 'xhttps://example.com' },
  { name: 'only a scheme word', text: 'https: //example.com' },
]);
