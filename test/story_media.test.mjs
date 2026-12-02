import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { attachmentRoutes } from '../dist/main/attachment-ports.js';
import { openChunks, sealChunked, sealedLength } from '../dist/main/attachments-codec.js';
import { createMediaDecoder, mediaWorkerEnv, utilityChannel } from '../dist/main/media-decoder.js';
import { storyMedia } from '../dist/main/story-media.js';
import { dispatchCapability } from '../dist/main/security.js';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { jpegFixture, pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { within } from './fixtures/settings/settings-ui.mjs';

const entrypoint = 'file:///app/dist/renderer/index.html';
const id = '77777777-7777-4777-8777-777777777777';
const url = 'https://example.org/fixture?signature=sealed';
const auth = { aci: id, deviceId: 2, authPassword: 'private-fixture' };
const key = Buffer.alloc(32, 0x9b), nonce = Buffer.alloc(12, 0xf1);
const hash = (bytes) => createHash('sha256').update(bytes).digest('base64');
const blank = (state) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '', duration: 0, position: 0 });

async function fixture({ plain = jpegFixture(), size = plain.length, contentType = 'image/jpeg', mutate = () => {}, digestMatches = true,
  routeStatus = 200, transferFails = false, decoder, hold } = {}) {
  const calls = [], owned = [];
  const sealed = sealChunked(key, nonce, plain);
  const originalDigest = hash(sealed);
  mutate(sealed);
  const { stories } = storyState({ members: () => [{ aci: id, row: { kind: 'direct' } }],
    seed: [{ ...storedStory({ authorAci: id, timestamp: 1_800_000_000_000 }), text: null,
    attachment: { attachmentId: id, contentType, viewOnce: false, size, key: key.toString('base64'), nonce: nonce.toString('base64'),
      digest: digestMatches ? hash(sealed) : originalDigest } }] });
  const routes = attachmentRoutes(async (method, path, token, body) => {
    calls.push('download-url');
    assert.deepEqual([method, path, token, body], ['GET', `/v1/attachments/${id}/download-url`, auth, undefined]);
    return { status: routeStatus, body: Buffer.from(JSON.stringify({ downloadUrl: url })) };
  });
  const media = storyMedia({ auth: () => auth, routes, transfer: { get: async (target, limit, signal) => {
    calls.push('signed-get');
    assert.equal(target, url);
    assert.equal(limit, sealedLength(size));
    if (transferFails) throw new Error('fixture transfer failure');
    if (hold) await hold(signal);
    return sealed;
  } }, decoder: { view: async (input, signal) => {
    calls.push('decode'); owned.push(input);
    assert.deepEqual(input, plain);
    return decoder ? decoder.view(input, signal) : { ok: false, reason: 'not-image' };
  } }, open: function* (key, nonce, data) {
    calls.push('native-open'); owned.push(key, nonce);
    for (const chunk of openChunks(key, nonce, data)) { owned.push(chunk); yield chunk; }
  } });
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true, media });
  const call = (channel, payload) => dispatchCapability(viewer.handlers, { channel, payload, senderUrl: entrypoint, entrypoint });
  const request = { ref: stories.list()[0].ref, index: 0 };
  await call('stories.open', request);
  await call('stories.story', request);
  return { calls, sealed, owned, viewer, read: () => call('stories.media', { ...request, muted: true, paused: false }) };
}

test('failed download-url and failed bounded signed GET both stop before digest verification', async () => {
  const route = await fixture({ routeStatus: 500 });
  assert.deepEqual(await route.read(), blank('transport'));
  assert.deepEqual(route.calls, ['download-url']);
  const transfer = await fixture({ transferFails: true });
  assert.deepEqual(await transfer.read(), blank('transport'));
  assert.deepEqual(transfer.calls, ['download-url', 'signed-get']);
});

test('unsupported photo or video formats and MP4 above 64 MiB are refused before download', async () => {
  for (const pointer of [{ contentType: 'image/gif' }, { contentType: 'video/webm' },
    { contentType: 'video/mp4', size: 64 * 1_048_576 + 1 }]) {
    const f = await fixture(pointer);
    assert.deepEqual(await f.read(), blank('decode'));
    assert.deepEqual(f.calls, []);
  }
});

test('successful signed GET with a mismatched digest never opens native AEAD or returns pixels', async () => {
  const f = await fixture({ mutate: (sealed) => { sealed[0] ^= 1; }, digestMatches: false });
  assert.deepEqual(await f.read(), blank('decrypt'));
  assert.deepEqual(f.calls, ['download-url', 'signed-get']);
  assert.ok(f.sealed.every((b) => b === 0));
});

test('a matching digest cannot authorize a signed GET shorter than the declared sealed length', async () => {
  const plain = jpegFixture();
  const f = await fixture({ plain, size: plain.length + 1 });
  assert.deepEqual(await f.read(), blank('decrypt'));
  assert.deepEqual(f.calls, ['download-url', 'signed-get']);
  assert.ok(f.sealed.every((byte) => byte === 0));
});

test('matching digest with a corrupt final AEAD tag erases the previous chunk and never decodes', async () => {
  const f = await fixture({ plain: Buffer.alloc(1_048_577, 0x9b), mutate: (sealed) => { sealed[sealed.length - 1] ^= 1; } });
  assert.deepEqual(await f.read(), blank('decrypt'));
  assert.deepEqual(f.calls, ['download-url', 'signed-get', 'native-open']);
  assert.equal(f.owned.length, 3, 'one plaintext chunk opened before the second tag failed');
  for (const bytes of [f.sealed, ...f.owned]) assert.ok(bytes.every((b) => b === 0));
});

test('real isolated JPEG and PNG decode returns only exact RGBA and erases main input', async () => {
  let child;
  const decoder = createMediaDecoder(() => {
    child = fork(new URL('./fixtures/attachments/worker-host.mjs', import.meta.url), [], {
      env: mediaWorkerEnv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    return utilityChannel({ postMessage: (message) => child.send(message), on: (event, fn) => child.on(event, fn), kill: () => child.kill() });
  });
  try {
    for (const [plain, contentType] of [[jpegFixture(), 'image/jpeg'], [pngFixture(), 'image/png']]) {
      const f = await fixture({ plain, contentType, decoder });
      const shown = await f.read();
      assert.equal(shown.state, 'photo');
      assert.equal(Buffer.from(shown.rgba, 'base64').length, shown.width * shown.height * 4);
      assert.deepEqual(f.calls, ['download-url', 'signed-get', 'native-open', 'decode']);
      for (const bytes of [f.sealed, ...f.owned]) assert.ok(bytes.every((b) => b === 0));
    }
  } finally {
    const exited = child && once(child, 'exit');
    decoder.stop();
    if (exited && child.exitCode === null && child.signalCode === null) await within(exited, 'story photo worker exits');
  }
});

test('protection aborts a held read and erases a late transfer without disclosing pixels', async () => {
  let enter, release;
  const entered = new Promise((resolve) => { enter = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture({ hold: async (signal) => { enter(signal); await gate; } });
  const work = f.read();
  try {
    const signal = await within(entered, 'signed GET entered');
    f.viewer.protect();
    assert.equal(signal.aborted, true);
  } finally { release(); }
  assert.deepEqual(await within(work, 'protected signed GET settles'), blank('protected'));
  assert.deepEqual(f.calls, ['download-url', 'signed-get']);
  assert.ok(f.sealed.every((b) => b === 0));
});

test('switching stories erases the held photo input immediately and discards the late decoded pixels', async () => {
  let enter, release;
  const entered = new Promise((resolve) => { enter = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const rgba = new Uint8Array(8).fill(239);
  const f = await fixture({ decoder: { view: async (input, signal) => {
    enter({ input, signal });
    await gate;
    return { ok: true, view: { width: 2, height: 1, rgba } };
  } } });
  const reading = f.read();
  try {
    const { input, signal } = await within(entered, 'photo decode received plaintext');
    assert.ok(input.some((b) => b !== 0));
    f.viewer.close();
    assert.equal(signal.aborted, true);
    assert.ok(input.every((b) => b === 0));
  } finally { release(); }
  assert.deepEqual(await within(reading, 'late decode is discarded'), blank('protected'));
  assert.ok(rgba.every((b) => b === 0));
});
