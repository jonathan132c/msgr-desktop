'use strict';
// Quoted replies (MSGR-14.4-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. It
// has NO bridge authority of its own: it only picks which message of the open #transcript the next send quotes and shows
// it in the composer's quote chip (#composer-quote); compose.js sends the chip's opaque message ref as messages.send
// `quoteRef`, and the main process re-derives it from the encrypted history (the quoted text there, never from here).
// The four ways to quote a message, as desktop-spec.md names them ("reply from right-click or swipe on trackpad", "hover
// actions on bubbles", Reply to last message Cmd/Ctrl+R):
//   - right-click on a message row opens the one-item #quote-menu (Reply; Escape or a click elsewhere closes it), except
//     on an editable own bubble, whose right-click is compose.js's Edit menu alone;
//   - the row's hover Reply action (button.msg-reply, search.js renders it outside the text; keyboard-reachable);
//   - a horizontal two-finger trackpad swipe over a row (wheel events whose |deltaX| exceeds |deltaY|, summed per row to
//     swipePx within swipeGapMs of each other; any vertical step ends it, so scrolling never quotes);
//   - Cmd+R (macOS) / Ctrl+R: the newest quotable row of the open chat; never while focus is in another text field (the
//     search or rename inputs), where the key is left alone.
// Only a row with text can be quoted (iOS: texts and captioned attachments), never a view-once one (data-quotable="false";
// the main process refuses it too). The chip names the row's sender as messages.list attributes it (search.js
// data-sender: "You", the direct chat's peer, a group member by the very name a quote of that row will carry, "Someone"
// only for a member with no synced name), falling back to You / the chat's title / Someone. Cancel (the chip's 44 px button, or Escape
// in the composer) drops the quote; opening another chat drops it too, and compose.js clears the chip (data-state cleared,
// focus left where it is) once a send that carried the quote was taken. Escape or a click elsewhere closes the menu and
// hands focus back to the row's Reply action; the menu opens at the pointer, kept inside the window. Text is written with textContent only; nothing is stored or logged.
// MSGR-14.7-DESKTOP: the menu's second item, Delete for me (#quote-menu-delete), hands the row to its Delete action (delete.js).
// MSGR-13.9-DESKTOP: Cmd/Ctrl+R asks shortcuts.js's table and gate (strict per platform); an attachment row's menu also holds Save
// (#quote-menu-save, forwarded to the row's own Save button), and Shift+F10 / ContextMenu on a focused control of a row opens it.
// Signals (attributes only): #composer-quote data-state quoting | cancelled | cleared, data-quotes (quotes picked),
// data-via (menu | action | swipe | keyboard), data-quote-ref / data-quote-chat (what compose.js sends).
// MSGR-11.89-DESKTOP: the chip is no live region, so ONE always-present polite region (#quote-live) says "Replying to <author>:
// <text>" (the quote block's own label words; the text as a one-line preview capped at 100 code points) when a reply attaches and "Reply cancelled" on a Cancel / Escape, its text written only when it changes (data-says counts the
// writes); a taken send or a chat switch empties it silently, so the next reply is said again.
(() => {
  const by = (id) => document.getElementById(id);
  const transcript = by('transcript'), rows = by('chat-rows'), chip = by('composer-quote'), author = by('composer-quote-author'), said = by('composer-quote-text');
  const live = by('quote-live');
  let says = 0;
  const say = (text) => { if (!live || live.textContent === text) return; live.textContent = text; if (text !== '') live.dataset.says = String(++says); };
  // The chip shows one clipped line, so the region says a one-line preview too: whitespace collapsed, at most sayMax code points.
  const sayMax = 100;
  const preview = (text) => { const cps = Array.from(text.replace(/\s+/g, ' ').trim()); return cps.length <= sayMax ? cps.join('') : `${cps.slice(0, sayMax).join('').trimEnd()}…`; };
  const cancel = by('composer-quote-cancel'), menu = by('quote-menu'), menuReply = by('quote-menu-reply'), field = by('composer-field');
  if (!transcript || !rows || !chip || !author || !said || !cancel) return;
  const swipePx = 64, swipeGapMs = 300;
  let picked = 0, menuRow = null, swipe = { row: null, dx: 0, at: 0 };
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  /** The message row (a direct child of #transcript with an opaque message ref) `node` is in, or null. */
  const rowOf = (node) => {
    for (let n = node; n && n !== transcript; n = n.parentNode) if (n.parentNode === transcript) return n.dataset?.messageRef ? n : null;
    return null;
  };
  // The bubble's text: its first child, after a leading link-preview card (preview.js, MSGR-11.103-DESKTOP), a leading quote
  // block (search.js, MSGR-11.89-DESKTOP) and a group row's author line (search.js, MSGR-6.11-DESKTOP: the chip quotes the text).
  const textOf = (row) => Array.from((row.className === 'msg-own' ? row : row.children[0])?.children ?? [])
    .find((c) => c.className !== 'msg-preview' && c.className !== 'msg-quote' && c.className !== 'msg-author')?.textContent ?? '';
  const quotable = (row) => row !== null && row.parentNode === transcript && row.dataset.quotable !== 'false' && textOf(row).trim() !== '';
  /** The chip's author: the row's sender exactly as messages.list attributes it (search.js data-sender), so a group member is
   * named as the sent quote will name them; only a row without that name falls back (You / the direct chat's title / Someone). */
  const authorOf = (row, chat) => (row.className === 'msg-own' ? 'You' : row.dataset.sender
    || (chat.dataset.kind === 'direct' ? chat.dataset.title || 'Unknown' : 'Someone'));
  const closeMenu = () => { if (menu && !menu.hidden) menu.hidden = true; menuRow = null; menuOpener = null; };
  /** Closes the menu without quoting (Escape, a click elsewhere) and hands focus back to the row's Reply action (or the
   * composer), so it never drops to <body> from the now-hidden item. */
  const dismissMenu = () => {
    const row = menuRow, opener = menuOpener;
    closeMenu();
    const back = row ? Array.from(row.children).find((n) => n.className === 'msg-reply') : null;
    (opener !== null && opener.parentNode ? opener : back ?? field)?.focus();
  };
  /** A fixed-position coordinate kept inside the window: `room` the window's extent, `size` the menu's (unknown = no clamp). */
  const fit = (at, size, room) => { const r = Number(room); return Number.isFinite(r) && r > 0 ? Math.max(0, Math.min(at, r - size)) : at; };
  const drop = (state) => {
    chip.hidden = true; author.textContent = ''; said.textContent = '';
    chip.dataset.quoteRef = ''; chip.dataset.quoteChat = ''; chip.dataset.state = state;
    say(state === 'cancelled' ? 'Reply cancelled' : '');
  };
  /** Shows `row` as the quote of the next send in the open chat; false when it cannot be quoted. */
  const quote = (row, via) => {
    const chat = selected();
    closeMenu();
    if (!quotable(row) || chat === null || !chat.dataset.ref) return false;
    author.textContent = authorOf(row, chat);
    said.textContent = textOf(row);
    chip.dataset.quoteRef = row.dataset.messageRef; chip.dataset.quoteChat = chat.dataset.ref; chip.dataset.via = via;
    chip.hidden = false; chip.dataset.state = 'quoting'; chip.dataset.quotes = String(++picked);
    say(`Replying to ${author.textContent}: ${preview(said.textContent)}`);
    field?.focus();
    return true;
  };
  // Right-click: the menu over the row. compose.js (loaded first) already took a right-click on an editable own bubble for its
  // MSGR-14.6 Edit menu: that one stays the only menu (hover Reply, swipe and Cmd/Ctrl+R remain).
  // MSGR-13.9-DESKTOP: the menu also opens for a row that is not quotable but can be saved (an attachment without a caption, whose
  // Save item forwards to the row's own Save button) or deleted, with Reply hidden then, never for a view-once row; and from the
  // keyboard, Shift+F10 / ContextMenu on a focused control of a row (Save, Try again, a thumbnail, Reply, a link) opens it at the row
  // unless an earlier handler (compose.js's own-bubble trigger, reactions.js's React) took the key. Escape returns focus to that control.
  const find = (node, test) => { for (const c of Array.from(node.children)) { if (test(c)) return c; const deeper = find(c, test); if (deeper) return deeper; } return null; };
  const saveOf = (row) => (row.dataset.kind === 'viewOnce' ? null : find(row, (c) => c.dataset?.action === 'save' && c.hidden !== true && c.disabled !== true));
  const deleteOf = (row) => Array.from(row.children).find((n) => n.className === 'msg-delete') ?? null;
  const offers = (row) => row !== null && row.dataset.kind !== 'viewOnce' && (quotable(row) || saveOf(row) !== null || deleteOf(row) !== null);
  let menuOpener = null;
  const openMenu = (row, x, y, opener) => {
    menuRow = row; menuOpener = opener; menu.hidden = false;
    menuReply.hidden = !quotable(row);
    if (menuSave) menuSave.hidden = saveOf(row) === null;
    if (menuDelete) menuDelete.hidden = deleteOf(row) === null;
    if (menu.style) {
      // At the pointer, but never past the window's right or bottom edge (the newest row sits right above the composer).
      menu.style.left = `${fit(x, Number(menu.offsetWidth) || 0, window.innerWidth)}px`;
      menu.style.top = `${fit(y, Number(menu.offsetHeight) || 0, window.innerHeight)}px`;
    }
    Array.from(menu.children).find((c) => !c.hidden)?.focus();
  };
  const menuSave = by('quote-menu-save'), menuDelete = by('quote-menu-delete');
  transcript.addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented) return;
    const row = rowOf(event.target);
    if (!menu || !menuReply || !offers(row)) return;
    event.preventDefault();
    openMenu(row, Number(event.clientX) || 0, Number(event.clientY) || 0, null);
  });
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isTrusted !== true || !menu || !menuReply || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true))) return;
    const row = rowOf(event.target);
    if (!offers(row) || event.target === row) return;
    event.preventDefault();
    const box = typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : { left: 0, bottom: 0 };
    openMenu(row, Number(box.left) || 0, Number(box.bottom) || 0, event.target);
  });
  if (menuReply) menuReply.addEventListener('click', () => { quote(menuRow, 'menu'); });
  // MSGR-13.9-DESKTOP: Save forwards to the row's own Save button (compose.js's handler, one attachments.save); a trusted click only.
  if (menuSave) menuSave.addEventListener('click', (event) => {
    if (event.isTrusted !== true) return;
    const row = menuRow; closeMenu();
    if (row && row.parentNode === transcript) saveOf(row)?.click();
  });
  // MSGR-14.7-DESKTOP: the menu's Delete for me hands the row to its own Delete action (delete.js confirms first); no bridge here.
  if (menuDelete) menuDelete.addEventListener('click', (event) => {
    if (event.isTrusted !== true) return;
    const row = menuRow; closeMenu();
    if (row && row.parentNode === transcript) Array.from(row.children).find((n) => n.className === 'msg-delete')?.click();
  });
  document.addEventListener('click', (event) => {
    if (!menu || menu.hidden || menu.contains(event.target)) return;
    // A click on something focusable keeps that focus; only focus left on nothing (or the hidden item) is handed back.
    const now = document.activeElement;
    if (now === undefined || now === null || now === document.body || menu.contains(now)) dismissMenu(); else closeMenu();
  });
  // The hover action (search.js's button.msg-reply, data-action reply; compose.js ignores that action).
  transcript.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button && button.dataset.action === 'reply') quote(rowOf(button), 'action');
  });
  // The trackpad swipe: horizontal wheel steps over ONE row, close together, past swipePx (either direction).
  transcript.addEventListener('wheel', (event) => {
    const row = rowOf(event.target), dx = Number(event.deltaX) || 0, dy = Number(event.deltaY) || 0, at = Number(event.timeStamp) || 0;
    if (row === null || Math.abs(dx) <= Math.abs(dy)) { swipe = { row: null, dx: 0, at }; return; }
    if (swipe.row !== row || at - swipe.at > swipeGapMs) swipe = { row, dx: 0, at };
    swipe.dx += dx; swipe.at = at;
    if (Math.abs(swipe.dx) >= swipePx) { swipe = { row: null, dx: 0, at }; quote(row, 'swipe'); }
  }, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu && !menu.hidden) { event.preventDefault(); dismissMenu(); return; }
    // MSGR-14.7-DESKTOP: the arrows / Home / End move through the menu's VISIBLE items in order and wrap, only for a key pressed
    // IN the open menu (a menu left open while focus moved on, e.g. Tab into the composer, never takes another control's caret
    // keys), and only when no earlier handler took it (defaultPrevented: pins.js's menu listener owns the keys while it runs).
    if (menu && !menu.hidden && !event.defaultPrevented && menu.contains(event.target) && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      const items = Array.from(menu.children).filter((c) => !c.hidden), n = items.length, i = items.indexOf(event.target);
      if (n === 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : event.key === 'ArrowDown' ? (i + 1) % n : (Math.max(i, 0) - 1 + n) % n;
      items[next].focus(); return;
    }
    // MSGR-13.9-DESKTOP: Cmd+R (macOS) / Ctrl+R (Windows, Linux), strict per platform, through shortcuts.js's gate (a trusted key, no
    // IME composition, no held key, no dialog or menu open, the composer or no field at all).
    const sc = window.msgrShortcuts; if (!sc || sc.match(event) !== 'reply' || !sc.allowed(event, 'reply')) return;
    event.preventDefault();
    const last = Array.from(transcript.children).filter(quotable).pop();
    if (last) quote(last, 'keyboard');
  });
  cancel.addEventListener('click', () => { drop('cancelled'); field?.focus(); });
  // MSGR-11.89-DESKTOP: an Escape that ends an IME composition (isComposing / keyCode 229) or that an earlier handler already
  // used (defaultPrevented: compose.js, loaded first, cancelling its edit mode) keeps the quote; only the next Escape drops it.
  if (field) field.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || chip.hidden || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    event.preventDefault(); drop('cancelled');
  });
  // Another chat opened (after ui.js selected it): the quote belonged to the previous one.
  rows.addEventListener('click', () => { if (!chip.hidden && selected()?.dataset.ref !== chip.dataset.quoteChat) drop('cleared'); });
})();
