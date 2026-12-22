'use strict';
// On-device search (MSGR-13.3-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over search.run, search.result, messages.open and messages.list: the query is answered
// by the main process over the encrypted store (no network exists on that path, and the renderer CSP has connect-src
// 'none'), and every chat and message is named by an opaque ref. As the design of record (Desktop.dc.html):
//   - "Search on this device" (#search-field, the chat list's 44 px field with the Ctrl K hint): typing (debounced) runs
//     search.run over every listed chat and shows the newest-first results (#search-results, chat-row vocabulary: avatar,
//     name + time, a one-line snippet) in place of the rows (#chat-list[data-searching]); ArrowUp/ArrowDown/Home/End move
//     the active result, Enter or a click opens it; Escape (or emptying the field) restores the list. Ctrl/Cmd+K focuses
//     the field from anywhere in the workspace (the rest of the shortcut table is MSGR-13.9-DESKTOP).
//   - "Search in chat" (#conversation-search, the header's 44 px button) opens #chat-search over the open chat only:
//     typing runs search.run scoped to that chat's ref and jumps to the newest match; Enter / Next go to older matches,
//     Shift+Enter / Previous to newer ones, "n of m" counts them; Escape or Close closes it and returns focus.
//   - Opening a result selects its chat through ui.js (a click on the chat row with that ref, which chats.js keeps by ref),
//     then loads that chat's transcript around the message (messages.open + messages.list) into #transcript, scrolls the
//     found message into view and marks it data-highlighted (#transcript data-target = its ref). Selecting a chat any other
//     way loads its newest messages. Text is written with textContent only.
//   - MSGR-13.10-DESKTOP: while the open chat shows its newest messages and the page is visible, the same messages.open
//     re-derives that window every second (no new channel; skipped while any load is in flight, superseded by one; paused
//     while document.hidden, with one re-derive at once when the page shows again). Only when its count or revision differs
//     from what was last applied are the rows fetched again (messages.list) and reconciled IN PLACE by message ref: a kept
//     bubble is never re-created, a new one is inserted where it belongs, a gone one removed. The scroll position is not
//     decided here: transcript.js keeps the newest or the anchored message in view.
//   - MSGR-14.15-DESKTOP: a message's http(s) links are focusable, href-less `a.msg-link` nodes inside its text; a trusted
//     click or Enter/Space on one asks messages.openUrl (opaque refs + the link's index) to open it in the OS default
//     browser. Rendering, receiving and re-deriving never open anything.
//   - MSGR-14.2-DESKTOP: every own bubble carries its state (sending until a local text's relay ack, then sent | delivered | read) and the newest one
//     names it after the time ("13:44 · Delivered", as Desktop.dc.html draws it); a receipt that moves a state moves the
//     revision, so the re-derive repaints it in place. messages.read marks the ACTIVE chat read, only while the page is
//     visible and its newest window (with an incoming message) shows: after a load, a re-derive that changed what shows, a
//     hand-back from a multi-chat column and the page showing again. Preview columns and hidden pages mark nothing.
//   - MSGR-14.4-DESKTOP: a quoting row shows its quote block (span.msg-quote, data-state available | unavailable, the
//     quoted author + the live original's text from messages.list, never cached here); a trusted click or Enter/Space on an
//     available one opens the original by the same navigation as a search result; every quotable row carries the Reply
//     action (button.msg-reply, data-action reply) that quote.js handles (a view-once row, quotable false, or a row without
//     text, a caption-less attachment, gets none and data-quotable="false"), and data-sender, its sender's name as messages.list `sender` attributes it (the quote chip's name).
//   - MSGR-14.6-DESKTOP: an edited message's meta line says "Edited"; an own text message still editable carries
//     data-editable and a trailing button.msg-actions (aria-haspopup=menu, "Message actions") for compose.js's Edit; the
//     bubble's own content semantics are untouched. An edit keeps the message ref, so the re-derive
//     rewrites the kept bubble's text in place (never a second node).
//   - MSGR-14.5-DESKTOP: a reactable row carries the React action (button.msg-react) and its reactions as chips, repainted in
//     place (see reactAction / paintReactions); reactions.js owns the six-emoji row and the picker.
//   - MSGR-14.7-DESKTOP: every row carries the Delete for me action (button.msg-delete, data-action delete) for delete.js; a
//     deleted message leaves the next re-derive (the revision moved), so its bubble is removed in place.
//   - MSGR-14.25-DESKTOP: a text sent from the composer shows as its own bubble at the keypress (data-state sending), before
//     compose.js's send is answered, then adopts the authoritative ref in place and stays sending until the relay ack.
//   - MSGR-21.3-DESKTOP message motion (keyframes in workspace.css): the arrival marks of the block before show() below.
// Signals: #search-results data-state once per answered query (results | empty | cleared | unavailable), #chat-search
// data-state once per in-chat step, #transcript data-state once per transcript load (loaded | navigated | empty | unavailable,
// or kept when a multi-chat column handed back the transcript it kept), then data-load (that load's number, written last,
// which transcript.js reads as "a fresh load") and data-live ("true" while the newest window shows); data-refreshed once per
// re-derive that changed what shows (an unchanged one writes nothing). The steady cost of an idle open chat is therefore ONE
// messages.open a second while the page is visible (none while hidden); its window comes from the cached derive (search.ts
// transcript()), but its listed-chat check still reads the store (search-boundary.ts: ONE chat-list build); the messages.list
// fan-out (up to 200 calls) runs only for a load and a re-derive whose revision moved (a write, a passed timer, a new label day).
(() => {
  const by = (id) => document.getElementById(id);
  const list = by('chat-list'), field = by('search-field'), results = by('search-results'), note = by('search-note'), rows = by('chat-rows');
  const transcript = by('transcript'), toggle = by('conversation-search'), bar = by('chat-search'), inField = by('chat-search-field');
  const count = by('chat-search-count'), prev = by('chat-search-prev'), next = by('chat-search-next'), dismiss = by('chat-search-close');
  const bridge = window.msgr;
  // Without the bridge (or the markup) there is nothing to search: the page is left exactly as it is.
  if (!bridge || !list || !field || !results || !note || !rows || !transcript || !toggle || !bar || !inField || !count || !prev || !next || !dismiss) return;
  const debounceMs = 150;
  const clamp = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const str = (v) => (typeof v === 'string' ? v : '');
  const rowFor = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  // messages.list indexes ONE main-process snapshot. Navigation, refresh and arrival scans share this lane, including
  // the complete list fan-out; a later messages.open must never replace a snapshot that is still being read.
  let reading = Promise.resolve();
  const readWindow = (chatRef, messageRef, unchanged = '') => {
    const work = async () => {
      const o = await bridge.invoke('messages.open', { chatRef, messageRef }).catch(() => null);
      const seen = o?.found === true && str(o.revision) !== '' ? `${clamp(o.count, 200)} ${o.revision}` : '';
      const same = seen !== '' && seen === unchanged;
      const answers = o?.found === true && !same ? await Promise.all(Array.from({ length: clamp(o.count, 200) },
        (_, index) => bridge.invoke('messages.list', { index }).catch(() => null))) : [];
      return { o, seen, answers, same, failed: o === null || answers.some((m) => !m || m.found !== true) };
    };
    const answer = reading.then(work); reading = answer.catch(() => null); return answer;
  };
  /** One search: a count, then every result of that snapshot in one parallel batch; null when any answer failed. */
  const run = async (text, chatRef) => {
    const s = await bridge.invoke('search.run', { text, chatRef }).catch(() => null);
    if (s === null) return null;
    const answers = await Promise.all(Array.from({ length: clamp(s.count, 100) }, (_, index) => bridge.invoke('search.result', { index }).catch(() => null)));
    return answers.every((r) => r && r.found === true && typeof r.chatRef === 'string' && typeof r.messageRef === 'string') ? answers : null;
  };
  // The transcript a chat or a result opens.
  // `applied`: the "<count> <revision>" of what shows for shownRef, set only once a load or re-derive applied; '' = unknown.
  let loads = 0, picking = false, busy = 0, refreshes = 0, shownRef = '', live = false, applied = '';
  const refreshMs = 1000;
  // MSGR-14.10-DESKTOP: an attachment message's bubble also carries its file block (no reference artboard: the chat-row
  // name/preview vocabulary inside the bubble) with the file label, size, state and the explicit Save / Try again buttons
  // compose.js handles; nothing is downloaded or decoded here (the file stays in the main process's store). MSGR-14.20-DESKTOP:
  // a ready/sent image's block also shows its THUMBNAIL (see paintThumbs below), pixels the main process derived from the
  // sanitized image in its isolated worker.
  const fileStates = Object.freeze({ sent: 'Sent', downloading: 'Downloading…', ready: '', transport: "Couldn't download", decrypt: "Couldn't open attachment", unopened: 'View once', opened: 'Opened' }); // MSGR-14.14-DESKTOP: a view-once row (kind `viewOnce`) is a tile with NO thumbnail canvas (state unopened | opened, never ready): generic label, "View once" / "Opened", an Open button (view-once.js)
  const isFile = (kind) => kind === 'attachment' || kind === 'voice' || kind === 'video' || kind === 'viewOnce';
  const paintFile = (box, m) => {
    const state = str(m.attachmentState), [name, size, said, save, retry, open] = box.children; if (open) open.hidden = state !== 'unopened';
    const voice = String(m.kind === 'voice'); if (box.dataset.voice !== voice) box.dataset.voice = voice;
    const put = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    put(name, str(m.fileLabel)); put(size, str(m.sizeLabel)); put(said, fileStates[state] ?? '');
    if (box.dataset.state !== state) { save.disabled = false; retry.disabled = false; box.dataset.state = state; }
    save.hidden = !(state === 'ready' || state === 'sent'); retry.hidden = !(state === 'transport' || state === 'decrypt');
  };
  const fileBlock = (m) => {
    const box = el('span', 'msg-file'), button = (action, label) => { const b = el('button', 'msg-file-action', label); b.type = 'button'; b.dataset.action = action; return b; };
    box.append(el('span', 'msg-file-name'), el('span', 'msg-file-size'), el('span', 'msg-file-state'), button('save', 'Save'), button('retry', 'Try again')); if (m.kind === 'viewOnce') box.append(button('open', 'Open'));
    paintFile(box, m);
    return box;
  };
  // MSGR-14.15-DESKTOP: a message's links, by the SAME grammar as src/main/links.ts messageLinks() (kept verbatim; the
  // shared corpus test/fixtures/links/corpus.mjs pins both). For display only: the main process re-derives and validates the
  // link itself, so nothing here is trusted. Every other character (javascript:, file:, custom schemes, credentials, IPv4 or
  // numeric/hex hosts, control or bidi characters, over-long or malformed links) stays plain text. A link only opens from
  // #transcript: while multichat.js keeps it in a preview column it is inert there (see multichat.js inert()).
  const maxLinkLength = 2048;
  const linkGrammar = /^https?:\/\/(?!(?:[a-z0-9-]+\.)*(?:\d+|0x[0-9a-f]*)(?:[:/?#]|$))(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?::(\d{1,5}))?(?:[/?#][\x21\x23-\x5b\x5d-\x7e]*)?$/i;
  const leading = '("\'<[', trailing = '.,;:!?\'">]';
  const tally = (s, c) => s.split(c).length - 1;
  const messageLinks = (text) => {
    const found = [];
    for (const word of text.matchAll(/\S+/g)) {
      const w = word[0], at = word.index ?? 0;
      let s = 0, e = w.length;
      while (s < e && leading.includes(w[s])) s++;
      // The parentheses are counted once; each trimmed `)` lowers the close count, so the trim is linear in the word.
      const opens = tally(w.slice(s, e), '(');
      let closes = tally(w.slice(s, e), ')');
      for (;;) {
        const last = w[e - 1];
        if (e > s && trailing.includes(last)) e--;
        else if (e > s && last === ')' && opens < closes) { closes--; e--; } else break;
      }
      const core = w.slice(s, e), m = core.length <= maxLinkLength ? linkGrammar.exec(core) : null;
      if (m !== null && (m[1] === undefined || Number(m[1]) <= 65_535)) found.push({ start: at + s, end: at + e, url: core });
    }
    return found;
  };
  /** The message text into `span`: plain runs as text, each link an href-less, focusable `a.msg-link` (role link) whose
   * data-link is its index in the message; textContent stays exactly the message text. MSGR-11.80-DESKTOP: a rebuild of a span holding
   * the focused link moves focus to the new link of the same index (else the last; a text left with no link has none to hold it), without scrolling (preventScroll: the re-derive is no user action); focus elsewhere is never taken. */
  const renderText = (span, text) => {
    const found = messageLinks(text), had = document.activeElement, keep = had?.className === 'msg-link' && span.contains(had) ? Number(had.dataset.link) : -1;
    if (found.length === 0) { span.textContent = text; return; } const parts = [], links = []; let at = 0;
    found.forEach((l, i) => {
      if (l.start > at) parts.push(el('span', '', text.slice(at, l.start)));
      const a = el('a', 'msg-link', text.slice(l.start, l.end)); a.tabIndex = 0; a.setAttribute('role', 'link'); a.dataset.link = String(i);
      parts.push(a); links.push(a); at = l.end;
    });
    if (at < text.length) parts.push(el('span', '', text.slice(at)));
    span.replaceChildren(...parts); if (keep >= 0) links[Math.min(keep, links.length - 1)].focus({ preventScroll: true });
  };
  // MSGR-14.2-DESKTOP: an outgoing row's receipt state (messages.list `state`) as data-state on every own bubble, and, as the
  // design of record draws it ("13:44 · Delivered" in the own bubble's meta line), the state named after the time on the
  // NEWEST own bubble only. 'sent' (or anything unknown) adds nothing.
  // MSGR-14.6-DESKTOP: an edited message says so after its time ("13:44 · Edited", the same meta line; iOS's word), before
  // the newest own bubble's receipt state.
  const stateNames = Object.freeze({ delivered: 'Delivered', read: 'Read' });
  const ownState = (m) => (m.outgoing === true && (m.state === 'sending' || Object.hasOwn(stateNames, str(m.state))) ? str(m.state) : m.outgoing === true ? 'sent' : '');
  const metaText = (m, newest) => [str(m.timeLabel), m.edited === true ? 'Edited' : '', newest ? stateNames[ownState(m)] ?? '' : '']
    .filter((s) => s !== '').join(' · ');
  // MSGR-14.6-DESKTOP: an own text message the main process says is still editable (under 24 h) carries data-editable and a
  // trailing button.msg-actions, the menu trigger (compose.js opens the menu from it and asks for the edit; the main process
  // re-checks everything then). The bubble itself stays plain content (its text, links and meta line are read as they are,
  // never wrapped in a control or renamed); the trigger is always its LAST child, so children[0] / [1] stay text / meta (after a leading quote / card: lead()).
  const actionsOf = (node) => Array.from(node.children).find((c) => c.className === 'msg-actions') ?? null;
  // MSGR-11.103 / 11.89 / 6.11-DESKTOP: a group row's div.msg-author (paintAuthor: messages.list `sender`, none for ''), a quote block, then a stored link-preview card (preview.js) lead the bubble.
  const lead = (box) => { let o = 0; while (['msg-author', 'msg-quote', 'msg-preview'].includes(box.children[o]?.className)) o += 1; return o; };
  const paintAuthor = (box, m, on) => { const a = Array.from(box.children).find((c) => c.className === 'msg-author') ?? null, name = on && m.outgoing !== true ? str(m.sender) : '';
    if (name === '') { a?.remove(); return a !== null; } if (a === null) box.insertBefore(el('div', 'msg-author', name), box.children[0] ?? null); else if (a.textContent === name) return false; else a.textContent = name; return true; };
  const markEditable = (node, m) => {
    const on = m.outgoing === true && m.editable === true && m.kind !== 'attachment', button = actionsOf(node);
    if (!on) { delete node.dataset.editable; if (button !== null) button.remove(); return; }
    node.dataset.editable = 'true';
    if (button !== null) return;
    const b = el('button', 'msg-actions'); b.type = 'button'; b.tabIndex = 0;
    b.setAttribute('aria-label', 'Message actions'); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false');
    node.appendChild(b);
  };
  const newestOwn = (answers) => { for (let i = answers.length - 1; i >= 0; i--) if (answers[i]?.outgoing === true) return i; return -1; };
  // MSGR-14.4-DESKTOP quoted replies: a quoting row's bubble carries the quote block (MSGR-11.89-DESKTOP: its FIRST child, so
  // DOM, Tab and reading order put it before the reply's text, as it shows; no CSS order) with the QUOTED author and the live original's text as the main process resolved them, or the
  // "not available" line when the original is gone (deleted, disappeared) or its author is not in the chat; nothing is
  // cached here. Every row also carries the hover Reply action (an icon button outside the text, quote.js handles it). MSGR-23.7-DESKTOP: a reply to a story (data-state `story`) shows ONE line main wrote ("Story · <first line | Photo | Video>", "Your story · <excerpt>" or "Story no longer available"), never navigable.
  const quoteGone = 'Original message not available';
  const paintQuote = (q, m) => {
    const state = str(m.quoteState), on = state === 'available', [who, said] = q.children, name = on ? str(m.quoteSender) : '', off = state !== 'story' ? quoteGone : str(m.quoteSender) === '' ? str(m.quoteText) : `${str(m.quoteSender)} · ${str(m.quoteText)}`;
    write(who, name); write(said, on ? str(m.quoteText) : off);
    q.dataset.state = state; q.dataset.quoteRef = on ? str(m.quoteRef) : ''; q.tabIndex = on ? 0 : -1;
    if (state === 'story') for (const a of ['role', 'aria-disabled', 'aria-label']) q.removeAttribute(a); else { q.setAttribute('role', 'button'); if (on) q.removeAttribute('aria-disabled'); else q.setAttribute('aria-disabled', 'true'); }
    if (state !== 'story') q.setAttribute('aria-label', on ? `Replying to ${name}: ${str(m.quoteText)}. Show the original message` : off); // MSGR-11.276-DESKTOP nit 3: a story quote is plain text (no role, aria-disabled or aria-label: its visible line is the accessible text; tabIndex -1)
  };
  const quoteBlock = (m) => { const q = el('span', 'msg-quote'); q.append(el('span', 'msg-quote-author'), el('span', 'msg-quote-text')); paintQuote(q, m); return q; };
  // MSGR-11.112-DESKTOP nit 7: the ONE quiet icon-button builder the Reply and Delete for me actions share (class, data-action,
  // label as aria-label + title, extra attributes, one 18 x 18 path icon); only the class, label, attributes and path differ.
  const iconAction = (cls, action, label, d, attrs = []) => {
    const b = el('button', cls); b.type = 'button'; b.dataset.action = action; b.setAttribute('aria-label', label); b.title = label;
    for (const [k, v] of attrs) b.setAttribute(k, v);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [k, v] of [['class', 'icon'], ['width', '18'], ['height', '18'], ['viewBox', '0 0 24 24'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
    path.setAttribute('d', d); svg.append(path); b.append(svg);
    return b;
  };
  const replyAction = () => iconAction('msg-reply', 'reply', 'Reply', 'M10 8L5 12l5 4M5 12h9a5 5 0 0 1 5 5v1');
  // MSGR-14.7-DESKTOP: EVERY live row carries the Delete for me action (button.msg-delete, data-action delete), a quiet icon
  // button outside the text like Reply; delete.js asks first (its confirm), the main process re-derives the message.
  const deleteAction = () => iconAction('msg-delete', 'delete', 'Delete for me', 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12', [['aria-haspopup', 'dialog'], ['aria-expanded', 'false']]);
  // A row can be quoted only with text (a text or a captioned attachment; quote.js's own rule) and never view-once.
  const replyable = (m) => m.quotable !== false && str(m.text).trim() !== '';
  // MSGR-14.5-DESKTOP reactions: a reactable row (messages.list `reactable`: a direct chat or Note to Self) carries the hover
  // React action (button.msg-react, data-action react; reactions.js opens the six-emoji row from it), before an own bubble's
  // Edit trigger; its reactions (messages.list `reactions`: `<emoji>:<count>:<1|0>` entries, never who) show as chips
  // (span.msg-reactions > span.msg-reaction, "❤️ 2", labelled as iOS's pills) after the bubble's other parts, repainted in
  // place by message ref; data-reactions / data-own-reaction (this account's emoji, '' for none) are what reactions.js reads.
  const reactAction = () => {
    const b = el('button', 'msg-react'); b.type = 'button'; b.dataset.action = 'react'; b.title = 'React';
    for (const [k, v] of [['aria-label', 'React'], ['aria-controls', 'reaction-bar'], ['aria-expanded', 'false']]) b.setAttribute(k, v);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [k, v] of [['class', 'icon'], ['width', '18'], ['height', '18'], ['viewBox', '0 0 24 24'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
    path.setAttribute('d', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01'); svg.append(path); b.append(svg);
    return b;
  };
  /** The row's reaction chips from messages.list `reactions`; true when what shows changed. */
  const paintReactions = (box, node, m) => {
    const value = str(m.reactions);
    if ((node.dataset.reactions ?? '') === value) return false;
    const entries = value === '' ? [] : value.split(' ').map((e) => e.split(':')), mine = entries.find((p) => p[2] === '1');
    node.dataset.reactions = value; node.dataset.ownReaction = mine ? mine[0] : '';
    let chips = Array.from(box.children).find((c) => c.className === 'msg-reactions') ?? null;
    if (entries.length === 0) { if (chips !== null) chips.remove(); return true; }
    if (chips === null) {
      chips = el('span', 'msg-reactions'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Reactions');
      box.insertBefore(chips, Array.from(box.children).find((c) => c.tagName === 'BUTTON') ?? null);
    }
    chips.replaceChildren(...entries.map(([emoji, n, own]) => {
      const count = Math.max(1, Number(n) || 1), chip = el('span', 'msg-reaction', count > 1 ? `${emoji} ${count}` : emoji);
      chip.dataset.own = String(own === '1'); chip.setAttribute('role', 'img');
      chip.setAttribute('aria-label', `${emoji}, ${count} ${count === 1 ? 'reaction' : 'reactions'}${own === '1' ? ', including yours' : ''}`);
      return chip;
    }));
    return true;
  };
  // MSGR-14.9-DESKTOP: a timer-change system row (messages.list kind `system`) is one centred line of text nodes, no bubble or
  // action: div.msg-system[data-kind=system] > span (the sentence) + span.msg-meta (its time); never quotable.
  const systemRow = (m) => {
    const node = el('div', 'msg-system'); node.append(el('span', 'msg-system-text', str(m.text)), el('span', 'msg-meta', str(m.timeLabel)));
    node.setAttribute('role', 'note'); node.dataset.kind = 'system'; node.dataset.quotable = 'false'; node.dataset.messageRef = str(m.messageRef);
    return node;
  };
  const emojiMark = (node, m) => window.msgrEmojiOnly.mark(node, str(m.text), !isFile(m.kind) && str(m.quoteState) === ''); // MSGR-14.28: emoji-only.js
  const bubble = (m, newest = false, group = false) => {
    if (m.kind === 'system') return systemRow(m);
    const text = el('span', ''), meta = el('span', 'msg-meta', metaText(m, newest));
    renderText(text, str(m.text));
    const parts = isFile(m.kind) ? [text, meta, fileBlock(m)] : [text, meta];
    if (str(m.quoteState) !== '') parts.unshift(quoteBlock(m));
    let node;
    if (m.outgoing === true) { node = el('div', 'msg-own'); node.append(...parts); node.dataset.state = ownState(m); } else {
      node = el('div', 'msg'); const b = el('div', 'msg-bubble'); b.append(...parts); node.append(b);
    }
    // A view-once message (quotable false) or one without text (a caption-less attachment) gets no Reply action and is
    // marked so quote.js never picks it.
    if (replyable(m)) node.append(replyAction()); else node.dataset.quotable = 'false';
    if (m.reactable === true) { node.append(reactAction()); node.dataset.reactable = 'true'; }
    const box = m.outgoing === true ? node : node.children[0]; paintReactions(box, node, m); paintAuthor(box, m, group); // MSGR-6.11: an incoming group row's author leads the bubble
    node.append(deleteAction());
    // MSGR-14.6-DESKTOP: the Edit menu trigger stays the own bubble's LAST child (after the Reply, React and Delete actions).
    if (m.outgoing === true) markEditable(node, m);
    node.dataset.messageRef = str(m.messageRef); node.dataset.quote = str(m.quoteState); node.dataset.sender = str(m.sender);
    if (isFile(m.kind)) node.dataset.kind = m.kind; else emojiMark(node, m);
    return node;
  };
  // MSGR-14.20-DESKTOP inline thumbnails, under the main process's window media protection (media-protection.ts, the ONE
  // owner of hidden / locked / unlinked). attachments.thumbnail answers raw RGBA (never a URL, so the CSP keeps default-src
  // 'none' and img-src unset) and is painted with putImageData into a canvas.msg-thumb in the file block; the main process
  // answers `protected` (no pixels) while the window is hidden, the screen locked or the computer unlinked. Here every painted
  // canvas is CLEARED (bitmap zeroed, then removed) the moment the page is hidden (visibilitychange), and at once when any
  // answer says protected: the once-a-second tick asks the protection-only form (messageRef '') while a thumbnail shows or
  // protection holds, and repaints once it lifts. Nothing is painted while document.hidden. Signal: #transcript data-thumbs,
  // once per paint / clear pass that changed what shows.
  const thumbs = new Set();
  let protectedNow = false, thumbPasses = 0, painting = false;
  const thumbEdge = 160;
  const fileBox = (n) => { const box = isFile(n.dataset.kind) ? (n.className === 'msg-own' ? n : n.children[0]) : null; return box?.children[2 + lead(box)] ?? null; };
  const signalThumbs = () => { transcript.dataset.thumbs = String(++thumbPasses); };
  const clearThumbs = () => {
    if (thumbs.size === 0) return;
    for (const c of Array.from(thumbs)) {
      const box = c.parentNode;
      c.getContext('2d')?.clearRect(0, 0, c.width, c.height); c.width = 0; c.height = 0; c.remove(); thumbs.delete(c);
      if (box && box.dataset) box.dataset.thumb = '';
    }
    signalThumbs();
  };
  const protect = () => { protectedNow = true; clearThumbs(); };
  const draw = (box, t) => {
    const w = clamp(t.width, thumbEdge), h = clamp(t.height, thumbEdge), b64 = str(t.rgba);
    let bytes = null;
    try { const bin = atob(b64); bytes = new Uint8ClampedArray(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { bytes = null; }
    if (w < 1 || h < 1 || bytes === null || bytes.length !== w * h * 4) return false;
    // MSGR-14.11-DESKTOP: the thumbnail opens the image viewer (viewer.js), so it is a focusable, labelled button.
    const c = document.createElement('canvas'); c.className = 'msg-thumb'; c.width = w; c.height = h; c.tabIndex = 0; c.setAttribute('role', 'button'); c.setAttribute('aria-label', 'Open image');
    const ctx = c.getContext('2d'), img = ctx?.createImageData(w, h);
    if (!ctx || !img) return false;
    img.data.set(bytes); ctx.putImageData(img, 0, 0); bytes.fill(0);
    box.appendChild(c); thumbs.add(c);
    return true;
  };
  /** Asks each shown ready/sent attachment block once for its thumbnail (one at a time), unless hidden or protected. */
  const paintThumbs = async () => {
    if (painting || document.hidden || protectedNow) return;
    painting = true;
    let changed = false;
    try {
      for (const n of Array.from(transcript.children)) {
        const box = fileBox(n);
        if (!box || (box.dataset.state !== 'ready' && box.dataset.state !== 'sent') || (box.dataset.thumb ?? '') !== '') continue;
        box.dataset.thumb = 'asking';
        const t = await bridge.invoke('attachments.thumbnail', { messageRef: str(n.dataset.messageRef) }).catch(() => null);
        if (t !== null && t.state === 'protected') { box.dataset.thumb = ''; protect(); return; }
        if (document.hidden || protectedNow || n.parentNode !== transcript) { box.dataset.thumb = ''; continue; }
        const shown = t !== null && t.state === 'ready' && draw(box, t);
        box.dataset.thumb = shown ? 'shown' : 'none';
        if (shown) changed = true;
      }
    } finally { painting = false; if (changed) signalThumbs(); }
  };
  /** The tick's protection check (the protection-only form), only while a thumbnail shows or protection holds; a failed
   * answer counts as protected. */
  const guardThumbs = async () => {
    if (document.hidden || (thumbs.size === 0 && !protectedNow)) return;
    const t = await bridge.invoke('attachments.thumbnail', { messageRef: '' }).catch(() => null);
    if (t === null || t.state === 'protected') { protect(); return; }
    if (protectedNow) { protectedNow = false; await paintThumbs(); }
  };
  /** MSGR-14.2-DESKTOP: the user sees the ACTIVE chat's newest messages (selected, visible page, an incoming one shown): its
   * unread messages are marked read in the main process. A preview column (multichat.js) never calls this, nor does a hidden page. */
  const markRead = () => {
    if (document.hidden || !live || shownRef === '' || shownRef !== selectedRef()) return;
    if (!Array.from(transcript.children).some((n) => n.className === 'msg')) return;
    void bridge.invoke('messages.read', { chatRef: shownRef }).catch(() => null);
  };
  // MSGR-14.25-DESKTOP optimistic sends: compose.js signals each text send (`msgr-send` on #transcript, see below). Its bubble
  // is built here at once by bubble() (data-state sending, data-pending, a provisional `pending-<id>` ref no channel accepts,
  // quotable false, its Delete disabled), kept at the end of the newest window across re-derives until the answer, then
  // settled IN PLACE: re-tagged with the answer's opaque message ref and given the Reply / React actions, so the re-derive
  // keeps the SAME node and paints its native state (sending until the relay ack). Only the answer's ref identifies it.
  // While an unanswered send exists, previously unseen own rows wait for its answer (incoming and known rows still update),
  // so a poll racing the answer cannot duplicate it or adopt another device's identical text. Rendering only.
  const pendingSends = new Map();
  const pendingFor = (chat) => Array.from(pendingSends.values()).filter((p) => p.chat === chat).map((p) => p.node);
  const forgetSend = (id) => { pendingSends.delete(id); transcript.dataset.pendingSends = String(pendingSends.size); };
  // The cache owns only unanswered sends in the selected chat. An answer or switch releases it immediately, even if
  // history cannot load. Confirmed nodes live only in the DOM and follow authoritative reconciliation, including removal
  // when expired, deleted, or outside its 200 rows. A late answer for a departed chat relies on history alone.
  const leaveSends = (chat) => { for (const [id, p] of pendingSends) if (p.chat !== chat) { p.node.remove(); forgetSend(id); } };
  const settle = (node, m) => {
    const del = Array.from(node.children).find((c) => c.className === 'msg-delete') ?? null;
    node.dataset.messageRef = str(m.messageRef); delete node.dataset.pending;
    if (del) del.disabled = false;
    if (str(m.quoteState) !== '') { node.insertBefore(quoteBlock(m), node.children[0] ?? null); node.dataset.quote = str(m.quoteState); }
    if (replyable(m)) { node.insertBefore(replyAction(), del); delete node.dataset.quotable; }
    if (m.reactable === true) { node.insertBefore(reactAction(), del); node.dataset.reactable = 'true'; }
  };
  /** The re-derived window over the bubbles shown: kept nodes stay (text/time rewritten only when changed), order follows the
   * answers. True when anything shown changed. */
  const reconcile = (answers, log = transcript, chat = shownRef) => { // MSGR-6.11: `chat` names the chat whose rows these are (its kind decides the author line)
    let changed = false;
    const put = (node, value) => { if (node.textContent !== value) { node.textContent = value; changed = true; } };
    const known = new Map(Array.from(log.children).map((n) => [n.dataset.messageRef, n])), newest = newestOwn(answers);
    // Unanswered sends belong to the active transcript only; an inactive column (msgr:column-refresh) holds none.
    const own = log === transcript, pending = own ? Array.from(pendingSends.values()).filter((p) => p.chat === shownRef) : [], group = rowFor(chat)?.dataset.kind === 'group';
    const waiting = pending.length > 0;
    const nodes = answers.map((m, i) => {
      // MSGR-11.161-DESKTOP: `held` marks that an applied window withheld an unidentified own row (see the taken handler).
      if (waiting && m.outgoing === true && !known.has(str(m.messageRef)) && !pending.some((p) => p.before.has(str(m.messageRef)))) { for (const p of pending) p.held = true; return null; }
      const n = known.get(str(m.messageRef));
      if (n?.dataset.pending !== undefined) { settle(n, m); changed = true; }
      if (n !== undefined && n.dataset.kind === 'system' && m.kind === 'system') { put(n.children[0], str(m.text)); put(n.children[1], str(m.timeLabel)); return n; }
      if (n === undefined || (n.dataset.kind === 'system') !== (m.kind === 'system') || (n.className === 'msg-own') !== (m.outgoing === true) || (n.dataset.kind ?? '') !== (isFile(m.kind) ? m.kind : '')
        || (n.dataset.quotable === 'false') !== !replyable(m)
        || (n.dataset.reactable === 'true') !== (m.reactable === true)) return bubble(m, i === newest, group); // never copies an arrival mark
      const box = n.className === 'msg-own' ? n : n.children[0], o = lead(box);
      // A changed text is rendered again (links rebuilt), never flattened into one text run.
      if (box.children[o].textContent !== str(m.text)) { renderText(box.children[o], str(m.text)); changed = true; }
      put(box.children[1 + o], metaText(m, i === newest));
      if (n.className === 'msg-own' && n.dataset.state !== ownState(m)) { n.dataset.state = ownState(m); changed = true; }
      if (n.className === 'msg-own') markEditable(n, m);
      if (isFile(m.kind)) { const file = box.children[2 + o], before = file.textContent + file.dataset.state; paintFile(file, m); if (file.textContent + file.dataset.state !== before) changed = true; }
      // Quotes reconcile in place, including a taken send's first authoritative quote, so its entrance keeps running.
      const q = Array.from(box.children).find((c) => c.className === 'msg-quote');
      if (str(m.quoteState) === '' || !q) { if (q) { q.remove(); changed = true; } else if (str(m.quoteState) !== '') { box.insertBefore(quoteBlock(m), box.children[box.children[0]?.className === 'msg-author' ? 1 : 0] ?? null); changed = true; } }
      else { const before = `${q.textContent}${q.dataset.state}${q.dataset.quoteRef}`; paintQuote(q, m); if (`${q.textContent}${q.dataset.state}${q.dataset.quoteRef}` !== before) changed = true; }
      if (n.dataset.quote !== str(m.quoteState)) n.dataset.quote = str(m.quoteState);
      if (n.dataset.sender !== str(m.sender)) n.dataset.sender = str(m.sender);
      if (paintAuthor(box, m, group)) changed = true; // MSGR-6.11: a changed sender (a profile or synced name) repaints the line in place, ahead of any quote
      if (paintReactions(box, n, m)) changed = true;
      emojiMark(n, m); return n; // after an edit or a taken send's first quote, the tag follows the current text
    }).filter((n) => n !== null);
    // Only unanswered bubbles stay after the authoritative rows. A confirmed absent row is gone, including its text.
    const ordered = window.msgrTimeGaps.place(own ? [...nodes, ...pendingFor(shownRef)] : nodes, answers, log), wanted = new Set(ordered); // MSGR-34.3: + a separator above each `pause` row
    for (const n of Array.from(log.children)) if (!wanted.has(n)) { n.remove(); changed = true; }
    ordered.forEach((n, i) => { if (log.children[i] !== n) { log.insertBefore(n, log.children[i] ?? null); changed = true; } });
    return changed || ordered.changed === true;
  };
  // MSGR-21.3-DESKTOP arrivals: a row new to a re-derive of the SAME live, visible window read at the newest (arrivalsIn) gets
  // data-arrived + data-arrive-delay (0 / 70 / 140 ms; workspace.css reads it with attr()), after this chat's #typing data-out (kept
  // until it hides or shows a new phrase); dropped when its entrance ends. Never on a load or hand-back; `calm`: the page was hidden.
  const staggerMs = 70, typingOutMs = 140, typing = by('typing'), entrances = new Set(['send-in', 'recv-in', 'fade-only']);
  let calm = false, outPhrases = '';
  const arrivalsIn = (answers, shown = new Set(Array.from(transcript.children).map((n) => n.dataset.messageRef))) =>
    (document.hidden || !live || transcript.dataset.position !== 'newest' ? [] : answers.filter((m) => m.kind !== 'system' && !shown.has(str(m.messageRef))));
  const typingOut = () => (!typing || typing.hidden || typing.dataset.state !== 'typing' || typing.dataset.ref !== shownRef ? false
    : (typing.dataset.out = 'true', outPhrases = typing.dataset.phrases ?? '', true));
  const typingBack = () => { if (typing && typing.dataset.out !== undefined && (typing.hidden || (typing.dataset.phrases ?? '') !== outPhrases)) delete typing.dataset.out; };
  const markArrivals = (arrivals, base, refs = new Set(arrivals.map((m) => str(m.messageRef)))) => { let i = 0;
    for (const n of Array.from(transcript.children)) if (refs.has(n.dataset.messageRef)) { n.dataset.arriveDelay = `${base + staggerMs * i++}ms`; n.dataset.arrived = 'true'; } };
  // An ended / cancelled entrance drops its mark (no replay); row-grow alone never does (it would cut off a reduced-motion fade).
  const entranceEnded = (event, t = event.target, row = t && t.className === 'msg-bubble' ? t.parentNode : t) => {
    if (entrances.has(event.animationName) && row && row.dataset && row.dataset.arrived !== undefined) { delete row.dataset.arrived; delete row.dataset.arriveDelay; } };
  for (const type of ['animationend', 'animationcancel']) document.addEventListener(type, (event) => entranceEnded(event));
  /** One load (or, with `refresh`, one re-derive of the newest window applied in place); a later load supersedes it. */
  const show = async (chatRef, messageRef, refresh = false) => {
    if (!refresh) leaveSends(chatRef);
    const mine = ++loads;
    if (!refresh) { busy++; applied = ''; }
    typingBack(); let result;
    try {
      result = await readWindow(chatRef, messageRef, refresh ? applied : '');
    } finally { if (!refresh) busy--; }
    if (mine !== loads) return;
    const { o, answers, seen, same, failed } = result;
    if (same) { calm = false; return; } // nothing arrived, also while hidden
    // A failed re-derive keeps what shows (and the revision it showed); the next one tries again. An unchanged one signals
    // nothing, so transcript.js (which observes data-refreshed) does no layout read or scroll write for it.
    if (refresh) {
      if (failed || o.found !== true) return;
      const arrivals = calm || applied === '' ? [] : arrivalsIn(answers); calm = false; // #typing leaves BEFORE rows go in
      const base = arrivals.some((m) => m.outgoing !== true) && typingOut() ? typingOutMs : 0;
      if (reconcile(answers)) { markArrivals(arrivals, base); transcript.dataset.refreshed = String(++refreshes); markRead(); }
      applied = seen; void paintThumbs(); return;
    }
    delete transcript.dataset.target;
    const keptSends = chatRef === shownRef ? Array.from(transcript.children).filter((n) => n.dataset.pending !== undefined) : [];
    shownRef = chatRef; live = false;
    if (failed) { transcript.replaceChildren(); transcript.dataset.state = 'unavailable'; transcript.dataset.live = 'false'; transcript.dataset.load = String(mine); return; }
    const newest = newestOwn(answers), group = rowFor(chatRef)?.dataset.kind === 'group'; // MSGR-6.11: chats.js paints chats.list `kind` on the row
    if (messageRef === '') { transcript.replaceChildren(...new Set([...keptSends, ...pendingFor(chatRef)])); reconcile(answers); }
    else transcript.replaceChildren(...window.msgrTimeGaps.place(answers.map((m, i) => bubble(m, i === newest, group)), answers, transcript));
    applied = seen;
    const target = messageRef !== '' && Number.isInteger(o.focus) && o.focus >= 0 ? Array.from(transcript.children).find((n) => n.dataset.messageRef === str(answers[o.focus]?.messageRef)) ?? null : null; // by ref: separators shift indices
    if (target !== null) {
      target.dataset.highlighted = 'true';
      target.scrollIntoView({ block: 'center' });
      transcript.dataset.target = target.dataset.messageRef;
    }
    live = target === null && o.found === true;
    transcript.dataset.state = target !== null ? 'navigated' : answers.length ? 'loaded' : 'empty';
    transcript.dataset.live = String(live);
    transcript.dataset.load = String(mine);
    markRead();
    void paintThumbs();
  };
  // The newest window of the chat shown is re-derived on this cadence (never while a load is in flight, never for a
  // navigated window around an older message, never for a chat no longer selected, never while the page is hidden).
  const due = () => busy === 0 && live && !document.hidden && shownRef !== '' && shownRef === selectedRef();
  // MSGR-11.161-DESKTOP: a taken answer re-derives at once only once per poll period; later answers in the same period are
  // left to the next poll (which coalesces them), so N quick sends never cost N messages.open + messages.list fan-outs.
  let caughtUp = false;
  const catchUp = () => { if (!caughtUp) { caughtUp = true; void show(shownRef, '', busy === 0); } };
  const poll = () => {
    // MSGR-14.20-DESKTOP: then the protection check and any block still waiting for its thumbnail (both cost nothing while
    // no image shows).
    setTimeout(() => { caughtUp = false; void (due() ? show(shownRef, '', true) : Promise.resolve()).then(guardThumbs).then(paintThumbs).then(poll, poll); }, refreshMs);
  };
  poll();
  // MSGR-14.25-DESKTOP: compose.js's send signal (see pendingSends above). start: the bubble at once, also after navigation
  // to a search result or quote (sending returns to the newest window); taken: the answer's ref and ONE re-derive now (not on the
  // next tick); failed (or taken without a usable ref): removed.
  transcript.addEventListener('msgr-send', (event) => {
    const d = event.detail, id = str(d?.id), chat = str(d?.chatRef);
    if (id === '' || chat === '') return;
    if (d.phase === 'start' && !pendingSends.has(id) && str(d.text).trim() !== '') {
      if (chat !== selectedRef() || chat !== shownRef || transcript.dataset.state === 'unavailable') return;
      const node = bubble({ messageRef: `pending-${id}`, text: str(d.text), outgoing: true, quotable: false, reactable: false, kind: 'text' });
      node.dataset.state = 'sending'; node.dataset.pending = id;
      const del = Array.from(node.children).find((c) => c.className === 'msg-delete'); if (del) del.disabled = true;
      const before = new Set(Array.from(transcript.children).map((n) => n.dataset.messageRef));
      pendingSends.set(id, { node, chat, before });
      transcript.dataset.pendingSends = String(pendingSends.size);
      const arrivals = live && !calm && applied !== '' ? arrivalsIn([{ messageRef: node.dataset.messageRef, kind: 'text' }]) : [];
      transcript.appendChild(node); markArrivals(arrivals, 0); // MSGR-21.3 send-in as the field clears; catchUp keeps this node
      if (!live) {
        live = true; applied = ''; delete transcript.dataset.target;
        transcript.dataset.live = 'true'; transcript.dataset.state = 'loaded';
        void show(chat, '');
      }
      return;
    }
    const p = pendingSends.get(id);
    const ref = str(d.messageRef);
    if (p && d.phase === 'taken' && /^[0-9a-f]{32}$/.test(ref)) { forgetSend(id); p.node.dataset.messageRef = ref; }
    else if (p) { forgetSend(id); p.node.remove(); }
    // A prior poll may already have applied this revision while it withheld the send's row (identity unknown, `held`): only
    // then is it invalidated, so even an unchanged window reconciles the now-confirmed node on this pass (or the next poll).
    // MSGR-11.161-DESKTOP: otherwise the unchanged-revision short-circuit stands, and only the first answer of a poll period
    // re-derives at once (catchUp), so N quick sends never cost N forced messages.list fan-outs.
    if (chat === shownRef && chat === selectedRef()) {
      if (p?.held === true) applied = '';
      if (d.phase === 'taken' && live) catchUp();
    }
  });
  // Shown again (restored, unminimized, back from another space): catch up at once instead of on the next tick.
  // MSGR-14.2-DESKTOP: what arrived while hidden is read only once the page shows again.
  // MSGR-14.20-DESKTOP: hidden clears every painted thumbnail at once (before anything else runs); shown asks again.
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearThumbs(); else void guardThumbs().then(paintThumbs); });
  document.addEventListener('visibilitychange', () => { if (due()) { markRead(); calm = true; void show(shownRef, '', true); } });
  /** Selects the result's chat through ui.js (its row's click), then opens the transcript at the message. */
  const open = async (r) => {
    const row = rowFor(r.chatRef);
    if (row === null) return false;
    if (!bar.hidden && bar.dataset.chatRef !== r.chatRef) closeBar(false);
    if (row.getAttribute('aria-selected') !== 'true') { picking = true; try { row.click(); } finally { picking = false; } }
    await show(r.chatRef, r.messageRef);
    return true;
  };
  // Any other selection (a click on a row) loads that chat's newest messages and closes an in-chat search of another chat.
  // MSGR-13.8-DESKTOP: when multichat.js has just moved this chat's kept transcript back into #transcript (data-kept = its
  // ref), those nodes ARE the load: nothing is refetched, and a load still in flight for another chat is superseded.
  rows.addEventListener('click', (event) => {
    const row = event.target.closest('[role="option"]');
    if (row === null || row.parentNode !== rows || picking) return;
    if (!bar.hidden && bar.dataset.chatRef !== row.dataset.ref) closeBar(false);
    if (transcript.dataset.kept !== undefined && transcript.dataset.kept === row.dataset.ref) {
      leaveSends(row.dataset.ref);
      const mine = ++loads; shownRef = row.dataset.ref; live = transcript.dataset.live === 'true'; applied = '';
      for (const n of Array.from(transcript.children)) { delete n.dataset.arrived; delete n.dataset.arriveDelay; } // no animationcancel may have come
      transcript.dataset.state = 'kept'; transcript.dataset.load = String(mine); markRead(); return;
    }
    void show(str(row.dataset.ref), '');
  });
  // MSGR-19.3-DESKTOP: toasts.js (loaded later) reads arrivals over THIS lane: its synchronous `msgr:arrivals-lane` on
  // #transcript receives the shared window reader (one lane with navigation and refresh) and the in-place reconciler.
  transcript.addEventListener('msgr:arrivals-lane', (event) => { if (event.detail && typeof event.detail === 'object') Object.assign(event.detail, { readWindow, reconcile }); }); document.addEventListener('msgr:open-message', (event) => { const d = event.detail; if (d && typeof d.chatRef === 'string') void open({ chatRef: d.chatRef, messageRef: typeof d.messageRef === 'string' ? d.messageRef : '' }); }); // MSGR-15.15-DESKTOP: call-history.js opens a call's conversation (a missed call at its system row, else the newest message)
  // MSGR-14.8-DESKTOP: the pinned banner's button (pins.js names the shown pin in its data-message-ref) opens that message of the
  // open chat by the same navigation as a search result, only on a TRUSTED click or Enter / Space (no held-key repeat).
  const pinned = by('conversation-pinned-open');
  const openPinned = () => { const chat = str(pinned.dataset.chatRef), ref = str(pinned.dataset.messageRef); if (chat !== '' && ref !== '' && chat === selectedRef()) void show(chat, ref); };
  if (pinned) {
    pinned.addEventListener('click', (event) => { if (event.isTrusted === true) openPinned(); });
    pinned.addEventListener('keydown', (event) => { if (event.isTrusted === true && !event.repeat && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openPinned(); } });
  }
  // MSGR-14.15-DESKTOP: a message link opens in the OS default browser ONLY on a user's own activation: a trusted click, or
  // Enter / Space (not a held-key repeat) on the focused link. Nothing else calls messages.openUrl (a receive, a load or a
  // re-derive never does). The request names the link by the shown chat's ref, its message's ref and its index; the main
  // process re-derives the URL from the encrypted history and validates it, and the link carries no href, so the window
  // itself has nothing to navigate to.
  const linkTarget = (node) => {
    let link = null;
    for (let n = node; n && n !== transcript; n = n.parentNode) {
      if (link === null && n.className === 'msg-link') link = n;
      if (n.parentNode === transcript) return link === null ? null : { link, message: n };
    }
    return null;
  };
  const openLink = (event) => {
    if (event.isTrusted !== true) return;
    const hit = linkTarget(event.target), index = Number(hit?.link.dataset.link);
    if (hit === null || !Number.isInteger(index) || shownRef === '') return;
    event.preventDefault();
    void bridge.invoke('messages.openUrl', { chatRef: shownRef, messageRef: str(hit.message.dataset.messageRef), index }).catch(() => null);
  };
  // MSGR-14.4-DESKTOP: a trusted click or Enter/Space on an AVAILABLE quote locates its original: the same navigation a
  // search result uses (messages.open around the original's opaque ref: scrolled into view and data-highlighted). An
  // unavailable quote (original gone) asks nothing.
  const openQuote = (event) => {
    if (event.isTrusted !== true) return;
    let q = null;
    for (let n = event.target; n && n !== transcript && q === null; n = n.parentNode) if (n.className === 'msg-quote') q = n;
    const ref = str(q?.dataset.quoteRef);
    if (q === null || q.dataset.state !== 'available' || !/^[0-9a-f]{32}$/.test(ref) || shownRef === '') return;
    event.preventDefault();
    void show(shownRef, ref);
  };
  transcript.addEventListener('click', (event) => { openLink(event); openQuote(event); });
  transcript.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.repeat !== true) { openLink(event); openQuote(event); } });
  // Search on this device.
  let queries = 0, timer = null, shown = [], active = -1;
  const say = (text) => { note.hidden = text === ''; write(note, text); };
  const activate = (i) => {
    active = shown.length === 0 ? -1 : Math.max(0, Math.min(shown.length - 1, i));
    shown.forEach((s, n) => s.node.setAttribute('aria-selected', String(n === active)));
    field.setAttribute('aria-activedescendant', active >= 0 ? shown[active].node.id : '');
  };
  const resultRow = (r, n) => {
    const node = el('button', 'chat-row search-result'); node.type = 'button'; node.id = `search-result-${n}`; node.tabIndex = -1;
    node.setAttribute('role', 'option'); node.setAttribute('aria-selected', 'false');
    // The avatar is the listed chat's own (same initials and tint as its row).
    const source = rowFor(r.chatRef)?.children[0], avatar = el('span', source ? source.className : 'avatar', source ? source.textContent : '');
    avatar.setAttribute('aria-hidden', 'true');
    const text = el('span', 'chat-row-text'), top = el('span', 'chat-row-top'), title = str(r.title) || 'Unknown';
    top.append(el('span', 'chat-row-name', title), el('span', 'chat-row-time', str(r.timeLabel)));
    text.append(top, el('span', 'chat-row-preview', str(r.snippet))); node.append(avatar, text);
    node.setAttribute('aria-label', [title, str(r.timeLabel), str(r.snippet)].filter((s) => s !== '').join(', '));
    node.dataset.chatRef = r.chatRef; node.dataset.messageRef = r.messageRef;
    return { node, result: r };
  };
  const clear = (signal) => {
    queries++; if (timer !== null) { clearTimeout(timer); timer = null; }
    delete list.dataset.searching; results.hidden = true; results.replaceChildren(); shown = []; active = -1;
    field.setAttribute('aria-activedescendant', ''); say('');
    if (signal) results.dataset.state = 'cleared';
  };
  const search = async () => {
    const text = String(field.value).trim(), mine = ++queries;
    if (text === '') { clear(true); return; }
    list.dataset.searching = 'true';
    const found = await run(text, '');
    if (mine !== queries) return;
    results.hidden = false;
    if (found === null) { results.replaceChildren(); shown = []; activate(-1); say('Search is unavailable right now.'); results.dataset.state = 'unavailable'; return; }
    shown = found.map(resultRow);
    results.replaceChildren(...shown.map((s) => s.node)); activate(0);
    say(shown.length === 0 ? 'No results on this device' : '');
    results.dataset.state = shown.length === 0 ? 'empty' : 'results';
  };
  const pick = async (s) => {
    if (s === undefined) return;
    if (!(await open(s.result))) say('That chat is no longer listed.');
  };
  field.addEventListener('input', () => { if (timer !== null) clearTimeout(timer); timer = setTimeout(() => { timer = null; void search(); }, debounceMs); });
  field.addEventListener('keydown', (event) => {
    const moves = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: shown.length - 1 };
    if (shown.length > 0 && Object.hasOwn(moves, event.key)) { event.preventDefault(); activate(moves[event.key]); return; }
    if (event.key === 'Enter') { event.preventDefault(); void pick(shown[active]); return; }
    if (event.key === 'Escape') { event.preventDefault(); field.value = ''; clear(true); field.focus(); }
  });
  results.addEventListener('click', (event) => {
    const node = event.target.closest('[role="option"]');
    const s = shown.find((x) => x.node === node);
    if (s !== undefined) { activate(shown.indexOf(s)); void pick(s); }
  });
  results.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); field.value = ''; clear(true); field.focus(); } });
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || String(event.key).toLowerCase() !== 'k') return;
    if (document.body.dataset.view !== 'workspace') return;
    event.preventDefault(); field.focus();
  });

  // Search in chat.
  let inQueries = 0, inTimer = null, matches = [], current = -1;
  const step = (state) => { bar.dataset.state = state; };
  const paintCount = () => {
    write(count, matches.length === 0 ? (String(inField.value).trim() === '' ? '' : 'No results') : `${current + 1} of ${matches.length}`);
    prev.disabled = matches.length < 2; next.disabled = matches.length < 2;
  };
  const go = async (i) => {
    if (matches.length === 0) return;
    current = (i + matches.length) % matches.length; paintCount();
    await open(matches[current]);
    step('moved');
  };
  const inSearch = async () => {
    const text = String(inField.value).trim(), ref = bar.dataset.chatRef ?? '', mine = ++inQueries;
    if (text === '' || ref === '') { matches = []; current = -1; paintCount(); step('cleared'); return; }
    const found = await run(text, ref);
    if (mine !== inQueries) return;
    if (found === null) { matches = []; current = -1; paintCount(); write(count, 'Unavailable'); step('unavailable'); return; }
    matches = found; current = matches.length ? 0 : -1; paintCount();
    if (matches.length) await open(matches[0]);
    step(matches.length ? 'results' : 'empty');
  };
  function closeBar(restore) {
    inQueries++; if (inTimer !== null) { clearTimeout(inTimer); inTimer = null; }
    bar.hidden = true; toggle.setAttribute('aria-expanded', 'false'); inField.value = ''; matches = []; current = -1; paintCount();
    if (restore) toggle.focus();
    step('closed');
  }
  toggle.disabled = false;
  toggle.addEventListener('click', () => {
    if (!bar.hidden) { closeBar(true); return; }
    const ref = selectedRef();
    if (ref === '') return;
    bar.dataset.chatRef = ref; bar.hidden = false; toggle.setAttribute('aria-expanded', 'true'); inField.focus(); step('open');
  });
  inField.addEventListener('input', () => { if (inTimer !== null) clearTimeout(inTimer); inTimer = setTimeout(() => { inTimer = null; void inSearch(); }, debounceMs); });
  inField.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void go(current + (event.shiftKey ? -1 : 1)); }
  });
  bar.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); closeBar(true); } });
  next.addEventListener('click', () => { void go(current + 1); });
  prev.addEventListener('click', () => { void go(current - 1); });
  dismiss.addEventListener('click', () => closeBar(true));
})();
