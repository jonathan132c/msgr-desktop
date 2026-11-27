// MSGR-14.28-DESKTOP AC3: the emoji-counting logic, the SHIPPED dist/renderer/emoji-only.js evaluated verbatim in an isolated
// context (as index.html loads it before search.js), never a test-only copy. A ZWJ sequence and a skin-tone variant each count
// as ONE emoji (grapheme clusters, not code points); whitespace is ignored; any non-emoji, non-whitespace character makes the
// message regular (0). Its grammar mirrors src/main/reactions.ts validEmoji, so every single-cluster corpus entry must classify
// exactly as validEmoji does (the links.ts-mirror precedent: drift between the copies goes red here).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { validEmoji } from '../dist/main/reactions.js';

const source = await readFile(new URL('../dist/renderer/emoji-only.js', import.meta.url), 'utf8').catch(() => '');
const load = () => { const sandbox = { window: {} }; vm.runInNewContext(source, sandbox); return sandbox.window; };
const count = (text) => load().msgrEmojiOnly.emojiOnlyCount(text);

const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}', thumbsTone = '\u{1F44D}\u{1F3FD}';

test('MSGR-14.28 AC3 a ZWJ family emoji and a skin-tone variant each count as ONE emoji (grapheme clusters, not code points)', () => {
  assert.equal(count(family), 1, 'ZWJ family (7 code points)');
  assert.equal(count(thumbsTone), 1, 'thumbs up + medium skin tone (2 code points)');
  assert.equal(count(`${thumbsTone}${family}`), 2);
  assert.equal(count('\u{1F3F3}\u{FE0F}‍\u{1F308}'), 1, 'rainbow flag (VS16 + ZWJ)');
  assert.equal(count('❤️'), 1, 'red heart with its presentation selector');
  assert.equal(count('\u{1F1E9}\u{1F1EA}'), 1, 'a regional-indicator pair (flag)');
  assert.equal(count('1️⃣'), 1, 'a keycap');
  assert.equal(count('\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'), 1, 'a tag-sequence flag');
});

test('MSGR-14.28 AC3 whitespace is ignored and 3 or more emoji are counted (regular size is the renderer\'s 3+ rule)', () => {
  assert.equal(count('\u{1F44D} \u{1F44D}'), 2);
  assert.equal(count('  \u{1F602}\n'), 1);
  assert.equal(count('\u{1F602}\u{1F602}\u{1F602}'), 3);
});

test('MSGR-11.193 N2 counting stops at the third emoji: mark() treats 3 and more alike, so nothing past it is segmented or checked', () => {
  assert.equal(count('\u{1F44D}'.repeat(4)), 3, 'four emoji read 3');
  assert.equal(count('\u{1F602}\u{1F602}\u{1F602}x'), 3, 'three emoji, then anything: 3 (regular, as any 3+ count)');
  assert.equal(count('\u{1F602}\u{1F602}x'), 0, 'a non-emoji within the first three clusters still reads 0');
});

test('MSGR-14.28 AC3 any non-emoji, non-whitespace character makes the message regular (0)', () => {
  for (const text of ['x\u{1F44D}', '\u{1F44D}.', '\u{1F44D} ok', 'ok', '1', '#', '', '   ', '\u{1F1E9}', '\u{1F44D}\u{1F1E9}', '‍', '️', 42, null]) {
    assert.equal(count(text), 0, JSON.stringify(text));
  }
});

test('MSGR-14.28 AC3 the mirrored grammar classifies every single cluster exactly as reactions.ts validEmoji does', () => {
  const corpus = [family, thumbsTone, '\u{1F44D}', '\u{1F602}', '❤', '❤️', '\u{1F1E9}\u{1F1EA}', '\u{1F1E9}', '1️⃣', '#⃣',
    '\u{1F3F3}\u{FE0F}‍\u{1F308}', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', '©', '©️', 'a', '1', '#', '.', '\u{1F44D}\u{1F3FD}\u{1F3FD}',
    // A ZWJ chain past validEmoji's 64-byte bound: one grapheme, refused by both (fails toward regular).
    Array.from({ length: 10 }, () => '\u{1F468}').join('‍')];
  for (const c of corpus) {
    const clusters = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(c)].length;
    if (clusters !== 1) continue;
    assert.equal(count(c) === 1, validEmoji(c), `${JSON.stringify(c)}: emoji-only.js ${count(c)} vs validEmoji ${validEmoji(c)}`);
  }
});

test('MSGR-14.28 mark() tags only a plain row of 1 or 2 emoji, removes the tag otherwise, and writes only on change', () => {
  const { mark } = load().msgrEmojiOnly;
  let writes = 0;
  const data = {}, node = { dataset: new Proxy(data, { set: (t, k, v) => { writes++; t[k] = v; return true; }, deleteProperty: (t, k) => { writes++; delete t[k]; return true; } }) };
  mark(node, '\u{1F44D}', true); assert.deepEqual([data.emojiOnly, writes], ['1', 1]);
  mark(node, '\u{1F44D}', true); assert.equal(writes, 1, 'unchanged: nothing written');
  mark(node, '\u{1F44D}\u{1F44D}', true); assert.equal(data.emojiOnly, '2');
  mark(node, '\u{1F44D}\u{1F44D}\u{1F44D}', true); assert.equal('emojiOnly' in data, false, '3 emoji: regular');
  mark(node, '\u{1F44D}', true); mark(node, '\u{1F44D} ok', true); assert.equal('emojiOnly' in data, false, 'mixed text: regular');
  mark(node, '\u{1F44D}', true); mark(node, '\u{1F44D}', false); assert.equal('emojiOnly' in data, false, 'not a plain row (quote / attachment): regular');
});

test('MSGR-14.28 emoji-only.js adds exactly ONE frozen, non-writable global and holds no authority', () => {
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|msgr\.invoke|Storage|indexedDB/);
  const w = load();
  assert.deepEqual(Object.getOwnPropertyNames(w), ['msgrEmojiOnly']);
  const prop = Object.getOwnPropertyDescriptor(w, 'msgrEmojiOnly');
  assert.deepEqual([prop.writable, prop.configurable, Object.isFrozen(prop.value)], [false, false, true]);
});
