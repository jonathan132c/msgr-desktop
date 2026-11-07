'use strict';
// Pinned messages (MSGR-14.8-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global, loaded
// last. Its only authority is window.msgr.invoke over messages.pins and messages.pin, by the opaque row ref of the selected
// chat row (#chat-rows) and the transcript's opaque message refs; the main process re-derives both.
//   - The banner (Desktop.dc.html's pinned row: #conversation-pinned, the pin glyph, the text and "n of m") belongs to the
//     ACTIVE #conversation only (a multi-chat preview column has none). It is asked every pollMs while a chat is open and the
//     page is visible (paused while document.hidden, one ask on becoming visible) and at once on a chat switch and after a pin
//     answer; the whole banner is re-read only when messages.pins' revision moved. No pins: the banner is hidden.
//   - The banner's text and count are ONE button (#conversation-pinned-open). search.js opens the shown pinned message by the
//     same navigation as a search result (messages.open around it: scrolled into view and data-highlighted) on a TRUSTED click
//     or Enter / Space (no held-key repeat); after that this script shows the next pin (1 of 3 -> 2 of 3 -> 3 of 3 -> 1 of 3).
//   - Pin / Unpin is an item of the message menu a right-click (or Shift+F10 / ContextMenu) opens over a row: quote.js's
//     #quote-menu (#quote-menu-pin) or, on an editable own bubble, compose.js's #message-menu (#message-menu-pin). ArrowUp /
//     ArrowDown move between the menu's items. Only a TRUSTED activation sends ONE messages.pin; the menu then closes the way
//     its owner closes it (an Escape keydown). A `limit` answer (three pins already) opens the modal #pin-replace (focus on
//     Cancel): Cancel, Escape and an untrusted click send nothing; only a trusted Replace sends the pin again with replace:
//     true, which unpins the OLDEST pin explicitly first (never a silent loss).
//   - Each answer is said once in #pin-live (one always-present polite status region).
// Text is written with textContent only; nothing is stored or logged. Signals (attributes only): #conversation-pinned
// data-revision, data-index, data-polls; #conversation-pinned-open data-message-ref / data-chat-ref (what search.js opens);
// #pin-replace data-state open | cancelled | replaced; #pin-live data-answers.
(() => {
  const by = (id) => document.getElementById(id);
  const banner = by('conversation-pinned'), open = by('conversation-pinned-open'), text = by('conversation-pinned-text'), count = by('conversation-pinned-count');
  const rows = by('chat-rows'), transcript = by('transcript'), live = by('pin-live');
  const dialog = by('pin-replace'), cancel = by('pin-replace-cancel'), confirm = by('pin-replace-confirm');
  const bridge = window.msgr;
  if (!bridge || !banner || !open || !text || !count || !rows || !transcript) return;
  const pollMs = 1000, menus = [[by('quote-menu'), by('quote-menu-pin')], [by('message-menu'), by('message-menu-pin')]].filter(([m, i]) => m && i);
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const str = (v) => (typeof v === 'string' ? v : '');
  let asks = 0, polls = 0, answers = 0, timer = null, shown = { chat: '', revision: '', refs: [] }, index = 0, menuRow = null, pending = null;
  const say = (phrase) => { if (!live) return; live.textContent = phrase; live.dataset.answers = String(++answers); };
  const hide = () => { banner.hidden = true; text.textContent = ''; count.textContent = ''; open.dataset.messageRef = ''; open.dataset.chatRef = ''; };
  /** Paints pin `i` of the chat's `refs` (asked afresh: its text and ref come from the main process). */
  const paint = async (chat, i) => {
    const one = await bridge.invoke('messages.pins', { ref: chat, index: i }).catch(() => null);
    if (selectedRef() !== chat || !one || one.found !== true) return false;
    index = i; banner.dataset.index = String(i);
    // Desktop.dc.html's banner copy: "Pinned: <text>" and, with more than one pin, "n of m".
    text.textContent = `Pinned: ${str(one.text)}`; count.textContent = one.count > 1 ? `${i + 1} of ${one.count}` : '';
    open.dataset.messageRef = str(one.messageRef); open.dataset.chatRef = chat;
    open.setAttribute('aria-label', `Pinned message${one.count > 1 ? ` ${i + 1} of ${one.count}` : ''}: ${str(one.text)}`);
    banner.hidden = false;
    return true;
  };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  /** Asks the selected chat's banner; re-reads its pins only when the revision moved (or another chat shows). */
  const ask = async () => {
    const chat = selectedRef(), mine = ++asks;
    if (chat === '') { shown = { chat: '', revision: '', refs: [] }; hide(); return; }
    const head = await bridge.invoke('messages.pins', { ref: chat, index: 0 }).catch(() => null);
    if (mine !== asks || selectedRef() !== chat) return;
    banner.dataset.polls = String(++polls);
    if (head && Number.isInteger(head.count) && (head.count === 0 || head.found === true)) {
      if (head.count === 0) { shown = { chat, revision: '', refs: [] }; hide(); banner.dataset.revision = ''; } else if (chat !== shown.chat || str(head.revision) !== shown.revision) {
        const rest = await Promise.all(Array.from({ length: head.count - 1 }, (_, k) => bridge.invoke('messages.pins', { ref: chat, index: k + 1 }).catch(() => null)));
        if (mine !== asks || selectedRef() !== chat) return;
        const keep = chat === shown.chat ? Math.min(index, head.count - 1) : 0;
        shown = { chat, revision: str(head.revision), refs: [str(head.messageRef), ...rest.map((x) => str(x?.messageRef))] };
        await paint(chat, keep);
        banner.dataset.revision = shown.revision;
      }
    }
    arm();
  };
  const restart = () => { if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); };
  // A selection (ui.js, loaded first, has just reset the header's banner from the row): this chat's banner is asked afresh.
  rows.addEventListener('click', () => { if (selectedRef() !== shown.chat) { hide(); index = 0; } shown = { chat: '', revision: '', refs: [] }; restart(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });
  // After search.js navigated (its listener on the same button ran first): the next pin shows, wrapping around.
  const next = () => { if (shown.refs.length > 1) void paint(shown.chat, (index + 1) % shown.refs.length); };
  open.addEventListener('click', (event) => { if (event.isTrusted === true) next(); });
  open.addEventListener('keydown', (event) => { if (event.isTrusted === true && !event.repeat && (event.key === 'Enter' || event.key === ' ')) next(); });

  // The message menus' Pin / Unpin item: the row is the one the right-click (or its keyboard form) was over.
  const rowOf = (node) => { for (let n = node; n && n !== transcript; n = n.parentNode) if (n.parentNode === transcript) return n.dataset?.messageRef ? n : null; return null; };
  transcript.addEventListener('contextmenu', (event) => {
    menuRow = rowOf(event.target);
    for (const [menu, item] of menus) {
      const usable = menuRow !== null && !menu.hidden;
      item.hidden = !usable;
      if (usable) item.textContent = shown.chat === selectedRef() && shown.refs.includes(menuRow.dataset.messageRef) ? 'Unpin' : 'Pin';
    }
  });
  for (const [menu, item] of menus) {
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = Array.from(menu.children).filter((c) => !c.hidden);
      const at = items.indexOf(document.activeElement);
      event.preventDefault();
      items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    });
    item.addEventListener('click', (event) => {
      if (event.isTrusted !== true || menuRow === null) return;
      const chat = selectedRef(), ref = str(menuRow.dataset.messageRef), pin = item.textContent !== 'Unpin';
      // Closed the way its owner closes it (Escape: its state and focus reset there), then hidden in any case.
      if (typeof item.dispatchEvent === 'function' && typeof KeyboardEvent === 'function') item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      menu.hidden = true; item.hidden = true;
      if (chat !== '' && ref !== '') void send(chat, ref, pin, false);
    });
  }
  const phrases = { queued: (pin) => (pin ? 'Message pinned' : 'Message unpinned'), unsupported: () => 'Pinning is not available in this chat', unavailable: () => 'Could not change the pin' };
  /** ONE messages.pin; a `limit` answer asks before replacing. */
  const send = async (chat, ref, pin, replace) => {
    const answer = await bridge.invoke('messages.pin', { ref: chat, messageRef: ref, on: pin, replace }).catch(() => null);
    const state = str(answer?.state);
    if (state === 'limit' && dialog && cancel && confirm) { pending = { chat, ref }; dialog.hidden = false; dialog.dataset.state = 'open'; cancel.focus(); say('Three messages are pinned already'); return; }
    say((phrases[state === 'waiting' || state === 'held' ? 'queued' : state] ?? phrases.unavailable)(pin));
    restart();
  };
  if (dialog && cancel && confirm) {
    const close = (state) => { dialog.hidden = true; dialog.dataset.state = state; pending = null; by('composer-field')?.focus(); };
    cancel.addEventListener('click', () => close('cancelled'));
    dialog.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !dialog.hidden) { event.preventDefault(); close('cancelled'); } });
    confirm.addEventListener('click', (event) => {
      if (event.isTrusted !== true || pending === null) return;
      const { chat, ref } = pending;
      close('replaced');
      void send(chat, ref, true, true);
    });
  }
  void ask();
})();
