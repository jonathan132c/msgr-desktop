// Transcript-position probe section (MSGR-13.10-DESKTOP AC2), run by test/layout/probe.mjs in the same production-sandboxed
// window after the multi-chat section. It fills the transcript with the controlled sample messages (anchorTranscript in
// test/layout/evidence.mjs, written as DOM with textContent in the production classes, since this window has no bridge),
// then MEASURES with getBoundingClientRect before and after each relayout: composer growth (the composer field's CSSOM
// height), a window resize 1280 -> 800 px (messages re-wrap), an image loading above the viewport (a PNG the probe wrote
// into dist/renderer, CSP img-src 'self'), a multi-chat column opening and closing, and two independently scrolled
// columns. Each check compares the SAME message's offset from its transcript's top edge (the visible anchor) and the gaps
// between messages (12 px, the artboard's), and also records that the layout really changed (viewport, width or heights),
// so a pass is a measured relayout that kept the anchor, never mere element presence. Every wait is on the effect's own
// signal (the scroll event, the changed size, the image's load, the column count) followed by animation frames so the
// ResizeObserver step has run; never a fixed sleep. No Electron import here beyond what the caller passes in.
import { anchorImage, anchorTranscript, tolerance } from './evidence.mjs';

const helpers = `(() => {
  const T = () => document.getElementById('transcript');
  const logOf = (which) => which === 'active' ? T() : document.querySelector('#columns .column-preview .transcript');
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const frames = async (n) => { for (let i = 0; i < n; i++) await frame(); return true; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const fill = (prefix, lines) => {
    T().replaceChildren(...lines.map((m, i) => { const text = el('span', '', m.text), meta = el('span', 'msg-meta', m.time); let node;
      if (m.own) { node = el('div', 'msg-own'); node.append(text, meta); } else { node = el('div', 'msg'); const b = el('div', 'msg-bubble'); b.append(text, meta); node.append(b); }
      node.dataset.messageRef = prefix + '-' + i; return node; }));
    return true;
  };
  const state = (which) => { const log = logOf(which); if (!log) return null; const r = log.getBoundingClientRect(), kids = [...log.children], rects = kids.map((n) => n.getBoundingClientRect());
    const gaps = [...new Set(rects.slice(1).map((b, i) => Math.round((b.top - rects[i].bottom) * 10) / 10))], a = rects.findIndex((b) => b.bottom - r.top > 0);
    const jump = document.getElementById('transcript-jump');
    return { top: log.scrollTop, max: log.scrollHeight - log.clientHeight, client: log.clientHeight, width: r.width, count: kids.length,
      anchor: a < 0 ? null : { ref: kids[a].dataset.messageRef, at: rects[a].top - r.top }, heights: rects.reduce((s, b) => s + b.height, 0), gaps,
      overflowAnchor: getComputedStyle(log).overflowAnchor, pill: jump ? !jump.hidden : null }; };
  const at = (which, ref) => { const log = logOf(which), n = log && [...log.children].find((m) => m.dataset.messageRef === ref);
    return n ? n.getBoundingClientRect().top - log.getBoundingClientRect().top : null; };
  /** Sets scrollTop and resolves after the scroll event the write fires (its own signal) and two frames. */
  const scroll = (which, top) => new Promise((resolve) => { const log = logOf(which);
    log.addEventListener('scroll', () => frames(2).then(() => resolve(true)), { once: true }); log.scrollTop = top; });
  /** MSGR-21.3-DESKTOP: appends a sent and a received row marked data-arrived (as search.js marks arrivals, 0 / 70 ms apart)
   * and resolves once both entrances ended (their own animationend: send-in / recv-in, or the reduced-motion fade-only) and
   * three frames ran; the marks are then dropped as search.js drops them. */
  const arrive = () => new Promise((resolve) => {
    const t = T(), seen = new Set(), names = [], delays = {};
    const own = el('div', 'msg-own'), inc = el('div', 'msg'), bubble = el('div', 'msg-bubble');
    own.append(el('span', '', 'On my way'), el('span', 'msg-meta', '14:07')); own.dataset.messageRef = 'arrive-own';
    bubble.append(el('span', '', 'See you at 4'), el('span', 'msg-meta', '14:08')); inc.append(bubble); inc.dataset.messageRef = 'arrive-in';
    const done = () => (seen.has('own:send-in') || seen.has('own:fade-only')) && (seen.has('in:recv-in') || seen.has('in:fade-only'));
    const on = (e) => {
      const who = e.target === own ? 'own' : e.target === bubble ? 'in' : e.target === inc ? 'row' : null;
      if (who) seen.add(who + ':' + e.animationName);
      if (!done()) return;
      t.removeEventListener('animationend', on);
      frames(3).then(() => { for (const n of [own, inc]) { delete n.dataset.arrived; delete n.dataset.arriveDelay; } resolve({ played: names, delays, ended: [...seen].sort() }); });
    };
    t.addEventListener('animationend', on);
    own.dataset.arriveDelay = '0ms'; inc.dataset.arriveDelay = '70ms';
    own.dataset.arrived = 'true'; inc.dataset.arrived = 'true';
    t.append(own, inc);
    // What the browser really plays: each animation's name and its start delay (workspace.css reads data-arrive-delay).
    for (const [who, n] of [['own', own], ['row', inc], ['in', bubble]]) for (const a of n.getAnimations()) { names.push(a.animationName); delays[who + ':' + a.animationName] = a.effect.getTiming().delay; }
    names.sort();
  });
  window.__anchor = { fill, state, at, frames, scroll, logOf, arrive };
})(); true`;

export async function probeAnchors({ run, until, resize, click, check, report, widths }) {
  const m = (report.measurements.anchor = {});
  const state = (which = 'active', name = 'anchor state') => run(`window.__anchor.state(${JSON.stringify(which)})`, name);
  const at = (which, ref) => run(`window.__anchor.at(${JSON.stringify(which)}, ${JSON.stringify(ref)})`, `offset of ${ref}`);
  const frames = (name) => run('window.__anchor.frames(3)', name);
  const scroll = (which, top, name) => run(`window.__anchor.scroll(${JSON.stringify(which)}, ${top})`, name);
  const fill = async (prefix, name) => { await run(`window.__anchor.fill(${JSON.stringify(prefix)}, ${JSON.stringify(anchorTranscript)})`, name);
    await until("(() => { const t = document.getElementById('transcript'); return t.scrollHeight > t.clientHeight; })()", `${name} laid out`); await frames(`${name} settled`); };
  const held = (before, after) => before !== null && after !== null && Math.abs(after - before) <= tolerance.anchor;
  const spaced = (s) => s !== null && s.gaps.length === 1 && Math.abs(s.gaps[0] - 12) <= 0.5;
  const newest = (s) => s !== null && s.max - s.top <= tolerance.anchor;
  const grow = (h, name) => run(`(() => { document.getElementById('composer-field').style.height = ${JSON.stringify(h)}; return true; })()`, name);

  await run(helpers, 'install anchor helpers');
  // Single column at 1280 px: Multi off keeps only the active chat.
  await click('#multi-toggle', 'Multi off'); await until("document.getElementById('columns').dataset.count === '1'", 'one column');
  await resize(widths[0]);
  await fill('a', 'sample transcript');
  const start = await state('active', 'at the bottom'); m.start = start;
  check('anchor: at the bottom the newest message shows, the bubbles are 12 px apart and the browser\'s own anchoring is off', newest(start) && spaced(start)
    && start.count === anchorTranscript.length && start.overflowAnchor === 'none' && start.pill === false, start);

  // MSGR-21.3-DESKTOP: a sent and a received row's entrance (the real workspace.css keyframes play in this window); measured
  // before and after: the layout really grew by the two rows, the newest stays in view, the spacing stays 12 px.
  const entering = await state('active', 'before the entrances');
  const entrance = await run('window.__anchor.arrive()', 'a sent and a received entrance');
  const entered = await state('active', 'after the entrances'); m.arrival = { before: entering, after: entered, entrance };
  const motion = entrance.played.join(' ');
  const d = entrance.delays, staggered = motion === 'fade-only fade-only' ? d['own:fade-only'] === 0 && d['in:fade-only'] === 70
    : d['own:send-in'] === 0 && d['own:row-grow'] === 0 && d['row:row-grow'] === 70 && d['in:recv-in'] === 70;
  check('MSGR-21.3: a sent and a received row play their entrances (send-in, recv-in and row-grow, or the reduced-motion fade) in the production window',
    (motion === 'recv-in row-grow row-grow send-in' || motion === 'fade-only fade-only') && staggered && entrance.ended.length >= 2, m.arrival);
  check('MSGR-21.3: through a sent and a received row\'s entrance the newest stays in view and the bubbles stay 12 px apart',
    newest(entering) && spaced(entering) && newest(entered) && spaced(entered) && entered.count === entering.count + 2 && entered.max > entering.max, m.arrival);

  // Composer growth at the bottom: the viewport shrinks from below; the newest stays in view.
  await grow('144px', 'composer grows');
  await until(`document.getElementById('transcript').clientHeight < ${start.client}`, 'transcript viewport shrank'); await frames('composer growth settled');
  const grown = await state('active', 'after composer growth at the bottom'); m.composerBottom = { before: start, after: grown };
  check('anchor: at the bottom, composer growth keeps the newest message in view', grown.client < start.client && newest(grown) && spaced(grown), m.composerBottom);
  await grow('', 'composer back'); await until(`document.getElementById('transcript').clientHeight === ${start.client}`, 'composer back'); await frames('composer back settled');

  // Scrolled up: the anchor is the first message showing at the top.
  await scroll('active', Math.round(start.max / 2), 'scroll up');
  const up = await state('active', 'scrolled up'); m.scrolledUp = up;
  await grow('144px', 'composer grows (scrolled up)');
  await until(`document.getElementById('transcript').clientHeight < ${up.client}`, 'viewport shrank (scrolled up)'); await frames('composer growth (scrolled up) settled');
  const upGrown = await state('active', 'after composer growth (scrolled up)');
  m.composerAnchored = { before: up, after: upGrown, offset: await at('active', up.anchor.ref) };
  check('anchor: scrolled up, composer growth keeps the same message at the same offset and the 12 px spacing',
    upGrown.client < up.client && held(up.anchor.at, m.composerAnchored.offset) && spaced(upGrown) && upGrown.pill === false, m.composerAnchored);
  await grow('', 'composer back (scrolled up)'); await until(`document.getElementById('transcript').clientHeight === ${up.client}`, 'composer back (scrolled up)');
  await frames('composer back (scrolled up) settled');

  // Window resize 1280 -> 800: the conversation narrows and the messages re-wrap (their heights change).
  const wide = await state('active', 'before the resize');
  await resize(widths[1]); await frames('resize settled');
  const narrow = await state('active', 'after the resize'); m.resize = { before: wide, after: narrow, offset: await at('active', wide.anchor.ref) };
  check('anchor: a 1280 -> 800 px resize re-wraps the messages and keeps the same message at the same offset with the 12 px spacing',
    narrow.width < wide.width && Math.abs(narrow.heights - wide.heights) > 1 && held(wide.anchor.at, m.resize.offset) && spaced(narrow), m.resize);
  await resize(widths[0]); await frames('resize back settled');

  // An image loads in a message above the viewport.
  const pre = await state('active', 'before the image');
  const grownBy = await run(`(() => new Promise((resolve) => { const t = document.getElementById('transcript'), host = t.children[1], box = host.querySelector('.msg-bubble') || host;
    const before = host.getBoundingClientRect().height, img = document.createElement('img'); img.alt = '';
    img.addEventListener('load', () => window.__anchor.frames(3).then(() => resolve(host.getBoundingClientRect().height - before)), { once: true });
    img.addEventListener('error', () => resolve(null), { once: true }); img.src = ${JSON.stringify(`./${anchorImage.file}`)}; box.append(img); }))()`, 'image load');
  const post = await state('active', 'after the image'); m.image = { before: pre, after: post, grownBy, offset: await at('active', pre.anchor.ref) };
  check('anchor: an image loading above the viewport grows its message and keeps the same message at the same offset',
    typeof grownBy === 'number' && grownBy >= anchorImage.height - 1 && held(pre.anchor.at, m.image.offset) && spaced(post), m.image);

  // Multi-chat: opening a column moves this chat into a narrower preview column; it keeps its own anchor and spacing.
  const solo = await state('active', 'before Multi');
  await click('#multi-toggle', 'Multi on'); await until("document.getElementById('multi-toggle').getAttribute('aria-pressed') === 'true'", 'Multi on');
  await click('#chat-row-adds .chat-row-add-slot:nth-child(1) .chat-row-add', '+N beside row 1');
  await until("document.getElementById('columns').dataset.count === '2'", 'two columns'); await frames('column opened');
  const moved = await state('preview', 'the moved column'); m.columnOpen = { before: solo, after: moved, offset: await at('preview', solo.anchor.ref) };
  check('anchor: opening a multi-chat column keeps the moved chat\'s message at the same offset and the 12 px spacing in its column',
    moved !== null && moved.width < solo.width && held(solo.anchor.at, m.columnOpen.offset) && spaced(moved), m.columnOpen);

  // Two independently scrolled columns: the new active chat gets its own transcript; scrolling one never moves the other.
  await fill('b', 'second column transcript');
  const b0 = await state('active', 'second column at the bottom');
  const a0 = await state('preview', 'first column before');
  await scroll('active', Math.round(b0.max / 3), 'scroll the active column');
  const a1 = await state('preview', 'first column after the active scrolled'), b1 = await state('active', 'active after its scroll');
  await scroll('preview', a0.top > 2 ? Math.round(a0.top / 2) : Math.round(a0.max / 2), 'scroll the preview column');
  const b2 = await state('active', 'active after the preview scrolled'), a2 = await state('preview', 'preview after its scroll');
  m.independent = { a0, a1, a2, b0, b1, b2 };
  check('anchor: two columns scroll independently: scrolling one leaves the other\'s position and anchor unchanged',
    newest(b0) && spaced(b0) && b1.top !== b0.top && a1.top === a0.top && a1.anchor.ref === a0.anchor.ref && a1.anchor.at === a0.anchor.at
    && a2.top !== a0.top && b2.top === b1.top && b2.anchor.ref === b1.anchor.ref && b2.anchor.at === b1.anchor.at, m.independent);

  // Activating the first column hands its transcript back at its own position; closing the other widens it (re-wrap).
  await click('#columns .column-preview', 'activate the first column');
  await until("document.querySelector('#columns > :first-child') === document.getElementById('conversation')", 'first column active'); await frames('hand-back settled');
  const back = await state('active', 'handed back'); m.handBack = { before: a2, after: back };
  check('anchor: a column handed back keeps its own position and anchor', back.anchor !== null && back.anchor.ref === a2.anchor.ref
    && held(a2.anchor.at, back.anchor.at) && Math.abs(back.top - a2.top) <= tolerance.anchor, m.handBack);
  await click('#columns .column-preview .column-close', 'close the other column');
  await until("document.getElementById('columns').dataset.count === '1'", 'one column again'); await frames('column closed');
  const closed = await state('active', 'after closing a column'); m.columnClose = { before: back, after: closed, offset: await at('active', back.anchor.ref) };
  check('anchor: closing a multi-chat column widens the active one and keeps its message at the same offset and the 12 px spacing',
    closed.width > back.width && held(back.anchor.at, m.columnClose.offset) && spaced(closed), m.columnClose);
}
