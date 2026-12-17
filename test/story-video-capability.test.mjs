// MSGR-23.25-DESKTOP (tests named MSGR-23.25): the registry, preload and composition pins of the three video-story channels
// (stories.video / stories.frame / stories.playback, stories-security.ts spread into security.ts's ONE registry), their whole-call
// request refusals and the dispatcher's response re-derivation, through the PRODUCTION dispatcher. The renderer gains no new route,
// port, CSP source or file / network authority: the registry stays its only privileged surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { storyViewerCapabilities } from '../dist/main/stories-security.js';
import { entry } from './fixtures/stories/viewer.mjs';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = { message: 'capability refused' };
const viewer = ['stories.open', 'stories.view', 'stories.markViewed', 'stories.media', 'stories.openLink'];
const video = ['stories.video', 'stories.frame', 'stories.playback'];
const ref = 'a'.repeat(32);
const call = (channel, payload, answer) => dispatchCapability({ [channel]: () => answer }, { senderUrl: entry, entrypoint: entry, channel, payload });

test('MSGR-23.25: the registry gains exactly the three video channels after stories.openLink, spread unchanged, with no identifier-like field', async () => {
  assertRegistryRun(capabilities, [...viewer, ...video], 'the viewer channels then the three video channels, contiguous and in order');
  for (const channel of video) assert.deepEqual(capabilities[channel], storyViewerCapabilities[channel], `${channel} is spread unchanged`);
  assert.deepEqual(capabilities['stories.video'], { request: { storyRef: 'string' }, response: { schemaVersion: 'number', state: 'string', duration: 'number', width: 'number', height: 'number' } });
  assert.deepEqual(capabilities['stories.frame'], { request: { storyRef: 'string', after: 'number' },
    response: { schemaVersion: 'number', state: 'string', seq: 'number', position: 'number', width: 'number', height: 'number', rgba: 'mediaBytes' } });
  assert.deepEqual(capabilities['stories.playback'], { request: { storyRef: 'string', action: 'string' }, response: { schemaVersion: 'number', done: 'boolean', paused: 'boolean', muted: 'boolean' } });
  for (const channel of video) {
    const fields = [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)].join(' ');
    assert.doesNotMatch(fields, /aci|timestamp|url|key|pointer|digest|groupId|pin/i, `${channel} carries no identifier, URL or key field`);
  }
});

test('MSGR-23.25: the preload bridges the three channels through the ONE typed route, adds no listener, port or CSP source, and main composes the host in place', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assertPreloadRun(preload, [...viewer, ...video], 'the preload bridges the eight viewer channels together');
  assert.doesNotMatch(preload, /ipcRenderer\.(?:on|once)\(|MessageChannel|\.postMessage\(|story-video/, 'no new route, listener or port on the workspace preload');
  const html = await read('src/renderer/index.html');
  assert.equal(html.match(/Content-Security-Policy" content="([^"]*)"/)[1],
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'", 'the workspace CSP is unchanged');
  assert.match(main, /const storyVideo = electronStoryVideo\(\), storyViewer = createStoryViewer\(\{[^\n]* video: storyVideo,/, 'the viewer is composed with the playback host');
  assert.match(main, /import \{ electronStoryVideo \} from '\.\/story-video-electron\.js';/);
  assert.ok(main.split('\n').length <= 701, 'main.ts stayed at its size (an in-place edit, no new line)');
  assert.ok((await read('src/main/security.ts')).split('\n').length <= 683, 'security.ts gained no line');
  // The renderer script can neither decode nor fetch: no media element, object URL, Blob or network call.
  assert.doesNotMatch(await read('src/renderer/story-viewer.js'), /createObjectURL|\bBlob\b|<video|createElement\('video'\)|\bfetch\(|XMLHttpRequest|WebSocket/);
});

test('MSGR-23.25: malformed, extra or foreign requests are refused whole', async () => {
  const bad = [['stories.video', { storyRef: '' }], ['stories.video', { storyRef: ref.toUpperCase() }], ['stories.video', { storyRef: ref, url: 'blob:x' }],
    ['stories.frame', { storyRef: ref }], ['stories.frame', { storyRef: ref, after: -1 }], ['stories.frame', { storyRef: ref, after: 0.5 }], ['stories.frame', { storyRef: ref, after: '0' }],
    ['stories.frame', { storyRef: ref, after: 2 ** 53 }], ['stories.frame', { storyRef: ref, after: 0, extra: 1 }],
    ['stories.playback', { storyRef: ref, action: 'rewind' }], ['stories.playback', { storyRef: ref, action: '' }], ['stories.playback', { storyRef: ref, action: 'PLAY' }],
    ['stories.playback', { storyRef: ref }], ['stories.playback', { storyRef: 'x', action: 'play' }]];
  for (const [channel, payload] of bad) await assert.rejects(call(channel, payload, {}), refused, `${channel} ${JSON.stringify(payload)}`);
  for (const action of ['play', 'pause', 'mute', 'unmute', 'stop']) {
    assert.deepEqual(await call('stories.playback', { storyRef: ref, action }, { schemaVersion: 1, done: true, paused: false, muted: false }), { schemaVersion: 1, done: true, paused: false, muted: false }, action);
  }
  for (const channel of video) await assert.rejects(dispatchCapability({}, { senderUrl: 'https://example.com/', entrypoint: entry, channel, payload: { storyRef: ref, after: 0, action: 'play' } }), refused, `${channel} foreign sender`);
});

test('MSGR-23.25: the dispatcher re-derives every answer: off-shape, inconsistent or oversize ones never reach the renderer', async () => {
  const none = { schemaVersion: 1, state: 'none', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) };
  const frame = { schemaVersion: 1, state: 'frame', seq: 1, position: 100, width: 2, height: 1, rgba: new Uint8Array(8) };
  const asFrame = (answer) => call('stories.frame', { storyRef: ref, after: 0 }, answer);
  assert.deepEqual(await asFrame(frame), frame, 'a well-formed frame passes');
  assert.deepEqual(await asFrame(none), none);
  for (const state of ['ended', 'failed', 'protected']) assert.equal((await asFrame({ ...none, state })).state, state);
  await assert.rejects(asFrame({ ...none, state: 'failed', rgba: new Uint8Array(4) }), refused, 'a failed answer carries no bytes');
  for (const [name, answer] of [['a frame whose bytes are not width x height x 4', { ...frame, rgba: new Uint8Array(7) }], ['a frame over the 720 edge', { ...frame, width: 721, rgba: new Uint8Array(721 * 4) }],
    ['a zero-size frame', { ...frame, width: 0, rgba: new Uint8Array(0) }], ['a frame at seq 0', { ...frame, seq: 0 }], ['a fractional seq', { ...frame, seq: 1.5 }],
    ['a position past 10 minutes', { ...frame, position: 600_001 }], ['a none answer carrying bytes', { ...none, rgba: new Uint8Array(4) }], ['a none answer with a size', { ...none, width: 2 }],
    ['an ended answer with a seq', { ...none, state: 'ended', seq: 1 }], ['a base64 string for the bytes', { ...frame, rgba: 'AAAAAAAAAAA=' }], ['a regular array for the bytes', { ...frame, rgba: [0, 0, 0, 0, 0, 0, 0, 0] }],
    ['an unknown state', { ...none, state: 'playing' }], ['a ready-state word on a frame', { ...none, state: 'ready' }], ['schema 2', { ...frame, schemaVersion: 2 }]]) {
    await assert.rejects(asFrame(answer), refused, name);
  }
  const started = (answer) => call('stories.video', { storyRef: ref }, { schemaVersion: 1, ...answer });
  assert.deepEqual(await started({ state: 'ready', duration: 9000, width: 720, height: 405 }), { schemaVersion: 1, state: 'ready', duration: 9000, width: 720, height: 405 });
  for (const state of ['transport', 'decrypt', 'protected', 'failed', 'none']) assert.equal((await started({ state, duration: 0, width: 0, height: 0 })).state, state);
  for (const [name, answer] of [['ready with no duration', { state: 'ready', duration: 0, width: 2, height: 1 }], ['ready with a zero size', { state: 'ready', duration: 9000, width: 0, height: 1 }],
    ['ready past 10 minutes', { state: 'ready', duration: 600_001, width: 2, height: 1 }], ['ready over the edge', { state: 'ready', duration: 9000, width: 721, height: 1 }],
    ['a failure with a duration', { state: 'decrypt', duration: 9000, width: 0, height: 0 }], ['a failure with a size', { state: 'failed', duration: 0, width: 2, height: 1 }],
    ['the photo word `video`', { state: 'video', duration: 0, width: 0, height: 0 }], ['an unknown state', { state: 'playing', duration: 0, width: 0, height: 0 }]]) {
    await assert.rejects(started(answer), refused, name);
  }
  await assert.rejects(call('stories.playback', { storyRef: ref, action: 'play' }, { schemaVersion: 1, done: 'yes', paused: false, muted: false }), refused, 'a non-boolean');
  await assert.rejects(call('stories.playback', { storyRef: ref, action: 'play' }, { schemaVersion: 1, done: true, paused: false }), refused, 'a missing field');
});
