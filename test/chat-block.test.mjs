// MSGR-15.7-DESKTOP AC1 / AC2 (main process): Block / Unblock follow the MSGR-5.7-IOS contract of record: the server's block
// list FIRST (PUT / DELETE /v1/accounts/blocks/<aci>, transcribed MSGR-2.5 routes), and only after its 204 the local block and
// ONE published blockSync to this account's own devices (the phone decrypts it); a refused (409), failing or unconfigured
// server changes and sends nothing; a pending request is blocked without acknowledging it; Unblock is explicit, beats the block
// by last-writer-wins and resurrects nothing; duplicates, echoes, replays and older documents converge once. Everything runs
// the PRODUCTION path: dispatcher -> chat-block-boundary.ts -> chat-block.ts -> chat-block-ports.ts / account-sync.ts emit
// over the real store and the real outbox / delivery session (fixtures/block/state.mjs over fixtures/account-sync/harness.mjs:
// real libsignal phone; fakes only at the network edge and the clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView, readAccountState } from '../dist/main/account-sync-reducers.js';
import { attachmentRecordId } from '../dist/main/attachments.js';
import { historyRecordId, indexRecordId, indexShards, manifestRecordId } from '../dist/main/search.js';
import { blockDoc, blockFixture, dora, markers, refs, requestsSnapshot, seedRequest } from './fixtures/block/state.mjs';

const refused = /capability refused/;
const own = (f) => f.h.ctx.aci;
const traffic = (f, from) => f.h.requests.slice(from);
const edge = (f, from) => traffic(f, from).map((r) => [r.method, r.path]);
const accountEntries = (f) => f.h.mailbox.outbox().filter((e) => e.id.startsWith('account-sync-'));
const aliceOf = (f) => f.h.chats.members().find((m) => m.row.ref === refs.alice).aci;
/** Every sealed history record and index shard the store holds for search, as text (the at-rest view of the history). */
const historyText = (f) => {
  const store = f.h.store(), manifest = store.get('inbox', manifestRecordId)?.conversations ?? [], out = [];
  manifest.forEach((c, n) => { for (let s = 0; s < c.segments; s++) out.push(JSON.stringify(store.get('inbox', historyRecordId(n, s)) ?? null)); });
  for (let shard = 0; shard < indexShards; shard++) out.push(JSON.stringify(store.get('inbox', indexRecordId(shard)) ?? null));
  return out.join('\n');
};

test('AC1 Block of an accepted chat: the server block list first, then ONE own-device blockSync the phone decrypts; applied here, nothing to the peer', async () => {
  const f = await blockFixture();
  try {
    const alice = aliceOf(f), net = f.h.requests.length, entries = accountEntries(f).length;
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.alice }), { schemaVersion: 1, known: true, blocked: false });
    assert.deepEqual(await f.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: true, state: 'done' });
    await f.settled();
    assert.deepEqual(edge(f, net), [['PUT', `/v1/accounts/blocks/${alice}`], ['PUT', `/v1/messages/${own(f)}`]], 'the server block first, then one own-aci send');
    assert.deepEqual(f.server.calls, [['PUT', alice]]);
    assert.equal(traffic(f, net).some((r) => r.path === `/v1/messages/${alice}` || r.path.startsWith(`/v1/keys/${alice}`)), false, 'nothing addressed to the peer');
    assert.equal(accountEntries(f).length - entries, 1, 'exactly one account-state outbox entry');
    assert.deepEqual(await f.phoneGets(), [blockDoc(f.h.clock.now, alice)], 'the phone decrypts exactly the published blockSync');
    assert.deepEqual(f.key(alice), [f.h.clock.now, '1'], 'applied locally through the production reducer');
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.alice }), { schemaVersion: 1, known: true, blocked: true });
    assert.ok((await f.rows()).includes(refs.alice), 'a blocked chat stays listed (so it can be unblocked)');
  } finally { await f.cleanup(); }
});

test('AC1 Block of a PENDING request never acknowledges it: no accept, nothing to the requester, it leaves both lists', async () => {
  const f = await blockFixture();
  try {
    const net = f.h.requests.length;
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.dora }), { schemaVersion: 1, known: true, blocked: false }, 'a listed request is known');
    assert.deepEqual(await f.call('chats.block', { ref: refs.dora }), { schemaVersion: 1, done: true, state: 'done' });
    await f.settled();
    assert.deepEqual(edge(f, net), [['PUT', `/v1/accounts/blocks/${dora}`], ['PUT', `/v1/messages/${own(f)}`]], 'only the server block and the own-device sync');
    assert.equal(traffic(f, net).some((r) => r.path === `/v1/messages/${dora}`), false, 'nothing addressed to the requester');
    assert.deepEqual(await f.phoneGets(), [blockDoc(f.h.clock.now, dora)]);
    assert.equal(accountView(f.h.store()).accepts.includes(dora), false, 'no accept: key');
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.cara, refs.club], 'it left the requests list');
    assert.equal((await f.rows()).includes(refs.dora), false, 'and never became a chat row');
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.dora }), { schemaVersion: 1, known: false, blocked: false }, 'listed nowhere now (named gap: no Unblock here)');
  } finally { await f.cleanup(); }
});

test('AC1 failures change and send nothing: a 409 limit, a failing server and an unconfigured build each leave the state and the outbox untouched', async () => {
  const f = await blockFixture();
  try {
    const alice = aliceOf(f), puts = f.h.accountPuts(), entries = accountEntries(f).length;
    f.server.mode = 'limit';
    assert.deepEqual(await f.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: false, state: 'limit' });
    f.server.mode = 'down';
    assert.deepEqual(await f.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: false, state: 'offline' });
    await f.settled('refused by the server');
    assert.deepEqual([f.h.accountPuts() - puts, accountEntries(f).length - entries], [0, 0], 'nothing applied, nothing queued');
    assert.equal(f.key(alice), undefined, 'no block:<aci> key');
    assert.deepEqual(await f.phoneGets(), [], 'the phone gets nothing');
    assert.deepEqual(f.server.calls, [['PUT', alice], ['PUT', alice]]);
  } finally { await f.cleanup(); }
  const g = await blockFixture({ client: null });
  try {
    const net = g.h.requests.length;
    assert.deepEqual(await g.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: false, state: 'offline' }, 'no server configured: offline');
    await g.settled('unconfigured');
    assert.deepEqual(traffic(g, net), [], 'no request at all');
  } finally { await g.cleanup(); }
});

test('AC1 duplicate and racing Blocks converge once: one server request, one blockSync; the second is unchanged', async () => {
  const f = await blockFixture();
  try {
    const entries = accountEntries(f).length;
    const raced = await Promise.all([f.call('chats.block', { ref: refs.alice }), f.call('chats.block', { ref: refs.alice })]);
    assert.deepEqual(raced.map((r) => r.state).sort(), ['done', 'unchanged'], 'serialized: the second finds it blocked');
    assert.deepEqual(await f.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: true, state: 'unchanged' });
    await f.settled('raced');
    assert.equal(f.server.calls.length, 1, 'one server request');
    assert.equal(accountEntries(f).length - entries, 1, 'one outbox entry');
    assert.equal((await f.phoneGets()).length, 1, 'the phone decrypts one blockSync');
  } finally { await f.cleanup(); }
});

test('AC2 Unblock: DELETE first, then ONE blockSync blocked:false that beats the block by last-writer-wins, even on the same clock', async () => {
  const f = await blockFixture();
  try {
    const alice = aliceOf(f), at = f.h.clock.now;
    await f.call('chats.block', { ref: refs.alice }); await f.settled('blocked');
    await f.phoneGets();
    const net = f.h.requests.length;
    assert.deepEqual(await f.call('chats.unblock', { ref: refs.alice }), { schemaVersion: 1, done: true, state: 'done' });
    await f.settled('unblocked');
    assert.deepEqual(edge(f, net), [['DELETE', `/v1/accounts/blocks/${alice}`], ['PUT', `/v1/messages/${own(f)}`]]);
    assert.deepEqual(await f.phoneGets(), [blockDoc(at + 1, alice, false)], 'stamped stored + 1 (the clock did not move): it supersedes the block');
    assert.deepEqual(f.key(alice), [at + 1, '0']);
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.alice }), { schemaVersion: 1, known: true, blocked: false });
    assert.equal(f.server.blocked.has(alice), false, 'the server list holds no block');
    assert.deepEqual(await f.call('chats.unblock', { ref: refs.alice }), { schemaVersion: 1, done: true, state: 'unchanged' }, 'a second Unblock does nothing');
  } finally { await f.cleanup(); }
});

test('AC2 Unblock is explicit only: the phone\'s acceptSync, an incoming snapshot and an Accept never write block:<aci> 0', async () => {
  const f = await blockFixture();
  try {
    await f.call('chats.block', { ref: refs.dora }); await f.settled('blocked');
    const before = JSON.stringify(f.key(dora));
    await f.h.phoneSends([{ v: 1, kind: 'acceptSync', timestamp: f.h.clock.now + 5, peerAci: dora }]);
    await f.snapshot(requestsSnapshot());
    assert.deepEqual(await f.call('chats.accept', { ref: refs.dora }), { schemaVersion: 1, done: false }, 'a blocked request cannot be accepted here');
    await f.settled('after the would-be unblockers');
    assert.equal(JSON.stringify(f.key(dora)), before, 'the block key is byte-identical');
    assert.equal(f.server.calls.filter(([m]) => m === 'DELETE').length, 0, 'no DELETE ever sent');
  } finally { await f.cleanup(); }
});

test('AC2 R2 (named regression): unblocking a REPORTED peer relists the request with NO purged content (at-rest scan red on a canary first)', async () => {
  const f = await blockFixture();
  try {
    const { ref } = await seedRequest(f);
    const before = historyText(f);
    for (const m of [markers[0], markers[1]]) assert.ok(before.includes(m), `canary: the at-rest scan sees ${m} before the Report`);
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: true });
    await f.settled('reported');
    const [doc] = await f.phoneGets();
    const reports = JSON.stringify(f.reports());
    // Desktop has no Unblock surface for a blocked request (named gap): the phone unblocks it, newer, through the production reducer.
    await f.h.phoneSends([blockDoc(doc.timestamp + 10, dora, false)]);
    await f.settled('unblocked by the phone');
    assert.ok((await f.list()).some((r) => r.ref === refs.dora), 'the request row is listed again');
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.dora }), { schemaVersion: 1, known: true, blocked: false });
    const after = historyText(f);
    for (const m of markers) assert.equal(after.includes(m), false, `${m} never comes back`);
    assert.equal(f.h.store().get('inbox', attachmentRecordId(ref)), null, 'the attachment pointer (its only key) stays a tombstone');
    assert.equal(f.h.mailbox.drafts().some((d) => d.conversationId === 'conv-dora'), false, 'no draft comes back');
    assert.equal(JSON.stringify(f.reports()), reports, 'the report record is unchanged');
    assert.equal(f.h.chats.activity('conv-dora')?.unreadCount ?? 0, 0, 'no unread comes back');
  } finally { await f.cleanup(); }
});

test('AC2 no duplicated system events: Block / Unblock write no history row, and echoed / replayed / older blockSyncs of both polarities change nothing', async () => {
  const f = await blockFixture();
  try {
    const alice = aliceOf(f), history = historyText(f);
    await f.call('chats.block', { ref: refs.alice }); await f.settled('blocked');
    const [blocked] = await f.phoneGets();
    await f.call('chats.unblock', { ref: refs.alice }); await f.settled('unblocked');
    const [unblocked] = await f.phoneGets();
    assert.equal(historyText(f), history, 'no history or system row written by either');
    const state = JSON.stringify(readAccountState(f.h.store())), puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged, sends = f.h.sends().length;
    await f.h.phoneSends([blocked, unblocked, blocked, blockDoc(unblocked.timestamp - 1, alice, true), blockDoc(unblocked.timestamp - 2, alice, false)]);
    await f.settled('replayed');
    assert.equal(f.h.accountPuts(), puts, 'nothing applied');
    assert.equal(f.h.account.stats().unchanged - unchanged, 5, 'all five counted as no-ops');
    assert.equal(JSON.stringify(readAccountState(f.h.store())), state, 'account state byte-identical');
    assert.equal(historyText(f), history, 'history and index byte-identical');
    assert.equal(f.h.sends().length, sends, 'never echoed');
    const h2 = await f.h.relaunch();
    assert.deepEqual(readAccountState(h2.store()).versions[`block:${alice}`], [unblocked.timestamp, '0'], 'the same converged state after a relaunch');
    await h2.cleanup();
  } catch (error) { await f.cleanup(); throw error; }
});

test('refusals: a malformed ref or a group refuses whole; unlinked or unlisted does nothing; an off-schema account state refuses before any request', async () => {
  const f = await blockFixture();
  try {
    const net = f.h.requests.length;
    for (const channel of ['chats.blockStatus', 'chats.block', 'chats.unblock']) {
      for (const ref of ['', 'conv-dora', dora, refs.dora.toUpperCase(), `${refs.dora}0`]) await assert.rejects(f.call(channel, { ref }), refused, `${channel} ${ref}`);
    }
    await assert.rejects(f.call('chats.block', { ref: refs.club }), refused, 'a group request cannot be blocked here');
    assert.deepEqual(await f.call('chats.blockStatus', { ref: refs.club }), { schemaVersion: 1, known: false, blocked: false });
    assert.deepEqual(await f.call('chats.block', { ref: 'f'.repeat(32) }), { schemaVersion: 1, done: false, state: 'unavailable' });
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.block', { ref: refs.alice }), { schemaVersion: 1, done: false, state: 'unavailable' });
    f.link.linked = true;
    const bad = { format: 'msgr-account-state/9', versions: {} };
    await f.h.store().put('profile', 'account-state', bad);
    await assert.rejects(f.call('chats.block', { ref: refs.alice }), refused, 'an off-schema account state fails closed');
    await f.settled('refusals');
    assert.deepEqual(traffic(f, net), [], 'no request reached the server');
    assert.deepEqual(f.h.store().get('profile', 'account-state'), bad, 'never overwritten');
  } finally { await f.cleanup(); }
});

test('no identifier crosses: every block answer carries no aci, conversation id or time', async () => {
  const f = await blockFixture();
  try {
    await f.call('chats.blockStatus', { ref: refs.alice }); await f.call('chats.block', { ref: refs.alice }); await f.call('chats.block', { ref: refs.dora });
    await f.call('chats.unblock', { ref: refs.alice }); await f.settled();
    const text = f.responses.join('\n');
    for (const secret of [aliceOf(f), dora, 'conv-alice', 'conv-dora', String(f.h.clock.now)]) assert.equal(text.includes(secret), false, secret);
  } finally { await f.cleanup(); }
});
