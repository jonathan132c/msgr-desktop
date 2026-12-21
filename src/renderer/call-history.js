'use strict';
// MSGR-15.15-DESKTOP: the Calls column. The rail's Calls entry (#rail-calls, enabled once the workspace is shown) puts #call-history in the
// chat list's place (#workspace data-list="calls"; call-history.css) and lists the call history over the frozen window.msgr.invoke bridge:
// callHistory.status {} (state, count, revision: one snapshot) then callHistory.row {index} for each row of it. Rows reuse the chat row
// vocabulary: a tile with the initials, the chat's title, the time label and the call's words ("Outgoing voice call · 1:02", "Missed voice
// call"), each a button named "<title>, <words>, <time>". Activating a row returns to the chat list and asks search.js (the
// `msgr:open-message` event on document: {chatRef, messageRef}) to open that conversation: a missed call at its system row, any other at the
// newest message (messageRef ''). No aci, callId or conversation id exists here: only the opaque row ref and message ref main answers.
// Signals: #call-history data-state (empty | ready | unavailable) and data-revision, written once per painted snapshot; a poll that finds the
// same revision paints nothing. The poll runs only while the column is shown and the page visible. Nothing is stored or logged here.
// MSGR-11.284-DESKTOP (review nits of MSGR-15.15): nit 1, show() sets #workspace data-pane 'list' (on a narrow window call-history.css hides the
// column beside an open conversation) and close() restores 'conversation' only while a chat is still selected; nit 2, an unavailable history says
// #call-history-unavailable (msgr-ios's failed-load copy, held in index.html) instead of drawing a blank column; nit 3,
// activate() moves focus it was holding in the column to the opened chat's row, else Back, else the Chats entry, never to <body>.
(() => {
  const by = (id) => document.getElementById(id);
  const entry = by('rail-calls'), column = by('call-history'), list = by('call-history-rows'), empty = by('call-history-empty'), failed = by('call-history-unavailable'), workspace = by('workspace'), chats = by('rail-chats');
  const bridge = window.msgr;
  if (!bridge || !entry || !column || !list || !empty || !workspace) return;
  const pollMs = 1000, maxRows = 500;
  const body = document.body;
  const shownViews = ['workspace', 'settings', 'stories'];
  let open = false, revision = -1, token = 0, timer = null, paneBefore = null;
  const isRef = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  // The avatar (initials, ref tint) is chats.js's ONE rule, asked over its synchronous msgr:avatar event on #chat-requests (requests.js's way).
  const requests = by('chat-requests');
  const avatarOf = (ref, title) => { const detail = { ref, title, initials: '', tint: '' }; requests?.dispatchEvent(new CustomEvent('msgr:avatar', { detail })); return detail; };

  // 'Rendered' is the layout's own answer (offsetParent), so the narrow breakpoint is not repeated here.
  const rendered = (n) => !!n && n.offsetParent != null;
  const activate = (r) => {
    const held = column.contains(document.activeElement);
    close();
    document.dispatchEvent(new CustomEvent('msgr:open-message', { detail: { chatRef: r.chatRef, messageRef: r.messageRef } }));
    if (!held) return; // a pointer click that did not focus the row steals nothing
    const now = document.activeElement;
    if (now && now !== body && !column.contains(now)) return; // ui.js already moved focus (Back on a narrow window)
    const chatRows = by('chat-rows');
    const opened = chatRows ? Array.from(chatRows.children).find((n) => n.dataset.ref === r.chatRef && n.getAttribute('aria-selected') === 'true') : null;
    const target = [opened, by('conversation-back')].find(rendered) ?? chats; // the Chats entry (close() just made it current) is always there
    if (target) target.focus();
  };
  const row = (r) => {
    const look = avatarOf(r.chatRef, r.title);
    const item = el('button', 'chat-row call-row'), avatar = el('span', look.tint ? `avatar tint-${look.tint}` : 'avatar'), content = el('span', 'chat-row-text'), top = el('span', 'chat-row-top');
    const name = el('span', 'chat-row-name'), time = el('span', 'chat-row-time'), preview = el('span', 'chat-row-preview');
    item.type = 'button'; item.dataset.ref = r.chatRef; item.dataset.outcome = r.outcome; item.dataset.direction = r.direction;
    item.setAttribute('aria-label', `${r.title}, ${r.label}, ${r.timeLabel}`);
    avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = look.initials;
    name.textContent = r.title; time.textContent = r.timeLabel; preview.textContent = r.label;
    top.append(name, time); content.append(top, preview); item.append(avatar, content);
    item.addEventListener('click', () => activate(r));
    return item;
  };
  const valid = (r) => r && r.found === true && isRef(r.chatRef) && (r.messageRef === '' || isRef(r.messageRef)) && typeof r.label === 'string' && r.label !== '';
  const paint = (state, rows, rev) => {
    list.replaceChildren(...rows.map(row));
    empty.hidden = !(state === 'ready' && rows.length === 0);
    if (failed) failed.hidden = state !== 'unavailable';
    column.dataset.state = state === 'ready' && rows.length === 0 ? 'empty' : state; column.dataset.revision = String(rev);
  };
  /** One snapshot: callHistory.status, then (only when its revision moved) every row of it. A stale answer (the column closed or reopened meanwhile) paints nothing. */
  const refresh = async () => {
    const mine = ++token;
    const s = await bridge.invoke('callHistory.status', {}).catch(() => null);
    if (mine !== token || !open) return;
    if (!s || s.state !== 'ready' || !Number.isSafeInteger(s.count) || s.count < 0) { if (revision !== -2) { revision = -2; paint('unavailable', [], 0); } return; }
    if (s.revision === revision) return;
    const count = Math.min(s.count, maxRows);
    const answers = await Promise.all(Array.from({ length: count }, (_, index) => bridge.invoke('callHistory.row', { index }).catch(() => null)));
    if (mine !== token || !open) return;
    const rows = answers.filter(valid).map((r) => ({ chatRef: r.chatRef, messageRef: r.messageRef, title: text(r.title, 4096) || 'Unknown', label: text(r.label, 128),
      timeLabel: text(r.timeLabel, 128), outcome: text(r.outcome, 16), direction: text(r.direction, 16) }));
    revision = s.revision;
    paint('ready', rows, s.revision);
  };
  const schedule = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (!open || document.hidden) return;
    timer = setTimeout(() => { timer = null; void refresh().finally(schedule); }, pollMs);
  };
  function close() {
    if (!open) return;
    open = false; token++; revision = -1;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    column.hidden = true; delete workspace.dataset.list; entry.setAttribute('aria-current', 'false');
    if (paneBefore === 'conversation' && workspace.dataset.selected === 'true') workspace.dataset.pane = 'conversation';
    paneBefore = null;
    if (chats) chats.setAttribute('aria-current', body.dataset.view === 'workspace' ? 'page' : 'false');
  }
  const show = () => {
    if (body.dataset.view !== 'workspace' && chats) chats.click(); // ui.js shows the workspace (only for a linked, routed account)
    if (body.dataset.view !== 'workspace' || open) return;
    open = true; revision = -1;
    paneBefore = workspace.dataset.pane ?? null; workspace.dataset.pane = 'list';
    column.hidden = false; workspace.dataset.list = 'calls';
    entry.setAttribute('aria-current', 'page'); if (chats) chats.setAttribute('aria-current', 'false');
    void refresh().finally(schedule);
  };
  const enable = () => { entry.disabled = !shownViews.includes(body.dataset.view ?? ''); if (body.dataset.view !== 'workspace') close(); };
  entry.addEventListener('click', () => { if (!entry.disabled) show(); });
  if (chats) chats.addEventListener('click', () => close());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && open) { void refresh(); } schedule(); });
  if (typeof MutationObserver === 'function') new MutationObserver(enable).observe(body, { attributes: true, attributeFilter: ['data-view'] });
  enable();
})();
