import test from 'node:test';
import assert from 'node:assert/strict';
import * as boundaryModule from '../dist/main/native-boundary.js';
import { createDiagnosticsHandlers } from '../dist/main/diagnostics.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

const diagnosticsHandlers = createDiagnosticsHandlers({ initial: { optIn: false }, save: () => {}, log: () => {} });

test('the native boundary module exports only the capability handler table, holding the native-seam channel', () => {
  assert.deepEqual(Object.keys(boundaryModule), ['nativeBoundary']);
  assert.deepEqual(Object.keys(boundaryModule.nativeBoundary), ['boundary.status']);
  assert.equal(Object.isFrozen(boundaryModule.nativeBoundary), true);
});
test('the native and diagnostics handler tables main.ts composes are disjoint and cover exactly the registry', () => {
  const native = Object.keys(boundaryModule.nativeBoundary), diagnostics = Object.keys(diagnosticsHandlers);
  assert.deepEqual(native.filter((channel) => diagnostics.includes(channel)), []);
  assert.deepEqual([...native, ...diagnostics].sort(), Object.keys(capabilities).sort());
  assert.equal(Object.isFrozen(diagnosticsHandlers), true);
});
test('boundary.status answers through the production dispatcher with the exact reviewed schema', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const response = await dispatchCapability({ ...boundaryModule.nativeBoundary, ...diagnosticsHandlers },
    { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} });
  assert.deepEqual(response, { schemaVersion: 1, boundary: 'native-stub' });
  assert.deepEqual(Object.keys(response), Object.keys(capabilities['boundary.status'].response));
});
