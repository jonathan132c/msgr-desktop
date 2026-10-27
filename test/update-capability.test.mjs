// MSGR-16.17-DESKTOP: the update capabilities through the production dispatcher (dispatchCapability) and the
// production update boundary. Only the updater's post-verification offer can reach the renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  assert.deepEqual(Object.keys(capabilities), ['boundary.status', 'update.status', 'update.install']);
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
  assert.deepEqual(Object.keys(handlersFor(updaterFor(updateCases()[0]))).sort(), Object.keys(capabilities).sort());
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
test('the preload, ADR contract records and registry agree on the channel list', async () => {
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assert.match(source, /'update\.status', 'update\.install'/);
  const contract = await readFile(new URL('../contracts/msgr-16-17-desktop.yaml', import.meta.url), 'utf8');
  for (const channel of ['update.status', 'update.install']) assert.match(contract, new RegExp(`\\n    - ${channel.replace('.', '\\.')}\\n`));
});
