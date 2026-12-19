// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer's main-process side through the PRODUCTION path.
// AC4 runs over fixtures/messages/harness.mjs: main.ts's message path on a real encrypted store, Alice's stories arriving as
// real libsignal envelopes tagged `story`, stories.ts composed as main.ts composes it, and the viewer + its boundary behind the
// production dispatcher; the relay is the harness's fake network edge, whose every request (and the outbox) is counted.
// The media / link cases run over fixtures/stories/viewer.mjs (production stories.ts + viewer + dispatcher; the download,
// media worker, protection and opener are recorded fakes). Every wait is on a production settled() signal or an awaited call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { storiesNamespace, storyRecordId } from '../dist/main/stories.js';
import { createStoryViewer } from '../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { entry, sealedPhoto, stored, viewerState } from './fixtures/stories/viewer.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';

const hour = 3_600_000, now = 1_800_000_000_000;
const mara = '11111111-1111-4111-8111-111111111111';
const textStory = (timestamp, body) => ({ v: 1, kind: 'story', timestamp, text: { body, background: '#1F5F8B', font: 'display' } });
const refused = { message: 'capability refused' };

test('MSGR-23.13 AC4: showing a story marks it viewed locally and ZERO envelopes reach the relay or the outbox', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1);
    await f.pairWith(a);
    const at = f.h.clock.now;
    for (const [i, body] of ['quartz-one', 'First tomatoes of the year. Bring a bag Saturday.', 'quartz-three'].entries()) {
      await f.deliver([await f.frame(a, textStory(at - (3 - i) * hour, body), { type: 'story' })]);
    }
    await f.settled('stories received');
    const viewer = createStoryViewer({ stories: () => f.stories, now: () => f.h.clock.now, members: () => f.h.chats.members(), video: fakeVideoHost().video, media: { view: async () => assert.fail('no media') },
      download: async () => assert.fail('no download'), allowed: () => true, open: async () => assert.fail('no open'), monotonic: () => 0 });
    const handlers = { ...f.handlers, ...storyViewerBoundary(() => viewer) };
    const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
    const status = await call('stories.status', {});
    const row = await call('stories.list', { index: 0 });
    const mailbox = () => { const h = f.h.mailbox.history(); return (h.pending?.length ?? 0) + (h.sent?.length ?? 0) + (h.parked?.length ?? 0); };
    const requestsBefore = f.h.requests.length, outboxBefore = mailbox();
    const opened = await call('stories.open', { ref: row.ref });
    assert.deepEqual(opened, { schemaVersion: 1, found: true, name: 'Alice Liddell', count: 3, start: 0 });
    const second = await call('stories.view', { ref: row.ref, index: 1 });
    assert.equal(second.subtitle, '2 h ago · 2 of 3');
    assert.equal(second.body, 'First tomatoes of the year. Bring a bag Saturday.');
    assert.equal(second.kind, 'text'); assert.equal(second.duration, 5000); assert.equal(second.viewed, false);
    assert.equal(second.chatRef, await f.ref('Alice Liddell'), '"Go to chat" names that person\'s listed chat row');
    assert.deepEqual(await call('stories.markViewed', { storyRef: second.storyRef }), { schemaVersion: 1, done: true });
    await f.settled('viewed');
    const record = f.h.store().get(storiesNamespace, storyRecordId(alice, at - 2 * hour));
    assert.equal(record.viewed, true, 'the stored msgr-story/1 record is viewed');
    assert.ok((await call('stories.status', {})).revision > status.revision, 'the list revision moved');
    assert.equal((await call('stories.view', { ref: row.ref, index: 1 })).viewed, true);
    assert.equal(f.h.requests.length, requestsBefore, 'no request (receipt, sync or anything else) reached the relay');
    assert.equal(mailbox(), outboxBefore, 'nothing was queued in the outbox');
  } finally { await f.cleanup(); }
});

test('MSGR-23.13: a row plays oldest first from its first unviewed story; kinds, fonts and backgrounds are mapped', async () => {
  const v = viewerState({ now, titles: { direct: new Map([[mara, 'Mara Okafor']]), groups: new Map() }, seed: [
    stored({ authorAci: mara, timestamp: now - 3 * hour, viewed: true }), stored({ authorAci: mara, timestamp: now - 2 * hour, body: 'mono body', font: 'mono', background: '#A8325E' }),
    stored({ authorAci: mara, timestamp: now - hour, attachment: sealedPhoto({ contentType: 'video/mp4', duration: 12_000 }).pointer, caption: 'Clip' })] });
  const ref = v.stories.list()[0].ref;
  assert.deepEqual(await v.call('stories.open', { ref }), { schemaVersion: 1, found: true, name: 'Mara Okafor', count: 3, start: 1 });
  const s = await v.call('stories.view', { ref, index: 1 });
  assert.deepEqual([s.kind, s.font, s.background, s.position, s.total], ['text', 'mono', '#A8325E', 2, 3], 'the content\'s own background wire value');
  const video = await v.call('stories.view', { ref, index: 2 });
  assert.deepEqual([video.kind, video.duration, video.body, video.font, video.background, video.caption], ['video', 12_000, '', '', '', 'Clip'], 'a video bar runs over its pointer duration');
  assert.deepEqual(await v.call('stories.media', { storyRef: video.storyRef }), { schemaVersion: 1, state: 'video', width: 0, height: 0, rgba: '' });
  assert.equal(v.downloads.length, 0, 'stories.media never fetches a video: it goes through stories.video (MSGR-23.25), which closed the old named gap');
  assert.equal((await v.call('stories.view', { ref, index: 3 })).found, false);
  assert.equal((await v.call('stories.open', { ref: 'f'.repeat(32) })).found, false);
});

test('MSGR-23.13 AC6: a photo whose digest does not match answers decrypt with NO pixels; the worker is never reached', async () => {
  const photo = sealedPhoto({ digestOf: Buffer.from('another file') });
  const v = viewerState({ now, sealed: photo.sealed, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: photo.pointer, caption: 'quartz-caption' })] });
  const s = await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 });
  assert.equal(s.kind, 'photo');
  assert.deepEqual(await v.call('stories.media', { storyRef: s.storyRef }), { schemaVersion: 1, state: 'decrypt', width: 0, height: 0, rgba: '' });
  assert.equal(v.downloads.length, 1, 'fetched once over the attachment path');
  assert.equal(v.views.length, 0, 'digest verified BEFORE decryption: no plaintext reached the media worker');
});

test('MSGR-23.13: transport, decrypt, worker failure and protection stay distinct; a ready photo answers zeroed-after-encode pixels', async () => {
  const photo = sealedPhoto();
  let reveal = true;
  const source = new Uint8Array([9, 9, 9, 9]);
  const v = viewerState({ now, sealed: photo.sealed, reveal: () => reveal, view: () => ({ ok: true, view: { width: 1, height: 1, rgba: source } }),
    seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: photo.pointer })] });
  const s = await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 });
  const media = () => v.call('stories.media', { storyRef: s.storyRef });
  assert.deepEqual(await media(), { schemaVersion: 1, state: 'ready', width: 1, height: 1, rgba: Buffer.from([9, 9, 9, 9]).toString('base64') });
  assert.deepEqual([...source], [0, 0, 0, 0], 'the answered RGBA buffer is zeroed once encoded');
  assert.ok(v.views[0].subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'the worker got the decrypted image');
  v.fakes.transport = true;
  assert.equal((await media()).state, 'transport', 'a failed download is transport, not decrypt');
  v.fakes.transport = false; v.fakes.viewFails = true;
  assert.equal((await media()).state, 'failed');
  v.fakes.viewFails = false; reveal = false;
  const before = v.downloads.length;
  assert.deepEqual(await media(), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  assert.equal(v.downloads.length, before, 'protection is consulted before the fetch');
});

test('MSGR-23.13: protection that starts during the decode withholds the pixels', async () => {
  const photo = sealedPhoto();
  let reveal = true;
  const v = viewerState({ now, sealed: photo.sealed, reveal: () => reveal, view: () => { reveal = false; return { ok: true, view: { width: 1, height: 1, rgba: new Uint8Array(4).fill(7) } }; },
    seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: photo.pointer })] });
  const s = await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 });
  assert.equal((await v.call('stories.media', { storyRef: s.storyRef })).state, 'protected');
});

test('MSGR-23.13 round 2 R2: stories.media is latest-wins: a queued read the viewer has left fetches nothing, the one in flight stops before its decrypt and decode', async () => {
  const photo = sealedPhoto();
  const v = viewerState({ now, seed: [0, 1, 2].map((i) => stored({ authorAci: mara, timestamp: now - (3 - i) * hour, attachment: photo.pointer })) });
  let started, release;
  const begun = new Promise((resolve) => { started = resolve; }), held = new Promise((resolve) => { release = resolve; });
  const fetched = [], decoded = [];
  // The first download is held open (a slow relay) until the newer asks are queued behind it; the worker answers a 1 x 1 rendition.
  const viewer = createStoryViewer({ stories: () => v.stories, now: () => v.clock.now, video: fakeVideoHost().video,
    download: async () => { fetched.push(fetched.length); if (fetched.length === 1) { started(); await held; } return Buffer.from(photo.sealed); },
    media: { view: async (bytes) => { decoded.push(bytes.length); return { ok: true, view: { width: 1, height: 1, rgba: new Uint8Array(4) } }; } },
    allowed: () => true, open: async () => {}, monotonic: () => 0 });
  const ref = v.stories.list()[0].ref, [a, b, c] = [0, 1, 2].map((i) => viewer.view(ref, i).storyRef);
  const first = viewer.media(a);
  await begun; // A's download is in flight
  const second = viewer.media(b), third = viewer.media(c); // the viewer moved on twice (5 s timer, or → → on a slow relay)
  release();
  const states = (await Promise.all([first, second, third])).map((m) => m.state);
  assert.deepEqual(states, ['none', 'none', 'ready'], 'only the newest ask is answered with pixels');
  assert.equal(fetched.length, 2, 'the queued, superseded ask (B) never downloaded: only A (already in flight) and C');
  assert.equal(decoded.length, 1, 'the superseded in-flight read (A) stopped before its decrypt and decode: only C reached the worker');
  // Single flight still holds: a lone ask after the queue drained is served as before.
  assert.equal((await viewer.media(b)).state, 'ready');
});

test('MSGR-23.13 round 3 T1: a newer stories.media ask aborts the superseded download in flight, so the next photo is fetched without waiting for it', async () => {
  const photo = sealedPhoto();
  const v = viewerState({ now, seed: [0, 1].map((i) => stored({ authorAci: mara, timestamp: now - (2 - i) * hour, attachment: photo.pointer })) });
  // A's download is a stalled relay: it settles ONLY when its signal aborts (or the test's cleanup releases it). B's answers at once.
  const signals = [], starts = [], releases = [];
  const startedAt = (n) => new Promise((resolve) => { starts[n] = resolve; });
  const aStarted = startedAt(0), bStarted = startedAt(1);
  const viewer = createStoryViewer({ stories: () => v.stories, now: () => v.clock.now, video: fakeVideoHost().video,
    download: async (_id, _size, signal) => {
      const n = signals.push(signal) - 1;
      starts[n]?.();
      if (n > 0) return Buffer.from(photo.sealed);
      return new Promise((_resolve, reject) => {
        releases.push(() => reject(new Error('released by the test')));
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
    media: { view: async () => ({ ok: true, view: { width: 1, height: 1, rgba: new Uint8Array(4) } }) },
    allowed: () => true, open: async () => {}, monotonic: () => 0 });
  const ref = v.stories.list()[0].ref, [a, b] = [0, 1].map((i) => viewer.view(ref, i).storyRef);
  const first = viewer.media(a);
  await aStarted; // A's download is in flight
  const second = viewer.media(b);
  let deadline;
  const bounded = new Promise((_resolve, reject) => { deadline = setTimeout(() => reject(new Error('B\'s download never started while A\'s was in flight')), 2000); });
  try {
    await Promise.race([bStarted, bounded]);
  } finally { clearTimeout(deadline); releases.forEach((release) => release()); }
  assert.equal(signals[0]?.aborted, true, 'the superseded download was handed a signal and it was aborted');
  assert.equal((await first).state, 'none', 'the aborted, superseded read answers none (not a spurious transport failure)');
  assert.equal((await second).state, 'ready', 'the newest ask is answered with pixels');
  assert.equal(signals[1]?.aborted, false, 'the newest download is not aborted');
});

test('MSGR-23.13 AC8: the link chip opens the stored https link through links.ts and the opener, at most once per second', async () => {
  const v = viewerState({ now, seed: [stored({ authorAci: mara, timestamp: now - hour, link: 'https://example.org/rally' }), stored({ authorAci: mara, timestamp: now - 2 * hour })] });
  const ref = v.stories.list()[0].ref;
  const plain = await v.call('stories.view', { ref, index: 0 }), linked = await v.call('stories.view', { ref, index: 1 });
  assert.deepEqual([plain.hasLink, linked.hasLink], [false, true]);
  assert.deepEqual(await v.call('stories.openLink', { storyRef: linked.storyRef }), { schemaVersion: 1, opened: true });
  assert.deepEqual(v.opened, ['https://example.org/rally']);
  v.fakes.monotonic = 999;
  assert.deepEqual(await v.call('stories.openLink', { storyRef: linked.storyRef }), { schemaVersion: 1, opened: false }, 'throttled');
  v.fakes.monotonic = 1000;
  assert.equal((await v.call('stories.openLink', { storyRef: linked.storyRef })).opened, true);
  await assert.rejects(v.call('stories.openLink', { storyRef: plain.storyRef }), refused, 'a story with no link refuses the whole call');
});

test('MSGR-23.13: unknown, expired or disabled story refs refuse the whole call; without a service every answer is empty', async () => {
  const v = viewerState({ now, seed: [stored({ authorAci: mara, timestamp: now - hour })] });
  const ref = v.stories.list()[0].ref, s = await v.call('stories.view', { ref, index: 0 });
  await assert.rejects(v.call('stories.markViewed', { storyRef: 'a'.repeat(32) }), refused);
  await v.advance(24 * hour);
  await assert.rejects(v.call('stories.markViewed', { storyRef: s.storyRef }), refused, 'an expired story is gone');
  assert.equal((await v.call('stories.open', { ref })).found, false);
  v.unlink();
  assert.deepEqual(await v.call('stories.markViewed', { storyRef: s.storyRef }), { schemaVersion: 1, done: false });
  assert.deepEqual(await v.call('stories.media', { storyRef: s.storyRef }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
  assert.deepEqual(await v.call('stories.openLink', { storyRef: s.storyRef }), { schemaVersion: 1, opened: false });
});

test('MSGR-23.13 AC10: nothing in the viewer path logs; no story text or pixels leave on a failure answer', async () => {
  const photo = sealedPhoto({ digestOf: Buffer.from('x') });
  const v = viewerState({ now, sealed: photo.sealed, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: photo.pointer, caption: 'quartz-caption' }),
    stored({ authorAci: mara, timestamp: now - 2 * hour })] });
  const logged = [], saved = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) { saved[m] = console[m]; console[m] = (...args) => logged.push(args); }
  try {
    const ref = v.stories.list()[0].ref;
    for (const index of [0, 1]) {
      const s = await v.call('stories.view', { ref, index });
      await v.call('stories.markViewed', { storyRef: s.storyRef });
      const m = await v.call('stories.media', { storyRef: s.storyRef });
      assert.equal(JSON.stringify(m).includes('quartz'), false);
    }
    await v.stories.settled();
  } finally { Object.assign(console, saved); }
  assert.deepEqual(logged, []);
});
