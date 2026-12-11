// MSGR-15.5-DESKTOP review round 1 (PR #213): groups-join.ts's queues and bounds, over the production createGroupJoins with only its
// ports faked: an in-memory store, a relay client whose GET is held until the test releases it, and a NON-REENTRANT serial `exclusive`
// (sync.ts's own shape). Every wait is bounded and named (within()); none sleeps.
//   - a groupKey on the message lane (inside `exclusive`) never waits behind a verification that itself waits for that lane (deadlock);
//   - a join journalled longer than joinTtlMs no longer opens the joinOnly window and is dropped by resume();
//   - one candidate slot per offering aci, so forged offers from one account cannot evict the admin's key;
//   - at most one verifying GET in flight per group, and none again within the 403 backoff.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import * as joinsModule from '../dist/main/groups-join.js';
import { joinRecordId } from '../dist/main/groups-invite-records.js';
import { defaultPermissions, sealGroupState } from '../dist/main/groups-codec.js';

const day = 86_400_000;
const joinTtlMs = joinsModule.joinTtlMs ?? day, verifyBackoffMs = joinsModule.verifyBackoffMs ?? 60_000;
const own = randomUUID(), admin = randomUUID(), forger = randomUUID(), gid = randomUUID(), origin = 'https://msgr.example';
const link = `${origin}/g/${'a'.repeat(32)}`;

function within(promise, ms, what) {
  let timer;
  const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms: ${what}`)), ms); });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}
function harness() {
  const records = new Map(), clock = { now: 1_700_000_000_000 }, gets = [];
  const store = { get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, v) => { records.set(`${ns}/${id}`, v); } };
  let lane = Promise.resolve();
  const exclusive = (work) => { const next = lane.then(work); lane = next.catch(() => undefined); return next; }; // sync.ts: plain, non-reentrant
  let release, gate = new Promise((resolve) => { release = resolve; }), started, getStarted = new Promise((resolve) => { started = resolve; });
  const client = {
    join: async () => ({ state: 'joined', id: gid, role: 'pending', revision: 1 }),
    get: async (groupId) => { gets.push(groupId); started(); return (await gate)(); },
  };
  const joins = joinsModule.createGroupJoins({ store: () => store, context: () => ({ state: 'ready-for-initial-sync', aci: own }), client: () => client,
    exclusive, origin, now: () => clock.now });
  return { joins, store, clock, gets, exclusive, getStarted, release: (answer) => release(answer), journal: () => store.get('inbox', joinRecordId) ?? null };
}
const offer = (key) => ({ groupId: gid, key: key.toString('base64'), revision: 2 });
const forbidden = () => ({ state: 'forbidden' });
const found = (key) => () => ({ state: 'found', record: { id: gid, revision: 2, permissions: defaultPermissions, inviteLinkApproval: true,
  members: [{ aci: admin, role: 'admin' }, { aci: own, role: 'member' }],
  stateCiphertext: sealGroupState({ name: 'Hiking', description: '', avatarAttachmentId: null, timerSeconds: 0 }, key) } });

test('MSGR-15.5 a groupKey on the message lane never waits behind a verification that waits for that lane (no deadlock)', async () => {
  const h = harness(), key = randomBytes(32);
  assert.equal(await h.joins.join(link), 'pending');
  // e1 arrives on the lane: journalled, then its detached verification's GET is held in flight.
  assert.equal(await within(h.exclusive(() => h.joins.keyOffered(admin, offer(key))), 2000, 'e1 on the lane'), null);
  await within(h.getStarted, 2000, 'the verifying GET is in flight');
  // e2 enters the lane while the GET is in flight; then the GET answers a record that authenticates, so the apply wants the lane.
  const e2 = h.exclusive(() => h.joins.keyOffered(admin, offer(randomBytes(32))));
  h.release(found(key));
  assert.equal(await within(e2, 2000, 'e2 on the lane settled'), null);
  await within(h.joins.settled(), 2000, 'the verification settled');
  await within(h.exclusive(async () => 'free'), 2000, 'the lane is free again');
});

test('MSGR-15.5 a join older than joinTtlMs closes the joinOnly window: pending() is empty and resume() drops it', async () => {
  const h = harness();
  assert.equal(await h.joins.join(link), 'pending');
  assert.deepEqual(h.joins.pending(), [gid]);
  h.clock.now += joinTtlMs - 1;
  assert.deepEqual(h.joins.pending(), [gid], 'still inside the window');
  h.clock.now += 1;
  assert.deepEqual(h.joins.pending(), [], 'expired: an unknown sender is refused before decrypt again (messages-policy.ts `unknown-sender`)');
  assert.equal(await within(h.joins.keyOffered(admin, offer(randomBytes(32))), 2000, 'an offer for an expired join'), 'unknown-sender');
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.journal(), null, 'the expired entry left the journal');
  assert.deepEqual(h.gets, [], 'no GET for an expired join');
});

test('MSGR-15.5 one candidate slot per offering aci: forged offers from one account cannot evict the admin\'s key', async () => {
  const h = harness(), real = randomBytes(32);
  h.release(forbidden); // still pending: every GET answers 403
  await h.joins.join(link);
  assert.equal(await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s key'), null);
  for (let i = 0; i < 5; i++) assert.equal(await within(h.joins.keyOffered(forger, offer(randomBytes(32))), 2000, `forged offer ${i}`), null);
  await within(h.joins.settled(), 2000, 'settled');
  const candidates = h.journal().pending[0].candidates;
  assert.ok(candidates.some((c) => c.aci === admin && c.key === real.toString('base64')), 'the admin\'s key is still a candidate');
  assert.equal(candidates.filter((c) => c.aci === forger).length, 1, 'the forger holds one slot, its newest');
});

test('MSGR-15.5 at most one verifying GET in flight per group, and none again within the 403 backoff', async () => {
  const h = harness();
  await h.joins.join(link);
  const offers = Array.from({ length: 5 }, () => h.joins.keyOffered(admin, offer(randomBytes(32))));
  await within(h.getStarted, 2000, 'the first GET is in flight');
  assert.equal(h.gets.length, 1, 'one GET in flight');
  h.release(forbidden);
  assert.deepEqual(await within(Promise.all(offers), 2000, 'the offers settled'), [null, null, null, null, null]);
  await within(h.joins.settled(), 2000, 'settled');
  assert.ok(h.gets.length <= 2, `a burst of offers costs at most two GETs, saw ${h.gets.length}`);
  const after403 = h.gets.length;
  await within(h.joins.keyOffered(admin, offer(randomBytes(32))), 2000, 'an offer inside the backoff'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, after403, 'inside the 403 backoff no GET');
  h.clock.now += verifyBackoffMs;
  await within(h.joins.keyOffered(admin, offer(randomBytes(32))), 2000, 'an offer after the backoff'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, after403 + 1, 'after the backoff ONE GET');
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, after403 + 2, 'resume() (an authenticated reconnect) verifies whatever the backoff');
});
