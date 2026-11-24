// MSGR-14.2-DESKTOP AC1 + AC2 through the production path: linked desktop + phone + other accounts over real libsignal on
// every end, the real encrypted store, outbox, delivery session, initial/account sync, chat list, search writers, messages.ts,
// receipts.ts and the production dispatcher (fixtures/messages/harness.mjs). Only the network edge and the clock are
// controlled. A peer's receipt is the published content-schema `receipt` document the peer device seals itself; what this
// computer sends a peer is read back by decrypting it on that peer's device. Every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { chatRef } from '../dist/main/chats.js';
import { encodeReceipt, encodeText } from '../dist/main/messages-codec.js';
import { messagesNamespace, messagesRecordId, readMessagesProgress } from '../dist/main/messages-progress.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { reportService } from './fixtures/report/state.mjs';
import { messageFrame, peerDevice, textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club';
const receipt = (type, timestamps) => ({ v: 1, kind: 'receipt', type, timestamps });
/** The receipt documents `device` decrypted from what this computer sent it (texts and anything else left out). */
const receiptsAt = async (f, device) => (await f.reads(device)).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'receipt');
/** After a relaunch (a fresh request log): every receipt `device` decrypts from the 200-answered batches since; call once. */
const receiptsSinceRelaunch = async (g, device) => {
  const docs = [];
  for (const p of g.puts(device.aci).filter((x) => x.status === 200)) for (const m of p.body.messages) {
    if (m.destinationDeviceId === device.deviceId && m.destinationRegistrationId === device.registrationId) docs.push(JSON.parse(await device.open(g.me(), m.content)));
  }
  return docs.filter((d) => d.kind === 'receipt');
};
/** The own-device readSync documents the phone decrypted. */
const phoneReadSyncs = async (f) => (await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => d.kind === 'readSync');
const privacy = (timestamp, readReceipts) => ({ v: 1, kind: 'privacySync', timestamp, readReceipts, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0 });
const stateOf = (f, author, ts) => accountView(f.h.store()).receipts[`${author}:${ts}`];
const open = async (f, title) => f.call('messages.open', { chatRef: await f.ref(title), messageRef: '' });
const unread = async (f, title) => {
  const s = await f.call('chats.status');
  for (let index = 0; index < s.rows; index++) { const row = await f.call('chats.list', { index }); if (row.title === title) return row.unreadCount; }
  throw new Error(`no listed chat ${title}`);
};
/** This computer sends `texts` to Alice; Alice device 1 then reads them (its session to this computer exists). */
async function sendToAlice(f, texts) {
  const stamps = [];
  for (const text of texts) { stamps.push(f.h.clock.now + stamps.length); await f.call('messages.send', { ref: await f.ref(ALICE), text, quoteRef: '' }); }
  await f.settled('sent to Alice');
  await f.reads(f.device(alice, 1)); await f.reads(f.device(alice, 2));
  return stamps;
}

test('AC1 delivered: a peer receipt moves the matching message to delivered ONCE: a redelivered guid and a resent copy change nothing', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), [T] = await sendToAlice(f, ['quartz-lantern-outbound']);
    const before = await open(f, ALICE);
    assert.deepEqual((await f.transcript(ALICE)).map((r) => [r.outgoing, r.state]), [[true, 'sent']], 'no receipt yet: sent');
    const frame = await f.frame(a1, receipt('delivery', [T]));
    await f.deliver([frame, frame]);
    const moved = await open(f, ALICE), puts = f.h.accountPuts();
    assert.equal(stateOf(f, own, T), 'delivery');
    assert.notEqual(moved.revision, before.revision, 'the state change moved the transcript revision');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => [r.outgoing, r.state]), [[true, 'delivered']]);
    // The same receipt re-sent under a new guid (Alice's device sending it again) is decrypted and applied as a no-op.
    await f.deliver([await f.frame(a1, receipt('delivery', [T]))]);
    assert.equal(f.h.accountPuts(), puts, 'no account-state write for a receipt already applied');
    assert.equal((await open(f, ALICE)).revision, moved.revision, 'an unchanged state keeps the revision (no repaint)');
    assert.equal(f.receipts.revision(), 1, 'exactly one state change in total');
  } finally { await f.cleanup(); }
});

test('AC1 read out of order: read before delivered lands once; the late delivered is a forward-only no-op; one read receipt names many', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), [T1, T2] = await sendToAlice(f, ['first words', 'second words']);
    await f.deliver([await f.frame(a1, receipt('read', [T1, T2]))]);
    assert.deepEqual([stateOf(f, own, T1), stateOf(f, own, T2)], ['read', 'read']);
    const revision = (await open(f, ALICE)).revision;
    await f.deliver([await f.frame(a1, receipt('delivery', [T1])), await f.frame(f.device(alice, 2), receipt('delivery', [T2]))]);
    assert.deepEqual([stateOf(f, own, T1), stateOf(f, own, T2)], ['read', 'read'], 'delivery < read: never moved back');
    assert.equal((await open(f, ALICE)).revision, revision);
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.state), ['read', 'read']);
    assert.equal(f.receipts.revision(), 1);
  } finally { await f.cleanup(); }
});

test('AC1 a receipt names only what this account sent THAT peer: never-held, deleted and another chat\'s timestamps record nothing', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), [T1, T2] = await sendToAlice(f, ['kept words', 'deleted words']);
    await f.h.phoneSends([{ v: 1, kind: 'deleteSync', timestamp: f.h.clock.now + 10, targetAuthorAci: own, targetTimestamp: T2 }]);
    const b = f.device(bob);
    await f.pairWith(b);
    // Bob (a known group member) claims Alice's message was read; Alice names a timestamp never sent and the deleted one.
    await f.deliver([await f.frame(b, receipt('read', [T1])), await f.frame(a1, receipt('delivery', [T1 - 5000, T2]))]);
    assert.deepEqual([stateOf(f, own, T1), stateOf(f, own, T2), stateOf(f, own, T1 - 5000)], [undefined, undefined, undefined]);
    assert.equal(f.receipts.revision(), 0);
    await f.deliver([await f.frame(a1, receipt('delivery', [T1]))]);
    assert.equal(stateOf(f, own, T1), 'delivery', 'the real one still applies');
  } finally { await f.cleanup(); }
});

test('AC1 failure taxonomy: a mistyped receipt is malformed, a receipt in a group envelope unsupported: distinct counters, no state', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), [T] = await sendToAlice(f, ['typed words']);
    const before = f.messages.refusals();
    await f.deliver([await f.frame(a1, { v: 1, kind: 'receipt', type: 'delivery', timestamps: String(T) }),
      await f.frame(a1, { v: 1, kind: 'receipt', type: 'seen', timestamps: [T] }), await f.frame(a1, { v: 1, kind: 'receipt', type: 'read', timestamps: [] })]);
    const b = f.device(bob);
    await f.pairWith(b);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    const content = await b.groupSeal(groupId, receipt('read', [T]));
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content, groupId })]);
    const after = f.messages.refusals();
    assert.deepEqual([after.malformed - before.malformed, after.unsupported - before.unsupported], [3, 1]);
    assert.equal(stateOf(f, own, T), undefined);
  } finally { await f.cleanup(); }
});

test('AC1 a received text is acknowledged with ONE delivery receipt per peer, never repeated for a redelivery or a resent copy', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const a1 = f.device(alice, 1), a2 = f.device(alice, 2), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    const first = await f.frame(a1, textDoc(T, 'quartz-lantern-inbound')), second = await f.frame(a1, textDoc(T + 1, 'more inbound'));
    // The first acknowledgement learns Alice's second device (409) before the next one is sealed (the peer fake serves ONE
    // one-time prekey per device, so a second session install from a stale set could not be opened by device 2).
    await f.deliver([first]);
    await f.deliver([second, first]);
    await f.deliver([await f.frame(a1, textDoc(T, 'quartz-lantern-inbound'))]);
    const expected = [receipt('delivery', [T]), receipt('delivery', [T + 1])];
    assert.deepEqual(await receiptsAt(f, a1), expected, 'one per handled text; the duplicate guid and the resent copy add none');
    assert.deepEqual(await receiptsAt(f, a2), expected, 'every device of the peer');
    // Delivery receipts are never preference gated (as iOS): read receipts are off in this snapshot.
    assert.equal(readApplied(f.h.store()).settings.readReceipts, false);
    // A relaunch replays nothing it handled, so nothing is acknowledged twice.
    g = await f.relaunch();
    assert.deepEqual(g.puts(alice), [], 'nothing addressed to the peer again');
  } finally { await g.cleanup(); }
});

test('AC2 with read receipts OFF a read is recorded and synced to the phone, but the peer and the captured relay traffic get no read signal', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), a2 = f.device(alice, 2), T = f.h.clock.now - 60_000;
    assert.equal(readApplied(f.h.store()).settings.readReceipts, false, 'the phone snapshot has read receipts off');
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'read me quietly'))]);
    assert.equal(await unread(f, ALICE), 1);
    await receiptsAt(f, a1); await receiptsAt(f, a2); await f.h.phoneReads();
    const relay = f.h.requests.length;
    assert.deepEqual(await f.call('messages.read', { chatRef: await f.ref(ALICE) }), { schemaVersion: 1, done: true });
    await f.settled('read');
    assert.equal(stateOf(f, alice, T), 'read', 'recorded read locally');
    assert.equal(await unread(f, ALICE), 0);
    assert.deepEqual(await phoneReadSyncs(f), [{ v: 1, kind: 'readSync', timestamp: f.h.clock.now, type: 'read', targetAuthorAci: alice, timestamps: [T] }]);
    const captured = f.h.requests.slice(relay);
    assert.deepEqual(captured.filter((r) => r.path.includes(alice)), [], 'no request to or about the peer: no bundle fetch, no PUT');
    assert.deepEqual([...await receiptsAt(f, a1), ...await receiptsAt(f, a2)], [], 'the peer decrypts nothing');
    assert.deepEqual(captured.filter((r) => r.method === 'PUT').map((r) => r.path), [`/v1/messages/${own}`], 'only the own-device readSync left');
  } finally { await f.cleanup(); }
});

test('AC2 with read receipts ON (signal pin): reading the active chat seals exactly ONE read receipt naming exactly the unread timestamps', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), a2 = f.device(alice, 2), T = f.h.clock.now - 60_000;
    await f.h.phoneSends([privacy(f.h.clock.now - 1, true)]);
    assert.equal(readApplied(f.h.store()).settings.readReceipts, true);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'one'))]);
    await f.deliver([await f.frame(a1, textDoc(T + 5, 'two'))]);
    await receiptsAt(f, a1); await receiptsAt(f, a2);
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('read');
    assert.deepEqual(await receiptsAt(f, a1), [receipt('read', [T, T + 5])]);
    assert.deepEqual(await receiptsAt(f, a2), [receipt('read', [T, T + 5])], 'every device of the peer');
    // Reading again sends nothing: both are read already.
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('read again');
    assert.deepEqual(await receiptsAt(f, a1), []);
    // The relay saw ciphertext only: no receipt plaintext in any byte that left.
    const egress = f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`).join('\n');
    assert.doesNotMatch(egress, /"receipt"|"readSync"|"one"|"two"/);
  } finally { await f.cleanup(); }
});

test('AC2 re-enable converges without leaking protected reads, across a relaunch: only messages read after re-enabling are reported', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'read while off'))]);
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('protected read');
    await receiptsAt(f, a1);
    g = await f.relaunch();
    await g.h.phoneSends([privacy(g.h.clock.now, true)]);
    await g.deliver([await g.frame(a1, textDoc(T + 10, 'read while on'))]);
    await g.call('messages.read', { chatRef: await g.ref(ALICE) });
    await g.settled('read after re-enable');
    assert.deepEqual(await receiptsSinceRelaunch(g, a1), [receipt('delivery', [T + 10]), receipt('read', [T + 10])], 'the protected read is never named');
    assert.deepEqual([stateOf(g, alice, T), stateOf(g, alice, T + 10)], ['read', 'read']);
  } finally { await g.cleanup(); }
});

test('AC2 offline: a read receipt waits in the encrypted outbox and leaves once on the next authenticated reconnect', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.h.phoneSends([privacy(f.h.clock.now - 1, true)]);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'offline read'))]);
    await receiptsAt(f, a1);
    f.h.disconnect();
    const relay = f.h.requests.length;
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('offline read');
    assert.deepEqual(f.h.requests.slice(relay), [], 'nothing reached the relay while disconnected');
    await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(await receiptsAt(f, a1), [receipt('read', [T])]);
    await f.h.reconnect(); await f.settled('again');
    assert.deepEqual(await receiptsAt(f, a1), [], 'sent once');
  } finally { await f.cleanup(); }
});

test('AC2 offline sync: the phone\'s readSync backlog (duplicates, a replay under a new guid, out of order) converges once and sends nothing outbound', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'phone reads this'))]);
    await receiptsAt(f, a1);
    assert.equal(await unread(f, ALICE), 1);
    const read = { v: 1, kind: 'readSync', timestamp: f.h.clock.now, type: 'read', targetAuthorAci: alice, timestamps: [T] };
    const delivered = { ...read, type: 'delivery', timestamp: f.h.clock.now - 1 };
    const relay = f.h.requests.length, frames = await f.h.phoneFrames([read, read, delivered]);
    await f.h.deliver([...frames, frames[0]]);
    await f.settled('backlog');
    assert.equal(stateOf(f, alice, T), 'read');
    assert.equal(await unread(f, ALICE), 0, 'read on the phone: nothing unread here');
    assert.deepEqual(f.h.requests.slice(relay), [], 'an applied readSync is never echoed and never reaches the peer');
  } finally { await f.cleanup(); }
});

test('AC1 reading one chat leaves the others unread, and a pending request is never acknowledged (no delivery receipt, not readable)', async () => {
  const f = await messagesFixture();
  try {
    const store = f.h.store(), dana = '55555555-5555-4555-8555-555555555555', d = peerDevice({ aci: dana }), b = f.device(bob), a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    const applied = readApplied(store), template = applied.conversations.find((c) => c.kind === 'direct');
    await store.put(syncNamespace, linkedStateRecordId, { ...applied, conversations: [...applied.conversations,
      { ...template, id: 'conv-dana', recipientAci: dana, requestState: 'pending', blocked: false, title: 'Dana' }] });
    f.accounts.set(dana, [d]);
    for (const p of [d, b, a1]) await f.pairWith(p);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    const content = await b.groupSeal(groupId, textDoc(T, 'group words'));
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content, groupId }),
      await f.frame(d, textDoc(T, 'a request')), await f.frame(a1, textDoc(T, 'alice words'))]);
    assert.deepEqual(f.h.requests.filter((r) => r.path.includes(dana)), [], 'nothing reached the requester: no bundle, no receipt');
    await assert.rejects(f.call('messages.read', { chatRef: chatRef('conv-dana') }), /capability refused/, 'a request is not a listed chat');
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('read Alice');
    assert.deepEqual([await unread(f, ALICE), await unread(f, GROUP)], [0, 1], 'the group chat stays unread');
    assert.equal(accountView(store).receipts[`${bob}:${T}`], undefined);
    assert.deepEqual(f.h.requests.filter((r) => r.path.includes(dana)), []);
  } finally { await f.cleanup(); }
});

// MSGR-15.8-DESKTOP AC2, a NAMED REGRESSION pin (listed apart): receipt metadata stays hidden from a REPORTED request sender.
// Structural on the base for a pending request (receipts gate on accepted rows), so this pins the guarantee across the Report
// (the production chat-report.ts over this harness, fixtures/report/state.mjs reportService) rather than proving a fix.
test('MSGR-15.8 AC2 regression: a reported request sender never gets a delivery or read receipt, and its later text is refused before decryption', async () => {
  const f = await messagesFixture();
  try {
    const store = f.h.store(), dana = '55555555-5555-4555-8555-555555555555', d = peerDevice({ aci: dana }), T = f.h.clock.now - 60_000;
    const applied = readApplied(store), template = applied.conversations.find((c) => c.kind === 'direct');
    await store.put(syncNamespace, linkedStateRecordId, { ...applied, conversations: [...applied.conversations,
      { ...template, id: 'conv-dana', recipientAci: dana, requestState: 'pending', blocked: false, title: 'Dana' }] });
    f.accounts.set(dana, [d]);
    await f.pairWith(d);
    await f.deliver([await f.frame(d, textDoc(T, 'quartz-before-report'))]);
    /** Every sealed history segment the store holds, as text. */
    const historyText = () => JSON.stringify((store.get('inbox', 'search-manifest')?.conversations ?? [])
      .map((c, n) => Array.from({ length: c.segments }, (_, s) => store.get('inbox', `search-history-${n}-${s}`) ?? null)));
    assert.ok(historyText().includes('quartz-before-report'), 'canary: the request\'s text is held before the Report');
    assert.deepEqual(f.h.requests.filter((r) => r.path.includes(dana)), [], 'canary: a pending request is never acknowledged (13.6 / 14.2)');
    const report = reportService(f.h);
    assert.equal(await report.report(chatRef('conv-dana')), true, 'reported through the production service');
    await report.settled(); await f.settled('reported');
    await f.deliver([await f.frame(d, textDoc(T + 1, 'quartz-after-report'))]);
    await assert.rejects(f.call('messages.read', { chatRef: chatRef('conv-dana') }), /capability refused/, 'a reported request is never a listed chat to mark read');
    await f.settled('after the report');
    assert.deepEqual(f.h.requests.filter((r) => r.path.includes(dana)), [], 'nothing ever addressed to the reported sender: no bundle fetch, no receipt');
    assert.deepEqual(f.puts(dana), []);
    const history = historyText();
    assert.equal(history.includes('quartz-after-report'), false, 'the blocked sender\'s later text is never recorded');
    assert.equal(history.includes('quartz-before-report'), false, 'and the request\'s earlier text was purged by the Report');
  } finally { await f.cleanup(); }
});

test('at rest and in egress: no receipt or readSync plaintext reaches the disk, the relay or an ack', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.h.phoneSends([privacy(f.h.clock.now - 1, true)]);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'quartz-lantern-inbound'))]);
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('read');
    const egress = [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
    for (const needle of ['"receipt"', '"readSync"', 'quartz-lantern-inbound', `${alice}:${T}`]) assert.ok(!egress.includes(needle), needle);
    const found = await scanForSecrets(f.h.linked.s.dir, ['quartz-lantern-inbound', '"receipt"', `receipt:${alice}`]);
    assert.deepEqual(found, [], 'nothing in the clear on disk');
  } finally { await f.cleanup(); }
});

// MSGR-11.82-DESKTOP fast-follow (review nits of MSGR-14.2-DESKTOP), tests named MSGR-11.82 N1..N4. Each goes red on the base
// (fixtures/messages/prefix-red-msgr-11-82.mjs, retained/msgr-11-82-prefix-red.log).
/** Seeds the sealed msgr-messages/1 progress record's retained items, exactly the shape messages.ts retain() leaves for an item it could not seal. */
const retainAll = async (f, items) => { const store = f.h.store(); await store.put(messagesNamespace, messagesRecordId, { ...readMessagesProgress(store), outbound: items }); };
const retainedItem = (peerAci, timestamp, doc) => { const item = { peerAci, timestamp, doc: doc.toString('base64') }; doc.fill(0); return item; };
const block = (timestamp, peerAci, blocked) => ({ v: 1, kind: 'blockSync', timestamp, peerAci, blocked });
const settleMs = 60_000;

test('MSGR-11.82 N1 a retained delivery receipt to a peer blocked since it was retained is retired by the reconnect drain: nothing reaches the peer', async () => {
  const f = await messagesFixture({ aliceDevices: 1 });
  try {
    const T = f.h.clock.now - 60_000;
    await retainAll(f, [retainedItem(alice, f.h.clock.now - 1, encodeReceipt('delivery', [T]))]);
    await f.h.phoneSends([block(f.h.clock.now, alice, true)]);
    const before = f.messages.refusals().unsupported, relay = f.h.requests.length;
    await f.h.reconnect(); await f.settled('reconnect drain');
    assert.deepEqual(f.h.requests.slice(relay).filter((r) => r.path.includes(alice)), [], 'no bundle fetch and no PUT for the blocked peer (pre-fix: the receipt was re-sent)');
    assert.equal(f.messages.refusals().unsupported - before, 1, 'counted once as a refusal');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'retired: never re-sent on a later drain');
  } finally { await f.cleanup(); }
});

test('MSGR-11.82 N1 read receipts turned off: a retained READ receipt is retired, while a retained delivery receipt (never preference gated) and text behind it still leave', async () => {
  const f = await messagesFixture({ aliceDevices: 1 });
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000, S = f.h.clock.now - 10;
    await f.h.phoneSends([privacy(f.h.clock.now - 2, true)]);
    await retainAll(f, [retainedItem(alice, S, encodeReceipt('read', [T])), retainedItem(alice, S + 1, encodeReceipt('delivery', [T])),
      retainedItem(alice, S + 2, encodeText(S + 2, 'retained words'))]);
    await f.h.phoneSends([privacy(f.h.clock.now - 1, false)]);
    assert.equal(readApplied(f.h.store()).settings.readReceipts, false);
    const before = f.messages.refusals().unsupported;
    await f.h.reconnect(); await f.settled('reconnect drain');
    const docs = (await f.reads(a1)).map((d) => JSON.parse(d.text));
    assert.deepEqual(docs.map((d) => (d.kind === 'receipt' ? `${d.kind}:${d.type}` : `${d.kind}:${d.body}`)), ['receipt:delivery', 'text:retained words'],
      'pre-fix: the read receipt left too');
    assert.equal(f.messages.refusals().unsupported - before, 1);
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'the read receipt retired, the rest delivered');
  } finally { await f.cleanup(); }
});

/** Pushes `frames` while another job holds the serial lane, each queued on it behind the held job (a burst), then returns the lane hold. */
async function burst(f, frames) {
  const lane = f.holdLane();
  await within(lane.entered, 'another job holds the serial lane', settleMs);
  for (const frame of frames) { const queued = f.laneQueued(); f.h.push([frame]); await within(queued, 'a pushed envelope queued on the lane', settleMs); }
  return lane;
}
const aliceBurst = async (f, T) => {
  const a1 = f.device(alice, 1);
  await f.pairWith(a1);
  return [await f.frame(a1, textDoc(T, 'burst one')), await f.frame(a1, textDoc(T + 1, 'burst two')), await f.frame(a1, textDoc(T + 2, 'burst three'))];
};

test('MSGR-11.82 N2 a burst of pushed texts from one peer is acknowledged with ONE delivery receipt naming every timestamp, not one per envelope', async () => {
  const f = await messagesFixture({ aliceDevices: 1 });
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000, lane = await burst(f, await aliceBurst(f, T));
    await within(lane.release(), 'the held job finished', settleMs);
    await f.settled('burst handled');
    assert.deepEqual(await receiptsAt(f, a1), [receipt('delivery', [T, T + 1, T + 2])], 'pre-fix: three receipts of one timestamp each');
    // A lone pushed text is still acknowledged at once (its batch is itself).
    await f.deliver([await f.frame(a1, textDoc(T + 3, 'alone'))]);
    assert.deepEqual(await receiptsAt(f, a1), [receipt('delivery', [T + 3])]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.82 N3 a batch of fresh texts reads the chat list ONCE (one chats.ts row rebuild), not once per recorded text', async () => {
  const f = await messagesFixture({ aliceDevices: 1 });
  try {
    const T = f.h.clock.now - 60_000, lane = await burst(f, await aliceBurst(f, T));
    const reads = f.memberReads.count, barrier = f.holdLane(); // queued behind the three envelopes: entered once their batch (and its flush) is through
    await within(lane.release(), 'the held job finished', settleMs);
    await within(barrier.entered, 'the burst batch was handled', settleMs);
    const batchReads = f.memberReads.count - reads;
    await within(barrier.release(), 'the barrier job finished', settleMs); // released before asserting: cleanup never waits on a held lane
    await f.settled('burst handled');
    assert.equal(batchReads, 1, 'pre-fix: one members() call per fresh text');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.text), ['burst one', 'burst two', 'burst three'], 'every text recorded');
  } finally { await f.cleanup(); }
});

test('MSGR-11.82 N4 a peer receipt moves only its own chat\'s messages.open revision: another open chat keeps its revision (no rebuild)', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), [T] = await sendToAlice(f, ['to alice']);
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'to the group', quoteRef: '' });
    await f.settled('sent to the group');
    const alicePrior = await open(f, ALICE), groupPrior = await open(f, GROUP);
    await f.deliver([await f.frame(a1, receipt('delivery', [T]))]);
    assert.equal(stateOf(f, own, T), 'delivery');
    assert.notEqual((await open(f, ALICE)).revision, alicePrior.revision, 'the receipt\'s chat repaints');
    assert.equal((await open(f, GROUP)).revision, groupPrior.revision, 'another open chat keeps its revision (pre-fix: the global counter moved it)');
    assert.deepEqual([f.receipts.revision([`${own}:${T}`]), f.receipts.revision([`${own}:${T + 999_999}`]), f.receipts.revision()], [1, 0, 1]);
  } finally { await f.cleanup(); }
});
