// MSGR-15.8-DESKTOP AC1/AC2 (main process): Report on a direct message request follows the MSGR-5.7-IOS contract of record:
// no server route, the sender blocked through ONE published blockSync to this account's own devices (the phone decrypts it),
// the report recorded {aci, reportedAt} on this computer only, this computer's copy of the request's messages purged with
// nothing uploaded (the network edge captured: one own-aci PUT and nothing else), a duplicate / racing / replayed / restarted
// Report converging once, a retry after a failure part-way finishing once, and whole-call refusals. Everything runs the
// PRODUCTION path: dispatcher -> chat-report-boundary.ts -> chat-report.ts -> account-sync.ts emit / search.ts / chats.ts /
// outbox.ts over the real store and the real outbox/delivery session (fixtures/report/state.mjs over
// fixtures/account-sync/harness.mjs: real libsignal phone; fakes only at the network edge and the clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView, readAccountState } from '../dist/main/account-sync-reducers.js';
import { attachmentRecordId } from '../dist/main/attachments.js';
import { readThumb, thumbRecordId } from '../dist/main/attachment-thumbs.js';
import { historyRecordId, indexRecordId, indexShards, manifestRecordId, messageRef } from '../dist/main/search.js';
import { blockDoc, composeReport, dora, markers, refs, reportFixture, requestsSnapshot, seedRequest } from './fixtures/report/state.mjs';

const refused = /capability refused/;
const own = (f) => f.h.ctx.aci;
/** What crossed the network edge since `from`: every request (method, path, body). */
const traffic = (f, from) => f.h.requests.slice(from);
/** Account-state outbox entries (the only kind Report may add). */
const accountEntries = (f) => f.h.mailbox.outbox().filter((e) => e.id.startsWith('account-sync-'));
/** Every sealed history record and index shard the store holds for search, as text (the at-rest view of the history). */
const historyText = (f) => {
  const store = f.h.store(), manifest = store.get('inbox', manifestRecordId)?.conversations ?? [], out = [];
  manifest.forEach((c, n) => { for (let s = 0; s < c.segments; s++) out.push(JSON.stringify(store.get('inbox', historyRecordId(n, s)) ?? null)); });
  for (let shard = 0; shard < indexShards; shard++) out.push(JSON.stringify(store.get('inbox', indexRecordId(shard)) ?? null));
  return out.join('\n');
};

test('AC1 Confirm creates ONE report through the existing contract: one own-device blockSync the phone decrypts, the report kept on this computer', async () => {
  const f = await reportFixture();
  try {
    const net = f.h.requests.length, entries = accountEntries(f).length;
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual(traffic(f, net).map((r) => [r.method, r.path]), [['PUT', `/v1/messages/${own(f)}`]], 'exactly one own-aci send; nothing to or about the requester');
    assert.equal(JSON.stringify(traffic(f, net)).includes(dora), false, 'the requester\'s aci never crosses the relay in the clear');
    assert.equal(accountEntries(f).length - entries, 1, 'exactly one account-state outbox entry');
    const docs = await f.phoneGets();
    assert.deepEqual(docs, [blockDoc(f.h.clock.now, dora)], 'the phone decrypts exactly the published blockSync shape, nothing else');
    assert.deepEqual(f.reports(), { format: 'msgr-reports/1', reports: [{ aci: dora, reportedAt: f.h.clock.now }] }, 'the {aci, reportedAt} record, local');
    assert.deepEqual(readAccountState(f.h.store()).versions[`block:${dora}`], [f.h.clock.now, '1'], 'applied locally through the production reducer');
    assert.equal(accountView(f.h.store()).accepts.includes(dora), false, 'Report never accepts');
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.cara, refs.club], 'it left the requests list');
    assert.equal((await f.rows()).includes(refs.dora), false, 'and never became a chat row');
    assert.equal((await f.call('chats.status')).requests, 2);
  } finally { await f.cleanup(); }
});

test('AC1 never silently uploads extra history: the richest request history is purged here and none of it reaches the network edge', async () => {
  const f = await reportFixture();
  try {
    const { ids, ref, at } = await seedRequest(f);
    const refsOf = ids.map((id) => messageRef('conv-dora', id));
    const before = historyText(f);
    for (const m of [markers[0], markers[1]]) assert.ok(before.includes(m), `canary: the at-rest scan sees ${m} before`);
    const net = f.h.requests.length;
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: true });
    await f.settled();
    // Purged on this computer: history slots, index postings, attachment pointer, thumbnail, draft and unread.
    const after = historyText(f);
    for (const m of [markers[0], markers[1]]) assert.equal(after.includes(m), false, `${m} gone from the sealed history`);
    const segments = JSON.parse(`[${after.split('\n').join(',')}]`).filter((r) => r?.conversationId === 'conv-dora');
    assert.ok(segments.length > 0 && segments.every((s) => s.messages.length === 2 && s.messages.every((m) => !('text' in m))), 'every slot of the request\'s history is a tombstone');
    assert.equal(f.h.store().get('inbox', attachmentRecordId(ref)), null, 'the attachment pointer (its only key) is tombstoned');
    assert.equal(readThumb(f.h.store(), ref), null); assert.equal(f.h.store().get('inbox', thumbRecordId(ref)), null, 'the protected thumbnail is gone');
    assert.equal(f.h.mailbox.drafts().some((d) => d.conversationId === 'conv-dora'), false, 'its draft is gone');
    assert.deepEqual(f.h.chats.activity('conv-dora'), { at: at + 1, unreadCount: 0, mentioned: false }, 'unread zeroed');
    // The network edge: ONE own-aci PUT; no upload route, no attachment store, no message to the requester.
    const captured = traffic(f, net);
    assert.deepEqual(captured.map((r) => [r.method, r.path]), [['PUT', `/v1/messages/${own(f)}`]], 'the only request');
    const edge = captured.map((r) => `${r.path} ${r.body ?? ''}`).join('\n');
    for (const m of [...markers, dora, 'conv-dora', ...refsOf]) assert.equal(edge.includes(m), false, `${m.slice(0, 12)} never at the edge`);
    const docs = await f.phoneGets(), decrypted = JSON.stringify(docs);
    assert.deepEqual(docs, [blockDoc(f.h.clock.now, dora)]);
    for (const m of markers) assert.equal(decrypted.includes(m), false, 'nothing of the history inside the sealed document either');
    assert.equal(f.h.store().get('profile', 'linked-state').conversations.some((c) => c.id === 'conv-dora' && c.blocked === true), true, 'the synced row is blocked (shape unchanged)');
  } finally { await f.cleanup(); }
});

test('MSGR-11.111 a message arriving between the purge and the block landing does not survive the Report', async () => {
  const canary = 'quartz-report-in-between-body';
  let arrived = false;
  // The arrival lands at the emit port: after purge() returned, before account-sync.ts applies block:<aci> (until then the
  // request is still pending, so inbound authorization admits the sender and records its text).
  const f = await reportFixture({ beforeEmit: async (h) => {
    const at = h.clock.now - 1000;
    await h.search.recordMessageHistory([{ conversationId: 'conv-dora', id: `${dora}:${at}`, at, outgoing: false, text: canary, expiresAt: null }]);
    await h.chats.recordConversationActivity('conv-dora', { at, unreadCount: 1, mentioned: false });
    arrived = historyText({ h }).includes(canary);
  } });
  try {
    await seedRequest(f);
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.equal(arrived, true, 'canary: the in-between message was in the sealed history while the block was still landing');
    const after = historyText(f);
    for (const m of [markers[0], markers[1], canary]) assert.equal(after.includes(m), false, `${m} gone from the sealed history and index`);
    assert.equal(f.h.chats.activity('conv-dora').unreadCount, 0, 'its unread count is not left behind');
    assert.deepEqual(await f.phoneGets(), [blockDoc(f.h.clock.now, dora)], 'still exactly one blockSync');
    assert.equal(f.reports().reports.length, 1, 'one report record');
  } finally { await f.cleanup(); }
});

test('AC2 duplicate retry is safe: a second Report and two racing Reports send ONE blockSync and record ONE report', async () => {
  const f = await reportFixture();
  try {
    const net = f.h.requests.length, entries = accountEntries(f).length;
    const raced = await Promise.all([f.call('chats.report', { ref: refs.dora }), f.call('chats.report', { ref: refs.dora })]);
    assert.deepEqual(raced.map((r) => r.done).sort(), [false, true], 'serialized: the second finds no request');
    await f.settled('raced');
    const puts = f.h.accountPuts();
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: false }, 'a later retry: no longer a request');
    await f.settled('retried');
    assert.equal(f.h.accountPuts(), puts, 'the retry applied nothing');
    assert.equal(accountEntries(f).length - entries, 1, 'exactly one outbox entry across all three');
    assert.equal(traffic(f, net).length, 1, 'exactly one request at the edge');
    assert.equal((await f.phoneGets()).length, 1, 'the phone decrypts one blockSync');
    assert.equal(f.reports().reports.length, 1, 'one report record');
  } finally { await f.cleanup(); }
});

test('AC2 retry after a failure part-way (an injected store-write failure in the purge): nothing was sent, the retry finishes once', async () => {
  const f = await reportFixture({ faults: { deleteConversation: 1 } });
  try {
    await seedRequest(f);
    const net = f.h.requests.length, puts = f.h.accountPuts();
    await assert.rejects(f.call('chats.report', { ref: refs.dora }), refused, 'the failure refuses the call');
    await f.settled('failed part-way');
    assert.deepEqual([traffic(f, net), f.h.accountPuts() - puts], [[], 0], 'no blockSync applied or sent before the purge finished');
    assert.ok((await f.list()).some((r) => r.ref === refs.dora), 'still a request, so the user can retry');
    const first = f.reports().reports[0].reportedAt;
    f.h.clock.now += 1000;
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: true });
    await f.settled('retried');
    assert.deepEqual(f.reports().reports, [{ aci: dora, reportedAt: first }], 'the report recorded once, its first time kept');
    assert.deepEqual(await f.phoneGets(), [blockDoc(f.h.clock.now, dora)], 'one blockSync');
    assert.equal(historyText(f).includes(markers[0]), false, 'the retry finished the purge');
  } finally { await f.cleanup(); }
});

test('AC2 replay and a stale snapshot converge: an echoed / older blockSync is a no-op and a later phone snapshot still saying unblocked never relists it', async () => {
  const f = await reportFixture();
  try {
    await f.call('chats.report', { ref: refs.dora }); await f.settled();
    const [doc] = await f.phoneGets();
    const puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged, sends = f.h.sends().length;
    await f.h.phoneSends([doc, blockDoc(doc.timestamp - 5, dora, false)]);
    assert.deepEqual([f.h.accountPuts() - puts, f.h.account.stats().unchanged - unchanged], [0, 2], 'the echo and an older unblock change nothing');
    assert.equal(f.h.sends().length, sends, 'never echoed back');
    await f.snapshot(requestsSnapshot());
    assert.equal(f.h.store().get('profile', 'linked-state').conversations.find((c) => c.id === 'conv-dora').blocked, false, 'canary: the newer snapshot did overwrite the synced flag');
    assert.deepEqual((await f.list()).map((r) => r.ref), [refs.cara, refs.club], 'the converged block wins over the stale snapshot');
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: false });
  } finally { await f.cleanup(); }
});

test('AC2 offline and restart: Report applies at once, its one send waits in the encrypted outbox, reaches the phone once after a relaunch', async () => {
  const f = await reportFixture();
  let f2 = null;
  try {
    f.h.disconnect(); f.h.network.down = true;
    const sends = f.h.sends().length;
    assert.equal((await f.call('chats.report', { ref: refs.dora })).done, true, 'applied locally though nothing could be sent');
    await f.settled('offline report');
    assert.equal(f.h.sends().length, sends, 'nothing reached the relay');
    assert.equal(f.h.mailbox.outbox().filter((e) => e.state === 'pending' && e.destinationAci === own(f)).length, 1, 'one own-aci entry waits');
    const h2 = await f.h.relaunch();
    f2 = composeReport(h2);
    await f2.settled('relaunch: the waiting entry flushes on connect');
    assert.deepEqual((await f2.phoneGets()).map((d) => [d.kind, d.peerAci, d.blocked]), [['blockSync', dora, true]], 'sent once');
    assert.deepEqual((await f2.list()).map((r) => r.ref), [refs.cara, refs.club], 'read back from the reopened encrypted store');
    assert.equal(f2.reports().reports.length, 1);
    assert.deepEqual(await f2.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: false });
    await h2.reconnect();
    assert.deepEqual(await f2.phoneGets(), [], 'a further reconnect sends nothing more');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('refusals: a malformed ref or a group request refuses whole; unlinked answers false; an off-schema account state or report record refuses, writes and sends nothing', async () => {
  const f = await reportFixture();
  try {
    const sends = f.h.sends().length, puts = f.h.puts.length;
    for (const ref of ['', 'conv-dora', dora, refs.dora.toUpperCase(), `${refs.dora}0`]) await assert.rejects(f.call('chats.report', { ref }), refused, ref);
    await assert.rejects(f.call('chats.report', { ref: refs.club }), refused, 'a group request cannot be reported here');
    assert.deepEqual(await f.call('chats.report', { ref: 'f'.repeat(32) }), { schemaVersion: 1, done: false }, 'a well-formed ref that is no request');
    assert.deepEqual(await f.call('chats.report', { ref: refs.alice }), { schemaVersion: 1, done: false }, 'an accepted chat is no request');
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.report', { ref: refs.dora }), { schemaVersion: 1, done: false });
    f.link.linked = true;
    assert.equal(f.h.puts.length, puts, 'nothing written so far');
    const badReports = { format: 'msgr-reports/9', reports: [] };
    await f.h.store().put('session', 'reports', badReports);
    await assert.rejects(f.call('chats.report', { ref: refs.dora }), refused, 'an off-schema report record fails closed');
    assert.deepEqual(f.reports(), badReports, 'never overwritten');
    await f.h.store().put('session', 'reports', { format: 'msgr-reports/1', reports: [] });
    const badState = { format: 'msgr-account-state/9', versions: {} };
    await f.h.store().put('profile', 'account-state', badState);
    await assert.rejects(f.call('chats.report', { ref: refs.dora }), refused, 'an off-schema account state fails closed');
    await f.settled('refusals');
    assert.equal(f.h.sends().length, sends, 'nothing sent');
    assert.deepEqual(f.h.store().get('profile', 'account-state'), badState, 'never overwritten');
    assert.deepEqual(f.reports(), { format: 'msgr-reports/1', reports: [] }, 'nothing recorded');
  } finally { await f.cleanup(); }
});

test('no identifier crosses: every chats.report / chats.request answer carries no aci, conversation id or report time', async () => {
  const f = await reportFixture();
  try {
    await f.list(); await f.call('chats.report', { ref: refs.dora }); await f.list(); await f.settled();
    const text = f.responses.join('\n');
    for (const secret of [dora, 'conv-dora', 'conv-cara', String(f.h.clock.now)]) assert.equal(text.includes(secret), false, secret);
  } finally { await f.cleanup(); }
});
