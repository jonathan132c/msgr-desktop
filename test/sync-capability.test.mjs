// MSGR-12.7-DESKTOP AC1 "applies ... conversation list and settings" through the production UI: the registry entries, the
// sync boundary and dispatcher, and the production preload + renderer scripts over the REAL coordinator after
// the phone's retained producer chunk applied (fixtures/sync/harness.mjs). The UI assertions measure what the region SHOWS
// (status text, row count, row order and text, the settings line), before and after the apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as syncBoundaryModule from '../dist/main/sync-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { createInitialSync, linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, plaintextMarkers, vector } from './fixtures/sync/phone.mjs';
import { loadSyncUi } from './fixtures/sync/sync-ui.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const { syncBoundary } = syncBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload = {}, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });

test('the sync registry includes the MSGR-11.126 bounded collection: read-only, typed, no aci, hash or key field', () => {
  // The collection stays beside the existing pair, before chats.*.
  const channels = Object.keys(capabilities), at = channels.indexOf('sync.status');
  assert.deepEqual(channels.slice(at, at + 3), ['sync.status', 'sync.conversation', 'sync.conversations']);
  assert.equal(channels.filter((c) => c.startsWith('sync.')).length, 3);
  assert.deepEqual(capabilities['sync.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', contacts: 'number', groups: 'number',
    conversations: 'number', requests: 'number', readReceipts: 'boolean', linkPreviews: 'boolean', revision: 'number' } });
  assert.deepEqual(capabilities['sync.conversation'], { request: { index: 'number' },
    response: { schemaVersion: 'number', found: 'boolean', title: 'string', kind: 'string', onTop: 'boolean' } });
  assert.deepEqual(capabilities['sync.conversations'], { request: {}, response: { schemaVersion: 'number', rows: 'conversationRows' } });
  assert.deepEqual(Object.keys(syncBoundaryModule).sort(), ['maxListedConversations', 'syncBoundary']);
  const handlers = syncBoundary(() => ({}));
  assert.deepEqual(Object.keys(handlers), ['sync.status', 'sync.conversation', 'sync.conversations']); assert.equal(Object.isFrozen(handlers), true);
  for (const field of [...Object.keys(capabilities['sync.status'].response), ...Object.keys(capabilities['sync.conversation'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|profile|groupid|uuid|guid/i, field);
  }
  const preload = readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  return preload.then((text) => assert.match(text, /'delivery\.status', 'sync\.status', 'sync\.conversation', 'sync\.conversations', /));
});

test('AC1 production UI: before the snapshot the region says chats are on their way; after it, the rows are the phone\'s list in order', async () => {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('request sent');
    await h.phoneReads();
    const handlers = syncBoundary(() => h.sync);
    const ui = await loadSyncUi((channel, payload) => call(handlers, channel, structuredClone(JSON.parse(JSON.stringify(payload)))));
    const before = await ui.rendered(1);
    assert.deepEqual(before, { state: 'requesting', hidden: false, text: 'Getting your chats from your phone. Keep your phone online and the app open.', rows: [], settings: '' });
    await ui.scheduled(1); assert.equal(ui.timers[0].ms, 1000, 'polled every second until applied');
    await h.deliver(await h.frames(vector.chunks));
    ui.tick();
    const after = await ui.rendered(2);
    assert.deepEqual(after, { state: 'applied', hidden: false, text: 'Your chats from your phone. 1 message request.',
      rows: ['Alice Liddell (pinned)', 'Note to Self (pinned)', 'Book club'], settings: 'Read receipts off · Link previews off' });
    assert.deepEqual([before.rows.length, after.rows.length], [0, 3], 'three rendered rows, pinned first (no pixel geometry claimed)');
    await ui.scheduled(2); assert.equal(ui.timers[0].ms, 5000);
    assert.deepEqual(ui.calls.map((c) => c.channel), ['sync.status', 'sync.status', 'sync.conversations']);
    assert.deepEqual(ui.calls.slice(2).map((c) => c.payload), ['{}']);
    // A poll with nothing new (same count and revision, MSGR-11.69-DESKTOP) rebuilds nothing and fetches no row.
    const built = ui.replacements(), firstNode = ui.nodes['sync-list'].children[0];
    ui.tick(); const again = await ui.rendered(3);
    assert.deepEqual(again.rows, after.rows); assert.equal(ui.calls.filter((c) => c.channel === 'sync.conversations').length, 1);
    assert.equal(ui.replacements(), built); assert.equal(ui.nodes['sync-list'].children[0], firstNode);
  } finally { await h.cleanup(); }
});

test('sync.* through the production dispatcher: refuses malformed payloads and foreign senders; a status read sends nothing; nothing secret crosses', async () => {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled(); await h.phoneReads();
    await h.deliver(await h.frames(vector.chunks));
    const handlers = syncBoundary(() => h.sync);
    const before = h.requests.length;
    const status = await call(handlers, 'sync.status');
    const { revision, ...shown } = status;
    assert.deepEqual(shown, { schemaVersion: 1, state: 'applied', contacts: 3, groups: 1, conversations: 3, requests: 1, readReceipts: false, linkPreviews: false });
    assert.ok(Number.isInteger(revision) && revision > 0, 'MSGR-11.69: an applied status carries a non-zero row revision');
    const rows = [];
    for (let index = 0; index < 4; index++) rows.push(await call(handlers, 'sync.conversation', { index }));
    assert.deepEqual(rows, [{ schemaVersion: 1, found: true, title: 'Alice Liddell', kind: 'direct', onTop: true },
      { schemaVersion: 1, found: true, title: 'Note to Self', kind: 'noteToSelf', onTop: true },
      { schemaVersion: 1, found: true, title: 'Book club', kind: 'group', onTop: false },
      { schemaVersion: 1, found: false, title: '', kind: '', onTop: false }]);
    for (const index of [-1, 1.5, Number.NaN, 1e9]) assert.equal((await call(handlers, 'sync.conversation', { index })).found, false, String(index));
    for (const payload of [null, [], { index: '0' }, { index: 0, extra: 1 }, 'x', undefined]) {
      await assert.rejects(call(handlers, 'sync.conversation', payload), /^Error: capability refused$/, JSON.stringify(payload));
    }
    await assert.rejects(call(handlers, 'sync.status', { refresh: true }), /^Error: capability refused$/);
    await assert.rejects(call(handlers, 'sync.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
    assert.equal(h.requests.length, before, 'reads send nothing');
    const crossed = JSON.stringify([status, rows]);
    for (const secret of ['11111111-1111-4111-8111-111111111111', 'aGFzaC1hbGljZS0x', 'oaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaE=',
      'a2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2s=', '44444444-4444-4444-8444-444444444444', 'cara.07', 'phone.42']) {
      assert.ok(!crossed.includes(secret), `${secret} never crosses IPC`);
    }
    assert.ok(plaintextMarkers.length > 0);
  } finally { await h.cleanup(); }
});

test('the UI shows "Unknown" for a conversation without a title, and hides itself while unlinked or unavailable', async () => {
  const answers = [{ state: 'applied', contacts: 1, groups: 0, conversations: 1, requests: 0, readReceipts: true, linkPreviews: true },
    { state: 'unlinked', contacts: 0, groups: 0, conversations: 0, requests: 0, readReceipts: false, linkPreviews: false }];
  let n = 0;
  const ui = await loadSyncUi(async (channel) => (channel === 'sync.conversations' ? { schemaVersion: 1, rows: [{ title: '', kind: 'direct', onTop: false }] }
    : { schemaVersion: 1, ...answers[n++] }));
  assert.deepEqual(await ui.rendered(1), { state: 'applied', hidden: false, text: 'Your chats from your phone.', rows: ['Unknown'], settings: 'Read receipts on · Link previews on' });
  await ui.scheduled(1); ui.tick();
  assert.deepEqual(await ui.rendered(2), { state: 'unlinked', hidden: true, text: '', rows: [], settings: '' });
  const down = await loadSyncUi(async () => { throw new Error('ipc down'); });
  assert.deepEqual(await down.rendered(1), { state: 'unavailable', hidden: true, text: '', rows: [], settings: '' });
});

test('the markup holds the Conversations region in the BUILT entrypoint, and the script adds no global, network or HTML sink', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="\.\/sync\.js" defer><\/script>/);
  assert.match(html, /<section id="sync" class="devices" aria-labelledby="sync-title" hidden><h2 id="sync-title">Conversations<\/h2>/);
  assert.match(html, /<ul id="sync-list" class="devices-list" aria-label="Conversations"><\/ul>/);
  assert.match(html, /connect-src 'none'/);
  const ui = await readFile(new URL('../src/renderer/sync.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|style\./);
  assert.deepEqual([...new Set([...ui.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))], ['sync.conversations', 'sync.status']);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});

// Controlled phone snapshots, still delivered through the real encrypted store, sessions and coordinator.
const note = (n, pinned = false) => ({ id: `row-${String(n).padStart(4, '0')}`, kind: 'noteToSelf', title: `Row ${String(n).padStart(4, '0')}`,
  timerSeconds: 0, pinned, blocked: false, requestState: 'accepted' });
const snapshotWith = (conversations) => ({ ...JSON.parse(vector.snapshot), conversations });
async function appliedHarness(snapshot = JSON.parse(vector.snapshot)) {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('listing: request sent'); await h.phoneReads();
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)))));
    assert.equal(h.sync.status().state, 'applied', 'controlled phone snapshot applied');
    return h;
  } catch (error) { await h.cleanup(); throw error; }
}
// The VM's request object must cross into the main process's realm, as Electron's structured clone does.
const renderer = (handlers) => loadSyncUi((channel, payload) => call(handlers, channel, JSON.parse(JSON.stringify(payload))));

test('MSGR-11.126 proposed collection contract', async () => {
  const contract = parseYamlSubset(await readFile(new URL('../contracts/msgr-11-126-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(contract.key, 'MSGR-11.126-DESKTOP');
  assert.deepEqual(contract.exposedSurface, { capabilities: ['sync.conversations'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(contract.conversationListing.requestFields, Object.keys(capabilities['sync.conversations'].request));
  assert.deepEqual(Object.keys(contract.conversationListing.response), Object.keys(capabilities['sync.conversations'].response));
  assert.equal(contract.conversationListing.response.schemaVersion, 1);
  const rows = contract.conversationListing.response.rows;
  assert.equal(rows.type, 'array'); assert.equal(rows.maxItems, syncBoundaryModule.maxListedConversations);
  assert.equal(rows.dense, true); assert.equal(rows.extraProperties, false); assert.equal(rows.itemExtraProperties, false);
  assert.deepEqual(rows.item, { title: { type: 'string', maxCodeUnits: 4096, emptyWhenOmitted: true },
    kind: { type: 'string', enum: ['direct', 'group', 'noteToSelf'] }, onTop: { type: 'boolean' } });
  assert.equal(contract.conversationListing.viewCache, false); assert.equal(contract.conversationListing.writes, false);
  assert.equal(contract.conversationListing.sends, false);
});

test('MSGR-11.126 bounded listing work', async (t) => {
  for (const n of [1, 10, 500]) {
    await t.test(`${n} accepted conversations`, async (t) => {
      const h = await appliedHarness(snapshotWith(Array.from({ length: n }, (_, i) => note(i)).reverse()));
      // Observe real work, forwarding both operations unchanged. No mock substitutes a decoded snapshot or sorted view.
      // Each matching JSON parse is decodeLinkedState's full validation pass, not a row-level boundary validation.
      const parse = JSON.parse, sort = Array.prototype.sort;
      let validations = 0, sorts = 0;
      const parsed = t.mock.method(JSON, 'parse', function (...args) {
        const value = Reflect.apply(parse, this, args);
        if (value?.v === 1 && Array.isArray(value.contacts) && Array.isArray(value.groups) && Array.isArray(value.conversations)
          && value.settings) validations++;
        return value;
      });
      // node:test's MockTracker refuses an Array receiver (Array.prototype is an array), so this forwarding observer is
      // installed by descriptor and restored in `finally`, exactly as the JSON.parse mock is.
      const sortDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'sort');
      Object.defineProperty(Array.prototype, 'sort', { ...sortDescriptor, value: function sortObserved(...args) {
        if (this.length > 0 && this[0]?.requestState === 'accepted' && typeof this[0]?.id === 'string'
          && typeof this[0]?.pinned === 'boolean') sorts++;
        return Reflect.apply(sort, this, args);
      } });
      const sorted = { mock: { restore: () => Object.defineProperty(Array.prototype, 'sort', sortDescriptor) } };
      const readsBefore = h.snapshotReads();
      const reads = () => h.snapshotReads() - readsBefore;
      try {
        const ui = await renderer(syncBoundary(() => h.sync));
        const first = await ui.rendered(1); await ui.scheduled(1);
        const initial = { reads: reads(), validations, sorts,
          collectionIpc: ui.calls.filter((c) => c.channel === 'sync.conversations').length,
          indexedIpc: ui.calls.filter((c) => c.channel === 'sync.conversation').length };
        const firstNode = ui.nodes['sync-list'].children[0];
        ui.tick(); const again = await ui.rendered(2); await ui.scheduled(2);
        const unchanged = { reads: reads() - initial.reads, validations: validations - initial.validations, sorts: sorts - initial.sorts,
          collectionIpc: ui.calls.filter((c) => c.channel === 'sync.conversations').length - initial.collectionIpc };
        t.diagnostic(JSON.stringify({ rows: n, initial, unchanged }));
        // The pre-fix indexed loop does n+1 full validations and n sorts (for n > 0); these bounds do not grow with n.
        // MSGR-11.69-DESKTOP: sync.status's revision moves only when the shown rows change, so an unchanged poll still asks
        // for no collection (the MSGR-11.126 unchanged-poll bound).
        assert.deepEqual(initial, { reads: 2, validations: 2, sorts: 1, collectionIpc: 1, indexedIpc: 0 });
        assert.deepEqual(unchanged, { reads: 1, validations: 1, sorts: 0, collectionIpc: 0 });
        assert.equal(ui.calls.filter((c) => c.channel === 'sync.conversation').length, 0, 'never one indexed call per row');
        assert.equal(first.rows.length, n); assert.deepEqual(again.rows, first.rows);
        assert.equal(ui.nodes['sync-list'].children[0], firstNode, 'unchanged poll preserves node identity');
      } finally { parsed.mock.restore(); sorted.mock.restore(); await h.cleanup(); }
    });
  }
});

test('MSGR-11.126 ordered bounded rows', async (t) => {
  const original = JSON.parse(vector.snapshot);
  const untitled = { ...original.conversations[0], id: 'a-untitled', pinned: false }; delete untitled.title;
  const pending = { ...original.conversations[1], id: '0-pending', title: 'Pending canary', pinned: true };
  const overflow = Array.from({ length: 503 }, (_, i) => note(i, i % 2 === 1)).reverse();
  const overflowOrder = [...Array.from({ length: 251 }, (_, i) => 2 * i + 1), ...Array.from({ length: 252 }, (_, i) => 2 * i)].slice(0, 500);
  const cases = [
    { name: 'empty', conversations: [], expected: [], requests: 0 },
    { name: 'single', conversations: [note(0)], expected: [{ title: 'Row 0000', kind: 'noteToSelf', onTop: false }], requests: 0 },
    { name: 'mixed and untitled', conversations: [...original.conversations.filter((c) => c.requestState === 'accepted'), untitled, pending].reverse(),
      expected: [{ title: 'Alice Liddell', kind: 'direct', onTop: true }, { title: 'Note to Self', kind: 'noteToSelf', onTop: true },
        { title: '', kind: 'direct', onTop: false }, { title: 'Book club', kind: 'group', onTop: false }], requests: 1 },
    { name: 'overflow', conversations: overflow, expected: overflowOrder.map((i) => ({ title: `Row ${String(i).padStart(4, '0')}`,
      kind: 'noteToSelf', onTop: i % 2 === 1 })), requests: 0 },
  ];
  for (const c of cases) await t.test(c.name, async () => {
    const h = await appliedHarness(snapshotWith(c.conversations));
    try {
      const handlers = syncBoundary(() => h.sync);
      assert.deepEqual(await call(handlers, 'sync.conversations'), { schemaVersion: 1, rows: c.expected });
      const { revision, ...counts } = await call(handlers, 'sync.status');
      assert.deepEqual(counts, { schemaVersion: 1, state: 'applied', contacts: 3, groups: 1,
        conversations: c.expected.length, requests: c.requests, readReceipts: false, linkPreviews: false });
      assert.equal(typeof revision, 'number');
      // Compare every indexed row too: this existing capability remains available with identical fields/limits.
      for (const [index, row] of c.expected.entries()) {
        assert.deepEqual(await call(handlers, 'sync.conversation', { index }), { schemaVersion: 1, found: true, ...row });
      }
      assert.deepEqual(await call(handlers, 'sync.conversation', { index: c.expected.length }),
        { schemaVersion: 1, found: false, title: '', kind: '', onTop: false });
      const ui = await renderer(handlers), shown = await ui.rendered(1); await ui.scheduled(1);
      assert.deepEqual(shown.rows, c.expected.map((r) => `${r.title || 'Unknown'}${r.onTop ? ' (pinned)' : ''}`));
      assert.equal(shown.settings, 'Read receipts off · Link previews off');
      assert.equal(ui.calls.filter((r) => r.channel === 'sync.conversations').length, c.expected.length ? 1 : 0);
    } finally { await h.cleanup(); }
  });
});

test('MSGR-11.126 fresh validated snapshots', async () => {
  const h = await appliedHarness(); let replacement = null;
  try {
    let live = h.sync;
    const handlers = syncBoundary(() => live), read = () => call(handlers, 'sync.conversations');
    const first = await read(), saved = h.store().get(syncNamespace, linkedStateRecordId);
    const changed = structuredClone(saved); changed.conversations[0].title = 'Current title';
    await h.store().put(syncNamespace, linkedStateRecordId, changed);
    assert.equal((await read()).rows[0].title, 'Current title', 'same counts still read the current snapshot');
    first.rows[0].title = 'Mutated response';
    assert.equal((await read()).rows[0].title, 'Current title', 'responses cannot mutate storage or a persistent view');
    const shorter = structuredClone(saved); shorter.conversations = [note(9)];
    await h.store().put(syncNamespace, linkedStateRecordId, shorter);
    assert.deepEqual((await read()).rows, [{ title: 'Row 0009', kind: 'noteToSelf', onTop: false }]);
    const corruptions = [
      ['nested contact field', (v) => { v.contacts[0].profileKey = 'invalid'; }],
      ['nested group field', (v) => { v.groups[0].permissions.extra = true; }],
      ['duplicate conversation id', (v) => { v.conversations.push(structuredClone(v.conversations[0])); }],
      ['invalid settings', (v) => { v.settings.readReceipts = 'yes'; }],
      ['malformed row beyond returned prefix', (v) => {
        v.conversations = Array.from({ length: 501 }, (_, i) => note(i)); v.conversations[500].kind = 'invalid';
      }],
    ];
    for (const [name, corrupt] of corruptions) {
      const bad = structuredClone(saved); corrupt(bad);
      await h.store().put(syncNamespace, linkedStateRecordId, bad);
      assert.deepEqual(await read(), { schemaVersion: 1, rows: [] }, name);
      assert.equal((await call(handlers, 'sync.status')).state, 'unavailable', name);
      assert.equal((await call(handlers, 'sync.conversation', { index: 0 })).found, false, name);
      await h.store().put(syncNamespace, linkedStateRecordId, saved);
      assert.equal((await read()).rows[0].title, 'Alice Liddell', 'valid state recovers on the next read');
    }
    // Real coordinators with unavailable/unlinked ports; none is started or allowed to send.
    live = createInitialSync({ context: () => h.ctx, store: () => ({ get: () => { throw new Error('store unavailable'); } }) });
    assert.deepEqual((await read()).rows, []); assert.equal((await call(handlers, 'sync.status')).state, 'unavailable');
    live = createInitialSync({ context: () => ({ state: 'unlinked' }), store: () => null });
    assert.deepEqual((await read()).rows, []); assert.equal((await call(handlers, 'sync.status')).state, 'unlinked');
    replacement = await appliedHarness(snapshotWith([note(42)])); live = replacement.sync;
    assert.deepEqual((await read()).rows, [{ title: 'Row 0042', kind: 'noteToSelf', onTop: false }], 'a relink uses the new coordinator/store');
  } finally { if (replacement) await replacement.cleanup(); await h.cleanup(); }
});

test('MSGR-11.126 closed collection capability', async () => {
  const channel = 'sync.conversations', good = { title: 'Title', kind: 'direct', onTop: false };
  let invoked = 0, accessed = 0;
  const handlers = { [channel]: () => { invoked++; return { schemaVersion: 1, rows: [good] }; } };
  const accessorRequest = Object.defineProperty({}, 'extra', { get: () => { accessed++; return true; } });
  for (const payload of [null, undefined, [], 'x', { index: 0 }, { extra: true }, Object.create({}), accessorRequest]) {
    await assert.rejects(dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload }), /^Error: capability refused$/);
  }
  for (const sender of ['https://evil.example/', 'file:///etc/passwd', `${entry}?x=1`, `${entry}#x`, '']) {
    await assert.rejects(call(handlers, channel, {}, sender), /^Error: capability refused$/);
  }
  assert.equal(invoked, 0, 'refused requests never reach a handler'); assert.equal(accessed, 0);
  await assert.rejects(call({}, channel), /^Error: capability refused$/);
  await assert.rejects(call({ [channel]: () => { throw new Error('private failure'); } }, channel), /^Error: capability refused$/);
  const rowsAccessor = Object.defineProperty({ schemaVersion: 1 }, 'rows', { get: () => { accessed++; return [good]; } });
  const rowAccessor = Object.defineProperty({ kind: 'direct', onTop: false }, 'title', { get: () => { accessed++; return 'Title'; } });
  const arrayAccessor = Object.defineProperty([good], '0', { get: () => { accessed++; return good; } });
  const symbolRow = { ...good, [Symbol('secret')]: 'canary' };
  const wrongRows = [null, {}, 'rows', new Array(1), Array.from({ length: 501 }, () => good), arrayAccessor,
    Object.assign([good], { secret: 'canary' }), Object.assign([good], { [Symbol('secret')]: true }), Object.setPrototypeOf([good], null),
    [null], [rowAccessor], [Object.create(good)], [Object.assign(Object.create({ foreign: true }), good)], [symbolRow],
    [{ ...good, secret: 'canary' }], [{ ...good, title: 1 }], [{ ...good, title: 'x'.repeat(4097) }],
    [{ kind: 'direct', onTop: false }], [{ ...good, kind: '' }], [{ ...good, kind: 'DIRECT' }], [{ ...good, kind: 'groupId' }],
    [{ ...good, onTop: 1 }], [{ ...good, onTop: undefined }], [good, { ...good, profileKey: 'canary' }]];
  const wrongResponses = wrongRows.map((rows) => ({ schemaVersion: 1, rows }));
  wrongResponses.push(null, { schemaVersion: 2, rows: [] }, { schemaVersion: '1', rows: [] }, { rows: [] },
    { schemaVersion: 1, rows: [], extra: true }, rowsAccessor,
    new Proxy({}, { getPrototypeOf: () => { throw new Error('private validator failure'); } }));
  for (const response of wrongResponses) {
    await assert.rejects(call({ [channel]: () => response }, channel), /^Error: capability refused$/);
  }
  assert.equal(accessed, 0, 'validation never invokes accessors');
  assert.deepEqual(await call(handlers, channel, Object.create(null)), { schemaVersion: 1, rows: [good] }, 'an empty null-prototype request is still valid');
  for (const rows of [[], [good], [{ ...good, title: 'x'.repeat(4096) }], [Object.assign(Object.create(null), good)], Array.from({ length: 500 }, () => good),
    ['direct', 'group', 'noteToSelf'].map((kind) => ({ title: '', kind, onTop: true }))]) {
    assert.deepEqual(await call({ [channel]: () => ({ schemaVersion: 1, rows }) }, channel), { schemaVersion: 1, rows });
  }
});

test('MSGR-11.126 renderer polling and recovery', async () => {
  let status = { schemaVersion: 1, state: 'applied', conversations: 1, requests: 0, contacts: 1, groups: 0, readReceipts: true, linkPreviews: false, revision: 1 };
  let rows = [{ title: 'First', kind: 'direct', onTop: true }], rejectRows = false, rejectStatus = false, finishCollection;
  const handlers = {
    'sync.status': () => { if (rejectStatus) throw new Error('down'); return { ...status }; },
    'sync.conversations': async () => {
      if (rejectRows) throw new Error('down');
      if (finishCollection) return finishCollection;
      return { schemaVersion: 1, rows };
    },
  };
  const ui = await renderer(handlers);
  const first = await ui.rendered(1); await ui.scheduled(1);
  assert.deepEqual(first, { state: 'applied', hidden: false, text: 'Your chats from your phone.', rows: ['First (pinned)'], settings: 'Read receipts on · Link previews off' });
  assert.equal(ui.timers[0].ms, 5000);
  const firstNode = ui.nodes['sync-list'].children[0];
  const poll = async (n) => { ui.tick(); const view = await ui.rendered(n); await ui.scheduled(n); return view; };
  status = { ...status, readReceipts: false, linkPreviews: true };
  const built = ui.replacements();
  assert.equal((await poll(2)).settings, 'Read receipts off · Link previews on');
  assert.equal(ui.calls.filter((c) => c.channel === 'sync.conversations').length, 1, 'unchanged count and revision suppress fetching');
  assert.equal(ui.replacements(), built, 'unchanged contents suppress rebuilding');
  assert.equal(ui.nodes['sync-list'].children[0], firstNode);
  status = { ...status, conversations: 2, requests: 1 }; rejectRows = true;
  assert.deepEqual((await poll(3)).rows, first.rows, 'rejected collection preserves the previous list');
  assert.equal(ui.nodes['sync-list'].children[0], firstNode);
  rejectRows = false;
  assert.deepEqual((await poll(4)).rows, first.rows, 'short collection preserves the previous list');
  assert.equal(ui.nodes['sync-list'].children[0], firstNode);
  // Hold the collection's own completion signal: no partially rebuilt list is visible while it is in flight.
  let release, entered;
  const arrived = new Promise((resolve) => { entered = resolve; });
  finishCollection = new Promise((resolve) => { release = resolve; });
  const original = handlers['sync.conversations'];
  handlers['sync.conversations'] = () => { entered(); return original(); };
  const before = ui.replacements(); ui.tick();
  await within(arrived, 'collection entered');
  assert.equal(ui.log.length, 4); assert.equal(ui.replacements(), before);
  rows = [{ title: 'Second', kind: 'group', onTop: false }, { title: '', kind: 'direct', onTop: false },
    { title: 'Grew after status', kind: 'noteToSelf', onTop: false }];
  release({ schemaVersion: 1, rows });
  const recovered = await ui.rendered(5); await ui.scheduled(5); finishCollection = null;
  assert.deepEqual(recovered.rows, ['Second', 'Unknown'], 'same signature retried, expected prefix after growth');
  assert.equal(recovered.text, 'Your chats from your phone. 1 message request.');
  assert.equal(ui.replacements(), before + 1, 'collection replaces rows atomically');
  await poll(6);
  assert.equal(ui.calls.filter((c) => c.channel === 'sync.conversations').length, 4, 'success commits the count and revision');
  assert.equal(ui.replacements(), before + 1, 'success commits the signature');
  rejectStatus = true;
  const unavailable = await poll(7);
  assert.equal(unavailable.state, 'unavailable'); assert.equal(unavailable.hidden, true);
  assert.deepEqual(unavailable.rows, recovered.rows, 'status rejection retains existing hidden rows'); assert.equal(ui.timers[0].ms, 5000);
  rejectStatus = false; status = { ...status, state: 'receiving', conversations: 0, requests: 0 };
  const receiving = await poll(8); assert.deepEqual(receiving.rows, []); assert.equal(receiving.text, 'Receiving your chats from your phone.');
  assert.equal(receiving.settings, ''); assert.equal(ui.timers[0].ms, 1000);
  status = { ...status, state: 'requesting' };
  assert.equal((await poll(9)).text, 'Getting your chats from your phone. Keep your phone online and the app open.');
  assert.equal(ui.timers[0].ms, 1000);
  status = { ...status, state: 'unlinked' }; assert.equal((await poll(10)).hidden, true);
  status = { ...status, state: 'unavailable' }; assert.equal((await poll(11)).hidden, true); assert.equal(ui.timers[0].ms, 5000);
  status = { ...status, state: 'applied', conversations: 0 };
  assert.deepEqual((await poll(12)).rows, []); assert.equal(ui.timers[0].ms, 5000);
  status = { ...status, conversations: 2 }; assert.deepEqual((await poll(13)).rows, ['Second', 'Unknown'], 'a later applied state rebuilds');
  assert.equal(ui.calls.some((c) => c.channel === 'sync.conversation'), false);
});

test('MSGR-11.126 read-only privacy', async () => {
  const h = await appliedHarness();
  try {
    const handlers = syncBoundary(() => h.sync);
    const before = { requests: structuredClone(h.requests), acks: [...h.acks], puts: structuredClone(h.puts), outbox: structuredClone(h.mailbox.history()) };
    const status = await call(handlers, 'sync.status'), collection = await call(handlers, 'sync.conversations');
    const ui = await renderer(handlers); await ui.rendered(1); await ui.scheduled(1);
    ui.tick(); await ui.rendered(2); await ui.scheduled(2);
    await h.settled('listing reads settled');
    assert.deepEqual({ requests: h.requests, acks: h.acks, puts: h.puts, outbox: h.mailbox.history() }, before, 'listing writes and sends nothing');
    const crossed = JSON.stringify([status, collection, ui.log]);
    const source = JSON.parse(vector.snapshot);
    for (const secret of [h.ctx.aci, ...source.contacts.flatMap((c) => [c.aci, ...c.numberHashes, c.profileKey, c.username]),
      ...source.groups.flatMap((g) => [g.groupId, g.key, g.inviteLinkId]), ...source.conversations.map((c) => c.id), source.settings.username].filter(Boolean)) {
      assert.equal(crossed.includes(secret), false, 'no identifier, hash, credential or key canary crosses');
    }
    assert.deepEqual(Object.keys(collection), ['schemaVersion', 'rows']);
    for (const row of collection.rows) assert.deepEqual(Object.keys(row), ['title', 'kind', 'onTop']);
  } finally { await h.cleanup(); }
});
