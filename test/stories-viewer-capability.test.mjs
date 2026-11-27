// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the six story viewer capabilities: registry, preload and composition pins, whole-
// call refusals through the production dispatcher, no identifier or URL in any answer, and the link opener's re-derivation and
// throttle (the links-capability.test.mjs model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { createStoriesViewer } from '../dist/main/stories-viewer.js';
import * as boundaryModule from '../dist/main/stories-viewer-boundary.js';
import { storyState } from './fixtures/stories/state.mjs';
import { hour, ids, maraSeed, now0, story, textOf, titles, unionSeed } from './fixtures/stories/viewer-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/index.html';
const channels = ['stories.open', 'stories.story', 'stories.view', 'stories.media', 'stories.openLink', 'stories.chat'];
function rig(seed = [...maraSeed(), ...unionSeed()], { open } = {}) {
  const s = storyState({ seed, now: now0, titles }), opened = [], clock = { now: 10_000 };
  const viewer = createStoriesViewer({ stories: () => s.stories, members: () => [], now: () => s.clock.now,
    media: { view: async () => ({ state: 'none', view: null }), video: async () => ({ state: 'none', output: null, meta: null }) }, timer: () => () => undefined });
  const handlers = boundaryModule.storiesViewerBoundary(() => viewer, () => ({ revealAllowed: () => true }), open ?? (async (url) => { opened.push(url); }), () => clock.now);
  const call = (channel, payload, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });
  return { s, call, opened, clock, ref: (name) => s.stories.list().find((r) => r.name === name).ref };
}

test('MSGR-23.13: the registry gains exactly the six story viewer channels, newest last: a row ref (+ an index) in; no aci, id, url, key or timestamp field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-6), channels);
  const at = { ref: 'string', index: 'number' };
  assert.deepEqual(capabilities['stories.open'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', name: 'string', count: 'number', index: 'number' } });
  assert.deepEqual(capabilities['stories.story'], { request: at, response: { schemaVersion: 'number', found: 'boolean', kind: 'string', body: 'string', background: 'string',
    font: 'string', caption: 'string', link: 'boolean', age: 'string', index: 'number', total: 'number', duration: 'number', group: 'boolean' } });
  assert.deepEqual(capabilities['stories.view'], { request: at, response: { schemaVersion: 'number', done: 'boolean' } });
  // The renderer's mute / pause flags ride on the frame ask, so M and Space reach the isolated video host's audio.
  assert.deepEqual(capabilities['stories.media'], { request: { ...at, muted: 'boolean', paused: 'boolean' }, response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' } });
  assert.deepEqual(capabilities['stories.openLink'], { request: at, response: { schemaVersion: 'number', opened: 'boolean' } });
  assert.deepEqual(capabilities['stories.chat'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', chatRef: 'string' } });
  for (const c of channels) {
    for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
      assert.doesNotMatch(field, /aci|uuid|group(?!$)|url|href|path|key|^id$|timestamp|author|pointer|digest|nonce/i, `${c}.${field}`);
    }
  }
  assert.deepEqual(Object.keys(boundaryModule), ['minStoryOpenMs', 'storiesViewerBoundary']);
});

test('MSGR-23.13: the preload bridges the six channels; main.ts composes the viewer, its media and the boundary into the one table', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'stories\.open', 'stories\.story', 'stories\.view', 'stories\.media', 'stories\.openLink', 'stories\.chat'\]\);/);
  assert.match(main, /const storyMedia = createStoryMedia\(\{ auth: /);
  assert.match(main, /const storiesViewer = createStoriesViewer\(\{ stories: \(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? stories : null\), members: \(\) => chats\.members\(\),/);
  assert.match(main, /\.\.\.storiesViewerBoundary\(\(\) => storiesViewer, \(\) => protection, \(url\) => shell\.openExternal\(url\), \(\) => performance\.now\(\)\)/);
  assert.match(main, /storyMedia\.stop\(\)/, 'stopped on quit');
  // The viewer path holds no sender: neither the service nor its media composition names a send, outbox or account-sync port.
  for (const file of ['src/main/stories-viewer.ts', 'src/main/story-media.ts', 'src/main/stories-viewer-boundary.ts']) {
    const source = await read(file);
    assert.doesNotMatch(source, /sendNow\(|enqueue\(|\.outbox\(|mailbox|emit\(|sendReceipt|sendAttachment|console\./, file);
  }
});

test('MSGR-23.13: malformed refs and indexes, extra fields and a foreign sender are refused whole before the viewer runs', async () => {
  const r = rig(), ref = r.ref('Mara Okafor');
  for (const [channel, payload] of [['stories.open', {}], ['stories.open', { ref: 'nope' }], ['stories.open', { ref, extra: 1 }], ['stories.story', { ref, index: -1 }],
    ['stories.story', { ref, index: 1.5 }], ['stories.story', { ref, index: '1' }], ['stories.view', { ref: 'A'.repeat(32), index: 0 }], ['stories.media', { ref }],
    ['stories.media', { ref, index: 0 }], ['stories.media', { ref, index: 0, muted: 1, paused: false }],
    ['stories.openLink', { ref, index: 0, url: 'https://evil.example' }], ['stories.chat', { ref: ref.toUpperCase() }]]) {
    await assert.rejects(r.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
  }
  await assert.rejects(r.call('stories.open', { ref }, 'https://evil.example/'), /capability refused/);
  assert.equal(r.s.stories.revision(), 0, 'nothing viewed');
});

test('MSGR-23.13: a forged, stale or unknown ref answers not found (and nothing is viewed); answers carry no aci, group id or timestamp', async () => {
  const r = rig(), forged = 'e'.repeat(32);
  assert.deepEqual(await r.call('stories.open', { ref: forged }), { schemaVersion: 1, found: false, name: '', count: 0, index: 0 });
  assert.equal((await r.call('stories.story', { ref: forged, index: 0 })).found, false);
  assert.deepEqual(await r.call('stories.view', { ref: forged, index: 0 }), { schemaVersion: 1, done: false });
  assert.deepEqual(await r.call('stories.media', { ref: forged, index: 0, muted: false, paused: false }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
  await assert.rejects(r.call('stories.openLink', { ref: forged, index: 0 }), /capability refused/, 'no link: refused whole, the opener uncalled');
  assert.deepEqual(r.opened, []);
  const answers = [];
  for (const name of ['Mara Okafor', 'Tenants Union']) {
    const ref = r.ref(name);
    answers.push(await r.call('stories.open', { ref }));
    for (let index = 0; index < 3; index++) answers.push(await r.call('stories.story', { ref, index }));
    answers.push(await r.call('stories.chat', { ref }));
  }
  const text = JSON.stringify(answers);
  for (const secret of [ids.mara, ids.organizer, ids.union, String(now0 - 2 * hour), 'https://example.org/seedlings']) assert.equal(text.includes(secret), false, secret);
  // Another launch's ref (a fresh HMAC key) names nothing here.
  const other = rig();
  assert.equal((await r.call('stories.open', { ref: other.ref('Mara Okafor') })).found, false);
});

test('MSGR-23.13 AC8: stories.openLink opens exactly the stored https link once per second; a story without one, or a hostile one, opens nothing', async () => {
  const r = rig(), ref = r.ref('Mara Okafor');
  await assert.rejects(r.call('stories.openLink', { ref, index: 1 }), /capability refused/, 'no link on this story');
  assert.deepEqual(await r.call('stories.openLink', { ref, index: 2 }), { schemaVersion: 1, opened: true });
  assert.deepEqual(r.opened, ['https://example.org/seedlings']);
  assert.deepEqual(await r.call('stories.openLink', { ref, index: 2 }), { schemaVersion: 1, opened: false }, 'throttled');
  r.clock.now += 1000;
  assert.deepEqual(await r.call('stories.openLink', { ref, index: 2 }), { schemaVersion: 1, opened: true });
  assert.equal(r.opened.length, 2);
  // A stored link the URL grammar refuses (credentials) never reaches the opener; a failing opener answers false.
  const hostile = rig([story({ authorAci: ids.mara, timestamp: now0 - hour, text: textOf('x'), link: 'https://user:pass@example.org/' })]);
  await assert.rejects(hostile.call('stories.openLink', { ref: hostile.ref('Mara Okafor'), index: 0 }), /capability refused/);
  assert.equal((await hostile.call('stories.story', { ref: hostile.ref('Mara Okafor'), index: 0 })).link, false, 'no chip offered for it');
  assert.deepEqual(hostile.opened, []);
  const failing = rig(undefined, { open: async () => { throw new Error('no browser'); } });
  assert.deepEqual(await failing.call('stories.openLink', { ref: failing.ref('Mara Okafor'), index: 2 }), { schemaVersion: 1, opened: false });
});

test('MSGR-23.13: without a service (unlinked) every channel answers the empty form', async () => {
  const handlers = boundaryModule.storiesViewerBoundary(() => null, () => ({ revealAllowed: () => true }), async () => { throw new Error('unused'); }, () => 0);
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  const ref = 'a'.repeat(32);
  assert.equal((await call('stories.open', { ref })).found, false);
  assert.equal((await call('stories.story', { ref, index: 0 })).found, false);
  assert.equal((await call('stories.view', { ref, index: 0 })).done, false);
  assert.equal((await call('stories.media', { ref, index: 0, muted: false, paused: false })).state, 'none');
  assert.equal((await call('stories.chat', { ref })).found, false);
  await assert.rejects(call('stories.openLink', { ref, index: 0 }), /capability refused/);
});
