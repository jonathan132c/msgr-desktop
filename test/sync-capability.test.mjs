// MSGR-12.7-DESKTOP AC1 "applies ... conversation list and settings" through the production UI: the registry entries, the
// sync boundary and dispatcher, and the production renderer script (src/renderer/sync.js) over the REAL coordinator after
// the phone's retained producer chunk applied (fixtures/sync/harness.mjs). The UI assertions measure what the region SHOWS
// (status text, row count, row order and text, the settings line), before and after the apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as syncBoundaryModule from '../dist/main/sync-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { plaintextMarkers, vector } from './fixtures/sync/phone.mjs';
import { loadSyncUi } from './fixtures/sync/sync-ui.mjs';

const { syncBoundary } = syncBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload = {}, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });

test('the registry gains exactly sync.status and sync.conversation: read-only, typed, no aci, hash or key field', () => {
  // MSGR-13.2-DESKTOP appends the chats.* channels after this pair.
  const channels = Object.keys(capabilities), at = channels.indexOf('sync.status');
  assert.deepEqual(channels.slice(at, at + 2), ['sync.status', 'sync.conversation']); assert.equal(channels.filter((c) => c.startsWith('sync.')).length, 2);
  assert.deepEqual(capabilities['sync.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', contacts: 'number', groups: 'number',
    conversations: 'number', requests: 'number', readReceipts: 'boolean', linkPreviews: 'boolean' } });
  assert.deepEqual(capabilities['sync.conversation'], { request: { index: 'number' },
    response: { schemaVersion: 'number', found: 'boolean', title: 'string', kind: 'string', onTop: 'boolean' } });
  assert.deepEqual(Object.keys(syncBoundaryModule).sort(), ['maxListedConversations', 'syncBoundary']);
  const handlers = syncBoundary(() => ({}));
  assert.deepEqual(Object.keys(handlers), ['sync.status', 'sync.conversation']); assert.equal(Object.isFrozen(handlers), true);
  for (const field of [...Object.keys(capabilities['sync.status'].response), ...Object.keys(capabilities['sync.conversation'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|profile|groupid|uuid|guid/i, field);
  }
  const preload = readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  return preload.then((text) => assert.match(text, /'delivery\.status', 'sync\.status', 'sync\.conversation', /));
});

test('AC1 production UI: before the snapshot the region says chats are on their way; after it, the rows are the phone\'s list in order (measured)', async () => {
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
    assert.deepEqual([before.rows.length, after.rows.length], [0, 3], 'a measured layout change: three rows, pinned first');
    await ui.scheduled(2); assert.equal(ui.timers[0].ms, 5000);
    assert.deepEqual(ui.calls.map((c) => c.channel), ['sync.status', 'sync.status', 'sync.conversation', 'sync.conversation', 'sync.conversation']);
    assert.deepEqual(ui.calls.slice(2).map((c) => c.payload), ['{"index":0}', '{"index":1}', '{"index":2}']);
    // A poll with nothing new rebuilds nothing and fetches no row.
    ui.tick(); const again = await ui.rendered(3);
    assert.deepEqual(again.rows, after.rows); assert.equal(ui.calls.filter((c) => c.channel === 'sync.conversation').length, 3);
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
    assert.deepEqual(status, { schemaVersion: 1, state: 'applied', contacts: 3, groups: 1, conversations: 3, requests: 1, readReceipts: false, linkPreviews: false });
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
  const ui = await loadSyncUi(async (channel) => (channel === 'sync.conversation' ? { schemaVersion: 1, found: true, title: '', kind: 'direct', onTop: false }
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
  assert.deepEqual([...new Set([...ui.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))], ['sync.conversation', 'sync.status']);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
