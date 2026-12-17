// MSGR-15.5-DESKTOP review round 1 (PR #213): groups-join.ts's queues and bounds, over the production createGroupJoins with only its
// ports faked: an in-memory store, a relay client whose GET is held until the test releases it, and a NON-REENTRANT serial `exclusive`
// (sync.ts's own shape). Every wait is bounded and named (within()); none sleeps.
//   - a groupKey on the message lane (inside `exclusive`) never waits behind a verification that itself waits for that lane (deadlock);
//   - a join journalled longer than joinTtlMs no longer opens the joinOnly window and is dropped by resume();
//   - one candidate slot per offering aci, and full slots refuse a new sender instead of evicting, so forged offers cannot evict the admin's key;
//   - at most one verifying GET in flight per group, none again within the 403 backoff, and ONE deferred verification when it ends;
//   - review round 2: a join's relay POST runs outside the journal queue, so keyOffered never waits behind it;
//   - MSGR-11.273-DESKTOP nit 1: an offer past the full slots is held in memory (bounded) and verified, so forgers cannot strand it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import * as joinsModule from '../dist/main/groups-join.js';
import { joinRecordId, maxCandidates } from '../dist/main/groups-invite-records.js';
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
  const records = new Map(), clock = { now: 1_700_000_000_000 }, gets = [], timers = [];
  const store = { get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, v) => { records.set(`${ns}/${id}`, v); } };
  let lane = Promise.resolve(), applies = 0;
  const exclusive = (work) => { const next = lane.then(work); lane = next.catch(() => undefined); return next; }; // sync.ts: plain, non-reentrant
  // Only the verification's apply takes `exclusive` from inside the joins service: counting those calls counts the authenticated candidates applied.
  const counted = (work) => { applies++; return exclusive(work); };
  let current, release, gate = new Promise((resolve) => { release = resolve; }), started, getStarted = new Promise((resolve) => { started = resolve; });
  const client = {
    join: async () => ({ state: 'joined', id: gid, role: 'pending', revision: 1 }),
    get: async (groupId) => { gets.push(groupId); started(); await gate; return current(); },
  };
  const joins = joinsModule.createGroupJoins({ store: () => store, context: () => ({ state: 'ready-for-initial-sync', aci: own }), client: () => client,
    exclusive: counted, origin, now: () => clock.now, timer: (fire, ms) => { timers.push({ ms, fire }); return () => undefined; } });
  return { joins, store, clock, gets, exclusive, getStarted, client, timers, applies: () => applies,
    release: (answer) => { current = answer; release(); }, journal: () => store.get('inbox', joinRecordId) ?? null };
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

test('MSGR-15.5 review round 3: an open join admits at most maxJoinOnlySenders distinct unknown senders to decryption, an admitted one stays admitted', async () => {
  const h = harness(), cap = joinsModule.maxJoinOnlySenders ?? 8, strangers = Array.from({ length: cap + 5 }, () => randomUUID());
  assert.equal(await h.joins.join(link), 'pending');
  const admitted = strangers.filter((aci) => h.joins.pending(aci).length > 0);
  assert.deepEqual(admitted, strangers.slice(0, cap), `the first ${cap} distinct senders only; later strangers are refused before decrypt (unknown-sender)`);
  assert.deepEqual(h.joins.pending(strangers[0]), [gid], 'a sender already admitted (the admin\'s later envelopes) stays admitted');
  assert.deepEqual(h.joins.pending(strangers[cap]), [], 'a refused stranger stays refused while the window is open');
  h.clock.now += joinTtlMs;
  assert.deepEqual(h.joins.pending(strangers[0]), [], 'the TTL still closes the window for everyone');
});

test('MSGR-15.5 review round 3: messages.ts asks pending() for the sender only when authorizeEnvelope reaches the unknown-sender branch', async () => {
  const { readFile } = await import('node:fs/promises');
  const messages = await readFile(new URL('../src/main/messages.ts', import.meta.url), 'utf8'), policy = await readFile(new URL('../src/main/messages-policy.ts', import.meta.url), 'utf8');
  assert.match(messages, /authorizeEnvelope\(r, e, members, \(\) => ports\.groupJoins\?\.\(\)\?\.pending\(e\.sourceAci as string\) \?\? \[\]\)/, 'a thunk naming the sender, not a list read for every envelope');
  assert.match(policy, /return joining\(\)\.length > 0 \? \{ conversation: null, group: null, timer: 0, trusted: false, joinOnly: true \} : 'unknown-sender';/, 'evaluated only for a sender with no chat and no shared active group');
});

test('MSGR-15.5 one candidate slot per offering aci:forged offers from one account cannot evict the admin\'s key', async () => {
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

test('MSGR-15.5 review round 2: a join POST in flight never holds the journal queue, so a groupKey on the message lane does not wait for it', async () => {
  const h = harness(), other = randomUUID();
  h.release(forbidden);
  assert.equal(await h.joins.join(link), 'pending');
  let answer;
  h.client.join = () => new Promise((resolve) => { answer = resolve; }); // the next POST /v1/groups/join/<id> is stalled
  const second = h.joins.join(`${origin}/g/${'b'.repeat(32)}`);
  assert.equal(await within(h.exclusive(() => h.joins.keyOffered(admin, offer(randomBytes(32)))), 2000, 'keyOffered while another join POST is in flight'), null);
  answer({ state: 'joined', id: other, role: 'pending', revision: 1 });
  assert.equal(await within(second, 2000, 'the stalled join answered'), 'pending');
  await within(h.joins.settled(), 2000, 'settled');
  const pending = h.journal().pending;
  assert.deepEqual(pending.map((e) => e.groupId).sort(), [gid, other].sort(), 'both joins are journalled');
  assert.equal(pending.find((e) => e.groupId === gid).candidates.length, 1, 'the join re-read the journal: the candidate journalled meanwhile was kept');
});

test('MSGR-15.5 review round 2: full candidate slots never evict the admin\'s key, and an offer deferred by the 403 backoff is verified once it ends', async () => {
  const h = harness(), real = randomBytes(32), strangers = Array.from({ length: maxCandidates }, () => randomUUID());
  h.release(forbidden); // still pending: the first verification answers 403 and arms the backoff
  await h.joins.join(link);
  assert.equal(await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s key'), null);
  await within(h.joins.settled(), 2000, 'the first verification (403)');
  const after403 = h.gets.length;
  for (const [i, aci] of strangers.entries()) assert.equal(await within(h.joins.keyOffered(aci, offer(randomBytes(32))), 2000, `stranger offer ${i}`), null);
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, after403, 'inside the backoff no GET');
  const candidates = h.journal().pending[0].candidates;
  assert.ok(candidates.some((c) => c.aci === admin && c.key === real.toString('base64')), `the admin's candidate survives ${maxCandidates} more distinct senders`);
  assert.ok(candidates.length <= maxCandidates, 'never more than maxCandidates slots');
  // The admin approves: the relay record now lists this account. The deferred verification runs when the backoff ends, with no new offer.
  h.release(found(real));
  assert.equal(h.timers.length, 1, 'ONE timer armed for the end of the backoff');
  assert.ok(h.timers[0].ms > 0 && h.timers[0].ms <= verifyBackoffMs);
  h.clock.now += verifyBackoffMs; h.timers[0].fire();
  await within(h.joins.settled(), 2000, 'the deferred verification');
  assert.equal(h.gets.length, after403 + 1, 'ONE GET once the backoff ended');
  assert.equal(h.applies(), 1, 'the admin\'s authenticated key reached the apply');
});

// MSGR-11.273-DESKTOP nit 1: forgers that fill every slot before the approval no longer strand the admin's only groupKey. The offer past the
// full slots is held in memory and verified like a journalled one. Signal: each N1 test is red on the unchanged source (the offer was dropped
// unrecorded, so no verification ever tried it); retained pre-fix run fixtures/groups/retained/msgr-11-273-prefix-red.log.
const forgersOf = (count) => Array.from({ length: count }, () => randomUUID());
const offerAll = async (h, acis) => { for (const [i, aci] of acis.entries()) assert.equal(await within(h.joins.keyOffered(aci, offer(randomBytes(32))), 2000, `forged offer ${i}`), null); };

test('MSGR-11.273 N1: forgers that fill every slot before approval no longer strand the admin\'s only groupKey (deferred verification)', async () => {
  const h = harness(), real = randomBytes(32);
  h.release(forbidden); // still pending: the forgers' verification answers 403 and arms the backoff
  await h.joins.join(link);
  await offerAll(h, forgersOf(maxCandidates));
  await within(h.joins.settled(), 2000, 'the forgers\' verification (403)');
  const after403 = h.gets.length;
  h.release(found(real)); // the admin approves: the relay now lists this account as a member ...
  assert.equal(await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s offer past the full slots'), null); // ... then sends the key ONCE
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.timers.length, 1, 'ONE timer armed for the end of the backoff');
  assert.equal(h.applies(), 0, 'still inside the backoff');
  h.clock.now += verifyBackoffMs; h.timers[0].fire();
  await within(h.joins.settled(), 2000, 'the deferred verification');
  assert.equal(h.applies(), 1, 'the admin\'s held key reached the apply (this harness has no linked state: the dropped entry is proven by the receive-path test)');
  assert.equal(h.gets.length, after403 + 1, 'ONE extra GET');
});

test('MSGR-11.273 N1 resume: the held offer is verified by an authenticated reconnect with no timer fired', async () => {
  const h = harness(), real = randomBytes(32);
  h.release(forbidden);
  await h.joins.join(link);
  await offerAll(h, forgersOf(maxCandidates));
  await within(h.joins.settled(), 2000, 'the forgers\' verification (403)');
  h.release(found(real));
  await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s offer');
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 0);
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 1, 'resume() reached the apply once');
});

test('MSGR-11.273 N1 no backoff: the overflowing offer of a join that was never refused triggers the verification at once', async () => {
  const h = harness(), real = randomBytes(32), forgers = forgersOf(maxCandidates);
  await h.joins.join(link); // the GET is held until released: no 403, no backoff
  await offerAll(h, forgers);
  await within(h.getStarted, 2000, 'the first GET is in flight');
  assert.equal(await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s offer'), null);
  h.release(found(real));
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.timers.length, 0, 'no backoff timer');
  assert.equal(h.applies(), 1, 'the held key reached the apply');
});

test('MSGR-11.273 N1 403 keeps it: a verification refused while still pending keeps the held offer, and the later approval applies it', async () => {
  const h = harness(), real = randomBytes(32);
  h.release(forbidden);
  await h.joins.join(link);
  await offerAll(h, forgersOf(maxCandidates));
  await within(h.joins.settled(), 2000, 'the forgers\' verification (403)');
  h.clock.now += verifyBackoffMs; // the backoff ended: the admin's own offer is verified (and answered 403) at once
  const before = h.gets.length;
  await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the admin\'s offer');
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, before + 1, 'the held offer was verified');
  assert.equal(h.applies(), 0); assert.notEqual(h.journal(), null, 'the join stays journalled');
  h.release(found(real)); // the relay now lists this account as a member
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 1, 'the held offer survived the 403');
});

test('MSGR-11.273 control: an overflowing FORGED offer (key does not open the state) never applies and is dropped after an approved verification', async () => {
  const h = harness(), real = randomBytes(32);
  h.release(forbidden);
  await h.joins.join(link);
  await offerAll(h, forgersOf(maxCandidates));
  await within(h.joins.settled(), 2000, 'settled');
  await within(h.joins.keyOffered(admin, offer(randomBytes(32))), 2000, 'a forged offer past the full slots');
  h.release(found(real));
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 0, 'nothing forged applies');
  assert.notEqual(h.journal(), null, 'the join stays journalled for the real key');
  assert.deepEqual(h.journal().pending[0].candidates, [], 'every forged candidate was pruned');
  const gets = h.gets.length;
  await within(h.joins.resume(), 2000, 'resume again'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.gets.length, gets, 'the forged held offer was dropped: nothing left to verify');
});

test('MSGR-11.273 control: past the per-group overflow bound a new sender is still dropped unrecorded (no eviction of a held offer)', async () => {
  const h = harness(), real = randomBytes(32), bound = maxCandidates + (joinsModule.maxJoinOnlySenders ?? 8);
  h.release(forbidden);
  await h.joins.join(link);
  await offerAll(h, forgersOf(bound));
  assert.equal(await within(h.joins.keyOffered(admin, offer(real)), 2000, 'the real key from the bound + 1st distinct sender'), null);
  await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 0);
  h.release(found(real)); h.clock.now += verifyBackoffMs;
  await within(h.joins.resume(), 2000, 'resume'); await within(h.joins.settled(), 2000, 'settled');
  assert.equal(h.applies(), 0, 'the dropped offer is not recoverable: a named residual');
});
