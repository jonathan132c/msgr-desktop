'use strict';
// MSGR-27.3-DESKTOP: the keyboard half of the shared press style (press.css), NO authority (no bridge/network/storage).
// Chromium keeps a button :active while Space is held but never while Enter is (Enter activates on keydown), so a held Space
// or Enter on a focused, enabled (neither disabled nor aria-disabled="true") button sets data-pressed="true" on it until that key is released, the button loses focus or the
// window does (auto-repeat sets nothing again). Whenever a press starts (a pointer down on a button, or that key) the
// button's own border widths and corner radii are copied into the --ps-b* / --ps-r* custom properties the press layer grows
// from, the reference's per-control --pr measured instead of hand-listed. press.css decides which controls draw the layer;
// nothing here changes a control's size, padding, focus or behaviour, and no event is prevented or stopped.
(() => {
  const held = { el: null, key: '' };
  const button = (node) => (node && typeof node.closest === 'function' ? node.closest('button') : null);
  // MSGR-11.237-DESKTOP nit 1: a control that is disabled, or aria-disabled="true" (it keeps focus), is never pressed.
  const inert = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true';
  const first =(value) => String(value || '0px').trim().split(/\s+/)[0];
  const measure = (el) => {
    const cs = getComputedStyle(el), s = el.style;
    s.setProperty('--ps-bt', cs.borderTopWidth); s.setProperty('--ps-br', cs.borderRightWidth);
    s.setProperty('--ps-bb', cs.borderBottomWidth); s.setProperty('--ps-bl', cs.borderLeftWidth);
    s.setProperty('--ps-rtl', first(cs.borderTopLeftRadius)); s.setProperty('--ps-rtr', first(cs.borderTopRightRadius));
    s.setProperty('--ps-rbr', first(cs.borderBottomRightRadius)); s.setProperty('--ps-rbl', first(cs.borderBottomLeftRadius));
  };
  const release = () => {
    if (held.el) held.el.removeAttribute('data-pressed');
    held.el = null; held.key = '';
  };
  // Capture phase on the window, so no control's own handler can keep a press from being seen.
  window.addEventListener('pointerdown', (event) => {
    const el = button(event.target);
    if (el && !inert(el)) measure(el);
  }, true);
  window.addEventListener('keydown', (event) => {
    if ((event.key !== ' ' && event.key !== 'Enter') || event.altKey || event.ctrlKey || event.metaKey) return;
    const el = button(event.target);
    if (!el || inert(el) || held.el === el) return;
    release(); measure(el); el.setAttribute('data-pressed', 'true'); held.el = el; held.key = event.key;
  }, true);
  window.addEventListener('keyup', (event) => { if (held.el && event.key === held.key) release(); }, true);
  window.addEventListener('focusout', (event) => { if (held.el && event.target === held.el) release(); }, true);
  window.addEventListener('blur', (event) => { if (event.target === window) release(); });
})();
