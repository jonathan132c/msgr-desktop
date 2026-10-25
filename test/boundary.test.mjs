import test from 'node:test';
import assert from 'node:assert/strict';
import * as boundaryModule from '../dist/main/native-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

test('the native boundary module exports only the capability handler table', () => {
  assert.deepEqual(Object.keys(boundaryModule), ['nativeBoundary']);
  assert.deepEqual(Object.keys(boundaryModule.nativeBoundary), Object.keys(capabilities));
  assert.equal(Object.isFrozen(boundaryModule.nativeBoundary), true);
});
test('boundary.status answers through the production dispatcher with the exact reviewed schema', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const response = await dispatchCapability(boundaryModule.nativeBoundary,
    { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} });
  assert.deepEqual(response, { schemaVersion: 1, boundary: 'native-stub' });
  assert.deepEqual(Object.keys(response), Object.keys(capabilities['boundary.status'].response));
});
