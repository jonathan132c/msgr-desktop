// MSGR-23.19-DESKTOP: the My story row's profile image through the PRODUCTION renderer script src/renderer/story-media.js, run verbatim in a vm
// context over fixtures/settings/dom.mjs built from the shipped index.html (the Stories column's #stories-mine card and the #story-own-viewer
// dialog). The bridge answers stories.ownMedia as the main process does (index counts OLDEST first; includeMedia false = the count only).
// The DOM does no layout: data-own-story, the preview's content, which click opens what and focus are asserted here; the measured ring, plus
// badge and click targets of the same row, after posts through New story, are test/layout/my-story.mjs in a real window. Every wait is bounded and
// named on the bridge calls' own settlement. The compose opener (story-compose.js) is a spy registered AFTER the script: the script's click
// listener must stop it for the avatar and leave it for anywhere else on the row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createDom } from './fixtures/settings/dom.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const repo = new URL('../', import.meta.url);
const text = (body, background = 'moss', font = 'display') => ({ kind: 'text', text: body, background, font, mime: '', bytes: new Uint8Array() });
const png = { kind: 'media', text: '', background: '', font: '', mime: 'image/png', bytes: Uint8Array.of(1, 2, 3) };

async function load({ stories = [], lateBridge = false } = {}) {
  const html = await readFile(new URL('src/renderer/index.html', repo), 'utf8');
  const dom = createDom();
  dom.body.appendChild(dom.parse(html, '<section id="stories"', 'section'));
  // MSGR-23.21 R4: ONLY the own-story nodes are present. The legacy picker's nodes (#stories-photos, #story-media-compose, #story-media-file) are gone
  // from index.html, and story-media.js's early-return guard must not depend on them, or the My story preview and viewer would silently never run.
  dom.body.appendChild(dom.parse(html, '<dialog id="story-own-viewer"', 'dialog'));
  dom.body.dataset.view = 'stories';
  const by = (id) => dom.byId.get(id);
  const mine = by('stories-mine'), viewer = by('story-own-viewer');
  for (const node of dom.all(dom.body)) {
    node.replaceChildren = () => { node.textContent = ''; };
    node.closest = (selector) => { for (let at = node; at; at = at.parentNode) if (selector.startsWith('.') && at.className.split(' ').includes(selector.slice(1))) return at; return null; };
  }
  mine.querySelector = (selector) => dom.all(mine).find((node) => node.className.split(' ').includes(selector.slice(1))) ?? null;
  viewer.open = false;
  viewer.showModal = () => { viewer.open = true; };
  viewer.close = () => { if (!viewer.open) return; viewer.open = false; for (const fn of viewer.listeners.close ?? []) fn({ type: 'close' }); };
  const state = { stories, calls: [], failing: false }, inflight = new Set(), timers = [];
  const invoke = (channel, payload) => {
    state.calls.push({ channel, payload });
    const answer = (async () => {
      if (state.failing) throw new Error('bridge down');
      const none = { schemaVersion: 1, state: 'none', count: state.stories.length, revision: state.stories.length, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' };
      const story = state.stories[payload.index];
      return payload.includeMedia && story ? { ...none, ...story, state: 'ready' } : none;
    })();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const window = lateBridge ? {} : { msgr: Object.freeze({ invoke }) };
  const context = vm.createContext({ window, document: dom.document, URL, Blob, Promise, setTimeout: (fn) => { timers.push(fn); return timers.length; } });
  vm.runInContext(await readFile(new URL('src/renderer/story-media.js', repo), 'utf8'), context, { filename: 'story-media.js' });
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** One poll: the pending timer callback (or the first poll the script started at load), answered. */
  const poll = async () => { await idle('the load refresh'); for (const fn of timers.splice(0)) fn(); await idle('the row refresh'); };
  const opened = [];
  mine.addEventListener('click', () => opened.push('compose'));
  // detail is the click count: 1 for a pointer click, 0 for a keyboard (Enter / Space) or assistive-technology activation.
  const press = (node, { isTrusted = true, detail = 1 } = {}) => {
    const event = { type: 'click', target: node, isTrusted, detail, stopped: false, stopImmediatePropagation() { this.stopped = true; } };
    for (let at = node; at; at = at.parentNode) for (const fn of at.listeners.click ?? []) { if (event.stopped) return event; fn(event); }
    return event;
  };
  const named = (cls) => dom.all(mine).find((node) => node.className.split(' ').includes(cls));
  return { dom, by, mine, viewer, state, poll, idle, press, opened, window, invoke, avatar: named('story-avatar'), ring: named('story-ring-mine'), name: named('story-name'), add: named('story-own-add') };
}

test('MSGR-23.19 AC2 no unexpired story: the row is data-own-story none and the plus is in the markup at the avatar', async () => {
  const u = await load();
  assert.equal(u.mine.dataset.ownStory, 'none', 'static default, no script needed');
  assert.ok(u.add && u.avatar.contains(u.add), 'the plus badge is inside the profile image');
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'none');
  assert.equal(u.by('story-own-thumbnail').children.length, 0, 'no preview');
});

test('MSGR-23.19 AC1 an active story: the row is active and the preview is the newest story as textContent only', async () => {
  const u = await load({ stories: [text('Older', 'moss'), text('<b>Rooftop</b> at 8', 'ocean', 'mono')] });
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
  const thumbnail = u.by('story-own-thumbnail'), [tile] = thumbnail.children;
  assert.equal(tile.textContent, '<b>Rooftop</b> at 8', 'the newest (last index), shown as text, never markup');
  assert.deepEqual([tile.children.length, tile.dataset.background, tile.dataset.font], [0, 'ocean', 'mono']);
  assert.deepEqual(u.state.calls.filter((c) => c.payload.includeMedia).map((c) => c.payload.index), [1]);
  assert.equal(u.by('stories-mine').querySelector('.stories-mine-sub').textContent, '2 updates');
});

test('MSGR-23.19 AC1 a media story previews as its image', async () => {
  const u = await load({ stories: [png] });
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
  assert.equal(u.by('story-own-thumbnail').children[0].localName, 'img');
});

test('MSGR-23.19 AC2 the last story expiring, or a failed call, returns the row to none and empties the preview', async () => {
  const u = await load({ stories: [text('Only')] });
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
  u.state.stories = [];
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'none');
  assert.equal(u.by('story-own-thumbnail').children.length, 0);
  u.state.stories = [text('Back')];
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
  u.state.failing = true;
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'none', 'a failed call fails toward none');
});

test('MSGR-23.19 AC3 a click on the profile image opens the viewer on the FIRST story and Next walks forward', async () => {
  const u = await load({ stories: [text('first posted'), text('second posted', 'rose')] });
  await u.poll();
  u.press(u.avatar.children[0]);
  await u.idle('the viewer\'s first story');
  assert.equal(u.viewer.open, true);
  assert.deepEqual(u.opened, [], 'the composer is not opened');
  const stage = () => u.by('story-own-stage').children[0]?.textContent;
  assert.equal(stage(), 'first posted');
  assert.equal(u.by('story-own-previous').disabled, true);
  u.press(u.by('story-own-next'));
  await u.idle('the second story');
  assert.equal(stage(), 'second posted');
  assert.equal(u.by('story-own-next').disabled, true);
  u.press(u.by('story-own-previous'));
  await u.idle('back to the first story');
  assert.equal(stage(), 'first posted');
  u.press(u.by('story-own-close'));
  assert.equal(u.viewer.open, false);
  assert.equal(u.dom.document.activeElement, u.mine, 'focus returns to the row');
});

test('MSGR-23.19 AC4 a click outside the image opens the composer, never the viewer', async () => {
  const u = await load({ stories: [text('one')] });
  await u.poll();
  const outside = u.press(u.name);
  assert.equal(outside.stopped, false, 'falls through to the New story opener');
  assert.deepEqual(u.opened, ['compose']);
  assert.equal(u.viewer.open, false);
  u.press(u.mine);
  assert.deepEqual(u.opened, ['compose', 'compose'], 'a pointer click on the row itself (padding) also opens the composer');
  assert.equal(u.viewer.open, false);
  u.press(u.avatar, { isTrusted: false });
  u.press(u.mine, { isTrusted: false, detail: 0 });
  assert.equal(u.viewer.open, false, 'a script-made click opens nothing');
});

test('MSGR-23.19 AC3 a keyboard or assistive-technology activation of the row (detail 0) opens the viewer', async () => {
  const u = await load({ stories: [text('first posted'), text('second posted')] });
  await u.poll();
  const event = u.press(u.mine, { detail: 0 });
  await u.idle('the viewer\'s first story by keyboard');
  assert.equal(event.stopped, true, 'the New story opener is not reached');
  assert.deepEqual(u.opened, []);
  assert.equal(u.viewer.open, true);
  assert.equal(u.by('story-own-stage').children[0]?.textContent, 'first posted');
});

test('MSGR-23.19 with no story a keyboard activation still opens the composer', async () => {
  const u = await load();
  await u.poll();
  const event = u.press(u.mine, { detail: 0 });
  assert.equal(event.stopped, false);
  assert.deepEqual(u.opened, ['compose']);
  assert.equal(u.viewer.open, false);
});

test('MSGR-23.19 a preview answered none is not re-requested while the store revision stays the same', async () => {
  const u = await load({ stories: [text('unreadable')] });
  const invoke = u.window.msgr.invoke;
  u.window.msgr = Object.freeze({ invoke: (channel, payload) => payload.includeMedia
    ? (u.state.calls.push({ channel, payload }), Promise.resolve({ schemaVersion: 1, state: 'none', count: u.state.stories.length, revision: u.state.stories.length, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' }))
    : invoke(channel, payload) });
  await u.poll();
  await u.poll();
  await u.poll();
  assert.equal(u.state.calls.filter((c) => c.payload.includeMedia).length, 1, 'one preview request for revision 1');
  u.state.stories = [text('unreadable'), text('new')];
  await u.poll();
  assert.equal(u.state.calls.filter((c) => c.payload.includeMedia).length, 2, 'a moved revision asks again');
});

test('MSGR-23.19 a preview answered protected (busy or mid-read protection) is asked again on the next poll at the same revision', async () => {
  const u = await load({ stories: [text('busy')] });
  const invoke = u.window.msgr.invoke;
  let busy = true;
  u.window.msgr = Object.freeze({ invoke: (channel, payload) => payload.includeMedia && busy
    ? (u.state.calls.push({ channel, payload }), Promise.resolve({ schemaVersion: 1, state: 'protected', count: 0, revision: 0, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' }))
    : invoke(channel, payload) });
  await u.poll();
  assert.equal(u.by('story-own-thumbnail').children.length, 0, 'nothing shown while protected');
  const asked = () => u.state.calls.filter((c) => c.payload.includeMedia).length, before = asked();
  busy = false;
  await u.poll();
  assert.equal(asked(), before + 1, 'the same revision is asked again');
  assert.equal(u.by('story-own-thumbnail').children[0]?.textContent, 'busy', 'the preview appears once the read is free');
});

test('MSGR-23.19 with no story a click on the image still reaches the composer opener', async () => {
  const u = await load();
  await u.poll();
  const event = u.press(u.avatar.children[0]);
  assert.equal(event.stopped, false);
  assert.deepEqual(u.opened, ['compose']);
  assert.equal(u.viewer.open, false);
});

test('MSGR-23.19 AC1 AC2 the shipped stylesheet puts the plus at the bottom-LEFT and draws the active ring only for an active story', async () => {
  const css = await readFile(new URL('src/renderer/story-media.css', repo), 'utf8');
  const rule = (selector) => css.match(new RegExp(`^${selector.replace(/[.[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';
  const add = rule('.story-own-add');
  assert.match(add, /left:\s*var\(--own-add-offset\)/);
  assert.match(add, /bottom:\s*var\(--own-add-offset\)/);
  assert.doesNotMatch(add, /\bright:/, 'never the mobile artboard\'s bottom-right');
  assert.match(css, /--own-add-offset:\s*-4px/);
  assert.match(rule('.stories-mine[data-own-story="active"] .story-ring-mine'), /border:\s*var\(--st-ring-new\) solid var\(--color-accent\)/);
  assert.match(rule('.stories-mine[data-own-story="active"] .story-own-add'), /display:\s*none/);
  assert.doesNotMatch(css, /^\.story-ring-mine\s*\{/m, 'the dashed placeholder stays workspace.css\'s, unchanged');
});

test('MSGR-11.252 N2: the preview tile takes the story typography weight and leading the viewer tile uses', async () => {
  const css = await readFile(new URL('src/renderer/story-media.css', repo), 'utf8');
  const rule = (selector) => css.match(new RegExp(`^${selector.replace(/[.[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';
  const preview = rule('#story-own-thumbnail .story-own-tile'), stage = rule('#story-own-stage .story-own-tile');
  assert.match(preview, /font-weight:\s*var\(--sc-text-weight\)/);
  assert.match(preview, /line-height:\s*var\(--sc-text-leading\)/);
  assert.doesNotMatch(preview, /line-height:\s*1\.1\b/, 'the invented 1.1 is gone');
  assert.match(stage, /font-weight:\s*var\(--sc-text-weight\)/);
  // The sizes are declined named gaps, with their reason beside them, and are not silently re-invented.
  assert.match(css, /MSGR-11\.252-DESKTOP nit 2 \(sizes\) declined/);
  assert.match(css, /--own-tile-size:\s*0\.5rem/);
  assert.match(preview, /padding:\s*2px/);
  assert.match(stage, /min-height:\s*12rem/);
});

test('MSGR-11.252 N1 (control): the none state draws no story ring; the dashed outline is workspace.css\'s MSGR-23.4 placeholder', async () => {
  const css = await readFile(new URL('src/renderer/story-media.css', repo), 'utf8');
  const workspace = await readFile(new URL('src/renderer/workspace.css', repo), 'utf8');
  assert.doesNotMatch(css, /data-own-story="none"[^{]*\{/, 'no none-state rule: the row draws no story ring');
  assert.doesNotMatch(css, /^\.story-ring-mine\s*\{/m);
  assert.match(workspace, /^\.story-ring-mine \{ border: var\(--st-ring-mine\) dashed var\(--color-line-strong\); \}/m);
  assert.match(css, /MSGR-11\.252-DESKTOP nit 1 declined[\s\S]*\.stories-mine\[data-own-story="active"\] \.story-ring-mine \{/);
});

test('MSGR-23.21 R4: with the legacy picker gone from index.html the My story preview and viewer still run (the early-return guard needs only the own-story nodes)', async () => {
  const html = await readFile(new URL('src/renderer/index.html', repo), 'utf8');
  for (const gone of ['id="stories-photos"', 'id="story-media-compose"', 'id="story-media-file"', 'type="file"']) assert.equal(html.includes(gone), false, `${gone} is removed`);
  assert.ok(html.includes('id="story-own-viewer"'), 'the own-story viewer stays');
  const u = await load({ stories: [text('first'), png] });
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
  u.press(u.avatar);
  await u.idle('the viewer opened');
  assert.equal(u.viewer.open, true);
});

test('MSGR-23.19 window.msgr is read at each call, not captured at load', async () => {
  const u = await load({ stories: [text('late')], lateBridge: true });
  u.window.msgr = Object.freeze({ invoke: u.invoke });
  await u.poll();
  assert.equal(u.mine.dataset.ownStory, 'active');
});
