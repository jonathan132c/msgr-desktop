'use strict';
// Reactions (MSGR-14.5-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its only
// authority is the frozen window.msgr.invoke bridge over messages.react (the selected chat's opaque row ref, the row's opaque
// message ref, the emoji and whether it is a removal); the main process re-derives every ref (a pending request is never a
// listed row, a deleted or disappeared message is gone) and refuses the whole call on any doubt. As desktop-spec.md says it
// ("right-click and hover bubble actions expose six-emoji reactions plus full picker") and as the phone of record draws it
// (msgr-ios MessageContextMenu: the quick row above the menu; ConversationPresenter.quickReactions / moreReactions):
//   - the six-emoji row (#reaction-bar, role=toolbar: ❤️ 👍 👎 😂 😮 😢, then "More reactions") opens from a reactable row
//     (search.js data-reactable: a direct chat or Note to Self) by a trusted right-click or press-and-hold (holdMs) on it, or
//     a trusted click / Enter / Space / Shift+F10 / ContextMenu on its hover React action (button.msg-react, whose
//     aria-expanded follows the row). Every open places it: at the pointer for a right-click or hold, else at the React
//     action's own rect (never where an earlier open left it). A right-click or hold that ALSO opened compose.js's Edit menu or quote.js's Reply menu
//     shows the row beside that menu and leaves focus in it (the phone's layout); otherwise focus moves to this account's
//     current emoji, else the first. ArrowLeft / ArrowRight / Home / End move a roving tabindex; Escape closes it and puts
//     focus back on the row's React action; Tab or a click elsewhere closes it.
//   - "More reactions" opens the full picker (#reaction-picker, role=dialog aria-modal: 24 emoji in rows of six); arrows move
//     by one / by a row, Home / End, Tab stays inside, Escape / Close return focus to the React action.
//   - choosing (a TRUSTED click: the user's own pointer, Enter or Space) sends ONE messages.react; choosing this account's
//     current emoji again removes it. A script-made (untrusted) click sends nothing. The answer is said once in #reaction-live
//     (ONE always-present, visually clipped polite status region): "Reacted with ❤️.", "Reaction removed.", "Can't react in
//     this chat." or "Couldn't react. Try again."; the chips repaint from the next re-derive (search.js), never from here.
//   - another chat opening closes both. A multi-chat preview column's React actions are inert (multichat.js).
// Named gap: the design of record (Desktop.dc.html) has no reaction artboard; the row and the picker reuse the folder menu's
// surface panel and the picker panel, the chips the pill vocabulary (workspace.css .reaction-bar, .reaction-picker,
// .msg-reactions). Text is written with textContent only; nothing is stored or logged.
// Signals (attributes only): #reaction-bar data-state open-context | open-hold | open-key | open-click | closed, #reaction-picker
// data-state open | closed, #reaction-live data-answers (answered reactions).
(() => {
  const by = (id) => document.getElementById(id);
  const transcript = by('transcript'), rows = by('chat-rows'), bar = by('reaction-bar'), more = by('reaction-more'), picker = by('reaction-picker');
  const grid = by('reaction-grid'), close = by('reaction-picker-close'), live = by('reaction-live');
  const bridge = window.msgr;
  if (!bridge || !transcript || !rows || !bar || !more || !picker || !grid || !close || !live) return;
  // Kept verbatim with src/main/reactions.ts quickReactions / pickerReactions (test/reactions-ui.test.mjs pins both).
  const quickReactions = ['❤️', '👍', '👎', '😂', '😮', '😢'];
  const pickerReactions = ['❤️', '👍', '👎', '😂', '😮', '😢', '🙏', '🎉', '🔥', '👏', '😍', '🤔',
    '😅', '😡', '💯', '✅', '👀', '🙌', '😴', '🤝', '💔', '✨', '😬', '🥲'];
  const holdMs = 500, perRow = 6;
  let target = null, hold = null, held = false, asking = false, answers = 0;
  const option = (emoji, cls) => {
    const b = document.createElement('button'); b.className = cls; b.type = 'button'; b.tabIndex = -1; b.textContent = emoji;
    b.dataset.emoji = emoji; b.setAttribute('aria-label', `React with ${emoji}`); b.setAttribute('aria-pressed', 'false');
    return b;
  };
  const quick = quickReactions.map((e) => option(e, 'reaction-option')), all = pickerReactions.map((e) => option(e, 'reaction-option'));
  for (const b of quick) bar.insertBefore(b, more);
  grid.append(...all);
  more.tabIndex = -1;
  const barItems = () => [...quick, more];
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  /** The message row (a direct child of #transcript with an opaque message ref) `node` is in, or null. */
  const rowOf = (node) => { for (let n = node; n && n !== transcript; n = n.parentNode) if (n.parentNode === transcript) return n.dataset?.messageRef ? n : null; return null; };
  const reactable = (row) => row !== null && row.parentNode === transcript && row.dataset.reactable === 'true';
  const actionOf = (row) => (row ? Array.from(row.children).find((c) => c.className === 'msg-react') ?? null : null);
  /** The React action `node` is, as its row, or null. */
  const triggerRow = (node) => { const row = rowOf(node); return row !== null && actionOf(row) === node ? row : null; };
  /** compose.js's Edit menu or quote.js's Reply menu is open (opened by the same right-click / hold): it keeps the focus. */
  const otherMenu = () => ['message-menu', 'quote-menu'].some((id) => by(id) && !by(id).hidden);
  const rove = (list, i) => { const at = Math.max(0, Math.min(list.length - 1, i)); list.forEach((b, j) => { b.tabIndex = j === at ? 0 : -1; }); list[at].focus(); };
  const own = () => (target ? target.dataset.ownReaction ?? '' : '');
  const press = () => { for (const b of [...quick, ...all]) b.setAttribute('aria-pressed', String(b.dataset.emoji === own() && own() !== '')); };
  const fit = (at, size, room) => { const r = Number(room); return Number.isFinite(r) && r > 0 ? Math.max(0, Math.min(at, r - size)) : at; };
  const closeBar = (restore) => {
    if (bar.hidden) return;
    bar.hidden = true; bar.dataset.state = 'closed';
    const row = target; actionOf(row)?.setAttribute('aria-expanded', 'false');
    if (picker.hidden) target = null;
    if (restore) actionOf(row)?.focus();
  };
  const closePicker = (restore) => {
    if (picker.hidden) return;
    picker.hidden = true; picker.dataset.state = 'closed';
    const row = target; target = null; actionOf(row)?.setAttribute('aria-expanded', 'false');
    if (restore) actionOf(row)?.focus();
  };
  /** Where the row opens when no pointer says: the React action's own rect (else the row's), so it never keeps an old spot. */
  const anchor = (row) => { const r = (actionOf(row) ?? row)?.getBoundingClientRect?.(); return r ? { x: r.left, y: r.top } : null; };
  /** Opens the six-emoji row for `row`, placed at `at` (a pointer) or its anchor; `focus` false leaves another menu's focus. */
  const openBar = (row, how, focus, at = anchor(row)) => {
    if (!reactable(row)) return false;
    closePicker(false);
    if (target && target !== row) actionOf(target)?.setAttribute('aria-expanded', 'false');
    target = row; press();
    bar.hidden = false; bar.dataset.state = `open-${how}`; actionOf(row)?.setAttribute('aria-expanded', 'true');
    if (at && bar.style) {
      bar.style.left = `${fit(Number(at.x) || 0, Number(bar.offsetWidth) || 0, window.innerWidth)}px`;
      bar.style.top = `${fit((Number(at.y) || 0) - (Number(bar.offsetHeight) || 0), Number(bar.offsetHeight) || 0, window.innerHeight)}px`;
    }
    const mine = quick.findIndex((b) => b.dataset.emoji === own());
    if (focus) rove(barItems(), mine >= 0 ? mine : 0);
    return true;
  };
  const openPicker = () => {
    if (!reactable(target)) return;
    const row = target;
    bar.hidden = true; bar.dataset.state = 'closed'; target = row;
    picker.hidden = false; picker.dataset.state = 'open'; press();
    const mine = all.findIndex((b) => b.dataset.emoji === own());
    rove(all, mine >= 0 ? mine : 0);
  };
  const say = (text) => { live.textContent = ''; live.textContent = text; live.dataset.answers = String(++answers); };
  /** One trusted choice: ONE messages.react for the row the row / picker was opened on (its current emoji again removes it). */
  async function choose(emoji, event) {
    if (event.isTrusted !== true || asking) return;
    const row = target, chat = selected();
    if (!reactable(row) || chat === null || !chat.dataset.ref) return;
    const remove = (row.dataset.ownReaction ?? '') === emoji;
    closeBar(false); closePicker(false); actionOf(row)?.focus();
    asking = true;
    const answer = await bridge.invoke('messages.react', { ref: chat.dataset.ref, messageRef: row.dataset.messageRef, emoji: remove ? '' : emoji, remove }).catch(() => null);
    asking = false;
    say(answer && answer.reacted === true ? (remove ? 'Reaction removed.' : `Reacted with ${emoji}.`)
      : answer && answer.state === 'unsupported' ? "Can't react in this chat." : "Couldn't react. Try again.");
  }
  for (const b of [...quick, ...all]) b.addEventListener('click', (event) => { void choose(b.dataset.emoji, event); });
  more.addEventListener('click', (event) => { if (event.isTrusted === true) openPicker(); });
  close.addEventListener('click', () => closePicker(true));
  // The pointer paths: right-click and press-and-hold on a reactable row (trusted only).
  transcript.addEventListener('contextmenu', (event) => {
    const row = rowOf(event.target);
    if (event.isTrusted !== true || !reactable(row)) return;
    if (!event.defaultPrevented) event.preventDefault();
    cancelHold(); openBar(row, 'context', !otherMenu(), { x: event.clientX, y: event.clientY });
  });
  const cancelHold = () => { if (hold !== null) { clearTimeout(hold); hold = null; } };
  transcript.addEventListener('pointerdown', (event) => {
    cancelHold(); held = false;
    const row = rowOf(event.target);
    if (event.isTrusted !== true || !reactable(row) || (event.button !== undefined && event.button !== 0) || event.target?.tagName === 'BUTTON') return;
    const at = Number.isFinite(event.clientX) && Number.isFinite(event.clientY) ? { x: event.clientX, y: event.clientY } : anchor(row);
    hold = setTimeout(() => { hold = null; held = true; openBar(row, 'hold', !otherMenu(), at); }, holdMs);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) transcript.addEventListener(type, cancelHold);
  // The keyboard and click paths are the React action's.
  transcript.addEventListener('keydown', (event) => {
    const menuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true), key = (event.key === 'Enter' || event.key === ' ') && event.repeat !== true;
    const row = triggerRow(event.target);
    if ((!menuKey && !key) || event.isTrusted !== true || row === null) return;
    event.preventDefault(); openBar(row, 'key', true);
  });
  transcript.addEventListener('click', (event) => {
    const row = triggerRow(event.target);
    if (event.isTrusted !== true || row === null) return;
    if (!bar.hidden && target === row) closeBar(true); else openBar(row, 'click', true);
  });
  const roam = (event, list, step) => {
    const i = list.indexOf(event.target), moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -step, ArrowDown: step };
    if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); rove(list, event.key === 'Home' ? 0 : list.length - 1); return true; }
    if (i < 0 || !Object.hasOwn(moves, event.key) || (step === 0 && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))) return false;
    event.preventDefault(); rove(list, i + moves[event.key]); return true;
  };
  bar.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeBar(true); return; }
    if (event.key === 'Tab') { closeBar(false); return; }
    roam(event, barItems(), 0);
  });
  // MSGR-11.132-DESKTOP: context/hold can leave focus in the co-open Edit or Reply menu. Its Escape handler may have
  // already prevented the default; the same bubbling key still dismisses this bar and restores the React action.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !bar.hidden) { event.preventDefault(); closeBar(true); }
  });
  picker.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closePicker(true); return; }
    // Tab stays inside the dialog: the active emoji and Close.
    if (event.key === 'Tab') { event.preventDefault(); if (event.target === close) rove(all, Math.max(0, all.findIndex((b) => b.tabIndex === 0))); else close.focus(); return; }
    roam(event, all, perRow);
  });
  // A press outside the row, the picker and the trigger that opened them closes them; the release of a hold does not.
  document.addEventListener('click', (event) => {
    if (held) { held = false; return; }
    if (bar.hidden && picker.hidden) return;
    for (let n = event.target; n; n = n.parentNode) if (n === bar || n === picker || (target !== null && n === actionOf(target))) return;
    closeBar(false); closePicker(false);
  });
  // Another chat opened (after ui.js selected it): the row belonged to the previous one.
  rows.addEventListener('click', () => { closeBar(false); closePicker(false); });
})();
