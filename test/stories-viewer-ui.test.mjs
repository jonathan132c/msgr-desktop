// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer through the shipped markup and the verbatim ui.js + settings-nav.js +
// stories.js + stories-viewer.js over the PRODUCTION dispatcher, stories-boundary.ts, stories-viewer-boundary.ts and stories.ts
// (fixtures/stories/stories-ui.mjs `viewer`). The renderer's timers run only on its controlled clock (elapse(): the 5 s advance
// and the list poll, each once due); keys and clicks are trusted unless a test says otherwise. Element presence, text and
// attributes are asserted here; the geometry (400 x 700 stage, 48 / 44 / 40 / 34 px controls, 28 px gap) is pinned below as the
// shipped theme file's named reference values and measured in the window by `npm run layout`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { mediaEdge, mp4, photoStory, playerEdge, tampered, videoStory } from './fixtures/stories/photo.mjs';
import { storyLifetimeMs } from '../dist/main/stories.js';
// Loaded dynamically, so this suite still loads on a pre-fix base (no player module) for the retained red run.
const { pauseScript, playScript } = await import('../dist/main/story-player.js').catch(() => ({}));

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const hour = 3_600_000, NOW = 1_800_000_000_000;
const aci = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [mara, ines] = [1, 5].map(aci), tenants = '77777777-7777-4777-8777-777777777777';
const titles = { direct: new Map([[mara, 'Mara Okafor'], [ines, 'Ines Vidal']]), groups: new Map([[tenants, 'Tenants Union']]) };
const TOMATOES = 'First tomatoes of the year. Bring a bag Saturday.';
const text = ({ authorAci, timestamp, body, groupId = null, viewed = false, link = null, caption = null, background = '#3E6B14', font = 'display' }) => ({ authorAci, timestamp,
  groupId, text: { body, background, font }, attachment: null, caption, link, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed });
/** The ticket's seed: Mara Okafor's three text stories with the second current (the first viewed), then Tenants Union. */
const seed = () => [text({ authorAci: mara, timestamp: NOW - 5 * hour, body: 'Seedlings are in.', viewed: true }),
  text({ authorAci: mara, timestamp: NOW - 2 * hour, body: TOMATOES, caption: 'Community garden, plot 14' }),
  text({ authorAci: mara, timestamp: NOW - hour, body: 'Rally at noon.', link: 'https://example.org/rally', background: '#1F5F8B', font: 'mono' }),
  text({ authorAci: ines, groupId: tenants, timestamp: NOW - 4 * hour, body: 'General meeting Thursday.' })];

async function opened({ stories = seed(), viewer = {} } = {}) {
  const ui = await loadStoriesUi({ seed: stories, titles, now: NOW, viewer });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened, the first New row playing');
  return ui;
}
const stage = (ui) => ({ name: ui.by('sv-name').textContent, meta: ui.by('sv-meta').textContent, text: ui.by('sv-text').hidden ? null : ui.by('sv-text').textContent,
  bars: ui.by('sv-bars').children.map((b) => (b.children.length ? 'current' : b.className.includes('watched') ? 'watched' : 'upcoming')) });
const listRow = (ui, name) => [...ui.rows('stories-new'), ...ui.rows('stories-viewed')].find((b) => b.children[1].children[0].textContent === name);
const current = (ui) => [...ui.rows('stories-new'), ...ui.rows('stories-viewed')].filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.children[1].children[0].textContent);

test('MSGR-23.13 AC1: Mara Okafor, "2 h ago · 2 of 3", the text and three bars; 5 s later "3 of 3"; ← shows "2 of 3"', async () => {
  const ui = await opened();
  assert.equal(ui.visible(ui.by('sv-viewer')), true);
  assert.deepEqual(stage(ui), { name: 'Mara Okafor', meta: '2 h ago · 2 of 3', text: TOMATOES, bars: ['watched', 'current', 'upcoming'] });
  assert.equal(ui.by('sv-bars').children.length, 3, 'exactly one bar per story');
  assert.equal(ui.by('sv-bars').children[1].children[0].className, 'ds-run', 'the current bar fills (ds-fill)');
  await ui.elapse(4999, 'just before 5 s');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3', 'not before the 5 s');
  await ui.elapse(1, 'the 5 s expiry');
  assert.deepEqual(stage(ui), { name: 'Mara Okafor', meta: '1 h ago · 3 of 3', text: 'Rally at noon.', bars: ['watched', 'watched', 'current'] });
  ui.key('ArrowLeft'); await ui.idle('back');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3');
  assert.equal(ui.by('sv-text').textContent, TOMATOES);
});

test('MSGR-23.13 AC5: Space stops the progress until Space again (explicit stop, not the timer\'s expiry)', async () => {
  const ui = await opened();
  ui.key(' '); await ui.idle('paused');
  assert.equal(ui.by('sv-stage').dataset.paused, 'true'); assert.equal(ui.by('sv-pause').getAttribute('aria-pressed'), 'true');
  await ui.elapse(20_000, 'paused for 20 s');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3', 'nothing advances while paused');
  ui.key(' '); await ui.idle('resumed');
  assert.equal(ui.by('sv-stage').dataset.paused, 'false');
  await ui.elapse(5000, 'the rest of the 5 s');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3');
  // The Pause button is the same control.
  ui.click(ui.by('sv-pause')); await ui.idle('Pause clicked');
  await ui.elapse(10_000, 'paused by the button');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3');
});

test('MSGR-23.13 AC5: with prefers-reduced-motion: reduce nothing advances over 10 s, and .ds-run resolves to animation: none, scaleX(.5)', async () => {
  const ui = await opened({ viewer: { reducedMotion: true } });
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3');
  await ui.elapse(10_000, '10 s with reduced motion');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3');
  ui.key('ArrowRight'); await ui.idle('still navigable');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3');
  const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.ds-run \{ animation: none; transform: scaleX\(\.5\); \} \}/);
  assert.match(css, /@keyframes ds-fill \{ from \{ transform: scaleX\(0\); \} to \{ transform: scaleX\(1\); \} \}/);
  assert.match(css, /\.ds-run \{[^}]*transform-origin: left; animation: ds-fill var\(--sv-fill\) linear forwards; \}/);
  assert.match(css, /--sv-fill: 5s;/);
  assert.match(css, /\.sv-stage\[data-paused="true"\] \.ds-run \{ animation-play-state: paused; \}/);
});

test('MSGR-23.13 AC2: → after Mara\'s last story shows Tenants Union and the list selection moves there (through the New -> Viewed reorder); Esc shows Chats', async () => {
  const ui = await opened();
  assert.deepEqual(current(ui), ['Mara Okafor']);
  ui.key('ArrowRight'); await ui.idle('3 of 3');
  ui.key('ArrowRight'); await ui.idle('next row');
  assert.deepEqual(stage(ui), { name: 'Tenants Union', meta: '4 h ago · 1 of 1', text: 'General meeting Thursday.', bars: ['current'] });
  assert.deepEqual(current(ui), ['Tenants Union'], 'the list selection follows, only that row');
  assert.equal(ui.by('stories-main').dataset.ref, listRow(ui, 'Tenants Union').dataset.ref);
  // Every Mara story was shown (viewed locally): the next poll moves her row to Viewed; the selection and the order stay.
  await ui.elapse(1000, 'the list poll');
  assert.equal(listRow(ui, 'Mara Okafor').parentNode, ui.by('stories-viewed'), 'Mara moved to Viewed');
  assert.deepEqual(current(ui), ['Tenants Union'], 'the selection survives the reorder');
  ui.key('ArrowLeft'); await ui.idle('back to Mara');
  assert.deepEqual([stage(ui).name, stage(ui).meta], ['Mara Okafor', '1 h ago · 3 of 3'], 'the frozen order, not the reordered list');
  assert.deepEqual(current(ui), ['Mara Okafor']);
  ui.key('Escape'); await ui.idle('Esc');
  assert.equal(ui.body.dataset.view, 'workspace', 'the Chats view');
  assert.equal(ui.by('rail-chats').getAttribute('aria-current'), 'page');
  assert.equal(ui.visible(ui.by('stories')), false);
});

test('MSGR-23.13 AC3: → on the last story of the last row shows the list with nothing selected', async () => {
  const ui = await opened();
  for (let i = 0; i < 2; i++) { ui.key('ArrowRight'); await ui.idle(`→ ${i}`); }
  assert.equal(stage(ui).name, 'Tenants Union');
  ui.key('ArrowRight'); await ui.idle('past the last row');
  assert.equal(ui.visible(ui.by('sv-viewer')), false, 'the viewer closed');
  assert.equal(ui.body.dataset.view, 'stories', 'the list shows');
  assert.equal(ui.visible(ui.by('stories-new')), true);
  assert.deepEqual(current(ui), [], 'nothing selected');
  assert.equal(ui.by('stories-main').dataset.ref, '');
  await ui.elapse(3000, 'later polls');
  assert.deepEqual(current(ui), [], 'no refresh selects a row again');
});

test('MSGR-23.13 AC3: a click in the stage\'s left third goes back, in its right two thirds forward; the 48 px buttons are ← and →', async () => {
  const ui = await opened();
  const at = (x) => 100 + x; // the stage's box starts at x = 100 and is 400 px wide (fixtures/stories/stories-ui.mjs)
  ui.click(ui.by('sv-stage'), { clientX: at(133) }); await ui.idle('left third');
  assert.equal(stage(ui).meta, '5 h ago · 1 of 3');
  ui.click(ui.by('sv-stage'), { clientX: at(134) }); await ui.idle('right two thirds');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3');
  ui.click(ui.by('sv-stage'), { clientX: at(399) }); await ui.idle('right edge');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3');
  ui.click(ui.by('sv-prev')); await ui.idle('Previous story');
  assert.equal(stage(ui).meta, '2 h ago · 2 of 3');
  ui.click(ui.by('sv-next')); await ui.idle('Next story');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3');
  ui.click(ui.by('sv-next'), { untrusted: true }); ui.click(ui.by('sv-stage'), { clientX: at(300), untrusted: true }); ui.key('ArrowRight', { untrusted: true });
  await ui.idle('script-made input');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3', 'untrusted clicks and keys move nothing');
  ui.click(ui.by('sv-mute'), { clientX: at(300) }); await ui.idle('a header control');
  assert.equal(stage(ui).meta, '1 h ago · 3 of 3', 'a click on a control never navigates');
});

test('MSGR-23.13 AC4 (renderer): every story shown is asked marked viewed once; nothing else is asked', async () => {
  const ui = await opened();
  ui.key('ArrowRight'); await ui.idle('3 of 3');
  const views = ui.calls.filter((c) => c.channel === 'stories.view').map((c) => c.payload.index);
  assert.deepEqual(views, [1, 2]);
  assert.equal(ui.stories.stored().filter((s) => s.viewed).length, 3, 'stored as viewed (the first was already)');
  assert.deepEqual([...new Set(ui.calls.map((c) => c.channel))].sort(), ['stories.list', 'stories.open', 'stories.status', 'stories.story', 'stories.view']);
});

test('MSGR-23.13 AC6: a photo whose digest does not match shows "Couldn\'t load this story", paints nothing, and 5 s later the next story shows', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Plot 14' });
  const edge = mediaEdge({ serve: () => tampered(p.sealed) });
  const ui = await opened({ stories: [p.story, text({ authorAci: mara, timestamp: NOW - 30 * 60_000, body: 'After the photo.' })], viewer: { media: edge.ports } });
  try {
    assert.equal(stage(ui).meta, '1 h ago · 1 of 2');
    assert.equal(ui.visible(ui.by('sv-error')), true);
    assert.equal(ui.by('sv-error').textContent, "Couldn't load this story");
    assert.equal(ui.visible(ui.by('sv-picture')), false);
    assert.equal(ui.painted.filter(Boolean).length, 0, 'no pixels painted');
    assert.equal(edge.worker.requests.length, 0);
    await ui.elapse(5000, 'the failure moves on');
    assert.deepEqual([stage(ui).meta, stage(ui).text], ['30 min ago · 2 of 2', 'After the photo.']);
    assert.equal(ui.visible(ui.by('sv-error')), false);
  } finally { edge.stop(); }
});

test('MSGR-23.13 AC8: a photo is painted as RGBA fit to the stage with its caption; its accessible name is "Photo" plus the caption', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Plot 14', width: 40, height: 10 });
  const edge = mediaEdge({ serve: () => p.sealed });
  const ui = await opened({ stories: [p.story], viewer: { media: edge.ports } });
  try {
    const image = ui.painted.filter(Boolean).at(-1);
    assert.deepEqual([image.width, image.height, image.data.length], [40, 10, 40 * 10 * 4]);
    assert.deepEqual([ui.by('sv-picture').width, ui.by('sv-picture').height, ui.visible(ui.by('sv-picture'))], [40, 10, true]);
    assert.equal(ui.by('sv-stage').dataset.kind, 'photo');
    assert.equal(ui.by('sv-caption').textContent, 'Plot 14'); assert.equal(ui.visible(ui.by('sv-caption')), true);
    assert.equal(ui.by('sv-stage').getAttribute('aria-label'), 'Photo, Plot 14');
    const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\.sv-picture \{ position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; \}/, 'fit to the stage');
    assert.match(css, /--sv-caption-size: 0\.875rem;/); assert.match(css, /--sv-caption-opacity: \.7;/);
    assert.match(css, /\.sv-caption \{[^}]*font-size: var\(--sv-caption-size\); opacity: var\(--sv-caption-opacity\); \}/);
  } finally { edge.stop(); }
});

test('MSGR-23.13 AC8: a video is decoded only in the isolated player: its frames are painted as RGBA, its bar fills over ITS duration, M toggles its audio, Space pauses it', async () => {
  const v0 = videoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Harvest', plain: mp4({ durationMs: 7250 }) });
  const edge = mediaEdge({ serve: () => v0.sealed }), p = playerEdge();
  const ui = await opened({ stories: [v0.story, text({ authorAci: mara, timestamp: NOW - 30 * 60_000, body: 'After the video.' })], viewer: { media: edge.ports, player: p.player } });
  try {
    const [win] = p.windows, asks = () => ui.calls.filter((c) => c.channel === 'stories.media');
    assert.equal(stage(ui).meta, '1 h ago · 1 of 2');
    assert.equal(ui.by('sv-stage').dataset.kind, 'video');
    assert.equal(ui.by('sv-video'), null, 'no media element in the page: nothing decodes a video here');
    assert.equal(ui.by('sv-stage').getAttribute('aria-label'), 'Video, Harvest');
    assert.equal(ui.by('sv-caption').textContent, 'Harvest'); assert.equal(ui.visible(ui.by('sv-error')), false);
    assert.equal(ui.by('sv-bars').children[0].children[0].style.getPropertyValue('--sv-fill'), '7250ms', 'the bar fills over the video\'s duration');
    assert.deepEqual([win.loads.length, win.destroyed], [1, false], 'playing in the isolated player');
    // A frame the player painted is the next ask's answer, painted on the stage's canvas as RGBA.
    win.paint(2, 1, [10, 20, 30, 255, 40, 50, 60, 255]);
    await ui.elapse(42, 'one frame ask');
    const image = ui.painted.filter(Boolean).at(-1);
    assert.deepEqual([image.width, image.height, [...image.data]], [2, 1, [30, 20, 10, 255, 60, 50, 40, 255]]);
    assert.equal(ui.visible(ui.by('sv-picture')), true);
    // M toggles the audio (keys and the button alike), applied with the next ask; untrusted input changes nothing.
    ui.key('m'); await ui.idle('M');
    assert.deepEqual([ui.by('sv-mute').getAttribute('aria-pressed'), ui.by('sv-mute').getAttribute('title')], ['true', 'Unmute (M)']);
    await ui.elapse(42, 'the next ask');
    assert.deepEqual([asks().at(-1).payload.muted, win.muted], [true, [false, true]]);
    ui.key('M', { untrusted: true }); ui.click(ui.by('sv-mute'), { untrusted: true }); await ui.idle('script-made M');
    assert.equal(ui.by('sv-mute').getAttribute('aria-pressed'), 'true');
    ui.click(ui.by('sv-mute')); await ui.idle('Mute clicked');
    await ui.elapse(42, 'the next ask');
    assert.deepEqual([ui.by('sv-mute').getAttribute('aria-pressed'), ui.by('sv-mute').getAttribute('title'), win.muted], ['false', 'Mute (M)', [false, true, false]]);
    // Space pauses the player and the bar (explicit stop), and the duration still decides once resumed.
    ui.key(' '); await ui.idle('paused');
    assert.deepEqual([ui.by('sv-stage').dataset.paused, ui.by('sv-pause').getAttribute('title')], ['true', 'Play (Space)']);
    await ui.elapse(42, 'the next ask');
    assert.equal(win.scripts.at(-1), pauseScript);
    await ui.elapse(20_000, 'paused 20 s');
    assert.equal(stage(ui).meta, '1 h ago · 1 of 2');
    ui.key(' '); await ui.idle('resumed');
    await ui.elapse(42, 'the next ask');
    assert.equal(win.scripts.at(-1), playScript);
    // 7250 ms in all: 126 ms ran before the pause and 42 since.
    await ui.elapse(5000, 'a text story\'s 5 s');
    assert.equal(stage(ui).meta, '1 h ago · 1 of 2', 'a video does not move on after 5 s');
    await ui.elapse(2081, 'just before 7.25 s');
    assert.equal(stage(ui).meta, '1 h ago · 1 of 2');
    await ui.elapse(1, 'the video\'s duration');
    assert.deepEqual([stage(ui).meta, stage(ui).text], ['30 min ago · 2 of 2', 'After the video.']);
    assert.deepEqual([win.destroyed, p.player.playing(), ui.visible(ui.by('sv-picture'))], [true, null, false], 'the player is stopped and the picture cleared');
    const asked = asks().length;
    await ui.elapse(1000, 'a text story shows');
    assert.equal(asks().length, asked, 'no more frames are asked');
    // On a text story M changes nothing.
    ui.key('m'); await ui.idle('M on text');
    assert.equal(ui.by('sv-mute').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(edge.worker.requests.map((r) => r.purpose), ['video']);
  } finally { edge.stop(); }
});

test('MSGR-23.13 AC8: a video the isolated player cannot decode shows "Couldn\'t load this story" and moves on after 5 s', async () => {
  const v0 = videoStory({ authorAci: mara, timestamp: NOW - hour });
  const edge = mediaEdge({ serve: () => v0.sealed }), p = playerEdge();
  const ui = await opened({ stories: [v0.story, text({ authorAci: mara, timestamp: NOW - 30 * 60_000, body: 'After the video.' })], viewer: { media: edge.ports, player: p.player } });
  try {
    p.windows[0].emit('page-title-updated', {}, 'error');
    await ui.elapse(42, 'the next ask');
    assert.deepEqual([ui.visible(ui.by('sv-error')), ui.visible(ui.by('sv-picture')), p.windows[0].destroyed], [true, false, true]);
    await ui.elapse(5000, 'the failure moves on');
    assert.equal(stage(ui).text, 'After the video.');
  } finally { edge.stop(); }
});

test('MSGR-23.13: a story that is no longer there clears the previous header and shows one fresh bar for the failure\'s 5 s', async () => {
  const ui = await opened();
  assert.deepEqual([stage(ui).name, stage(ui).bars], ['Mara Okafor', ['watched', 'current', 'upcoming']]);
  ui.clock.now = NOW + storyLifetimeMs; // every Mara story has expired since the viewer opened
  ui.key('ArrowRight'); await ui.idle('a story that expired');
  assert.deepEqual({ ...stage(ui), avatar: ui.by('sv-avatar').textContent }, { name: '', meta: '', text: null, bars: ['current'], avatar: '' });
  assert.equal(ui.visible(ui.by('sv-error')), true);
  assert.equal(ui.by('sv-stage').getAttribute('aria-label'), 'Story');
});

test('MSGR-23.13: Pause and Mute keep their names while their glyph and tooltip follow the pressed state', async () => {
  const html = await read('src/renderer/index.html');
  for (const id of ['sv-pause', 'sv-mute']) {
    const button = html.match(new RegExp(`<button id="${id}"[\\s\\S]*?</button>`))[0];
    assert.equal([...button.matchAll(/class="icon[^"]* sv-glyph-off"/g)].length, 1, `${id}: one unpressed glyph`);
    assert.equal([...button.matchAll(/class="icon[^"]* sv-glyph-on"/g)].length, 1, `${id}: one pressed glyph`);
  }
  const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.sv-control\[aria-pressed="true"\] \.sv-glyph-off, \.sv-control\[aria-pressed="false"\] \.sv-glyph-on \{ display: none; \}/);
  const ui = await opened();
  ui.click(ui.by('sv-pause')); await ui.idle('Pause');
  assert.deepEqual([ui.by('sv-pause').getAttribute('aria-label'), ui.by('sv-pause').getAttribute('aria-pressed'), ui.by('sv-pause').getAttribute('title')], ['Pause', 'true', 'Play (Space)']);
  ui.click(ui.by('sv-pause')); await ui.idle('Pause again');
  assert.deepEqual([ui.by('sv-pause').getAttribute('aria-pressed'), ui.by('sv-pause').getAttribute('title')], ['false', 'Pause (Space)']);
});

test('MSGR-23.13 AC8: a text story renders in its font with its background; M changes nothing for text; the link chip opens the stored link', async () => {
  const ui = await opened();
  assert.deepEqual([ui.by('sv-stage').dataset.font, ui.by('sv-stage').dataset.background], ['display', '3E6B14']);
  ui.key('ArrowRight'); await ui.idle('3 of 3');
  assert.deepEqual([ui.by('sv-stage').dataset.font, ui.by('sv-stage').dataset.background], ['mono', '1F5F8B']);
  const before = JSON.stringify([stage(ui), ui.by('sv-mute').getAttribute('aria-pressed'), ui.by('sv-stage').dataset.paused]);
  ui.key('m'); ui.key('M'); ui.click(ui.by('sv-mute')); await ui.idle('M on a text story');
  assert.equal(JSON.stringify([stage(ui), ui.by('sv-mute').getAttribute('aria-pressed'), ui.by('sv-stage').dataset.paused]), before, 'M changes nothing');
  await ui.elapse(5000, 'still advancing');
  assert.equal(ui.visible(ui.by('sv-viewer')), true);
  ui.key('ArrowLeft'); await ui.idle('back to the link story');
  assert.equal(ui.by('sv-link').textContent, 'example.org'); assert.equal(ui.by('sv-link').getAttribute('aria-label'), 'Open link example.org');
  ui.click(ui.by('sv-link'), { untrusted: true }); await ui.idle('script click');
  assert.deepEqual(ui.opened, []);
  ui.click(ui.by('sv-link')); await ui.idle('link chip');
  assert.deepEqual(ui.opened, ['https://example.org/rally'], 'the STORED link, through the main process opener');
  assert.equal(JSON.stringify(ui.calls).includes('example.org/rally'), false, 'no URL crossed from the renderer');
  const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const pin of [/\.sv-stage\[data-font="display"\] \.sv-text \{ font-family: var\(--font-display\); font-weight: 700; \}/,
    /\.sv-stage\[data-font="body"\] \.sv-text \{ font-family: var\(--font-body\); font-weight: 600; \}/, /\.sv-stage\[data-font="mono"\] \.sv-text \{ font-family: var\(--font-mono\); font-weight: 500; \}/,
    /--sv-story-size: 2\.125rem;/, /--sv-story-leading: 1\.12;/, /--sv-story-tracking: -0\.4px;/, /\.sv-stage\[data-background="1F5F8B"\] \{ background: var\(--sv-bg-1f5f8b\); \}/]) assert.match(css, pin);
});

test('MSGR-23.13 AC7: the hint row, the labelled controls and "Go to chat" opening that person\'s conversation', async () => {
  const chatRef = 'c'.repeat(32);
  const ui = await opened({ viewer: { chatOf: (a) => (a === mara ? chatRef : null), chatRows: [{ ref: 'd'.repeat(32), title: 'Dad' }, { ref: chatRef, title: 'Mara Okafor' }] } });
  // The fake DOM keeps an element's own text apart from its children's: each chip is [its kbd keys, its words].
  const chip = (s) => { const keys = s.children.map((k) => k.textContent); return [keys, s.textContent.replace(keys.join(' '), '').trim()]; };
  assert.deepEqual(ui.by('sv-hints').children.map(chip), [[['←', '→'], 'previous / next'], [['Space'], 'pause'], [['M'], 'mute'], [['Esc'], 'close']]);
  assert.match(await read('src/renderer/index.html'),
    /<div id="sv-hints" class="sv-hints"><span><kbd>←<\/kbd> <kbd>→<\/kbd> previous \/ next<\/span><span><kbd>Space<\/kbd> pause<\/span><span><kbd>M<\/kbd> mute<\/span><span><kbd>Esc<\/kbd> close<\/span><\/div>/);
  assert.equal(ui.by('sv-hints').textContent.includes('reply'), false, 'no "R reply" chip: no unwired key is advertised');
  for (const [id, label] of [['sv-prev', 'Previous story'], ['sv-next', 'Next story'], ['sv-close', 'Close stories'], ['sv-pause', 'Pause'], ['sv-mute', 'Mute'], ['sv-more', 'More options']]) {
    assert.equal(ui.by(id).getAttribute('aria-label'), label, id); assert.equal(ui.by(id).localName, 'button', id);
  }
  assert.equal(ui.by('sv-avatar').textContent, 'MO'); assert.equal(ui.by('sv-avatar').getAttribute('aria-hidden'), 'true');
  ui.click(ui.by('sv-more'), { untrusted: true }); await ui.idle('script click on More');
  assert.equal(ui.by('sv-menu').hidden, true);
  ui.click(ui.by('sv-more')); await ui.idle('More options');
  assert.equal(ui.visible(ui.by('sv-menu')), true); assert.equal(ui.by('sv-more').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.by('sv-go-chat').textContent, 'Go to chat'); assert.equal(ui.document.activeElement, ui.by('sv-go-chat'));
  ui.click(ui.by('sv-go-chat')); await ui.idle('Go to chat');
  assert.equal(ui.body.dataset.view, 'workspace');
  const mine = ui.by('chat-rows').children.find((r) => r.dataset.ref === chatRef);
  assert.equal(mine.getAttribute('aria-selected'), 'true', 'that conversation is open');
  assert.equal(ui.by('conversation-name').textContent, 'Mara Okafor');
  assert.equal(ui.by('chat-rows').children[0].getAttribute('aria-selected'), 'false');
  assert.equal(JSON.stringify(ui.calls).includes(mara), false, 'no aci crossed');
});

test('MSGR-23.13 AC7: the 44 px Close stories button returns to Chats', async () => {
  const ui = await opened();
  ui.click(ui.by('sv-close'), { untrusted: true }); await ui.idle('script click');
  assert.equal(ui.body.dataset.view, 'stories');
  ui.click(ui.by('sv-close')); await ui.idle('Close stories');
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(ui.by('stories-main').dataset.ref, '');
});

test('MSGR-23.13 AC7: the theme file pins the artboard\'s stage, buttons, gaps, avatar, header controls, bars and hint row', async () => {
  const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const pin of [/--sv-stage-width: 400px;/, /--sv-stage-height: 700px;/, /--sv-stage-radius: 24px;/, /--sv-stage-shadow: 0 24px 60px rgba\(0, 0, 0, \.35\);/,
    /--sv-gap: 28px;/, /--sv-nav: 48px;/, /--sv-nav-radius: 24px;/, /--sv-close: 44px;/, /--sv-close-radius: 15px;/, /--sv-avatar: 34px;/, /--sv-avatar-radius: 12px;/,
    /--sv-control: 40px;/, /--sv-bar: 3px;/, /--sv-bar-gap: 4px;/, /--sv-bar-inset: 12px;/, /--sv-bar-watched: rgba\(255, 255, 255, \.95\);/, /--sv-bar-upcoming: rgba\(255, 255, 255, \.3\);/,
    /--sv-name-size: 0\.875rem;/, /--sv-meta-size: 0\.75rem;/, /--sv-meta-opacity: \.75;/, /--sv-hint-size: 0\.8125rem;/,
    /\.sv-stage \{ width: var\(--sv-stage-width\); height: var\(--sv-stage-height\); border-radius: var\(--sv-stage-radius\);/, /\.sv-row \{ display: flex; align-items: center; gap: var\(--sv-gap\); \}/,
    /\.sv-nav \{ width: var\(--sv-nav\); height: var\(--sv-nav\);[^}]*border-radius: var\(--sv-nav-radius\); background: var\(--color-surface\);[^}]*border: var\(--sv-line\) solid var\(--color-line\);/,
    /\.sv-close \{ position: absolute; top: var\(--sv-close-inset\); right: var\(--sv-close-inset\); width: var\(--sv-close\); height: var\(--sv-close\);[^}]*border-radius: var\(--sv-close-radius\);/,
    /\.sv-avatar \{ width: var\(--sv-avatar\); height: var\(--sv-avatar\); border-radius: var\(--sv-avatar-radius\);/, /\.sv-control \{ width: var\(--sv-control\); height: var\(--sv-control\);/,
    /\.sv-bar \{ flex: 1 1 0; height: var\(--sv-bar\); border-radius: var\(--sv-bar-radius\); background: var\(--sv-bar-upcoming\);/,
    /\.sv-hints \{ display: flex; gap: var\(--sv-hint-gap\); font-size: var\(--sv-hint-size\); color: var\(--color-muted\); \}/,
    /\.stories-stage\.sv-main \{[^}]*position: relative; \}/]) assert.match(css, pin);
  // Every var() is a tokens.css name, the shared focus ring or a --sv- value of this file; type is in rem, never px.
  const tokens = await read('src/renderer/tokens.css'), workspace = await read('src/renderer/workspace.css');
  const own = new Set([...css.matchAll(/^\s+(--sv-[a-z0-9-]+):/gm)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `) || workspace.includes(`${name}: `), name);
  assert.doesNotMatch(css, /font-size: \d+px/);
  const html = await read('src/renderer/index.html');
  assert.match(html, /<link rel="stylesheet" href="\.\/stories-viewer\.css">/);
  assert.match(html, /<script src="\.\/stories-viewer\.js" defer><\/script>/);
});

test('MSGR-23.13 AC9: the stage is named by the story text, the bars are aria-hidden, every control is a Tab-reachable button with a focus ring', async () => {
  const ui = await opened();
  assert.equal(ui.by('sv-stage').getAttribute('aria-label'), TOMATOES);
  assert.equal(ui.by('sv-bars').getAttribute('aria-hidden'), 'true');
  for (const id of ['sv-prev', 'sv-next', 'sv-close', 'sv-pause', 'sv-mute', 'sv-more', 'sv-link', 'sv-go-chat']) {
    const b = ui.by(id);
    assert.equal(b.localName, 'button', id); assert.equal(b.disabled, false, id); assert.equal(b.hasAttribute('tabindex'), false, `${id} keeps its natural Tab stop`);
  }
  const css = (await read('src/renderer/stories-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.sv-nav:focus-visible, \.sv-close:focus-visible, \.sv-menu-item:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--color-accent\);/);
  assert.match(css, /\.sv-control:focus-visible, \.sv-link:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--sv-chrome\);/);
});

test('MSGR-23.13: a trusted list row click opens that row; stories-viewer.js holds no other authority', async () => {
  const ui = await opened();
  ui.click(listRow(ui, 'Tenants Union'), { untrusted: true }); await ui.idle('script click on a row');
  assert.equal(stage(ui).name, 'Mara Okafor');
  ui.click(listRow(ui, 'Tenants Union')); await ui.idle('row click');
  assert.deepEqual([stage(ui).name, stage(ui).meta], ['Tenants Union', '4 h ago · 1 of 1']);
  assert.deepEqual(current(ui), ['Tenants Union']);
  const source = await read('src/renderer/stories-viewer.js');
  // The one CSSOM write is a video bar's --sv-fill (its duration); every other presentation value is the theme file's.
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|import\(|setAttribute\('style'|\.style\.(?!setProperty\('--sv-fill', )/);
  assert.equal([...source.matchAll(/\.style\./g)].length, 1);
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([a-zA-Z.]+)'/g)].map((m) => m[1]))].sort(),
    ['stories.chat', 'stories.media', 'stories.open', 'stories.openLink', 'stories.story', 'stories.view']);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
