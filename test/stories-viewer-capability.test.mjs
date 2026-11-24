// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the six story viewer capabilities in the PRODUCTION registry (security.ts), the
// preload's channel list and main.ts's composition: exact schemas with no identifier, key or URL field, whole-call refusals
// before the boundary, and the wiring (the same stories service, the attachment routes, the one media protection, the
// shell.openExternal opener and the chat list resolver).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability, mayRequest, validateCapabilityRequest } from '../dist/main/security.js';
import * as boundaryModule from '../dist/main/stories-viewer-boundary.js';
import * as viewerModule from '../dist/main/stories-viewer.js';
import { launchSources } from './probe/evidence.mjs';
import { layoutSources } from './layout/evidence.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const channels = ['stories.open', 'stories.story', 'stories.view', 'stories.media', 'stories.openLink', 'stories.chat'];

test('MSGR-23.13: the registry gains exactly the six viewer channels, newest last, with no aci, group id, timestamp, key, pointer or URL field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-6), channels);
  assert.deepEqual(capabilities['stories.open'], { request: { ref: 'string' }, response: { schemaVersion: 'number', opened: 'boolean', count: 'number', index: 'number' } });
  assert.deepEqual(capabilities['stories.story'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', name: 'string',
    meta: 'string', position: 'number', total: 'number', kind: 'string', body: 'string', background: 'string', font: 'string', caption: 'string', linkHost: 'string' } });
  assert.deepEqual(capabilities['stories.view'], { request: { index: 'number' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(capabilities['stories.media'], { request: { index: 'number' }, response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string',
    durationMs: 'number', video: 'string' } });
  assert.deepEqual(capabilities['stories.openLink'], { request: { index: 'number' }, response: { schemaVersion: 'number', opened: 'boolean' } });
  assert.deepEqual(capabilities['stories.chat'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', chatRef: 'string' } });
  for (const channel of channels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|groupId|key|timestamp|pointer|digest|nonce|url|path|id$/i, `${channel}.${field}`);
    }
  }
  assert.deepEqual(Object.keys(boundaryModule), ['minOpenIntervalMs', 'storiesViewerBoundary']);
  assert.equal(boundaryModule.minOpenIntervalMs, 1000);
  assert.deepEqual(Object.keys(viewerModule).sort(), ['chatOfMembers', 'maxStoryVideoBytes', 'openSession', 'storyKind', 'storyMeta', 'storyPicture', 'storyVideo']);
  assert.equal(viewerModule.maxStoryVideoBytes, 32 * 1_048_576);
});

test('MSGR-23.13: malformed requests are refused whole before the boundary is reached', async () => {
  let reached = 0;
  const handlers = boundaryModule.storiesViewerBoundary({ stories: () => { reached++; return null; }, now: () => 0, monotonic: () => 0,
    media: { store: () => null, auth: () => null, routes: { downloadUrl: async () => '' }, transfer: { get: async () => Buffer.alloc(0) }, media: { view: async () => ({ ok: false, reason: 'not-image' }) } },
    protection: () => ({ revealAllowed: () => true }), open: async () => { reached++; }, chatOf: () => { reached++; return null; } });
  for (const [channel, payload] of [['stories.open', {}], ['stories.open', { ref: 1 }], ['stories.open', { ref: 'a'.repeat(32), url: 'https://x' }], ['stories.story', { index: '0' }],
    ['stories.view', {}], ['stories.media', { index: 0, messageRef: '' }], ['stories.openLink', { url: 'https://example.org' }], ['stories.chat', { aci: 'x' }]]) {
    assert.equal(validateCapabilityRequest(channel, payload).ok, false, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload }), /capability refused/);
  }
  assert.equal(reached, 0, 'no refused request reaches the boundary');
  // Valid shapes the boundary itself refuses whole: a malformed ref, a non-integer or negative index.
  for (const [channel, payload] of [['stories.open', { ref: 'not-a-ref' }], ['stories.story', { index: 0.5 }], ['stories.media', { index: -1 }], ['stories.openLink', { index: Number.NaN }]]) {
    await assert.rejects(dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload }), /capability refused/, channel);
  }
  // A foreign sender is refused before validation.
  await assert.rejects(dispatchCapability(handlers, { senderUrl: 'https://evil.example/', entrypoint: entry, channel: 'stories.open', payload: { ref: 'a'.repeat(32) } }), /capability refused/);
  // Without a service (unlinked) every call answers the empty form.
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('stories.open', { ref: 'a'.repeat(32) }), { schemaVersion: 1, opened: false, count: 0, index: 0 });
  assert.deepEqual(await call('stories.media', { index: 0 }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', durationMs: 0, video: '' });
  assert.deepEqual(await call('stories.openLink', { index: 0 }), { schemaVersion: 1, opened: false });
});

test('MSGR-23.13: the preload, the registry and main.ts serve the same six channels; main.ts composes the viewer over the production ports', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'stories\.status', 'stories\.list', 'stories\.setEnabled',\n {2}'stories\.open', 'stories\.story', 'stories\.view', 'stories\.media', 'stories\.openLink', 'stories\.chat'\]\);/);
  assert.match(main, /import \{ storiesViewerBoundary \} from '\.\/stories-viewer-boundary\.js';/);
  const composed = main.slice(main.indexOf('...storiesViewerBoundary('), main.indexOf('}) }));', main.indexOf('...storiesViewerBoundary(')));
  assert.match(composed, /stories: \(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? stories : null\)/, 'the ONE stories service, only while linked');
  assert.match(composed, /media: \{ store: \(\) => openStore, auth: deviceAuth, transfer: signedTransfer\(\), media,/, 'the open store, device auth, the signed transfer and the isolated worker');
  assert.match(composed, /routes: attachmentRoutes\(observingCompat\(httpsAuthed\(deliveryOrigin/, 'the MSGR-14.10-DESKTOP attachment routes');
  assert.match(composed, /protection: \(\) => protection, open: \(url\) => shell\.openExternal\(url\)/, 'the one media protection and the OS browser');
  assert.match(composed, /chatOf: \(aci, groupId\) => chatOfMembers\(chats\.members\(\), aci, groupId\)/, 'the chat list\'s current rows');
  assert.match(composed, /monotonic: \(\) => performance\.now\(\)/);
  for (const file of ['src/main/stories-viewer.ts', 'src/main/stories-viewer-boundary.ts', 'src/renderer/stories-viewer.js', 'src/renderer/stories-viewer.css', 'src/main/video-metadata.ts']) {
    assert.ok(launchSources.includes(file), `${file} must invalidate retained launch evidence when changed`);
  }
  for (const file of ['src/renderer/stories-viewer.js', 'src/renderer/stories-viewer.css']) assert.ok(layoutSources.includes(file), `${file} is in the layout digest`);
});

test('MSGR-23.13 AC10: the renderer gains no filesystem or network authority: only media-src gains blob:, the request filter is unchanged', async () => {
  const html = await read('src/renderer/index.html');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'");
  assert.equal(mayRequest('blob:file:///x', 'file:///app/dist/renderer/'), false, 'the main-process request filter still refuses blob:');
  const source = await read('src/renderer/stories-viewer.js');
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|EventSource|localStorage|indexedDB|require\(|process\./);
  // The one blob: URL is minted from the bytes stories.media answered, for the video element only, and revoked when dropped.
  assert.deepEqual([...source.matchAll(/URL\.createObjectURL\(([^)]*\))\)/g)].map((m) => m[1]), ["new Blob([bytes], { type: 'video/mp4' })"]);
  assert.equal([...source.matchAll(/URL\.revokeObjectURL\(/g)].length, 1);
  assert.match(source, /ui\.video\.src = videoUrl;/);
});
