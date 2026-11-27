// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer through the PRODUCTION renderer scripts (ui.js, stories.js,
// stories-viewer.js verbatim) over the production dispatcher, boundaries and services, with ONE controlled clock
// (fixtures/stories/viewer-ui.mjs). CSS facts the node DOM cannot lay out are pinned against the SHIPPED workspace.css text;
// the measured stage / button sizes are the Electron layout probe's (test/layout/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatRefs, hour, ids, loadViewerUi, maraSeed, now0, photoCanary, sealedPointer, story, textOf, unionSeed, videoCanary, videoPlain } from './fixtures/stories/viewer-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const seeded = () => [...maraSeed(), ...unionSeed()];
const open = async (options = {}) => { const ui = await loadViewerUi({ seed: seeded(), ...options }); await ui.enter(); return ui; };
const viewerCss = async () => (await read('src/renderer/story-viewer.css')).replace(/\/\*[\s\S]*?\*\//g, '');

test('MSGR-23.13 AC1: Mara Okafor\'s second story is current: name, "2 h ago · 2 of 3", its text and three bars; 5 s later 3 of 3; ← back to 2 of 3', async () => {
  const ui = await open();
  assert.equal(ui.body.dataset.view, 'stories');
  assert.deepEqual(ui.shown(), { name: 'Mara Okafor', sub: '2 h ago · 2 of 3', text: 'First tomatoes of the year. Bring a bag Saturday.',
    bars: ['watched', 'current', 'upcoming'], state: 'shown' });
  await ui.advance(4999);
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3', 'not before 5 s');
  await ui.advance(1);
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  assert.deepEqual(ui.shown().bars, ['watched', 'watched', 'current']);
  await ui.key('ArrowLeft');
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  assert.equal(ui.shown().text, 'First tomatoes of the year. Bring a bag Saturday.');
});

test('MSGR-23.13 AC1: the age and count words are the main process\'s; the renderer sends only the opaque row ref and an index', async () => {
  const ui = await open();
  const viewerCalls = ui.calls.filter((c) => /^stories\.(open|story|view|media|openLink|chat)$/.test(c.channel));
  assert.ok(viewerCalls.length >= 3);
  for (const c of viewerCalls) {
    assert.deepEqual(Object.keys(c.payload).sort(), c.channel === 'stories.open' || c.channel === 'stories.chat' ? ['ref']
      : c.channel === 'stories.media' ? ['index', 'muted', 'paused', 'ref'] : ['index', 'ref']);
    assert.match(c.payload.ref, /^[0-9a-f]{32}$/);
  }
  const script = await read('src/renderer/stories-viewer.js');
  assert.doesNotMatch(script, /h ago|min ago/, 'the age words come from stories.story');
  for (const a of ui.answers) assert.doesNotMatch(JSON.stringify(a.answer), new RegExp(`${ids.mara}|${ids.organizer}|${now0 - 2 * hour}`), 'no aci or timestamp crosses');
});

test('MSGR-23.13 AC2 R1: → past Mara\'s last story shows Tenants Union\'s first and the list selection follows; Esc shows Chats', async () => {
  const ui = await open();
  assert.deepEqual(ui.current(), ['View Mara Okafor’s story, 3 updates · 2 h ago']);
  await ui.key('ArrowRight');
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  // Mara's row moves to Viewed on a poll in between (her stories are viewed now): the way on is the order the list showed.
  await ui.advance(1000);
  await ui.key('ArrowRight');
  assert.equal(ui.shown().name, 'Tenants Union');
  assert.equal(ui.shown().sub, '4 h ago · 1 of 1');
  assert.equal(ui.shown().text, 'Meeting moved to Thursday.');
  assert.equal(ui.current().length, 1);
  assert.match(ui.current()[0], /^View Tenants Union’s story/, 'the list selection moved to Tenants Union');
  await ui.key('Escape');
  assert.equal(ui.body.dataset.view, 'workspace', 'Esc closes the viewer to Chats');
  assert.equal(ui.shown().state, 'empty');
});

test('MSGR-23.13 AC2: an Escape already handled (or ending an IME composition) and untrusted keys do nothing', async () => {
  const ui = await open();
  await ui.key('Escape', { prevented: true });
  await ui.key('Escape', { composing: true });
  await ui.key('Escape', { untrusted: true });
  await ui.key('ArrowRight', { untrusted: true });
  assert.equal(ui.body.dataset.view, 'stories');
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
});

test('MSGR-23.13 AC3 R2: → on the last story of the last row shows the list with nothing selected, and later polls keep it so', async () => {
  const ui = await open();
  await ui.key('ArrowRight'); await ui.key('ArrowRight');
  assert.equal(ui.shown().name, 'Tenants Union');
  await ui.key('ArrowRight');
  assert.equal(ui.shown().state, 'empty');
  assert.deepEqual(ui.current(), [], 'every row aria-current="false"');
  assert.equal(ui.rows().length, 2);
  assert.equal(ui.by('stories').dataset.selected, '');
  await ui.advance(3000);
  assert.deepEqual(ui.current(), [], 'a re-render selects nothing again');
  assert.equal(ui.shown().state, 'empty');
  assert.equal(ui.body.dataset.view, 'stories', 'the list is shown');
  // Choosing a row again (a trusted click) opens it.
  await ui.click(ui.rows().find((n) => /Mara/.test(n.getAttribute('aria-label'))));
  assert.equal(ui.shown().name, 'Mara Okafor');
});

test('MSGR-23.13 AC3: a click in the stage\'s left third goes back, its right two thirds forward (measured against its box)', async () => {
  const ui = await open();
  assert.equal(ui.box.width, 400);
  await ui.clickStage(133); // < 400 / 3
  assert.equal(ui.shown().sub, '2 h ago · 1 of 3');
  await ui.clickStage(134); // >= 400 / 3
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  await ui.clickStage(399);
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  // A click on one of the stage's own controls is that control's, never a step.
  await ui.click(ui.by('story-more'));
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
});

test('MSGR-23.13 AC3: the Previous story / Next story buttons behave as ← / →; script-made clicks step nothing', async () => {
  const ui = await open();
  await ui.click(ui.by('story-next'));
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  await ui.click(ui.by('story-prev'));
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  await ui.click(ui.by('story-prev'), { untrusted: true });
  await ui.click(ui.by('story-next'), { untrusted: true });
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  assert.equal(ui.by('story-prev').getAttribute('aria-label'), 'Previous story');
  assert.equal(ui.by('story-next').getAttribute('aria-label'), 'Next story');
});

test('MSGR-23.13 AC5: Space stops progress until Space again (timer expiry, pause and resume are separate)', async () => {
  const ui = await open();
  await ui.key(' ');
  assert.equal(ui.by('story-viewer').dataset.paused, 'true');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true');
  await ui.advance(10_000);
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3', 'paused: nothing advances');
  await ui.key(' ');
  assert.equal(ui.by('story-viewer').dataset.paused, 'false');
  await ui.advance(4999);
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  await ui.advance(1);
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3', 'the remaining time runs out after Space again');
  // The Pause button is the same toggle.
  await ui.click(ui.by('story-pause'));
  await ui.advance(6000);
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  // The bar's animation stops with it (shipped CSS).
  assert.match(await viewerCss(), /\.stories-stage\[data-paused="true"\] \.ds-run \{ animation-play-state: paused; \}/);
});

test('MSGR-23.13 AC5: Esc cancels the advance timer: no later fire moves anything (a stale timer is inert)', async () => {
  const ui = await open();
  await ui.advance(2000);
  await ui.key('Escape');
  await ui.advance(10_000);
  assert.equal(ui.shown().state, 'empty');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.story').length, 1, 'no story asked after closing');
});

test('MSGR-23.13 AC5 R6: prefers-reduced-motion: reduce arms no advance: nothing moves over 10 s; .ds-run resolves to animation: none, scaleX(.5)', async () => {
  const ui = await open({ reducedMotion: true });
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  await ui.advance(10_000);
  assert.equal(ui.shown().sub, '2 h ago · 2 of 3');
  assert.match(await viewerCss(), /@media \(prefers-reduced-motion: reduce\) \{ \.ds-run \{ animation: none; transform: scaleX\(\.5\); \} \}/);
  // Manual navigation still works.
  await ui.key('ArrowRight');
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
  await ui.advance(10_000);
  assert.equal(ui.shown().sub, '2 h ago · 3 of 3');
});

test('MSGR-23.13 AC4 (renderer half): each shown story is marked viewed ONCE, and the row moves to Viewed on the next poll', async () => {
  const ui = await open();
  await ui.key('ArrowRight');
  const views = ui.calls.filter((c) => c.channel === 'stories.view').map((c) => c.payload.index);
  assert.deepEqual(views, [1, 2]);
  assert.deepEqual(ui.stories.stored().filter((s) => s.authorAci === ids.mara).map((s) => s.viewed), [true, true, true]);
  await ui.advance(1000);
  const mara = ui.rows().find((n) => /Mara/.test(n.getAttribute('aria-label')));
  assert.equal(mara.dataset.section, 'viewed');
});

test('MSGR-23.13 AC6 R4 (renderer half): a photo whose digest does not match shows "Couldn\'t load this story", no pixels, and the next story after 5 s', async () => {
  const objects = new Map();
  const photo = story({ authorAci: ids.jonas, timestamp: now0 - 3 * hour, attachment: sealedPointer(objects, { tamper: true }), caption: 'Rooftop' });
  const later = story({ authorAci: ids.jonas, timestamp: now0 - 3 * hour + 1000, text: textOf('After the photo.') });
  const ui = await loadViewerUi({ seed: [photo, later], objects });
  await ui.enter();
  assert.equal(ui.shown().name, 'Jonas Reyes');
  assert.equal(ui.by('story-failure').textContent, 'Couldn\'t load this story');
  assert.equal(ui.visible(ui.by('story-failure')), true);
  assert.equal(ui.by('story-canvas').hidden, true);
  assert.deepEqual(ui.ctx.painted, []);
  const media = ui.answers.filter((a) => a.channel === 'stories.media');
  assert.deepEqual(media.map((a) => a.answer), [{ schemaVersion: 1, state: 'decrypt', width: 0, height: 0, rgba: '' }]);
  assert.deepEqual(ui.decoded, [], 'nothing reached the decoder: the digest is checked before decryption');
  for (const a of ui.answers) assert.equal(JSON.stringify(a.answer).includes(photoCanary), false);
  await ui.advance(4999);
  assert.equal(ui.shown().sub, '3 h ago · 1 of 2');
  await ui.advance(1);
  assert.equal(ui.shown().sub, '3 h ago · 2 of 2');
  assert.equal(ui.shown().text, 'After the photo.');
  assert.equal(ui.by('story-failure').hidden, true);
});

test('MSGR-23.13 AC8: a photo is fetched, verified, decrypted and decoded in the worker, painted fit to the stage with its caption', async () => {
  const objects = new Map();
  const ui = await loadViewerUi({ seed: [story({ authorAci: ids.jonas, timestamp: now0 - hour, attachment: sealedPointer(objects), caption: 'Rooftop garden' })], objects });
  await ui.enter();
  assert.equal(ui.decoded.length, 1);
  assert.equal(ui.decoded[0].includes(Buffer.from(photoCanary)), true, 'the isolated decoder got the decrypted bytes');
  assert.deepEqual(ui.ctx.painted, [{ width: 2, height: 2, sum: 16 * 200 }]);
  assert.equal(ui.by('story-canvas').hidden, false);
  assert.equal(ui.by('story-caption').textContent, 'Rooftop garden');
  assert.equal(ui.by('story-caption').hidden, false);
  assert.equal(ui.by('story-stage').getAttribute('aria-label'), 'Photo, Rooftop garden');
  const css = await viewerCss();
  assert.match(css, /\.story-canvas \{[^}]*max-width: 100%; max-height: 100%;[^}]*object-fit: contain;/);
  assert.match(css, /--st-v-caption-size: 0\.875rem;/); assert.match(css, /--st-v-caption-opacity: 0\.7;/);
  assert.match(css, /\.story-caption \{[^}]*font-size: var\(--st-v-caption-size\); opacity: var\(--st-v-caption-opacity\);/);
  // Hidden: the pixels are cleared at once; a protected protection tick clears them too.
  await ui.hide(true);
  assert.equal(ui.by('story-canvas').hidden, true);
  await ui.hide(false);
  assert.equal(ui.by('story-canvas').hidden, false, 'asked afresh when visible again');
  ui.protection.allowed = false;
  await ui.advance(1000);
  assert.equal(ui.by('story-canvas').hidden, true, 'the 1 s protection tick answered protected');
});

const videoStory = (objects, duration, options = {}) => story({ authorAci: ids.jonas, timestamp: now0 - hour,
  attachment: sealedPointer(objects, { plain: videoPlain(), contentType: 'video/mp4', duration, ...options }), caption: 'Clip' });
const afterClip = () => story({ authorAci: ids.jonas, timestamp: now0 - hour + 1000, text: textOf('After the clip.') });
const lastMedia = (ui) => ui.calls.filter((c) => c.channel === 'stories.media').at(-1).payload;

test('MSGR-23.13 AC8: a video is fetched and decrypted in main, decoded in the isolated host, shown fit to the stage with its caption; its bar fills over its duration', async () => {
  const objects = new Map();
  const ui = await loadViewerUi({ seed: [videoStory(objects, 12_000), afterClip()], objects, video: { duration: 12 } });
  await ui.enter();
  const run = ui.by('story-bars').children[0].children[0];
  assert.equal(run.dataset.duration, '12000ms');
  assert.equal(ui.answers.find((a) => a.channel === 'stories.story').answer.duration, 12_000);
  // Main fetched, digest-verified and decrypted it; the ISOLATED host (not the renderer) was handed the plaintext MP4.
  assert.equal(ui.videos.length, 1);
  const handed = Buffer.from(await ui.videos[0].handed[0].arrayBuffer());
  assert.equal(handed.includes(Buffer.from(videoCanary)), true, 'the host decoded the decrypted bytes');
  assert.deepEqual(ui.decoded, [], 'the photo worker is not the video path');
  assert.equal(ui.videos[0].audio(), 'audible', 'playing with sound in the host');
  // Shown: the host's frame painted on the stage canvas (fit by the shipped CSS), no failure card, the caption at 14 px .7.
  assert.equal(ui.answers.find((a) => a.channel === 'stories.media').answer.state, 'ready');
  assert.deepEqual(ui.ctx.painted.at(-1), { width: 4, height: 6, sum: 4 * 6 * 4 * 9 });
  assert.equal(ui.by('story-canvas').hidden, false);
  assert.equal(ui.by('story-failure').hidden, true);
  assert.equal(ui.by('story-viewer').dataset.media, 'shown');
  assert.equal(ui.by('story-caption').textContent, 'Clip');
  assert.equal(ui.by('story-stage').getAttribute('aria-label'), 'Video, Clip');
  assert.match(await viewerCss(), /\.story-canvas \{[^}]*max-width: 100%; max-height: 100%;[^}]*object-fit: contain;/);
  // Frames keep coming while it plays: the current frame is asked again (production polling, one clock).
  const painted = ui.ctx.painted.length;
  await ui.advance(1000);
  assert.ok(ui.ctx.painted.length >= painted + 9, `about ten frames a second (${ui.ctx.painted.length - painted})`);
  for (const a of ui.answers) assert.equal(JSON.stringify(a.answer).includes(videoCanary), false, 'no compressed video crosses');
  for (const a of ui.answers) assert.equal(JSON.stringify(a.answer).includes('blob:'), false, 'no media URL crosses');
  await ui.advance(10_999);
  assert.equal(ui.shown().sub, '1 h ago · 1 of 2', 'not at 5 s: the video\'s duration');
  await ui.advance(1);
  assert.equal(ui.shown().sub, '1 h ago · 2 of 2');
  assert.equal(ui.videos[0].stopped, true, 'moving on stops the host');
  assert.equal(ui.videos[0].audio(), 'silent');
  assert.match(await viewerCss(), /\.ds-run \{ --st-v-run: attr\(data-duration type\(<time>\), 5s\);[^}]*animation: ds-fill var\(--st-v-run, var\(--st-v-show\)\) linear forwards;/);
});

test('MSGR-23.13 AC8: M toggles the video\'s audio in the isolated host (and the Mute button is the same toggle); its bar still runs over the duration', async () => {
  const objects = new Map();
  const ui = await loadViewerUi({ seed: [videoStory(objects, 8000), afterClip()], objects });
  await ui.enter();
  const host = ui.videos[0];
  assert.equal(ui.by('story-mute').getAttribute('aria-disabled'), 'false');
  assert.equal(host.audio(), 'audible');
  await ui.key('m');
  await ui.advance(100);
  assert.equal(ui.by('story-mute').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.by('story-viewer').dataset.muted, 'true');
  assert.equal(lastMedia(ui).muted, true, 'the next frame ask carries it');
  assert.equal(host.audio(), 'muted', 'the host\'s own element is muted: no sound');
  assert.equal(host.draws.at(-1).playing, true, 'muting does not stop the picture');
  await ui.click(ui.by('story-mute'));
  await ui.advance(100);
  assert.equal(ui.by('story-mute').getAttribute('aria-pressed'), 'false');
  assert.equal(host.audio(), 'audible', 'unmuted again');
  await ui.advance(7799);
  assert.equal(ui.shown().sub, '1 h ago · 1 of 2', 'not before its 8 s');
  await ui.advance(1);
  assert.equal(ui.shown().sub, '1 h ago · 2 of 2');
  assert.equal(host.audio(), 'silent');
});

test('MSGR-23.13 AC5/AC8: Space pauses the video\'s playback in the host, Space again resumes it', async () => {
  const objects = new Map();
  const ui = await loadViewerUi({ seed: [videoStory(objects, 8000), afterClip()], objects });
  await ui.enter();
  await ui.key(' ');
  await ui.advance(250);
  assert.equal(lastMedia(ui).paused, true);
  assert.equal(ui.videos[0].audio(), 'paused');
  await ui.advance(10_000);
  assert.equal(ui.shown().sub, '1 h ago · 1 of 2', 'paused: nothing advances');
  assert.equal(ui.videos[0].stopped, false, 'a paused video keeps its host (asked every 250 ms)');
  await ui.key(' ');
  await ui.advance(100);
  assert.equal(ui.videos[0].audio(), 'audible');
});

test('MSGR-23.13 AC8: Esc, a hidden page and media protection silence the video: the host is stopped', async () => {
  const objects = new Map();
  const closed = await loadViewerUi({ seed: [videoStory(objects, 8000)], objects });
  await closed.enter();
  await closed.key('Escape');
  await closed.advance(750);
  assert.equal(closed.videos[0].stopped, true, 'no frame asked for videoIdleMs: stopped');
  const hidden = await loadViewerUi({ seed: [videoStory(objects, 8000)], objects });
  await hidden.enter();
  await hidden.hide(true);
  assert.equal(hidden.by('story-canvas').hidden, true);
  await hidden.advance(750);
  assert.equal(hidden.videos[0].stopped, true);
  await hidden.hide(false);
  assert.equal(hidden.videos.length, 2, 'visible again: a fresh host');
  assert.equal(hidden.videos[1].audio(), 'audible');
  const locked = await loadViewerUi({ seed: [videoStory(objects, 8000)], objects });
  await locked.enter();
  locked.protection.allowed = false;
  await locked.advance(100);
  assert.equal(locked.videos[0].stopped, true, 'protected: stopped at the next ask, not after the idle stop');
  assert.equal(locked.by('story-canvas').hidden, true);
  assert.equal(locked.by('story-viewer').dataset.media, 'protected');
});

test('MSGR-23.13 AC8: a video the host cannot decode, or that is not an MP4, shows "Couldn\'t load this story"; its host is stopped', async () => {
  const objects = new Map();
  const ui = await loadViewerUi({ seed: [videoStory(objects, 8000)], objects, video: { decode: false } });
  await ui.enter();
  assert.equal(ui.answers.find((a) => a.channel === 'stories.media').answer.state, 'failed');
  assert.equal(ui.visible(ui.by('story-failure')), true);
  assert.equal(ui.videos[0].stopped, true);
  const other = new Map();
  const notMp4 = await loadViewerUi({ seed: [videoStory(other, 8000, { plain: Buffer.from('not an iso base-media file at all') })], objects: other });
  await notMp4.enter();
  assert.equal(notMp4.answers.find((a) => a.channel === 'stories.media').answer.state, 'none');
  assert.equal(notMp4.videos.length, 0, 'never handed to a host');
  assert.equal(notMp4.visible(notMp4.by('story-failure')), true);
});

test('MSGR-23.13 AC8 R7: on a text or photo story M changes nothing', async () => {
  const ui = await open();
  const before = { ...ui.by('story-viewer').attrs }, pressed = ui.by('story-mute').getAttribute('aria-pressed'), calls = ui.calls.length;
  await ui.key('m'); await ui.key('M'); await ui.click(ui.by('story-mute'));
  assert.deepEqual(ui.by('story-viewer').attrs, before);
  assert.equal(ui.by('story-mute').getAttribute('aria-pressed'), pressed);
  assert.equal(ui.by('story-mute').getAttribute('aria-disabled'), 'true');
  assert.equal(ui.calls.length, calls, 'M asks nothing');
});

test('MSGR-23.13 AC8: a text story renders in its font on its background (the closed lists, mapped by the shipped CSS)', async () => {
  const ui = await open();
  const stage = ui.by('story-stage');
  assert.deepEqual([stage.dataset.kind, stage.dataset.background, stage.dataset.font], ['text', 'green', 'display']);
  await ui.key('ArrowRight');
  assert.deepEqual([stage.dataset.background, stage.dataset.font], ['blue', 'mono']);
  const css = await viewerCss();
  for (const [bg, name] of [['#3E6B14', 'green'], ['#1F5F8B', 'blue'], ['#6B3FA0', 'purple'], ['#B4532A', 'orange'], ['#1C2226', 'ink'], ['#A8325E', 'rose']]) {
    assert.match(css, new RegExp(`\\.story-stage\\[data-background="${name}"\\] \\{ background: var\\(--st-v-bg-${name}\\); \\}`));
    assert.match(css, new RegExp(`--st-v-bg-${name}: ${bg};`));
  }
  assert.match(css, /\.story-stage\[data-font="display"\] \.story-body \{ font-family: var\(--st-v-font-display\); font-weight: 700; \}/);
  assert.match(css, /\.story-stage\[data-font="body"\] \.story-body \{ font-family: var\(--st-v-font-body\); font-weight: 600; \}/);
  assert.match(css, /\.story-stage\[data-font="mono"\] \.story-body \{ font-family: var\(--st-v-font-mono\); font-weight: 500; \}/);
  assert.match(css, /--st-v-font-display: 'Bricolage Grotesque', var\(--font-display\);/);
  assert.match(css, /--st-v-font-body: 'Hanken Grotesk', var\(--font-body\);/);
  assert.match(css, /--st-v-font-mono: 'JetBrains Mono', var\(--font-mono\);/);
  assert.match(css, /--st-v-text-size: 2\.125rem;/); assert.match(css, /--st-v-text-leading: 1\.12;/); assert.match(css, /--st-v-text-tracking: -0\.4px;/);
  // A background outside the closed list has no rule (the main process never answers one: stories.ts stores only the list).
  assert.equal([...css.matchAll(/\[data-background="/g)].length, 6);
});

test('MSGR-23.13 AC8: the link chip opens the stored URL once through the opener; script-made clicks and a second click within 1 s open nothing', async () => {
  const ui = await open();
  assert.equal(ui.by('story-link').hidden, true, 'no link: no chip');
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-link').hidden, false);
  await ui.click(ui.by('story-link'), { untrusted: true });
  assert.deepEqual(ui.opened, []);
  await ui.click(ui.by('story-link'));
  assert.deepEqual(ui.opened, ['https://example.org/seedlings']);
  await ui.click(ui.by('story-link'));
  assert.deepEqual(ui.opened, ['https://example.org/seedlings'], 'one open per second');
  for (const c of ui.calls.filter((x) => x.channel === 'stories.openLink')) assert.deepEqual(Object.keys(c.payload).sort(), ['index', 'ref'], 'no URL crosses');
});

test('MSGR-23.13 AC7: the hint row shows the four chips and NO "R reply" chip; there is no reply field, react button or R key', async () => {
  const ui = await open();
  const hints = ui.by('story-hints').children;
  assert.deepEqual(hints.map((h) => h.children.map((k) => k.textContent)), [['←', '→'], ['Space'], ['M'], ['Esc']]);
  const html = await read('src/renderer/index.html');
  assert.match(html, /<span class="story-hint"><kbd>←<\/kbd> <kbd>→<\/kbd> previous \/ next<\/span><span class="story-hint"><kbd>Space<\/kbd> pause<\/span><span class="story-hint"><kbd>M<\/kbd> mute<\/span><span class="story-hint"><kbd>Esc<\/kbd> close<\/span><\/div>/);
  const viewerMarkup = html.slice(html.indexOf('<div id="story-viewer"'), html.indexOf('</section>', html.indexOf('<div id="story-viewer"')));
  assert.ok(viewerMarkup.length > 0);
  assert.doesNotMatch(viewerMarkup, /<kbd>R<\/kbd>|Reply|React|<input|<textarea/);
  const before = ui.calls.length;
  await ui.key('r'); await ui.key('R');
  assert.equal(ui.calls.length, before, 'R does nothing');
  assert.doesNotMatch(await read('src/renderer/stories-viewer.js'), /'r'|'R'/);
});

test('MSGR-23.13 AC7: header (34 px avatar, Pause / Mute / More options), Close stories returns to Chats, Go to chat opens that person\'s conversation', async () => {
  const ui = await open();
  assert.equal(ui.by('story-avatar').textContent, 'MO');
  assert.equal(ui.by('story-avatar').getAttribute('aria-hidden'), 'true');
  assert.deepEqual(['story-pause', 'story-mute', 'story-more'].map((id) => ui.by(id).getAttribute('aria-label')), ['Pause', 'Mute', 'More options']);
  assert.equal(ui.by('story-close').getAttribute('aria-label'), 'Close stories');
  await ui.click(ui.by('story-more'));
  assert.equal(ui.by('story-menu').hidden, false);
  assert.equal(ui.by('story-more').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.document.activeElement, ui.by('story-go-chat'));
  await ui.key('Escape');
  assert.equal(ui.by('story-menu').hidden, true, 'Esc closes the menu first');
  assert.equal(ui.body.dataset.view, 'stories');
  await ui.click(ui.by('story-more'));
  await ui.click(ui.by('story-go-chat'));
  assert.equal(ui.answers.find((a) => a.channel === 'stories.chat').answer.chatRef, chatRefs.mara);
  assert.equal(ui.body.dataset.view, 'workspace');
  assert.equal(ui.by('conversation-name').textContent, 'Mara Okafor', 'ui.js opened her row');
  assert.equal(ui.by('workspace').dataset.selected, 'true');
  // Close stories.
  const again = await open();
  await again.click(again.by('story-close'));
  assert.equal(again.body.dataset.view, 'workspace');
  await again.click(again.by('story-close'), { untrusted: true });
});

test('MSGR-23.13 AC7: the shipped theme names the artboard\'s stage, flank, buttons, bars and header values', async () => {
  const css = await viewerCss();
  for (const pin of [/--st-v-stage-width: 400px;/, /--st-v-stage-height: 700px;/, /--st-v-stage-radius: 24px;/, /--st-v-stage-shadow: 0 24px 60px rgba\(0, 0, 0, 0\.35\);/,
    /--st-v-flank-gap: 28px;/, /--st-v-nav: 48px;/, /--st-v-nav-radius: 24px;/, /--st-v-close: 44px;/, /--st-v-close-radius: 15px;/, /--st-v-inset: 12px;/,
    /--st-v-bar-gap: 4px;/, /--st-v-bar: 3px;/, /--st-v-bar-watched: rgba\(255, 255, 255, 0\.95\);/, /--st-v-bar-upcoming: rgba\(255, 255, 255, 0\.3\);/,
    /--st-v-avatar: 34px;/, /--st-v-avatar-radius: 12px;/, /--st-v-button: 40px;/, /--st-v-hint-size: 0\.8125rem;/,
    /\.story-stage \{[^}]*width: var\(--st-v-stage-width\); height: var\(--st-v-stage-height\);[^}]*border-radius: var\(--st-v-stage-radius\);/,
    /\.story-flank \{ display: flex; align-items: center; gap: var\(--st-v-flank-gap\); \}/,
    /\.story-nav \{ width: var\(--st-v-nav\); height: var\(--st-v-nav\); border-radius: var\(--st-v-nav-radius\); \}/,
    /\.story-nav, \.story-close \{[^}]*background: var\(--color-surface\); border: var\(--st-v-line\) solid var\(--color-line\);/,
    /\.story-close \{[^}]*width: var\(--st-v-close\); height: var\(--st-v-close\); border-radius: var\(--st-v-close-radius\);/,
    /\.story-hints \{[^}]*font-size: var\(--st-v-hint-size\); color: var\(--color-muted\);/]) assert.match(css, pin);
  // Type in rem (MSGR-16.5 AC2): no px font size in the viewer's theme file; every var() is its own or a token.
  assert.doesNotMatch(css, /font-size: [0-9.]+px/);
  const tokens = await read('src/renderer/tokens.css'), own = new Set([...css.matchAll(/(--st-v-[a-z0-9-]+):/g)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `), name);
  // Colour literals only as named values (MSGR-16.5 AC2), and the page loads the file right after workspace.css.
  for (const d of css.split(/[;{}]/).map((x) => x.trim()).filter((x) => /#[0-9A-Fa-f]{3,8}\b|rgba?\(/.test(x))) assert.match(d, /^--st-v-[a-z0-9-]+\s*:/, d);
  assert.match(await read('src/renderer/index.html'), /<link rel="stylesheet" href="\.\/workspace\.css"><link rel="stylesheet" href="\.\/story-viewer\.css">/);
});

test('MSGR-23.13 AC9: the stage is named by the story text (or Photo / Video plus caption); the bars are aria-hidden; every control is Tab-reachable with a ring', async () => {
  const ui = await open();
  assert.equal(ui.by('story-stage').getAttribute('aria-label'), 'First tomatoes of the year. Bring a bag Saturday.');
  assert.equal(ui.by('story-stage').getAttribute('role'), 'group');
  assert.equal(ui.by('story-bars').getAttribute('aria-hidden'), 'true');
  for (const bar of ui.by('story-bars').children) assert.equal(bar.getAttribute('aria-hidden'), 'true');
  await ui.key('ArrowRight'); // the story with a link: every control shown
  const all = ui.dom.all(ui.by('story-viewer')).filter((n) => n.localName === 'button');
  const reachable = all.filter((n) => ui.visible(n) && !n.disabled && n.getAttribute('tabindex') !== '-1').map((n) => n.id);
  assert.deepEqual(reachable.sort(), ['story-close', 'story-link', 'story-more', 'story-mute', 'story-next', 'story-pause', 'story-prev'].sort());
  const css = await viewerCss();
  assert.match(css, /\.story-nav:focus-visible, \.story-close:focus-visible, \.story-head-button:focus-visible, \.story-menu-item:focus-visible, \.story-link:focus-visible \{\s*outline: var\(--st-v-focus-ring\) solid var\(--color-accent\);/);
});

test('MSGR-23.13: stories-viewer.js holds no storage, network, logging, style write or HTML sink', async () => {
  const script = await read('src/renderer/stories-viewer.js');
  assert.doesNotMatch(script, /localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|console\.|\.style\b|innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/);
  const invoked = [...new Set([...script.matchAll(/call\('([^']+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(invoked, ['attachments.thumbnail', 'stories.chat', 'stories.media', 'stories.open', 'stories.openLink', 'stories.story', 'stories.view']);
});
