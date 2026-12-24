'use strict';
// Chat list and New message (MSGR-13.2-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority
// is the frozen window.msgr.invoke bridge over chats.status, chats.list, chats.contact and chats.start (no aci, number, hash
// or key ever crosses; filtering contacts is local, so no search query can leave). It renders #chat-rows as the
// [role="option"] rows ui.js selects (data-title/initials/tint/kind), as the design of record's list (Desktop.dc.html):
// avatar, name, a time column ("Pinned" only for the pinned Note to Self, as iOS ChatRowPresenter.timeLabel; any other row
// shows its time), a one-line preview ("Draft: ..." for a draft), an @ badge when the chat mentions you and the exact unread
// count badge (iOS: no cap); the row label is iOS's `<name>[, <time>][, <n> unread]` (MSGR-30.3-DESKTOP: `<name>[, verified][, <time>]...`);
// message requests are one summary row
// (#chat-requests), never listed. Rows are kept by their opaque ref and only re-painted/re-ordered in place, so a newer chat
// moving up never replaces the selected row element (ui.js keeps the selection and the open conversation as they were),
// and a state a row no longer carries is hidden, never carried over. New message (#new-message, enabled once linked) opens
// the recipient picker: focus moves into its filter, ArrowUp/ArrowDown/Home/End move the active option, typing filters the
// already-synced contacts locally, Enter (or a click) starts the conversation by the contact's opaque ref (the existing
// thread or exactly one new one, resolved in the main process) and selects its row; Escape, the Close button or New
// message again closes it and returns focus to New message. #picker-note says why the list is empty or a start failed
// (loading, unavailable, no contacts on this device, not started). Rows and contacts are each fetched in one parallel batch
// per revision / opening. chats.status is polled every second while the page is visible, every five seconds while it is
// hidden (MSGR-11.71-DESKTOP). A failed poll changes nothing (only an unlinked answer disables New message). Text is written
// with textContent only.
// MSGR-22.5-DESKTOP (ChatListTyping.dc.html): while chats.list says a DIRECT row's peer is typing (`composing`, decided in the main
// process: switch, block, listed, never a request), the row's preview is replaced by span.row-typing ("typing" + three
// aria-hidden .typing-dot) and its accessible name gains ", typing"; when it clears the preview (incl. "Draft: ...") returns,
// each swap playing .swap-in. Only an ON-SCREEN row holds .row-typing (an IntersectionObserver over the rows; without one every
// row counts as on screen), so off-screen rows animate nothing and gain it when scrolled in; a sound-muted row (folders.js
// data-muted="true", announced by its msgr:muted event) never holds it. No live region: the list says nothing by itself.
// MSGR-22.3-DESKTOP: a GROUP row holds it the same way, its text the main process's `composingPhrase` ("Ines is typing",
// "Ines and Jonas are typing", "3 people are typing"), updated in place while shown, and its accessible name gains ", <phrase>".
// MSGR-30.3-DESKTOP (DesktopContactInfo.dc.html): a DIRECT row whose chats.list `verified` is true (the contact's safety number is marked
// verified, decided in the main process) wears the shared verified badge (verified-badge.js) at its avatar's bottom-right corner, sets
// the row's data-verified and says ", verified" in its accessible name; a group or Note to Self row never does, even if the answer says so.
// Signals: #chat-rows data-state once per poll answer, #picker data-state once per picker step; MSGR-22.5-DESKTOP #chat-rows
// data-typing-changes once per applied poll whose typing rows changed, with one msgr:typing event.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), requests = by('chat-requests'), compose = by('new-message');
  const picker = by('picker'), filter = by('picker-filter'), options = by('picker-list'), empty = by('picker-empty');
  const note = by('picker-note'), dismiss = by('picker-close');
  const bridge = window.msgr;
  // Without the bridge (or the markup) there is nothing to list: the list is left exactly as it is.
  if (!bridge || !rows || !requests || !compose || !picker || !filter || !options || !empty || !note || !dismiss) return;
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const count = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const tint = (ref) => tints[parseInt(ref.slice(-2), 16) % tints.length] || '';
  // MSGR-11.78-DESKTOP: requests.js's rows show this same avatar, asked over a synchronous msgr:avatar event on the summary row
  // (no global); its detail {ref, title} gets initials and tint written in place.
  requests.addEventListener('msgr:avatar', (event) => {
    const d = event.detail;
    if (d && typeof d.ref === 'string' && typeof d.title === 'string') { d.initials = initials(d.title); d.tint = tint(d.ref); }
  });

  // Rows, kept by ref: built once, then re-painted and moved only where the order changed.
  const made = new Map();
  // MSGR-22.5-DESKTOP: the typing swap. Shown only while the main process says typing, the row is on screen and not muted.
  const typingNode = (phrase) => {
    const node = el('span', 'row-typing swap-in'), dots = el('span', 'typing-dots');
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) { const dot = el('span', 'typing-dot'); dot.setAttribute('aria-hidden', 'true'); dots.append(dot); }
    const text = el('span', 'row-typing-text'); text.textContent = phrase;
    node.append(text, dots);
    return node;
  };
  // MSGR-22.3-DESKTOP: the phrase is "typing" for a direct row, the main process's group copy for a group row.
  const named = (p) => (p.typingNode ? `${p.label}, ${p.phrase}` : p.label);
  const swapTyping = (p) => {
    const show = p.typing && p.onScreen && p.row.dataset.muted !== 'true';
    // MSGR-22.3-DESKTOP: a shown group phrase that changed (a second typer) is updated in place: no swap-in replayed.
    if (show && p.typingNode) { write(p.typingNode.children[0], p.phrase); return; }
    if (show === (p.typingNode !== null)) return;
    if (show) { p.typingNode = typingNode(p.phrase); p.preview.hidden = true; p.preview.parentNode.insertBefore(p.typingNode, p.preview.nextSibling); }
    else { p.typingNode.remove(); p.typingNode = null; p.preview.className = 'chat-row-preview swap-in'; p.preview.hidden = false; }
    p.row.setAttribute('aria-label', named(p));
  };
  const rowOf = (node) => { const p = made.get(node?.dataset?.ref); return p && p.row === node ? p : null; };
  // The rows' on-screen set (the list is not windowed: every row is in the DOM, so visibility is measured, not assumed).
  const onScreen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    for (const e of entries) { const p = rowOf(e.target); if (p) { p.onScreen = e.isIntersecting === true; swapTyping(p); } }
  }) : null;
  // folders.js says when a row's sound mute changed (before it re-names the row), so a muted row drops its typing at once.
  rows.addEventListener('msgr:muted', (event) => { const p = rowOf(event.target); if (p) swapTyping(p); });
  const make = (ref) => {
    const row = el('button', 'chat-row'); row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false');
    const avatar = el('span', 'avatar'), text = el('span', 'chat-row-text'), top = el('span', 'chat-row-top'), bottom = el('span', 'chat-row-bottom');
    const name = el('span', 'chat-row-name'), time = el('span', 'chat-row-time'), preview = el('span', 'chat-row-preview');
    const mention = el('span', 'chat-row-mention'), badge = el('span', 'chat-row-badge');
    avatar.setAttribute('aria-hidden', 'true'); mention.textContent = '@';
    top.append(name, time); bottom.append(preview, mention, badge); text.append(top, bottom); row.append(avatar, text);
    avatar.dataset.profileRef = ref;
    // MSGR-22.5-DESKTOP: without an IntersectionObserver every row counts as on screen.
    const parts = { row, avatar, name, time, preview, mention, badge, label: '', typing: false, phrase: 'typing', typingNode: null, onScreen: onScreen === null };
    made.set(ref, parts);
    onScreen?.observe(row);
    return parts;
  };
  const paint = (p, r) => {
    const d = p.row.dataset, title = typeof r.title === 'string' && r.title !== '' ? r.title : 'Unknown';
    const unread = count(r.unreadCount, Number.MAX_SAFE_INTEGER), draft = typeof r.draftPreview === 'string' ? r.draftPreview : '';
    d.ref = r.ref; d.title = title; d.initials = initials(title); d.kind = typeof r.kind === 'string' ? r.kind : '';
    // MSGR-13.7-DESKTOP: the row menu's Pin / Unpin reads this (the converged pinned state chats.list answers as onTop).
    d.pinned = String(r.onTop === true);
    d.tint = d.kind === 'noteToSelf' ? '' : tint(r.ref);
    // As iOS ChatRowPresenter (MSGR-4.5-IOS): "Pinned" only for the pinned Note to Self; every other row (pinned or not)
    // shows its own time label. The badge is the exact unread count (no cap); the label is `<name>[, <time>][, <n> unread]`.
    const time = d.kind === 'noteToSelf' && r.onTop === true ? 'Pinned' : (typeof r.timeLabel === 'string' ? r.timeLabel : '');
    // MSGR-30.3-DESKTOP: the verified badge on a DIRECT contact's avatar. chats.list decides (`verified`); the kind is re-checked here
    // as defence in depth, so a group or Note to Self row never wears it. write() above rewrites the avatar's text (which drops its
    // children when the initials change), so mark() runs after it on every paint and keeps exactly one badge or none.
    const verified = r.verified === true && d.kind === 'direct';
    d.verified = String(verified);
    p.avatar.className = d.tint ? `avatar tint-${d.tint}` : 'avatar'; write(p.avatar, d.initials);
    window.msgrVerifiedBadge?.mark(p.avatar, verified, title);
    // MSGR-33.8-DESKTOP: the screenshot dot on a DIRECT person's avatar (top-left), after the badge it defers to. chats.list decides
    // (`allowsShots`); the kind is re-checked here, so a group or Note to Self row never wears it. The row is role=option (its
    // children are presentational), so "allows screenshots" also joins the row's label below.
    const shots = r.allowsShots === true && d.kind === 'direct';
    d.allowsShots = String(shots);
    window.msgrShotsDot?.mark(p.avatar, shots, title, 'hidden');
    write(p.name, title); write(p.time, time);
    // MSGR-19.3-DESKTOP: what toasts.js's arrival scan compares per row (it reads only rows whose activity moved): the opaque
    // activity token (never the day-relative time label, which a new day changes with no message), unread and mention.
    const token = count(r.activity, Number.MAX_SAFE_INTEGER);
    d.unread = String(unread); d.order = String(token); d.activity = `${token} ${unread} ${r.mentioned === true}`;
    // MSGR-33.11-DESKTOP: a LOCKED chat (chats.list `locked`: its screenshot requirement applies and this computer cannot block screenshots;
    // the kind is re-checked here) shows only "Locked: screenshots allowed", over any draft (the main process sends none for it).
    const locked = r.locked === true && (d.kind === 'direct' || d.kind === 'group');
    d.locked = String(locked);
    // MSGR-16.7-DESKTOP: chats.list's `notify` (decided in the main process, at the poll's time): a chat that does not alert (muted) or alerts only for a
    // mention (mentions). A missing field reads `all`; a word outside the closed three reads `muted` (no alert). sounds.js and toasts.js read data-notify.
    const notify = r.notify === undefined || r.notify === 'all' ? 'all' : r.notify === 'mentions' ? 'mentions' : 'muted';
    d.notify = notify;
    write(p.preview, locked ? 'Locked: screenshots allowed' : draft !== '' ? `Draft: ${draft}` : '');
    p.mention.hidden = r.mentioned !== true;
    p.badge.hidden = unread === 0; write(p.badge, unread === 0 ? '' : String(unread));
    // MSGR-22.5-DESKTOP: the typing phrase joins the label as ONE more phrase while .row-typing shows (MSGR-22.3-DESKTOP: direct
    // and group rows; a group row's phrase is its composingPhrase, "Ines is typing" / "Ines and Jonas are typing" / "3 people are typing").
    p.label = [title, verified ? 'verified' : '', shots ? 'allows screenshots' : '', locked ? 'locked' : '', notify === 'muted' ? 'muted' : notify === 'mentions' ? 'mentions only' : '', time, unread > 0 ? `${unread} unread` : ''].filter((s) => s !== '').join(', ');
    const group = d.kind === 'group' && typeof r.composingPhrase === 'string' && r.composingPhrase !== '';
    // MSGR-11.269 nit 3: typing never replaces "Locked: screenshots allowed" (the main process withholds it for a locked row; re-checked here).
    p.typing = !locked && r.composing === true && (d.kind === 'direct' || group);
    p.phrase = group ? r.composingPhrase : 'typing';
    swapTyping(p);
    p.row.setAttribute('aria-label', named(p));
  };
  const place = (list) => {
    const keep = new Set(list.map((r) => r.ref));
    for (const [ref, p] of made) if (!keep.has(ref)) { onScreen?.unobserve(p.row); p.row.remove(); made.delete(ref); }
    list.forEach((r, i) => {
      const p = made.get(r.ref) ?? make(r.ref);
      paint(p, r);
      // Only an out-of-place row moves, so the selected (and focused) row is not detached when others move around it.
      if (rows.children[i] !== p.row) rows.insertBefore(p.row, rows.children[i] ?? null);
    });
  };
  const showRequests = (n) => { requests.hidden = n === 0; write(requests, n === 0 ? '' : `${n} message ${n === 1 ? 'request' : 'requests'}`); };

  let linked = false, revision = null, picked = null, snapshots = 0, asks = 0, polls = Promise.resolve(), typingChanges = 0;
  /** The refs the main process says are typing (MSGR-22.3-DESKTOP: with their phrase), in row order, as one comparable string. */
  const typingRefs = () => Array.from(made.values()).filter((p) => p.typing).map((p) => `${p.row.dataset.ref}:${p.phrase}`).join(' ');
  /** Indices 0..n-1 of `channel`, requested together (the main process serves them from one snapshot). MSGR-11.71-DESKTOP
   *  N3 (one IPC per index) is declined, reasons in docs/evidence/chats-nits-msgr-11.71-desktop.md: each index is an O(1)
   *  read of the snapshot chats.status already derived (no re-derivation), the fan-out runs only when the revision moves or
   *  the picker opens, and a collection channel is a new reviewed capability with its own contract record (as
   *  sync.conversations was, MSGR-11.126-DESKTOP), outside this nit ticket. */
  const batch = (channel, n) => Promise.all(Array.from({ length: n }, (_, index) => bridge.invoke(channel, { index }).catch(() => null)));
  const fetchRows = async (n) => {
    const list = await batch('chats.list', n);
    // A failed or vanished row keeps the previous list; the next revision rebuilds it.
    return list.every((r) => r && r.found === true && typeof r.ref === 'string' && r.ref !== '') ? list : null;
  };
  // MSGR-19.3-DESKTOP: polls run one at a time, each numbered when it is asked for (rows data-asked, synchronously), so
  // search.js can tell a snapshot asked before a focus change from one asked after it.
  const refresh = () => { const asked = ++asks; rows.dataset.asked = String(asked); polls = polls.then(() => poll(asked), () => poll(asked)); return polls; };
  const poll = async (asked) => {
    const s = await bridge.invoke('chats.status', {}).catch(() => null);
    let applied = false, changed = false;
    // A failed poll is not an unlink: the linked state, New message and an open picker stay as they were.
    if (s !== null) linked = s.linked === true;
    compose.disabled = !linked;
    if (!linked) close(false, true);
    if (s !== null && s.revision !== revision) {
      const list = linked ? await fetchRows(count(s.rows, 500)) : [];
      if (list !== null) {
        const before = typingRefs();
        place(list); showRequests(linked ? count(s.requests, 100000) : 0); revision = s.revision; applied = true; changed = true;
        // MSGR-22.5-DESKTOP: ONE change event per applied answer whose typing rows changed (signal: data-typing-changes).
        if (before !== typingRefs()) { rows.dataset.typingChanges = String(++typingChanges); rows.dispatchEvent(new CustomEvent('msgr:typing', { detail: { changes: typingChanges } })); }
      }
    }
    rows.dataset.state = s === null ? 'unavailable' : linked ? 'linked' : 'unlinked';
    // Only a successfully applied snapshot can drive arrival detection. A failed list must be retried, not consumed.
    if (s !== null && (applied || s.revision === revision)) {
      rows.dataset.snapshot = String(++snapshots);
      rows.dispatchEvent(new CustomEvent('msgr:chats', { detail: { linked, changed, asked } }));
    }
  };
  // search.js asks for a snapshot at once when focus or visibility changes (the arrival catch-up reads it).
  rows.addEventListener('msgr:chats-refresh', () => { void refresh(); });
  // The main process does not push: one timer at a time, re-armed after each answer: every second while the page is visible
  // (arrival detection keys off these polls), every five seconds while it is hidden (MSGR-11.71-DESKTOP, as sync.js backs
  // off). Becoming visible re-arms a pending hidden-cadence timer at the visible one, so the list is never more than a
  // second stale once shown (toasts.js's catch-up still asks for its numbered snapshot at once).
  const visibleMs = 1000, hiddenMs = 5000;
  let timer = null;
  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; void refresh().then(schedule, schedule); }, document.hidden ? hiddenMs : visibleMs);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || timer === null) return;
    clearTimeout(timer); timer = null; schedule();
  });

  // The recipient picker.
  let contacts = [], shown = [], active = -1, starting = false, loading = false, unavailable = false;
  const setOpen = (open) => { picker.hidden = !open; compose.setAttribute('aria-expanded', String(open)); };
  const say = (text) => { note.hidden = text === ''; write(note, text); };
  const activate = (i) => {
    active = shown.length === 0 ? -1 : Math.max(0, Math.min(shown.length - 1, i));
    shown.forEach((c, n) => c.option.setAttribute('aria-selected', String(n === active)));
    filter.setAttribute('aria-activedescendant', active >= 0 ? shown[active].option.id : '');
  };
  const show = () => {
    const q = String(filter.value).trim().toLowerCase();
    shown = contacts.filter((c) => q === '' || c.name.toLowerCase().includes(q));
    options.replaceChildren(...shown.map((c) => c.option));
    // While the contacts load (or after they failed to) the note speaks; "No matching contact" means a real empty match, so
    // with no contact at all it never shows (MSGR-11.71-DESKTOP: the note says there are none, typed or not).
    empty.hidden = loading || unavailable || contacts.length === 0 || shown.length > 0;
    activate(0);
  };
  function close(restore, signal) {
    if (picker.hidden) return;
    setOpen(false); options.replaceChildren(); contacts = []; shown = []; active = -1; filter.value = ''; picked = null; loading = false;
    unavailable = false; say('');
    if (restore) compose.focus();
    if (signal) picker.dataset.state = 'closed';
  }
  const open = async () => {
    if (!linked || !picker.hidden) return;
    const session = {};
    picked = session; filter.value = ''; empty.hidden = true; loading = true; unavailable = false; say('Loading contacts…');
    setOpen(true); filter.focus();
    const s = await bridge.invoke('chats.status', {}).catch(() => null);
    const answers = s === null ? [] : await batch('chats.contact', count(s.contacts, 1000));
    if (picked !== session) return;
    loading = false;
    const failed = s === null || answers.some((c) => c === null);
    const list = answers.filter((c) => c && c.found === true && typeof c.ref === 'string' && c.ref !== '')
      .map((c) => ({ ref: c.ref, name: typeof c.name === 'string' && c.name !== '' ? c.name : 'Unknown' }));
    contacts = list.map((c, n) => {
      const option = el('button', 'picker-option'); option.type = 'button'; option.id = `picker-option-${n}`; option.tabIndex = -1;
      option.setAttribute('role', 'option'); option.setAttribute('aria-selected', 'false'); option.textContent = c.name;
      return { ...c, option };
    });
    unavailable = failed && list.length === 0;
    say(failed ? (list.length === 0 ? 'Contacts are unavailable right now. Close and try again.' : 'Some contacts could not be loaded.')
      : list.length === 0 ? 'No contacts on this device yet.' : '');
    show();
    picker.dataset.state = failed ? 'unavailable' : 'ready';
  };
  const start = async (contact) => {
    if (starting || contact === undefined) return;
    starting = true;
    try {
      const r = await bridge.invoke('chats.start', { ref: contact.ref }).catch(() => null);
      if (!r || r.started !== true) {
        // The pick is kept on screen with the reason; nothing was started.
        say(`Couldn't start a chat with ${contact.name}. Close and try again.`);
        picker.dataset.state = 'refused'; return;
      }
      close(false, false); revision = null;
      await refresh();
      const p = made.get(r.ref);
      if (p) { p.row.focus(); p.row.click(); }
      picker.dataset.state = 'started';
    } finally { starting = false; }
  };
  // New message toggles: a second press (pointer or keyboard) closes the open picker, as the Close button does.
  compose.addEventListener('click', () => { if (picker.hidden) void open(); else close(true, true); });
  dismiss.addEventListener('click', () => close(true, true));
  filter.addEventListener('input', show);
  filter.addEventListener('keydown', (event) => {
    const moves = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: shown.length - 1 };
    if (Object.hasOwn(moves, event.key)) { event.preventDefault(); activate(moves[event.key]); return; }
    if (event.key === 'Enter') { event.preventDefault(); void start(shown[active]); return; }
  });
  // Escape closes from anywhere in the picker (the filter, an option or the Close button).
  picker.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); close(true, true); } });
  options.addEventListener('click', (event) => {
    const option = event.target.closest('[role="option"]');
    void start(shown.find((c) => c.option === option));
  });
  void refresh().then(schedule, schedule);
})();
