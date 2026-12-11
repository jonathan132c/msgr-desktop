'use strict';
// Time gaps in a transcript (MSGR-34.3-DESKTOP). The main process decides, per message, how much room sits above it and what
// the day-and-time separator says (src/main/time-gaps.ts: >= 20 min a wider gap, > 2 h or the first message of the conversation
// a separator "Today · 13:40"); messages.list relays that as `gapAbove` (default | wide | pause) and `dayLabel`. This file only
// PLACES the answer: it tags a row's node data-gap "wide" | "pause" (absent for the default gap) and puts a
// div.msg-separator[role=separator] with the label directly above a `pause` row. It re-implements no cutoff and no formatter,
// and the renderer never sees a timestamp. workspace-independent visual values live in time-gaps.css.
// search.js calls place() with the ordered message nodes of one log (the active transcript or a multichat column) and that log's
// answers, and uses the returned order (separators included) for its in-place reconcile; kept separators keep their node
// identity and are written only when their label changed (the returned array's `changed` then tells the reconcile it repainted). A node with no answer (an unanswered optimistic send) passes through
// untouched. The separator carries no data-message-ref and no data-kind, so every consumer that filters on those skips it.
// It holds NO authority (no bridge, network or storage) and writes text with textContent only. Its one global,
// window.msgrTimeGaps, is frozen, non-writable and non-configurable; it is loaded before search.js.
(() => {
  const str = (v) => (typeof v === 'string' ? v : '');
  /** The nodes with a separator before each `pause` row; every node's data-gap follows its answer (written only on change). */
  const place = (nodes, answers, log) => {
    const byRef = new Map(answers.map((m) => [str(m.messageRef), m]));
    const kept = new Map(Array.from(log.children).filter((n) => n.className === 'msg-separator').map((n) => [n.dataset.separatorFor, n]));
    const ordered = [];
    let changed = false; // a kept node's tag or a kept separator's label was rewritten (a moved / new node is the caller's own change)
    for (const node of nodes) {
      const ref = str(node.dataset.messageRef), m = ref === '' ? undefined : byRef.get(ref);
      if (m === undefined) { ordered.push(node); continue; }
      const gap = m.gapAbove === 'wide' || m.gapAbove === 'pause' ? m.gapAbove : '';
      if ((node.dataset.gap ?? '') !== gap) { if (gap === '') delete node.dataset.gap; else node.dataset.gap = gap; changed = true; }
      const label = gap === 'pause' ? str(m.dayLabel) : '';
      if (label !== '') {
        let sep = kept.get(ref);
        if (sep === undefined) {
          sep = document.createElement('div');
          sep.className = 'msg-separator'; sep.dataset.separatorFor = ref; sep.dataset.quotable = 'false'; sep.setAttribute('role', 'separator');
        }
        if (sep.getAttribute('aria-label') !== label) { sep.setAttribute('aria-label', label); changed = true; }
        if (sep.textContent !== label) { sep.textContent = label; changed = true; }
        ordered.push(sep);
      }
      ordered.push(node);
    }
    ordered.changed = changed;
    return ordered;
  };
  Object.defineProperty(window, 'msgrTimeGaps', { value: Object.freeze({ place }), writable: false, enumerable: false, configurable: false });
})();
