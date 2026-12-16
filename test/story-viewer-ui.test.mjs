// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer through the shipped markup and the verbatim ui.js + settings-nav.js
// + stories.js + story-viewer.js over the PRODUCTION dispatcher, stories-boundary.ts, stories-viewer-boundary.ts, stories-viewer.ts
// and stories.ts (fixtures/stories/stories-ui.mjs, its `viewer` option). The renderer's timers keep their delays on a virtual
// renderer clock that elapse(ms) advances, so "5 s later" is a timer expiring, distinct from Space's explicit stop. FAKES: the
// story store and clock (fixtures/stories/state.mjs), the chat list's members, the photo download, the media worker, the window
// media protection and the OS opener (fixtures/stories/viewer.mjs's recorded kinds). The measured geometry (400 x 700 stage, 28 px
// flanks, 48 / 44 / 40 / 34 px controls, 3 px bars, caption 14 px .7, focus ring) is `npm run layout`'s (test/layout/stories-viewer.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { sealedPhoto, stored } from './fixtures/stories/viewer.mjs';
import { storiesNamespace, storyRecordId } from '../dist/main/stories.js';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';

const hour = 3_600_000, NOW = 1_800_000_000_000;
const mara = '00000000-0000-4000-8000-000000000001', ines = '00000000-0000-4000-8000-000000000005', tenants = '77777777-7777-4777-8777-777777777777';
const titles = { direct: new Map([[mara, 'Mara Okafor'], [ines, 'Ines Vidal']]), groups: new Map([[tenants, 'Tenants Union']]) };
const maraChat = 'c'.repeat(32);
const tomatoes = 'First tomatoes of the year. Bring a bag Saturday.';
/** AC1: Mara's three text stories, the first already viewed (so the second is current); Tenants Union's two group stories. */
const seed = [
  stored({ authorAci: mara, timestamp: NOW - 3 * hour, body: 'quartz-one', viewed: true }),
  stored({ authorAci: mara, timestamp: NOW - 2 * hour, body: tomatoes }),
  stored({ authorAci: mara, timestamp: NOW - hour, body: 'quartz-three', font: 'mono', background: '#A8325E' }),
  stored({ authorAci: ines, groupId: tenants, timestamp: NOW - 5 * hour, body: 'Meeting moved to Thursday.' }),
  stored({ authorAci: ines, groupId: tenants, timestamp: NOW - 4 * hour, body: 'Bring chairs.' }),
];

async function viewing({ stories = seed, reduced = false, sealed = null } = {}) {
  const opened = [], views = [];
  // The conversation header ui.js writes when a chat row opens ("Go to chat").
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const ui = await loadStoriesUi({ seed: stories, titles, now: NOW, reduced, workspaceIds, viewer: ({ stories: service, clock }) => storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [{ row: { ref: maraChat, kind: 'direct' }, aci: mara, groupId: null }],
    download: async () => { if (!sealed) throw new Error('controlled transport failure'); return Buffer.from(sealed); },
    // The isolated worker is not in this harness: a reached worker is recorded and answers a controlled crash (`failed`).
    media: { view: async (bytes) => { views.push(bytes.length); throw new Error('controlled worker crash'); } }, allowed: () => true,
    open: async (url) => { opened.push(url); }, monotonic: () => 0 }))) }); // ONE viewer (its per-launch ref key), as main.ts composes it
  // The Chats view's one row for Mara's conversation ("Go to chat"), as chats.js renders a row (ui.js reads closest()).
  const row = ui.dom.element('button', { role: 'option', 'aria-selected': 'false', 'data-ref': maraChat, 'data-title': 'Mara Okafor' });
  row.closest = () => row; ui.by('chat-rows').appendChild(row);
  // The stage's CSSOM style (its painted background) and measured box (the real one is 400 px wide; the layout probe measures it).
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  return { ui, opened, views, chatRow: row };
}
const subtitle = (ui) => ui.by('story-subtitle').textContent;
const current = (ui) => [...ui.rows('stories-new'), ...ui.rows('stories-viewed')].filter((b) => b.getAttribute('aria-current') === 'true')
  .map((b) => b.children[1].children[0].textContent);

test('MSGR-23.13 AC1: Mara\'s second story shows her name, "2 h ago · 2 of 3", its text and three bars; 5 s later "3 of 3"; ← shows "2 of 3"', async () => {
  const { ui } = await viewing();
  assert.equal(ui.by('story-viewer').dataset.state, 'showing');
  assert.equal(ui.by('story-name').textContent, 'Mara Okafor');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  assert.equal(ui.by('story-body').textContent, tomatoes);
  assert.deepEqual(ui.by('story-bars').children.map((b) => b.dataset.state), ['seen', 'current', 'upcoming'], 'three bars: watched, current, upcoming');
  await ui.elapse(4999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'the bar has not run out yet');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 3 of 3', 'the 5 s timer expiring moved on');
  await ui.key('ArrowLeft');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  assert.equal(ui.by('story-live').textContent, 'Mara Okafor, 2 of 3', 'the polite live region names the person and position');
});

test('MSGR-23.13 AC2: → after Mara\'s last story shows Tenants Union\'s first and the list selection follows; Esc shows Chats', async () => {
  const { ui } = await viewing();
  assert.deepEqual(current(ui), ['Mara Okafor']);
  await ui.key('ArrowRight');
  assert.equal(subtitle(ui), '1 h ago · 3 of 3');
  await ui.elapse(1000, 'list poll after every Mara story was viewed');
  assert.deepEqual(ui.rows('stories-viewed').map((b) => b.children[1].children[0].textContent), ['Mara Okafor'], 'viewing moved Mara New -> Viewed');
  assert.deepEqual(current(ui), ['Mara Okafor'], 'the selection survived the re-render that moved the row between sections');
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-name').textContent, 'Tenants Union');
  assert.equal(subtitle(ui), '5 h ago · 1 of 2');
  assert.equal(ui.by('story-body').textContent, 'Meeting moved to Thursday.');
  assert.deepEqual(current(ui), ['Tenants Union'], 'the list selection moved to Tenants Union');
  await ui.key('Escape');
  assert.equal(ui.body.dataset.view, 'workspace', 'Esc shows the Chats view');
  assert.equal(ui.by('story-viewer').dataset.state, 'empty');
});

test('MSGR-23.13 AC3: → on the last story of the last row shows the list with nothing selected; stage thirds and the buttons navigate', async () => {
  const { ui } = await viewing();
  // Click zones, measured against the stage's width / 3 (133.33 px of 400): left third back, right two thirds forward.
  await ui.fire(ui.by('story-stage'), 'click', { clientX: 100 + 134 });
  assert.equal(subtitle(ui), '1 h ago · 3 of 3', 'just right of the left third goes forward');
  await ui.fire(ui.by('story-stage'), 'click', { clientX: 100 + 133 });
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'inside the left third goes back');
  await ui.fire(ui.by('story-stage'), 'click', { clientX: 100 + 134, isTrusted: false });
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'a script-made click changes nothing');
  // Previous story / Next story behave as ← / →.
  ui.click(ui.by('story-next')); await ui.idle('Next story');
  assert.equal(subtitle(ui), '1 h ago · 3 of 3');
  ui.click(ui.by('story-prev')); await ui.idle('Previous story');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  ui.click(ui.by('story-next'), { untrusted: true }); await ui.idle('untrusted Next');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'an untrusted button click changes nothing');
  await ui.key('ArrowRight', { untrusted: true });
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'an untrusted key changes nothing');
  for (const expected of ['1 h ago · 3 of 3', '5 h ago · 1 of 2', '4 h ago · 2 of 2']) { await ui.key('ArrowRight'); assert.equal(subtitle(ui), expected); }
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-viewer').dataset.state, 'empty', 'after the last row the viewer empties');
  assert.equal(ui.body.dataset.view, 'stories', 'the list is shown');
  assert.deepEqual(current(ui), [], 'nothing is selected');
  await ui.elapse(1000, 'a list poll after the end');
  assert.deepEqual(current(ui), [], 'a re-render does not select the first New row again');
});

test('MSGR-23.13 AC4 signal: showing a story marks it viewed in the stored record through the production dispatcher', async () => {
  const { ui } = await viewing();
  const record = () => ui.store.get(storiesNamespace, storyRecordId(mara, NOW - 2 * hour));
  assert.equal(record().viewed, true, 'shown = marked viewed (stories.markViewed sent by the viewer, applied by stories.ts)');
  assert.equal(ui.store.get(storiesNamespace, storyRecordId(mara, NOW - hour)).viewed, false, 'a story not yet shown is not marked');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.markViewed').length, 1);
  await ui.key('ArrowLeft');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.markViewed').length, 1, 'an already viewed story is not marked again');
});

test('MSGR-23.13 AC5: Space stops progress until Space again; reduced motion advances nothing over 10 s and stops .ds-run at half', async () => {
  const { ui } = await viewing();
  await ui.elapse(2000);
  await ui.key(' ');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.by('story-bars').dataset.paused, 'true', 'the running bar pauses');
  await ui.elapse(10_000);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'an explicit stop: nothing advanced over 10 s');
  await ui.key(' ');
  await ui.elapse(2999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'resumed with the 3 s that were left');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 3 of 3');
  const reduced = (await viewing({ reduced: true })).ui;
  await reduced.elapse(10_000);
  assert.equal(subtitle(reduced), '2 h ago · 2 of 3', 'prefers-reduced-motion: no auto-advance');
  await reduced.key('ArrowRight');
  assert.equal(subtitle(reduced), '1 h ago · 3 of 3', 'navigation still works');
  const css = await readFile(new URL('../src/renderer/story-viewer.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.ds-run \{ animation: none; transform: scaleX\(\.5\); \} \}/);
  assert.match(css, /\.ds-run \{ transform-origin: left; animation: ds-fill var\(--dsv-run\) linear forwards; \}/);
});

test('MSGR-23.13 AC5 regression: Space / arrows typed into the New story dialog over a playing story stay the field\'s', async () => {
  const { ui } = await viewing();
  // story-compose.js opens #story-compose over the Stories view without changing body[data-view]; the story keeps playing behind it.
  const compose = ui.dom.element('section', { id: 'story-compose' });
  const field = ui.dom.element('textarea', { id: 'story-text' }), audience = ui.dom.element('button', { id: 'story-audience-mine', role: 'radio' });
  compose.appendChild(field); compose.appendChild(audience); ui.body.appendChild(compose);
  for (const [k, target] of [[' ', field], ['ArrowRight', field], ['ArrowLeft', field], ['m', field], ['ArrowRight', audience]]) {
    const event = await ui.key(k, { target });
    assert.equal(event.defaultPrevented, false, `${JSON.stringify(k)} reaches the ${target.tagName.toLowerCase()}`);
  }
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'false', 'a typed Space did not pause the story');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'typed arrows moved no story behind the dialog');
  assert.equal(ui.store.get(storiesNamespace, storyRecordId(mara, NOW - hour)).viewed, false, 'no unseen story was marked viewed');
  compose.hidden = true;
  const field2 = ui.dom.element('input', { id: 'quartz-field' }); ui.body.appendChild(field2);
  assert.equal((await ui.key(' ', { target: field2 })).defaultPrevented, false, 'a text field outside the dialog keeps Space too');
  await ui.key(' ');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true', 'with the dialog closed, Space on the page pauses again');
});

test('MSGR-23.13 AC6: a photo whose digest does not match shows "Couldn\'t load this story", no picture, and the next story 5 s later', async () => {
  const photo = sealedPhoto({ digestOf: Buffer.from('another file') });
  const { ui, views } = await viewing({ sealed: photo.sealed, stories: [
    stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: photo.pointer, caption: 'quartz-caption' }),
    stored({ authorAci: mara, timestamp: NOW - hour, body: 'after the photo' })] });
  assert.equal(ui.by('story-viewer').dataset.state, 'failed');
  assert.equal(ui.visible(ui.by('story-failure')), true);
  assert.equal(ui.by('story-failure').textContent, "Couldn't load this story");
  assert.equal(ui.visible(ui.by('story-picture')), false, 'no picture is shown');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.media').length, 1);
  assert.deepEqual(views, [], 'the digest was checked before decryption: no plaintext reached the media worker');
  await ui.elapse(4999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2');
  await ui.elapse(1);
  assert.equal(ui.by('story-body').textContent, 'after the photo', '5 s later the next story shows');
  assert.equal(ui.visible(ui.by('story-failure')), false);
});

test('MSGR-23.13 AC7: Close stories returns to Chats; the hint row has no R reply chip; "Go to chat" opens that person\'s conversation', async () => {
  const { ui, chatRow } = await viewing();
  // Each chip's kbd keys, then its words (the DOM fake's textContent puts a node's own text first; the layout probe reads the real order).
  const hint = (n) => { const keys = n.children.map((k) => k.textContent).join(' '); return `${keys} ${n.textContent.slice(0, -keys.length).trim()}`; };
  assert.deepEqual(ui.by('story-hints').children.map(hint), ['← → previous / next', 'Space pause', 'M mute', 'Esc close']);
  assert.deepEqual(ui.by('story-hints').children.map((n) => n.children.map((k) => k.tagName)), [['KBD', 'KBD'], ['KBD'], ['KBD'], ['KBD']]);
  assert.equal(/reply/i.test(ui.by('stories').textContent), false, 'no reply chip or reply row (the reply/react piece adds them)');
  for (const [id, name] of [['story-prev', 'Previous story'], ['story-next', 'Next story'], ['story-close', 'Close stories'], ['story-pause', 'Pause'], ['story-mute', 'Mute'], ['story-more', 'More options']]) {
    assert.equal(ui.by(id).getAttribute('aria-label'), name);
  }
  ui.click(ui.by('story-more')); await ui.idle('More options');
  assert.equal(ui.visible(ui.by('story-menu')), true);
  assert.equal(ui.by('story-more').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.document.activeElement, ui.by('story-go-chat'));
  ui.click(ui.by('story-go-chat')); await ui.idle('Go to chat');
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(chatRow.getAttribute('aria-selected'), 'true', 'that person\'s chat row is open');
  assert.equal(ui.by('workspace').dataset.selected, 'true');
  const again = (await viewing()).ui;
  again.click(again.by('story-close')); await again.idle('Close stories');
  assert.equal(again.body.dataset.view, 'workspace');
});

test('MSGR-23.13 AC8: a video bar runs over its duration and M toggles its sound state; for text M changes nothing; font, background and the link chip', async () => {
  const video = sealedPhoto({ contentType: 'video/mp4', duration: 12_000 });
  const { ui, opened } = await viewing({ stories: [
    stored({ authorAci: mara, timestamp: NOW - 3 * hour, body: 'mono body', font: 'mono', background: '#A8325E', link: 'https://example.org/rally' }),
    stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: video.pointer, caption: 'Clip' })] });
  assert.deepEqual([ui.by('story-stage').style.backgroundColor, ui.by('story-view-text').dataset.font], ['#A8325E', 'mono'], 'its own background and font');
  await ui.key('m');
  assert.equal(ui.by('story-viewer').dataset.muted, undefined, 'M on a text story changes nothing');
  assert.equal(ui.by('story-mute').getAttribute('aria-pressed'), 'false');
  assert.equal(ui.visible(ui.by('story-view-link')), true);
  ui.click(ui.by('story-view-link')); await ui.idle('link chip');
  assert.deepEqual(opened, ['https://example.org/rally'], 'the stored link opened through the main-process opener');
  assert.equal(JSON.stringify(ui.calls).includes('example.org'), false, 'the URL never crossed into the renderer');
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-viewer').dataset.kind, 'video');
  assert.equal(ui.by('story-stage').style.backgroundColor, '', 'a video falls back to the theme\'s stage');
  assert.equal(ui.by('story-bars').children[1].children[0].dataset.duration, '12000', 'the bar runs over the video\'s duration');
  await ui.key('M');
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], ['true', 'true']);
  await ui.key('m');
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], [undefined, 'false']);
  await ui.elapse(11_999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 2');
  await ui.elapse(1);
  assert.equal(ui.by('story-viewer').dataset.state, 'empty', '12 s later (its duration) the last story ended');
});

test('MSGR-23.13 AC9: the stage is named by the story text or "Photo"/"Video" plus caption; bars are aria-hidden; every control is a button', async () => {
  const video = sealedPhoto({ contentType: 'video/mp4', duration: 8000 }), photo = sealedPhoto();
  const { ui } = await viewing({ sealed: photo.sealed, stories: [
    stored({ authorAci: mara, timestamp: NOW - 3 * hour, body: tomatoes }),
    stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: photo.pointer, caption: 'Market' }),
    stored({ authorAci: mara, timestamp: NOW - hour, attachment: video.pointer, caption: 'Clip' })] });
  const stage = ui.by('story-stage');
  assert.equal(stage.getAttribute('aria-label'), tomatoes);
  assert.equal(ui.by('story-bars').getAttribute('aria-hidden'), 'true');
  await ui.key('ArrowRight');
  assert.equal(stage.getAttribute('aria-label'), 'Photo, Market');
  await ui.key('ArrowRight');
  assert.equal(stage.getAttribute('aria-label'), 'Video, Clip');
  for (const id of ['story-prev', 'story-pause', 'story-mute', 'story-more', 'story-go-chat', 'story-view-link', 'story-next', 'story-close']) {
    assert.equal(ui.by(id).tagName, 'BUTTON', id); assert.equal(ui.by(id).getAttribute('tabindex'), null, `${id} stays in Tab order`);
  }
});

test('MSGR-23.13 AC6 regression: a story that left its row while viewed shows "Couldn\'t load this story" once, then moves on 5 s later', async () => {
  const { ui } = await viewing();
  assert.equal(subtitle(ui), '2 h ago · 2 of 3');
  // Mara's third story leaves the row (expired / deleted) while her second is on screen; the viewer still counts three.
  await ui.store.put(storiesNamespace, storyRecordId(mara, NOW - hour), null);
  await ui.elapse(5000);
  assert.equal(ui.by('story-viewer').dataset.state, 'failed', 'the missing index fails');
  const missing = () => ui.calls.filter((c) => c.channel === 'stories.view' && c.payload.index === 2).length;
  assert.equal(missing(), 1);
  await ui.elapse(5000);
  assert.equal(missing(), 1, 'the failed index is not asked again');
  assert.notEqual(ui.by('story-viewer').dataset.state, 'failed', '5 s later the viewer has moved on');
});
