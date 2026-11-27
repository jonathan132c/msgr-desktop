// TEST BUILD ONLY (MSGR-23.13-DESKTOP): the story viewer through the PRODUCTION renderer scripts, run verbatim in a vm context
// over fixtures/settings/dom.mjs (the model of fixtures/stories/stories-ui.mjs): the shipped index.html's rail, #stories column
// (list + the viewer's main area) and settings page, and the shipped src/renderer/ui.js, settings-nav.js, stories.js and
// stories-viewer.js. The bridge is the production dispatcher (security.ts dispatchCapability) over the production
// stories-boundary.ts, stories-viewer-boundary.ts and attachments-boundary.ts (its protection-only thumbnail form), composed over
// the production stories.ts (fixtures/stories/state.mjs: an in-memory store holding the sealed record's exact format),
// stories-viewer.ts and story-media.ts.
// FAKES (named): the object store behind the attachment routes (objects: url -> sealed bytes, a fetch of an unknown url fails
// as transport), the isolated media worker's view() (a PNG signature decodes to a 2 x 2 RGBA; the plaintext it was handed is
// recorded), the isolated story video host's Chromium parts (fixtures/stories/video-host.mjs: the SHIPPED story-video.js over
// the production story-video.ts channel, only <video> / canvas / Blob faked; `video` options, `videos` the hosts made), the
// window media protection (protection.allowed), the OS opener (opened), the chat list's members (one direct
// row per seeded author, one group row), prefers-reduced-motion (reducedMotion), the canvas 2D context (painted / cleared), the
// stage's measured box (left 100, width 400: the thirds are measured against it) and ONE controlled clock driving the main
// process (including the viewer's video idle stop and the host's request deadline), performance.now() and every renderer timer
// (advance(ms) runs each due timer in time order, then waits for idle).
// `substitute(channel, payload)` may answer a bridge call instead of the dispatcher (no test uses it for a production channel).
// Every bridge call and answer is recorded; every wait is bounded and named.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { encodeFileValue, keyBytes, nonceBytes, sealChunked } from '../../../dist/main/attachments-codec.js';
import { attachmentsBoundary } from '../../../dist/main/attachments-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storyLifetimeMs } from '../../../dist/main/stories.js';
import { storiesBoundary } from '../../../dist/main/stories-boundary.js';
import { createStoriesViewer } from '../../../dist/main/stories-viewer.js';
import { storiesViewerBoundary } from '../../../dist/main/stories-viewer-boundary.js';
import { createStoryMedia } from '../../../dist/main/story-media.js';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';
import { storyState } from './state.mjs';
import { videoHosts } from './video-host.mjs';

const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
export const hour = 3_600_000, minute = 60_000, now0 = 1_800_000_000_000;
export const ids = Object.freeze({ mara: '6d617261-0000-4000-8000-000000000001', organizer: '6d617261-0000-4000-8000-000000000002',
  jonas: '6d617261-0000-4000-8000-000000000003', union: 'tenants-union' });
export const chatRefs = Object.freeze({ mara: 'c'.repeat(31) + '1', union: 'c'.repeat(31) + '2', jonas: 'c'.repeat(31) + '3' });
export const titles = Object.freeze({ direct: new Map([[ids.mara, 'Mara Okafor'], [ids.jonas, 'Jonas Reyes']]), groups: new Map([[ids.union, 'Tenants Union']]) });
export const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const photoCanary = 'quartz-photo-plaintext-canary';
export const videoCanary = 'basalt-video-plaintext-canary';
/** An ISO base-media file's start (a 24-byte ftyp box) and a canary: what a decrypted story video looks like to the signature check. */
export const videoPlain = () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from(videoCanary)]);

/** One stored story as stories.ts writes it (received when posted, expiring 24 h after). */
export const story = ({ authorAci, timestamp, groupId = null, text = null, attachment = null, caption = null, link = null, viewed = false }) =>
  ({ authorAci, timestamp, groupId, text, attachment, caption, link, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed });
export const textOf = (body, font = 'display', background = '#3E6B14') => ({ body, background, font });
/** Mara Okafor's three text stories, 2 h old, the FIRST already viewed (so the second is current); Tenants Union's group story. */
export const maraSeed = (now = now0) => [
  story({ authorAci: ids.mara, timestamp: now - 2 * hour - 2 * minute, text: textOf('Morning at the plot.'), viewed: true }),
  story({ authorAci: ids.mara, timestamp: now - 2 * hour - minute, text: textOf('First tomatoes of the year. Bring a bag Saturday.'), caption: 'Community garden, plot 14' }),
  story({ authorAci: ids.mara, timestamp: now - 2 * hour, text: textOf('Seedlings for anyone who wants them.', 'mono', '#1F5F8B'), link: 'https://example.org/seedlings' }),
];
export const unionSeed = (now = now0) => [story({ authorAci: ids.organizer, timestamp: now - 4 * hour, groupId: ids.union, text: textOf('Meeting moved to Thursday.', 'body', '#B4532A') })];
/**
 * A sealed attachment pointer as a story carries it, its ciphertext put in `objects` under its signed URL; `tamper` flips one
 * ciphertext byte (the digest then no longer matches), `contentType` / `duration` describe a video.
 */
export function sealedPointer(objects, { plain = Buffer.concat([pngSignature, Buffer.from(photoCanary)]), tamper = false, contentType = 'image/png', duration = null, stored = true } = {}) {
  const key = randomBytes(keyBytes), nonce = randomBytes(nonceBytes), sealed = sealChunked(key, nonce, plain), attachmentId = randomUUID();
  const digest = createHash('sha256').update(sealed).digest();
  if (stored) { const copy = Buffer.from(sealed); if (tamper) copy[copy.length - 1] ^= 0x01; objects.set(`https://objects.test/${attachmentId}`, copy); }
  return encodeFileValue({ attachmentId, contentType, digest, key, nonce, size: plain.length, viewOnce: false, fileName: null, width: null, height: null, duration });
}

/** objects: the object store sealedPointer() filled for the seed (a fresh one by default). */
export async function loadViewerUi({ seed = [], now = now0, reducedMotion = false, substitute, members, objects = new Map(), video = {} } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), column = dom.parse(html, '<section id="stories"', 'section'), main = dom.parse(html, '<main class="link-page">', 'main');
  const live = dom.parse(html, '<p id="stories-live"', 'p');
  // ui.js needs the workspace's own controls; its conversation header shows the chat a row opens (Go to chat).
  const workspace = dom.element('div', { id: 'workspace' });
  for (const id of ['chat-rows', 'conversation-back', 'details-toggle', 'details-close', 'conversation-avatar', 'conversation-name', 'conversation-verified',
    'conversation-timer-line', 'conversation-timer', 'conversation-call', 'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count',
    'composer-field', 'details-title']) workspace.appendChild(dom.element('div', { id }));
  for (const node of [rail, workspace, column, live, main]) dom.body.appendChild(node);
  dom.body.dataset.view = 'link';
  // The chat list's rows as chats.js renders them (role=option, data-ref, data-title); closest() as the DOM's, for ui.js.
  const chatRow = (ref, title, kind) => {
    const row = dom.element('div', { role: 'option', 'data-ref': ref, 'data-title': title, 'data-kind': kind });
    row.closest = (selector) => { for (let at = row; at; at = at.parentNode) if (selector === '[role="option"]' && at.attrs.role === 'option') return at; return null; };
    dom.byId.get('chat-rows').appendChild(row);
    return row;
  };
  chatRow(chatRefs.mara, 'Mara Okafor', 'direct'); chatRow(chatRefs.union, 'Tenants Union', 'group');

  const { clock, store, stories, failPut } = storyState({ seed, now, titles });
  // ONE clock for the main process, performance.now() and every renderer timer.
  const timers = new Set();
  let seq = 0;
  const setTimeoutFake = (fn, ms = 0) => { const t = { at: clock.now + Math.max(0, Number(ms) || 0), fn, seq: seq++ }; timers.add(t); return t; };
  const clearTimeoutFake = (t) => { timers.delete(t); };
  const mainTimer = (fn, ms) => { const t = setTimeoutFake(fn, ms); return () => clearTimeoutFake(t); };
  const decoded = [], opened = [], protection = { allowed: true, revealAllowed: () => protection.allowed };
  const videos = videoHosts({ videoWidth: 4, videoHeight: 6, ...video, timer: mainTimer });
  const media = createStoryMedia({ auth: () => ({ username: 'device', password: 'secret' }), routes: { downloadUrl: async (_auth, id) => `https://objects.test/${id}` },
    transfer: { get: async (url, limit) => { const b = objects.get(url); if (!b || b.length > limit) throw new Error('transport'); return Buffer.from(b); } },
    media: { view: async (plain) => {
      decoded.push(Buffer.from(plain));
      return plain.subarray(0, 8).equals(pngSignature) ? { ok: true, view: { width: 2, height: 2, rgba: new Uint8Array(16).fill(200) } } : { ok: false, reason: 'not-image' };
    } }, video: videos.create });
  const roster = members ?? [{ row: { ref: chatRefs.mara, kind: 'direct', title: 'Mara Okafor' }, aci: ids.mara, groupId: null },
    { row: { ref: chatRefs.union, kind: 'group', title: 'Tenants Union' }, aci: null, groupId: ids.union }];
  const viewer = createStoriesViewer({ stories: () => stories, members: () => roster, now: () => clock.now, media, timer: mainTimer });
  const handlers = Object.freeze({ ...storiesBoundary(() => stories),
    ...storiesViewerBoundary(() => viewer, () => protection, async (url) => { opened.push(url); }, () => clock.now),
    ...attachmentsBoundary(() => { throw new Error('unused'); }, () => protection) });
  const calls = [], answers = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => {
      const stand = substitute ? await substitute(channel, payload) : undefined;
      const a = stand !== undefined ? stand : await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) });
      answers.push({ channel, answer: structuredClone(a) });
      return structuredClone(a);
    })();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const motion = { reduced: reducedMotion };
  const window = { matchMedia: (q) => ({ get matches() { return q.includes('prefers-reduced-motion') ? motion.reduced : false; }, addEventListener: () => {} }) };
  window.msgr = Object.freeze({ invoke });
  // The document's own listeners (keydown / keyup / visibilitychange), reached by key() and hide().
  const docListeners = {}, addDoc = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { (docListeners[type] ??= []).push(fn); addDoc(type, fn); };
  const by = (id) => dom.byId.get(id) ?? null;
  const ctx = { painted: [], cleared: 0, createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(img) { ctx.painted.push({ width: img.width, height: img.height, sum: img.data.reduce((a, b) => a + b, 0) }); }, clearRect() { ctx.cleared++; } };
  by('story-canvas').getContext = () => ctx;
  const box = { left: 100, top: 50, width: 400, height: 700 };
  by('story-stage').getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height });
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake,
    Promise, performance: { now: () => clock.now }, atob });
  for (const script of ['ui.js', 'settings-nav.js', 'stories.js', 'stories-viewer.js']) vm.runInContext(await read(`src/renderer/${script}`), context, { filename: script });

  /** Every bridge call answered, every observer delivered and the scripts' reactions run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** Moves the ONE clock by `ms`, running every renderer timer due on the way in time order (each followed by idle). */
  const advance = async (ms, name = `clock +${ms} ms`) => {
    const end = clock.now + ms;
    for (;;) {
      const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      timers.delete(due); clock.now = Math.max(clock.now, due.at); due.fn();
      await idle(name);
    }
    clock.now = end;
    await idle(name);
  };
  const bubble = (node, event) => { for (let at = node; at; at = at.parentNode) for (const fn of at.listeners[event.type] ?? []) fn(event); return event; };
  const make = (type, target, init) => ({ type, target, isTrusted: init.untrusted !== true, defaultPrevented: init.prevented === true, isComposing: init.composing === true,
    repeat: false, altKey: false, ctrlKey: false, metaKey: false, ...init.fields, preventDefault() { this.defaultPrevented = true; } });
  /** A keydown (then keyup) at the focused node, or `target`; trusted unless `untrusted`. */
  const key = async (k, init = {}) => {
    const target = init.target ?? dom.document.activeElement ?? dom.body;
    for (const type of ['keydown', 'keyup']) {
      const event = make(type, target, { ...init, fields: { key: k } });
      bubble(target, event);
      for (const fn of docListeners[type] ?? []) fn(event);
    }
    await idle(`key ${k}`);
  };
  const click = async (node, { untrusted = false } = {}) => { dom.dispatch(node, 'click', { isTrusted: !untrusted }); await idle('click'); };
  /** A trusted click on the stage at `x` px from its measured left edge. */
  const clickStage = async (x, target = by('story-stage')) => { bubble(target, make('click', target, { fields: { clientX: box.left + x } })); await idle(`stage click at ${x}`); };
  const hide = async (hidden = true) => { dom.document.hidden = hidden; for (const fn of docListeners.visibilitychange ?? []) fn({ type: 'visibilitychange' }); await idle('visibility'); };
  /** Linked (the Conversations region shows) and the rail's Stories entry opened. */
  const enter = async () => { by('sync').hidden = false; await idle('linked'); dom.dispatch(by('rail-stories'), 'click', { isTrusted: true }); await idle('stories entered'); };
  const rows = () => [...by('stories-new').children, ...by('stories-viewed').children];
  const current = () => rows().filter((n) => n.getAttribute('aria-current') === 'true').map((n) => n.getAttribute('aria-label'));
  const shown = () => ({ name: by('story-name').textContent, sub: by('story-sub').textContent, text: by('story-text').textContent,
    bars: by('story-bars').children.map((b) => b.dataset.state), state: by('story-viewer').dataset.state });
  return { dom, by, idle, advance, key, click, clickStage, hide, enter, rows, current, shown, calls, answers, stories, store, clock, objects, decoded, opened, videos: videos.hosts,
    protection, motion, ctx, box, failPut, timers, body: dom.body, document: dom.document, visible: dom.visible };
}
