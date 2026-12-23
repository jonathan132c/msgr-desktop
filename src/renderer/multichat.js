'use strict';
// Multi-chat columns (MSGR-13.8-DESKTOP), as design/exports/DesktopMultiChat.dc.html. A classic deferred script wrapped so
// it adds no global. Its only authority is the frozen window.msgr.invoke bridge over chats.layout and chats.setLayout (the
// open chats as the chat list's opaque row refs; the main process re-derives every ref before it persists anything); without
// the bridge the columns still work and nothing is persisted. It never renders a conversation itself: the existing
// conversation section (#conversation, header + pinned banner + in-chat search + transcript + composer, driven by ui.js and
// search.js) is ALWAYS the active column, moved to the active slot of #columns; every other open chat is a preview column
// beside it (its avatar, name, number, close, the active composer's shape and the transcript it showed when it was last
// active, moved, not refetched: activating it moves those nodes back and search.js accepts them as the load).
//   - Multi (#multi-toggle, aria-pressed) on: the active chat becomes column 1 and the open-chat hint (#multi-hint) shows.
//     Beside each unopened row, a "+N" button (N = the next column; "Open <name> in window N") while fewer than the limit
//     are open; an open row shows its column number, says it (aria-description) and is tinted unless it is the active one.
//     These live in #chat-row-adds, one slot per row in row order, outside the Chats listbox: a row button never contains a
//     control, so the "+N" button takes focus, and Enter/Space (its click) opens that chat as the next column, which becomes
//     active. A row click (or Enter on a row) replaces the ACTIVE column's chat; a row of an already-open chat focuses its
//     column (a chat is never open twice). A click inside a column makes it active. The active column carries the accent
//     line and the filled number (workspace.css); numbers, the line and close controls show only while more than one
//     column is open, so the last column cannot close. Closing the active column activates the one on its left (else the
//     next). Multi off keeps only the active chat.
//   - Limit: 3 columns below 1600 px, 4 at or above (window.matchMedia, re-evaluated on every crossing). At the limit the
//     "+N" buttons hide and the hint says so. Crossing down with 4 open closes the rightmost NON-active column: only the
//     column closes, the chat (its row, draft, unread state and stored history) is untouched and can be reopened.
//   - Persistence: once the chat list has rows, chats.layout restores the columns (order, open chats, active column) unless
//     the user already changed them; every later change is saved with chats.setLayout, one save in flight at a time (the
//     changes made meanwhile collapse into the latest layout). A chat whose row is gone (it left the list, became
//     inaccessible, or this computer was unlinked, which reloads the window over a wiped store) closes its column.
// Activating a column selects its row through ui.js (a click on the row chats.js keeps by ref), so the header, selection,
// Back and the transcript load (search.js) stay the single-chat code paths. Text is written with textContent only.
// MSGR-13.10-DESKTOP: every column keeps its own scroll position. A preview column scrolls independently; the transcript it
// kept returns at that column's last position (and newest-window flag), and moving a column within #columns re-applies its
// position (a moved scroll container is reset by the platform). transcript.js then measures the handed-back position.
// MSGR-14.15-DESKTOP: message links moved into a preview are inert there (tabIndex -1, aria-disabled) and live again on hand-back;
// MSGR-14.11-DESKTOP: so are the inline thumbnails that open the image viewer; MSGR-14.6-DESKTOP: and own bubbles' menu triggers;
// MSGR-14.5-DESKTOP: and every row's React action.
// Signals: #columns data-state once restore settled (restored | default | unavailable), data-saved once per answered save.
(() => {
  const by = (id) => document.getElementById(id);
  const workspace = by('workspace'), columns = by('columns'), active = by('conversation'), rows = by('chat-rows'), toggle = by('multi-toggle');
  const hint = by('multi-hint'), slot = by('column-slot'), closer = by('column-close'), transcript = by('transcript'), details = by('details-close');
  const adds = by('chat-row-adds');
  if (!workspace || !columns || !active || !rows || !toggle || !hint || !slot || !closer || !transcript || !adds) return;
  const bridge = window.msgr ?? null;
  const wide = window.matchMedia('(min-width: 1600px)'), column = window.matchMedia('(min-width: 900px)');
  const limit = () => (wide.matches ? 4 : 3);
  const tints = ['orange', 'green', 'blue', 'purple'], svg = 'http://www.w3.org/2000/svg';
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  /** The nearest ancestor of `node` (itself included) up to `stop` whose data-<key> is `value`. */
  const marked = (node, stop, key, value) => { for (let e = node; e && e !== stop; e = e.parentNode) if (e.dataset?.[key] === value) return true; return false; };
  const icon = (size, d) => {
    const s = document.createElementNS(svg, 'svg'), path = document.createElementNS(svg, 'path');
    s.setAttribute('class', 'icon'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true'); path.setAttribute('d', d); s.append(path);
    return s;
  };
  const button = (cls, label) => { const b = el('button', cls); b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };

  let multi = false, open = [], current = 0, routing = false, touched = false, restored = bridge === null, saves = 0, sent = '';
  /** Preview columns, by ref: every open chat except the active one. */
  const previews = new Map();
  const preview = (ref) => {
    const known = previews.get(ref);
    if (known) return known;
    const node = el('section', 'conversation column column-preview'), head = el('header', 'conversation-head'), avatar = el('span', 'avatar');
    const title = el('div', 'conversation-title'), name = el('span', 'conversation-name'), num = el('span', 'column-slot'), close = button('column-close');
    const log = el('div', 'transcript'), composer = el('div', 'composer'), field = el('span', 'composer-field');
    // The active composer's shape (index.html): Add attachment, the field, Send; disabled until the column is active.
    const attach = button('button-icon', 'Add attachment'), send = button('button-accent');
    attach.disabled = true; attach.append(icon('22', 'M12 5v14M5 12h14')); send.disabled = true; send.textContent = 'Send';
    close.dataset.column = 'close'; close.append(icon('16', 'M6 6l12 12M18 6L6 18'));
    avatar.setAttribute('aria-hidden', 'true'); log.setAttribute('role', 'log'); field.setAttribute('role', 'textbox'); field.setAttribute('aria-disabled', 'true');
    title.append(name); head.append(avatar, title, num, close); composer.append(attach, field, send); node.append(head, log, composer);
    const p = { node, avatar, name, num, close, log, field, top: undefined, live: 'false' };
    // A preview scrolls on its own; its position is remembered for the hand-back and for any later move of the column.
    log.addEventListener('scroll', () => { if (log.children.length > 0) p.top = log.scrollTop; });
    previews.set(ref, p);
    return p;
  };
  /** The active column's transcript stays with its chat when another column becomes active, at the position it showed
   * (MSGR-13.10-DESKTOP: its scrollTop, re-applied once the preview is placed, and whether it showed the newest window). */
  const keep = (ref) => {
    if (ref === undefined) return;
    const p = preview(ref);
    p.top = transcript.scrollTop; p.live = transcript.dataset.live ?? 'false';
    p.log.replaceChildren(...Array.from(transcript.children));
    inert(p.log, true);
  };
  /** MSGR-14.15-DESKTOP: search.js opens a message link only from #transcript, so a link kept in a preview column is made
   * inert there (out of the Tab order, announced as unavailable; workspace.css drops its pointer) and live again when the
   * column hands its transcript back. A click in a preview only activates the column, as before. */
  // MSGR-14.4-DESKTOP: so are a kept row's Reply action and its quote block (quote.js and search.js act only inside
  // #transcript); an unavailable quote stays out of the Tab order either way.
  const inert = (log, on) => {
    const walk = (n) => {
      // MSGR-14.11-DESKTOP: an inline thumbnail (it opens the image viewer from #transcript only) is made inert the same way;
      // MSGR-14.6-DESKTOP: so is an own bubble's message-menu trigger (compose.js opens the menu from #transcript only).
      // MSGR-14.12-DESKTOP: gif.js removes a moved GIF's Play / Pause; one still present is inert the same way.
      // MSGR-14.16-DESKTOP: a stored link-preview card (preview.js opens it from #transcript only) is inert the same way.
      // MSGR-14.5-DESKTOP: so is a row's React action (reactions.js opens the six-emoji row from #transcript only).
      // MSGR-14.7-DESKTOP: so is a row's Delete for me action (delete.js asks only for a row of #transcript).
      if (n.className === 'msg-link' || n.className === 'msg-thumb' || n.className === 'msg-actions' || n.className === 'msg-reply'
        || n.className === 'msg-quote' || n.className === 'msg-gif-play' || n.className === 'msg-preview' || n.className === 'msg-react'
        || n.className === 'msg-delete') {
        const usable = n.className !== 'msg-quote' || n.dataset.state === 'available';
        n.tabIndex = on || !usable ? -1 : 0;
        if (on || !usable) n.setAttribute('aria-disabled', 'true'); else n.removeAttribute('aria-disabled');
      } else Array.from(n.children).forEach(walk);
    };
    Array.from(log.children).forEach(walk);
  };
  // Incoming reads share search.js's reconciliation, without selecting this column or replacing kept nodes. A navigated
  // column keeps its older window. The transcript keeper observes the mutation and preserves its newest/anchor position.
  columns.addEventListener('msgr:column-refresh', (event) => {
    const p = previews.get(event.detail.ref);
    if (!p || !open.includes(event.detail.ref) || event.detail.ref === open[current] || p.live !== 'true') return;
    event.detail.apply(p.log); inert(p.log, true);
  });
  /** Selects `row` through ui.js (and search.js loads its transcript) without counting as a row click here. A preview
   * that kept a transcript hands those nodes back first, at the position that column last showed, and search.js takes them
   * as this selection's load (data-kept). */
  const route = (row) => {
    const ref = row.dataset.ref ?? '', kept = previews.get(ref);
    if (kept && kept.log.children.length > 0) {
      transcript.replaceChildren(...Array.from(kept.log.children)); inert(transcript, false); transcript.scrollTop = kept.top ?? 0;
      transcript.dataset.live = kept.live ?? 'false'; transcript.dataset.kept = ref;
    }
    routing = true;
    try { row.click(); } finally { routing = false; delete transcript.dataset.kept; }
  };
  /** Puts a column at slot i; moving a scroll container resets its position, so its transcript's scrollTop is carried over. */
  const place = (node, i, log, top) => {
    if (columns.children[i] === node) return;
    const at = top ?? log.scrollTop;
    columns.insertBefore(node, columns.children[i] ?? null);
    if (log.scrollTop !== at) log.scrollTop = at;
  };
  const closeDetails = () => { if (multi && workspace.dataset.details === 'open' && details) details.click(); };

  /** One slot per row in #chat-row-adds, in row order: [the "+N" button, the open number]. */
  const slots = new Map();
  const slotFor = (ref) => {
    const known = slots.get(ref);
    if (known) return known;
    const node = el('span', 'chat-row-add-slot'), add = button('chat-row-add'), num = el('span', 'chat-row-slot');
    node.dataset.row = ref; num.setAttribute('aria-hidden', 'true'); node.append(add, num);
    const s = { node, add, num };
    slots.set(ref, s);
    return s;
  };
  const paintRows = () => {
    const n = open.length, room = multi && n < limit(), list = Array.from(rows.children);
    const listed = new Set(list.map((r) => r.dataset.ref ?? ''));
    for (const [ref, s] of slots) if (!listed.has(ref)) { s.node.remove(); slots.delete(ref); }
    adds.hidden = !multi;
    list.forEach((row, i) => {
      const ref = row.dataset.ref ?? '', s = slotFor(ref), at = open.indexOf(ref);
      if (adds.children[i] !== s.node) adds.insertBefore(s.node, adds.children[i] ?? null);
      const shown = multi && at >= 0 && n > 1, offer = multi && at < 0 && room, title = row.dataset.title || 'Unknown';
      s.add.hidden = !offer; write(s.add, offer ? `+${n + 1}` : '');
      if (offer) { s.add.setAttribute('aria-label', `Open ${title} in window ${n + 1}`); s.add.title = `Open as window ${n + 1}`; }
      s.num.hidden = !shown; write(s.num, shown ? String(at + 1) : '');
      if (shown) { row.dataset.openSlot = String(at + 1); row.setAttribute('aria-description', `Open in window ${at + 1}`); } else {
        delete row.dataset.openSlot; row.removeAttribute('aria-description');
      }
    });
  };
  const paint = () => {
    const n = open.length, many = multi && n > 1;
    for (const [ref, p] of previews) if (!open.includes(ref) || ref === open[current]) { p.node.remove(); previews.delete(ref); }
    open.forEach((ref, i) => {
      const p = i === current ? null : preview(ref), node = p === null ? active : p.node;
      if (p === null) place(node, i, transcript); else place(node, i, p.log, p.top);
      const d = rowFor(ref)?.dataset ?? {}, title = d.title || 'Unknown';
      node.dataset.ref = ref; node.dataset.slot = String(i + 1);
      if (many && i === current) node.dataset.active = 'true'; else delete node.dataset.active;
      node.setAttribute('aria-label', many ? `Window ${i + 1}: ${title}` : 'Conversation');
      if (p === null) return;
      write(p.name, title); write(p.avatar, d.initials || ''); p.avatar.className = tints.includes(d.tint) ? `avatar tint-${d.tint}` : 'avatar';
      // MSGR-33.8-DESKTOP: the preview header's avatar wears the dot the row (chats.js) says its direct person allows.
      window.msgrShotsDot?.mark(p.avatar, d.allowsShots === 'true' && d.kind === 'direct', title, 'hidden');
      write(p.num, String(i + 1)); p.num.title = `Window ${i + 1}`; p.num.hidden = !many; p.close.hidden = !many;
      p.close.setAttribute('aria-label', `Close window ${i + 1}`); write(p.field, `Message ${title}`); p.field.setAttribute('aria-label', `Message ${title}`);
    });
    if (n === 0) { delete active.dataset.ref; delete active.dataset.slot; delete active.dataset.active; active.setAttribute('aria-label', 'Conversation'); }
    write(slot, String(current + 1)); slot.hidden = !many; slot.dataset.filled = 'true';
    slot.title = 'Active window: clicking a chat on the left replaces this one';
    closer.hidden = !many; closer.setAttribute('aria-label', `Close window ${current + 1}`);
    if (multi) workspace.dataset.multi = 'true'; else delete workspace.dataset.multi;
    columns.dataset.count = String(n);
    toggle.setAttribute('aria-pressed', String(multi)); toggle.title = `Multi-chat: open up to ${limit()} chats side by side`;
    const full = n >= limit();
    hint.hidden = !multi; hint.dataset.full = String(multi && full);
    write(hint, !multi ? '' : full ? `All ${limit()} windows are open. Close one to add another, or click a chat to replace the active window.`
      : `Click a chat to replace the active window. Use +${n + 1} to open it beside the others.`);
    paintRows();
  };
  // One save in flight at a time: a change made meanwhile replaces the queued layout, so a burst costs two writes at most.
  let flying = false, queued = null, wire = '';
  const flush = () => {
    if (queued === null) return;
    const layout = queued, text = JSON.stringify(layout);
    queued = null;
    if (text === wire) return;
    flying = true; wire = text;
    void bridge.invoke('chats.setLayout', layout).catch(() => null).then(() => { flying = false; columns.dataset.saved = String(++saves); flush(); });
  };
  const save = () => {
    if (bridge === null) return;
    const layout = { multi, activeIndex: open.length ? current : 0, refs: open.join(' ') }, text = JSON.stringify(layout);
    if (text === sent) return;
    sent = text; queued = layout;
    if (!flying) flush();
  };
  /** Makes column i active (its row selected through ui.js); a column whose row is gone is closed instead. */
  const activate = (i) => {
    const row = rowFor(open[i]);
    if (row === null) { drop(i); return; }
    if (i !== current && current < open.length) keep(open[current]);
    current = i; route(row);
  };
  /** Closes column i without asking (a gone row, the width limit); the active one hands over to its left neighbour. */
  function drop(i) {
    const was = current;
    open.splice(i, 1);
    if (open.length === 0) { current = 0; return; }
    if (i < was) current = was - 1;
    else if (i === was) { current = Math.max(0, i - 1); const row = rowFor(open[current]); if (row === null) drop(current); else route(row); }
  }
  const dropRightmost = () => { let i = open.length - 1; if (i === current) i--; drop(i); };

  // A row click (after ui.js selected the row and search.js began loading its transcript).
  rows.addEventListener('click', (event) => {
    if (routing) return;
    const row = event.target.closest('[role="option"]');
    if (row === null || row.parentNode !== rows || !row.dataset.ref) return;
    const ref = row.dataset.ref, at = open.indexOf(ref);
    touched = true;
    if (at >= 0) { if (at !== current) { keep(open[current]); current = at; } }
    else if (open.length === 0 || !multi) { open = [ref]; current = 0; }
    else open[current] = ref;
    paint(); save();
  });
  /** Opens `row`'s chat as the next column and makes it the active one (the "+N" button's path and Cmd/Ctrl+Enter's). */
  const openNext = (ref, row) => {
    touched = true;
    if (open.length > 0) keep(open[current]);
    open.push(ref); current = open.length - 1;
    route(row);
    paint(); save();
  };
  // A "+N" button (a click, or Enter/Space on it): that chat opens as the next column and becomes the active one.
  adds.addEventListener('click', (event) => {
    let node = event.target;
    while (node && node.parentNode !== adds) node = node.parentNode;
    const ref = node?.dataset?.row, s = ref ? slots.get(ref) : undefined, row = ref ? rowFor(ref) : null;
    if (!s || s.add.hidden || row === null || !multi || open.includes(ref) || open.length >= limit()) return;
    openNext(ref, row);
  });
  // MSGR-13.9-DESKTOP: shortcuts.js asks for a column change with ONE synchronous `msgr:column` event on #columns and reads the answer
  // from detail.outcome: focus {index} (Cmd/Ctrl+1..4: only while Multi is on and that column is open), close (Cmd/Ctrl+W: the
  // active column, never the last one, the close control's own path) and open {ref} (Cmd/Ctrl+Enter: that row's chat as the next
  // column, turning Multi on; an open chat is only focused; at the limit it says `full`). Every change is saved like a click's.
  columns.addEventListener('msgr:column', (event) => {
    const d = event.detail;
    if (!d || typeof d !== 'object') return;
    d.outcome = 'none';
    if (d.action === 'focus') {
      if (multi && Number.isInteger(d.index) && d.index >= 0 && d.index < open.length) { touched = true; if (d.index !== current) activate(d.index); paint(); save(); d.outcome = 'focused'; }
    } else if (d.action === 'close') {
      if (multi && open.length > 1) { touched = true; const i = current; open.splice(i, 1); current = Math.max(0, i - 1); activate(current); paint(); save(); d.outcome = 'closed'; }
    } else if (d.action === 'open') {
      const ref = typeof d.ref === 'string' ? d.ref : '', row = ref === '' ? null : rowFor(ref);
      if (row === null) return;
      if (!multi) { multi = true; if (open.length === 0) { const sel = Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true'); if (sel?.dataset.ref) open = [sel.dataset.ref]; } closeDetails(); }
      if (open.includes(ref)) { touched = true; const at = open.indexOf(ref); if (at !== current) activate(at); paint(); save(); d.outcome = 'focused'; }
      else if (open.length >= limit()) { paint(); d.outcome = 'full'; }
      else { openNext(ref, row); d.outcome = 'opened'; }
    }
  });
  // A click inside a column activates it; its close control closes it (never the last column: it is not shown then).
  columns.addEventListener('click', (event) => {
    let node = event.target;
    while (node && node.parentNode !== columns) node = node.parentNode;
    const i = node ? open.indexOf(node.dataset?.ref) : -1;
    if (i < 0) return;
    if (marked(event.target, node, 'column', 'close')) {
      if (!multi || open.length <= 1) return;
      touched = true;
      // The closed chat's transcript goes with it; the column on its left (else the next) becomes active.
      if (i === current) { open.splice(i, 1); current = Math.max(0, i - 1); activate(current); } else drop(i);
    } else if (i !== current) { touched = true; activate(i); } else return;
    paint(); save();
  });
  toggle.addEventListener('click', () => {
    touched = true;
    if (multi) { multi = false; open = open.length ? [open[current]] : []; current = 0; } else {
      multi = true;
      const selected = Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true');
      if (open.length === 0 && selected?.dataset.ref) open = [selected.dataset.ref];
      closeDetails();
    }
    paint(); save();
  });
  wide.addEventListener('change', () => {
    let changed = false;
    while (multi && open.length > limit()) { dropRightmost(); changed = true; }
    paint(); if (changed) save();
  });
  // In Multi the details are an overlay (workspace.css): re-closed after ui.js re-opens them on crossing 900 px.
  column.addEventListener('change', closeDetails);

  const restore = async () => {
    // The read is sent before any later save, and a change the user made meanwhile wins over the stored layout.
    restored = true;
    const l = await bridge.invoke('chats.layout', {}).catch(() => null);
    if (l === null) { columns.dataset.state = 'unavailable'; return; }
    const refs = (typeof l.refs === 'string' && l.refs !== '' ? l.refs.split(' ') : []).filter((ref, i, all) => all.indexOf(ref) === i && rowFor(ref) !== null);
    if (touched || refs.length === 0) { columns.dataset.state = 'default'; return; }
    multi = l.multi === true; open = multi ? refs.slice(0, 4) : refs.slice(0, 1);
    current = Number.isInteger(l.activeIndex) ? Math.max(0, Math.min(open.length - 1, l.activeIndex)) : 0;
    while (open.length > limit()) dropRightmost();
    route(rowFor(open[current])); closeDetails();
    paint();
    sent = wire = JSON.stringify({ multi, activeIndex: current, refs: open.join(' ') });
    columns.dataset.state = 'restored';
  };
  // The chat list changed: a column whose row is gone closes; the first rows of a linked list trigger the restore.
  const listed = () => {
    let changed = false;
    for (let i = open.length - 1; i >= 0; i--) if (rowFor(open[i]) === null) { drop(i); changed = true; }
    paint();
    if (changed) save();
    if (!restored && rows.children.length > 0 && rows.dataset.state !== 'unlinked') void restore();
  };
  new MutationObserver(listed).observe(rows, { childList: true });
  paint();
})();
