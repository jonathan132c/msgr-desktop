// TEST BUILD ONLY (MSGR-23.20-DESKTOP): New story through the PRODUCTION renderer script src/renderer/story-compose.js, run verbatim
// in a vm context over fixtures/settings/dom.mjs built from the shipped index.html (the #stories column with its two openers and
// the #story-compose dialog). The bridge is the production dispatcher (security.ts dispatchCapability) over the production
// stories-boundary.ts and stories-post.ts createStoryPoster, whose audience is one accepted direct chat (stories.ts
// myStoryAudience over an empty store and that chat-list row). FAKE: only the poster's lane (no libsignal, no relay): it records
// every document it is handed to seal (a copy, before the poster zeroes it) and answers each send from `answers` (default
// sent; 'retry' = a relay refusal). The DOM does no layout: presence, text, attributes and focus are asserted here; the measured
// dialog is test/layout/story-compose.mjs. Every wait is bounded and named on the bridge calls' own settlement.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storiesBoundary } from '../../../dist/main/stories-boundary.js';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';

const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
export const peer = '11111111-1111-4111-8111-111111111111';

/** answers: the relay's answer kinds, one per send, in order (then 'sent'); bridge: false = no window.msgr. */
export async function loadComposeUi({ answers = [], bridge = true } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const column = dom.parse(html, '<section id="stories"', 'section'), dialog = dom.parse(html, '<section id="story-compose"', 'section');
  for (const node of [column, dialog]) dom.body.appendChild(node);
  const docs = [], sends = [], queue = [...answers];
  const lane = Object.freeze({
    seal: async (aci, doc) => { docs.push(Buffer.from(doc)); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async () => false,
    send: async (input) => { sends.push(input); return { kind: queue.shift() ?? 'sent' }; },
  });
  const store = { get: () => undefined, ids: () => [], put: async () => {} };
  const poster = postModule.createStoryPoster?.({ store: () => store, ownAci: () => '00000000-0000-4000-8000-0000000000ff', now: () => 1_800_000_000_000,
    lane: () => lane, members: () => [{ aci: peer, id: 'conv-peer', row: { kind: 'direct', ref: 'a'.repeat(32) } }], timer: () => () => {} }) ?? null;
  const handlers = Object.freeze({ ...storiesBoundary(() => null, () => poster) });
  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) }).then((a) => structuredClone(a));
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const window = {};
  if (bridge) window.msgr = Object.freeze({ invoke });
  const context = vm.createContext({ window, document: dom.document, URL, TextEncoder, Promise });
  vm.runInContext(await read('src/renderer/story-compose.js'), context, { filename: 'story-compose.js' });

  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered and the script's reaction run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  /** A key pressed on the focused element (it bubbles to the dialog's listeners). */
  const key = (k, fields = {}) => dom.dispatch(dom.document.activeElement ?? dom.body, 'keydown', { key: k, ...fields });
  /** Types `text` into the story's text area (its value, then the input event the browser fires). */
  const type = (text) => { by('story-text').value = text; dom.dispatch(by('story-text'), 'input'); };
  const swatches = () => by('story-backgrounds').children;
  const posts = () => calls.filter((c) => c.channel === 'stories.post');
  return { dom, by, idle, click, key, type, swatches, posts, calls, docs, sends, document: dom.document, visible: dom.visible };
}
