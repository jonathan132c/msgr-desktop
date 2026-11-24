// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story viewer's main-process side through the PRODUCTION dispatcher,
// stories-viewer-boundary.ts, stories-viewer.ts and stories.ts. AC4 runs over fixtures/messages/harness.mjs (main.ts's message
// path over a real encrypted store, a real-libsignal peer posting the story, the relay faked only at the network edge); the
// rest over fixtures/stories/state.mjs (the production stories service over an in-memory record store and a controlled clock)
// and fixtures/stories/photo.mjs (a producer-sealed PNG, the relay route + signed GET faked at the edge, the media worker's
// production code behind its structured-clone seam). Every wait is a production settled() signal or an answered call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dispatchCapability } from '../dist/main/security.js';
import { storiesNamespace, storyRecordId, storyLifetimeMs } from '../dist/main/stories.js';
import { outboxRecordId } from '../dist/main/outbox.js';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { chatOfMembers } from '../dist/main/stories-viewer.js';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { mediaEdge, mp4, photoStory, tampered, videoCanaries, videoStory, widePixel } from './fixtures/stories/photo.mjs';

const hour = 3_600_000, NOW = 1_800_000_000_000;
const aci = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [mara, ines] = [1, 5].map(aci), tenants = '77777777-7777-4777-8777-777777777777';
const titles = { direct: new Map([[mara, 'Mara Okafor'], [ines, 'Ines Vidal']]), groups: new Map([[tenants, 'Tenants Union']]) };
const text = ({ authorAci, timestamp, body = 'quartz-story-canary', groupId = null, viewed = false, link = null, caption = null }) => ({ authorAci, timestamp, groupId,
  text: { body, background: '#3E6B14', font: 'display' }, attachment: null, caption, link, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed });
/** Mara's three text stories (the oldest viewed) and the Tenants Union group story. */
const seed = () => [text({ authorAci: mara, timestamp: NOW - 5 * hour, viewed: true }), text({ authorAci: mara, timestamp: NOW - 2 * hour, body: 'First tomatoes of the year. Bring a bag Saturday.' }),
  text({ authorAci: mara, timestamp: NOW - hour, link: 'https://example.org/rally' }), text({ authorAci: ines, groupId: tenants, timestamp: NOW - 4 * hour })];

/** The viewer + list handlers over a stories service, composed as main.ts composes them (the edges are the test's). */
function viewerOver(stories, { now, media = mediaEdge({ serve: () => null }).ports, reveal = () => true, members = () => [], monotonic = () => 0 } = {}) {
  const opened = [], answers = [];
  const handlers = storiesViewerBoundary({ stories: () => stories, now, monotonic, media, protection: () => ({ revealAllowed: reveal }),
    open: async (url) => { opened.push(url); }, chatOf: (a, g) => chatOfMembers(members(), a, g) });
  const call = async (channel, payload) => { const a = await dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload }); answers.push(JSON.stringify(a)); return a; };
  return { call, opened, answers };
}
const rowRef = (stories, name) => stories.list().find((r) => r.name === name).ref;

test('MSGR-23.13 AC4: showing a story marks it viewed on this computer, and zero envelopes or requests leave', async () => {
  const f = await messagesFixture();
  try {
    const a = f.device(alice, 1);
    await f.pairWith(a);
    const now = f.h.clock.now;
    await f.deliver([await f.frame(a, { v: 1, kind: 'story', timestamp: now - 2 * hour, text: { body: 'quartz-story-canary', background: '#3E6B14', font: 'display' } }, { type: 'story' })]);
    await f.settled('story received');
    assert.equal(f.stories.stored().length, 1);
    const v = viewerOver(f.stories, { now: () => f.h.clock.now, members: () => f.h.chats.members() });
    const opened = await v.call('stories.open', { ref: f.stories.list()[0].ref });
    assert.deepEqual(opened, { schemaVersion: 1, opened: true, count: 1, index: 0 });
    // The network edge and the outbox, before the story is shown.
    const requests = f.h.requests.length, acks = f.h.acks.length, outbox = JSON.stringify(f.h.store().get('session', outboxRecordId) ?? null), revision = f.stories.revision();
    const shown = await v.call('stories.story', { index: 0 });
    assert.equal(shown.name, 'Alice Liddell'); assert.equal(shown.meta, '2 h ago · 1 of 1'); assert.equal(shown.body, 'quartz-story-canary');
    assert.deepEqual(await v.call('stories.view', { index: 0 }), { schemaVersion: 1, done: true });
    await f.settled('story viewed');
    const record = f.h.store().get(storiesNamespace, storyRecordId(alice, now - 2 * hour));
    assert.equal(record.viewed, true, 'marked viewed in the sealed msgr-story/1 record');
    assert.equal(f.stories.revision(), revision + 1, 'one change signal');
    assert.equal(f.h.requests.length, requests, 'no request of any kind reached the relay');
    assert.equal(f.h.acks.length, acks, 'no frame was sent');
    assert.equal(JSON.stringify(f.h.store().get('session', outboxRecordId) ?? null), outbox, 'the outbox is unchanged: no receipt or other envelope to the author');
    // "Go to chat": the story's conversation as the chat list's current row ref (main.ts composes chatOf the same way).
    assert.deepEqual(await v.call('stories.chat', { index: 0 }), { schemaVersion: 1, found: true, chatRef: await f.ref('Alice Liddell') });
    for (const secret of [alice, String(now - 2 * hour)]) assert.equal(v.answers.join('\n').includes(secret), false, secret);
  } finally { await f.cleanup(); }
});

test('MSGR-23.13: the order is frozen at open (the opened row\'s first unviewed story); New -> Viewed moves never reorder it', async () => {
  const s = storyState({ seed: seed(), now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now });
  assert.deepEqual(s.stories.list().map((r) => r.name), ['Mara Okafor', 'Tenants Union']);
  const o = await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.deepEqual(o, { schemaVersion: 1, opened: true, count: 4, index: 1 }, 'Mara\'s second story is the first unviewed');
  const metas = [];
  for (let index = 0; index < 4; index++) {
    const story = await v.call('stories.story', { index });
    metas.push([story.name, story.meta, story.position, story.total, story.ref]);
    if (story.name === 'Mara Okafor') await v.call('stories.view', { index });
  }
  await s.stories.settled();
  assert.deepEqual(s.stories.list().map((r) => [r.name, r.section]), [['Tenants Union', 'new'], ['Mara Okafor', 'viewed']], 'the list reorders: Mara is Viewed now');
  const again = [];
  for (let index = 0; index < 4; index++) { const story = await v.call('stories.story', { index }); again.push([story.name, story.meta, story.position, story.total, story.ref]); }
  assert.deepEqual(again, metas, 'the frozen order does not move');
  assert.deepEqual(metas.map((m) => m.slice(0, 2)), [['Mara Okafor', '5 h ago · 1 of 3'], ['Mara Okafor', '2 h ago · 2 of 3'], ['Mara Okafor', '1 h ago · 3 of 3'],
    ['Tenants Union', '4 h ago · 1 of 1']]);
  assert.equal(metas[0][4], rowRef(s.stories, 'Mara Okafor'), 'each story names its list row by the list\'s own opaque ref');
});

test('MSGR-23.13 AC6: a photo whose digest does not match is `decrypt`: nothing is decrypted, decoded, stored or sent to the renderer', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Plot 14' });
  const edge = mediaEdge({ serve: () => tampered(p.sealed) });
  const s = storyState({ seed: [p.story, text({ authorAci: ines, groupId: tenants, timestamp: NOW - 4 * hour })], now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  const story = await v.call('stories.story', { index: 0 });
  assert.deepEqual([story.kind, story.caption, story.body], ['photo', 'Plot 14', '']);
  assert.deepEqual(await v.call('stories.media', { index: 0 }), { schemaVersion: 1, state: 'decrypt', width: 0, height: 0, rgba: '', durationMs: 0, video: '' });
  assert.equal(edge.gets.length, 1, 'fetched through the attachment route + signed GET');
  assert.equal(edge.worker.requests.length, 0, 'nothing reached the media worker');
  assert.equal(edge.kept.size, 0, 'a mismatching download is never stored');
  for (const plain of [p.plain.toString('base64'), p.plain.subarray(16, 64).toString('base64')]) assert.equal(v.answers.join('\n').includes(plain), false, 'no plaintext crossed');
  // The next story is still there to move on to.
  assert.equal((await v.call('stories.story', { index: 1 })).name, 'Tenants Union');
  edge.stop();
});

test('MSGR-23.13 AC6: a failed network fetch is `transport`, distinct from `decrypt`; nothing is stored', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour });
  const edge = mediaEdge({ serve: () => null });
  const s = storyState({ seed: [p.story], now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.equal((await v.call('stories.media', { index: 0 })).state, 'transport');
  assert.deepEqual([edge.kept.size, edge.worker.requests.length], [0, 0]);
  const unlinked = mediaEdge({ serve: () => p.sealed, linked: false });
  const u = viewerOver(s.stories, { now: () => s.clock.now, media: unlinked.ports });
  await u.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.equal((await u.call('stories.media', { index: 0 })).state, 'transport', 'no device auth: nothing is requested');
  assert.equal(unlinked.gets.length, 0);
  edge.stop(); unlinked.stop();
});

test('MSGR-23.13 AC8: a photo is fetched, verified, decrypted in main and decoded in the isolated worker; only ciphertext is kept', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Plot 14', width: 40, height: 10 });
  const edge = mediaEdge({ serve: (id) => (id === p.attachmentId ? p.sealed : null) });
  const s = storyState({ seed: [p.story], now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  const m = await v.call('stories.media', { index: 0 });
  assert.deepEqual([m.state, m.width, m.height], ['ready', 40, 10]);
  const rgba = Buffer.from(m.rgba, 'base64');
  for (const [x, y] of [[0, 0], [39, 9], [17, 3]]) assert.deepEqual([...rgba.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)], [...widePixel(x, y), 255], `pixel ${x},${y}`);
  assert.equal(edge.worker.requests.length, 1, 'decoded in the worker');
  assert.deepEqual([...edge.kept.values()], [p.sealed], 'only the verified ciphertext is kept');
  assert.equal((await v.call('stories.media', { index: 0 })).state, 'ready');
  assert.equal(edge.gets.length, 1, 'a re-view decrypts the kept ciphertext, never re-fetches');
  edge.stop();
});

test('MSGR-23.13 AC8: a video is fetched, verified and decrypted in main, its container checked and metadata zeroed in the isolated worker; the renderer gets that file and its duration', async () => {
  const v0 = videoStory({ authorAci: mara, timestamp: NOW - hour, caption: 'Harvest', plain: mp4({ durationMs: 7250 }) });
  const edge = mediaEdge({ serve: (id) => (id === v0.attachmentId ? v0.sealed : null) });
  const s = storyState({ seed: [v0.story], now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  const story = await v.call('stories.story', { index: 0 });
  assert.deepEqual([story.kind, story.caption, story.body], ['video', 'Harvest', '']);
  const m = await v.call('stories.media', { index: 0 });
  assert.deepEqual([m.state, m.durationMs, m.width, m.height, m.rgba], ['ready', 7250, 0, 0, '']);
  const file = Buffer.from(m.video, 'base64');
  assert.equal(file.length, v0.plain.length, 'the same-length file');
  assert.equal(file.includes(Buffer.from('quartz-sample-bytes')), true, 'the samples are there');
  for (const canary of Object.values(videoCanaries)) {
    assert.equal(v0.plain.includes(Buffer.from(canary, 'latin1')), true, `control: ${canary} was in the producer's file`);
    assert.equal(file.includes(Buffer.from(canary, 'latin1')), false, `${canary} never reaches the renderer`);
  }
  assert.deepEqual(edge.worker.requests.map((r) => [r.purpose, r.length]), [['video', v0.plain.length]], 'the container went through the worker, purpose video');
  assert.deepEqual([...edge.kept.values()], [v0.sealed], 'only the verified ciphertext is kept');
  assert.equal((await v.call('stories.media', { index: 0 })).state, 'ready');
  assert.equal(edge.gets.length, 1, 'a re-view decrypts the kept ciphertext, never re-fetches');
  edge.stop();
});

test('MSGR-23.13 AC6/AC8: a video whose digest does not match is `decrypt` and a file the worker refuses is `none`: neither carries a byte', async () => {
  const bad = videoStory({ authorAci: mara, timestamp: NOW - hour });
  const notVideo = videoStory({ authorAci: ines, timestamp: NOW - 2 * hour, plain: Buffer.from('quartz-not-a-container-canary') });
  const edge = mediaEdge({ serve: (id) => (id === bad.attachmentId ? tampered(bad.sealed) : id === notVideo.attachmentId ? notVideo.sealed : null) });
  const s = storyState({ seed: [bad.story, notVideo.story], now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  const none = { schemaVersion: 1, width: 0, height: 0, rgba: '', durationMs: 0, video: '' };
  assert.deepEqual(await v.call('stories.media', { index: 0 }), { ...none, state: 'decrypt' });
  assert.equal(edge.worker.requests.length, 0, 'nothing decrypted reached the worker');
  const ines0 = await v.call('stories.open', { ref: rowRef(s.stories, 'Ines Vidal') });
  assert.deepEqual(await v.call('stories.media', { index: ines0.index }), { ...none, state: 'none' });
  assert.deepEqual(edge.worker.requests.map((r) => r.purpose), ['video'], 'refused by the worker, never parsed in main');
  assert.equal(v.answers.join('\n').includes(Buffer.from('quartz-not-a-container-canary').toString('base64')), false);
  edge.stop();
});

test('MSGR-23.13: the window media protection is consulted before and after the decode; protected carries no pixels', async () => {
  const p = photoStory({ authorAci: mara, timestamp: NOW - hour });
  const edge = mediaEdge({ serve: () => p.sealed });
  const s = storyState({ seed: [p.story], now: NOW, titles });
  let reveal = false;
  const v = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports, reveal: () => reveal });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.deepEqual(await v.call('stories.media', { index: 0 }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '', durationMs: 0, video: '' });
  assert.equal(edge.gets.length, 0, 'nothing fetched while protected');
  // Protected only after the decode (the window hid meanwhile): still no pixels.
  let asks = 0;
  const flips = viewerOver(s.stories, { now: () => s.clock.now, media: edge.ports, reveal: () => ++asks === 1 });
  await flips.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.equal((await flips.call('stories.media', { index: 0 })).state, 'protected');
  assert.equal(asks, 2, 'asked before and after');
  edge.stop();
  // A video too: protected after the fetch and the worker (the window hid meanwhile) relays no byte.
  const vid = videoStory({ authorAci: mara, timestamp: NOW - hour });
  const vEdge = mediaEdge({ serve: () => vid.sealed }), vs = storyState({ seed: [vid.story], now: NOW, titles });
  let vAsks = 0;
  const hid = viewerOver(vs.stories, { now: () => vs.clock.now, media: vEdge.ports, reveal: () => ++vAsks === 1 });
  await hid.call('stories.open', { ref: rowRef(vs.stories, 'Mara Okafor') });
  assert.deepEqual(await hid.call('stories.media', { index: 0 }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '', durationMs: 0, video: '' });
  assert.deepEqual([vAsks, vEdge.worker.requests.length], [2, 1], 'asked before and after the worker');
  vEdge.stop();
});

test('MSGR-23.13 AC8: the link chip opens the STORED link through allowedLinkUrl and the injected opener, at most once a second', async () => {
  const s = storyState({ seed: seed(), now: NOW, titles });
  let mono = 10_000;
  const v = viewerOver(s.stories, { now: () => s.clock.now, monotonic: () => mono });
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  const withLink = await v.call('stories.story', { index: 2 });
  assert.equal(withLink.linkHost, 'example.org', 'the chip names the host; no URL crosses');
  assert.equal(v.answers.join('\n').includes('https://example.org/rally'), false);
  assert.deepEqual(await v.call('stories.openLink', { index: 2 }), { schemaVersion: 1, opened: true });
  assert.deepEqual(await v.call('stories.openLink', { index: 2 }), { schemaVersion: 1, opened: false }, 'throttled');
  mono += 1000;
  assert.deepEqual(await v.call('stories.openLink', { index: 1 }), { schemaVersion: 1, opened: false }, 'a story without a link opens nothing');
  assert.deepEqual(await v.call('stories.openLink', { index: 2 }), { schemaVersion: 1, opened: true });
  assert.deepEqual(v.opened, ['https://example.org/rally', 'https://example.org/rally']);
});

test('MSGR-23.13: refusals and invalidation: malformed calls refuse whole; expired, switched-off or another service\'s stories are not found', async () => {
  const s = storyState({ seed: seed(), now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now });
  for (const [channel, payload] of [['stories.open', { ref: 'not-a-ref' }], ['stories.open', {}], ['stories.story', { index: 1.5 }], ['stories.story', { index: -1 }],
    ['stories.view', { index: '0' }], ['stories.media', { index: 0, extra: 1 }], ['stories.chat', {}]]) {
    await assert.rejects(v.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
  }
  assert.deepEqual(await v.call('stories.open', { ref: 'f'.repeat(32) }), { schemaVersion: 1, opened: false, count: 0, index: 0 }, 'an unknown row opens nothing');
  assert.equal((await v.call('stories.story', { index: 0 })).found, false, 'no session');
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  assert.equal((await v.call('stories.story', { index: 4 })).found, false, 'outside the order');
  assert.deepEqual(await v.call('stories.chat', { index: 0 }), { schemaVersion: 1, found: false, chatRef: '' }, 'a chat the list does not show');
  s.clock.now = NOW + storyLifetimeMs - 5 * hour; // Mara's oldest story is at exactly 24 h: expired, swept or not
  assert.equal((await v.call('stories.story', { index: 0 })).found, false);
  assert.equal((await v.call('stories.view', { index: 0 })).done, false);
  assert.equal((await v.call('stories.story', { index: 1 })).found, true);
  await s.stories.setEnabled(false);
  assert.equal((await v.call('stories.story', { index: 1 })).found, false, 'the Stories switch off');
  const other = storyState({ seed: seed(), now: NOW, titles });
  let service = other.stories;
  const swapped = storiesViewerBoundary({ stories: () => service, now: () => NOW, monotonic: () => 0, media: mediaEdge({ serve: () => null }).ports,
    protection: () => ({ revealAllowed: () => true }), open: async () => {}, chatOf: () => null });
  await swapped['stories.open']({ ref: rowRef(other.stories, 'Mara Okafor') });
  service = storyState({ seed: seed(), now: NOW, titles }).stories; // an unlink and a new link: another service
  assert.equal(swapped['stories.story']({ index: 1 }).found, false);
});

test('MSGR-23.13 AC10: the local viewed state is the EXISTING msgr-story/1 `viewed` field; the 23.4 contract record is byte-unchanged', async () => {
  const s = storyState({ seed: seed(), now: NOW, titles });
  const v = viewerOver(s.stories, { now: () => s.clock.now });
  const id = storyRecordId(mara, NOW - 2 * hour), before = s.store.get(storiesNamespace, id);
  await v.call('stories.open', { ref: rowRef(s.stories, 'Mara Okafor') });
  await v.call('stories.view', { index: 1 }); await s.stories.settled();
  const after = s.store.get(storiesNamespace, id);
  assert.deepEqual(Object.keys(after), Object.keys(before), 'the same fields, in the same order');
  assert.deepEqual(after, { ...before, viewed: true }, 'only `viewed` moved');
  const record = await readFile(new URL('../contracts/msgr-23-4-desktop.yaml', import.meta.url), 'utf8');
  assert.equal(createHash('sha256').update(record.replace(/\r\n/g, '\n')).digest('hex'), '749c78cd818bd37009fabfe5ff8921e9d37f4c9a7dab90022e48a72bc985f7bb');
});

test('MSGR-23.13: nothing in the viewer path logs; the worker\'s decoders stay out of it', async () => {
  for (const file of ['src/main/stories-viewer.ts', 'src/main/stories-viewer-boundary.ts', 'src/renderer/stories-viewer.js']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /console\.|diagnostic|\.log\(/, file);
    assert.doesNotMatch(source, /from '\.\/(?:image-(?:decode|metadata|gif)|video-metadata)\.js'|from 'node:zlib'/, file);
  }
});
