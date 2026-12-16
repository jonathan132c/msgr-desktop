// MSGR-33.11-DESKTOP AC6 and R1 through the production group client: every GET the production httpsGroups client decodes (groups.ts info() /
// refresh here) reaches screenshot-policy.ts observed() through its `seen` hook; the first sight is a silent baseline, a changed flag writes
// ONE system row once, the same value none, and an admin's own PATCH writes the "You" row after which the next fetch adds none. R1 is the
// live defect this ticket fixes: msgr-server MSGR-33.18 always returns blockScreenshotters, which the exact-field decoder rejected whole.
// Over the groups fixture (fixtures/groups/state.mjs: real encrypted store, the production group service, a counting relay).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as codec from '../dist/main/groups-codec.js'; // by namespace: a pre-fix base lacks the new entry (red on an assertion, not on the load)
const { decodeGroupRecord, groupRecordFields, patchGroupFields } = codec;
import { groupsFixture } from './fixtures/groups/state.mjs';

const GID = '44444444-4444-4444-8444-444444444444', REQUIRED = 'Screenshot blocking is now required in this group', LIFTED = 'Screenshot blocking is no longer required in this group';
const live = (extra = {}) => Buffer.from(JSON.stringify({ id: GID, revision: 4, members: [{ aci: '11111111-1111-4111-8111-111111111111', role: 'admin' }],
  permissions: { addMembers: 'members', sendMessages: 'members', editInfo: 'admins', pinMessages: 'admins' }, stateCiphertext: Buffer.alloc(40, 1).toString('base64'),
  inviteLinkApproval: false, blockScreenshotters: true, ...extra }));
const notices = async (g) => g.f.h.search.transcript(await g.ref('Book club'), null).messages.filter((m) => m.notice !== null).map((m) => m.notice);
/** One refresh of the group's relay record (groups.ts info(): at most every 30 s), settled. */
async function fetchAgain(g) { g.advanceGroups(31_000); g.groups.info(await g.ref('Book club')); await g.settled('refresh'); }

test('MSGR-33.11 R1: a live-shaped GET record carrying blockScreenshotters decodes (the pre-fix exact-field decoder answered null for every live group GET); a record without it, or with a non-boolean, is refused', () => {
  const record = decodeGroupRecord(live(), GID);
  assert.ok(record, 'MSGR-33.11 R1: the live record decodes'); assert.equal(record.blockScreenshotters, true); assert.equal(decodeGroupRecord(live({ blockScreenshotters: false }), GID).blockScreenshotters, false);
  assert.equal(groupRecordFields.at(-1), 'blockScreenshotters'); assert.equal(patchGroupFields.at(-1), 'blockScreenshotters');
  const without = JSON.parse(live().toString()); delete without.blockScreenshotters;
  assert.equal(decodeGroupRecord(Buffer.from(JSON.stringify(without)), GID), null, 'a record without the flag is not the relay\'s');
  assert.equal(decodeGroupRecord(live({ blockScreenshotters: 'true' }), GID), null);
  assert.equal(decodeGroupRecord(live({ extra: 1 }), GID), null, 'still closed');
  assert.equal(codec.encodeScreenshotPatchBody?.(4, true), '{"revision":4,"blockScreenshotters":true}');
  assert.throws(() => codec.encodeScreenshotPatchBody(0, true), /refused/); assert.throws(() => codec.encodeScreenshotPatchBody(4, 'yes'), /refused/);
});

test('MSGR-33.11 AC6: a first fetch is a silent baseline; false -> true inserts ONE row, a second fetch of the same value none; true -> false inserts the lifted row', async () => {
  const g = await groupsFixture();
  try {
    const relay = g.relay.groups.get(GID), ref = await g.ref('Book club');
    g.groups.info(ref); await g.settled('first fetch');
    assert.deepEqual(g.f.screenshots.state.read().groups[GID], { on: false, revision: relay.revision }, 'the baseline is stored');
    assert.deepEqual(await notices(g), [], 'the first sight writes no row');
    relay.blockScreenshotters = true; relay.revision += 1;
    await fetchAgain(g);
    assert.deepEqual(await notices(g), [REQUIRED]);
    assert.equal(g.f.screenshots.state.read().groups[GID].on, true);
    await fetchAgain(g); await fetchAgain(g);
    assert.deepEqual(await notices(g), [REQUIRED], 'a second fetch with the same value inserts none');
    relay.revision += 1; await fetchAgain(g);          // a newer revision, the same flag: only the stamp moves
    assert.deepEqual(await notices(g), [REQUIRED]);
    relay.blockScreenshotters = false; relay.revision += 1;
    await fetchAgain(g);
    assert.deepEqual(await notices(g), [REQUIRED, LIFTED]);
    assert.equal((await g.call('chats.status')).rows > 0, true);
  } finally { await g.cleanup(); }
});

test('MSGR-33.11 AC6: the admin\'s own successful PATCH writes the "You" row and the following fetch adds none; offline and forbidden fetches change nothing', async () => {
  const g = await groupsFixture();
  try {
    const ref = await g.ref('Book club');
    g.groups.info(ref); await g.settled('baseline');
    assert.deepEqual(await g.call('screenshots.set', { ref, on: true }), { schemaVersion: 1, done: true, state: 'applied', note: '' });
    await g.settled('patched');
    assert.deepEqual(await notices(g), ['You required screenshot blocking']);
    await fetchAgain(g);
    assert.deepEqual(await notices(g), ['You required screenshot blocking'], 'the fetch that follows finds no difference');
    const stored = JSON.stringify(g.f.screenshots.state.read().groups);
    for (const mode of ['down', 'forbidden', 'route-404', 'bare-404']) {
      g.relay.mode.get = mode; await fetchAgain(g);
      assert.equal(JSON.stringify(g.f.screenshots.state.read().groups), stored, `a ${mode} answer changes nothing`);
    }
    assert.deepEqual(await notices(g), ['You required screenshot blocking']);
    g.relay.mode.get = 'ok';
    // A stale PATCH (the relay moved on): ONE re-GET and `stale`, nothing applied.
    g.relay.groups.get(GID).revision += 2;
    const stale = await g.call('screenshots.set', { ref, on: false }); await g.settled('stale');
    assert.deepEqual(stale, { schemaVersion: 1, done: false, state: 'stale', note: '' });
  } finally { await g.cleanup(); }
});
