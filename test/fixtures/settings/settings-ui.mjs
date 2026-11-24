// TEST BUILD ONLY (MSGR-16.12-DESKTOP): the settings page through the PRODUCTION renderer scripts, run verbatim in a vm context
// over fixtures/settings/dom.mjs: the shipped index.html's settings page (<main class="link-page">) and the rail, the shipped
// src/renderer/settings-nav.js, settings-sections.js and about.js, and the BUILD-GENERATED dist/renderer/licenses.js and
// release-notes.js (npm test builds first). The bridge is the production dispatcher (security.ts dispatchCapability) over the handler table the test passes
// (production boundaries over controlled ports), or a bridge whose every call rejects, or no bridge at all. Every bridge call is
// recorded. body[data-view] is ui.js's; setView() moves it as ui.js does. Every wait is bounded and named. MSGR-20.6-DESKTOP: the
// built dist/renderer/sounds-settings.js on request, over the `storage` the test passes as window.localStorage.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createDom } from './dom.mjs';

export const entry = 'file:///app/dist/renderer/index.html';
const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
export const sources = Object.freeze({ 'settings-nav.js': 'src/renderer/settings-nav.js', 'settings-sections.js': 'src/renderer/settings-sections.js',
  'licenses.js': 'dist/renderer/licenses.js', 'release-notes.js': 'dist/renderer/release-notes.js', 'about.js': 'src/renderer/about.js',
  'sounds-settings.js': 'dist/renderer/sounds-settings.js' });

export async function within(promise, name, ms = 5000) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_r, reject) => { timeout = setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms); timeout.unref(); })]);
  } finally { clearTimeout(timeout); }
}

/**
 * bridge: a handler table (production dispatcher over it) | 'reject' (every call rejects) | 'none' (no window.msgr).
 * scripts: which shipped scripts run, in the index.html order.
 * generated: MSGR-11.171-DESKTOP: a build-generated script's text in place of the built file (e.g. release-notes.js rendered by
 *   scripts/release-notes.mjs renderScript() for another package version); shipped src/ scripts are never replaced.
 */
export async function loadSettingsUi({ bridge = 'none', scripts = ['settings-nav.js', 'settings-sections.js', 'licenses.js', 'release-notes.js', 'about.js'], view = 'settings',
  prefersLight = false, storage = null, generated = {} } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), main = dom.parse(html, '<main class="link-page">', 'main');
  dom.body.appendChild(rail); dom.body.appendChild(main);
  dom.body.dataset.view = view;
  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = bridge === 'reject' ? Promise.reject(new Error('capability refused'))
      : (async () => structuredClone(await dispatchCapability(bridge, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const window = { matchMedia: () => ({ matches: prefersLight, addEventListener: () => {} }) };
  if (bridge !== 'none') window.msgr = Object.freeze({ invoke });
  // MSGR-20.6-DESKTOP: the window's localStorage, when the test passes one (the same object again = a window reload).
  if (storage !== null) window.localStorage = storage;
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout, clearTimeout, Promise });
  for (const script of scripts) {
    if (Object.hasOwn(generated, script) && !sources[script].startsWith('dist/')) throw new Error(`${script} is a shipped source, not generated`);
    vm.runInContext(Object.hasOwn(generated, script) ? generated[script] : await read(sources[script]), context, { filename: script });
  }

  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered, every observer delivered and the scripts' reactions run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  const setView = (next) => { dom.body.dataset.view = next; };
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  const key = (node, name, { untrusted = false } = {}) => dom.dispatch(node, 'keydown', { isTrusted: !untrusted, key: name });
  const navItems = () => by('settings-nav').children.filter((n) => n.attrs['data-target'] !== undefined);
  // MSGR-11.172-DESKTOP: the user scrolling the page (the document) to `y` px, over fixtures/settings/dom.mjs's measured layout.
  const scrollTo = (y) => dom.geometry.scrollTo(y);
  const current = () => navItems().filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.getAttribute('data-target'));
  return { dom, by, idle, setView, click, key, calls, navItems, current, scrollTo, geometry: dom.geometry, visible: dom.visible, all: dom.all, document: dom.document,
    root: dom.html, rail: by('rail-theme') };
}
