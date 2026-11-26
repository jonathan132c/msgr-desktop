// MSGR-13.6-DESKTOP AC1/AC2: a message request is listed apart from the chats and nothing reaches the requester before an
// explicit Accept; Accept moves it to the chats ONCE, persists (encrypted store, across a restart) and syncs (one sealed
// own-device acceptSync the phone decrypts), and replay, restart, a later snapshot, a concurrent accept elsewhere and an
// offline accept converge with no repeated acceptance event. Everything runs the PRODUCTION path: dispatcher ->
// chat-requests-boundary.ts -> chat-requests.ts -> account-sync.ts emit -> the production reducers over the real store, the
// chat list (chats.ts) and the real outbox/delivery session (fixtures/requests/state.mjs over fixtures/account-sync/harness.mjs:
// real libsignal phone; fakes only at the network edge and the clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView, acceptKey, applyAccountEvent, maxVersions, readAccountState } from '../dist/main/account-sync-reducers.js';
import { decodeAccountDocument, encodeAccountDocument, refusalOf } from '../dist/main/account-sync-codec.js';
import { readApplied } from '../dist/main/sync.js';
import { acceptDoc, cara, composeRequests, dora, refs, requestsFixture, requestsSnapshot } from './fixtures/requests/state.mjs';
import { reportService } from './fixtures/report/state.mjs';

const refused = /capability refused/;
const conversation = (f, id) => readApplied(f.h.store()).conversations.find((c) => c.id === id);
/** What crossed the network edge since `from`: every request (method, path, body). */
const traffic = (f, from) => f.h.requests.slice(from);

test('AC1: an unknown sender\'s conversation is listed in requests, never among the chats, and its contact is not offered', async () => {
  const f = await requestsFixture();
  try {
    const listed = await f.list();
    // MSGR-15.18-DESKTOP: an untitled request is named by THE fallback (its synced username), never "Unknown" while a value exists.
    assert.deepEqual(listed.map((r) => [r.ref, r.title, r.kind, r.acceptable]), [[refs.cara, 'cara.07', 'direct', true], [refs.club, 'Hiking crew', 'group', false],
      [refs.dora, 'Dora Quinn', 'direct', true]], 'pending and unblocked, newest first (no activity yet: by id); a group request is listed, not acceptable');
    const rows = await f.rows();
    for (const ref of [refs.cara, refs.club, refs.dora]) assert.equal(rows.includes(ref), false, 'a request is never a chat row');
    assert.ok(rows.includes(refs.alice), 'canary: the accepted chats are listed');
    assert.equal((await f.call('chats.status')).requests, 3, 'the summary count is the requests list');
    assert.equal(f.h.chats.contacts().some((c) => c.name === 'cara.07'), false, 'New message does not offer a requester');
  } finally { await f.cleanup(); }
});

test('AC1: listing, reading and polling requests sends nothing and writes nothing; no receipt, typing or acceptance leaves before Accept', async () => {
  const f = await requestsFixture();
  try {
    await f.settled('fixture settled');
    const net = f.h.requests.length, puts = f.h.puts.length, outbox = f.h.mailbox.outbox().length;
    for (let i = 0; i < 3; i++) { await f.list(); await f.rows(); await f.call('chats.request', { index: 99 }); }
    await f.settled('reads settled');
    assert.deepEqual([traffic(f, net), f.h.puts.length - puts, f.h.mailbox.outbox().length - outbox], [[], 0, 0],
      'no network request, no store write and no outbox entry: nothing can carry a read receipt, a typing signal or acceptance metadata');
    assert.deepEqual(await f.phoneGets(), [], 'the account\'s other devices got nothing either');
    // The only path that can address anything is Accept, and it addresses this account only (never the requester).
    assert.equal((await f.call('chats.accept', { ref: refs.cara })).done, true);
    await f.settled();
    const after = traffic(f, net);
    assert.deepEqual(after.map((r) => [r.method, r.path]), [['PUT', `/v1/messages/${f.h.ctx.aci}`]], 'exactly one own-aci send');
    assert.equal(JSON.stringify(after).includes(cara), false, 'the requester\'s aci never crosses the relay in the clear');
    const docs = await f.phoneGets();
    assert.deepEqual(docs, [acceptDoc(docs[0].timestamp, cara)], 'the phone decrypts exactly one acceptSync and nothing else (no readSync, no privacySync)');
    assert.equal(docs[0].timestamp, f.h.clock.now);
  } finally { await f.cleanup(); }
});

test('AC2: Accept moves the request to the chats once: it leaves requests, joins the rows and the picker; a second Accept does nothing', async () => {
  const f = await requestsFixture();
  try {
    const before = await f.call('chats.status');
    assert.deepEqual(await f.call('chats.accept', { ref: refs.cara }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.club, refs.dora]);
    assert.ok((await f.rows()).includes(refs.cara), 'the same row ref is now a chat row');
    const status = await f.call('chats.status');
    assert.deepEqual([status.requests, status.rows], [2, before.rows + 1]);
    assert.notEqual(status.revision, before.revision, 'the chat list revision moves, so the renderer repaints');
    assert.equal(conversation(f, 'conv-cara').requestState, 'accepted', 'the synced row is updated in place (shape unchanged)');
    assert.deepEqual(accountView(f.h.store()).accepts, [cara]);
    assert.ok(f.h.chats.contacts().some((c) => c.name === 'cara.07'), 'New message now offers the accepted contact');
    const sends = f.h.sends().length, puts = f.h.accountPuts(), applied = f.h.account.stats().extensions.acceptSync;
    assert.deepEqual(await f.call('chats.accept', { ref: refs.cara }), { schemaVersion: 1, done: false }, 'no longer a request');
    await f.settled('second accept');
    assert.deepEqual([f.h.sends().length, f.h.accountPuts(), f.h.account.stats().extensions.acceptSync], [sends, puts, applied], 'no second acceptance event');
    assert.deepEqual(await f.phoneGets(), [acceptDoc(readAccountState(f.h.store()).versions[acceptKey(cara)][0], cara)], 'the phone got the one acceptance');
  } finally { await f.cleanup(); }
});

test('AC2 persists: after a restart (store closed and reopened) the chat stays a chat, and nothing is sent again', async () => {
  const f = await requestsFixture();
  let f2 = null;
  try {
    await f.call('chats.accept', { ref: refs.cara }); await f.settled();
    assert.equal((await f.phoneGets()).length, 1);
    const h2 = await f.h.relaunch();
    f2 = composeRequests(h2);
    await f2.settled('relaunch settled');
    assert.ok((await f2.rows()).includes(refs.cara), 'read back from the reopened encrypted store');
    assert.deepEqual((await f2.list()).map((r) => r.ref), [refs.club, refs.dora]);
    assert.deepEqual([h2.sends().length, (await f2.phoneGets()).length], [0, 0], 'a restart re-sends no acceptance');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('AC2 replay and concurrency: the same acceptSync replayed under new guids, an older and a newer one from another device all converge once', async () => {
  const f = await requestsFixture();
  try {
    await f.call('chats.accept', { ref: refs.cara }); await f.settled();
    const [doc] = await f.phoneGets();
    const puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged, sends = f.h.sends().length;
    await f.h.phoneSends([doc, doc, acceptDoc(doc.timestamp - 5, cara), acceptDoc(doc.timestamp + 5, cara)]);
    assert.deepEqual([f.h.accountPuts(), f.h.account.stats().unchanged - unchanged, f.h.account.stats().extensions.acceptSync], [puts, 4, 1],
      'four no-ops; the acceptance applied exactly once');
    assert.equal(readAccountState(f.h.store()).versions[acceptKey(cara)][0], doc.timestamp, 'the first acceptance stands');
    assert.equal(f.h.sends().length, sends, 'an applied or ignored synced change is never echoed');
  } finally { await f.cleanup(); }
});

test('AC2 synced decision: an acceptance made on another own device moves the request here, with no echo', async () => {
  const f = await requestsFixture();
  try {
    const sends = f.h.sends().length;
    await f.h.phoneSends([acceptDoc(f.h.clock.now - 1000, dora)]);
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.cara, refs.club]);
    assert.ok((await f.rows()).includes(refs.dora));
    assert.equal(f.h.sends().length, sends, 'applied, never echoed');
    assert.deepEqual(await f.call('chats.accept', { ref: refs.dora }), { schemaVersion: 1, done: false }, 'already accepted elsewhere: nothing to send');
  } finally { await f.cleanup(); }
});

test('AC2 restart/replay: a later phone snapshot that still says pending never brings an accepted chat back to requests', async () => {
  const f = await requestsFixture();
  try {
    await f.call('chats.accept', { ref: refs.cara }); await f.settled();
    await f.snapshot(requestsSnapshot({ 'conv-cara': { requestState: 'pending' } }));
    assert.equal(conversation(f, 'conv-cara').requestState, 'pending', 'canary: the newer snapshot did overwrite the synced row');
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.club, refs.dora]);
    assert.ok((await f.rows()).includes(refs.cara), 'the converged acceptance wins over the phone\'s stale request state');
  } finally { await f.cleanup(); }
});

test('AC2 offline: Accept applies at once, its one send waits in the encrypted outbox and reaches the phone once after a restart', async () => {
  const f = await requestsFixture();
  let f2 = null;
  try {
    f.h.disconnect(); f.h.network.down = true;
    const sends = f.h.sends().length;
    assert.equal((await f.call('chats.accept', { ref: refs.cara })).done, true, 'applied locally though nothing could be sent');
    await f.settled('offline accept');
    assert.ok((await f.rows()).includes(refs.cara));
    assert.equal(f.h.sends().length, sends, 'nothing reached the relay');
    assert.equal(f.h.mailbox.outbox().filter((e) => e.state === 'pending' && e.destinationAci === f.h.ctx.aci).length, 1, 'one own-aci entry waits');
    const h2 = await f.h.relaunch();
    f2 = composeRequests(h2);
    await f2.settled('relaunch: the waiting entry flushes on connect');
    assert.deepEqual((await f2.phoneGets()).map((d) => [d.kind, d.peerAci]), [['acceptSync', cara]], 'sent once');
    await h2.reconnect();
    assert.deepEqual(await f2.phoneGets(), [], 'a further reconnect sends nothing more');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('refusals: a malformed ref or a group request refuses whole; unlinked answers false; an off-schema account state refuses and sends nothing', async () => {
  const f = await requestsFixture();
  try {
    const sends = f.h.sends().length, puts = f.h.accountPuts();
    for (const ref of ['', 'conv-cara', cara, refs.cara.toUpperCase(), `${refs.cara}0`]) await assert.rejects(f.call('chats.accept', { ref }), refused, ref);
    await assert.rejects(f.call('chats.accept', { ref: refs.club }), refused, 'a group request cannot be accepted here');
    assert.deepEqual(await f.call('chats.accept', { ref: 'f'.repeat(32) }), { schemaVersion: 1, done: false }, 'a well-formed ref that is no request');
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.accept', { ref: refs.cara }), { schemaVersion: 1, done: false });
    const unlinked = await f.call('chats.requests');
    assert.deepEqual([unlinked.linked, unlinked.count], [false, 0], 'unlinked: no request is offered');
    f.link.linked = true;
    await f.h.store().put('profile', 'account-state', { format: 'msgr-account-state/9', versions: {} });
    await assert.rejects(f.call('chats.accept', { ref: refs.cara }), refused, 'fail closed');
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.cara, refs.club, refs.dora], 'an unreadable account state accepts nobody');
    await f.settled('refusals');
    assert.deepEqual([f.h.sends().length, f.h.accountPuts()], [sends, puts], 'nothing applied or sent');
    assert.deepEqual(f.h.store().get('profile', 'account-state'), { format: 'msgr-account-state/9', versions: {} }, 'never overwritten');
  } finally { await f.cleanup(); }
});

// MSGR-15.8-DESKTOP AC2, a NAMED REGRESSION pin (listed apart): acceptance metadata stays hidden from a REPORTED request sender.
// Report never accepts, and once reported the request cannot be accepted here (it is no longer listed). Red on the base only
// for its report half (there is no Report there); the production chat-report.ts runs over this harness (reportService).
test('MSGR-15.8 AC2 regression: a reported request is never accepted: Accept answers false and emits nothing, no accept: key, never a chat row', async () => {
  const f = await requestsFixture();
  try {
    const report = reportService(f.h);
    assert.equal(await report.report(refs.dora), true);
    await report.settled(); await f.settled('reported');
    assert.deepEqual((await f.phoneGets()).map((d) => d.kind), ['blockSync'], 'the Report sent its block only: no acceptSync');
    const sends = f.h.sends().length, puts = f.h.accountPuts();
    assert.deepEqual(await f.call('chats.accept', { ref: refs.dora }), { schemaVersion: 1, done: false }, 'no longer a request');
    await f.settled('accept after report');
    assert.deepEqual([f.h.sends().length, f.h.accountPuts()], [sends, puts], 'nothing applied or sent');
    assert.equal(readAccountState(f.h.store()).versions[acceptKey(dora)], undefined, 'no accept: key');
    assert.equal(accountView(f.h.store()).accepts.includes(dora), false);
    assert.equal((await f.rows()).includes(refs.dora), false, 'never a chat row');
  } finally { await f.cleanup(); }
});

test('codec: acceptSync is closed (exact fields, lowercase aci, v 1) and round-trips; an extra field or a boolean refuses whole', () => {
  const doc = acceptDoc(1800000900000, cara);
  assert.deepEqual(decodeAccountDocument(encodeAccountDocument(doc)), doc);
  assert.equal(encodeAccountDocument(doc).toString('utf8').replace(/\0+$/, ''), `{"kind":"acceptSync","peerAci":"${cara}","timestamp":1800000900000,"v":1}`);
  const bad = { ...doc, accepted: true }, upper = { ...doc, peerAci: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }, v2 = { ...doc, v: 2 }, missing = { v: 1, kind: 'acceptSync', timestamp: 1 };
  for (const value of [bad, upper, v2, missing, { ...doc, timestamp: -1 }]) assert.equal(decodeAccountDocument(Buffer.from(JSON.stringify(value))), null, JSON.stringify(value));
  assert.equal(refusalOf(Buffer.from(JSON.stringify(bad))), 'malformed', 'a known kind with a bad shape is malformed, not unsupported');
});

test('eviction never drops an acceptance: past maxVersions the oldest MESSAGE keys go, the accept: key stays', async () => {
  const values = new Map(), store = { get: (ns, id) => values.get(`${ns}/${id}`), put: async (ns, id, v) => { values.set(`${ns}/${id}`, structuredClone(v)); } };
  const versions = { [acceptKey(dora)]: [1, '1'] };
  for (let i = 0; i < maxVersions - 1; i++) versions[`reaction:${cara}:${i + 10}`] = [i + 10, 'x'];
  await store.put('profile', 'account-state', { format: 'msgr-account-state/1', versions });
  const ports = { store, ownAci: cara, history: null, activity: null };
  const reaction = { v: 1, kind: 'sentSync', destinationAci: cara, timestamp: 9e12, content: { v: 1, kind: 'reaction', timestamp: 9e12, targetTimestamp: 5, targetAuthorAci: cara, emoji: '\u{1F44D}', remove: false } };
  assert.equal(await applyAccountEvent(ports, reaction), 'applied');
  const kept = readAccountState(store).versions;
  assert.equal(Object.keys(kept).length, maxVersions);
  assert.deepEqual(kept[acceptKey(dora)], [1, '1'], 'the OLDEST key, but account-wide: kept');
  assert.equal(kept[`reaction:${cara}:10`], undefined, 'the oldest message key went instead');
});
