// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer's main-process side. AC4 runs over the PRODUCTION receive path
// (fixtures/messages/harness.mjs: real libsignal peers, messages.ts handing each decrypted story to stories.ts, the captured
// relay edge h.requests and the encrypted store's recorded writes h.puts) and the production dispatcher; the read model over
// the controlled store of fixtures/stories/state.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCapability } from '../dist/main/security.js';
import { storiesNamespace, storyRecordId } from '../dist/main/stories.js';
import { createStoriesViewer, firstUnviewed, storyView } from '../dist/main/stories-viewer.js';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { hour, ids, maraSeed, minute, now0, story, textOf, titles, unionSeed } from './fixtures/stories/viewer-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const noMedia = { view: async () => { throw new Error('no media in this test'); }, video: async () => { throw new Error('no media in this test'); } };
const compose = (stories, now, members = []) => {
  const viewer = createStoriesViewer({ stories: () => stories, members: () => members, now, media: noMedia, timer: () => () => undefined });
  const handlers = storiesViewerBoundary(() => viewer, () => ({ revealAllowed: () => true }), async () => {}, () => 0);
  return { viewer, call: (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload }) };
};
const refOf = (stories, name) => stories.list().find((r) => r.name === name).ref;

test('MSGR-23.13 AC4 R3: a shown story is marked viewed locally and ZERO envelopes are submitted (production receive path, fake relay)', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1);
    await f.pairWith(a);
    const now = f.h.clock.now;
    for (const [i, body] of ['quartz-viewer-one', 'quartz-viewer-two'].entries()) {
      await f.deliver([await f.frame(a, { v: 1, kind: 'story', timestamp: now - 2 * hour + i, text: { body, background: '#3E6B14', font: 'display' } }, { type: 'story' })]);
    }
    await f.settled('stories received');
    assert.equal(f.stories.stored().length, 2);
    const { call } = compose(f.stories, () => f.h.clock.now);
    await f.call('stories.status', {});
    const ref = (await f.call('stories.list', { index: 0 })).ref;
    const before = { requests: f.h.requests.length, outbox: JSON.stringify(f.h.mailbox.outbox()), session: JSON.stringify(f.h.store().get('session', 'outbox')),
      revision: f.stories.revision() };
    const opened = await call('stories.open', { ref });
    assert.deepEqual(opened, { schemaVersion: 1, found: true, name: 'Alice Liddell', count: 2, index: 0 });
    const shown = await call('stories.story', { ref, index: 0 });
    assert.equal(shown.body, 'quartz-viewer-one');
    assert.deepEqual(await call('stories.view', { ref, index: 0 }), { schemaVersion: 1, done: true });
    await f.settled('viewed');
    const record = f.h.store().get(storiesNamespace, storyRecordId(alice, now - 2 * hour));
    assert.equal(record.viewed, true, 'the msgr-story/1 viewed field, the existing stored format');
    assert.equal(f.stories.revision(), before.revision + 1, 'one revision move');
    assert.equal(f.h.requests.length, before.requests, 'no request reached the relay');
    assert.equal(JSON.stringify(f.h.mailbox.outbox()), before.outbox, 'no outbox entry');
    assert.equal(JSON.stringify(f.h.store().get('session', 'outbox')), before.session, 'the session outbox record is byte-identical');
    // Viewing it again, or an index that does not exist, writes and sends nothing.
    assert.deepEqual(await call('stories.view', { ref, index: 0 }), { schemaVersion: 1, done: false });
    assert.deepEqual(await call('stories.view', { ref, index: 9 }), { schemaVersion: 1, done: false });
    await f.settled('nothing more');
    assert.equal(f.h.requests.length, before.requests);
    assert.equal(f.stories.revision(), before.revision + 1);
    // The list moves the row's section only once every story of it is viewed.
    await f.call('stories.status', {});
    assert.equal((await f.call('stories.list', { index: 0 })).section, 'new');
    await call('stories.view', { ref, index: 1 }); await f.settled('second viewed');
    await f.call('stories.status', {});
    assert.equal((await f.call('stories.list', { index: 0 })).section, 'viewed');
    assert.equal(f.h.requests.length, before.requests, 'still nothing sent');
  } finally { await f.cleanup(); }
});

test('MSGR-23.13: a row\'s stories are oldest first, start at the first unviewed, and the opaque ref survives revision moves', async () => {
  const s = storyState({ seed: [...maraSeed(), ...unionSeed()], now: now0, titles });
  const { viewer } = compose(s.stories, () => s.clock.now);
  const mara = refOf(s.stories, 'Mara Okafor'), union = refOf(s.stories, 'Tenants Union');
  assert.deepEqual(viewer.open(mara), { name: 'Mara Okafor', count: 3, index: 1 });
  assert.deepEqual(viewer.open(union), { name: 'Tenants Union', count: 1, index: 0 });
  assert.deepEqual([0, 1, 2].map((i) => viewer.story(mara, i).body), ['Morning at the plot.', 'First tomatoes of the year. Bring a bag Saturday.', 'Seedlings for anyone who wants them.']);
  assert.deepEqual(viewer.story(mara, 1), { kind: 'text', body: 'First tomatoes of the year. Bring a bag Saturday.', background: 'green', font: 'display',
    caption: 'Community garden, plot 14', link: false, age: '2 h ago', index: 1, total: 3, duration: 0, group: false });
  assert.equal(viewer.story(union, 0).group, true);
  assert.equal(viewer.story(union, 0).background, 'orange', 'a background NAME (#B4532A), never the colour');
  const { storyBackgroundNames } = await import('../dist/main/stories-viewer.js');
  const { storyBackgrounds } = await import('../dist/main/messages-codec.js');
  assert.equal(storyBackgroundNames.length, storyBackgrounds.length, 'one name per producer background');
  assert.equal(viewer.story(mara, 3), null);
  await viewer.markViewed(mara, 1); await viewer.markViewed(mara, 2);
  assert.notEqual(s.stories.snapshot()?.rows.find((r) => r.ref === mara)?.section, 'new', 'the row moved to Viewed');
  assert.deepEqual(viewer.open(mara), { name: 'Mara Okafor', count: 3, index: 0 }, 'all viewed (two revision moves later): from the first, same ref');
  assert.equal(firstUnviewed([story({ authorAci: ids.mara, timestamp: 1, text: textOf('a'), viewed: true }), story({ authorAci: ids.mara, timestamp: 2, text: textOf('b') })]), 1);
  // Expired stories leave at read time; a forged ref finds nothing.
  s.clock.now = now0 + 24 * hour - 2 * hour - minute + 1;
  assert.deepEqual(viewer.open(mara), { name: 'Mara Okafor', count: 1, index: 0 }, 'only the newest is unexpired');
  assert.equal(viewer.open('f'.repeat(32)), null);
  assert.equal(viewer.open(union), null, 'its only story expired');
});

test('MSGR-23.13: Stories off answers nothing (no row, no story, no view)', async () => {
  const s = storyState({ seed: maraSeed(), now: now0, titles });
  const { viewer } = compose(s.stories, () => s.clock.now);
  const mara = refOf(s.stories, 'Mara Okafor');
  await s.stories.setEnabled(false);
  assert.equal(viewer.open(mara), null);
  assert.equal(viewer.story(mara, 0), null);
  assert.equal(await viewer.markViewed(mara, 1), false);
});

test('MSGR-23.13: storyView reads a video\'s producer duration, bounds it, and names a non-photo, non-video pointer unsupported', async () => {
  const objects = new Map();
  const { sealedPointer } = await import('./fixtures/stories/viewer-ui.mjs');
  const video = (duration) => story({ authorAci: ids.mara, timestamp: now0 - hour, attachment: sealedPointer(objects, { contentType: 'video/mp4', duration, stored: false }) });
  assert.equal(storyView(video(12_000), 0, 1, false, now0).duration, 12_000);
  assert.equal(storyView(video(null), 0, 1, false, now0).duration, 0, 'absent: the viewer uses 5 s');
  assert.equal(storyView(video(3_600_000), 0, 1, false, now0).duration, 0, 'an implausible duration is not believed');
  assert.equal(storyView(video(12_000), 0, 1, false, now0).kind, 'video');
  const file = story({ authorAci: ids.mara, timestamp: now0 - hour, attachment: sealedPointer(objects, { contentType: 'application/pdf', stored: false }) });
  assert.equal(storyView(file, 0, 1, false, now0).kind, 'unsupported');
  const photo = story({ authorAci: ids.mara, timestamp: now0 - hour, attachment: sealedPointer(objects, { stored: false }), caption: 'c' });
  assert.deepEqual([storyView(photo, 0, 1, false, now0).kind, storyView(photo, 0, 1, false, now0).duration], ['photo', 0]);
});

test('MSGR-23.13: stories.chat names the listed chat of that person (or group) by its row ref only; an unlisted one is not found', async () => {
  const s = storyState({ seed: [...maraSeed(), ...unionSeed()], now: now0, titles });
  const members = [{ row: { ref: 'a'.repeat(32), kind: 'direct' }, aci: ids.mara, groupId: null }, { row: { ref: 'b'.repeat(32), kind: 'group' }, aci: null, groupId: ids.union }];
  const { call } = compose(s.stories, () => s.clock.now, members);
  assert.deepEqual(await call('stories.chat', { ref: refOf(s.stories, 'Mara Okafor') }), { schemaVersion: 1, found: true, chatRef: 'a'.repeat(32) });
  assert.deepEqual(await call('stories.chat', { ref: refOf(s.stories, 'Tenants Union') }), { schemaVersion: 1, found: true, chatRef: 'b'.repeat(32) });
  const none = compose(s.stories, () => s.clock.now, []);
  assert.deepEqual(await none.call('stories.chat', { ref: refOf(s.stories, 'Mara Okafor') }), { schemaVersion: 1, found: false, chatRef: '' });
});
