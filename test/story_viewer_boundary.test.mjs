import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { formatWithOptions } from 'node:util';
import { capabilities, dispatchCapability, dispatchWindowCapability, mayStoryVideoRequest, validateCapabilityRequest } from '../dist/main/security.js';
import { attachmentRoutes } from '../dist/main/attachment-ports.js';
import { decodeFile, sealChunked } from '../dist/main/attachments-codec.js';
import { storyMedia } from '../dist/main/story-media.js';
import { storiesViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { messageLinksBoundary, storedLinkOpener } from '../dist/main/links-boundary.js';
import { createStories, maxStories, storyRecordId, storiesNamespace, storyLifetimeMs, viewerPolicyCurrent } from '../dist/main/stories.js';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { vector } from './fixtures/sync/phone.mjs';
import { readAccountState } from '../dist/main/account-sync-reducers.js';
import { linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';
import { scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { storyState } from './fixtures/stories/state.mjs';
import { within } from './fixtures/settings/settings-ui.mjs';

const entrypoint = 'file:///app/dist/renderer/index.html';
const viewerState = (options) => storyState({ snapshot: JSON.parse(vector.snapshot), ...options });
const callWith = (handlers) => (channel, payload, senderUrl = entrypoint) =>
  dispatchCapability(handlers, { channel, payload, senderUrl, entrypoint });
const channels = ['stories.open', 'stories.story', 'stories.view', 'stories.media', 'stories.openLink', 'stories.chat'];
const canary = 'quartz-story-viewer-canary';
const link = 'https://example.org/garden-viewer-canary';

function captureLogs(t) {
  const lines = [];
  const capture = (...args) => { lines.push(formatWithOptions({ depth: null }, ...args)); return true; };
  for (const name of ['log', 'info', 'debug', 'warn', 'error']) t.mock.method(console, name, capture);
  t.mock.method(process.stderr, 'write', capture);
  return lines;
}

test('all six viewer responses reject extra fields and out-of-contract data', async () => {
  const target = { ref: 'a'.repeat(32), index: 0 };
  const cases = [
    ['stories.open', target, { count: 1, index: 0 }, { index: 1 }],
    ['stories.story', target, { name: 'Mara Okafor', age: '2 h ago', count: 1, viewed: '0',
      kind: 'text', text: 'Tomatoes', font: 'display', background: '#15803D', caption: '',
      hasLink: false, duration: 0, reveal: true }, { viewed: '00' }],
    ['stories.view', target, { done: true }, { done: 'true' }],
    ['stories.media', { ...target, muted: true, paused: false }, { state: 'photo',
      width: 1, height: 1, rgba: 'AAECAw==', duration: 0, position: 0 }, { rgba: 'AAEC' }],
    ['stories.openLink', target, { opened: true }, { opened: 1 }],
    ['stories.chat', target, { ref: 'b'.repeat(32) }, { ref: link }],
  ];
  assert.deepEqual(cases.map(([channel]) => channel), channels);
  for (const [channel, payload, fields, invalid] of cases) {
    const expected = { schemaVersion: 1, ...fields };
    let response = expected;
    const call = callWith({ [channel]: () => response });
    assert.deepEqual(await call(channel, payload), expected, channel);
    for (const override of [invalid, { schemaVersion: 2 }, { privateData: canary }]) {
      response = { ...expected, ...override };
      await assert.rejects(call(channel, payload), { message: 'capability refused' }, channel);
    }
  }
});

test('only the workspace main frame can use the viewer, including when a child has the exact workspace URL', async () => {
  const mainFrame = { url: entrypoint }, workspace = { mainFrame };
  let calls = 0;
  const handlers = { 'stories.open': () => { calls++; return { schemaVersion: 1, count: 0, index: 0 }; } };
  const call = (sender, senderFrame) => dispatchWindowCapability(handlers, entrypoint, 'stories.open', { ref: '', index: -1 },
    { sender, senderFrame }, workspace);
  await assert.rejects(call(workspace, { url: entrypoint }), /capability refused/);
  await assert.rejects(call({ mainFrame }, mainFrame), /capability refused/);
  await assert.rejects(call(workspace, null), /capability refused/);
  assert.equal(calls, 0);
  assert.equal((await call(workspace, mainFrame)).count, 0);
  assert.equal(calls, 1);
});

test('the dispatcher rejects captions and link flags on protected media replies', async () => {
  const target = { ref: 'a'.repeat(32), index: 0 };
  for (const kind of ['photo', 'video']) {
    const hidden = { schemaVersion: 1, name: 'Mara', age: '1 h ago', kind, count: 1, viewed: '0',
      text: '', font: '', background: '', caption: '', hasLink: false, reveal: false, duration: 0 };
    let response = hidden;
    const call = callWith({ 'stories.story': () => response });
    assert.deepEqual(await call('stories.story', target), hidden);
    for (const override of [{ caption: canary }, { hasLink: true }]) {
      response = { ...hidden, ...override };
      await assert.rejects(call('stories.story', target), /capability refused/);
    }
  }
});

test('Go to chat resolves a group story to its group and never falls through to the author’s direct chat', async () => {
  const seed = storedStory({ authorAci: bob, groupId, timestamp: 1_800_000_000_000 });
  const { stories } = viewerState({ seed: [seed] });
  const groupRef = 'b'.repeat(32);
  const members = [{ aci: bob, row: { kind: 'direct', ref: 'a'.repeat(32) } }, { groupId, row: { kind: 'group', ref: groupRef } }];
  const viewer = storiesViewerBoundary({ service: () => stories, members: () => members, allowed: () => true });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  await call('stories.open', target);
  await call('stories.story', target);
  assert.deepEqual(await call('stories.chat', target), { schemaVersion: 1, ref: groupRef });
  members.pop();
  assert.deepEqual(await call('stories.chat', target), { schemaVersion: 1, ref: '' });
});

test('real incoming story is acknowledged, then one local viewed write survives reopen with zero submissions', async (t) => {
  const logs = captureLogs(t);
  let f = await messagesFixture();
  try {
    const author = f.device(alice, 1), timestamp = f.h.clock.now - 5000;
    await f.pairWith(author);
    const incoming = await f.frame(author, { v: 1, kind: 'story', timestamp,
      text: { body: canary, background: '#3E6B14', font: 'display' }, caption: 'quartz-caption-canary', link: { url: link } }, { type: 'story' });
    await f.deliver([incoming]);
    assert.ok(f.h.acks.some((ack) => JSON.parse(ack).ack === JSON.parse(incoming).guid), 'inbound relay ack settled before viewing');
    const viewer = storiesViewerBoundary({ service: () => f.stories, members: () => f.h.chats.members(), allowed: () => true });
    const call = callWith({ ...f.handlers, ...viewer.handlers });
    const id = storyRecordId(alice, timestamp), before = f.h.store().get(storiesNamespace, id);
    assert.equal(before.viewed, false);
    const { revision } = await call('stories.status', {});
    const { ref } = await call('stories.list', { index: 0 });
    const checkpoint = () => [f.h.requests.length, f.h.acks.length, f.h.store().get('session', 'outbox'), f.messagePuts.length,
      f.h.puts.filter(({ id }) => id.startsWith('outbox')).length];
    const baseline = checkpoint();
    const directory = f.h.linked.s.dir, sealedBefore = await snapshotTree(directory);
    assert.deepEqual(await call('stories.open', { ref, index: -1 }), { schemaVersion: 1, count: 1, index: 0 });
    const target = { ref, index: 0 };
    assert.equal((await call('stories.story', target)).text, canary);
    assert.equal((await call('stories.chat', target)).ref, await f.ref('Alice Liddell'));
    assert.deepEqual(await call('stories.view', target), { schemaVersion: 1, done: true });
    const sealedViewed = await snapshotTree(directory);
    assert.deepEqual(Object.keys(sealedViewed), Object.keys(sealedBefore));
    const changed = Object.keys(sealedViewed).filter((path) => sealedViewed[path] !== sealedBefore[path]);
    assert.equal(changed.length, 1, 'one sealed file changes');
    assert.match(changed[0], /[/\\]inbox[/\\][0-9a-f]+\.rec$/);
    assert.deepEqual(await call('stories.view', target), { schemaVersion: 1, done: false });
    await f.settled('post-view relay and store settled');
    assert.deepEqual(f.h.store().get(storiesNamespace, id), { ...before, viewed: true });
    assert.deepEqual(await snapshotTree(directory), sealedViewed, 'a duplicate does not reseal the record');
    assert.equal(f.stories.revision(), revision + 1);
    assert.deepEqual(checkpoint(), baseline);
    const markers = [canary, link, 'quartz-caption-canary', 'Alice Liddell'];
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, markers), []);
    const observable = JSON.stringify([logs, f.h.requests, f.h.acks]);
    for (const marker of markers) assert.equal(observable.includes(marker), false);
    f = await f.relaunch();
    assert.equal(f.stories.stored()[0].viewed, true);
  } finally { await f.cleanup(); }
});

test('stale index, disabled service and forged calls cannot disclose or mark a different story', async () => {
  const now = 1_800_000_000_000, old = storedStory({ authorAci: alice, timestamp: now - storyLifetimeMs + 1 }),
    live = storedStory({ authorAci: alice, timestamp: now - 1000 });
  const f = viewerState({ seed: [old, live], now });
  const viewer = storiesViewerBoundary({ service: () => f.stories, members: () => [], allowed: () => true });
  const call = callWith(viewer.handlers);
  const { ref } = f.stories.list()[0];
  const target = { ref, index: 0 };
  assert.deepEqual(Object.keys(viewer.handlers), channels);
  assert.deepEqual(Object.keys(capabilities).slice(-6), channels);
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assert.ok(preload.includes(channels.map((name) => `'${name}'`).join(', ')));
  for (const channel of channels) {
    const request = channel === 'stories.media' ? { ...target, muted: true, paused: false } : target;
    assert.equal(validateCapabilityRequest(channel, request).ok, true);
    assert.equal(validateCapabilityRequest(channel, { ...request, url: link }).ok, false);
    assert.equal(validateCapabilityRequest(channel, { ...request, ref: '../file' }).ok, false);
    assert.equal(validateCapabilityRequest(channel, { ...request, index: 500 }).ok, false);
    await assert.rejects(call(channel, request, 'file:///app/dist/renderer/story-video.html'), /capability refused/);
  }
  assert.deepEqual(await call('stories.open', { ref: 'a'.repeat(32), index: 0 }), { schemaVersion: 1, count: 0, index: 0 });
  await call('stories.open', target);
  await call('stories.story', target);
  assert.deepEqual(await call('stories.chat', target), { schemaVersion: 1, ref: '' }, 'missing chat');
  f.clock.now++;
  await assert.rejects(call('stories.view', target), /capability refused/);
  assert.deepEqual(f.writes, []);
  await call('stories.open', target);
  await call('stories.story', target);
  await f.stories.setEnabled(false);
  await assert.rejects(call('stories.view', target), /capability refused/);
  assert.equal(f.writes.some(({ value }) => value?.viewed === true), false);
});

for (const transition of ['close', 'reopen the same story', 'protect']) test(`queued view of displayed text during ${transition}`, async (t) => {
  const now = 1_800_000_000_000;
  const selected = storedStory({ authorAci: alice, timestamp: now - 1000 });
  const { stories, store, writes } = viewerState({ seed: [selected], now });
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  await call('stories.open', target);
  await call('stories.story', target);

  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const put = store.put, incomingId = storyRecordId(alice, now);
  t.mock.method(store, 'put', async (ns, id, value) => {
    if (id === incomingId) { started.resolve(); await release.promise; }
    return put(ns, id, value);
  });
  const revision = stories.revision();
  const incoming = stories.accept(alice, { ...selected, timestamp: now }, null);
  let viewed;
  try {
    await within(started.promise, 'incoming story holds the serialized write');
    viewed = call('stories.view', target);
    if (transition === 'protect') viewer.protect();
    else {
      await call('stories.open', { ref: '', index: -1 });
      if (transition === 'reopen the same story') {
        await call('stories.open', target);
        assert.equal((await call('stories.story', target)).viewed, '0');
      }
    }
  } finally {
    release.resolve();
    await within(stories.settled(), 'incoming story and queued view settled');
  }
  assert.equal(await incoming, null);
  const remainsShown = transition === 'protect', selectedId = storyRecordId(alice, selected.timestamp);
  assert.deepEqual(await viewed, { schemaVersion: 1, done: remainsShown });
  if (remainsShown) assert.equal((await call('stories.view', target)).done, false, 'duplicate view');
  assert.deepEqual(writes.map(({ id }) => id), remainsShown ? [incomingId, selectedId] : [incomingId]);
  assert.equal(stories.revision(), revision + (remainsShown ? 2 : 1));
  assert.equal(store.get(storiesNamespace, selectedId).viewed, remainsShown);
  if (transition === 'reopen the same story') {
    assert.equal((await call('stories.view', target)).done, true, 'the reopened viewer can mark its own display');
    assert.deepEqual(writes.map(({ id }) => id), [incomingId, selectedId]);
  }
});

test('a viewer snapshot extends for an append and refuses an insertion after the selected story', async () => {
  const now = 1_800_000_000_000;
  const first = storedStory({ authorAci: alice, timestamp: now - 3000, viewed: true });
  const last = storedStory({ authorAci: alice, timestamp: now - 1000 });
  const { stories, writes } = storyState({ seed: [first, last], now, members: () => [{ aci: alice, row: { kind: 'direct' } }] });
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  const accept = async (timestamp) => assert.equal(await stories.accept(alice, {
    timestamp, text: last.text, attachment: null, caption: null, link: null, groupId: null,
  }, null), null);
  await call('stories.open', target);
  const display = await call('stories.story', target);
  assert.equal(display.viewed, '10');
  for (const viewed of ['1', '100', '1x']) {
    const malformed = callWith({ 'stories.story': () => ({ ...display, viewed }) });
    await assert.rejects(malformed('stories.story', target), /capability/);
  }
  await accept(now);
  assert.equal((await call('stories.story', target)).viewed, '100');
  assert.equal((await call('stories.story', { ...target, index: 2 })).count, 3);
  await call('stories.story', target);
  await accept(now - 2000);
  await assert.rejects(call('stories.story', target), /capability refused/);
  await assert.rejects(call('stories.story', { ...target, index: 1 }), /capability refused/);
  await assert.rejects(call('stories.view', target), /capability refused/);
  assert.equal(writes.length, 2, 'only the two incoming stories wrote records');
  await call('stories.open', target);
  assert.equal((await call('stories.story', target)).viewed, '1000');
});

test('a held media operation cannot survive loss of the store or sender eligibility', async (t) => {
  const seed = storedStory({ authorAci: alice, timestamp: 1_800_000_000_000 });
  seed.text = null;
  seed.attachment = { attachmentId: alice, contentType: 'image/png', viewOnce: false, size: 16,
    key: Buffer.alloc(32, 1).toString('base64'), nonce: Buffer.alloc(12, 2).toString('base64'), digest: Buffer.alloc(32, 3).toString('base64') };
  for (const change of ['disable', 'unlink', 'replace', 'block', 'membership']) {
    await t.test(change, async () => {
      const entry = change === 'membership' ? { ...seed, authorAci: bob, groupId } : seed;
      const f = viewerState({}), replacement = viewerState({ seed: [entry] });
      const started = Promise.withResolvers(), release = Promise.withResolvers();
      const rgba = new Uint8Array(4).fill(42);
      let store = f.store, downloads = 0, revocations = 0;
      const service = createStories({ store: () => store, now: () => f.clock.now, timer: () => () => {},
        viewerPolicyCurrent: () => viewerPolicyCurrent(store) });
      assert.equal(await service.accept(entry.authorAci, { ...entry, attachment: decodeFile(entry.attachment) }, entry.groupId), null);
      const viewer = storiesViewerBoundary({ service: () => store ? service : null, allowed: () => true, revokePixels: () => { revocations++; },
        media: async (_pointer, signal) => {
          downloads++;
          started.resolve(signal);
          await release.promise;
          return { state: 'photo', pixels: { width: 1, height: 1, rgba } };
        },
      });
      const call = callWith(viewer.handlers), target = { ref: service.list()[0].ref, index: 0 };
      await call('stories.open', target);
      await call('stories.story', target);
      const media = call('stories.media', { ...target, muted: true, paused: false });
      try {
        const signal = await within(started.promise, `${change}: media operation started`);
        if (change === 'disable') await service.setEnabled(false);
        else if (change === 'block') {
          const state = readAccountState(store);
          await store.put('profile', 'account-state', { ...state, versions: { ...state.versions, [`block:${alice}`]: [f.clock.now, '1'] } });
          // Even before the sync callback, a new request must recheck the cached selection.
          await assert.rejects(call('stories.media', { ...target, muted: true, paused: false }), /capability refused/);
        } else if (change === 'membership') {
          const state = store.get(syncNamespace, linkedStateRecordId);
          state.groups[0].members = state.groups[0].members.filter((member) => member.aci !== bob);
          await store.put(syncNamespace, linkedStateRecordId, state);
        } else store = change === 'replace' ? replacement.store : null;
        if (change === 'membership') {
          assert.equal(signal.aborted, false, 'the post-decode check must observe the commit before any notification');
        } else {
          viewer.revalidate();
          assert.equal(signal.aborted, true);
          assert.equal(revocations, 1);
        }
      } finally {
        release.resolve();
        await within(media, `${change}: media operation returned`);
      }
      assert.deepEqual(await media, { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '', duration: 0, position: 0 });
      assert.deepEqual([...rgba], [0, 0, 0, 0]);
      await assert.rejects(call('stories.view', target), /capability refused/);
      assert.equal(f.writes.some(({ value }) => value?.viewed === true), false);
      assert.deepEqual(replacement.writes, []);
      if (change === 'block' || change === 'membership') {
        assert.equal((await call('stories.open', target)).count, 0);
        await assert.rejects(call('stories.story', target), /capability refused/);
        await assert.rejects(call('stories.media', { ...target, muted: true, paused: false }), /capability refused/);
        assert.equal(downloads, 1);
      }
    });
  }
});

test('received media success and forced failure keep attachment and key canaries out of diagnostics, logs, relay and disk', async (t) => {
  const f = await messagesFixture();
  const attachmentId = '37aa58cf-70e8-415f-9492-6d31d9986940';
  const fileName = 'quartz-private-file-name.png', caption = 'quartz-private-media-caption';
  const signedUrl = 'https://example.org/quartz-private-signed-get';
  const key = Buffer.from('quartz-private-media-key-marker!');
  const nonce = Buffer.alloc(12, 0xb6), plain = Buffer.from('quartz-private-media-bytes');
  const sealed = sealChunked(key, nonce, plain);
  const pointer = { attachmentId, fileName, contentType: 'image/png', viewOnce: false, size: plain.length,
    key: key.toString('base64'), nonce: nonce.toString('base64'), digest: createHash('sha256').update(sealed).digest('base64') };
  const captures = captureLogs(t);
  try {
    const author = f.device(alice, 1), timestamp = f.h.clock.now - 5000;
    await f.pairWith(author);
    await f.deliver([await f.frame(author, { v: 1, kind: 'story', timestamp, attachment: pointer, caption, link: { url: link } }, { type: 'story' })]);
    const auth = { aci: alice, deviceId: 2, authPassword: 'quartz-private-auth' };
    let fail = false;
    const routes = attachmentRoutes(async () => ({ status: 200, body: Buffer.from(JSON.stringify({ downloadUrl: signedUrl })) }));
    const viewer = storiesViewerBoundary({ service: () => f.stories, allowed: () => true, media: storyMedia({
      auth: () => auth, routes, transfer: { get: async () => {
        if (fail) throw new Error(`${signedUrl} ${attachmentId} ${pointer.key}`);
        return Buffer.from(sealed);
      } }, decoder: { view: async (bytes) => {
        assert.deepEqual(bytes, plain);
        return { ok: true, view: { width: 2, height: 1, rgba: new Uint8Array(8) } };
      } },
    }) });
    const call = callWith({ ...f.handlers, ...viewer.handlers });
    assert.equal((await call('stories.status', {})).rows, 1);
    const { ref } = await call('stories.list', { index: 0 });
    const target = { ref, index: 0 }, mediaRequest = { ...target, muted: true, paused: false };
    await call('stories.open', target);
    const display = await call('stories.story', target);
    assert.equal(display.caption, caption);
    const revision = f.stories.revision();
    assert.equal((await call('stories.view', target)).done, false, 'the caption alone does not expose the photo');
    fail = true;
    assert.equal((await call('stories.media', mediaRequest)).state, 'transport');
    assert.equal((await call('stories.view', target)).done, false, 'a failed download does not expose the photo');
    assert.equal(f.stories.revision(), revision);
    assert.equal(f.stories.stored()[0].viewed, false);
    fail = false;
    const success = await call('stories.media', mediaRequest);
    assert.equal(success.state, 'photo');
    assert.equal((await call('stories.view', target)).done, true);
    fail = true;
    const failure = await call('stories.media', mediaRequest);
    assert.deepEqual(failure, { schemaVersion: 1, state: 'transport', width: 0, height: 0, rgba: '', duration: 0, position: 0 });
    await f.settled('media success and failure settled');
    const privateFields = [attachmentId, fileName, signedUrl, link, key.toString(), key.toString('hex'), pointer.key,
      pointer.nonce, pointer.digest, auth.authPassword, plain.toString()];
    for (const marker of privateFields) assert.equal(JSON.stringify([display, success, failure]).includes(marker), false);
    const canaries = [...privateFields, caption, display.name];
    const observable = Buffer.from(JSON.stringify([captures, f.h.requests, f.h.acks]));
    assert.equal(canaries.some((marker) => observable.includes(marker)), false);
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [...canaries, key, nonce, plain]), []);
  } finally { await f.cleanup(); }
});

test('a full group viewer row reads one policy snapshot and checks fresh policy on reuse', async (t) => {
  const snapshot = JSON.parse(vector.snapshot), group = snapshot.groups.find((row) => row.groupId === groupId);
  const now = 1_800_000_000_000;
  group.members = Array.from({ length: maxStories }, (_, i) => ({
    aci: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'member',
  }));
  const seed = group.members.map(({ aci }, i) => storedStory({ authorAci: aci, groupId, timestamp: now - maxStories + i }));
  const { stories, store, clock } = viewerState({ now, seed, snapshot });
  const { ref } = stories.list()[0];
  const get = t.mock.method(store, 'get');
  const row = stories.viewerRow(ref);
  assert.equal(row?.entries.length, maxStories);
  for (const id of [linkedStateRecordId, 'account-state']) {
    assert.equal(get.mock.calls.filter((call) => call.arguments[1] === id).length, 1, id);
  }
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true });
  const call = callWith(viewer.handlers);
  await call('stories.open', { ref, index: 0 });
  get.mock.resetCalls();
  clock.now += 60_000;
  for (const index of [0, 1, 2, maxStories - 1]) {
    const display = await call('stories.story', { ref, index });
    assert.equal(display.count, maxStories);
    assert.equal(display.age, '1 min ago');
  }
  assert.equal(get.mock.calls.some(({ arguments: [ns, id] }) => ns === storiesNamespace && id === storyRecordId(seed[0].authorAci, seed[0].timestamp)), false,
    'opening and stepping through a current row requires no second story scan');
  const index = maxStories - 1, state = readAccountState(store);
  await store.put('profile', 'account-state', { ...state, versions: { ...state.versions, [`block:${seed[index].authorAci}`]: [now, '1'] } });
  assert.equal(row.current(index), false);
  assert.equal(row.current(0), false, 'a policy commit invalidates the snapshot, including its indices');
  assert.equal(stories.viewerRow(ref).entries.length, maxStories - 1);
});

test('marking each story of a full row viewed reads one story record per view and keeps the bound row current', async (t) => {
  const snapshot = JSON.parse(vector.snapshot), group = snapshot.groups.find((row) => row.groupId === groupId);
  const now = 1_800_000_000_000;
  group.members = Array.from({ length: maxStories }, (_, i) => ({
    aci: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'member',
  }));
  const seed = group.members.map(({ aci }, i) => storedStory({ authorAci: aci, groupId, timestamp: now - maxStories + i }));
  const { stories, store } = viewerState({ now, seed, snapshot });
  const { ref } = stories.list()[0];
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true });
  const call = callWith(viewer.handlers);
  assert.equal((await call('stories.open', { ref, index: -1 })).index, 0);
  const revision = stories.revision();
  const get = t.mock.method(store, 'get');
  const storyReads = () => get.mock.calls.filter(({ arguments: [ns, id] }) => ns === storiesNamespace && id.startsWith('story/')).length;
  for (let index = 0; index < maxStories; index++) {
    get.mock.resetCalls();
    assert.equal((await call('stories.story', { ref, index })).viewed[index], '0');
    assert.equal((await call('stories.view', { ref, index })).done, true);
    assert.ok(storyReads() <= 1, `view ${index} read ${storyReads()} story records`);
    assert.equal((await call('stories.story', { ref, index })).viewed[index], '1', 'the bound row reports the flag it wrote');
  }
  assert.equal(stories.revision(), revision + maxStories, 'each first view moves the list revision once');
  await call('stories.story', { ref, index: 0 });
  assert.equal((await call('stories.view', { ref, index: 0 })).done, false, 'a repeated view writes nothing');
  assert.ok(stories.stored().every((entry) => entry.viewed), 'every sealed record carries the viewed flag');
  assert.equal(stories.list()[0].section, 'viewed');
});

test('video frame polls reuse committed policy and recheck an expired index before returning pixels', async (t) => {
  const now = 1_800_000_000_000;
  const old = storedStory({ authorAci: alice, timestamp: now - storyLifetimeMs + 1 });
  const video = storedStory({ authorAci: alice, timestamp: now - 1000 });
  video.text = null;
  video.attachment = { attachmentId: alice, contentType: 'video/mp4', viewOnce: false, size: 16,
    key: Buffer.alloc(32, 1).toString('base64'), nonce: Buffer.alloc(12, 2).toString('base64'), digest: Buffer.alloc(32, 3).toString('base64') };
  const f = viewerState({ seed: [old, video], now });
  let reads = 0, stopped = 0;
  const service = { ...f.stories, viewerRow: (ref) => { reads++; return f.stories.viewerRow(ref); } };
  const viewer = storiesViewerBoundary({ service: () => service, allowed: () => true,
    media: async () => ({ state: 'video', output: { keepAlive: () => true, stop: () => { stopped++; },
      frame: async () => ({ width: 1, height: 1, rgba: new Uint8Array(4), duration: 1000, position: 30 }) } }),
  });
  const call = callWith(viewer.handlers), target = { ref: f.stories.list()[0].ref, index: 1 };
  const poll = () => call('stories.media', { ...target, muted: true, paused: false });
  await call('stories.open', target);
  assert.equal((await call('stories.story', target)).duration, 0, 'the stored pointer has no declared duration');
  assert.equal((await poll()).state, 'busy');
  const get = t.mock.method(f.store, 'get');
  for (let i = 0; i < 5; i++) {
    const frame = await poll();
    assert.deepEqual([frame.state, frame.duration, frame.position], ['video', 1000, 30],
      'older pointers use the decoded duration and position');
  }
  assert.equal(reads, 1, 'open materializes the row once for selection and playback');
  assert.ok(get.mock.calls.every(({ arguments: [, id] }) => id !== linkedStateRecordId && id !== 'account-state'),
    'steady playback checks commit tokens before and after each frame');
  f.clock.now++;
  await assert.rejects(poll(), /capability refused/);
  assert.equal(reads, 2);
  assert.equal(stopped, 1);
});

test('losing permission during a playing frame stops the video host before replying', async () => {
  const seed = storedStory({ authorAci: alice, timestamp: 1_800_000_000_000 });
  seed.text = null;
  seed.attachment = { attachmentId: alice, contentType: 'video/mp4', viewOnce: false, size: 16,
    key: Buffer.alloc(32, 1).toString('base64'), nonce: Buffer.alloc(12, 2).toString('base64'), digest: Buffer.alloc(32, 3).toString('base64') };
  const { stories } = viewerState({ seed: [seed] });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const rgba = new Uint8Array(4).fill(42);
  let allowed = true, stops = 0, revocations = 0;
  const viewer = storiesViewerBoundary({
    service: () => stories, allowed: () => allowed, revokePixels: () => { revocations++; },
    media: async () => ({ state: 'video', output: {
      keepAlive: () => true,
      stop: () => { stops++; },
      frame: async ({ muted, paused }) => {
        if (muted && paused) return { width: 1, height: 1, rgba: new Uint8Array(4), duration: 1000, position: 0 };
        started.resolve({ muted, paused });
        await release.promise;
        return { width: 1, height: 1, rgba, duration: 1000, position: 100 };
      },
    } }),
  });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  const poll = () => call('stories.media', { ...target, muted: false, paused: false });
  await call('stories.open', target);
  await call('stories.story', target);
  assert.equal((await poll()).state, 'busy');
  const playing = poll();
  try {
    assert.deepEqual(await within(started.promise, 'playing frame started'), { muted: false, paused: false });
    assert.equal(stops, 0);
    allowed = false;
  } finally {
    release.resolve();
    await within(playing, 'playing frame returned');
  }
  assert.equal((await playing).state, 'protected');
  assert.equal(stops, 1);
  assert.equal(revocations, 1);
  assert.deepEqual([...rgba], [0, 0, 0, 0]);
});

test('a short decoded video holds its last frame for the declared duration and honors pause', async (t) => {
  const seed = storedStory({ authorAci: alice, timestamp: 1_800_000_000_000 });
  seed.text = null;
  seed.attachment = { attachmentId: alice, contentType: 'video/mp4', viewOnce: false, size: 16, duration: 5000,
    key: Buffer.alloc(32, 1).toString('base64'), nonce: Buffer.alloc(12, 2).toString('base64'), digest: Buffer.alloc(32, 3).toString('base64') };
  const { stories, store } = viewerState({ seed: [seed] });
  let now = 0, frameReads = 0;
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true, playbackNow: () => now,
    media: async () => ({ state: 'video', output: { keepAlive: () => true, stop() {},
      frame: async () => {
        frameReads++;
        return { width: 1, height: 1, rgba: new Uint8Array(4), duration: 1500, position: 1500 };
      } } }),
  });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  const poll = (paused) => call('stories.media', { ...target, muted: true, paused });
  await call('stories.open', target);
  await call('stories.story', target);
  assert.equal((await poll(false)).state, 'busy');
  const first = await poll(false);
  assert.deepEqual([first.state, first.duration, first.position], ['video', 5000, 1500]);
  now += 500;
  const get = t.mock.method(store, 'get');
  assert.equal((await poll(true)).position, 2000);
  for (const id of [linkedStateRecordId, 'account-state']) {
    assert.equal(get.mock.calls.filter((call) => call.arguments[1] === id).length, 0, id);
  }
  now += 4000;
  assert.equal((await poll(false)).position, 2000);
  now += 2999;
  assert.equal((await poll(false)).position, 4999);
  now++;
  const ended = await poll(false);
  assert.deepEqual(ended, { schemaVersion: 1, state: 'held-frame', width: 0, height: 0, rgba: '', duration: 5000, position: 5000 });
  assert.equal(frameReads, 2);
});

test('protected media withholds its caption and link and refuses the OS opener', async () => {
  const seed = storedStory({ authorAci: alice, timestamp: 1_800_000_000_000 });
  Object.assign(seed, { text: null, caption: canary, link, attachment: {
    attachmentId: alice, contentType: 'image/png', viewOnce: false, size: 16,
    key: Buffer.alloc(32, 1).toString('base64'), nonce: Buffer.alloc(12, 2).toString('base64'), digest: Buffer.alloc(32, 3).toString('base64'),
  } });
  const { stories } = viewerState({ seed: [seed] }), opened = [];
  let allowed = true;
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => allowed,
    openLink: async (url) => { opened.push(url); return true; } });
  const call = callWith(viewer.handlers), target = { ref: stories.list()[0].ref, index: 0 };
  await call('stories.open', target);
  const visible = await call('stories.story', target);
  assert.deepEqual([visible.reveal, visible.caption, visible.hasLink], [true, canary, true]);
  assert.equal((await call('stories.openLink', target)).opened, true);

  const assertHidden = async () => {
    const hidden = await call('stories.story', target);
    assert.deepEqual([hidden.reveal, hidden.caption, hidden.hasLink], [false, '', false]);
    await assert.rejects(call('stories.openLink', target), /capability refused/);
    assert.deepEqual(opened, [link]);
  };
  allowed = false;
  await assertHidden();
  viewer.protect();
  allowed = true;
  await assertHidden();
});

test('the Story link stays main-only and shares the Messages OS-browser rate limit', async () => {
  const seed = storedStory({ authorAci: alice, timestamp: 1_800_000_000_000 });
  seed.link = link;
  const f = viewerState({ seed: [seed] }), opened = [];
  let now = 0;
  const openLink = storedLinkOpener(async (url) => { opened.push(url); }, () => now);
  const viewer = storiesViewerBoundary({ service: () => f.stories, allowed: () => true, openLink });
  const chatRef = 'a'.repeat(32), messageRef = 'b'.repeat(32), messageLink = 'https://example.org/message';
  const messages = messageLinksBoundary(() => ({ transcript: () => ({ focus: 0, messages: [{ messageRef, text: messageLink }] }) }),
    () => ({ rows: () => [{ ref: chatRef }] }), openLink);
  const call = callWith({ ...viewer.handlers, ...messages });
  const { ref } = f.stories.list()[0], target = { ref, index: 0 };
  await call('stories.open', target);
  const story = await call('stories.story', target);
  assert.equal(story.hasLink, true);
  assert.equal(JSON.stringify(story).includes(link), false);
  assert.equal((await call('stories.openLink', target)).opened, true);
  assert.equal((await call('messages.openUrl', { chatRef, messageRef, index: 0 })).opened, false);
  now = 1000;
  assert.equal((await call('messages.openUrl', { chatRef, messageRef, index: 0 })).opened, true);
  assert.equal((await call('stories.openLink', target)).opened, false);
  await assert.rejects(call('stories.openLink', { ...target, url: 'https://example.org/forged' }), /capability refused/);
  assert.deepEqual(opened, [link, messageLink]);
});

test('the video host has an exact bundled request allowlist', async () => {
  const entry = 'file:///app/dist/renderer/story-video.html';
  assert.equal(mayStoryVideoRequest(entry, entry), true);
  assert.equal(mayStoryVideoRequest(new URL('./story-video.js', entry).href, entry), true);
  for (const url of [entrypoint, entry + '?other', 'https://example.org/fetch', 'file:///etc/passwd', 'devtools://inspect/']) {
    assert.equal(mayStoryVideoRequest(url, entry), false);
  }
  const host = await readFile(new URL('../src/renderer/story-video.html', import.meta.url), 'utf8');
  assert.match(host, /default-src 'none'; script-src 'self'; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'/);
});
