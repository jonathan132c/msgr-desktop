// MSGR-23.25-DESKTOP (tests named MSGR-23.25): a playing VIDEO story through the shipped markup and the verbatim ui.js + stories.js +
// story-viewer.js over the PRODUCTION dispatcher, stories-viewer-boundary.ts, stories-viewer.ts, story-video.ts and stories.ts
// (fixtures/stories/stories-ui.mjs, its `viewer` option). FAKES: the story store and clock, the sealed download, the window media
// protection, the canvas's 2D context (every paint recorded) and the playback host CHANNEL (fixtures/stories/video-host.mjs: every
// command recorded, its answers and frames controlled). The renderer's timers keep their delays on a virtual renderer clock that
// elapse(ms) advances, so "the bar fills over 9 s" is a timer EXPIRY, distinct from Space's explicit stop and from the host's own
// natural `ended`. The pointer says 12 000 ms and the host decodes 9 000, so a pointer-driven bar cannot pass. The measured layout
// (the picture fits the 400 x 700 stage, the caption 14 px at .7) is `npm run layout`'s (test/layout/stories-viewer.mjs), not claimed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStoriesUi } from './fixtures/stories/stories-ui.mjs';
import { sealedVideo, stored } from './fixtures/stories/viewer.mjs';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { mp4Canary } from './fixtures/stories/mp4.mjs';

const hour = 3_600_000, NOW = 1_800_000_000_000, mara = '00000000-0000-4000-8000-000000000001';
const titles = { direct: new Map([[mara, 'Mara Okafor']]), groups: new Map() };

async function playing({ video = sealedVideo(), host = fakeVideoHost(), reduced = false, reveal = () => true } = {}) {
  const workspaceIds = ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
    'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title'];
  const stories = [stored({ authorAci: mara, timestamp: NOW - 2 * hour, attachment: video.pointer, caption: 'Clip' }), stored({ authorAci: mara, timestamp: NOW - hour, body: 'after the video' })];
  const ui = await loadStoriesUi({ seed: stories, titles, now: NOW, reduced, workspaceIds, viewer: ({ stories: service, clock }) => ({ ...storyViewerBoundary(((one) => () => one)(createStoryViewer({
    stories: () => service, now: () => clock.now, members: () => [], video: host.video, download: async () => Buffer.from(video.sealed), media: { view: async () => { throw new Error('no image worker'); } },
    allowed: () => reveal(), open: async () => {}, monotonic: () => 0 }))),
  'attachments.thumbnail': async () => ({ schemaVersion: 1, state: reveal() ? 'none' : 'protected', width: 0, height: 0, rgba: '' }) }) });
  ui.by('story-stage').style = {};
  ui.by('story-stage').getBoundingClientRect = () => ({ left: 100, top: 0, width: 400, height: 700, right: 500, bottom: 700 });
  const painted = [], wiped = [];
  ui.by('story-picture').getContext = () => ({ putImageData: (img) => painted.push({ pixels: [...img.data], width: img.width, height: img.height }), clearRect: (...box) => wiped.push(box) });
  await ui.link();
  ui.click(ui.by('rail-stories')); await ui.idle('Stories opened');
  const asks = () => ui.calls.filter((c) => c.channel === 'stories.frame').length;
  const commands = () => host.commands.map((c) => c.command);
  return { ui, host, painted, wiped, asks, commands, video };
}
const subtitle = (ui) => ui.by('story-subtitle').textContent;
const barFill = (ui) => ui.by('story-bars').children[0].children[0];

test('MSGR-23.25 AC3: the bar fills over the video\'s DECODED duration (not the pointer\'s); a timer expiry advances, the host\'s own end does not', async () => {
  const { ui, host, commands } = await playing();
  assert.equal(ui.by('story-viewer').dataset.state, 'showing');
  assert.equal(ui.by('story-viewer').dataset.kind, 'video');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.media').length, 0, 'a video never asks for a photo');
  assert.deepEqual(commands(), ['load', 'unmute', 'play'], 'the host loads muted and paused; the viewer unmutes and plays it');
  assert.equal(barFill(ui).dataset.duration, '9000', 'the bar runs over the decoded duration; the pointer said 12 000');
  assert.equal(barFill(ui).className, 'dsv-fill ds-run');
  await ui.elapse(8999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'still the video one millisecond before the bar ends');
  assert.equal(host.last().stopped, false, 'playing');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2', 'the timer expiry showed the next story');
  assert.equal(host.last().stopped, true, 'and the video\'s host was stopped (explicit stop on a story change)');
});

test('MSGR-23.25 AC3: the host\'s natural `ended` stops the frames and advances nothing by itself', async () => {
  const { ui, host, asks } = await playing();
  host.last().frame(1);
  await ui.elapse(40);
  host.last().end();
  const before = asks();
  await ui.elapse(2000);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'the bar, not the host, moves on');
  assert.equal(asks() - before, 1, 'one last ask saw `ended`, then the frame loop stopped');
  await ui.elapse(7000);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2');
});

test('MSGR-23.25 AC3: M toggles the audio muted state on the host (and the process\'s audio); an untrusted event does nothing', async () => {
  const { ui, host, commands } = await playing();
  const state = () => [ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed'), host.last().muted];
  assert.deepEqual(state(), [undefined, 'false', false]);
  await ui.key('m');
  assert.deepEqual(state(), ['true', 'true', true]);
  assert.deepEqual(commands(), ['load', 'unmute', 'play', 'mute']);
  await ui.key('M');
  assert.deepEqual(state(), [undefined, 'false', false]);
  assert.deepEqual(commands(), ['load', 'unmute', 'play', 'mute', 'unmute']);
  ui.click(ui.by('story-mute')); await ui.idle('Mute clicked');
  assert.deepEqual(state(), ['true', 'true', true], 'the Mute button does the same');
  ui.click(ui.by('story-mute'), { untrusted: true }); await ui.idle('untrusted click');
  await ui.key('m', { untrusted: true });
  assert.deepEqual(state(), ['true', 'true', true], 'a script-made click or key does nothing');
  assert.deepEqual(commands(), ['load', 'unmute', 'play', 'mute', 'unmute', 'mute']);
});

test('MSGR-23.25 AC3: Space pauses the playback AND the bar until Space again, and resumes the banked time', async () => {
  const { ui, host, asks, commands } = await playing();
  await ui.elapse(3000);
  await ui.key(' ');
  assert.equal(commands().at(-1), 'pause');
  assert.equal(host.last().paused, true);
  assert.equal(ui.by('story-bars').dataset.paused, 'true');
  assert.equal(ui.by('story-pause').getAttribute('aria-pressed'), 'true');
  const frozen = asks();
  await ui.elapse(60_000);
  assert.equal(asks(), frozen, 'no frame is asked while paused');
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'a pause is not a timer: nothing advanced in 60 s');
  await ui.key(' ');
  assert.equal(commands().at(-1), 'play');
  assert.equal(host.last().paused, false);
  assert.equal(ui.by('story-bars').dataset.paused, undefined);
  assert.ok(asks() > frozen, 'frames are asked again');
  await ui.elapse(5999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'the banked 6000 ms remain, not 9000 from scratch');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2');
});

test('MSGR-23.25: each decoded frame is painted into the stage canvas; a stale or repeated frame is not painted again', async () => {
  const { ui, host, painted } = await playing();
  const picture = ui.by('story-picture');
  assert.equal(picture.hidden, true, 'nothing is shown before the first frame');
  host.last().frame(1);
  await ui.elapse(34);
  assert.deepEqual(painted.map((p) => [p.width, p.height, p.pixels]), [[2, 1, [1, 2, 3, 4, 5, 6, 7, 8]]]);
  assert.equal(picture.hidden, false);
  assert.equal(picture.width, 2);
  await ui.elapse(100);
  assert.equal(painted.length, 1, 'the same frame (same seq) is not painted twice');
  host.last().frame(2, [9, 9, 9, 9, 8, 8, 8, 8], { position: 200 });
  await ui.elapse(34);
  assert.deepEqual(painted.at(-1).pixels, [9, 9, 9, 9, 8, 8, 8, 8]);
  assert.equal(painted.length, 2);
});

test('MSGR-23.25 AC2: a digest mismatch shows "Couldn\'t load this story", no picture, no plaintext, and the next story 5 s later (a timer expiry)', async () => {
  const { ui, host, commands } = await playing({ video: sealedVideo({ digestOf: Buffer.from('another file') }) });
  assert.equal(ui.by('story-viewer').dataset.state, 'failed');
  assert.equal(ui.visible(ui.by('story-failure')), true);
  assert.equal(ui.by('story-failure').textContent, "Couldn't load this story");
  assert.equal(ui.by('story-live').textContent, "Couldn't load this story");
  assert.equal(ui.visible(ui.by('story-picture')), false);
  assert.deepEqual(commands(), [], 'the digest was checked before decryption: no plaintext reached the playback host');
  assert.equal(JSON.stringify(ui.calls.map((c) => c.payload)).includes(mp4Canary), false);
  await ui.key(' ');
  await ui.elapse(60_000);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'control: a pause during the failure holds its 5 s');
  await ui.key(' ');
  await ui.elapse(4999);
  assert.equal(subtitle(ui), '2 h ago · 1 of 2');
  assert.equal(ui.by('story-viewer').dataset.state, 'failed');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2', '5 s later the next story shows');
  assert.equal(ui.by('story-body').textContent, 'after the video');
  assert.equal(host.hosts.length, 0);
});

test('MSGR-23.25 AC2: an undecodable payload, a host refusing it and a crashed host each show the failure card and a frame never paints', async () => {
  const cases = [['a non-MP4 payload', { video: sealedVideo({ body: Buffer.from('plain text, not a container') }) }], ['a host decode refusal', { host: fakeVideoHost({ mode: 'decode' }) }],
    ['a crashed host', { host: fakeVideoHost({ mode: 'crash' }) }]];
  for (const [name, options] of cases) {
    const { ui, painted } = await playing(options);
    assert.equal(ui.by('story-viewer').dataset.state, 'failed', name);
    assert.equal(ui.by('story-failure').textContent, "Couldn't load this story", name);
    assert.deepEqual(painted, [], `${name}: nothing painted`);
    assert.equal(ui.calls.filter((c) => c.channel === 'stories.frame').length, 0, `${name}: no frame was asked`);
    await ui.elapse(5000);
    assert.equal(subtitle(ui), '1 h ago · 2 of 2', `${name}: the next story 5 s later`);
  }
});

test('MSGR-23.25: a hidden page wipes the canvas, stops the host and the frame asks; shown again it asks afresh and re-arms the bar', async () => {
  const { ui, host, painted, asks } = await playing();
  host.last().frame(1);
  await ui.elapse(34);
  const picture = ui.by('story-picture'), first = host.last();
  assert.equal(picture.hidden, false);
  await ui.visibility(true);
  assert.equal(picture.hidden, true);
  assert.equal(picture.width, 0, 'the canvas backing store is wiped');
  assert.equal(first.stopped, true, 'the video stopped while hidden');
  const quiet = asks();
  await ui.elapse(10_000);
  assert.equal(asks(), quiet, 'no frame is asked while hidden');
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'and the bar holds');
  await ui.visibility(false);
  assert.equal(host.hosts.length, 2, 'asked afresh: a new host');
  assert.equal(barFill(ui).dataset.duration, '9000');
  host.last().frame(1);
  await ui.elapse(34);
  assert.equal(painted.length, 2, 'painted again only from a frame of the fresh host');
  await ui.elapse(8965); // 34 ms of frame time + 8965 = 8999 ms since the fresh load armed the bar
  assert.equal(subtitle(ui), '2 h ago · 1 of 2', 'the bar restarted over the decoded duration');
  await ui.elapse(1);
  assert.equal(subtitle(ui), '1 h ago · 2 of 2');
});

test('MSGR-23.25: protection (lock / unlink) wipes the playing video within one ask and plays it afresh once it lifts', async () => {
  let reveal = true;
  const { ui, host, painted } = await playing({ reveal: () => reveal });
  const picture = ui.by('story-picture');
  host.last().frame(1);
  await ui.elapse(34);
  assert.equal(picture.hidden, false);
  reveal = false;
  host.video.protect(); // main's protectVoice(): the host is destroyed and the slot zeroed
  await ui.elapse(34);
  assert.equal(picture.hidden, true, 'a `protected` frame answer wipes the canvas');
  assert.equal(host.hosts.length, 1);
  await ui.elapse(1000);
  assert.equal(host.hosts.length, 1, 'still protected: nothing is asked afresh');
  reveal = true;
  await ui.elapse(1000);
  assert.equal(host.hosts.length, 2, 'protection lifted: the video is asked afresh');
  host.last().frame(1);
  await ui.elapse(34);
  assert.equal(painted.length, 2);
  assert.equal(picture.hidden, false);
});

test('MSGR-23.25: Close, Esc and a story change each stop the host; reduced motion arms nothing while the video plays on', async () => {
  const closed = await playing();
  await closed.ui.key('Escape');
  assert.equal(closed.host.last().stopped, true, 'Esc (to Chats) stopped the playback');
  assert.equal(closed.ui.by('story-viewer').dataset.state, 'empty');

  const next = await playing();
  await next.ui.key('ArrowRight');
  assert.equal(next.host.last().stopped, true, 'a story change stopped it');
  assert.equal(next.ui.by('story-body').textContent, 'after the video');

  const reduced = await playing({ reduced: true });
  assert.equal(reduced.host.last().stopped, false);
  reduced.host.last().frame(1);
  await reduced.ui.elapse(60_000);
  assert.equal(subtitle(reduced.ui), '2 h ago · 1 of 2', 'reduced motion: nothing auto-advances');
  assert.equal(reduced.painted.length, 1, 'yet the video still plays');
  assert.equal(reduced.host.last().stopped, false);
});

test('MSGR-23.25 review F1: a host that crashes AFTER ready shows the failure card, stops asking for frames and moves on 5 s later', async () => {
  for (const how of ['crash', 'fail']) {
    const { ui, host, asks } = await playing();
    host.last().frame(1);
    await ui.elapse(34);
    assert.equal(ui.by('story-picture').hidden, false, `${how}: playing`);
    host.last()[how]();
    await ui.elapse(34);
    assert.equal(ui.by('story-viewer').dataset.state, 'failed', `${how}: the failure card`);
    assert.equal(ui.by('story-failure').textContent, "Couldn't load this story");
    assert.equal(ui.by('story-picture').hidden, true, `${how}: no frozen frame`);
    // The failing ask fell somewhere inside that 34 ms window (one frameMs), so the 5 s are bracketed by one frame.
    const after = asks();
    await ui.elapse(4950);
    assert.equal(asks(), after, `${how}: no further stories.frame ask`);
    assert.equal(subtitle(ui), '2 h ago · 1 of 2');
    await ui.elapse(50);
    assert.equal(subtitle(ui), '1 h ago · 2 of 2', `${how}: the next story 5 s after the failure`);
  }
});

test('MSGR-23.25 review F2: M then Space in the same tick both reach the host, and the Mute button reverts when the host refuses', async () => {
  const { ui, host, commands } = await playing();
  await Promise.all([ui.key('m'), ui.key(' ')]);
  assert.deepEqual(commands().slice(-2), ['mute', 'pause']);
  assert.deepEqual([host.last().muted, host.last().paused], [true, true], 'both applied, in order');
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], ['true', 'true']);
  // The host dies under a mute: the button goes back to what the user had.
  host.state.mode = 'hang';
  const pressed = ui.key('m');
  for (let turn = 0; turn < 2000 && commands().at(-1) !== 'unmute'; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(commands().at(-1), 'unmute', 'the unmute reached the (hung) host');
  host.expire();
  await pressed;
  assert.deepEqual([ui.by('story-viewer').dataset.muted, ui.by('story-mute').getAttribute('aria-pressed')], ['true', 'true'], 'the optimistic unmute was reverted');
});

test('MSGR-23.25 review F3: every load starts muted and paused; the viewer\'s own mute / pause intent is applied BEFORE the host ever plays', async () => {
  const { ui, host } = await playing();
  const of = (h) => host.commands.filter((c) => c.host === host.hosts.indexOf(h)).map((c) => c.command);
  assert.deepEqual(of(host.last()), ['load', 'unmute', 'play'], 'unmuted and played only on the viewer\'s say-so');
  // Mute and pause, then reload the same video (hidden page shown again): the new host is never unmuted nor played.
  await ui.key('m');
  await ui.key(' ');
  await ui.visibility(true);
  await ui.visibility(false);
  assert.equal(host.hosts.length, 2);
  assert.deepEqual(of(host.last()), ['load'], 'a muted, paused viewer: no unmute, no play');
  assert.deepEqual([host.last().muted, host.last().paused], [true, true]);
  await ui.key(' ');
  assert.deepEqual(of(host.last()), ['load', 'play'], 'Space plays it, still muted');
  assert.equal(host.last().muted, true);
});

test('MSGR-23.25: M on a text story reaches no host', async () => {
  const { ui, host } = await playing();
  await ui.key('ArrowRight');
  const sent = host.commands.length;
  await ui.key('m');
  assert.equal(host.commands.length, sent);
  assert.equal(ui.by('story-viewer').dataset.muted, undefined);
});
