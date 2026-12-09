// MSGR-23.22-DESKTOP (tests named MSGR-23.22): the custom lists themselves in the MAIN process: the New custom list candidates, the
// forged-input refusals, persistence across a relaunch in the REAL encrypted store (no plaintext name or aci at rest), the renderer's
// only path to a list (the five dispatcher channels, bounded both ways), and that nothing logs. Production dispatcher, story-lists.ts
// and story-lists-boundary.ts over fixtures/stories/list-harness.mjs (real store, real libsignal peers; a relay faked at its edge).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCapability } from '../dist/main/security.js';
import { scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { entry } from './fixtures/settings/settings-ui.mjs';
import { alice, bob, dora, erin, fay, gus, listFixture, movingDay } from './fixtures/stories/list-harness.mjs';

// The new modules are read through the namespace, so this suite loads on a pre-fix base and fails there on its assertions.
const listsModule = await import('../dist/main/story-lists.js').catch(() => ({}));
const boundaryModule = await import('../dist/main/story-lists-boundary.js').catch(() => ({}));
const storyListsFormat = listsModule.storyListsFormat ?? 'msgr-story-lists/1', storyListsNamespace = listsModule.storyListsNamespace ?? 'inbox', storyListsRecordId = listsModule.storyListsRecordId ?? 'story-lists';
const storyListsBoundary = (...args) => boundaryModule.storyListsBoundary(...args);

const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const hex32 = /^[0-9a-f]{32}$/;
const record = (h) => h.f.h.store().get(storyListsNamespace, storyListsRecordId);
const dir = (h) => h.f.h.linked.s.dir;

test('MSGR-23.22 AC2: the New custom list candidates are only accepted direct conversations', async () => {
  const h = await listFixture();
  try {
    const candidates = await h.candidates();
    // The accepted direct conversations, by name, sorted: Alice (synced accepted), Erin (an accepted request), fay.11 (a local start).
    assert.deepEqual(candidates.map((c) => c.name), ['Alice Liddell', 'Erin Vale', 'fay.11']);
    for (const name of ['Gus Moor', 'Dora Quinn', 'Book club', 'Note to Self']) assert.equal(candidates.some((c) => c.name === name), false, `${name} is never offered`);
    assert.ok(candidates.every((c) => hex32.test(c.ref)), 'every ref is an opaque 32-hex handle');
    assert.equal(new Set(candidates.map((c) => c.ref)).size, 3, 'distinct refs');
    for (const entry of h.log.filter((e) => e.channel.startsWith('stories.listCandidate'))) assert.doesNotMatch(entry.json, uuid, 'no aci or id crosses');
    // The list is read NOW: a peer blocked since is no longer offered.
    await h.block(erin);
    assert.deepEqual((await h.candidates()).map((c) => c.name), ['Alice Liddell', 'fay.11']);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC2: forged input (an unknown, duplicated or now-ineligible ref, a bad name) is refused whole and the stored record stays byte-identical', async () => {
  const h = await listFixture();
  try {
    await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    const all = await h.candidates(), ref = (name) => all.find((c) => c.name === name).ref;
    const before = await snapshotTree(dir(h)), recordBefore = JSON.stringify(record(h));
    const refused = async (name, refs, why) => {
      await assert.rejects(h.call('stories.createList', { name, refs: refs.join(' ') }), /capability refused/, why);
      await assert.rejects(h.service.create(name, refs), /story list refused/, `${why} (service)`);
    };
    await refused('Forged', ['c'.repeat(32)], 'a random 32-hex ref');
    await refused('Forged', [ref('Alice Liddell'), 'c'.repeat(32)], 'one unknown ref among good ones');
    await refused('Forged', [ref('Alice Liddell'), ref('Alice Liddell')], 'a duplicated ref');
    await refused('Forged', ['not-a-ref'], 'a malformed ref');
    await refused('Forged', [], 'no member');
    await refused('', [ref('Alice Liddell')], 'a blank name');
    await refused(' Forged', [ref('Alice Liddell')], 'an untrimmed name');
    await refused('x'.repeat(257), [ref('Alice Liddell')], 'a name past 256');
    await h.block(erin);
    const blockedBefore = await snapshotTree(dir(h));
    await refused('Forged', [ref('Erin Vale')], 'the ref of a candidate blocked after listing');
    await h.service.settled();
    assert.deepEqual(await snapshotTree(dir(h)), blockedBefore, 'a refused save changes no byte of the store');
    assert.equal(JSON.stringify(record(h)), recordBefore, 'the saved record is exactly as saved');
    assert.notDeepEqual(before, blockedBefore, 'control: the block itself was a real write');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC2: at most 100 lists are saved; the 101st is refused whole; saves are serialized in order', async () => {
  const h = await listFixture();
  try {
    const [first] = await h.refsFor(['Alice Liddell']);
    const answers = await Promise.all(Array.from({ length: 100 }, (_, i) => h.service.create(`List ${i}`, [first])));
    assert.ok(answers.every((a) => a.state === 'saved'), 'every one of 100 concurrent saves lands');
    assert.deepEqual(record(h).lists.map((l) => l.name), Array.from({ length: 100 }, (_, i) => `List ${i}`), 'in call order');
    const before = JSON.stringify(record(h));
    await assert.rejects(h.service.create('One too many', [first]), /story list refused/);
    assert.equal(JSON.stringify(record(h)), before);
    assert.equal((await h.call('stories.customLists')).count, 100);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC3: a saved list persists across a relaunch; the store bytes hold no plaintext name or aci', async () => {
  const h = await listFixture();
  try {
    const canary = 'Close friends quartz-list';
    const before = await snapshotTree(dir(h));
    const saved = await h.save(canary, ['Alice Liddell', 'fay.11']);
    await h.service.settled();
    const after = await snapshotTree(dir(h));
    const changed = Object.entries(after).filter(([path, bytes]) => before[path] !== bytes);
    assert.ok(changed.length >= 1, 'the save wrote the store');
    for (const [path, bytes] of changed) {
      const raw = Buffer.from(bytes, 'hex');
      for (const needle of [canary, 'Close friends', alice, fay, 'Alice Liddell', 'fay.11']) assert.equal(raw.includes(Buffer.from(needle, 'utf8')), false, `${needle} is not plaintext in ${path}`);
    }
    assert.deepEqual(await scanForSecrets(dir(h), [canary, 'Close friends quartz']), [], 'nowhere in the store directory');
    // The value reads back only through the encrypted store, with the exact v1 shape.
    const stored = record(h);
    assert.deepEqual(Object.keys(stored), ['format', 'lists']); assert.equal(stored.format, storyListsFormat);
    assert.equal(stored.lists.length, 1);
    assert.deepEqual(Object.keys(stored.lists[0]), ['id', 'name', 'members', 'createdAt']);
    assert.match(stored.lists[0].id, hex32);
    assert.deepEqual([stored.lists[0].name, stored.lists[0].members, stored.lists[0].createdAt], [canary, [alice, fay], h.f.h.clock.now]);
    assert.notEqual(stored.lists[0].id, saved.ref, 'the renderer\'s ref is not the stored id');
    // A relaunch: the real store reopens, the list is back under a NEW per-launch ref; the old ref is refused; the new one posts.
    await h.relaunch();
    const [back] = await h.lists();
    assert.deepEqual([back.name, back.meta], [canary, 'Custom list · 2 people']);
    assert.match(back.ref, hex32); assert.notEqual(back.ref, saved.ref, 'refs change per launch');
    const requests = h.f.h.requests.length;
    assert.equal((await h.postTo(saved.ref)).state, 'refused', 'the pre-relaunch ref is stale');
    assert.equal(h.f.h.requests.length, requests, 'and sent nothing');
    assert.equal((await h.postTo(back.ref)).state, 'posted');
    for (const aci of [alice, fay]) assert.ok(h.storyPuts(aci).some((p) => p.status === 200), `${aci} reached by the new ref`);
    for (const aci of [erin, gus, dora, bob]) assert.deepEqual(h.storyPuts(aci), []);
    assert.deepEqual(await scanForSecrets(dir(h), [canary]), [], 'still no plaintext after the relaunch');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC3: the renderer receives the list only through the main process: the five channels carry no uuid, aci, list id or member name', async () => {
  const h = await listFixture();
  try {
    await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    await h.candidates(); await h.lists();
    await h.postTo((await h.lists())[0].ref);
    const listChannels = h.log.filter((e) => /^stories\.(customLists?|listCandidates?|createList)$/.test(e.channel));
    assert.ok(listChannels.length >= 8, 'the scenario used every list channel');
    const stored = record(h).lists[0];
    for (const { channel, json } of listChannels) {
      assert.doesNotMatch(json, uuid, `${channel}: no uuid`);
      assert.equal(json.includes(stored.id), false, `${channel}: the stored list id never crosses`);
      if (!channel.startsWith('stories.listCandidate')) for (const name of ['Alice Liddell', 'fay.11']) assert.equal(json.includes(name), false, `${channel}: no member name`);
    }
    assert.deepEqual(Object.keys(JSON.parse(h.log.find((e) => e.channel === 'stories.customList').json)), ['schemaVersion', 'found', 'ref', 'name', 'meta']);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC3: a snapshot is the status call\'s: a save, a missing service or an index outside it answers found: false, never a stale row', async () => {
  const h = await listFixture();
  try {
    await h.save('Close friends', ['Alice Liddell']);
    assert.equal((await h.call('stories.customList', { index: 0 })).found, false, 'no snapshot before the count call');
    assert.equal((await h.call('stories.customLists')).count, 1);
    assert.equal((await h.call('stories.customList', { index: 0 })).found, true);
    assert.equal((await h.call('stories.customList', { index: 1 })).found, false, 'outside the snapshot');
    await h.save('Second', ['fay.11']);
    assert.equal((await h.call('stories.customList', { index: 0 })).found, false, 'a save drops the snapshot');
    assert.equal((await h.call('stories.customLists')).count, 2);
    assert.deepEqual((await h.lists()).map((l) => l.name), ['Close friends', 'Second']);
    assert.equal((await h.call('stories.listCandidate', { index: 0 })).found, false, 'no candidate snapshot before its count call');
    await h.call('stories.listCandidates'); await h.save('Third', ['Alice Liddell']);
    assert.equal((await h.call('stories.listCandidate', { index: 0 })).found, false, 'a save drops the candidate snapshot too');
  } finally { await h.cleanup(); }
});

const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const emptyCustom = { schemaVersion: 1, found: false, ref: '', name: '', meta: '' }, emptyCandidate = { schemaVersion: 1, found: false, ref: '', name: '' };

test('MSGR-23.22 AC3: without a service (unlinked) every channel answers the empty form and createList is unavailable; a non-integer index refuses the whole call', async () => {
  const handlers = storyListsBoundary(() => null);
  assert.deepEqual(await call(handlers, 'stories.customLists', {}), { schemaVersion: 1, count: 0, revision: 0 });
  assert.deepEqual(await call(handlers, 'stories.customList', { index: 0 }), emptyCustom);
  assert.deepEqual(await call(handlers, 'stories.listCandidates', {}), { schemaVersion: 1, count: 0 });
  assert.deepEqual(await call(handlers, 'stories.listCandidate', { index: 0 }), emptyCandidate);
  assert.deepEqual(await call(handlers, 'stories.createList', { name: 'Close friends', refs: 'a'.repeat(32) }), { schemaVersion: 1, state: 'unavailable', ref: '' });
  for (const index of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2]) for (const channel of ['stories.customList', 'stories.listCandidate']) {
    await assert.rejects(call(handlers, channel, { index }), /capability refused/, `${channel} ${index}`);
  }
  for (const [channel, payload] of [['stories.customLists', { x: 1 }], ['stories.customList', {}], ['stories.customList', { index: '0' }], ['stories.createList', { name: 'x' }], ['stories.createList', { name: 1, refs: 'a' }]]) {
    await assert.rejects(call(handlers, channel, payload), /capability refused/, channel);
  }
});

test('MSGR-23.22 AC3: the dispatcher bounds createList before any handler runs (name 1..256 trimmed; 1..500 distinct 32-hex refs) and re-derives every answer', async () => {
  let reached = 0;
  const service = { lists: () => ({ rows: [], current: () => true }), candidates: () => ({ rows: [], current: () => true }), revision: () => 0, resolve: () => null, settled: async () => {},
    create: async () => { reached++; return { state: 'saved', ref: 'd'.repeat(32) }; } };
  const handlers = storyListsBoundary(() => service), ref = (i) => i.toString(16).padStart(32, '0'), good = ref(0xa1);
  for (const [name, refs] of [['', good], [' padded', good], ['padded ', good], ['x'.repeat(257), good], ['ok', ''], ['ok', 'zz'], ['ok', good.toUpperCase()], ['ok', `${good} ${good}`],
    ['ok', `${good}  ${ref(2)}`], ['ok', `${good} `], ['ok', Array.from({ length: 501 }, (_, i) => ref(i + 1)).join(' ')]]) {
    await assert.rejects(call(handlers, 'stories.createList', { name, refs }), /capability refused/, JSON.stringify([name.slice(0, 12), refs.slice(0, 40)]));
  }
  assert.equal(reached, 0, 'no refused request reached the service');
  for (const [name, refs] of [['x'.repeat(256), good], ['é · name', `${good} ${ref(2)}`], ['ok', Array.from({ length: 500 }, (_, i) => ref(i + 1)).join(' ')]]) {
    assert.deepEqual(await call(handlers, 'stories.createList', { name, refs }), { schemaVersion: 1, state: 'saved', ref: 'd'.repeat(32) });
  }
  assert.equal(reached, 3);
  const answering = (over) => { const one = { ...service, ...over }; return storyListsBoundary(() => one); };
  const row = { ref: 'a'.repeat(32), name: 'Close friends', meta: 'Custom list · 2 people' };
  const viewOf = (r) => ({ rows: [r], current: () => true });
  for (const [over, channel, payload, why] of [
    [{ create: async () => ({ state: 'saved', ref: '' }) }, 'stories.createList', { name: 'x', refs: good }, 'saved without a ref'],
    [{ create: async () => ({ state: 'unavailable', ref: 'a'.repeat(32) }) }, 'stories.createList', { name: 'x', refs: good }, 'unavailable with a ref'],
    [{ create: async () => ({ state: 'done', ref: '' }) }, 'stories.createList', { name: 'x', refs: good }, 'a state outside the closed set'],
    [{ lists: () => viewOf({ ...row, meta: 'Custom list · 2 persons' }) }, 'stories.customList', { index: 0 }, 'a meta line off the shape'],
    [{ lists: () => viewOf({ ...row, meta: 'Custom list · 1 people' }) }, 'stories.customList', { index: 0 }, 'a singular count that says people'],
    [{ lists: () => viewOf({ ...row, name: ' Close friends' }) }, 'stories.customList', { index: 0 }, 'an untrimmed name'],
    [{ lists: () => viewOf({ ...row, ref: 'a'.repeat(31) }) }, 'stories.customList', { index: 0 }, 'a ref off the grammar'],
    [{ candidates: () => viewOf({ ref: 'A'.repeat(32), name: 'Alice' }) }, 'stories.listCandidate', { index: 0 }, 'an uppercase candidate ref'],
  ]) {
    const handlers2 = answering(over);
    if (channel === 'stories.customList') await call(handlers2, 'stories.customLists', {});
    if (channel === 'stories.listCandidate') await call(handlers2, 'stories.listCandidates', {});
    await assert.rejects(call(handlers2, channel, payload), /capability refused/, why);
  }
  assert.deepEqual(await call(answering({ lists: () => viewOf({ ...row, meta: 'Custom list · 1 person' }) }), 'stories.customLists', {}), { schemaVersion: 1, count: 1, revision: 0 });
  assert.equal((await (async () => { const hh = answering({ lists: () => viewOf({ ...row, meta: 'Custom list · 0 people' }) }); await call(hh, 'stories.customLists', {}); return call(hh, 'stories.customList', { index: 0 }); })()).meta, 'Custom list · 0 people');
});

test('MSGR-23.22 AC4: no log line carries a list name, a member name, an aci, a list ref or the stored list id', async () => {
  const h = await listFixture();
  const lines = [], saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args) => { lines.push(args.map(String).join(' ')); return true; };
  const refs = new Set(); let id = '';
  try {
    Object.assign(console, { log: capture, info: capture, warn: capture, error: capture, debug: capture });
    process.stdout.write = capture; process.stderr.write = capture;
    const created = await h.save('Close friends quartz', ['Alice Liddell', 'Erin Vale', 'fay.11']);
    refs.add(created.ref); id = record(h).lists[0].id;
    for (const l of await h.lists()) refs.add(l.ref);
    for (const c of await h.candidates()) refs.add(c.ref);
    assert.equal((await h.postTo(created.ref)).state, 'posted');
    h.refuse.set(erin, 503); assert.equal((await h.postTo(created.ref, { ...movingDay, text: 'quartz-story-refused' })).state, 'failed'); h.refuse.delete(erin);
    h.f.h.disconnect(); assert.equal((await h.postTo(created.ref, { ...movingDay, text: 'quartz-story-offline' })).state, 'failed'); await h.f.h.reconnect();
    await h.block(erin);
    await h.relaunch();
    for (const l of await h.lists()) refs.add(l.ref);
    await h.f.h.store().put(storyListsNamespace, storyListsRecordId, { format: 'msgr-story-lists/2', lists: [] });
    assert.deepEqual(await h.lists(), [], 'off-schema: nothing listed');
    assert.equal((await h.postTo('e'.repeat(32))).state, 'unavailable');
    assert.deepEqual(await h.service.create('Close friends quartz', [(await h.candidates())[0].ref]), { state: 'unavailable', ref: '' }, 'off-schema: never overwritten');
  } finally {
    Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
    process.stdout.write = saved.out; process.stderr.write = saved.err;
    await h.cleanup();
  }
  assert.ok(refs.size >= 4 && id !== '', 'the scenario produced refs and an id to look for');
  for (const secret of ['Close friends', 'quartz', 'Alice Liddell', 'Erin Vale', 'fay.11', alice, erin, fay, gus, dora, id, ...refs]) {
    assert.deepEqual(lines.filter((line) => line.includes(secret)), [], secret);
  }
});
