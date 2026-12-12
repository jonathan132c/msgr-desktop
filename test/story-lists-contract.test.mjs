// MSGR-23.22-DESKTOP (tests named MSGR-23.22): the custom-list STORED FORMAT msgr-story-lists/1: its golden record read by BOTH consumers
// (the listing and the poster), what the real producer writes pinned to the declared shape in contracts/msgr-23-22-desktop.yaml
// (parsed, so the record cannot be empty and this gate cannot be a no-op), every off-schema variant failing closed with the record
// never overwritten, the absent record, the whole-store wipe, the contract's send side, main.ts's composition, and that the module
// holds no logger. Production dispatcher / real encrypted store / real libsignal peers: fixtures/stories/list-harness.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceStore } from '../dist/main/device-store.js';
import { capabilities } from '../dist/main/security.js';
import * as securityModule from '../dist/main/stories-security.js';
import { wipeDeviceState } from '../dist/main/wipe.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { fakeSecretStore, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { launchSources } from './probe/evidence.mjs';
import { alice, erin, fay, listFixture } from './fixtures/stories/list-harness.mjs';

// The new modules and the contract record are read lazily and through the namespace, so this suite loads on a pre-fix base (no
// story-lists module, no contract record, no bounds) and fails there on its assertions, never on an import.
const listsModule = await import('../dist/main/story-lists.js').catch(() => ({}));
const { storyListFields, storyListsFormat, storyListsNamespace, storyListsRecordId } = listsModule;
const readStoryLists = (...args) => listsModule.readStoryLists(...args);
const { maxStoryListMembers, maxStoryListName, maxStoryLists } = securityModule;
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const golden = JSON.parse(await readFile(new URL('./fixtures/stories/story-lists-v1.json', import.meta.url), 'utf8'));
const contractOf = async () => parseYamlSubset(await read('contracts/msgr-23-22-desktop.yaml'));
const hex32 = /^[0-9a-f]{32}$/;
const put = (h, value) => h.f.h.store().put(storyListsNamespace, storyListsRecordId, value);
const record = (h) => h.f.h.store().get(storyListsNamespace, storyListsRecordId);
const uuidOf = (i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;

test('MSGR-23.22 AC4: the golden stored record is read by BOTH consumers: the listing gives its name and meta, the poster resolves its ref to the two members', async () => {
  const h = await listFixture();
  try {
    await put(h, golden);
    assert.deepEqual(readStoryLists(h.f.h.store()), golden.lists);
    const [row, ...rest] = await h.lists();
    assert.deepEqual(rest, []);
    assert.deepEqual([row.name, row.meta], ['Close friends', 'Custom list · 2 people']);
    const resolved = h.service.resolve(row.ref);
    assert.deepEqual([resolved.id, [...resolved.members]], [golden.lists[0].id, [alice, fay]]);
    assert.equal(h.service.resolve('a'.repeat(32)), null);
    assert.deepEqual(await h.postTo(row.ref), { schemaVersion: 1, state: 'posted', note: '' });
    for (const aci of [alice, fay]) assert.ok(h.storyPuts(aci).some((p) => p.status === 200), `${aci} reached through the golden record`);
    assert.deepEqual(h.storyPuts(erin), []);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC4: the custom-list stored format round-trips its producer and consumers; what the producer writes is exactly the declared shape', async () => {
  const whole = await contractOf(), contract = whole.storedFormats?.storyLists;
  assert.ok(contract && Object.keys(contract).length > 0, 'the contract record declares the stored format (not empty)');
  assert.equal(contract.format, storyListsFormat);
  assert.deepEqual(contract.fields, ['format', 'lists']);
  assert.deepEqual(contract.listFields, [...storyListFields]);
  assert.deepEqual([contract.bounds.maxLists, contract.bounds.maxMembers], [maxStoryLists, maxStoryListMembers]);
  assert.match(contract.bounds.nameLength, new RegExp(`${maxStoryListName}`));
  assert.ok(contract.producer.includes('story-lists.ts') && contract.consumers.length === 2, 'one producer, two consumers');
  const surface = whole.exposedSurface;
  assert.deepEqual(surface.capabilities, Object.keys(capabilities).filter((c) => /^stories\.(customLists?|listCandidates?|createList)$/.test(c)));
  assert.deepEqual([surface.registrationApi, surface.recoveryKeyApi], [false, false]);
  const h = await listFixture();
  try {
    const first = await h.save('Close friends', ['Alice Liddell', 'fay.11']), second = await h.save('Second', ['Erin Vale']);
    const stored = record(h);
    assert.deepEqual(Object.keys(stored), contract.fields);
    assert.equal(stored.format, contract.format);
    assert.equal(stored.lists.length, 2);
    for (const list of stored.lists) {
      assert.deepEqual(Object.keys(list), contract.listFields);
      assert.match(list.id, hex32); assert.ok(list.members.length >= 1 && new Set(list.members).size === list.members.length);
      assert.equal(Number.isSafeInteger(list.createdAt), true);
    }
    assert.notEqual(stored.lists[0].id, stored.lists[1].id, 'each save mints a fresh id');
    assert.deepEqual(stored.lists.map((l) => l.members), [[alice, fay], [erin]]);
    assert.deepEqual(readStoryLists(h.f.h.store()), stored.lists, 'the consumer reads exactly what the producer wrote');
    assert.notEqual(first.ref, second.ref);
  } finally { await h.cleanup(); }
});

const variants = () => {
  const list = golden.lists[0], withList = (over) => ({ ...golden, lists: [{ ...list, ...over }] });
  const many = (n, make) => ({ ...golden, lists: Array.from({ length: n }, (_, i) => make(i)) });
  return {
    'format /2': { ...golden, format: 'msgr-story-lists/2' },
    'an extra record key': { ...golden, extra: 1 },
    'record keys out of order': { lists: golden.lists, format: golden.format },
    'an extra list key': withList({ extra: 1 }),
    'list keys out of order': { ...golden, lists: [{ name: list.name, id: list.id, members: list.members, createdAt: list.createdAt }] },
    'an uppercase aci': withList({ members: ['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', fay] }),
    'a duplicate member': withList({ members: [alice, alice] }),
    'no member': withList({ members: [] }),
    'a blank name': withList({ name: '   ' }),
    'an untrimmed name': withList({ name: ' Close friends' }),
    'a name past 256': withList({ name: 'x'.repeat(257) }),
    '501 members': withList({ members: Array.from({ length: 501 }, (_, i) => uuidOf(i + 1)) }),
    '101 lists': many(101, (i) => ({ ...list, id: i.toString(16).padStart(32, '0') })),
    'a duplicate id': { ...golden, lists: [list, { ...list, name: 'Other' }] },
    'a non-hex id': withList({ id: 'z'.repeat(32) }),
    'an uppercase id': withList({ id: list.id.toUpperCase() }),
    'a negative createdAt': withList({ createdAt: -1 }),
    'a fractional createdAt': withList({ createdAt: 1.5 }),
    'lists not an array': { ...golden, lists: {} },
    'a string record': 'Close friends',
    'an array record': [golden],
  };
};

test('MSGR-23.22 AC4: every off-schema variant fails closed: nothing is listed, a save is unavailable, a post to a list is unavailable (My story still posts) and the record is never overwritten', async () => {
  const h = await listFixture();
  try {
    const cases = Object.entries(variants());
    assert.ok(cases.length >= 20, 'the variant set is not trimmed');
    const [candidate] = await h.refsFor(['Alice Liddell']);
    for (const [name, planted] of cases) {
      await put(h, planted);
      const before = await snapshotTree(h.f.h.linked.s.dir);
      assert.equal(readStoryLists(h.f.h.store()), null, `${name}: reads as off-schema`);
      assert.deepEqual(await h.lists(), [], `${name}: nothing is listed`);
      assert.deepEqual(await h.call('stories.createList', { name: 'Another', refs: candidate }), { schemaVersion: 1, state: 'unavailable', ref: '' }, `${name}: a save is unavailable`);
      const requests = h.f.h.requests.length;
      assert.deepEqual(await h.postTo('f'.repeat(32)), { schemaVersion: 1, state: 'unavailable', note: '' }, `${name}: a list post is unavailable, never refused or posted`);
      assert.equal(h.f.h.requests.filter((r, i) => i >= requests && r.method === 'PUT').length, 0, `${name}: nothing sent`);
      await h.service.settled();
      assert.deepEqual(await snapshotTree(h.f.h.linked.s.dir), before, `${name}: the sealed files are byte-identical (never overwritten)`);
      assert.deepEqual(record(h), planted, `${name}: the planted record is still there`);
      assert.equal((await h.postTo('my-story')).state, 'posted', `${name}: My story is unaffected`);
    }
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC4: an absent record lists nothing and the first save creates it; a null tombstone reads as absent', async () => {
  const h = await listFixture();
  try {
    assert.equal(record(h), undefined);
    assert.deepEqual(readStoryLists(h.f.h.store()), []);
    assert.deepEqual(await h.lists(), []);
    assert.deepEqual(await h.call('stories.customLists'), { schemaVersion: 1, count: 0, revision: 0 });
    assert.equal((await h.postTo('d'.repeat(32))).state, 'refused', 'an absent record knows no ref');
    assert.equal((await h.save('Close friends', ['Alice Liddell'])).state, 'saved');
    assert.deepEqual(Object.keys(record(h)), ['format', 'lists']);
    await put(h, null);
    assert.deepEqual(readStoryLists(h.f.h.store()), [], 'a tombstone is an absent record');
    assert.equal((await h.save('After tombstone', ['fay.11'])).state, 'saved');
    assert.deepEqual(record(h).lists.map((l) => l.name), ['After tombstone']);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC4: the record lives in the inbox namespace of the encrypted store and goes with the whole-store wipe', async (t) => {
  assert.equal(storyListsNamespace, 'inbox'); assert.equal(storyListsRecordId, 'story-lists');
  const dataDir = await mkdtemp(join(tmpdir(), 'msgr-story-lists-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { store: secretStore } = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true);
  await opened.store.put(storyListsNamespace, storyListsRecordId, golden);
  assert.deepEqual(readStoryLists(opened.store), golden.lists);
  assert.deepEqual(await scanForSecrets(dataDir, ['Close friends', alice, 'msgr-story-lists']), [], 'sealed at rest');
  opened.store.close();
  await wipeDeviceState(dataDir, null);
  const again = await openDeviceStore(dataDir, secretStore);
  assert.equal(again.ok, true);
  try { assert.deepEqual(readStoryLists(again.store), [], 'a new link starts with no list'); } finally { again.store.close(); }
});

test('MSGR-23.22 AC4: the contract record still declares the story send side (MSGR-23.20\'s, unchanged) and this record names its reuse and the list audience rule', async () => {
  const base = parseYamlSubset(await read('contracts/msgr-23-20-desktop.yaml')), mine = parseYamlSubset(await read('contracts/msgr-23-22-desktop.yaml'));
  assert.equal(base.key, 'MSGR-23.20-DESKTOP');
  assert.equal(base.sendSide.vector, 'story-text', 'the story send side stays declared on its own record');
  assert.deepEqual(base.exposedSurface.capabilities, ['stories.post'], 'and that record is untouched by this ticket');
  assert.equal(mine.key, 'MSGR-23.22-DESKTOP');
  assert.match(mine.sendSide.reuses, /contracts\/msgr-23-20-desktop\.yaml sendSide, unchanged/);
  assert.match(mine.sendSide.audience, /customListAudience/); assert.match(mine.sendSide.audience, /acceptedDirect/);
  assert.match(mine.postAudience, /my-story or a per-launch 32-hex/);
  assert.match(mine.sendSide.document, /no new field/);
  assert.deepEqual(mine.exposes, []);
});

test('MSGR-23.22 AC4: main.ts composes the lists as the ONE store-backed service: the poster resolves its refs, the boundary is served only while linked, it drains before the store closes', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /import \{ createStoryLists \} from '\.\/story-lists\.js';/); assert.match(main, /import \{ storyListsBoundary \} from '\.\/story-lists-boundary\.js';/);
  assert.match(main, /const storyLists = createStoryLists\(\{ store: \(\) => openStore, ownAci, members: \(\) => chats\.members\(\), now: Date\.now \}\)[;,]/); // MSGR-23.10-DESKTOP: the group audience service shares the declaration
  assert.match(main, /const storyPoster = createStoryPoster\([^\n]*members: \(\) => chats\.members\(\), lists: \(\) => storyLists,/);
  assert.match(main, /\.\.\.storyListsBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? storyLists : null\)\)/);
  const close = main.slice(main.indexOf('closeStore: async'), main.indexOf('opened.store.close()'));
  assert.ok(close.includes('await storyLists.settled()') && close.indexOf('await stories.settled()') < close.indexOf('await storyLists.settled()'), 'a save in flight drains before the store closes');
  assert.ok(close.indexOf('openStore = null') < close.indexOf('await storyLists.settled()'));
  assert.match(await read('src/preload/preload.cjs'), /'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList',/);
  // The retained launch-probe evidence is bound to both new files: a change to either invalidates it.
  for (const file of ['src/main/story-lists.ts', 'src/main/story-lists-boundary.ts']) assert.ok(launchSources.includes(file), `${file} must invalidate retained security evidence when changed`);
});

test('MSGR-23.22 AC4: story-lists.ts and story-lists-boundary.ts hold no logger and no sender, and the module\'s exports and service expose no key', async () => {
  for (const file of ['src/main/story-lists.ts', 'src/main/story-lists-boundary.ts']) {
    const source = (await read(file)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(source, /console\.|createDiagnosticLog|process\.std|account-sync|outbox|delivery|messages|emit\(|fetch|https/, file);
  }
  assert.deepEqual(Object.keys(listsModule).sort(), ['createStoryLists', 'readStoryLists', 'storyListFields', 'storyListsFormat', 'storyListsNamespace', 'storyListsRecordId']);
  const h = await listFixture();
  try {
    assert.deepEqual(Object.keys(h.service).sort(), ['candidates', 'create', 'lists', 'resolve', 'revision', 'settled']);
    assert.equal(Object.isFrozen(h.service), true);
    const exposed = JSON.stringify([listsModule, h.service, await h.lists(), await h.candidates()], (_k, v) => (typeof v === 'function' ? '[fn]' : v));
    assert.doesNotMatch(exposed, /[0-9a-f]{64}/, 'no key-sized value is reachable from the module or the service');
  } finally { await h.cleanup(); }
});
