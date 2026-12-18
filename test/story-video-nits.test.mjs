// MSGR-11.275-DESKTOP (tests named MSGR-11.275 N<k>): the five review nits of MSGR-23.25's video story playback, over the PRODUCTION
// dispatcher, stories-viewer-boundary.ts, stories-viewer.ts and story-video.ts (fixtures/stories/viewer.mjs) and the verbatim
// ui.js + stories.js + story-viewer.js (fixtures/stories/stories-ui.mjs). FAKES only at the edges: the sealed download port, the window
// media protection, the clock, the canvas's 2D context and the playback host CHANNEL (fixtures/stories/video-host.mjs). Every wait is a
// recorded command, a settled promise or a counted event-loop turn, bounded and named; none is a sleep. The poster frame drawn from a real
// paused <video> in Chromium is NOT claimed here (the MSGR-23.25 named gap); story-video-host.test.mjs pins the host's side over a fake.
//   N1 frame() answers `protected` itself when media may not be revealed     N2 a superseded ask's digest walk stops at its next slice
//   N3 DECLINED (a pin on the source comment, plus the unchanged re-ask)      N4 a video held before it was ready shows its first frame
//   N5 a REJECTED frame ask stops the host (main half: a stop is not refused before it reaches the host)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { sealedVideo, stored, viewerState } from './fixtures/stories/viewer.mjs';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { mp4 } from './fixtures/stories/mp4.mjs';

const hour = 3_600_000, NOW = 1_800_000_000_000, mara = '00000000-0000-4000-8000-000000000001';
const titles = { direct: new Map([[mara, 'Mara Okafor']]), groups: new Map() };
const refused = { message: 'capability refused' };
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Waits (bounded, named, no fixed sleep) until `ready()`. */
async function until(ready, name) {
  for (let n = 0; n < 2000; n++) { if (ready()) return; await turn(); }
  assert.fail(`never reached: ${name}`);
}

// ---- main side (stories-viewer.ts) ------------------------------------------------------------------------------------------------

/** One video story in a viewer whose host answers `video`; `story` is its opaque ref. */
async function mainVideo({ video = sealedVideo(), ...rest } = {}) {
  const v = viewerState({ now: NOW, sealed: video.sealed, seed: [stored({ authorAci: mara, timestamp: NOW - hour, attachment: video.pointer })], ...rest });
  const story = (await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 })).storyRef;
  return { ...v, story, video };
}

test('MSGR-11.275 N1: frame() answers `protected` with no pixels while media may not be revealed, even though the host was never protected', async () => {
  let reveal = true;
  const p = await mainVideo({ reveal: () => reveal });
  assert.equal((await p.call('stories.video', { storyRef: p.story })).state, 'ready');
  p.host.last().frame(1);
  const live = await p.call('stories.frame', { storyRef: p.story, after: 0 });
  assert.deepEqual([live.state, live.seq, [...live.rgba]], ['frame', 1, [1, 2, 3, 4, 5, 6, 7, 8]], 'control: revealed, the exact pixels cross');
  reveal = false;
  assert.deepEqual(await p.call('stories.frame', { storyRef: p.story, after: 0 }), { schemaVersion: 1, state: 'protected', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) });
  assert.equal(p.host.video.outcome(), 'running', 'the host was NOT protected: this is the path that forgot protectVoice');
  reveal = true;
  assert.equal((await p.call('stories.frame', { storyRef: p.story, after: 0 })).state, 'frame', 'control: revealed again');
  await assert.rejects(p.call('stories.frame', { storyRef: '0'.repeat(32), after: 0 }), refused, 'control: an unknown ref is still refused whole');
  reveal = false;
  await assert.rejects(p.call('stories.frame', { storyRef: '0'.repeat(32), after: 0 }), refused, 'an unknown ref is refused before the protection check answers');
});

test('MSGR-11.275 N2: a superseded ask\'s digest walk is aborted: it answers none, and the next ask starts within a few turns, not after every 1 MiB slice', async () => {
  const slow = sealedVideo({ digestOf: Buffer.from('another file'), body: Buffer.concat([mp4(), Buffer.alloc(16 * 1048576)]) }), quick = sealedVideo();
  let slowSignal = null, quickAt = null, turns = 0;
  const v = viewerState({ now: NOW, seed: [stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: slow.pointer }), stored({ authorAci: mara, timestamp: NOW - hour, attachment: quick.pointer })],
    download: async (_id, size, signal) => { if (size === slow.sealed.length) { slowSignal = signal; return Buffer.from(slow.sealed); } quickAt = turns; return Buffer.from(quick.sealed); } });
  const ref = v.stories.list()[0].ref, a = (await v.call('stories.view', { ref, index: 0 })).storyRef, b = (await v.call('stories.view', { ref, index: 1 })).storyRef;
  assert.ok(slow.sealed.length >= 16 * 1048576, 'the walk is at least 16 slices');
  const first = v.call('stories.video', { storyRef: a });
  await until(() => slowSignal !== null, 'the first download answered');
  await turn(); // inside the digest walk now
  const second = v.call('stories.video', { storyRef: b });
  while (quickAt === null && turns < 2000) { turns++; await turn(); }
  assert.ok(quickAt !== null && quickAt <= 5, `the next ask's download started after ${quickAt} turns (the base waits one per slice, at least 16)`);
  assert.deepEqual(await first, { schemaVersion: 1, state: 'none', duration: 0, width: 0, height: 0 }, 'superseded is `none`, not `decrypt`');
  assert.equal(slowSignal.aborted, true);
  assert.equal((await second).state, 'ready');
  // Controls, separately: a CURRENT mismatch is still `decrypt`, a CURRENT download failure still `transport`.
  const mismatch = await mainVideo({ video: sealedVideo({ digestOf: Buffer.from('another file') }) });
  assert.equal((await mismatch.call('stories.video', { storyRef: mismatch.story })).state, 'decrypt');
  const down = await mainVideo(), failing = viewerState({ now: NOW, seed: [stored({ authorAci: mara, timestamp: NOW - hour, attachment: down.video.pointer })] });
  const failingRef = (await failing.call('stories.view', { ref: failing.stories.list()[0].ref, index: 0 })).storyRef;
  assert.equal((await failing.call('stories.video', { storyRef: failingRef })).state, 'transport');
});

test('MSGR-11.275 N5 main: a stop reaches the host even when the story has expired, and the answer is still refused; a play on it touches nothing', async () => {
  for (const [action, stopped] of [['stop', true], ['play', false], ['pause', false]]) {
    const p = await mainVideo();
    assert.equal((await p.call('stories.video', { storyRef: p.story })).state, 'ready');
    p.clock.now = NOW + 24 * hour; // the story expired
    await assert.rejects(p.call('stories.playback', { storyRef: p.story, action }), refused, `${action}: refused whole`);
    assert.equal(p.host.last().stopped, stopped, `${action}: the host ${stopped ? 'was stopped' : 'is untouched'}`);
    assert.equal(p.host.video.outcome(), stopped ? 'stopped' : 'running');
  }
  const live = await mainVideo();
  await live.call('stories.video', { storyRef: live.story });
  assert.deepEqual(await live.call('stories.playback', { storyRef: live.story, action: 'stop' }), { schemaVersion: 1, done: true, paused: true, muted: false }, 'control: a live ref answers as before');
  await assert.rejects(live.call('stories.playback', { storyRef: 'x', action: 'stop' }), refused, 'control: a malformed ref never reaches main');
});

// ---- renderer side (story-viewer.js) ----------------------------------------------------------------------------------------------

/** The shipped viewer over one row: the video alone, or (textFirst) a text story and then the video. `intercept` can reject a bridge call. */
async function playing({ video = sealedVideo(), host = fakeVideoHost(), reveal = () => true, textFirst = false, intercept } = {}) {
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const clip = stored({ authorAci: mara, timestamp: NOW - (textFirst ? hour : 2 * hour), attachment: video.pointer, caption: 'Clip' });
  const seed = textFirst ? [stored({ authorAci: mara, timestamp: NOW - 2 * hour, body: 'before the video' }), clip] : [clip, stored({ authorAci: mara, timestamp: NOW - hour, body: 'after the video' })];
  const ui = await loadStoriesUi({ seed, titles, now: NOW, workspaceIds, intercept, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [], video: host.video, download: async () => Buffer.from(video.sealed), media: { view: async () => { throw new Error('no image worker'); } },
    allowed: () => reveal(), open: async () => {}, monotonic: () => 0 }))),
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: reveal() ? 'none' : 'protected', width: 0, height: 0, rgba: '' }) }) });
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  const painted = [];
  ui.by('story-picture').getContext = () => ({ putImageData: (img) => painted.push({ pixels: [...img.data], width: img.width, height: img.height }), clearRect: () => {} });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  const asks = () => ui.calls.filter((c) => c.channel === 'stories.frame').length;
  const stops = () => ui.calls.filter((c) => c.channel === 'stories.playback' && c.payload.action === 'stop').length;
  return { ui, host, painted, asks, stops, commands: () => host.commands.map((c) => c.command) };
}
const subtitle = (ui) => ui.by('story-subtitle').textContent;

test('MSGR-11.275 N4: Space on the story before, then the video loads while paused: its first frame is shown, nothing plays and the bar stays held', async () => {
  const { ui, host, painted, asks, commands } = await playing({ textFirst: true });
  assert.equal(subtitle(ui), '2 h ago · 1 of 2');
  await ui.key(' ');
  await ui.key('ArrowRight');
  assert.equal(ui.by('story-viewer').dataset.kind, 'video');
  assert.deepEqual(commands(), ['load', 'unmute'], 'loaded, unmuted and NOT played');
  host.last().frame(1);
  await ui.elapse(34);
  assert.deepEqual(painted.map((p) => [p.width, p.height, p.pixels]), [[2, 1, [1, 2, 3, 4, 5, 6, 7, 8]]], 'exactly the poster frame, once');
  assert.equal(ui.by('story-picture').hidden, false);
  assert.deepEqual([host.last().paused, ui.by('story-bars').dataset.paused, commands().includes('play')], [true, 'true', false]);
  const settled = asks(), shown = subtitle(ui);
  await ui.elapse(60_000);
  assert.equal(asks(), settled, 'the frame asks stop once the poster is painted');
  assert.equal(subtitle(ui), shown, 'a pause, not a timer expiry');
  assert.equal(painted.length, 1);
  await ui.key(' ');
  assert.equal(commands().at(-1), 'play', 'Space then plays it');
});

test('MSGR-11.275 N4: with no poster frame ever posted, a held video asks at most posterAsks (30) times, then stops asking', async () => {
  const { ui, asks, painted } = await playing({ textFirst: true });
  await ui.key(' ');
  await ui.key('ArrowRight');
  await ui.elapse(60_000);
  assert.ok(asks() >= 2 && asks() <= 30, `${asks()} asks`);
  assert.equal(painted.length, 0);
});

test('MSGR-11.275 N4: More options before the video is ready: the poster frame shows, no play is sent and the menu still holds the bar', async () => {
  const { ui, host, painted, commands } = await playing({ textFirst: true });
  host.state.mode = 'hang';
  const shown = ui.key('ArrowRight');
  await until(() => commands().includes('load'), 'the load reached the host');
  host.state.mode = 'ready';
  ui.click(ui.by('story-more'));
  const loading = host.commands.at(-1).value, h = host.last();
  h.raw({ v: loading.v, kind: 'reply', id: loading.id, generation: h.generation, state: 'ready', duration: 9000, width: 2, height: 1, paused: true, muted: true });
  await shown;
  h.frame(1);
  await ui.elapse(34);
  assert.equal(painted.length, 1, 'the poster frame is painted');
  assert.equal(commands().includes('play'), false, 'never played');
  assert.equal(ui.by('story-menu').hidden, false, 'the menu still holds');
  await ui.elapse(60_000);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2', 'the bar is held by the menu');
});

test('MSGR-11.275 N5: a rejected stories.frame stops the host (an explicit stop, not a protection or a timer) and a fresh host is asked once the guard ticks', async () => {
  let reject = false;
  const { ui, host, painted, stops } = await playing({ intercept: async (channel) => { if (channel === 'stories.frame' && reject) { reject = false; throw new Error('capability refused'); } } });
  host.last().frame(1);
  await ui.elapse(34);
  assert.equal(painted.length, 1);
  const first = host.last(), before = stops();
  reject = true;
  await ui.elapse(34); // well before the 1000 ms guard
  assert.equal(first.stopped, true, 'the host\'s audio ended');
  assert.equal(host.video.outcome(), 'stopped', 'an explicit stop, distinct from `protected`');
  assert.equal(stops() - before, 1);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'no timer expiry moved the story');
  assert.deepEqual([ui.by('story-picture').hidden, ui.by('story-picture').width], [true, 0], 'the picture is wiped');
  await ui.elapse(1000);
  assert.equal(host.hosts.length, 2, 'a transient rejection recovers: asked afresh');
});

test('MSGR-11.275 N5 control: a `protected` frame wipes the picture but sends no stop (main protected the host itself)', async () => {
  let reveal = true;
  const { ui, host, stops } = await playing({ reveal: () => reveal });
  host.last().frame(1);
  await ui.elapse(34);
  reveal = false;
  host.video.protect();
  await ui.elapse(34);
  assert.equal(ui.by('story-picture').hidden, true);
  assert.equal(host.video.outcome(), 'protected');
  assert.equal(stops(), 0, 'no explicit stop');
});

// ---- N3: declined -----------------------------------------------------------------------------------------------------------------

test('MSGR-11.275 N3: the full re-download after a hide or a protection lift is DECLINED with its reason in the source, and behaves as before', async () => {
  const script = await readFile(new URL('../src/renderer/story-viewer.js', import.meta.url), 'utf8');
  const marker = 'MSGR-11.275 nit 3 declined';
  const visibility = script.indexOf("document.addEventListener('visibilitychange'"), watching = script.indexOf('const watch = ');
  assert.ok(visibility > 0 && watching > 0);
  assert.ok(script.indexOf(marker, visibility) > visibility, 'the visibilitychange handler carries the decline');
  assert.ok(script.indexOf(marker, watching) > watching && script.indexOf(marker, watching) < script.indexOf('const pull = '), 'the protection-lift branch of watch() carries it');
  assert.match(script.slice(script.indexOf(marker, watching), script.indexOf('const pull = ')), /plaintext is zeroed/);
  const { ui, host } = await playing();
  await ui.visibility(true);
  await ui.visibility(false);
  assert.equal(host.hosts.length, 2, 'unchanged: shown again, the video is asked afresh');
});
