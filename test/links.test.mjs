// MSGR-14.15-DESKTOP: the main process's message-link policy (src/main/links.ts, compiled dist) over the shared corpus
// (fixtures/links/corpus.mjs; test/links-ui.test.mjs runs the SAME cases through the verbatim renderer). Allowed web links
// are found at their exact offsets and pass allowedLinkUrl(); hostile and malformed text holds no link, and allowedLinkUrl()
// refuses every hostile form even when handed to it directly (the renderer is never trusted to have filtered it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { allowedLinkUrl, linkGrammar, maxLinkLength, messageLinks } from '../dist/main/links.js';
import { allowed, hostile } from './fixtures/links/corpus.mjs';

test('allowed web links are found, in order, at their exact offsets, and each passes allowedLinkUrl as its parsed href', () => {
  for (const c of allowed) {
    const found = messageLinks(c.text);
    assert.deepEqual(found.map((l) => l.url), c.links, c.name);
    for (const l of found) {
      assert.equal(c.text.slice(l.start, l.end), l.url, `${c.name}: offsets`);
      assert.equal(allowedLinkUrl(l.url), new URL(l.url).href, `${c.name}: ${l.url}`);
      assert.match(allowedLinkUrl(l.url), /^https?:\/\/[^/@]+\//, `${c.name}: an http(s) URL with a host and no credentials`);
    }
  }
});

test('hostile and malformed text holds no link, and allowedLinkUrl refuses each form handed to it directly', () => {
  for (const c of hostile) {
    assert.deepEqual(messageLinks(c.text), [], c.name);
    assert.equal(allowedLinkUrl(c.text), null, c.name);
    for (const word of c.text.split(/\s+/)) assert.equal(allowedLinkUrl(word), null, `${c.name}: ${JSON.stringify(word).slice(0, 60)}`);
  }
});

test('allowedLinkUrl needs the grammar AND the URL parser: schemes, credentials, length and type confusion are refused', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'http://', 'https://u:p@h.example/', 'mailto:a@b.example', 'about:blank',
    'chrome://settings', 'devtools://devtools', ' https://example.com', 'https://example.com ', `https://example.com/${'x'.repeat(maxLinkLength)}`]) {
    assert.equal(allowedLinkUrl(url), null, url.slice(0, 60));
  }
  assert.equal(allowedLinkUrl(`https://example.com/${'x'.repeat(maxLinkLength - 20)}`), `https://example.com/${'x'.repeat(maxLinkLength - 20)}`, 'the bound is inclusive');
  assert.equal(linkGrammar.global, false, 'a stateless grammar (no lastIndex carried between calls)');
});

test('a link is only ever found in a word: whitespace of any kind ends it and is never part of it', () => {
  const text = 'a\thttps://one.example\nhttps://two.example\u00a0https://three.example\u2028https://four.example';
  assert.deepEqual(messageLinks(text).map((l) => l.url), ['https://one.example', 'https://two.example', 'https://three.example', 'https://four.example']);
});

test('the renderer mirrors the main-process grammar verbatim (same expression, bound and punctuation sets)', async () => {
  const [main, ...renderers] = await Promise.all(['src/main/links.ts', 'src/renderer/search.js', 'src/renderer/preview.js'].map((p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8')));
  const grammar = (s) => s.match(/const linkGrammar = (\/.*\/i);/)?.[1];
  assert.ok(grammar(main), 'links.ts declares the grammar');
  assert.equal(String(linkGrammar), grammar(main));
  for (const renderer of renderers) {
    assert.equal(grammar(renderer), grammar(main));
    for (const decl of [/maxLinkLength = 2048;/, /const leading = '\("\\'<\[', trailing = '\.,;:!\?\\'">\]';/, /Number\(m\[1\]\) <= 65_535/]) {
      assert.match(main, decl); assert.match(renderer, decl);
    }
  }
});
