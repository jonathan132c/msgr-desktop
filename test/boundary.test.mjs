import test from 'node:test';
import assert from 'node:assert/strict';
import * as boundaryModule from '../dist/main/native-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

test('the native boundary module exports only its capability handler table', () => {
  assert.deepEqual(Object.keys(boundaryModule), ['nativeBoundary']);
  // The update capabilities (MSGR-16.17-DESKTOP) are served by src/main/update-boundary.ts, never by this
  // key-adjacent seam; the link capabilities (MSGR-12.6-DESKTOP) by src/main/link-boundary.ts, which returns no key
  // material; main.ts composes all three into the total handler table.
  assert.deepEqual(Object.keys(boundaryModule.nativeBoundary), ['boundary.status']);
  assert.deepEqual(Object.keys(capabilities).filter((c) => !c.startsWith('update.') && !c.startsWith('link.')), ['boundary.status']);
  assert.equal(Object.isFrozen(boundaryModule.nativeBoundary), true);
});
test('boundary.status answers through the production dispatcher with the exact reviewed schema', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const response = await dispatchCapability(boundaryModule.nativeBoundary,
    { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} });
  assert.deepEqual(response, { schemaVersion: 1, boundary: 'native-stub' });
  assert.deepEqual(Object.keys(response), Object.keys(capabilities['boundary.status'].response));
});
