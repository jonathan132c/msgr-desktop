'use strict';
// Transcript position (MSGR-13.10-DESKTOP). A classic deferred script wrapped so it adds no global. It has NO authority (no
// bridge, network or storage): it only reads each transcript's own scroll geometry and writes its scrollTop, so the position
// is owned here explicitly (workspace.css turns the browser's overflow anchoring off for .transcript). The active
// transcript's content comes from search.js (a load, or an in-place re-derive of the newest window) and multichat.js (a
// column's kept nodes handed back); a preview column's transcript holds the nodes multichat.js moved there.
//   - At the bottom (within `slack` px of the end), anything that changes the content or the viewport (a send or receive
//     appended, an image that finished loading, a wrap after a resize, the composer growing, a column opening or closing)
//     keeps the newest message in view. MSGR-14.26-DESKTOP: the scroll event of the keeper's own pin, dispatched after a
//     later relayout moved the end further down, is not the reader scrolling away; the newest is pinned again.
//   - Scrolled up, the first message showing at the top is the anchor: after any such change it stays at the same offset
//     from the transcript's top edge. In the active transcript a message that arrived below shows the "New messages" pill
//     (#transcript-jump), which moves to the newest and hides, focus moving to the transcript; the pill never shows while at
//     the bottom.
//   - A fresh load (data-load changed) starts at the newest, except a navigated load (search.js scrolled the found message
//     into view) and a kept column (multichat.js restored that column's own position), which are measured as they are.
//   - Every column is its own scroll container with its own keeper: scrolling or relayout in one never moves another.
// Signals (active transcript): #transcript data-position (newest | anchored) and data-settled ("<load>:<refreshed>" once
// that state is settled).
(() => {
  const transcript = document.getElementById('transcript'), jump = document.getElementById('transcript-jump');
  if (!transcript || !jump) return;
  const slack = 4, keepers = new WeakMap(), watched = new WeakSet();
  // The last measured position of every keeper, marked on the message node it names (the anchor, or the newest when at the
  // bottom), numbered in order. Nodes moved between columns carry their marks, so the column that receives them (a preview,
  // or the active one on a hand-back) re-applies the newest mark among them AFTER its own width re-wrapped them.
  const marks = new WeakMap();
  let seq = 0;
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    const due = new Set();
    for (const e of entries) { const k = keepers.get(e.target) ?? keepers.get(e.target.parentNode); if (k) due.add(k); }
    for (const k of due) k.resized();
  }) : null;
  /** Observes the size of every message in `log` (an image loading or a re-wrap changes one), padding included: an own row's
   * arrival (workspace.css row-grow) also grows its padding. */
  const watch = (log) => { if (sizes) for (const n of Array.from(log.children)) if (!watched.has(n)) { watched.add(n); sizes.observe(n, { box: 'border-box' }); } };

  const keeper = (log, active) => {
    // `wrote`: the scrollTop this keeper's last pin left (null after a fresh load), so a scroll event can be told apart as the
    // echo of that pin rather than the reader moving.
    let bottom = true, anchor = null, seen = log.dataset.load ?? '', known = new Set(), wrote = null;
    const rel = (n) => n.getBoundingClientRect().top - log.getBoundingClientRect().top;
    const find = (ref) => Array.from(log.children).find((n) => n.dataset.messageRef === ref) ?? null;
    const pill = (show) => { if (active && jump.hidden === show) jump.hidden = !show; };
    const mark = () => {
      if (!active) return;
      log.dataset.position = bottom ? 'newest' : 'anchored';
      log.dataset.settled = `${log.dataset.load ?? ''}:${log.dataset.refreshed ?? ''}`;
    };
    /** Bottom-ness and the anchor (the first message whose bottom edge is below the top edge) from the geometry as it is.
     * MSGR-11.76-DESKTOP: the anchor also keeps the messages showing below it (`next`, ref + offset), so when a re-derive
     * evicts the anchor from the newest window the first of them still shown holds its offset instead of the content jumping. */
    const measure = () => {
      bottom = log.scrollHeight - log.clientHeight - log.scrollTop <= slack;
      anchor = null;
      const kids = Array.from(log.children);
      let node = bottom ? kids[kids.length - 1] ?? null : null;
      if (!bottom) {
        for (let i = 0; i < kids.length; i++) {
          const n = kids[i], at = rel(n);
          // MSGR-34.3: a time-gap separator (no message ref) is never the anchor nor one of the rows kept below it.
          if (n.className !== 'msg-separator' && at + n.getBoundingClientRect().height > 0) {
            const next = [];
            for (let j = i + 1; j < kids.length; j++) { const below = rel(kids[j]); if (below >= log.clientHeight) break; if (kids[j].className !== 'msg-separator') next.push({ ref: kids[j].dataset.messageRef ?? '', at: below }); }
            anchor = { ref: n.dataset.messageRef ?? '', at, next }; node = n; break;
          }
        }
      }
      if (node !== null) marks.set(node, { seq: ++seq, owner: log, bottom, at: anchor === null ? 0 : anchor.at });
      if (bottom) pill(false);
      mark();
    };
    const pin = () => { log.scrollTop = log.scrollHeight; wrote = log.scrollTop; };
    /** A scroll event (MSGR-14.26-DESKTOP). The platform dispatches the event of a pin at its next frame, and layout can change
     * in between (a re-wrap, a web font, a card or thumbnail painted into a bubble), leaving the end further down. When the
     * reader has not moved (scrollTop is still what the pin left), that event is not a scroll away from the newest: the
     * newest is pinned again. Any other scroll is measured as it is. */
    const scrolled = () => {
      if (bottom && wrote !== null && log.scrollTop === wrote && log.scrollHeight - log.clientHeight - log.scrollTop > slack) { pin(); return; }
      measure();
    };
    /** Moves the anchored message back to its offset; a gone anchor takes the newest mark the content carries (nodes
     * handed in from another column), else (MSGR-11.76-DESKTOP: evicted from the newest window) the first message that
     * showed below it and is still shown, at that message's offset, else re-anchors on what shows now. */
    const restore = () => {
      let n = anchor === null ? null : find(anchor.ref);
      if (n === null) {
        if (adopt(true)) return;
        const next = anchor?.next ?? [];
        for (let i = 0; i < next.length && n === null; i++) { n = find(next[i].ref); if (n !== null) anchor = { ref: next[i].ref, at: next[i].at, next: next.slice(i + 1) }; }
        if (n === null) { measure(); return; }
      }
      const drift = rel(n) - anchor.at;
      if (drift !== 0) log.scrollTop += drift;
    };
    /** Re-applies the newest position mark the shown messages carry (they came from another column); false when none. */
    const adopt = (foreign = false) => {
      let best = null, node = null;
      for (const n of Array.from(log.children)) { const m = marks.get(n); if (m !== undefined && !(foreign && m.owner === log) && (best === null || m.seq > best.seq)) { best = m; node = n; } }
      if (best === null) return false;
      if (best.bottom) { bottom = true; anchor = null; pin(); return true; }
      bottom = false; anchor = { ref: node.dataset.messageRef ?? '', at: best.at };
      const drift = rel(node) - best.at;
      if (drift !== 0) log.scrollTop += drift;
      return true;
    };
    /** A layout change kept the content: hold the newest or the anchor. */
    const hold = () => { if (bottom) pin(); else restore(); };
    const settle = () => {
      watch(log);
      // A preview's content only arrives with a hand-over: the position it had in the column it came from is re-applied.
      if (!active) { if (!adopt()) hold(); measure(); return; }
      const load = log.dataset.load ?? '', fresh = load !== seen, now = Array.from(log.children).map((n) => n.dataset.messageRef ?? '');
      const arrived = !fresh && now.some((r) => r !== '' && !known.has(r));
      seen = load; known = new Set(now);
      if (fresh) {
        pill(false); wrote = null;
        const state = log.dataset.state;
        if (state === 'kept') adopt();
        if (state === 'navigated' || state === 'kept') { measure(); return; }
        bottom = true; anchor = null; pin(); mark(); return;
      }
      hold();
      if (arrived && !bottom) pill(true);
      mark();
    };
    log.addEventListener('scroll', scrolled);
    new MutationObserver(settle).observe(log, active ? { childList: true, attributes: true, attributeFilter: ['data-load', 'data-refreshed'] } : { childList: true });
    if (sizes) sizes.observe(log);
    // A load event (capture: it does not bubble) is a size change too.
    log.addEventListener('load', () => { hold(); mark(); }, true);
    watch(log);
    // A preview is found after multichat.js filled and placed it: the moved messages' position is re-applied now.
    if (!active) { adopt(); measure(); }
    const k = { resized: () => { watch(log); hold(); mark(); }, jump: () => { bottom = true; anchor = null; pin(); pill(false); mark(); } };
    keepers.set(log, k);
    return k;
  };

  const main = keeper(transcript, true);
  // Activating the pill hides it; focus moves to the (programmatically focusable) transcript first, so a keyboard or
  // screen-reader user is not dropped on <body> when the focused button leaves the layout.
  transcript.tabIndex = -1;
  jump.addEventListener('click', () => { transcript.focus({ preventScroll: true }); main.jump(); });
  // Preview columns (multichat.js adds them to #columns): each transcript in a column gets its own keeper.
  const columns = document.getElementById('columns');
  const scan = () => {
    if (!columns) return;
    for (const c of Array.from(columns.children)) for (const n of Array.from(c.children)) if (n.className === 'transcript' && !keepers.has(n)) keeper(n, false);
  };
  scan();
  if (columns) new MutationObserver(scan).observe(columns, { childList: true });
})();
