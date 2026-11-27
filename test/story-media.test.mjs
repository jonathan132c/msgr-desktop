// MSGR-23.13-DESKTOP (tests named MSGR-23.13): a story's photo or video through the PRODUCTION story-media.ts and stories.media
// boundary: the pointer's ciphertext fetched over the attachment routes (fake object store + routes, as the attachments
// harness's), digest verified BEFORE decryption, the chunked AEAD opened in memory and only then handed to the isolated
// decoder port (recorded) or, for a video, the isolated story video host (fixtures/stories/video-host.mjs: the shipped
// story-video.js over the production story-video.ts channel, only Chromium's <video> / canvas faked), media protection consulted
// before and after. Distinct states: transport vs decrypt vs none vs failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFile } from '../dist/main/attachments-codec.js';
import { dispatchCapability } from '../dist/main/security.js';
import { createStoriesViewer, videoIdleMs } from '../dist/main/stories-viewer.js';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { createStoryMedia } from '../dist/main/story-media.js';
import { videoFrameEdge } from '../dist/main/story-video.js';
import { storyState } from './fixtures/stories/state.mjs';
import { videoHosts } from './fixtures/stories/video-host.mjs';
import { hour, ids, now0, photoCanary, pngSignature, sealedPointer, story, titles, videoCanary, videoPlain } from './fixtures/stories/viewer-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const auth = { username: 'device', password: 'secret' };
function rig({ objects = new Map(), decode, authed = true, get, video = {} } = {}) {
  const decoded = [], fetched = [], held = [], loads = [];
  const hosts = videoHosts(video);
  const media = createStoryMedia({ auth: () => (authed ? auth : null), routes: { downloadUrl: async (_a, id) => { fetched.push(id); return `https://objects.test/${id}`; } },
    transfer: { get: get ?? (async (url, limit) => { const b = objects.get(url); if (!b || b.length > limit) throw new Error('transport'); return Buffer.from(b); }) },
    media: { view: async (plain) => {
      decoded.push(Buffer.from(plain)); held.push(plain);
      if (decode) return decode(plain);
      return { ok: true, view: { width: 2, height: 1, rgba: new Uint8Array(8).fill(7) } };
    } },
    // The production host over its channel; `loads` records the main-process plaintext buffer handed to load() (zeroed after).
    video: () => { const out = hosts.create(); return { ...out, load: (bytes) => { loads.push(bytes); return out.load(bytes); } }; } });
  return { media, decoded, fetched, held, objects, hosts: hosts.hosts, loads };
}
/** The viewer's idle stop on a controlled timer: `fire()` runs what is due. */
const idleTimer = () => {
  const due = new Set();
  return { due, timer: (fn) => { const t = { fn }; due.add(t); return () => due.delete(t); }, fire: () => { for (const t of [...due]) { due.delete(t); t.fn(); } } };
};
const viewerOver = (media, seed, protection = { revealAllowed: () => true }, idle = idleTimer()) => {
  const s = storyState({ seed, now: now0, titles });
  const viewer = createStoriesViewer({ stories: () => s.stories, members: () => [], now: () => s.clock.now, media, timer: idle.timer });
  const handlers = storiesViewerBoundary(() => viewer, () => protection, async () => {}, () => 0);
  const ref = s.stories.list()[0].ref;
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel,
    payload: channel === 'stories.media' ? { muted: false, paused: false, ...payload } : payload });
  return { s, ref, idle, viewer, call };
};
const photoOf = (objects, options) => story({ authorAci: ids.jonas, timestamp: now0 - hour, attachment: sealedPointer(objects, options), caption: 'Rooftop' });

test('MSGR-23.13 AC6 R4: a photo whose digest does not match answers decrypt, nothing is decrypted or decoded, and no plaintext crosses', async () => {
  const r = rig();
  const v = viewerOver(r.media, [photoOf(r.objects, { tamper: true })]);
  const answer = await v.call('stories.media', { ref: v.ref, index: 0 });
  assert.deepEqual(answer, { schemaVersion: 1, state: 'decrypt', width: 0, height: 0, rgba: '' });
  assert.equal(r.fetched.length, 1, 'fetched once');
  assert.deepEqual(r.decoded, [], 'the decoder never saw it: digest BEFORE decryption');
  assert.equal(JSON.stringify(answer).includes(photoCanary), false);
  assert.equal(JSON.stringify(v.s.store.ids('inbox').map((id) => v.s.store.get('inbox', id))).includes(photoCanary), false, 'nothing plaintext at rest');
});

test('MSGR-23.13 AC6 control: the scanner sees the canary when the photo really opens (the red-first check of the byte scan)', async () => {
  const r = rig();
  const v = viewerOver(r.media, [photoOf(r.objects)]);
  const answer = await v.call('stories.media', { ref: v.ref, index: 0 });
  assert.deepEqual([answer.state, answer.width, answer.height, Buffer.from(answer.rgba, 'base64').toString('hex')], ['ready', 2, 1, '07'.repeat(8)]);
  assert.equal(r.decoded.length, 1);
  assert.equal(r.decoded[0].includes(Buffer.from(photoCanary)), true, 'the byte scan finds the canary where it is: the plaintext handed to the worker');
  assert.equal(r.held[0].every((b) => b === 0), true, 'the plaintext is zeroed once decoded');
  assert.equal(JSON.stringify(answer).includes(photoCanary), false, 'only RGBA crosses');
});

test('MSGR-23.13 AC6: a transport failure is transport (distinct from decrypt), and so is no auth; asking again fetches again', async () => {
  const r = rig({ get: async () => { throw new Error('network down'); } });
  const v = viewerOver(r.media, [photoOf(r.objects)]);
  assert.equal((await v.call('stories.media', { ref: v.ref, index: 0 })).state, 'transport');
  assert.equal((await v.call('stories.media', { ref: v.ref, index: 0 })).state, 'transport');
  assert.equal(r.fetched.length, 2, 'nothing cached: a fresh fetch each time');
  const unauthed = rig({ authed: false });
  const w = viewerOver(unauthed.media, [photoOf(unauthed.objects)]);
  assert.equal((await w.call('stories.media', { ref: w.ref, index: 0 })).state, 'transport');
  assert.deepEqual(unauthed.fetched, [], 'no request without auth');
});

test('MSGR-23.13 AC6: a ciphertext that verifies but does not open, or a wrong length, is decrypt; a non-image is none; a failing worker is failed', async () => {
  // A wrong declared size: the digest matches, the length does not.
  const r = rig();
  const good = photoOf(r.objects), file = decodeFile(good.attachment);
  const resized = { ...good, attachment: { ...good.attachment, size: file.size + 1 } };
  const v = viewerOver(r.media, [resized]);
  assert.equal((await v.call('stories.media', { ref: v.ref, index: 0 })).state, 'decrypt');
  assert.deepEqual(r.decoded, []);
  // Opens, but is not an image by signature: never handed to the worker.
  const t = rig();
  const text = viewerOver(t.media, [photoOf(t.objects, { plain: Buffer.from('not an image at all, quartz') })]);
  assert.equal((await text.call('stories.media', { ref: text.ref, index: 0 })).state, 'none');
  assert.deepEqual(t.decoded, []);
  // The worker failing: failed (and the plaintext still zeroed).
  const w = rig({ decode: () => { throw new Error('worker exited'); } });
  const failing = viewerOver(w.media, [photoOf(w.objects)]);
  assert.equal((await failing.call('stories.media', { ref: failing.ref, index: 0 })).state, 'failed');
  assert.equal(w.held[0].every((b) => b === 0), true);
  // The worker refusing: none.
  const n = rig({ decode: () => ({ ok: false, reason: 'unsupported' }) });
  const refusing = viewerOver(n.media, [photoOf(n.objects)]);
  assert.equal((await refusing.call('stories.media', { ref: refusing.ref, index: 0 })).state, 'none');
});

test('MSGR-23.13: media protection is consulted BEFORE (nothing fetched) and AFTER (the pixels dropped) the decode', async () => {
  const r = rig();
  let allowed = false;
  const v = viewerOver(r.media, [photoOf(r.objects)], { revealAllowed: () => allowed });
  assert.deepEqual(await v.call('stories.media', { ref: v.ref, index: 0 }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  assert.deepEqual(r.fetched, [], 'protected first: nothing fetched');
  let checks = 0;
  const flip = viewerOver(r.media, [photoOf(r.objects)], { revealAllowed: () => (++checks === 1) });
  assert.deepEqual(await flip.call('stories.media', { ref: flip.ref, index: 0 }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  assert.equal(r.decoded.length, 1, 'decoded, then protected before anything crossed');
  allowed = true;
  assert.equal((await v.call('stories.media', { ref: v.ref, index: 0 })).state, 'ready');
});

const videoOf = (objects, options = {}) => story({ authorAci: ids.jonas, timestamp: now0 - hour,
  attachment: sealedPointer(objects, { plain: videoPlain(), contentType: 'video/mp4', duration: 9000, ...options }) });

test('MSGR-23.13 AC8: a video is fetched, digest-verified BEFORE decryption, decrypted in main and decoded ONLY in the isolated host; frames cross, the MP4 never does', async () => {
  const r = rig({ video: { videoWidth: 1080, videoHeight: 1920 } });
  const v = viewerOver(r.media, [videoOf(r.objects)]);
  const answer = await v.call('stories.media', { ref: v.ref, index: 0 });
  assert.equal(r.fetched.length, 1);
  assert.deepEqual(r.decoded, [], 'not the photo worker');
  assert.equal(r.hosts.length, 1);
  assert.equal(Buffer.from(await r.hosts[0].handed[0].arrayBuffer()).includes(Buffer.from(videoCanary)), true, 'the host got the decrypted MP4');
  assert.equal(r.loads[0].every((b) => b === 0), true, 'the main-process plaintext is zeroed once handed over');
  // Fit within the stage's long edge: a 1080 x 1920 source answers <= videoFrameEdge (700) RGBA frames.
  assert.deepEqual([answer.state, answer.width, answer.height], ['ready', 394, videoFrameEdge]);
  assert.equal(Buffer.from(answer.rgba, 'base64').length, 394 * videoFrameEdge * 4);
  assert.equal(JSON.stringify(answer).includes(videoCanary), false);
  assert.equal(r.hosts[0].audio(), 'audible', 'playing: its audio is the host\'s');
  // The same story asked again: the next frame from the same host, nothing fetched again.
  await v.call('stories.media', { ref: v.ref, index: 0, muted: true });
  assert.equal(r.fetched.length, 1); assert.equal(r.hosts.length, 1);
  assert.equal(r.hosts[0].audio(), 'muted', 'muted: the host\'s element');
  await v.call('stories.media', { ref: v.ref, index: 0, muted: true, paused: true });
  assert.equal(r.hosts[0].audio(), 'paused');
  assert.equal((await v.call('stories.story', { ref: v.ref, index: 0 })).duration, 9000);
  assert.equal(JSON.stringify(v.s.store.ids('inbox').map((id) => v.s.store.get('inbox', id))).includes(videoCanary), false, 'nothing plaintext at rest');
});

test('MSGR-23.13 AC6/AC8: a video whose digest does not match answers decrypt and no host is made; a transport failure is transport', async () => {
  const r = rig();
  const v = viewerOver(r.media, [videoOf(r.objects, { tamper: true })]);
  assert.equal((await v.call('stories.media', { ref: v.ref, index: 0 })).state, 'decrypt');
  assert.deepEqual(r.hosts, [], 'never decrypted, never handed to a host');
  const t = rig({ get: async () => { throw new Error('network down'); } });
  const w = viewerOver(t.media, [videoOf(t.objects)]);
  assert.equal((await w.call('stories.media', { ref: w.ref, index: 0 })).state, 'transport');
  assert.deepEqual(t.hosts, []);
});

test('MSGR-23.13 AC8: one video host at a time: leaving the story, protection, stopVideo or no ask for videoIdleMs stops it', async () => {
  const r = rig();
  const v = viewerOver(r.media, [videoOf(r.objects), story({ authorAci: ids.jonas, timestamp: now0 - hour + 1000, text: { body: 'Next.', background: '#3E6B14', font: 'display' } })]);
  await v.call('stories.media', { ref: v.ref, index: 0 });
  await v.call('stories.story', { ref: v.ref, index: 1 });
  assert.equal(r.hosts[0].stopped, true, 'showing another story silences it at once');
  await v.call('stories.media', { ref: v.ref, index: 0 });
  assert.equal(r.hosts.length, 2);
  v.idle.fire();
  assert.equal(r.hosts[1].stopped, true, 'nobody asked for videoIdleMs: stopped');
  await v.call('stories.media', { ref: v.ref, index: 0 });
  v.viewer.stopVideo();
  assert.equal(r.hosts[2].stopped, true);
  let allowed = true;
  const p = viewerOver(r.media, [videoOf(r.objects)], { revealAllowed: () => allowed });
  await p.call('stories.media', { ref: p.ref, index: 0 });
  allowed = false;
  assert.equal((await p.call('stories.media', { ref: p.ref, index: 0 })).state, 'protected');
  assert.equal(r.hosts[3].stopped, true, 'protected: no pixels and no sound');
  assert.equal(videoIdleMs, 750);
});

test('MSGR-23.13 AC8: stories.media refuses a request without boolean muted / paused', async () => {
  const r = rig();
  const v = viewerOver(r.media, [videoOf(r.objects)]);
  await assert.rejects(v.call('stories.media', { ref: v.ref, index: 0, muted: 'yes' }));
  assert.deepEqual(r.fetched, []);
});

test('MSGR-23.13: one view at a time (single-flight): a second ask starts only after the first settled', async () => {
  let release, entered = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const r = rig({ decode: async () => { entered++; await gate; return { ok: true, view: { width: 1, height: 1, rgba: new Uint8Array(4) } }; } });
  const v = viewerOver(r.media, [photoOf(r.objects)]);
  const first = v.call('stories.media', { ref: v.ref, index: 0 }), second = v.call('stories.media', { ref: v.ref, index: 0 });
  for (let i = 0; i < 50 && entered === 0; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(entered, 1);
  assert.equal(r.fetched.length, 1, 'the second has not even fetched');
  release();
  assert.equal((await first).state, 'ready'); assert.equal((await second).state, 'ready');
  assert.equal(r.fetched.length, 2);
  assert.equal(pngSignature.length, 8);
});
