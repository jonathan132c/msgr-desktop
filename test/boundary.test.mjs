import test from 'node:test';
import assert from 'node:assert/strict';
import * as boundaryModule from '../dist/main/native-boundary.js';
import { createDiagnosticsHandlers } from '../dist/main/diagnostics.js';
import { linkBoundary } from '../dist/main/link-boundary.js';
import { staticLinkFlow } from '../dist/main/provisioning.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { updateBoundary } from '../dist/main/update-boundary.js';

const diagnosticsHandlers = createDiagnosticsHandlers({ initial: { optIn: false }, save: () => {}, log: () => {} });
const idle = { state: 'idle', reason: '', offeredVersion: '', notes: '' };
const updateHandlers = updateBoundary({ snapshot: () => idle, install: async () => idle });
const linkHandlers = linkBoundary(() => staticLinkFlow('unconfigured'));

test('the native boundary module exports only its capability handler table, holding the native-seam channel', () => {
  assert.deepEqual(Object.keys(boundaryModule), ['nativeBoundary']);
  // The diagnostics consent pair (MSGR-16.15-DESKTOP, diagnostics.ts), the update capabilities (MSGR-16.17-DESKTOP,
  // src/main/update-boundary.ts) and the link capabilities (MSGR-12.6-DESKTOP, src/main/link-boundary.ts, which returns
  // no key material) are never served by this key-adjacent seam; main.ts composes all four tables.
  assert.deepEqual(Object.keys(boundaryModule.nativeBoundary), ['boundary.status']);
  assert.deepEqual(Object.keys(capabilities).filter((c) => !c.startsWith('update.') && !c.startsWith('diagnostics.')
    && !c.startsWith('link.')), ['boundary.status']);
  assert.equal(Object.isFrozen(boundaryModule.nativeBoundary), true);
});
test('the native, diagnostics, update and link handler tables main.ts composes are disjoint and cover exactly the registry', () => {
  const tables = [boundaryModule.nativeBoundary, diagnosticsHandlers, updateHandlers, linkHandlers].map((table) => Object.keys(table));
  const all = tables.flat();
  assert.equal(new Set(all).size, all.length, 'no channel is served by two tables');
  assert.deepEqual([...all].sort(), Object.keys(capabilities).sort());
  assert.equal(Object.isFrozen(diagnosticsHandlers), true);
});
test('boundary.status answers through the production dispatcher with the exact reviewed schema', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const response = await dispatchCapability({ ...boundaryModule.nativeBoundary, ...diagnosticsHandlers, ...updateHandlers, ...linkHandlers },
    { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} });
  assert.deepEqual(response, { schemaVersion: 1, boundary: 'native-stub' });
  assert.deepEqual(Object.keys(response), Object.keys(capabilities['boundary.status'].response));
});
