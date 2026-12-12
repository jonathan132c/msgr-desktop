// MSGR-16.5-DESKTOP AC2, measured in Electron (called by test/layout/probe.mjs after the workspace checks). Two windows
// built from the PRODUCTION windowPreferences(), differing ONLY in Chromium's default text size (webPreferences
// defaultFontSize: 16, the "Medium" default, and 24, "Very large"; the rem base the OS / browser text-size setting moves),
// load the production entrypoint, enter the Settings view through the real rail control and MEASURE every element's
// computed font size and the rendered height of shown headings: type must scale by exactly 24 / 16. The 16 px window
// then measures the Appearance previews' painted colours against the shared tokens in both html[data-theme] modes.
// Controlled state: the linked signal and the onboarding route (no bridge in these windows), as probe.mjs writes them.
// Every wait is bounded and named on its own signal (a renderer condition re-checked each animation frame).
// MSGR-6.11-DESKTOP: also a group chat's rows with their author line (authorScan), measured in both active themes.
// Not covered here: the native OS text-size controls themselves (a per-OS host observation).
import { BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import { windowPreferences } from '../../dist/main/security.js';
import { authorCheck, authorEmojiCheck, authorVerdict, contentHeight, emojiOnlyVerdict, rowTypingCheck, rowTypingVerdict, textSizes, widths } from './evidence.mjs';

const entry = fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url));

async function settingsWindow(defaultFontSize, within, settings = true) {
  const win = new BrowserWindow({ width: widths[0], height: contentHeight, useContentSize: true, show: false,
    webPreferences: { ...windowPreferences(), backgroundThrottling: false, defaultFontSize } });
  const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await win.loadFile(entry); await within(loaded, 20000, `text size ${defaultFontSize}: entrypoint did-finish-load`);
  const run = (code, name) => within(win.webContents.executeJavaScript(code), 10000, `text size ${defaultFontSize}: ${name}`);
  const until = (expr, name) => run(`(async () => { const f = () => new Promise((r) => requestAnimationFrame(() => r()));
    while (!(${expr})) await f(); await f(); return true; })()`, name);
  await run("document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false; true", 'linked signal');
  await until("document.body.dataset.view === 'workspace'", 'workspace view');
  if (!settings) return { win, run };
  await run("document.getElementById('rail-settings').click(); true", 'open Settings');
  await until("document.body.dataset.view === 'settings'", 'settings view');
  return { win, run };
}

/** Every element's computed font size in document order, plus the shown headings' rendered heights. */
const typeScan = `(() => { const els = [...document.querySelectorAll('*')];
  const id = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].join('.') : '');
  const shown = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const field = (el) => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text', 'search', ''].includes(el.getAttribute('type') || ''));
  const text = (el) => field(el) || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
  return { root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    sizes: els.map((el) => [id(el), parseFloat(getComputedStyle(el).fontSize), text(el)]),
    headings: [...document.querySelectorAll('.settings-title, .settings-section h2, .settings-choice-label')].filter(shown)
      .map((el) => [id(el), el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).fontSize)]) }; })()`;

/** The Appearance previews' painted backgrounds and the shared tokens' mode-fixed colours, resolved in the page. MSGR-11.148-DESKTOP:
 *  a preview is the artboard's mockup (panel, bubbles, Match system halves), so its paint is its own and its parts' background colours. */
// MSGR-27.16-DESKTOP: an element's paint is its background-image when it has one (the accent fade), else its background colour.
const previewScan = `(() => { const probe = document.createElement('span'); document.body.append(probe);
  const resolve = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
  const image = (name) => { probe.style.backgroundImage = 'var(' + name + ')'; return getComputedStyle(probe).backgroundImage; };
  const paint = (e) => { const s = getComputedStyle(e); return s.backgroundImage !== 'none' ? s.backgroundImage : s.backgroundColor; };
  const bg = (cls) => { const el = document.querySelector('.' + cls); return [el, ...el.querySelectorAll('*')].map(paint).join(' '); };
  // MSGR-11.148-DESKTOP: each card's MEASURED preview-to-group and label-to-hint gaps, each preview's painted border colour, the
  // outgoing (accent) bubble's colour, and the settings column's right border against the active --color-raised.
  const box = (el) => el.getBoundingClientRect();
  const cards = [...document.querySelectorAll('#appearance-options .settings-choice')].map((card) => {
    const preview = card.querySelector('.settings-preview'), group = card.querySelector('.settings-choice-group');
    const label = card.querySelector('.settings-choice-label'), hint = card.querySelector('.settings-choice-hint');
    return { choice: card.dataset.themeChoice, previewToGroup: group ? box(group).top - box(preview).bottom : null,
      labelToHint: box(hint).top - box(label).bottom, border: getComputedStyle(preview).borderTopColor,
      outgoing: [...preview.querySelectorAll('.settings-preview-bubble-out, .settings-preview-half .settings-preview-bubble')].map(paint) }; });
  const nav = document.getElementById('settings-nav');
  const out = { theme: document.documentElement.dataset.theme || 'system', light: bg('settings-preview-light'), dark: bg('settings-preview-dark'),
    system: bg('settings-preview-system'), tokens: Object.fromEntries([...['light-color-bg', 'dark-color-bg'].map((n) => [n, resolve('--' + n)]),
      ...['light-color-accent-fade', 'dark-color-accent-fade'].map((n) => [n, image('--' + n)])]), lines: Object.fromEntries(['light-color-line', 'dark-color-line', 'light-color-line-strong', 'color-raised', 'color-line']
      .map((n) => [n, resolve('--' + n)])), cards, navBorder: { width: getComputedStyle(nav).borderRightWidth, color: getComputedStyle(nav).borderRightColor } };
  probe.remove(); return out; })()`;

/** MSGR-14.28-DESKTOP: rows built as search.js bubble() builds them (div.msg > div.msg-bubble > text span + span.msg-meta;
 *  div.msg-own > text span + span.msg-meta), tagged by the PRODUCTION window.msgrEmojiOnly.mark, appended to #transcript; then
 *  each row's measured text size, bubble background, text and meta colours, against the active tokens. */
const emojiScan = `(() => { const t = document.getElementById('transcript'), el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const probe = el('span'); document.body.append(probe);
  const resolve = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
  const image = (name) => { probe.style.backgroundImage = 'var(' + name + ')'; return getComputedStyle(probe).backgroundImage; };
  const paint = (s) => (s.backgroundImage !== 'none' ? s.backgroundImage : s.backgroundColor);
  const row = (own, text) => { const parts = [el('span', '', text), el('span', 'msg-meta', '13:44 · Delivered')]; let node, box;
    if (own) { node = box = el('div', 'msg-own'); node.append(...parts); } else { node = el('div', 'msg'); box = el('div', 'msg-bubble'); box.append(...parts); node.append(box); }
    window.msgrEmojiOnly.mark(node, text, true); t.append(node);
    const cs = (e) => getComputedStyle(e);
    return { text, own, tag: node.dataset.emojiOnly ?? null, size: parseFloat(cs(parts[0]).fontSize), bg: paint(cs(box)), color: cs(box).color,
      meta: cs(parts[1]).color, metaSize: parseFloat(cs(parts[1]).fontSize) }; };
  const rows = [row(true, '\\u{1F44D}'), row(false, '\\u{1F602}\\u{1F602}'), row(true, 'Yes, see you there'), row(false, 'On my way'),
    row(false, '\\u{1F602}\\u{1F602}\\u{1F602}'), row(true, '\\u{1F44D} ok')];
  const out = { rows, tokens: { ...Object.fromEntries(['color-raised', 'color-text', 'color-muted', 'color-on-accent-muted', 'color-recv-muted'].map((n) => [n, resolve('--' + n)])),
    'color-accent-fade': image('--color-accent-fade'), 'color-recv-fade': image('--color-recv-fade') } };
  for (const n of [...t.children].slice(-rows.length)) n.remove(); probe.remove(); return out; })()`;

/** MSGR-22.5-DESKTOP: a chat row built as chats.js builds it (button.chat-row > span.chat-row-text > top + bottom, the bottom
 *  holding the hidden preview and chats.js's span.row-typing: "typing" + span.typing-dots of three span.typing-dot), appended to
 *  #chat-rows; then the typing text's and dots' computed styles (the window has no bridge, so chats.js itself lists nothing). */
const rowTypingScan = `(() => { const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text) n.textContent = text; return n; };
  const row = el('button', 'chat-row'), text = el('span', 'chat-row-text'), top = el('span', 'chat-row-top'), bottom = el('span', 'chat-row-bottom');
  const preview = el('span', 'chat-row-preview', 'Draft: Call me'); preview.hidden = true;
  const typing = el('span', 'row-typing swap-in'), dots = el('span', 'typing-dots');
  for (let i = 0; i < 3; i++) dots.append(el('span', 'typing-dot'));
  typing.append(el('span', 'row-typing-text', 'typing'), dots); top.append(el('span', 'chat-row-name', 'Mara Okafor'), el('span', 'chat-row-time', '14:06'));
  bottom.append(preview, typing); text.append(top, bottom); row.append(el('span', 'avatar', 'MO'), text);
  document.getElementById('chat-rows').append(row);
  const cs = (e) => getComputedStyle(e), t = cs(typing), transcriptDots = document.querySelector('#typing .typing-dots');
  // MSGR-11.213-DESKTOP nit 3: the row's dots wrapper padding, and the transcript row's (#typing) as the negative control.
  const out = { typing: { color: t.color, size: parseFloat(t.fontSize), weight: t.fontWeight, display: t.display, align: t.alignItems, gap: t.columnGap },
    pad: { row: cs(dots).padding, transcript: transcriptDots ? cs(transcriptDots).padding : null },
    dots: [...dots.children].map((d) => { const s = cs(d), r = d.getBoundingClientRect();
      return { bg: s.backgroundColor, w: r.width, h: r.height, radius: s.borderTopLeftRadius, name: s.animationName, duration: s.animationDuration,
        timing: s.animationTimingFunction, count: s.animationIterationCount, delay: s.animationDelay }; }) };
  row.remove(); return out; })()`;

/** MSGR-6.11-DESKTOP: GROUP rows built as search.js bubble() builds them (div.msg > div.msg-bubble > div.msg-author FIRST, then the quote
 *  block, the text span, span.msg-meta and the file block), a long-name row, a 1-emoji row tagged by the PRODUCTION
 *  window.msgrEmojiOnly.mark and a direct row (no author), appended to #transcript; then every part's measured box and the author's
 *  computed order, size, weight, colour and wrapping, against the active token (the window has no bridge: search.js lists nothing here). */
const authorScan = `(() => { const t = document.getElementById('transcript'), el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  // No chat is selected in this window (no bridge), so the conversation is not rendered: the selected signal is written as
  // probe.mjs writes it, so every box below has a layout, and put back afterwards.
  const ws = document.getElementById('workspace'), had = ws.dataset.selected; ws.dataset.selected = 'true';
  const probe = el('span'); document.body.append(probe);
  const resolve = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
  const cs = (e) => getComputedStyle(e), box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; };
  const row = (author, text, { quote = false, file = false, emoji = false } = {}) => {
    const body = el('span', '', text), meta = el('span', 'msg-meta', '13:40'), a = author === null ? null : el('div', 'msg-author', author);
    const q = quote ? el('span', 'msg-quote') : null, f = file ? el('span', 'msg-file') : null, bubble = el('div', 'msg-bubble'), node = el('div', 'msg');
    if (q) q.append(el('span', 'msg-quote-author', 'Rowan'), el('span', 'msg-quote-text', 'Can you bring the sheet?'));
    if (f) f.append(el('span', 'msg-file-name', 'sheet.pdf'), el('span', 'msg-file-size', '12 KB'));
    bubble.append(...[a, q, body, meta, f].filter((n) => n !== null)); node.append(bubble); t.append(node);
    if (emoji) window.msgrEmojiOnly.mark(node, text, !quote && !file);
    const part = (e) => (e === null ? null : box(e));
    return { text, tag: node.dataset.emojiOnly ?? null, bubble: box(bubble), author: part(a), quote: part(q), file: part(f), body: box(body), bodySize: parseFloat(cs(body).fontSize),
      style: a === null ? null : { order: cs(a).order, size: parseFloat(cs(a).fontSize), weight: cs(a).fontWeight, color: cs(a).color, wrap: cs(a).overflowWrap, inside: a.scrollWidth <= a.clientWidth } };
  };
  const rows = [row('Ines Vidal', 'Can you bring the sign-in sheet?'), row('Ines Vidal', 'See attached', { quote: true, file: true }),
    row('Wolfeschlegelsteinhausenbergerdorff'.repeat(6), 'ok'), row('Ines Vidal', '\\u{1F44D}', { emoji: true }), row(null, 'Can you bring the sign-in sheet?')];
  const out = { rows, tokens: { 'color-ink-blue': resolve('--color-ink-blue') } };
  for (const n of [...t.children].slice(-rows.length)) n.remove(); probe.remove(); if (had === undefined) delete ws.dataset.selected; return out; })()`;

export async function probeTextSize({ check, report, within }) {
  const scans = {}, wins = [];
  try {
    for (const size of textSizes) {
      const w = await settingsWindow(size, within); wins.push(w.win);
      scans[size] = await w.run(typeScan, 'type scan');
      if (size === textSizes[0]) {
        const previews = [];
        for (const theme of ['light', 'dark']) {
          await w.run(`document.documentElement.dataset.theme = '${theme}'; true`, `theme ${theme}`);
          previews.push(await w.run(previewScan, `preview scan (${theme})`));
        }
        report.measurements.appearancePreviews = previews;
      }
    }
    // MSGR-14.28-DESKTOP: emoji-only rows measured in the workspace view, in both active themes.
    const w = await settingsWindow(textSizes[0], within, false); wins.push(w.win);
    const emoji = [];
    for (const theme of ['light', 'dark']) {
      await w.run(`document.documentElement.dataset.theme = '${theme}'; true`, `emoji-only theme ${theme}`);
      emoji.push({ theme, ...(await w.run(emojiScan, `emoji-only scan (${theme})`)) });
    }
    report.measurements.emojiOnly = emoji;
    // MSGR-22.5-DESKTOP: the chat row's typing state, in the same workspace window, in both active themes.
    const rowTyping = [];
    for (const theme of ['light', 'dark']) {
      await w.run(`document.documentElement.dataset.theme = '${theme}'; true`, `row typing theme ${theme}`);
      rowTyping.push({ theme, ...(await w.run(rowTypingScan, `row typing scan (${theme})`)) });
    }
    report.measurements.rowTyping = rowTyping;
    // MSGR-6.11-DESKTOP: a group chat's incoming rows with their author line, in the same workspace window, in both active themes.
    const groupAuthor = [];
    for (const theme of ['light', 'dark']) {
      await w.run(`document.documentElement.dataset.theme = '${theme}'; true`, `group author theme ${theme}`);
      groupAuthor.push({ theme, ...(await w.run(authorScan, `group author scan (${theme})`)) });
    }
    report.measurements.groupAuthor = groupAuthor;
  } finally {
    for (const win of wins) win.destroy();
  }
  const [base, large] = textSizes.map((s) => scans[s]), ratio = textSizes[1] / textSizes[0];
  const paired = base.sizes.length === large.sizes.length && base.sizes.every(([id], i) => large.sizes[i][0] === id);
  // Elements carrying text (a non-blank text node of their own, or a text field) must scale exactly. Elements with no text
  // of their own (icon-only buttons and their SVG, a checkbox) keep Chromium's UA control font, which renders no type; they
  // are listed, not passed over silently, and must still not stay fixed.
  const rows = paired ? base.sizes.map(([id, px, hasText], i) => ({ id, px, large: large.sizes[i][1], hasText })) : [];
  const off = (r) => Math.abs(r.large - r.px * ratio) > 0.05, fmt = (r) => `${r.id}: ${r.px} -> ${r.large}`;
  const unscaled = paired ? rows.filter((r) => r.hasText && off(r)).map(fmt) : ['element lists differ'];
  const textless = rows.filter((r) => !r.hasText && off(r)), fixed = rows.filter((r) => r.large <= r.px).map(fmt);
  const headings = base.headings.map(([id, h, px], i) => ({ id, base: { h, px }, large: large.headings[i] && { h: large.headings[i][1], px: large.headings[i][2] } }));
  report.measurements.textSize = { defaultFontSizes: [...textSizes], ratio, root: [base.root, large.root], elements: rows.length,
    textElements: rows.filter((r) => r.hasText).length, unscaled, unscaledCount: unscaled.length, fixed,
    textlessControlFont: { count: textless.length, elements: textless.map(fmt) }, headings };
  check(`MSGR-16.5 AC2: raising the default text size ${textSizes[0]} -> ${textSizes[1]} px scales every text-bearing element's type by exactly ${ratio}, none stays fixed, and the shown Settings headings render taller in proportion`,
    base.root === textSizes[0] && large.root === textSizes[1] && report.measurements.textSize.textElements > 100 && unscaled.length === 0 && fixed.length === 0 && headings.length >= 3
      && headings.every((x) => x.large && x.large.h >= x.base.h * ratio * 0.85 && x.large.h <= x.base.h * ratio * 1.15), report.measurements.textSize);
  const p = report.measurements.appearancePreviews;
  const has = (s, ...colors) => colors.every((c) => typeof s === 'string' && s.includes(c));
  check('MSGR-16.5 AC2: the Appearance previews paint the shared tokens\' light and dark bg / accent in either active theme',
    p.length === 2 && p.every((x) => has(x.light, x.tokens['light-color-bg'], x.tokens['light-color-accent-fade']) && has(x.dark, x.tokens['dark-color-bg'], x.tokens['dark-color-accent-fade'])
      && has(x.system, x.tokens['light-color-bg'], x.tokens['dark-color-bg']) && x.tokens['light-color-bg'] === 'rgb(247, 248, 244)' && x.tokens['dark-color-bg'] === 'rgb(15, 19, 21)')
      && p[0].light === p[1].light && p[0].dark === p[1].dark, p);
  const e = report.measurements.emojiOnly;
  check('MSGR-14.28: a sent 1-emoji and a received 2-emoji row measure twice the regular rows\' text size with no bubble background; 3 emoji and emoji + text stay regular bubbles',
    e.length === 2 && e.every((x) => emojiOnlyVerdict(x).size && emojiOnlyVerdict(x).bubbles), e);
  check('MSGR-14.28: the bubble-less own row keeps its time and delivery state visible: text and meta in the regular text / muted colours, the meta at its regular size',
    e.length === 2 && e.every((x) => emojiOnlyVerdict(x).meta), e);
  const rt = report.measurements.rowTyping;
  check(rowTypingCheck, rt.length === 2 && rt.map((x) => x.theme).join(' ') === 'light dark' && rt.every(rowTypingVerdict), rt);
  const au = report.measurements.groupAuthor, themes = au.map((x) => x.theme).join(' ') === 'light dark';
  check(authorCheck, au.length === 2 && themes && au.every((x) => { const v = authorVerdict(x); return v.visible && v.order && v.style && v.wrap; }), au);
  check(authorEmojiCheck, au.length === 2 && themes && au.every((x) => { const v = authorVerdict(x); return v.emoji && v.direct; }), au);
}
