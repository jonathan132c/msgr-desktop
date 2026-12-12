// TEST BUILD ONLY (MSGR-27.3-DESKTOP): loads the production press script (src/renderer/press.js, verbatim) in a vm context over
// a minimal window. It models only what press.js touches: window.addEventListener (capture listeners kept by type), elements
// with closest('button'), disabled, get/set/removeAttribute and style.setProperty, and getComputedStyle answering each
// element's own computed border widths and radii. press.js is synchronous, so every effect is observable as soon as the
// dispatched event returns; nothing waits on time.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

export async function loadPress() {
  const source = await readFile(new URL('../../../src/renderer/press.js', import.meta.url), 'utf8');
  const listeners = {};
  const element = (tag, { parent = null, computed = {}, disabled = false } = {}) => {
    const attrs = {}, props = {};
    return { tagName: tag.toUpperCase(), parent, computed, disabled, attrs, props,
      style: { setProperty: (k, v) => { props[k] = String(v); }, getPropertyValue: (k) => props[k] ?? '' },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute(k) { return attrs[k] ?? null; }, removeAttribute(k) { delete attrs[k]; },
      closest(selector) { if (selector !== 'button') throw new Error(`unsupported selector ${selector}`);
        for (let e = this; e; e = e.parent) if (e.tagName === 'BUTTON') return e; return null; } };
  };
  const window = { addEventListener: (type, fn, capture) => (listeners[type] ??= []).push({ fn, capture: capture === true }) };
  window.window = window;
  const getComputedStyle = (el) => ({ borderTopWidth: '0px', borderRightWidth: '0px', borderBottomWidth: '0px', borderLeftWidth: '0px',
    borderTopLeftRadius: '0px', borderTopRightRadius: '0px', borderBottomRightRadius: '0px', borderBottomLeftRadius: '0px', ...el.computed });
  vm.runInNewContext(source, { window, getComputedStyle });
  const fire = (type, event) => { for (const l of listeners[type] ?? []) l.fn({ altKey: false, ctrlKey: false, metaKey: false, ...event }); };
  return { element, fire, listeners, window };
}
