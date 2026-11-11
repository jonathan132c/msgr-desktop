// MSGR-11.69-DESKTOP: the Conversations rows follow what the latest merged snapshot SHOWS (titles, pin state, order),
// not only its counts. The production test applies a NEWER snapshot through the real coordinator's keyed merge with
// every sync.status count unchanged and reads the rows through the production dispatcher, preload and verbatim sync.js;
// the controlled tests pin each clause alone. Observations are row text and order (fixtures/sync/sync-ui.mjs), never
// pixel geometry. Pre-fix red run: test/fixtures/sync/retained/prefix-red-rows.log (fixtures/sync/prefix-red-rows.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBoundary } from '../dist/main/sync-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { loadSyncUi } from './fixtures/sync/sync-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
// The VM's request object must cross into the main process's realm, as Electron's structured clone does.
const renderer = (handlers) => loadSyncUi((channel, payload) => call(handlers, channel, JSON.parse(JSON.stringify(payload))));
const collections = (ui) => ui.calls.filter((c) => c.channel === 'sync.conversations').length;

test('MSGR-11.69 production path: a newer merged snapshot with unchanged counts refreshes titles, pin state and order', async () => {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('rows: request sent'); await h.phoneReads();
    await h.deliver(await h.frames(vector.chunks));
    const handlers = syncBoundary(() => h.sync);
    const ui = await renderer(handlers);
    const first = await ui.rendered(1); await ui.scheduled(1);
    assert.deepEqual(first.rows, ['Alice Liddell (pinned)', 'Note to Self (pinned)', 'Book club']);
    const { revision, ...counts } = await call(handlers, 'sync.status'), built = ui.replacements(), firstNode = ui.nodes['sync-list'].children[0];
    // Nothing new: the same rows stay, nothing is rebuilt (no re-announce) and, the revision unchanged, nothing is fetched.
    ui.tick(); assert.deepEqual((await ui.rendered(2)).rows, first.rows); await ui.scheduled(2);
    assert.equal(ui.replacements(), built); assert.equal(ui.nodes['sync-list'].children[0], firstNode);
    assert.equal(collections(ui), 1, 'an unchanged poll asks for no collection (MSGR-11.126 bound)');
    // The phone renames Alice, unpins her and pins Book club: same ids, so the keyed merge keeps every count.
    const next = JSON.parse(vector.snapshot);
    const alice = next.conversations.find((c) => c.id === 'conv-alice'), group = next.conversations.find((c) => c.id === 'conv-group');
    alice.title = 'Alice Kingsleigh'; alice.pinned = false; group.pinned = true;
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(next)), { timestamp: vector.timestamp + 1 })));
    const { revision: moved, ...still } = await call(handlers, 'sync.status');
    assert.deepEqual(still, counts, 'conversation, request, contact and group counts unchanged');
    assert.notEqual(moved, revision, 'the status revision moved with what the rows show');
    ui.tick(); const after = await ui.rendered(3); await ui.scheduled(3);
    assert.deepEqual(after.rows, ['Book club (pinned)', 'Note to Self (pinned)', 'Alice Kingsleigh'], 'new title, pin state and order shown');
    assert.equal(ui.replacements(), built + 1, 'one atomic rebuild'); assert.equal(collections(ui), 2, 'one collection for the change');
    assert.equal(after.text, first.text); assert.equal(after.settings, first.settings);
    assert.equal(ui.calls.some((c) => c.channel === 'sync.conversation'), false, 'never one indexed call per row');
  } finally { await h.cleanup(); }
});

// Controlled handlers behind the production dispatcher: one clause per step. The status revision follows the shown
// fields (title, onTop) in order, as sync.ts derives it, so a change moves it and identical contents never do.
const digest = (rows) => [...JSON.stringify(rows.map((r) => [r.title, r.onTop]))].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5);
function controlled() {
  const state = {
    status: { schemaVersion: 1, state: 'applied', conversations: 3, requests: 0, contacts: 3, groups: 1, readReceipts: true, linkPreviews: true },
    rows: [{ title: 'Ann', kind: 'direct', onTop: true }, { title: 'Bob', kind: 'direct', onTop: false }, { title: 'Club', kind: 'group', onTop: false }],
    reject: false,
  };
  const handlers = {
    'sync.status': () => ({ ...state.status, revision: digest(state.rows) }),
    'sync.conversations': () => { if (state.reject) throw new Error('down'); return { schemaVersion: 1, rows: structuredClone(state.rows) }; },
  };
  return { state, handlers };
}

test('MSGR-11.69 a title, pin-state or order change alone rebuilds the rows; identical contents never do', async () => {
  const { state, handlers } = controlled();
  const ui = await renderer(handlers);
  let n = 1;
  const poll = async () => { ui.tick(); n++; const view = await ui.rendered(n); await ui.scheduled(n); return view; };
  assert.deepEqual((await ui.rendered(1)).rows, ['Ann (pinned)', 'Bob', 'Club']); await ui.scheduled(1);
  const counts = { ...state.status };
  const steps = [
    ['title only', () => { state.rows[1].title = 'Robert'; }, ['Ann (pinned)', 'Robert', 'Club']],
    ['pin state only', () => { state.rows[2].onTop = true; }, ['Ann (pinned)', 'Robert', 'Club (pinned)']],
    ['order only', () => { state.rows = [state.rows[2], state.rows[0], state.rows[1]]; }, ['Club (pinned)', 'Ann (pinned)', 'Robert']],
  ];
  for (const [name, change, expected] of steps) {
    const before = ui.replacements();
    change();
    assert.deepEqual((await poll()).rows, expected, name);
    assert.equal(ui.replacements(), before + 1, `${name}: one rebuild`);
    assert.deepEqual(state.status, counts, `${name}: counts unchanged`);
    // The same contents again: no rebuild, the same nodes (no re-announce).
    const node = ui.nodes['sync-list'].children[0], calls = collections(ui);
    assert.deepEqual((await poll()).rows, expected, `${name}: steady`);
    assert.equal(ui.replacements(), before + 1, `${name}: identical contents rebuild nothing`);
    assert.equal(ui.nodes['sync-list'].children[0], node, `${name}: node identity kept`);
    assert.equal(collections(ui), calls, `${name}: the same count and revision ask for no collection`);
  }
  // A changed kind with the same shown text is not a visible change.
  state.rows[0].kind = 'noteToSelf'; const before = ui.replacements();
  assert.deepEqual((await poll()).rows, ['Club (pinned)', 'Ann (pinned)', 'Robert']); assert.equal(ui.replacements(), before);
  // The renderer trusts the main process's revision: rows changed behind an unmoved revision and count are not fetched.
  const calls = collections(ui), revision = digest(state.rows);
  handlers['sync.status'] = () => ({ ...state.status, revision });
  state.rows[0].title = 'Unseen';
  assert.deepEqual((await poll()).rows, ['Club (pinned)', 'Ann (pinned)', 'Robert']); assert.equal(collections(ui), calls);
  assert.equal(ui.calls.some((c) => c.channel === 'sync.conversation'), false);
});

test('MSGR-11.69 a failed or shortened collection keeps the previous rows and the change lands on the next poll', async () => {
  const { state, handlers } = controlled();
  const ui = await renderer(handlers);
  let n = 1;
  const poll = async () => { ui.tick(); n++; const view = await ui.rendered(n); await ui.scheduled(n); return view; };
  const first = await ui.rendered(1); await ui.scheduled(1);
  const node = ui.nodes['sync-list'].children[0], built = ui.replacements();
  state.rows[0].title = 'Annie'; state.reject = true;
  assert.deepEqual((await poll()).rows, first.rows, 'rejected collection keeps the previous list');
  assert.equal(ui.replacements(), built); assert.equal(ui.nodes['sync-list'].children[0], node);
  state.reject = false; const full = state.rows; state.rows = full.slice(0, 2);
  assert.deepEqual((await poll()).rows, first.rows, 'a collection shorter than the applied count keeps the previous list');
  assert.equal(ui.replacements(), built);
  state.rows = full;
  assert.deepEqual((await poll()).rows, ['Annie (pinned)', 'Bob', 'Club'], 'retried, then rebuilt');
  assert.equal(ui.replacements(), built + 1);
});

test('MSGR-11.69 zero applied rows make no collection call; leaving and re-entering applied rebuilds', async () => {
  const { state, handlers } = controlled();
  state.status = { ...state.status, conversations: 0 };
  const ui = await renderer(handlers);
  let n = 1;
  const poll = async () => { ui.tick(); n++; const view = await ui.rendered(n); await ui.scheduled(n); return view; };
  assert.deepEqual((await ui.rendered(1)).rows, []); await ui.scheduled(1);
  assert.deepEqual((await poll()).rows, []);
  assert.equal(collections(ui), 0, 'no rows expected, no collection call');
  state.status = { ...state.status, conversations: 3 };
  assert.deepEqual((await poll()).rows, ['Ann (pinned)', 'Bob', 'Club']);
  state.status = { ...state.status, state: 'receiving' };
  const receiving = await poll();
  assert.deepEqual(receiving.rows, []); assert.equal(receiving.text, 'Receiving your chats from your phone.');
  const calls = collections(ui);
  state.status = { ...state.status, state: 'applied' };
  assert.deepEqual((await poll()).rows, ['Ann (pinned)', 'Bob', 'Club'], 'the same contents rebuild after a non-applied state');
  assert.equal(collections(ui), calls + 1);
});
