'use strict';
// Emoji-only messages (MSGR-14.28-DESKTOP). A message whose text is only 1 or 2 emoji (counted as grapheme clusters, so a
// ZWJ sequence, a skin-tone variant, a flag or a keycap is ONE emoji; whitespace ignored) renders at twice the regular text
// size with no bubble background; 3 or more, or any other non-whitespace character, renders as a regular bubble. search.js
// asks mark() for every plain text row it builds (bubble()) and again whenever the in-place re-derive rewrites a kept row's
// text (an edit), so the row's data-emoji-only ("1" | "2", absent otherwise) always follows its current text; workspace.css
// reads that attribute. A row with a quote or an attachment is never emoji-only (search.js passes plain false).
// The emoji grammar is src/main/reactions.ts emojiShape mirrored verbatim (validEmoji: one pictograph with its presentation
// selector or skin tone, ZWJ chains, regional-indicator pairs, keycaps, tag sequences; a lone regional indicator is not an
// emoji), including its 64-byte UTF-8 bound per cluster; test/emoji-only.test.mjs pins the two against each other.
// It holds NO authority (no bridge, network or storage) and writes only the row's dataset. Its one global,
// window.msgrEmojiOnly, is frozen, non-writable and non-configurable; it is loaded before search.js.
(() => {
  const piece = '(?!\\p{Regional_Indicator})(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation})(?:\\uFE0F|\\p{Emoji_Modifier})?';
  const emojiShape = new RegExp(`^(?:\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|${piece}(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?(?:\\u200D${piece})*)$`, 'u');
  const maxEmojiBytes = 64, space = /^\s+$/u, graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const utf8 = (s) => { let n = 0; for (const c of s) { const p = c.codePointAt(0); n += p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4; } return n; };
  /** The number of emoji when every non-whitespace grapheme cluster of `text` is one emoji; 0 otherwise (also for none).
   *  Counting stops at 3 (MSGR-11.193-DESKTOP): mark() treats every count of 3 or more alike, so once three emoji are found
   *  the rest of the text is neither segmented nor checked, and any text of 3 emoji followed by anything reads 3. */
  const emojiOnlyCount = (text) => {
    if (typeof text !== 'string') return 0;
    let n = 0;
    for (const { segment } of graphemes.segment(text)) {
      if (space.test(segment)) continue;
      if (utf8(segment) > maxEmojiBytes || !emojiShape.test(segment)) return 0;
      n += 1;
      if (n > 2) return 3;
    }
    return n;
  };
  /** Tags `node` data-emoji-only "1" / "2" when it is a plain text row of 1 or 2 emoji, else removes the tag (written only on change). */
  const mark = (node, text, plain) => {
    const n = plain === true ? emojiOnlyCount(text) : 0, want = n === 1 || n === 2 ? String(n) : '';
    if ((node.dataset.emojiOnly ?? '') === want) return;
    if (want === '') delete node.dataset.emojiOnly; else node.dataset.emojiOnly = want;
  };
  Object.defineProperty(window, 'msgrEmojiOnly', { value: Object.freeze({ emojiOnlyCount, mark }), writable: false, enumerable: false, configurable: false });
})();
