// TEST BUILD ONLY (MSGR-23.20-DESKTOP): New story through the PRODUCTION renderer script src/renderer/story-compose.js, run verbatim
// in a vm context over fixtures/settings/dom.mjs built from the shipped index.html (the #stories column with its two openers and
// the #story-compose dialog). The bridge is the production dispatcher (security.ts dispatchCapability) over the production
// stories-boundary.ts and stories-post.ts createStoryPoster, whose audience is one accepted direct chat (stories.ts
// myStoryAudience over an empty store and that chat-list row). FAKE: only the poster's lane (no libsignal, no relay): it records
// every document it is handed to seal (a copy, before the poster zeroes it) and answers each send from `answers` (default
// sent; 'retry' = a relay refusal). The DOM does no layout: presence, text, attributes and focus are asserted here; the measured
// dialog is test/layout/story-compose.mjs. Every wait is bounded and named on the bridge calls' own settlement.
// MSGR-23.22-DESKTOP: with `lists: true` the PRODUCTION story-lists.ts service (over a Map-backed store, three accepted direct chats
// "Alice Liddell" / "Erin Vale" / "fay.11", a group and Note to Self) and story-lists-boundary.ts are put behind the same bridge, and the
// poster gets its `lists` port, so a list is saved and posted through the real code; `acis` records who each seal was made for.
// `handlers` replaces the whole handler table (e.g. a controlled list boundary); modules are read through the namespace so this
// fixture loads on a pre-fix base (no story-lists module) for the retained red run.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storiesBoundary } from '../../../dist/main/stories-boundary.js';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';

const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
const listsModule = await import('../../../dist/main/story-lists.js').catch(() => ({}));
const listsBoundary = await import('../../../dist/main/story-lists-boundary.js').catch(() => ({}));
const mediaBoundary = await import('../../../dist/main/story-media-boundary.js').catch(() => ({}));
const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
/**
 * MSGR-23.21-DESKTOP: the platform canvas as far as story-compose.js paints the picked photo's thumbnail (chats-ui.mjs's stub): getContext('2d')
 * with createImageData / putImageData over ONE bitmap (`bitmap`, a copy of what was painted; null before the first paint), reset to
 * transparent by a width or height assignment as the platform does; `paints` counts putImageData calls.
 */
const canvasOf = (node) => {
  let width = 300, height = 150;
  const reset = () => { if (node.bitmap) node.bitmap.fill(0); };
  Object.defineProperty(node, 'width', { get: () => width, set: (v) => { width = Number(v); reset(); }, enumerable: true });
  Object.defineProperty(node, 'height', { get: () => height, set: (v) => { height = Number(v); reset(); }, enumerable: true });
  node.bitmap = null; node.paints = 0;
  const ctx = { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), clearRect: () => reset(),
    putImageData: (img) => { node.bitmap = Uint8ClampedArray.from(img.data); node.paints++; } };
  node.getContext = (kind) => (kind === '2d' ? ctx : null);
};
/**
 * MSGR-23.21-DESKTOP: a CONTROLLED story-media service and poster behind the PRODUCTION story-media-boundary.ts and dispatcher, for the
 * renderer's state cases. `answers` are the pick answers in order (default: a picked photo); `hold()` makes the next pick wait until the
 * returned release is called (the OS dialog still open); `posts` and `discards` record what the boundary handed on; `postAnswers` are the
 * poster's states in order (default posted). The REAL path (worker, upload, relay) is fixtures/stories/media-harness.mjs.
 */
export function controlledMedia({ answers = [], postAnswers = [] } = {}) {
  const queue = [...answers], states = [...postAnswers], picks = [], posts = [], discards = [];
  let held = null, gate = null, serial = 0;
  const service = Object.freeze({
    async pick(kind) {
      picks.push(kind);
      if (gate) { const wait = gate; gate = null; await wait; }
      const next = queue.shift() ?? { state: 'picked' };
      serial++;
      const picked = next.state === 'picked';
      const ref = picked ? (next.ref ?? String(serial).padStart(32, 'a')) : '';
      if (picked) held = { ref, kind };
      return { state: next.state, kind, ref, thumb: picked && kind === 'photo' ? ('thumb' in next ? next.thumb : { width: 2, height: 1, rgba: new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]) }) : null,
        seconds: picked && kind === 'video' ? next.seconds ?? 12 : 0 };
    },
    take: (ref) => (held && held.ref === ref ? held : null),
    remember: () => true,
    discard(ref) { discards.push(ref); const was = held && held.ref === ref; if (was) held = null; return Boolean(was); },
    reset() { held = null; },
  });
  const poster = Object.freeze({ post: async () => 'posted', postMedia: async (input) => { posts.push(structuredClone(input)); return states.shift() ?? 'posted'; } });
  const handlers = Object.freeze({ ...storiesBoundary(() => null, () => poster), ...(mediaBoundary.storyMediaBoundary?.(() => service, () => poster) ?? {}) });
  return { service, poster, handlers, picks, posts, discards, queue, get held() { return held; }, hold() { let release; gate = new Promise((resolve) => { release = resolve; }); return release; } };
}
export const peer = '11111111-1111-4111-8111-111111111111';
export const own = '00000000-0000-4000-8000-0000000000ff';
/** The accepted direct chats `lists: true` offers (name by aci) and the rows chats.ts would list around them. */
export const chatsOf = Object.freeze([{ aci: peer, title: 'Alice Liddell' }, { aci: '66666666-6666-4666-8666-666666666666', title: 'Erin Vale' },
  { aci: '77777777-7777-4777-8777-777777777777', title: 'fay.11' }]);
const mapStore = () => {
  const records = new Map();
  return { get: (ns, id) => records.get(`${ns}/${id}`), ids: (ns) => [...records.keys()].filter((k) => k.startsWith(`${ns}/`)).map((k) => k.slice(ns.length + 1)),
    put: async (ns, id, value) => { records.set(`${ns}/${id}`, value); }, records };
};

/** answers: the relay's answer kinds, one per send, in order (then 'sent'); bridge: false = no window.msgr. */
export async function loadComposeUi({ answers = [], bridge = true, lists = false, handlers: handlerTable = null } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const column = dom.parse(html, '<section id="stories"', 'section'), dialog = dom.parse(html, '<section id="story-compose"', 'section');
  for (const node of [column, dialog]) dom.body.appendChild(node);
  const docs = [], sends = [], acis = [], queue = [...answers];
  const lane = Object.freeze({
    seal: async (aci, doc) => { docs.push(Buffer.from(doc)); acis.push(aci); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async () => false,
    send: async (input) => { sends.push(input); return { kind: queue.shift() ?? 'sent' }; },
  });
  const store = lists ? mapStore() : { get: () => undefined, ids: () => [], put: async () => {} };
  const members = lists
    ? [...chatsOf.map((c, i) => ({ aci: c.aci, id: `conv-${i}`, row: { kind: 'direct', ref: String(i).repeat(32), title: c.title } })),
      { aci: null, id: 'group-1', row: { kind: 'group', ref: '8'.repeat(32), title: 'Book club' } }, { aci: null, id: 'self', row: { kind: 'noteToSelf', ref: '9'.repeat(32), title: 'Note to Self' } }]
    : [{ aci: peer, id: 'conv-peer', row: { kind: 'direct', ref: 'a'.repeat(32) } }];
  const service = lists ? listsModule.createStoryLists?.({ store: () => store, ownAci: () => own, members: () => members, now: () => 1_800_000_000_000 }) ?? null : null;
  const poster = postModule.createStoryPoster?.({ store: () => store, ownAci: () => own, now: () => 1_800_000_000_000,
    lane: () => lane, members: () => members, timer: () => () => {}, lists: () => service }) ?? null;
  const handlers = handlerTable ?? Object.freeze({ ...storiesBoundary(() => null, () => poster), ...(service ? listsBoundary.storyListsBoundary?.(() => service) ?? {} : {}) });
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
  const by = (id) => dom.byId.get(id) ?? null;
  if (by('story-media-preview')) canvasOf(by('story-media-preview'));
  const context = vm.createContext({ window, document: dom.document, URL, TextEncoder, Promise, atob });
  vm.runInContext(await read('src/renderer/story-compose.js'), context, { filename: 'story-compose.js' });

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
  /** MSGR-23.21: types into the caption field as the browser does: past its maxlength nothing more is accepted (the value is cut), then the input event. */
  const typeCaption = (text) => { const field = by('story-caption'), max = Number(field.getAttribute('maxlength') ?? Infinity); field.value = String(text).slice(0, max); dom.dispatch(field, 'input'); };
  /** MSGR-23.21: the header's tabs, the kind each selects, and the media calls so far. */
  const tabs = () => by('story-kinds').children;
  const mediaCalls = (channel) => calls.filter((c) => c.channel === channel);
  const swatches = () => by('story-backgrounds').children;
  const posts = () => calls.filter((c) => c.channel === 'stories.post');
  /** MSGR-23.22: the custom-list rows after My story, the New custom list dialog's rows and typing into its name field. */
  const listRows = () => by('story-audience-lists').children;
  const people = () => by('story-list-people').children;
  const typeName = (text) => { by('story-list-name').value = text; dom.dispatch(by('story-list-name'), 'input'); };
  return { dom, by, idle, click, key, type, swatches, posts, calls, docs, sends, acis, document: dom.document, visible: dom.visible, service, store, members, listRows, people, typeName,
    typeCaption, tabs, mediaCalls };
}
