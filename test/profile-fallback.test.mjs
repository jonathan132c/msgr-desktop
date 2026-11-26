// MSGR-15.18-DESKTOP AC3 named regression: the Conversations summary (sync.js over sync.conversations) said "Unknown" for a
// direct chat the phone synced without a title even when its contact carries a username. Imports only modules the base tree
// already has, so fixtures/profile/prefix-red.mjs runs this exact file on the base and retains its red run; here it is green.
// The real initial-sync coordinator merges the snapshot; the rows go through the production dispatcher and the verbatim sync.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBoundary } from '../dist/main/sync-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { loadSyncUi } from './fixtures/sync/sync-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const UMA = '77777777-7777-4777-8777-777777777777', NIL = '99999999-9999-4999-8999-999999999999';

test('MSGR-15.18 AC3 regression: an untitled synced chat shows its contact\'s username, "Unknown" only with no value', async () => {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('fallback: request sent'); await h.phoneReads();
    const state = JSON.parse(vector.snapshot);
    state.contacts.push({ aci: UMA, numberHashes: [], username: 'uma.13' }, { aci: NIL, numberHashes: [] });
    state.contacts.sort((a, b) => (a.aci < b.aci ? -1 : 1));
    for (const [id, aci] of [['conv-uma', UMA], ['conv-nil', NIL]]) {
      state.conversations.push({ blocked: false, id, kind: 'direct', pinned: false, recipientAci: aci, requestState: 'accepted', timerSeconds: 0 });
    }
    state.conversations.sort((a, b) => (a.id < b.id ? -1 : 1));
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 5 })));
    // The second argument is main.ts's composition (the store and no resolved profiles); a base boundary ignores it.
    const handlers = syncBoundary(() => h.sync, { store: () => h.store(), profiles: () => null });
    const ui = await loadSyncUi((channel, payload) => call(handlers, channel, JSON.parse(JSON.stringify(payload))));
    const shown = await ui.rendered(1);
    assert.equal(shown.state, 'applied', 'the merged snapshot reached the summary');
    assert.ok(shown.rows.includes('uma.13'), `the username names the untitled chat (shown: ${JSON.stringify(shown.rows)})`);
    assert.equal(shown.rows.filter((name) => name === 'Unknown').length, 1, '"Unknown" only for the contact with no value');
    assert.equal(h.requests.some((r) => /profile|discovery|lookup|directory/.test(r.path)), false, 'no unkeyed contact is looked up');
  } finally { await h.cleanup(); }
});
