'use strict';
// Pinned messages (MSGR-14.8-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global, loaded
// last. Its only authority is window.msgr.invoke over messages.pins and messages.pin, by the opaque row ref of the selected
// chat row (#chat-rows) and the transcript's opaque message refs; the main process re-derives both.
//   - The banner (Desktop.dc.html's pinned row: #conversation-pinned, the pin glyph, the text and "n of m") belongs to the
//     ACTIVE #conversation only (a multi-chat preview column has none). It is asked every pollMs while a chat is open and the
//     page is visible (paused while document.hidden, one ask on becoming visible) and at once on a chat switch and after a pin
//     answer; ONE ask (index 0) while messages.pins' revision stands, and only when it moved one more ask per further pin,
//     whose answers are kept and painted (moving on to the next pin asks nothing). No pins: the banner is hidden.
//   - The banner's glyph, text, count and padding are ONE button (#conversation-pinned-open). search.js opens the shown pinned message by the
//     same navigation as a search result (messages.open around it: scrolled into view and data-highlighted) on a TRUSTED click
//     or Enter / Space (no held-key repeat); after that this script shows the next pin (1 of 3 -> 2 of 3 -> 3 of 3 -> 1 of 3).
//   - Pin / Unpin is an item of the message menus: quote.js's #quote-menu (#quote-menu-pin, a right-click over a row) and, on
//     an editable own bubble, compose.js's #message-menu (#message-menu-pin), by EVERY path that opens it (right-click,
//     press-and-hold, its trigger's click or Shift+F10 / ContextMenu). The item is shown and labelled whenever the menu opens
//     (a MutationObserver on its `hidden`), for the row it is open on, and hidden with it. ArrowUp / ArrowDown / Home / End
//     move through the menu's shown items in order and wrap (this script decides where focus lands). Only a TRUSTED
//     activation sends ONE messages.pin, for the row the menu is open on NOW; the menu then closes the way its owner closes
//     it (an Escape keydown). A `limit` answer (three pins already) opens the modal #pin-replace (focus on Cancel; Tab /
//     Shift+Tab stay inside): Cancel, Escape and an untrusted click send nothing; only a trusted Replace sends the pin again
//     with replace: true, which unpins the OLDEST pin explicitly first (never a silent loss). Closing it hands focus back to
//     where the action started (the row's menu trigger or Reply action), else the composer.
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
  const none = () => ({ chat: '', revision: '', items: [] });
  let asks = 0, polls = 0, answers = 0, timer = null, shown = none(), index = 0, pending = null;
  const say = (phrase) => { if (!live) return; live.textContent = phrase; live.dataset.answers = String(++answers); };
  const hide = () => { banner.hidden = true; text.textContent = ''; count.textContent = ''; open.dataset.messageRef = ''; open.dataset.chatRef = ''; };
  const refs = () => shown.items.map((x) => x.messageRef);
  /** Paints pin `i` from the answers kept for the shown revision (nothing is asked again to paint them). */
  const paint = (i) => {
    const one = shown.items[i], n = shown.items.length;
    if (!one || selectedRef() !== shown.chat) return;
    index = i; banner.dataset.index = String(i);
    // Desktop.dc.html's banner copy: "Pinned: <text>" and, with more than one pin, "n of m".
    text.textContent = `Pinned: ${one.text.trim() === '' ? 'Attachment' : one.text}`; count.textContent = n > 1 ? `${i + 1} of ${n}` : '';
    open.dataset.messageRef = one.messageRef; open.dataset.chatRef = shown.chat;
    open.setAttribute('aria-label', `${text.textContent}${count.textContent ? ` ${count.textContent}` : ''}`);
    banner.hidden = false;
  };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const usable = (x, count) => x && x.found === true && x.count === count && typeof x.messageRef === 'string' && x.messageRef !== '';
  /** Asks the selected chat's banner: ONE ask while its revision stands; when it moved (or another chat shows), one ask per further pin. */
  const ask = async () => {
    const chat = selectedRef(), mine = ++asks;
    if (chat === '') { shown = none(); hide(); return; }
    const head = await bridge.invoke('messages.pins', { ref: chat, index: 0 }).catch(() => null);
    if (mine !== asks || selectedRef() !== chat) return;
    banner.dataset.polls = String(++polls);
    if (head && Number.isInteger(head.count) && (head.count === 0 || head.found === true)) {
      if (head.count === 0) { shown = { chat, revision: '', items: [] }; hide(); banner.dataset.revision = ''; } else if (chat !== shown.chat || str(head.revision) !== shown.revision) {
        const rest = await Promise.all(Array.from({ length: head.count - 1 }, (_, k) => bridge.invoke('messages.pins', { ref: chat, index: k + 1 }).catch(() => null)));
        if (mine !== asks || selectedRef() !== chat) return;
        const all = [head, ...rest];
        // Answers of one revision only (a pin changing between them reads again on the next ask).
        if (all.every((x) => usable(x, head.count) && str(x.revision) === str(head.revision))) {
          const keep = chat === shown.chat ? Math.min(index, head.count - 1) : 0;
          shown = { chat, revision: str(head.revision), items: all.map((x) => ({ messageRef: x.messageRef, text: str(x.text) })) };
          paint(keep);
          banner.dataset.revision = shown.revision;
        }
      }
    }
    refreshAll();
    arm();
  };
  const restart = () => { if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); };
  // A selection (ui.js, loaded first, has just reset the header's banner from the row): this chat's banner is asked afresh.
  rows.addEventListener('click', () => { if (selectedRef() !== shown.chat) { hide(); index = 0; } shown = none(); restart(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });
  // After search.js navigated (its listener on the same button ran first): the next pin shows, wrapping around.
  const next = () => { if (shown.items.length > 1) paint((index + 1) % shown.items.length); };
  open.addEventListener('click', (event) => { if (event.isTrusted === true) next(); });
  open.addEventListener('keydown', (event) => { if (event.isTrusted === true && !event.repeat && (event.key === 'Enter' || event.key === ' ')) next(); });

  // The message menus' Pin / Unpin item, for the row the menu is open on, however it opened. #message-menu (compose.js) opens
  // by right-click, press-and-hold, its trigger's click or Shift+F10 / ContextMenu, and marks the row's button.msg-actions
  // aria-expanded="true" while open; #quote-menu (quote.js) opens only by right-click, on the row under the pointer.
  const rowOf = (node) => { for (let n = node; n && n !== transcript; n = n.parentNode) if (n.parentNode === transcript) return n.dataset?.messageRef ? n : null; return null; };
  const actionOf = (row, name) => (row ? Array.from(row.children).find((c) => c.className === name) ?? null : null);
  let quoteRow = null;
  const rowFor = (menu) => (menu === by('message-menu')
    ? Array.from(transcript.children).find((r) => actionOf(r, 'msg-actions')?.getAttribute('aria-expanded') === 'true') ?? null
    : quoteRow !== null && quoteRow.parentNode === transcript ? quoteRow : null);
  // Per menu: the row its item is labelled for and the arrow keys' position (the owner focuses the first item on open).
  const menuState = new Map(menus.map(([menu]) => [menu, { row: null, at: 0 }]));
  /** Shows / labels the item for the row the menu is open on now (hidden with the menu, or without a row). */
  const refresh = (menu, item, opened) => {
    const s = menuState.get(menu), row = menu.hidden ? null : rowFor(menu);
    if (opened || row !== s.row) s.at = 0;
    s.row = row; item.hidden = row === null;
    if (row !== null) item.textContent = shown.chat === selectedRef() && refs().includes(row.dataset.messageRef) ? 'Unpin' : 'Pin';
  };
  const refreshAll = () => { for (const [menu, item] of menus) refresh(menu, item, false); };
  // After the owners' handlers of the same event ran (they open and mark the menu synchronously).
  const later = () => { void Promise.resolve().then(refreshAll); };
  transcript.addEventListener('contextmenu', (event) => { quoteRow = rowOf(event.target); later(); });
  for (const type of ['click', 'keydown']) transcript.addEventListener(type, later);
  if (typeof MutationObserver === 'function') {
    for (const [menu, item] of menus) {
      let was = menu.hidden;
      new MutationObserver(() => { const opened = was && !menu.hidden; was = menu.hidden; void Promise.resolve().then(() => refresh(menu, item, opened)); }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
    }
  }
  for (const [menu, item] of menus) {
    // The ONE arrow-key owner while the item shows: it moves through the shown items in order and wraps (the owner's own
    // handler ran first and put focus on its first item; this one decides where it lands).
    menu.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(menu.children).filter((c) => !c.hidden), s = menuState.get(menu), n = items.length;
      if (n === 0) return;
      event.preventDefault();
      s.at = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : (Math.min(s.at, n - 1) + (event.key === 'ArrowDown' ? 1 : n - 1)) % n;
      items[s.at].focus();
    });
    item.addEventListener('click', (event) => {
      const row = menu.hidden ? null : rowFor(menu);
      if (event.isTrusted !== true || row === null) return;
      // The row the menu is open on decides (never a row an earlier opening left behind); its pinned state decides the action.
      const chat = selectedRef(), ref = str(row.dataset.messageRef), pin = !(shown.chat === chat && refs().includes(ref));
      const back = actionOf(row, 'msg-actions') ?? actionOf(row, 'msg-reply');
      // Closed the way its owner closes it (Escape: its state and focus reset there), then hidden in any case.
      if (typeof item.dispatchEvent === 'function' && typeof KeyboardEvent === 'function') item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      menu.hidden = true; item.hidden = true; actionOf(row, 'msg-actions')?.setAttribute('aria-expanded', 'false');
      if (menu !== by('message-menu')) quoteRow = null;
      if (chat !== '' && ref !== '') void send(chat, ref, pin, false, back);
    });
  }
  const phrases = { queued: (pin) => (pin ? 'Message pinned' : 'Message unpinned'), unsupported: () => 'Pinning is not available in this chat', unavailable: () => 'Could not change the pin' };
  /** ONE messages.pin; a `limit` answer asks before replacing. `back` is where the action started (its row's menu trigger or Reply action). */
  const send = async (chat, ref, pin, replace, back) => {
    const answer = await bridge.invoke('messages.pin', { ref: chat, messageRef: ref, on: pin, replace }).catch(() => null);
    const state = str(answer?.state);
    if (state === 'limit' && dialog && cancel && confirm) { pending = { chat, ref, back }; dialog.hidden = false; dialog.dataset.state = 'open'; dialogAt = 0; cancel.focus(); say('Three messages are pinned already'); return; }
    say((phrases[state === 'waiting' || state === 'held' ? 'queued' : state] ?? phrases.unavailable)(pin));
    restart();
  };
  let dialogAt = 0;
  if (dialog && cancel && confirm) {
    // Focus goes back where the action started (the row's menu trigger or Reply action, as the menus hand it back), else the composer.
    const close = (state) => {
      const back = pending?.back ?? null;
      dialog.hidden = true; dialog.dataset.state = state; pending = null;
      (back && back.parentNode && back.parentNode.parentNode === transcript ? back : by('composer-field'))?.focus();
    };
    cancel.addEventListener('click', () => close('cancelled'));
    dialog.addEventListener('keydown', (event) => {
      if (dialog.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); close('cancelled'); return; }
      // aria-modal: Tab / Shift+Tab stay inside, between Cancel and Replace.
      if (event.key === 'Tab') { event.preventDefault(); dialogAt = (dialogAt + 1) % 2; (dialogAt === 0 ? cancel : confirm).focus(); }
    });
    confirm.addEventListener('click', (event) => {
      if (event.isTrusted !== true || pending === null) return;
      const { chat, ref, back } = pending;
      close('replaced');
      void send(chat, ref, true, true, back);
    });
  }
  void ask();
})();
