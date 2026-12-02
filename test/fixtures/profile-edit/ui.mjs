// TEST BUILD ONLY (MSGR-15.1-DESKTOP): the own-profile editor's PRODUCTION renderer script (src/renderer/profile-edit.js,
// verbatim) in a vm context over fixtures/settings/dom.mjs: the shipped index.html's #onboarding section and settings page
// (<main class="link-page">, holding #profile). The bridge is the production dispatcher (security.ts dispatchCapability) over the
// handler table the test passes (fixtures/profile-edit/harness.mjs: the production editor + resolve piece over the fake relay).
// The DOM fake adds an input's `value` (the shipped markup's maxlength stays an attribute: nothing here enforces it, as nothing in
// the script does). Clicks are trusted unless `untrusted`. Every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createDom } from '../settings/dom.mjs';
import { within } from './harness.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

export async function loadProfileEditUi(handlers, { view = 'settings' } = {}) {
  const [html, script] = await Promise.all([read('src/renderer/index.html'), read('src/renderer/profile-edit.js')]);
  const dom = createDom();
  const onboarding = dom.parse(html, '<section id="onboarding"', 'section'), main = dom.parse(html, '<main class="link-page">', 'main');
  dom.body.appendChild(onboarding); dom.body.appendChild(main);
  dom.body.dataset.view = view;
  for (const node of dom.all(dom.html)) {
    if (node.localName !== 'input') continue;
    let value = node.attrs.value ?? '';
    Object.defineProperty(node, 'value', { get: () => value, set: (v) => { value = String(v); }, configurable: true });
  }
  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout, clearTimeout, Promise });
  vm.runInContext(script, context, { filename: 'profile-edit.js' });
  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered, every observer delivered and the script's reactions run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  const type = (id, text) => { const field = by(id); field.value = text; dom.dispatch(field, 'input'); };
  const click = (id, { untrusted = false } = {}) => { const node = by(id); if (!node.disabled) dom.dispatch(node, 'click', { isTrusted: !untrusted }); };
  const used = (channel) => calls.filter((c) => c.channel === channel);
  return { dom, by, idle, type, click, calls, used, setView: (next) => { dom.body.dataset.view = next; } };
}
