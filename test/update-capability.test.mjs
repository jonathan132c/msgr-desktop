// MSGR-16.17-DESKTOP: the update capabilities through the production dispatcher (dispatchCapability) and the
// production update boundary. Only the updater's post-verification offer can reach the renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { nativeBoundary } from '../dist/main/native-boundary.js';
import * as updateBoundaryModule from '../dist/main/update-boundary.js';
import { createUpdater } from '../dist/main/updater.js';
import { currentVersion, feedUrl, platform, trusted, updateCases } from './fixtures/update/make-fixtures.mjs';
import { fakeTimer, fixtureFetch } from './fixtures/update/run-case.mjs';

const { updateBoundary } = updateBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const staged = { write: async (file) => `/staged/${file}`, discard: async () => {} };
const updaterFor = (updateCase, install = async () => {}) => createUpdater({ currentVersion, platform, feedUrl, trustRoot: trusted.trustRoot,
  fetch: fixtureFetch(updateCase), stage: staged, install, timer: fakeTimer().port, firstCheckMs: 1000, intervalMs: 3600000 });
// Explicit arity, not default parameters: an explicit `undefined` payload must reach the dispatcher as undefined.
const call = (handlers, channel, ...args) => dispatchCapability(handlers,
  { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
const handlersFor = (updater) => ({ ...nativeBoundary, ...updateBoundary(updater) });

test('the update capabilities are registered with flat, key-free schemas', () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => !c.startsWith('link.') && !c.startsWith('settings.') && !c.startsWith('unlink.')
    && !c.startsWith('idle.') && !c.startsWith('delivery.') && !c.startsWith('sync.') && !c.startsWith('chats.') && !c.startsWith('search.')
    && !c.startsWith('messages.') && !c.startsWith('drafts.') && !c.startsWith('typing.') && !c.startsWith('attachments.') && !c.startsWith('safety.')
    && !c.startsWith('onboarding.') && !c.startsWith('preview.') && !c.startsWith('username.') && !c.startsWith('about.') && !c.startsWith('backups.')
    && !c.startsWith('appearance.') && !c.startsWith('voice.') && !c.startsWith('stories.') && !c.startsWith('privacy.') && !c.startsWith('notify.') && !c.startsWith('profiles.') && !c.startsWith('groups.') && !c.startsWith('calls.') && !c.startsWith('screenshots.')),
    ['boundary.status', 'diagnostics.consent', 'diagnostics.setConsent', 'update.status', 'update.install']);
  assert.deepEqual(capabilities['update.status'].request, {});
  assert.deepEqual(capabilities['update.status'].response,
    { schemaVersion: 'number', state: 'string', reason: 'string', offeredVersion: 'string', notes: 'string' });
  assert.deepEqual(capabilities['update.install'].request, {});
  assert.deepEqual(capabilities['update.install'].response, { schemaVersion: 'number', state: 'string' });
});
test('the update boundary module exports only its handler factory and serves exactly the update channels', () => {
  assert.deepEqual(Object.keys(updateBoundaryModule), ['updateBoundary']);
  const handlers = updateBoundary(updaterFor(updateCases()[0]));
  assert.deepEqual(Object.keys(handlers), ['update.status', 'update.install']); assert.equal(Object.isFrozen(handlers), true);
  assert.deepEqual(Object.keys(nativeBoundary), ['boundary.status'], 'the key-adjacent native boundary is unchanged');
  // The diagnostics.* consent channels (MSGR-16.15-DESKTOP) are served by diagnostics.ts and the link channels
  // (MSGR-12.6-DESKTOP) by link-boundary.ts, the Linked devices pair (MSGR-12.9-DESKTOP) by unlink-boundary.ts;
  // the idle-expiry view (MSGR-12.10-DESKTOP) by idle-boundary.ts; the delivery status (MSGR-12.12-DESKTOP) by
  // delivery-boundary.ts; the synced conversation list (MSGR-12.7-DESKTOP) by sync-boundary.ts; test/boundary.test.mjs pins
  // that all eight tables main.ts composes are disjoint and cover the whole registry.
  assert.deepEqual(Object.keys(handlersFor(updaterFor(updateCases()[0]))).sort(),
    Object.keys(capabilities).filter((c) => !c.startsWith('diagnostics.') && !c.startsWith('link.') && !c.startsWith('settings.')
      && !c.startsWith('unlink.') && !c.startsWith('idle.') && !c.startsWith('delivery.') && !c.startsWith('sync.') && !c.startsWith('chats.')
      && !c.startsWith('search.') && !c.startsWith('messages.') && !c.startsWith('drafts.') && !c.startsWith('typing.') && !c.startsWith('attachments.')
      && !c.startsWith('safety.') && !c.startsWith('onboarding.') && !c.startsWith('preview.') && !c.startsWith('username.') && !c.startsWith('about.') && !c.startsWith('backups.')
      && !c.startsWith('appearance.') && !c.startsWith('voice.') && !c.startsWith('stories.') && !c.startsWith('privacy.') && !c.startsWith('notify.') && !c.startsWith('profiles.') && !c.startsWith('groups.') && !c.startsWith('calls.') && !c.startsWith('screenshots.')).sort());
});
test('a verified offer round-trips its version and signed notes through the dispatcher', async () => {
  const trustedCase = updateCases().find((c) => c.name === 'trusted');
  const updater = updaterFor(trustedCase); const handlers = handlersFor(updater);
  assert.deepEqual(await call(handlers, 'update.status'), { schemaVersion: 1, state: 'idle', reason: '', offeredVersion: '', notes: '' });
  await updater.check();
  assert.deepEqual(await call(handlers, 'update.status'),
    { schemaVersion: 1, state: 'ready', reason: '', offeredVersion: '1.1.0', notes: trustedCase.expected.notes });
});
for (const updateCase of updateCases().filter((c) => c.name !== 'trusted')) {
  test(`case ${updateCase.name}: unverified metadata never crosses the boundary`, async () => {
    const updater = updaterFor(updateCase); const handlers = handlersFor(updater);
    const seen = [JSON.stringify(await call(handlers, 'update.status'))];
    await updater.check();
    seen.push(JSON.stringify(await call(handlers, 'update.status')), JSON.stringify(await call(handlers, 'update.install')),
      JSON.stringify(await call(handlers, 'update.status')));
    assert.deepEqual(JSON.parse(seen[1]), { schemaVersion: 1, ...updateCase.expected });
    for (const response of seen) {
      assert.ok(!response.includes(updateCase.hiddenNotes), `notes leaked: ${response}`);
      assert.doesNotMatch(response, /1\.1\.0|0\.9\.0/);
    }
  });
}
test('update.install over the dispatcher installs only a verified offer', async () => {
  const installs = []; const trustedCase = updateCases().find((c) => c.name === 'trusted');
  const updater = updaterFor(trustedCase, async (p) => { installs.push(p); }); const handlers = handlersFor(updater);
  assert.deepEqual(await call(handlers, 'update.install'), { schemaVersion: 1, state: 'idle' }); assert.deepEqual(installs, []);
  await updater.check();
  assert.deepEqual(await call(handlers, 'update.install'), { schemaVersion: 1, state: 'installing' });
  assert.deepEqual(installs, [`/staged/${trustedCase.artifactFile}`]);
});
test('update channels fail closed for malformed payloads and foreign senders without reaching the updater', async () => {
  let reached = 0;
  const spy = { snapshot: () => { reached++; return { state: 'idle', reason: '', offeredVersion: '', notes: '' }; },
    install: async () => { reached++; return { state: 'idle', reason: '', offeredVersion: '', notes: '' }; } };
  const handlers = handlersFor(spy);
  for (const channel of ['update.status', 'update.install']) {
    for (const payload of [null, [], { force: true }, 'x', undefined]) await assert.rejects(call(handlers, channel, payload), /^Error: capability refused$/);
    await assert.rejects(call(handlers, channel, {}, 'https://updates.example/'), /^Error: capability refused$/);
  }
  assert.equal(reached, 0);
});
// The production renderer update UI (src/renderer/update.js, loaded verbatim) against a stubbed bridge, DOM and timer.
// Waits are on the UI's own signal (data-state written), bounded and named; the drain only flushes queued promise jobs.
const within = (promise, name) => Promise.race([promise,
  new Promise((_r, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), 2000).unref())]);
const drain = () => new Promise((r) => setImmediate(r));
async function loadUpdateUi(snapshots) {
  const source = await readFile(new URL('../src/renderer/update.js', import.meta.url), 'utf8');
  // MSGR-11.67-DESKTOP: the shared offer rules load first, as index.html orders them.
  const offer = await readFile(new URL('../src/renderer/update-offer.js', import.meta.url), 'utf8');
  const states = []; let onRender = () => {};
  const node = () => ({ textContent: '', hidden: false, disabled: false, addEventListener() {} });
  const dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { states.push(v); onRender(); } return true; } });
  const nodes = { update: { ...node(), dataset }, 'update-status': node(), 'update-version': node(), 'update-notes': node(), 'update-install': node() };
  const calls = []; const timers = [];
  const invoke = async (channel) => { calls.push(channel); return { schemaVersion: 1, ...snapshots[Math.min(calls.length, snapshots.length) - 1] }; };
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }), addEventListener() {} },
    document: { getElementById: (id) => nodes[id] ?? null }, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {} });
  vm.runInContext(offer, context); vm.runInContext(source, context);
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (states.length >= n) resolve(); }; onRender(); }), `update UI render ${n}`);
  return { nodes, states, calls, timers, rendered };
}
const none = { reason: '', offeredVersion: '', notes: '' };
test('the update UI polls status, so a window that keeps focus shows the verified offer and its notes', async () => {
  const want = updateCases().find((c) => c.name === 'trusted').expected;
  const ui = await loadUpdateUi([{ state: 'idle', ...none }, want]);
  await ui.rendered(1); await drain();
  assert.equal(ui.states[0], 'idle'); assert.equal(ui.timers.length, 1, 'a status poll is scheduled without any focus event');
  ui.timers.shift().fn(); await ui.rendered(2); await drain();
  assert.deepEqual(ui.calls, ['update.status', 'update.status']);
  assert.equal(ui.nodes.update.dataset.state, 'ready'); assert.equal(ui.nodes['update-install'].hidden, false);
  assert.equal(ui.nodes['update-version'].textContent, `Version ${want.offeredVersion}`); assert.equal(ui.nodes['update-notes'].textContent, want.notes);
  assert.equal(ui.timers.length, 1, 'polling continues while an offer is shown');
});
test('the update UI stops polling in a final state (unconfigured, installing)', async () => {
  for (const state of ['unconfigured', 'installing']) {
    const ui = await loadUpdateUi([{ state, ...none }]);
    await ui.rendered(1); await drain();
    assert.equal(ui.nodes.update.dataset.state, state); assert.deepEqual(ui.timers, [], state);
  }
});
test('the preload, ADR contract records and registry agree on the channel list', async () => {
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assert.match(source, /'update\.status', 'update\.install'/);
  assert.match(source, /'link\.status', 'link\.newCode'/);
  const contract = await readFile(new URL('../contracts/msgr-16-17-desktop.yaml', import.meta.url), 'utf8');
  for (const channel of ['update.status', 'update.install']) assert.match(contract, new RegExp(`\\n    - ${channel.replace('.', '\\.')}\\n`));
});
