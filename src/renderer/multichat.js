'use strict';
// Multi-chat columns (MSGR-13.8-DESKTOP), as design/exports/DesktopMultiChat.dc.html. A classic deferred script wrapped so
// it adds no global. Its only authority is the frozen window.msgr.invoke bridge over chats.layout and chats.setLayout (the
// open chats as the chat list's opaque row refs; the main process re-derives every ref before it persists anything); without
// the bridge the columns still work and nothing is persisted. It never renders a conversation itself: the existing
// conversation section (#conversation, header + pinned banner + in-chat search + transcript + composer, driven by ui.js and
// search.js) is ALWAYS the active column, moved to the active slot of #columns; every other open chat is a preview column
// beside it (its avatar, name, number, close and the transcript it showed when it was last active, moved, not refetched).
//   - Multi (#multi-toggle, aria-pressed) on: the active chat becomes column 1 and the open-chat hint (#multi-hint) shows.
//     Each unopened row carries a "+N" badge (N = the next column) while fewer than the limit are open; an open row carries
//     its column number. A badge click opens that chat as the next column, which becomes active; a row click replaces the
//     ACTIVE column's chat; a badge or row of an already-open chat focuses its column (a chat is never open twice). A click
//     inside a column makes it active. The active column carries the accent line and the filled number (workspace.css);
//     numbers, the line and close controls show only while more than one column is open, so the last column cannot close.
//     Closing the active column activates the one on its left (else the next). Multi off keeps only the active chat.
//   - Limit: 3 columns below 1600 px, 4 at or above (window.matchMedia, re-evaluated on every crossing). At the limit the
//     badges hide and the hint says so. Crossing down with 4 open closes the rightmost NON-active column: only the column
//     closes, the chat (its row, draft, unread state and stored history) is untouched and can be reopened.
//   - Persistence: once the chat list has rows, chats.layout restores the columns (order, open chats, active column) unless
//     the user already changed them; every later change is saved with chats.setLayout. A chat whose row is gone (it left the
//     list, became inaccessible, or this computer was unlinked, which reloads the window over a wiped store) closes its column.
// Activating a column selects its row through ui.js (a click on the row chats.js keeps by ref), so the header, selection,
// Back and the transcript load (search.js) stay the single-chat code paths. Text is written with textContent only.
// Signals: #columns data-state once restore settled (restored | default | unavailable), data-saved once per answered save.
(() => {
  const by = (id) => document.getElementById(id);
  const workspace = by('workspace'), columns = by('columns'), active = by('conversation'), rows = by('chat-rows'), toggle = by('multi-toggle');
  const hint = by('multi-hint'), slot = by('column-slot'), closer = by('column-close'), transcript = by('transcript'), details = by('details-close');
  if (!workspace || !columns || !active || !rows || !toggle || !hint || !slot || !closer || !transcript) return;
  const bridge = window.msgr ?? null;
  const wide = window.matchMedia('(min-width: 1600px)'), column = window.matchMedia('(min-width: 900px)');
  const limit = () => (wide.matches ? 4 : 3);
  const tints = ['orange', 'green', 'blue', 'purple'], svg = 'http://www.w3.org/2000/svg';
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  /** The nearest ancestor of `node` (itself included) up to `stop` whose data-<key> is `value`. */
  const marked = (node, stop, key, value) => { for (let e = node; e && e !== stop; e = e.parentNode) if (e.dataset?.[key] === value) return true; return false; };

  let multi = false, open = [], current = 0, routing = false, touched = false, restored = bridge === null, saves = 0, sent = '';
  /** Preview columns, by ref: every open chat except the active one. */
  const previews = new Map();
  const preview = (ref) => {
    const known = previews.get(ref);
    if (known) return known;
    const node = el('section', 'conversation column column-preview'), head = el('header', 'conversation-head'), avatar = el('span', 'avatar');
    const title = el('div', 'conversation-title'), name = el('span', 'conversation-name'), num = el('span', 'column-slot'), close = el('button', 'column-close');
    const log = el('div', 'transcript'), composer = el('div', 'composer'), field = el('span', 'composer-field');
    const icon = document.createElementNS(svg, 'svg'), path = document.createElementNS(svg, 'path');
    icon.setAttribute('class', 'icon'); icon.setAttribute('width', '16'); icon.setAttribute('height', '16'); icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true'); path.setAttribute('d', 'M6 6l12 12M18 6L6 18'); icon.append(path);
    close.type = 'button'; close.dataset.column = 'close'; close.append(icon);
    avatar.setAttribute('aria-hidden', 'true'); log.setAttribute('role', 'log'); field.setAttribute('aria-disabled', 'true');
    title.append(name); head.append(avatar, title, num, close); composer.append(field); node.append(head, log, composer);
    const p = { node, avatar, name, num, close, log, field };
    previews.set(ref, p);
    return p;
  };
  /** The active column's transcript stays with its chat when another column becomes active. */
  const keep = (ref) => { if (ref !== undefined) preview(ref).log.replaceChildren(...Array.from(transcript.children)); };
  /** Selects `row` through ui.js (and search.js loads its transcript) without counting as a row click here. */
  const route = (row) => { routing = true; try { row.click(); } finally { routing = false; } };
  const closeDetails = () => { if (multi && workspace.dataset.details === 'open' && details) details.click(); };

  const paintRows = () => {
    const n = open.length, room = multi && n < limit();
    for (const row of Array.from(rows.children)) {
      let badge = Array.from(row.children).find((c) => c.className === 'chat-row-slot') ?? null;
      if (badge === null) { badge = el('span', 'chat-row-slot'); row.append(badge); }
      const at = open.indexOf(row.dataset.ref ?? '');
      const state = multi && at >= 0 && n > 1 ? 'open' : multi && at < 0 && room ? 'add' : 'none';
      badge.dataset.slotState = state; badge.hidden = state === 'none';
      write(badge, state === 'open' ? String(at + 1) : state === 'add' ? `+${n + 1}` : '');
      badge.title = state === 'open' ? `Window ${at + 1}` : state === 'add' ? `Open as window ${n + 1}` : '';
    }
  };
  const paint = () => {
    const n = open.length, many = multi && n > 1;
    for (const [ref, p] of previews) if (!open.includes(ref) || ref === open[current]) { p.node.remove(); previews.delete(ref); }
    open.forEach((ref, i) => {
      const node = i === current ? active : preview(ref).node;
      if (columns.children[i] !== node) columns.insertBefore(node, columns.children[i] ?? null);
      const d = rowFor(ref)?.dataset ?? {}, title = d.title || 'Unknown';
      node.dataset.ref = ref; node.dataset.slot = String(i + 1);
      if (many && i === current) node.dataset.active = 'true'; else delete node.dataset.active;
      node.setAttribute('aria-label', many ? `Window ${i + 1}: ${title}` : 'Conversation');
      if (i === current) return;
      const p = previews.get(ref);
      write(p.name, title); write(p.avatar, d.initials || ''); p.avatar.className = tints.includes(d.tint) ? `avatar tint-${d.tint}` : 'avatar';
      write(p.num, String(i + 1)); p.num.title = `Window ${i + 1}`; p.num.hidden = !many; p.close.hidden = !many;
      p.close.setAttribute('aria-label', `Close window ${i + 1}`); write(p.field, `Message ${title}`);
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
  const save = () => {
    if (bridge === null) return;
    const layout = { multi, activeIndex: open.length ? current : 0, refs: open.join(' ') }, text = JSON.stringify(layout);
    if (text === sent) return;
    sent = text;
    void bridge.invoke('chats.setLayout', layout).catch(() => null).then(() => { columns.dataset.saved = String(++saves); });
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

  // A badge or row click (after ui.js selected the row and search.js began loading its transcript).
  rows.addEventListener('click', (event) => {
    if (routing) return;
    const row = event.target.closest('[role="option"]');
    if (row === null || row.parentNode !== rows || !row.dataset.ref) return;
    const ref = row.dataset.ref, at = open.indexOf(ref);
    touched = true;
    if (at >= 0) { if (at !== current) { keep(open[current]); current = at; } }
    else if (open.length === 0 || !multi) { open = [ref]; current = 0; }
    else if (marked(event.target, row, 'slotState', 'add') && open.length < limit()) { keep(open[current]); open.push(ref); current = open.length - 1; }
    else open[current] = ref;
    paint(); save();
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
    sent = JSON.stringify({ multi, activeIndex: current, refs: open.join(' ') });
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
