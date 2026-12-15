// MSGR-33.11-DESKTOP review round 2 (thread on screenshot-policy.ts set()): set() must never hold the queue the receive lane waits on.
// The message path's lane (sync.ts exclusive, a plain serial queue) runs every received envelope, and a received screenshotPolicy or a text
// carrying the field awaits screenshot-policy.ts received() / relearn() there. set() itself waits on that same lane (account-sync.ts emit,
// messages.ts pinLane() queue, setGroup's applied-state write). Each test below builds createScreenshotPolicy over a REAL serial lane of the
// same shape, puts an "envelope" task on it that awaits received() / relearn(), interleaves it with set() exactly as the review names, and
// asserts both settle within a bound (a deadlock never settles, so the bound is the failure signal, named). The group case reads the real
// encrypted store of the message fixture (this account is the Book club admin there); its relay client is a fake at the network edge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreenshotPolicy } from '../dist/main/screenshot-policy.js';
import { groupId, messagesFixture } from './fixtures/messages/harness.mjs';

const OWN = '00000000-0000-4000-8000-000000000001', PEER = '00000000-0000-4000-8000-000000000002', T = 1_800_000_000_000;
const directRef = 'a'.repeat(32);
const direct = { id: 'conv-direct', aci: PEER, groupId: null, row: { ref: directRef, kind: 'direct', title: 'Alice' } };

/** A plain serial queue, the shape of sync.ts exclusive(). */
function serialLane() {
  let tail = Promise.resolve();
  return (work) => { const next = tail.then(work); tail = next.catch(() => undefined); return next; };
}
/** Resolves with `promise`, or rejects naming `what` once `ms` passed first (a deadlock never settles). */
async function settlesWithin(promise, what, ms = 2000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`deadlock: ${what} never settled`)), ms); })]); }
  finally { clearTimeout(timer); }
}
function gate() { let open; const p = new Promise((r) => { open = r; }); return { p, open }; }
/** An in-memory screenshot-state.ts stand-in (update applies the change; null = nothing written). */
function memoryState() {
  let s = { format: 'msgr-screenshot/1', peers: {}, groups: {}, lockSent: {}, locks: {} };
  return { read: () => s, update: async (fn) => { const next = fn(s); if (next === null) return false; s = next; return true; } };
}
const lock = { lockedConversation: () => false, bannerFor: () => false, evaluate: async () => undefined };
const policyDoc = (on, timestamp) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });

function directPolicy({ exclusive, emit, queue }) {
  const accountStore = { get: () => undefined };
  const lane = { ready: () => ({ store: accountStore }), stamp: () => T, blocked: () => false, queue };
  return createScreenshotPolicy({ state: memoryState(), lock, store: () => accountStore, context: () => ({ state: 'ready-for-initial-sync', aci: OWN }),
    members: () => [direct], emit, lane: () => lane, client: () => null, exclusive, history: () => null, groups: () => null, now: () => T });
}

test('MSGR-33.11 R2-deadlock: an envelope holding the message lane while set() waits on it for emit settles (set() never holds the receive queue)', async () => {
  const exclusive = serialLane(), envelope = gate(), entered = gate();
  const policy = directPolicy({ exclusive, emit: () => exclusive(async () => 'applied'), queue: () => exclusive(async () => 'queued') });
  // The envelope is on the lane first; set() starts, so emit queues behind it; then the envelope reaches received().
  const received = exclusive(async () => { entered.open(); await envelope.p; return policy.received(PEER, policyDoc(true, T + 1)); });
  await entered.p;
  const set = policy.set(directRef, true);
  await new Promise((r) => setImmediate(r)); // set() is now inside its queue and waiting on the lane for emit
  envelope.open();
  assert.equal(await settlesWithin(received, 'received() on the message lane'), 'applied');
  assert.deepEqual(await settlesWithin(set, 'set() of the 1:1 switch'), { state: 'applied', note: '' });
  await settlesWithin(policy.settled(), 'settled()');
});

test('MSGR-33.11 R2-deadlock: an envelope that reaches the lane between emit and the 1:1 queue settles', async () => {
  const exclusive = serialLane();
  let received = null, policy = null;
  // emit runs on the lane; while it holds it, an envelope queues next, so it runs before set()'s lane.queue.
  const emit = () => exclusive(async () => { received = exclusive(async () => policy.relearn(PEER, T + 2)); return 'applied'; });
  policy = directPolicy({ exclusive, emit, queue: () => exclusive(async () => 'queued') });
  const set = policy.set(directRef, true);
  assert.deepEqual(await settlesWithin(set, 'set() of the 1:1 switch'), { state: 'applied', note: '' });
  assert.ok(received, 'the envelope reached the lane between emit and the queue');
  await settlesWithin(received, 'relearn() on the message lane');
  await settlesWithin(policy.settled(), 'settled()');
});

test('MSGR-33.11 R2-deadlock: two rapid set() calls stay serialized, and the repeat is `unchanged` (the set queue still orders them)', async () => {
  const exclusive = serialLane(), order = [];
  let version = null;
  const accountStore = { get: (_ns, _id) => (version ? { format: 'msgr-account-state/1', versions: { [`shotsreq:${PEER}`]: version } } : undefined) };
  const lane = { ready: () => ({ store: accountStore }), stamp: () => T, blocked: () => false, queue: () => exclusive(async () => { order.push('queue'); return 'queued'; }) };
  const emit = (event) => exclusive(async () => { order.push('emit'); version = [event.timestamp, event.content.blockScreenshotters ? '1' : '0']; return 'applied'; });
  const policy = createScreenshotPolicy({ state: memoryState(), lock, store: () => accountStore, context: () => ({ state: 'ready-for-initial-sync', aci: OWN }),
    members: () => [direct], emit, lane: () => lane, client: () => null, exclusive, history: () => null, groups: () => null, now: () => T });
  const [a, b] = await settlesWithin(Promise.all([policy.set(directRef, true), policy.set(directRef, true)]), 'two set() calls');
  assert.equal(a.state, 'applied'); assert.equal(b.state, 'unchanged', 'the second set() ran after the first finished');
  assert.deepEqual(order, ['emit', 'queue']);
});

test('MSGR-33.11 R2-deadlock: setGroup\'s applied-state write on the lane settles while a relearn() holds the lane', async () => {
  const f = await messagesFixture();
  try {
    const exclusive = serialLane(), envelope = gate(), entered = gate(), patched = gate();
    const member = f.h.chats.members().find((m) => m.row.kind === 'group' && m.groupId === groupId);
    assert.ok(member, 'the Book club is listed');
    const client = { patch: async (_id, body) => { patched.open(); return { state: 'saved', revision: JSON.parse(body).revision + 1 }; }, get: async () => ({ state: 'offline' }) };
    const policy = createScreenshotPolicy({ state: memoryState(), lock, store: () => f.h.store(), context: () => f.h.context(), members: () => f.h.chats.members(),
      emit: async () => 'refused', lane: () => null, client: () => client, exclusive, history: () => null, groups: () => null, now: () => T });
    const relearned = exclusive(async () => { entered.open(); await envelope.p; return policy.relearn(PEER, T + 3); });
    await entered.p;
    const set = policy.set(member.row.ref, true);
    await settlesWithin(patched.p, 'the PATCH');
    await new Promise((r) => setImmediate(r)); // setGroup is now waiting on the lane for its applied-state write
    envelope.open();
    await settlesWithin(relearned, 'relearn() on the message lane');
    assert.deepEqual(await settlesWithin(set, 'set() of the group switch'), { state: 'applied', note: '' });
    await settlesWithin(policy.settled(), 'settled()');
  } finally { await f.cleanup(); }
});

// Repair round 5 (the round-2 fix's race): set() left the policy queue, so a group GET seen through observed() could land between the
// admin's successful PATCH and setGroup's own row and claim the same id (system-shots-group:<groupId>:<revision>) with the generic
// "now required in this group" sentence, and notice()'s idempotency then dropped "You required screenshot blocking". The fake history
// below keeps the first row per id, as search.ts does.
async function groupRace({ answer, getBeforeAnswer }) {
  const f = await messagesFixture();
  try {
    const exclusive = serialLane(), envelope = gate(), entered = gate(), patched = gate(), answerGate = gate(), rows = new Map();
    const member = f.h.chats.members().find((m) => m.row.kind === 'group' && m.groupId === groupId);
    const history = { recordMessageHistory: async (items) => { for (const x of items) if (!rows.has(x.id)) rows.set(x.id, x.notice); } };
    let stored = null;
    const client = { patch: async (_id, body) => { stored = JSON.parse(body).revision; patched.open(); await answerGate.p;
      return answer === 'saved' ? { state: 'saved', revision: stored + 1 } : { state: 'stale', revision: stored + 1 }; }, get: async () => ({ state: 'offline' }) };
    const state = memoryState();
    const policy = createScreenshotPolicy({ state, lock, store: () => f.h.store(), context: () => f.h.context(), members: () => f.h.chats.members(),
      emit: async () => 'refused', lane: () => null, client: () => client, exclusive, history: () => history, groups: () => null, now: () => T });
    // The lane is busy with an envelope, so setGroup's applied-state write waits on it (the window the review named).
    const busy = exclusive(async () => { entered.open(); await envelope.p; });
    await entered.p;
    const set = policy.set(member.row.ref, true);
    await settlesWithin(patched.p, 'the PATCH');
    await settlesWithin(policy.observed(groupId, { revision: stored, blockScreenshotters: false }), 'the baseline fetch');
    const fetched = { revision: stored + 1, blockScreenshotters: true };
    if (getBeforeAnswer) await settlesWithin(policy.observed(groupId, fetched), 'a GET before the PATCH answer');
    answerGate.open();
    await new Promise((r) => setImmediate(r)); // setGroup now waits on the lane
    if (!getBeforeAnswer) await settlesWithin(policy.observed(groupId, fetched), 'a GET while setGroup waits on the lane');
    envelope.open();
    await settlesWithin(busy, 'the envelope');
    const result = await settlesWithin(set, 'set() of the group switch');
    await settlesWithin(policy.settled(), 'settled()');
    return { result, rows: [...rows.values()], groupState: state.read().groups[groupId], stored };
  } finally { await f.cleanup(); }
}

test('MSGR-33.11 R5-race: a group GET landing while setGroup waits on the lane leaves the admin\'s own "You required" row, once', async () => {
  const { result, rows, groupState, stored } = await groupRace({ answer: 'saved', getBeforeAnswer: false });
  assert.deepEqual(result, { state: 'applied', note: '' });
  assert.deepEqual(rows, ['You required screenshot blocking']);
  assert.deepEqual(groupState, { on: true, revision: stored + 1 });
});

test('MSGR-33.11 R5-race: a group GET that sees the new revision before the PATCH answer leaves the admin\'s own row, once', async () => {
  const { result, rows, groupState, stored } = await groupRace({ answer: 'saved', getBeforeAnswer: true });
  assert.deepEqual(result, { state: 'applied', note: '' });
  assert.deepEqual(rows, ['You required screenshot blocking']);
  assert.deepEqual(groupState, { on: true, revision: stored + 1 });
});

test('MSGR-33.11 R5-race control: when the PATCH is not applied (409), a held GET of another admin\'s change still writes the group row', async () => {
  const { result, rows, groupState, stored } = await groupRace({ answer: 'stale', getBeforeAnswer: true });
  assert.equal(result.state, 'stale');
  assert.deepEqual(rows, ['Screenshot blocking is now required in this group']);
  assert.deepEqual(groupState, { on: true, revision: stored + 1 });
});
