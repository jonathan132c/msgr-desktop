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
import { sealedPhoto, sealedVideo, stored } from './fixtures/stories/viewer.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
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

// `view`: the isolated worker's answer (absent = a controlled crash); `reveal`: the window media protection (media-protection.ts
// revealAllowed()), read by the viewer's media path and by the protection-only attachments.thumbnail form (messageRef '').
async function viewing({ stories = seed, reduced = false, sealed = null, view = null, reveal = () => true, host = fakeVideoHost() } = {}) {
  const opened = [], views = [];
  // The conversation header ui.js writes when a chat row opens ("Go to chat").
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const ui = await loadStoriesUi({ seed: stories, titles, now: NOW, reduced, workspaceIds, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [{ row: { ref: maraChat, kind: 'direct' }, aci: mara, groupId: null }], video: host.video,
    download: async () => { if (!sealed) throw new Error('controlled transport failure'); return Buffer.from(sealed); },
    // The isolated worker is not in this harness: a reached worker is recorded and answers `view` or a controlled crash (`failed`).
    media: { view: async (bytes) => { views.push(bytes.length); if (!view) throw new Error('controlled worker crash'); return view(); } }, allowed: () => reveal(),
    open: async (url) => { opened.push(url); }, monotonic: () => 0 }))), // ONE viewer (its per-launch ref key), as main.ts composes it
  // attachments-boundary.ts's protection-only form (messageRef ''), over the same protection fake: protected / none, no pixels.
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: reveal() ? 'none' : 'protected', width: 0, height: 0, rgba: '' }) }) });
  // The Chats view's one row for Mara's conversation ("Go to chat"), as chats.js renders a row (ui.js reads closest()).
  const row = ui.dom.element('button', { role: 'option', 'aria-selected': 'false', 'data-ref': maraChat, 'data-title': 'Mara Okafor' });
  row.closest = () => row; ui.by('chat-rows').appendChild(row);
  // The stage's CSSOM style (its painted background) and measured box (the real one is 400 px wide; the layout probe measures it).
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  // The photo canvas's 2D context (the DOM fake has none): every paint and wipe is recorded.
  const painted = [], wiped = [];
  ui.by('story-picture').getContext = () => ({ putImageData: (img) => painted.push([...img.data]), clearRect: (...box) => wiped.push(box) });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  return { ui, opened, views, chatRow: row, painted, wiped, host };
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

test('MSGR-23.13 round 3 R1: Space pauses even while a button has focus (after a mouse click), never activating that button', async () => {
  const { ui } = await viewing();
  // Chromium focuses a clicked button, so Space then arrives targeted at it: Next story, Pause itself, or a story list row.
  const row = ui.dom.element('button', { id: 'quartz-story-row' }); ui.body.appendChild(row);
  let presses = 0;
  for (const target of [ui.by('story-next'), ui.by('story-pause'), row]) {
    const before = ui.by('story-pause').getAttribute('aria-pressed');
    const event = await ui.key(' ', { target });
    assert.equal(event.defaultPrevented, true, `Space on #${target.id} is the viewer's pause, not the button's own activation`);
    assert.notEqual(ui.by('story-pause').getAttribute('aria-pressed'), before, `Space on #${target.id} toggled pause once`);
    presses += 1;
  }
  assert.equal(presses, 3);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'Space on a focused Next story moved no story');
  ui.by('story-menu').hidden = false;
  const before = ui.by('story-pause').getAttribute('aria-pressed');
  assert.equal((await ui.key(' ', { target: ui.by('story-go-chat') })).defaultPrevented, false, 'an open menu item keeps Space as its activation');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), before);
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
  // MSGR-23.7-DESKTOP added the "R reply" chip between M mute and Esc close (test/story-reply-ui.test.mjs pins the reply row itself).
  assert.deepEqual(ui.by('story-hints').children.map(hint), ['← → previous / next', 'Space pause', 'M mute', 'R reply', 'Esc close']);
  assert.deepEqual(ui.by('story-hints').children.map((n) => n.children.map((k) => k.tagName)), [['KBD', 'KBD'], ['KBD'], ['KBD'], ['KBD'], ['KBD']]);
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

// MSGR-23.25 SUPERSEDES this pin's old named gap on purpose (it is not deleted): a video used to run its bar over the POINTER's duration
// with no picture or sound; it now plays in main's private host and its bar runs over the DECODED duration (the host answers 9000 for a
// pointer that says 12 000). The playback behaviour itself is test/story-video-ui.test.mjs.
test('MSGR-23.13 AC8: a video bar runs over its decoded duration and M toggles its sound state; for text M changes nothing; font, background and the link chip', async () => {
  const video = sealedVideo({ duration: 12_000 });
  const { ui, opened } = await viewing({ sealed: video.sealed, stories: [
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
  assert.equal(ui.by('story-bars').children[1].children[0].dataset.duration, '9000', 'the bar runs over the video\'s DECODED duration, not the pointer\'s 12 000');
  await ui.key('M');
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], ['true', 'true']);
  await ui.key('m');
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], [undefined, 'false']);
  await ui.elapse(8_999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 2');
  await ui.elapse(1);
  assert.equal(ui.by('story-viewer').dataset.state, 'empty', '9 s later (its decoded duration) the last story ended');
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

// ---- MSGR-23.13 round 2 (review round 1): the four important threads and the failure-state nit. ----
const failedOn = async () => {
  const { ui } = await viewing();
  // Mara's third story leaves the row while her second is on screen: index 2 then answers found: false ("not found").
  await ui.store.put(storiesNamespace, storyRecordId(mara, NOW - hour), null);
  await ui.elapse(5000);
  assert.equal(ui.by('story-viewer').dataset.state, 'failed');
  return ui;
};

test('MSGR-23.13 round 2 R4: a pause during a "not found" failure resumes its 5 s on Space again, and the stage keeps none of the previous story', async () => {
  const ui = await failedOn();
  // Nit: the failure line is drawn alone, not over the previous story's text, bars, colour, kind and accessible name.
  assert.deepEqual([ui.by('story-body').textContent, ui.by('story-caption').textContent, subtitle(ui)], ['', '', '']);
  assert.equal(ui.by('story-bars').children.length, 0, 'no bar of the previous story keeps running');
  assert.equal(ui.by('story-stage').style.backgroundColor, '', 'the previous text story\'s colour is gone');
  assert.equal(ui.by('story-viewer').dataset.kind, undefined);
  assert.equal(ui.by('story-stage').getAttribute('aria-label'), '');
  await ui.elapse(2000);
  await ui.key(' ');
  await ui.elapse(10_000);
  assert.equal(ui.by('story-viewer').dataset.state, 'failed', 'paused: nothing moves');
  await ui.key(' ');
  await ui.elapse(2999);
  assert.equal(ui.by('story-viewer').dataset.state, 'failed', 'resumed with the 3 s that were left');
  await ui.elapse(1);
  assert.equal(ui.by('story-name').textContent, 'Tenants Union', 'the failure moved on once its 5 s ran out');
});

test('MSGR-23.13 round 2 R4: hiding the page during a "not found" failure resumes its 5 s when the page shows again', async () => {
  const ui = await failedOn();
  await ui.elapse(1000);
  await ui.visibility(true);
  await ui.elapse(10_000);
  assert.equal(ui.by('story-viewer').dataset.state, 'failed', 'hidden: nothing moves');
  await ui.visibility(false);
  await ui.elapse(4000);
  assert.equal(ui.by('story-name').textContent, 'Tenants Union', 'shown again: the 4 s that were left ran out and it moved on');
});

test('MSGR-23.13 round 2 R1: a painted photo is wiped on hide, on protection (lock / unlink) while visible, and painted again only from a fresh ready answer', async () => {
  const photo = sealedPhoto();
  let reveal = true;
  const { ui, painted, wiped } = await viewing({ sealed: photo.sealed, reveal: () => reveal, view: () => ({ ok: true, view: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } }),
    stories: [stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: photo.pointer }), stored({ authorAci: mara, timestamp: NOW - hour, body: 'after the photo' })] });
  const picture = ui.by('story-picture'), media = () => ui.calls.filter((c) => c.channel === 'stories.media').length;
  const guards = () => ui.calls.filter((c) => c.channel === 'attachments.thumbnail').map((c) => c.payload.messageRef);
  const wipedNow = () => picture.hidden === true && picture.width === 0 && picture.height === 0;
  assert.deepEqual([picture.hidden, picture.width, painted.length], [false, 1, 1], 'the ready photo is painted');
  // The page is hidden: the pixels go at once (the canvas's backing store too), and nothing is asked while hidden.
  await ui.visibility(true);
  assert.equal(wipedNow(), true, 'hidden: canvas wiped and hidden');
  assert.ok(wiped.length >= 1, 'the canvas was cleared');
  await ui.visibility(false);
  assert.equal(media(), 2, 'shown again: the photo is asked afresh');
  assert.deepEqual([picture.hidden, painted.length], [false, 2], 'and painted only from that fresh ready answer');
  // While visible, a once-a-second protection-only ask: the screen locks (or the computer is unlinked) -> wiped within a second.
  await ui.elapse(1000);
  assert.deepEqual(guards(), [''], 'the protection-only form (messageRef \'\', no pixels)');
  assert.equal(picture.hidden, false);
  reveal = false;
  await ui.elapse(1000);
  assert.equal(wipedNow(), true, 'protected: canvas wiped and hidden while the window stays visible');
  assert.equal(media(), 2, 'no repaint while protected');
  reveal = true;
  await ui.elapse(1000);
  assert.equal(media(), 3, 'protection lifted: asked afresh');
  assert.deepEqual([picture.hidden, painted.length], [false, 3]);
  // Moving on wipes the canvas too, and the ask stops with it.
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-body').textContent, 'after the photo');
  assert.equal(wipedNow(), true, 'a text story keeps no photo pixels behind it');
  const asked = guards().length;
  await ui.elapse(3000);
  assert.equal(guards().length, asked, 'no protection ask without a painted photo');
});

test('MSGR-23.13 round 2 R3: the photo / video / failure stage is the theme-independent dark ground the white stage ink needs, from tokens.css only', async () => {
  const css = await readFile(new URL('../src/renderer/story-viewer.css', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  const stageVar = /--dsv-media-stage: var\((--[\w-]+)\);/.exec(css)?.[1];
  assert.equal(stageVar, '--dark-color-bg-deep', 'the mode-fixed dark token, never the theme-switching --color-bg-deep');
  assert.equal([...tokens.matchAll(new RegExp(`${stageVar}:`, 'g'))].length, 1, 'defined once, in the mode-fixed block, so no theme overrides it');
  assert.match(css, /--dsv-stage-ink: rgb\(255, 255, 255\);/, 'the ink it carries is white in every theme');
  assert.doesNotMatch(css, /#[0-9A-Fa-f]{3,8}\b/, 'no raw hex outside tokens.css (MSGR-27.16)');
});

test('MSGR-23.13 round 3 T2 (AC9): the in-stage controls\' focus ring is the theme-fixed stage ink, >= 3:1 on the dark stage in every theme', async () => {
  const css = await readFile(new URL('../src/renderer/story-viewer.css', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  const ringOf = (selector) => {
    const rule = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, sel]) => sel.split(',').map((s) => s.trim()).includes(selector));
    return /outline:\s*var\(--ws-focus-ring\)\s+solid\s+var\((--[\w-]+)\)/.exec(rule?.[2] ?? '')?.[1];
  };
  const luminance = ([r, g, b]) => [r, g, b].map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const deep = /--dark-color-bg-deep: #([0-9A-Fa-f]{6});/.exec(tokens)[1].match(/../g).map((h) => parseInt(h, 16));
  for (const selector of ['.dsv-control:focus-visible', '.dsv-link:focus-visible']) {
    const ring = ringOf(selector);
    assert.equal(ring, '--dsv-stage-ink', `${selector} rings in the theme-fixed stage ink, never the theme-switching --color-accent`);
    const ink = /--dsv-stage-ink: rgb\((\d+), (\d+), (\d+)\);/.exec(css).slice(1).map(Number);
    const [hi, lo] = [luminance(ink), luminance(deep)].sort((x, y) => y - x);
    assert.ok((hi + 0.05) / (lo + 0.05) >= 3, `${selector} ring contrast on --dark-color-bg-deep is at least 3:1`);
  }
  for (const selector of ['.dsv-flank:focus-visible', '.dsv-menu-item:focus-visible', '.dsv-close:focus-visible']) {
    assert.equal(ringOf(selector), '--color-accent', `${selector} sits on --color-surface, so it keeps the accent ring`);
  }
});

// ---- MSGR-23.13 round 5 (review thread on story-viewer.js show()): an open More options menu holds playback. ----
test('MSGR-23.13 round 5 R1: an open More options menu holds the story timer; Esc closes it and the banked time runs out', async () => {
  const { ui } = await viewing();
  const views = () => ui.calls.filter((c) => c.channel === 'stories.view').length;
  await ui.elapse(2000);
  ui.click(ui.by('story-more')); await ui.idle('More options');
  const asked = views();
  await ui.elapse(10_000);
  assert.equal(ui.visible(ui.by('story-menu')), true, 'the menu stays open past the story\'s 5 s');
  assert.equal(ui.by('story-more').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.document.activeElement, ui.by('story-go-chat'), 'focus stays on "Go to chat"');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'no story changed under the open menu');
  assert.equal(views(), asked, 'no stories.view was asked while the menu was open');
  await ui.key('Escape');
  assert.equal(ui.visible(ui.by('story-menu')), false);
  assert.equal(ui.document.activeElement, ui.by('story-more'), 'Esc returns focus to More options');
  assert.equal(ui.body.dataset.view, 'stories', 'Esc with the menu open only closes the menu');
  await ui.elapse(2999);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'resumed with the 3 s that were left, not a full restart');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 3 of 3');
});

test('MSGR-23.13 round 5 R1: the menu hold is apart from Pause (a paused story stays paused once the menu closes); Next closes the menu and re-arms', async () => {
  const { ui } = await viewing();
  await ui.key(' ');
  ui.click(ui.by('story-more')); await ui.idle('More options');
  ui.click(ui.by('story-more')); await ui.idle('More options again');
  assert.equal(ui.visible(ui.by('story-menu')), false, 'a second click closes the menu');
  await ui.elapse(10_000);
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true');
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'still paused after the menu closed');
  await ui.key(' ');
  ui.click(ui.by('story-more')); await ui.idle('More options');
  await ui.key(' ', { target: ui.by('story-pause') }); await ui.key(' ', { target: ui.by('story-pause') });
  await ui.elapse(10_000);
  assert.equal(subtitle(ui), '2 h ago · 2 of 3', 'Pause then resume while the menu is open still holds');
  ui.click(ui.by('story-next')); await ui.idle('Next story');
  assert.equal(ui.visible(ui.by('story-menu')), false, 'the story changed, so the menu closed');
  assert.equal(ui.by('story-more').getAttribute('aria-expanded'), 'false');
  assert.equal(subtitle(ui), '1 h ago · 3 of 3');
  await ui.elapse(5000);
  assert.equal(ui.by('story-name').textContent, 'Tenants Union', 'the new story\'s timer was armed (the menu hold released)');
});
