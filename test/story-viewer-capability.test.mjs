// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the registry, preload and composition pins of the story viewer's five channels
// (stories-security.ts spread into security.ts's ONE registry), their whole-call request refusals and the dispatcher's
// response re-derivation (an off-shape or identifier-carrying answer never reaches the renderer), through the PRODUCTION
// dispatcher over fixtures/stories/viewer.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { storyViewerCapabilities } from '../dist/main/stories-security.js';
import { entry, stored, viewerState } from './fixtures/stories/viewer.mjs';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = { message: 'capability refused' };
const channels = ['stories.open', 'stories.view', 'stories.markViewed', 'stories.media', 'stories.openLink'];
const hour = 3_600_000, now = 1_800_000_000_000, mara = '11111111-1111-4111-8111-111111111111';

test('MSGR-23.13: the registry gains exactly the five viewer channels, newest last: opaque refs in; display text, closed words and pixels out', async () => {
  assertRegistryRun(capabilities, channels, 'the five viewer channels, contiguous and in order');
  for (const channel of channels) assert.deepEqual(capabilities[channel], storyViewerCapabilities[channel], `${channel} is spread unchanged`);
  assert.deepEqual(capabilities['stories.open'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', name: 'string', count: 'number', start: 'number' } });
  assert.deepEqual(capabilities['stories.view'].request, { ref: 'string', index: 'number' });
  assert.deepEqual(Object.keys(capabilities['stories.view'].response), ['schemaVersion', 'found', 'storyRef', 'kind', 'body', 'background', 'font', 'caption', 'subtitle',
    'position', 'total', 'duration', 'hasLink', 'viewed', 'chatRef', 'replyName', 'canReply']); // MSGR-23.7-DESKTOP widened it with the reply field's placeholder and gate
  assert.deepEqual(capabilities['stories.markViewed'], { request: { storyRef: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(capabilities['stories.media'], { request: { storyRef: 'string' }, response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' } });
  assert.deepEqual(capabilities['stories.openLink'], { request: { storyRef: 'string' }, response: { schemaVersion: 'number', opened: 'boolean' } });
  for (const channel of channels) {
    const fields = [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)].join(' ');
    assert.doesNotMatch(fields, /aci|timestamp|url|key|pointer|digest|groupId|pin/i, `${channel} carries no identifier, URL or key field`);
  }
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assertPreloadRun(preload, channels, 'the preload bridges the five viewer channels together');
  assert.match(main, /\.\.\.storyViewerBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? storyViewer : null\)\),/);
  assert.match(main, /open: \(url\) => shell\.openExternal\(url\), monotonic: \(\) => performance\.now\(\)/, 'the MSGR-14.15 opener and the monotonic throttle clock');
});

test('MSGR-23.13: malformed, extra or foreign requests are refused whole and never reach the viewer', async () => {
  const v = viewerState({ now, seed: [stored({ authorAci: mara, timestamp: now - hour, link: 'https://example.org/a' })] });
  const ref = v.stories.list()[0].ref, s = await v.call('stories.view', { ref, index: 0 });
  const bad = [
    ['stories.open', { ref: 'x' }], ['stories.open', { ref: ref.toUpperCase() }], ['stories.open', { ref, authorAci: mara }], ['stories.open', {}],
    ['stories.view', { ref, index: -1 }], ['stories.view', { ref, index: 500 }], ['stories.view', { ref, index: 0.5 }], ['stories.view', { ref, index: '0' }],
    ['stories.markViewed', { storyRef: `${mara}.${now - hour}` }], ['stories.markViewed', { storyRef: s.storyRef, timestamp: now }],
    ['stories.media', { storyRef: '' }], ['stories.openLink', { storyRef: s.storyRef, url: 'https://evil.example/' }]];
  for (const [channel, payload] of bad) await assert.rejects(v.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
  for (const channel of channels) {
    await assert.rejects(dispatchCapability({}, { senderUrl: 'https://example.com/', entrypoint: entry, channel, payload: { storyRef: s.storyRef, ref, index: 0 } }), refused, `${channel} foreign sender`);
  }
  assert.deepEqual([v.downloads.length, v.opened.length, (await v.call('stories.view', { ref, index: 0 })).viewed], [0, 0, false], 'nothing was fetched, opened or marked');
});

test('MSGR-23.13: the dispatcher re-derives every answer: off-shape, inconsistent or identifier-carrying answers are refused', async () => {
  const call = (channel, payload, answer) => dispatchCapability({ [channel]: () => answer }, { senderUrl: entry, entrypoint: entry, channel, payload });
  const story = { schemaVersion: 1, found: true, storyRef: 'a'.repeat(32), kind: 'text', body: 'b', background: '#3E6B14', font: 'display', caption: '', subtitle: '1 h ago · 1 of 1',
    position: 1, total: 1, duration: 5000, hasLink: false, viewed: false, chatRef: '', replyName: 'Reply to Mara…', canReply: true };
  const view = (patch) => call('stories.view', { ref: 'b'.repeat(32), index: 0 }, { ...story, ...patch });
  assert.deepEqual(await view({}), story, 'a well-formed answer passes');
  for (const patch of [{ kind: 'audio' }, { font: 'serif' }, { background: '#FFFFFF' }, { background: 'url(https://evil.example/x)' }, { background: '' }, { position: 2 }, { position: 0 }, { duration: 0 }, { duration: 600_001 },
    { storyRef: mara }, { chatRef: mara }, { schemaVersion: 2 }, { found: false }, { kind: 'photo' }, { body: 'x'.repeat(65_537) }]) {
    await assert.rejects(view(patch), refused, JSON.stringify(patch));
  }
  const media = (answer) => call('stories.media', { storyRef: 'a'.repeat(32) }, { schemaVersion: 1, ...answer });
  assert.equal((await media({ state: 'ready', width: 1, height: 1, rgba: Buffer.alloc(4).toString('base64') })).state, 'ready');
  for (const answer of [{ state: 'decrypt', width: 1, height: 1, rgba: 'AAAAAA==' }, { state: 'ready', width: 2, height: 1, rgba: Buffer.alloc(4).toString('base64') },
    { state: 'ready', width: 1601, height: 1, rgba: Buffer.alloc(6404).toString('base64') }, { state: 'plaintext', width: 0, height: 0, rgba: '' }]) {
    await assert.rejects(media(answer), refused, `a failure carries no pixels; ready pixels match their size: ${answer.state} ${answer.width}`);
  }
  await assert.rejects(call('stories.open', { ref: 'b'.repeat(32) }, { schemaVersion: 1, found: true, name: 'M', count: 2, start: 2 }), refused, 'start inside the row');
  await assert.rejects(call('stories.open', { ref: 'b'.repeat(32) }, { schemaVersion: 1, found: false, name: 'M', count: 0, start: 0 }), refused, 'a not-found answer is empty');
});
