// MSGR-23.4-DESKTOP (tests named MSGR-23.4): the three stories.* capabilities through the PRODUCTION dispatcher (security.ts
// dispatchCapability over stories-boundary.ts): their exact registry schemas, whole-call refusals, the no-service form, and the
// main.ts composition pins (the service handed to the message path, swept at launch before the link flow, served, stopped).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import * as boundaryModule from '../dist/main/stories-boundary.js';
import { createStories, storiesFormat, storiesNamespace, storyRecordId, storiesSettingsFormat, storiesSettingsId, storyLifetimeMs } from '../dist/main/stories.js';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { launchSources } from './probe/evidence.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const memoryStore = () => { const m = new Map(); return { get: (ns, id) => m.get(`${ns}/${id}`),
  ids: (ns) => [...m.keys()].filter((id) => id.startsWith(`${ns}/`)).map((id) => id.slice(ns.length + 1)),
  put: async (ns, id, v) => { m.set(`${ns}/${id}`, structuredClone(v)); } }; };
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });

test('MSGR-23.4: the registry gains exactly stories.status, stories.list and stories.setEnabled (then MSGR-16.1-DESKTOP privacy.*), with no id, aci or key field', () => {
  // MSGR-23.20-DESKTOP: stories.post follows them (one more channel after the three); MSGR-23.22-DESKTOP: the five custom-list channels after that.
  // MSGR-23.10-DESKTOP: and the two group-audience channels after those (the tail offsets moved by two); MSGR-15.9-DESKTOP's six call.*, then MSGR-15.14-DESKTOP's four calls.*, close the registry.
  assert.deepEqual(Object.keys(capabilities).slice(-42, -39), ['stories.status', 'stories.list', 'stories.setEnabled']);
  assert.deepEqual(capabilities['stories.status'], { request: {}, response: { schemaVersion: 'number', enabled: 'boolean', rows: 'number', revision: 'number' } });
  assert.deepEqual(capabilities['stories.list'], { request: { index: 'number' },
    response: { schemaVersion: 'number', found: 'boolean', ref: 'string', name: 'string', meta: 'string', section: 'string', group: 'boolean' } });
  assert.deepEqual(capabilities['stories.setEnabled'], { request: { on: 'boolean' }, response: { schemaVersion: 'number', done: 'boolean' } });
  for (const channel of ['stories.status', 'stories.list', 'stories.setEnabled']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) assert.doesNotMatch(field, /aci|groupId|key|timestamp|id$/i, `${channel}.${field}`);
  }
  assert.deepEqual(Object.keys(boundaryModule), ['maxListedStories', 'storiesBoundary']);
});

test('MSGR-23.4: malformed requests are refused whole before the boundary', async () => {
  let reached = 0;
  const handlers = boundaryModule.storiesBoundary(() => { reached++; return null; });
  for (const [channel, payload] of [['stories.list', {}], ['stories.list', { index: '0' }], ['stories.list', { index: 0, extra: 1 }], ['stories.setEnabled', { on: 'false' }],
    ['stories.setEnabled', {}], ['stories.status', { enabled: true }]]) {
    assert.deepEqual(validateCapabilityRequest(channel, payload).ok, false, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(call(handlers, channel, payload), /capability refused/);
  }
  assert.equal(reached, 0, 'no refused request reached the boundary');
  for (const index of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2]) await assert.rejects(call(handlers, 'stories.list', { index }), /capability refused/, String(index));
});

test('MSGR-23.4: without a service (unlinked) Stories answers off and empty, and the switch does nothing', async () => {
  const handlers = boundaryModule.storiesBoundary(() => null);
  assert.deepEqual(await call(handlers, 'stories.status', {}), { schemaVersion: 1, enabled: false, rows: 0, revision: 0 });
  assert.deepEqual(await call(handlers, 'stories.list', { index: 0 }), { schemaVersion: 1, found: false, ref: '', name: '', meta: '', section: '', group: false });
  assert.deepEqual(await call(handlers, 'stories.setEnabled', { on: false }), { schemaVersion: 1, done: false });
});

test('MSGR-23.4: an off-schema stories record fails closed (nothing listed) and is never overwritten; the switch record is local and exact', async () => {
  const store = memoryStore();
  const id = storyRecordId('00000000-0000-4000-8000-000000000001', 1);
  await store.put(storiesNamespace, id, { format: storiesFormat, authorAci: 'x' });
  const stories = createStories({ store: () => store, now: () => 1_800_000_000_000, timer: () => () => {} });
  const handlers = boundaryModule.storiesBoundary(() => stories);
  assert.deepEqual(await call(handlers, 'stories.status', {}), { schemaVersion: 1, enabled: true, rows: 0, revision: 0 });
  assert.equal(stories.stored(), null);
  assert.equal(await stories.sweep(), 0);
  assert.deepEqual(store.get(storiesNamespace, id), { format: storiesFormat, authorAci: 'x' }, 'never overwritten by a sweep');
  assert.deepEqual(await call(handlers, 'stories.setEnabled', { on: false }), { schemaVersion: 1, done: false }, 'off-schema is never overwritten by a setting change');
  await store.put(storiesNamespace, id, null);
  assert.deepEqual(await call(handlers, 'stories.setEnabled', { on: false }), { schemaVersion: 1, done: true });
  assert.deepEqual(store.get(storiesNamespace, storiesSettingsId), { format: storiesSettingsFormat, enabled: false });
  assert.equal((await call(handlers, 'stories.status', {})).enabled, false);
});

test('MSGR-23.4: fetching 500 rows reuses one status derivation, with no further story scans, record reads or title resolution', async () => {
  const now = 1_800_000_000_000, records = memoryStore(), direct = new Map();
  for (let i = 0; i < 500; i++) {
    const authorAci = `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`, timestamp = now - i * 60_000;
    direct.set(authorAci, `Author ${i}`);
    await records.put(storiesNamespace, storyRecordId(authorAci, timestamp), { format: storiesFormat, ...storedStory({ authorAci, timestamp }) });
  }
  let reads = 0, scans = 0, titles = 0;
  const store = { ...records, get: (ns, id) => { if (ns === storiesNamespace && id.startsWith('story/')) reads++; return records.get(ns, id); },
    ids: (ns) => { scans++; return records.ids(ns); } };
  const stories = createStories({ store: () => store, now: () => now, timer: () => () => {}, titles: () => { titles++; return { direct, groups: new Map() }; } });
  const handlers = boundaryModule.storiesBoundary(() => stories);
  assert.equal((await call(handlers, 'stories.list', { index: 0 })).found, false, 'no snapshot before status');
  assert.deepEqual([reads, scans, titles], [0, 0, 0]);
  assert.equal((await call(handlers, 'stories.status', {})).rows, 500);
  assert.deepEqual([reads, scans, titles], [500, 1, 1]);
  const rows = await Promise.all(Array.from({ length: 500 }, (_, index) => call(handlers, 'stories.list', { index })));
  assert.ok(rows.every((r) => r.found));
  assert.deepEqual(rows.map((r) => r.name), Array.from({ length: 500 }, (_, i) => `Author ${i}`));
  assert.equal(new Set(rows.map((r) => r.ref)).size, 500);
  assert.equal((await call(handlers, 'stories.list', { index: 500 })).found, false);
  assert.deepEqual([reads, scans, titles], [500, 1, 1], 'row retrieval does not derive the list again');
  assert.equal((await call(handlers, 'stories.status', {})).rows, 500);
  assert.deepEqual([reads, scans, titles], [1000, 1, 2], 'the next status revalidates only live story IDs, without scanning the inbox');
});

test('MSGR-23.4: repeated status polls stay bounded after thousands of retained tombstones and unrelated inbox writes, including a relaunch', async () => {
  let now = 1_800_000_000_000, scans = 0, reads = 0;
  const records = memoryStore(), authorAci = '00000000-0000-4000-8000-000000000001';
  for (let i = 0; i < 5000; i++) {
    await records.put(storiesNamespace, storyRecordId(authorAci, i), null);
    await records.put('inbox', `unrelated/${i}`, { retained: true });
  }
  const expiring = storedStory({ authorAci, timestamp: now - storyLifetimeMs + 1 });
  const live = storedStory({ authorAci, timestamp: now - 3_600_000, viewed: true });
  for (const story of [expiring, live]) await records.put(storiesNamespace, storyRecordId(authorAci, story.timestamp), { format: storiesFormat, ...story });
  const store = { ...records, ids: (ns) => { scans++; return records.ids(ns); },
    get: (ns, id) => { if (ns === storiesNamespace && id.startsWith('story/')) reads++; return records.get(ns, id); } };
  const create = () => createStories({ store: () => store, now: () => now, timer: () => () => {} });
  const stories = create(), handlers = boundaryModule.storiesBoundary(() => stories);
  assert.equal((await call(handlers, 'stories.status', {})).rows, 1);
  assert.deepEqual([reads, scans], [5002, 1], 'bootstrap discovers the live IDs once');
  for (let i = 5000; i < 6000; i++) {
    await records.put(storiesNamespace, storyRecordId(authorAci, i), null);
    await records.put('inbox', `unrelated/${i}`, { retained: true });
  }
  reads = 0;
  for (let i = 0; i < 100; i++) assert.equal((await call(handlers, 'stories.status', {})).rows, 1);
  assert.deepEqual([reads, scans], [200, 1], 'polls read the two live records, never historical tombstones or unrelated IDs');
  now++;
  assert.equal(await stories.sweep(), 1);
  assert.equal(records.get(storiesNamespace, storyRecordId(authorAci, expiring.timestamp)), null);
  reads = 0;
  for (let i = 0; i < 100; i++) assert.equal((await call(handlers, 'stories.status', {})).rows, 1);
  assert.deepEqual([reads, scans], [100, 1], 'a successful purge removes its ID from subsequent lookups');
  const relaunched = create(), next = boundaryModule.storiesBoundary(() => relaunched);
  assert.equal((await call(next, 'stories.status', {})).rows, 1);
  assert.equal(scans, 2, 'a fresh service reconstructs from the actual stored records');
  assert.equal((await call(next, 'stories.list', { index: 0 })).section, 'viewed');
  reads = 0;
  for (let i = 0; i < 100; i++) assert.equal((await call(next, 'stories.status', {})).rows, 1);
  assert.deepEqual([reads, scans], [100, 2], 'relaunch returns to bounded live-record lookups after bootstrap');
});

test('MSGR-23.4: cached rows cannot outlive disable, unlink, store replacement, revision or expiry even without another status poll', async () => {
  const now = 1_800_000_000_000, authorAci = '00000000-0000-4000-8000-000000000001';
  for (const action of ['disable', 'direct-disable', 'unlink', 'service-replaced', 'store-replaced', 'store-unavailable', 'unreadable-setting', 'revision', 'expiry']) {
    const store = memoryStore(), entry = storedStory({ authorAci, timestamp: now });
    await store.put(storiesNamespace, storyRecordId(authorAci, now), { format: storiesFormat, ...entry });
    let clock = now, openStore = store;
    const stories = createStories({ store: () => openStore, now: () => clock, timer: () => () => {} });
    let current = stories;
    const handlers = boundaryModule.storiesBoundary(() => current);
    assert.equal((await call(handlers, 'stories.status', {})).rows, 1);
    assert.equal((await call(handlers, 'stories.list', { index: 0 })).found, true);
    if (action === 'disable') await call(handlers, 'stories.setEnabled', { on: false });
    if (action === 'direct-disable') await stories.setEnabled(false);
    if (action === 'unlink') current = null;
    if (action === 'service-replaced') current = createStories({ store: () => store, now: () => clock, timer: () => () => {} });
    if (action === 'store-replaced') openStore = memoryStore();
    if (action === 'store-unavailable') openStore = null;
    if (action === 'unreadable-setting') await store.put(storiesNamespace, storiesSettingsId, { format: 'unknown', enabled: true });
    if (action === 'revision') assert.equal(await stories.markViewed(authorAci, now), true);
    if (action === 'expiry') clock += storyLifetimeMs;
    assert.deepEqual(await call(handlers, 'stories.list', { index: 0 }), { schemaVersion: 1, found: false, ref: '', name: '', meta: '', section: '', group: false }, action);
  }
});

test('MSGR-23.4: expiry invalidates an aggregated snapshot before the sweep even when its row survives', async () => {
  let clock = 1_800_000_000_000;
  const store = memoryStore(), authorAci = '00000000-0000-4000-8000-000000000001';
  for (const timestamp of [clock - storyLifetimeMs + 10, clock - 3_600_000]) {
    await store.put(storiesNamespace, storyRecordId(authorAci, timestamp), { format: storiesFormat, ...storedStory({ authorAci, timestamp }) });
  }
  const stories = createStories({ store: () => store, now: () => clock, timer: () => () => {} });
  const handlers = boundaryModule.storiesBoundary(() => stories);
  const status = await call(handlers, 'stories.status', {});
  assert.equal(status.rows, 1);
  assert.equal((await call(handlers, 'stories.list', { index: 0 })).meta, '2 updates · 1 h ago');
  clock += 10;
  assert.equal(stories.revision(), status.revision, 'the timer has not swept');
  assert.equal((await call(handlers, 'stories.list', { index: 0 })).found, false, 'never return a stale count');
  assert.equal((await call(handlers, 'stories.status', {})).rows, 1);
  assert.equal((await call(handlers, 'stories.list', { index: 0 })).meta, '1 update · 1 h ago');
  assert.equal(stories.revision(), status.revision + 1, 'status signals expiry before the timer sweeps, even with the same row count');
  assert.equal((await call(handlers, 'stories.status', {})).revision, status.revision + 1, 'an unchanged poll never repeats the expiry');
  assert.equal(await stories.sweep(), 1);
  assert.equal(stories.revision(), status.revision + 1, 'physical cleanup does not repeat the visible expiry');
});

// MSGR-23.20-DESKTOP (tests named MSGR-23.20): stories.post through the PRODUCTION dispatcher over stories-boundary.ts and a recording
// poster; the main-process fan-out itself is test/stories-post.test.mjs.
const post = { text: 'Moving day is Sunday.', background: 'moss', font: 'display', link: '', audience: 'my-story' };
const recordingPoster = (state = 'posted') => { const calls = []; return { calls, post: async (input) => { calls.push(input); return state; } }; };
test('MSGR-23.20: the registry gains stories.post right after stories.setEnabled: {text, background, font, link, audience} -> {schemaVersion, state, note}, no aci, key or recipient field', () => {
  const keys = Object.keys(capabilities);
  assert.equal(keys[keys.indexOf('stories.setEnabled') + 1], 'stories.post');
  assert.deepEqual(capabilities['stories.post'], { request: { text: 'string', background: 'string', font: 'string', link: 'string', audience: 'string' },
    response: { schemaVersion: 'number', state: 'string', note: 'string' } });
});

test('MSGR-23.20 AC3/AC7: a malformed or out-of-bounds post (701 characters, blank, off-set background / font, http link, another audience) is refused whole before the poster', async () => {
  const poster = recordingPoster(), handlers = boundaryModule.storiesBoundary(() => null, () => poster);
  for (const [name, payload] of [['701 characters', { ...post, text: 'x'.repeat(701) }], ['blank', { ...post, text: ' \n ' }], ['background', { ...post, background: '#3e6b14' }],
    ['font', { ...post, font: 'serif' }], ['http link', { ...post, link: 'http://example.org' }], ['audience', { ...post, audience: 'everyone' }],
    ['extra field', { ...post, to: 'x' }], ['missing field', { text: 'x', background: 'moss', font: 'display', link: '' }], ['mistyped', { ...post, text: 7 }],
    ['wire hex instead of the swatch word', { ...post, background: '#3E6B14' }]]) {
    assert.equal(validateCapabilityRequest('stories.post', payload).ok, false, name);
    await assert.rejects(call(handlers, 'stories.post', payload), /capability refused/, name);
  }
  assert.equal(poster.calls.length, 0, 'no refused request reached the poster');
  assert.equal(validateCapabilityRequest('stories.post', { ...post, text: 'x'.repeat(700), link: 'https://example.org/rally' }).ok, true, '700 characters and an https link pass');
});

test('MSGR-23.20 AC5: the boundary relays the poster\'s state; failed carries the main process\'s note; no poster (unlinked) is unavailable', async () => {
  for (const state of ['posted', 'failed', 'refused', 'unavailable']) {
    const poster = recordingPoster(state), handlers = boundaryModule.storiesBoundary(() => null, () => poster);
    assert.deepEqual(await call(handlers, 'stories.post', post), { schemaVersion: 1, state, note: state === 'failed' ? "Couldn't post. Check your connection." : '' }, state);
    assert.deepEqual(poster.calls, [post]);
  }
  assert.deepEqual(await call(boundaryModule.storiesBoundary(() => null), 'stories.post', post), { schemaVersion: 1, state: 'unavailable', note: '' });
  // A poster answering anything outside the closed set is refused by the dispatcher's response check.
  await assert.rejects(call(boundaryModule.storiesBoundary(() => null, () => recordingPoster('sent')), 'stories.post', post), /capability refused/);
});

test('MSGR-23.4: main.ts composes stories as the ONE store-backed service: handed to the message path, swept at launch before the link flow, served while linked, stopped at quit', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /import \{ createStories \} from '\.\/stories\.js';/); assert.match(main, /import \{ storiesBoundary \} from '\.\/stories-boundary\.js';/);
  assert.match(main, /const stories = createStories\(\{ store: \(\) => openStore, ownAci, now: Date\.now, timer: \(fn, ms\) => \{ const t = setTimeout\(fn, ms\); t\.unref\(\);/);
  assert.match(main, /const stories = createStories\([^\n]*members: \(\) => chats\.members\(\)/, 'local acceptance comes from the production chat list');
  const compose = main.slice(main.indexOf('export async function composeLink'), main.indexOf('// Unlinking (MSGR-12.9-DESKTOP)'));
  assert.ok(compose.indexOf('await stories.start()') > 0 && compose.indexOf('await stories.start()') < compose.indexOf('link = createLinkFlow('), 'swept before the link flow exists');
  const messages = main.slice(main.indexOf('function composeMessages'), main.indexOf('// Encrypted attachments'));
  assert.match(messages, /stories: \(\) => stories,/);
  // MSGR-23.20-DESKTOP: the boundary also takes the story poster, served under the same linked condition.
  assert.match(main, /\.\.\.storiesBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? stories : null\), \(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? storyPoster : null\),\s*ownStoryMedia, \(\) => protection\.revealAllowed\(\)\)/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{[^\n]*stories\.stop\(\);/);
  const unlink = main.slice(main.indexOf('closeStore: async'), main.indexOf('wipeState: (pending)'));
  assert.ok(unlink.indexOf('stories.stop()') < unlink.indexOf('openStore = null'), 'timer work is cancelled before unlink removes the store port');
  assert.ok(unlink.indexOf('await stories.settled()') > 0 && unlink.indexOf('await stories.settled()') < unlink.indexOf('opened.store.close()'), 'an in-flight story write drains before store closure');
  assert.equal([...main.matchAll(/createStories\(/g)].length, 1, 'one service');
  for (const file of ['src/main/stories.ts', 'src/main/stories-boundary.ts', 'src/renderer/stories.js']) {
    assert.ok(launchSources.includes(file), `${file} must invalidate retained security evidence when changed`);
  }
});
