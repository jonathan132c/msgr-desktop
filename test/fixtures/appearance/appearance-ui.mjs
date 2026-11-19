// TEST BUILD ONLY (MSGR-16.5-DESKTOP): one renderer WINDOW running the shipped appearance path verbatim in a node:vm context over
// fixtures/settings/dom.mjs: the shipped index.html's rail (#rail, with ui.js's #rail-theme toggle) and settings page
// (<main class="link-page">, with #appearance), the workspace-level #appearance-note / #appearance-live, and the verbatim src/renderer/ui.js, settings-nav.js, settings-sections.js and appearance.js in the
// index.html order. ui.js also reads a handful of workspace nodes (the details toggle / close, Back, the chat rows); those are
// STUBBED by id only, since the theme path never touches them (the workspace's own behaviour is workspace-ui.test.mjs's).
// The bridge is the production dispatcher (security.ts dispatchCapability) over the handler table the test passes (the
// production appearance boundary over a real store), every call recorded. Controlled: the OS colour scheme (setOs() fires the
// matchMedia `change` listeners as the OS does), document.hidden, and time (a fake setTimeout: advance(ms) runs what fell
// due). Several windows over ONE handler table are several calls of this loader. Every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';

const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
export const scripts = Object.freeze(['src/renderer/ui.js', 'src/renderer/settings-nav.js', 'src/renderer/settings-sections.js', 'src/renderer/appearance.js']);

export async function loadAppearanceWindow({ handlers, osLight = false, view = 'settings', reply = (_channel, _payload, answer) => answer }) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), main = dom.parse(html, '<main class="link-page">', 'main');
  const workspace = dom.element('div', { id: 'workspace', 'data-pane': 'list', 'data-details': 'open' });
  for (const id of ['chat-rows', 'conversation-back', 'details-toggle', 'details-close']) workspace.appendChild(dom.element('div', { id }));
  dom.body.appendChild(rail); dom.body.appendChild(workspace); dom.body.appendChild(main);
  // The workspace-level unsaved card and its live region (outside <main>, so outside Settings), when the markup has them.
  for (const id of ['appearance-note', 'appearance-live']) if (html.includes(`<p id="${id}"`)) dom.body.appendChild(dom.parse(html, `<p id="${id}"`, 'p'));
  dom.body.dataset.view = view;

  // The OS colour scheme and the other media queries ui.js asks, each with its `change` listeners.
  const media = { '(prefers-color-scheme: light)': osLight, '(min-width: 900px)': true, '(max-width: 639.98px)': false }, listeners = {};
  const matchMedia = (q) => ({ get matches() { return media[q] ?? false; }, addEventListener(type, fn) { if (type === 'change') (listeners[q] ??= []).push(fn); } });
  const setOs = (light) => { media['(prefers-color-scheme: light)'] = light; for (const fn of listeners['(prefers-color-scheme: light)'] ?? []) fn({ matches: light }); };

  // Controlled time: nothing fires until advance() passes its due time.
  let now = 0, seq = 0; const timers = new Map();
  const setTimeout = (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; };
  const clearTimeout = (id) => { timers.delete(id); };

  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => {
      const result = await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) });
      return structuredClone(await reply(channel, payload, result));
    })();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const window = { matchMedia, msgr: Object.freeze({ invoke }) };
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout, clearTimeout, Promise });
  // Follow the shipped tags, including on a base checkout without appearance.js for the pre-fix behavior proof.
  const loaded = [...html.matchAll(/<script src="\.\/([^"]+)"[^>]*><\/script>/g)].map((m) => `src/renderer/${m[1]}`).filter((path) => scripts.includes(path));
  for (const path of loaded) vm.runInContext(await read(path), context, { filename: path });

  /** Every bridge call answered, every observer delivered and the scripts' reactions run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** Moves the fake clock by `ms`, firing every timer that fell due (in due order), then waits for idle. */
  const advance = async (ms, name) => {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn();
      await idle(`${name} (timer at ${now} ms)`);
    }
    now = until;
  };
  const by = (id) => dom.byId.get(id) ?? null;
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  const key = (node, name, { untrusted = false } = {}) => dom.dispatch(node, 'keydown', { isTrusted: !untrusted, key: name });
  const choices = () => by('appearance-options').children;
  const choice = (mode) => choices().find((c) => c.attrs['data-theme-choice'] === mode);
  const checked = () => choices().filter((c) => c.getAttribute('aria-checked') === 'true').map((c) => c.attrs['data-theme-choice']);
  const theme = () => dom.html.getAttribute('data-theme');
  const sets = () => calls.filter((c) => c.channel === 'appearance.set').map((c) => c.payload.mode);
  const reads = () => calls.filter((c) => c.channel === 'appearance.status').length;
  const setHidden = (hidden) => { dom.document.hidden = hidden; };
  return { dom, by, idle, advance, click, key, choice, checked, theme, sets, reads, calls, setOs, setHidden, rail: by('rail-theme'), root: dom.html };
}
