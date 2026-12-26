'use strict';
// Modal focus trap (MSGR-13.11-DESKTOP). A classic deferred script (CSP script-src 'self') with no globals, no window.msgr, no storage
// and no network: ONE document-level keydown listener, the safety net under every aria-modal dialog of index.html. Many owners
// already keep Tab inside their own dialog (folders.js, delete.js, reactions.js, viewer.js, ...); the rest (the story, group, block,
// report and view-once dialogs among them) let Tab walk out behind an open modal, which an aria-modal dialog promises it never does.
// It runs in the BUBBLE phase on the window, after every owner, and does nothing when an owner already handled the key
// (defaultPrevented), so an owner's own Tab handling is never doubled.
// The rule, evaluated when the key arrives (never on open or close: opening, the first focus and focus RETURN stay with each owner):
//   - the topmost visible [role=dialog|alertdialog][aria-modal=true] that is not inert (an inert one sits behind app-lock.js's cover),
//     the last in document order; none, or any modifier but Shift, or an IME composition: nothing happens;
//   - focus escaped outside it: Tab goes to its first tabbable, Shift+Tab to its last;
//   - focus inside it: Tab with no tabbable after the focused node wraps to the first, Shift+Tab with none before wraps to the last;
//     anywhere else the browser's own order is left alone (the dialog's descendants are contiguous), so a roving widget keeps working;
//   - a modal with no tabbable control keeps focus where it is (on the dialog itself when it can take it).
// A NON-modal popover (the picker, New group, Message requests, the nickname sheet) is deliberately never trapped: the design draws
// them anchored, and their contract is Escape plus focus returned to the opener, which their owners keep.
(() => {
  const modal = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';
  const focusable = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
  const FOLLOWING = 4, PRECEDING = 2;
  const styled = (node) => {
    if (typeof getComputedStyle !== 'function') return true;
    const s = getComputedStyle(node);
    return s.display !== 'none' && s.visibility !== 'hidden';
  };
  /** Not hidden, not inert and not display:none from `node` up to the document. */
  const shown = (node) => {
    for (let n = node; n && n.nodeType !== 9; n = n.parentNode) if (n.hidden === true || n.inert === true || n.hasAttribute?.('inert') === true) return false;
    return styled(node);
  };
  const tabbable = (node) => node.disabled !== true && Number(node.getAttribute('tabindex') ?? node.tabIndex ?? 0) >= 0 && node.getAttribute('type') !== 'hidden' && shown(node);
  const topmost = () => [...document.querySelectorAll(modal)].filter(shown).pop() ?? null;

  // On window, not document: the window is the LAST stop of a bubbling event, after every owner's element and document listener,
  // whatever order the scripts loaded in, so an owner's own handling (defaultPrevented) is always seen first.
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing === true || event.ctrlKey || event.metaKey || event.altKey) return;
    const dialog = topmost();
    if (!dialog) return;
    const items = [...dialog.querySelectorAll(focusable)].filter(tabbable);
    const back = event.shiftKey === true;
    const active = document.activeElement;
    const move = (to) => { event.preventDefault(); if (to) to.focus(); };
    if (items.length === 0) { move(dialog.hasAttribute('tabindex') ? dialog : null); return; }
    if (!active || !dialog.contains(active)) { move(back ? items[items.length - 1] : items[0]); return; }
    const beyond = back ? PRECEDING : FOLLOWING;
    const ahead = items.filter((item) => item !== active && (active.compareDocumentPosition(item) & beyond) !== 0 && !(back && item.contains(active)));
    if (ahead.length === 0) move(back ? items[items.length - 1] : items[0]);
  });
})();
