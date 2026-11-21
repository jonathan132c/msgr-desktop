// MSGR-12.11-DESKTOP AC1: the table-driven phone/desktop counterpart suite. Every row runs the PRODUCTION path
// (fixtures/account-sync/harness.mjs, composed as main.ts composes it): the delivery inbox -> sync.ts authorization BEFORE
// decryption -> the own-device libsignal session (real libsignal on both ends) -> account-sync.ts -> the closed codec ->
// the production reducer registry -> sealed store records; and outbound emit() -> seal per own device -> ONE own-aci `sync`
// outbox entry the phone decrypts. Producer bytes are the RETAINED MSGR-7.5-IOS vectors (fixtures/account-sync/ios-vectors.json).
// This is a transport test: the later folder/message/reaction/edit/delete/pin/block/timer/privacy tickets own their UI and
// emission, and nothing here claims them. Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountSyncRecordId, readAccountProgress } from '../dist/main/account-sync.js';
import { accountFamilies, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { acceptedPeers, accountView, applyAccountEvent, blockedPeers, conversationPins, conversationTimers, maxVersions, readAccountState } from '../dist/main/account-sync-reducers.js';
import { chatRef } from '../dist/main/chats.js';
import { readApplied } from '../dist/main/sync.js';
import { otherAci } from './fixtures/provisioning/phone.mjs';
import { pairedHarness, unpairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice, aliceConversation, bob, canonical, conformsToSchema, events, folder, vectors } from './fixtures/account-sync/phone.mjs';
import { signalDevice } from './fixtures/sync/phone.mjs';

const T = 1_800_000_100_000;
const zero = Object.fromEntries(accountFamilies.map((f) => [f, 0]));
const applied = (h) => h.account.stats().applied;
const totalApplied = (h) => Object.values(applied(h)).reduce((a, b) => a + b, 0);
const quiet = (h) => assert.deepEqual(Object.values(h.account.refusals()).reduce((a, b) => a + b, 0), 0, 'no account refusal');
const view = (h) => accountView(h.store());
const aliceRow = (h) => readApplied(h.store()).conversations.find((c) => c.id === aliceConversation);

test('MSGR-11.110 N1 validated account snapshots and chat selectors reuse unchanged committed state, own their collections and reject malformed replacements', async () => {
  const h = await pairedHarness();
  try {
    const raw = h.store(); let reads = 0;
    const store = { recordToken: (ns, id) => raw.recordToken(ns, id), get: (ns, id) => { reads++; return raw.get(ns, id); } };
    const versions = { [`accept:${alice}`]: [1, '1'], [`block:${bob}`]: [2, '1'], [`timer:${alice}`]: [3, '300'],
      [`chatpin:direct:${alice}`]: [4, '1'], 'chatpin:noteToSelf:old': [4, '0'], 'chatpin:noteToSelf:current': [5, '1'],
      ...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`reaction:unrelated:${i}`, [i, '👍']])) };
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions });
    const state = readAccountState(store), baseline = reads;
    assert.ok(Object.isFrozen(state.versions) && Object.isFrozen(state.versions[`timer:${alice}`]));
    assert.throws(() => { state.versions[`timer:${alice}`][1] = '0'; }, TypeError);
    for (let i = 0; i < 10; i++) {
      assert.equal(readAccountState(store), state);
      const accepted = acceptedPeers(store), blocked = blockedPeers(store), pins = conversationPins(store), timers = conversationTimers(store);
      assert.ok(accepted.has(alice) && blocked.has(bob));
      assert.equal(pins.get('noteToSelf:'), true); assert.equal(pins.get(`direct:${alice}`), true); assert.equal(timers.get(alice), 300);
      accepted.clear(); blocked.clear(); pins.clear(); timers.clear();
    }
    assert.equal(reads, baseline, 'warmed readers do not clone account-state again');
    await raw.put('profile', 'other', { value: true });
    assert.equal(readAccountState(store), state); assert.equal(reads, baseline);
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions: {} });
    assert.notEqual(readAccountState(store), state); assert.equal(acceptedPeers(store).size, 0, 'replacement/eviction invalidates selectors');
    await raw.put('profile', 'account-state', { format: 'broken', versions: {} });
    assert.throws(() => readAccountState(store), /account state refused/);
    assert.equal(conversationPins(store).size, 0);
    await raw.put('profile', 'account-state', { format: 'msgr-account-state/1', versions });
    assert.equal(conversationTimers(store).get(alice), 300, 'valid state recovers');
    let legacy = { format: 'msgr-account-state/1', versions: {} };
    const uncached = { get: () => legacy };
    assert.deepEqual(readAccountState(uncached).versions, {});
    legacy = { format: 'invalid', versions: {} };
    assert.throws(() => readAccountState(uncached), /account state refused/, 'readers without tokens validate every time');
  } finally { await h.cleanup(); }
});

/** The table: one row per event family; `doc(own)` builds it for this account, `expect(view, own)` reads its converged state. */
const table = [
  { family: 'text', doc: (own) => events.text(alice, T + 1, 'canary-sent-quartz', { quote: { timestamp: T, authorAci: alice, text: 'canary-quote-quartz' } }),
    expect: (v, own) => assert.equal(v.sent[`${own}:${T + 1}`], alice) },
  { family: 'reaction', doc: () => events.reaction(alice, T + 2, alice, T, '🎉'), expect: (v) => assert.equal(v.reactions[`${alice}:${T}`], '🎉') },
  { family: 'edit', doc: () => events.edit(alice, T + 3, T + 1, 'canary-edit-quartz'), expect: (v, own) => assert.equal(v.edits[`${own}:${T + 1}`], 'canary-edit-quartz') },
  { family: 'pin', doc: () => events.pin(alice, T + 4, alice, T), expect: (v) => assert.deepEqual(v.pins, [`${alice}:${T}`]) },
  { family: 'timerUpdate', doc: () => events.timerUpdate(alice, T + 5, 300), expect: (v) => assert.equal(v.timers[alice], 300) },
  { family: 'readSync', doc: () => events.readSync(T + 6, 'read', alice, [T]), expect: (v) => assert.equal(v.receipts[`${alice}:${T}`], 'read') },
  { family: 'deleteSync', doc: () => events.deleteSync(T + 7, bob, T - 50), expect: (v) => assert.deepEqual(v.deleted, [`${bob}:${T - 50}`]) },
  { family: 'blockSync', doc: () => events.blockSync(T + 8, alice, true), expect: (v) => assert.equal(v.blocks[alice], true) },
  { family: 'folderSync', doc: () => events.folderSync(T + 9, [folder('aaaaaaaa-0000-4000-8000-000000000001', 'Canary Folder Quartz', [alice], ['44444444-4444-4444-8444-444444444444'])]),
    expect: (v) => assert.deepEqual(v.folders.map((f) => f.name), ['Canary Folder Quartz']) },
  { family: 'privacySync', doc: () => events.privacySync(T + 10, { readReceipts: true, typingIndicators: false, linkPreviews: true, defaultTimerSeconds: 3600 }),
    expect: (v) => assert.deepEqual(v.privacy, { defaultTimerSeconds: 3600, linkPreviews: true, readReceipts: true, typingIndicators: false }) },
];

test('AC1 table covers every event family of the closed inventory exactly once', () => {
  assert.deepEqual(table.map((r) => r.family).sort(), [...accountFamilies].sort());
  assert.equal(accountFamilies.length, 10);
});

test('AC1 phone -> desktop: the retained MSGR-7.5-IOS producer bytes apply through the production path, each state once', async () => {
  const h = await pairedHarness();
  try {
    const own = h.ctx.aci, peer = vectors.peerAci;
    await h.phoneSends(vectors.vectors.map((v) => v.json));
    quiet(h);
    assert.deepEqual(applied(h), { ...zero, text: 1, reaction: 1, edit: 1, pin: 1, timerUpdate: 1, readSync: 1, deleteSync: 1, blockSync: 1, folderSync: 1, privacySync: 1 });
    assert.equal(h.account.stats().unchanged, 1, 'the later delivery receipt never moves the read message back');
    const v = view(h);
    assert.deepEqual(v.sent, { [`${own}:1800000000001`]: peer }, 'the sent copy is held under this account at its timestamp');
    assert.deepEqual(v.reactions, { [`${peer}:1800000000000`]: '👍' });
    assert.deepEqual(v.edits, { [`${own}:1800000000001`]: 'fixed' });
    assert.deepEqual(v.receipts, { [`${peer}:1800000000000`]: 'read' }, 'read, then the older-ranked delivery: forward only');
    assert.deepEqual(v.deleted, [`${vectors.ownAci}:1800000000001`]);
    assert.deepEqual(v.pins, [], 'the pinned message was deleted afterwards: its pin went with it');
    assert.deepEqual([v.timers, v.blocks], [{ [peer]: 0 }, { [peer]: true }], 'timer 0 is an explicit stop');
    assert.deepEqual(v.folders, [{ id: '11111111-2222-4333-8444-555555555555', name: 'Work', memberAcis: [peer], memberGroupIds: ['grp-1'] }]);
    assert.deepEqual(v.privacy, { defaultTimerSeconds: 3600, linkPreviews: false, readReceipts: false, typingIndicators: true });
    assert.equal(h.acks.length, 1 + vectors.vectors.length, 'every envelope acknowledged after it was persisted');
  } finally { await h.cleanup(); }
});

test('AC1 phone -> desktop: every table row applies once and lands in the store it names (history, activity, synced rows, settings)', async () => {
  const h = await pairedHarness();
  try {
    const own = h.ctx.aci;
    await h.phoneSends(table.map((r) => r.doc(own)));
    quiet(h);
    assert.deepEqual(applied(h), Object.fromEntries(accountFamilies.map((f) => [f, 1])));
    for (const r of table) r.expect(view(h), own);
    const transcript = h.search.transcript(chatRef(aliceConversation), null);
    // MSGR-14.6-DESKTOP: the table's edit (T + 3, within 24 h of its target T + 1) replaces the sent copy's text in place.
    assert.deepEqual(transcript.messages.filter((m) => m.system === null).map((m) => [m.text, m.outgoing, m.at, m.edited]), [['canary-edit-quartz', true, T + 1, true]],
      'the sent copy is in the on-device history, as edited');
    // MSGR-14.9-DESKTOP: the table's timerUpdate also wrote ONE timer-change system row into the chat it names.
    assert.deepEqual(transcript.messages.filter((m) => m.system !== null).map((m) => m.system), [300], 'one timer-change system row');
    assert.equal(h.chats.rows().find((r) => r.ref === chatRef(aliceConversation)).lastActivityAt, T + 1, 'the chat\'s activity moved');
    assert.deepEqual([aliceRow(h).timerSeconds, aliceRow(h).blocked], [300, true], 'timer and block land in the synced direct conversation');
    assert.deepEqual(h.sync.status(), { ...h.sync.status(), readReceipts: true, typingIndicators: false, linkPreviews: true });
    assert.equal(readApplied(h.store()).settings.defaultTimerSeconds, 3600);
    // An account-scoped delete of the sent copy removes it from the history once.
    await h.phoneSends([events.deleteSync(T + 20, own, T + 1)]);
    assert.deepEqual(h.search.transcript(chatRef(aliceConversation), null).messages.filter((m) => m.system === null), []);
    assert.deepEqual(view(h).edits, {}, 'its edit state went with it');
    await h.phoneSends([events.deleteSync(T + 21, own, T + 1), events.edit(alice, T + 22, T + 1, 'late edit')]);
    assert.equal(applied(h).deleteSync, 2, 'a repeated delete is a no-op'); assert.equal(applied(h).edit, 1, 'nothing re-adds a deleted message\'s state');
  } finally { await h.cleanup(); }
});

test('AC1 desktop -> phone: every family leaves as one own-aci sync entry the phone decrypts to a schema-valid producer document', async () => {
  const h = await pairedHarness();
  try {
    const own = h.ctx.aci, before = h.sends().length;
    for (const r of table) assert.equal(await h.account.emit(r.doc(own)), 'sent', r.family);
    await h.settled('emitted table flushed');
    quiet(h);
    const bodies = h.sends().slice(before);
    assert.equal(bodies.length, table.length, 'one outbox entry per change');
    for (const b of bodies) assert.deepEqual(b.messages.map((m) => [m.destinationDeviceId, m.type]), [[1, 'sync']]);
    const docs = await h.phoneReads();
    assert.deepEqual(docs, table.map((r) => canonical(r.doc(own))), 'the phone reads the canonical producer bytes, in order');
    for (const d of docs) assert.ok(conformsToSchema(JSON.parse(d)), `schema-valid: ${JSON.parse(d).kind}`);
    for (const r of table) r.expect(view(h), own);
    assert.deepEqual(applied(h), Object.fromEntries(accountFamilies.map((f) => [f, 1])), 'applied locally first, once');
    assert.equal(await h.account.emit(table[1].doc(own)), 'unchanged', 'the same change again sends nothing');
    assert.equal(h.sends().length, before + table.length);
  } finally { await h.cleanup(); }
});

test('AC1 duplicate delivery: a redelivered envelope guid is stored, decrypted and applied once', async () => {
  const h = await pairedHarness();
  try {
    const [frame] = await h.phoneFrames([events.blockSync(T, alice, true)]);
    const opens = h.opens.length;
    await h.deliver([frame, frame, frame]);
    assert.equal(h.opens.length, opens + 1, 'decrypted once');
    assert.deepEqual([applied(h).blockSync, h.accountPuts()], [1, 1]);
  } finally { await h.cleanup(); }
});

test('AC1 replay: the same changes again under new guids (and the whole table twice) converge with zero further writes', async () => {
  const h = await pairedHarness();
  try {
    const own = h.ctx.aci, docs = table.map((r) => r.doc(own)), producer = vectors.vectors.map((v) => v.json);
    await h.phoneSends(docs);
    const puts = h.accountPuts(), state = JSON.stringify(view(h));
    assert.deepEqual([puts, totalApplied(h)], [10, 10], 'one write per applied change');
    await h.phoneSends(docs);
    assert.deepEqual([h.accountPuts(), totalApplied(h), JSON.stringify(view(h))], [puts, 10, state], 'the table again: nothing changed, nothing written');
    await h.phoneSends(producer);
    const afterFirst = [h.accountPuts(), totalApplied(h)];
    assert.equal(afterFirst[0] - puts, afterFirst[1] - 10, 'every write is one applied change');
    assert.ok(afterFirst[1] > 10, 'the producer vectors changed state the table had not');
    await h.phoneSends(producer);
    assert.deepEqual([h.accountPuts(), totalApplied(h)], afterFirst, 'the producer vectors again: zero further writes');
    quiet(h);
  } finally { await h.cleanup(); }
});

test('AC1 concurrent changes: last writer wins per state key, an equal timestamp is decided by UTF-8 bytes (the producer\'s documented winner)', async () => {
  for (const order of [['a', 'b'], ['b', 'a']]) {
    const h = await pairedHarness();
    try {
      await h.phoneSends(order.map((k) => vectors.conflict[k]));
      assert.equal(view(h).reactions[`${vectors.peerAci}:1800000000000`], vectors.conflict.winner === 'b' ? '👍' : '🎉', `order ${order}`);
    } finally { await h.cleanup(); }
  }
  const h = await pairedHarness();
  try {
    // This computer's own change against the phone's earlier and later ones (both directions share one ordering store).
    assert.equal(await h.account.emit(events.blockSync(T + 10, alice, true)), 'sent');
    await h.phoneSends([events.blockSync(T + 5, alice, false)]);
    assert.equal(view(h).blocks[alice], true, 'an older synced change never undoes a newer local one');
    await h.phoneSends([events.blockSync(T + 20, alice, false)]);
    assert.deepEqual([view(h).blocks[alice], aliceRow(h).blocked], [false, false], 'a newer one wins');
    // Equal timestamps on the whole-list key: the canonical value sorting later by UTF-8 bytes wins, in either arrival order.
    const f1 = events.folderSync(T + 30, [folder('aaaaaaaa-0000-4000-8000-000000000001', 'Alpha')]), f2 = events.folderSync(T + 30, [folder('aaaaaaaa-0000-4000-8000-000000000001', 'Beta')]);
    await h.phoneSends([f2, f1]);
    assert.deepEqual(view(h).folders.map((f) => f.name), ['Beta']);
    await h.phoneSends([events.privacySync(T + 40, { readReceipts: true }), events.privacySync(T + 39, { readReceipts: false })]);
    assert.equal(view(h).privacy.readReceipts, true, 'an older privacy set arriving later is ignored');
    await h.phoneSends([events.readSync(T + 50, 'read', alice, [T]), events.readSync(T + 60, 'delivery', alice, [T])]);
    assert.equal(view(h).receipts[`${alice}:${T}`], 'read', 'read/delivered only move forward');
    quiet(h);
  } finally { await h.cleanup(); }
});

test('AC1 offline catch-up: a backlog persisted while the app was not processing applies once, in order, on the next launch; a further relaunch re-applies nothing', async () => {
  const h = await pairedHarness();
  let h2 = null, h3 = null;
  try {
    const own = h.ctx.aci;
    h.sync.stop();
    const backlog = [...table.map((r) => r.doc(own)), events.blockSync(T + 1, alice, false), table[1].doc(own)];
    await h.phoneSends(backlog);
    assert.equal(totalApplied(h), 0, 'stopped: persisted and acknowledged, nothing applied yet');
    h2 = await h.relaunch();
    await h2.sync.start(); await h2.settled('backlog replayed');
    assert.deepEqual(h2.account.stats().applied, Object.fromEntries(accountFamilies.map((f) => [f, 1])), 'each state converged exactly once');
    assert.equal(view(h2).blocks[alice], true, 'the older block in the backlog did not undo the newer one');
    for (const r of table) r.expect(view(h2), own);
    h3 = await h2.relaunch(); h2 = null;
    await h3.sync.start(); await h3.settled('relaunch replay');
    assert.equal(totalApplied(h3), 0, 'the replay cursor skips everything an earlier launch finished');
    quiet(h3);
  } finally { if (h3) await h3.cleanup(); else if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC1 offline catch-up desktop -> phone: a change that could not be sealed offline is retained, survives a quit, and reaches the phone once on reconnect', async () => {
  const h = await unpairedHarness();
  let h2 = null;
  try {
    h.disconnect(); h.network.down = true;
    const first = events.blockSync(T, alice, true), second = events.privacySync(T + 1, { readReceipts: true });
    assert.equal(await h.account.emit(first), 'unsent', 'offline: no session to the phone can be installed, nothing could be queued');
    assert.equal(await h.account.emit(second), 'unsent', 'a later change waits behind it');
    assert.equal(view(h).blocks[alice], true, 'applied locally at once');
    assert.equal(await h.account.emit(first), 'unchanged', 'the same change again is not retained twice');
    assert.ok(h.account.refusals().network > 0);
    assert.deepEqual([h.sends().length, h.mailbox.counts().pending], [0, 0], 'nothing reached the outbox or the relay');
    assert.equal(readAccountProgress(h.store()).outbound.length, 2, 'both retained in the sealed record');
    // Quit while offline, relaunch online: the delivery session's authenticated connect resumes the retained sends.
    h2 = await h.relaunch();
    await h2.settled('relaunch: retained changes re-sent on connect');
    assert.deepEqual(await h2.phoneReads(), [canonical(first), canonical(second)], 'the phone decrypts both, oldest first, once');
    assert.deepEqual(readAccountProgress(h2.store()).outbound, [], 'each left the retained list with its outbox entry');
    const sent = h2.sends().length;
    assert.equal(sent, 2);
    // Offline again with the session now held: the change is sealed into the outbox at once and flushed on reconnect.
    h2.disconnect(); h2.network.down = true;
    const third = events.pin(alice, T + 2, alice, T);
    assert.equal(await h2.account.emit(third), 'sent');
    assert.deepEqual([h2.sends().length, h2.mailbox.counts().pending], [sent, 1], 'kept in the encrypted outbox while offline');
    h2.network.down = false;
    await h2.reconnect();
    assert.deepEqual(await h2.phoneReads(), [canonical(third)]);
    h2.disconnect(); await h2.reconnect();
    assert.equal(h2.sends().length, sent + 1, 'a further reconnect re-sends nothing');
    assert.equal(h2.account.stats().applied.pin, 1);
  } finally { if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC1 a failed inbound apply is retained, not lost: applied once when the store recovers (relaunch, or the next document)', async () => {
  const h = await pairedHarness();
  let h2 = null;
  try {
    const block = events.blockSync(T, alice, true), pin = events.pin(alice, T + 1, alice, T);
    h.faults.put = (ns, id) => ns === 'profile' && id === 'account-state';
    await h.phoneSends([block, pin]);
    assert.deepEqual([totalApplied(h), view(h).blocks, view(h).pins], [0, {}, []], 'the ordering record could not be written: nothing applied');
    assert.ok(h.account.refusals().unavailable >= 1);
    assert.equal(readAccountProgress(h.store()).inbound.length, 2, 'both retained in the sealed record, in arrival order');
    h2 = await h.relaunch();
    await h2.settled('relaunch: retained inbound re-applied on connect');
    assert.deepEqual([applied(h2).blockSync, applied(h2).pin], [1, 1], 'each applied exactly once');
    assert.deepEqual([view(h2).blocks[alice], view(h2).pins], [true, [`${alice}:${T}`]]);
    assert.deepEqual(readAccountProgress(h2.store()).inbound, []);
    await h2.sync.start(); await h2.settled('inbox replay');
    assert.equal(totalApplied(h2), 2, 'their guids were recorded: the replay neither re-decrypts nor re-applies them');
    // When the retained list cannot be written either, the document is held for this launch and applied before the next one.
    h2.faults.put = (ns, id) => ns === 'profile' && (id === 'account-state' || id === accountSyncRecordId);
    await h2.phoneSends([events.blockSync(T + 5, alice, false)]);
    assert.equal(view(h2).blocks[alice], true, 'not applied yet');
    h2.faults.put = null;
    await h2.phoneSends([events.readSync(T + 6, 'read', alice, [T])]);
    assert.deepEqual([view(h2).blocks[alice], view(h2).receipts[`${alice}:${T}`]], [false, 'read'], 'the held change, then the new one');
    assert.deepEqual([applied(h2).blockSync, applied(h2).readSync], [2, 1]);
  } finally { if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC1 authorization: a foreign aci is refused BEFORE decryption, a foreign identity by the trust check, tampered ciphertext as decrypt; none applies', async () => {
  const h = await pairedHarness();
  try {
    const doc = canonical(events.blockSync(T, alice, true)), opens = h.opens.length;
    await h.deliver(await h.frames([doc], { sourceAci: otherAci }));
    assert.equal(h.opens.length, opens, 'never decrypted'); assert.equal(h.sync.refusals()['foreign-sender'], 1);
    await h.deliver(await h.frames([doc], { sourceDeviceId: h.ctx.deviceId }));
    assert.equal(h.sync.refusals()['foreign-sender'], 2, 'from this device itself: refused too');
    const upload = await h.publishPrekeys();
    const ghost = signalDevice({ aci: h.ctx.aci, deviceId: 3, trustAll: true });
    await ghost.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    await h.deliver(await h.frames([doc], { sender: ghost }));
    assert.equal(h.sync.refusals().identity, 1);
    const [frame] = await h.frames([doc]), f = JSON.parse(frame), raw = Buffer.from(f.content, 'base64');
    raw[raw.length - 40] ^= 0x01;
    await h.deliver([JSON.stringify({ ...f, content: raw.toString('base64') })]);
    assert.equal(h.sync.refusals().decrypt, 1);
    assert.deepEqual([totalApplied(h), h.accountPuts(), view(h).blocks], [0, 0, {}], 'nothing applied, nothing written');
    await h.phoneSends([{ ...events.blockSync(T, alice, true), blocked: 'yes' }]);
    assert.equal(h.account.refusals().malformed, 1, 'an off-schema account document is refused whole');
    await h.phoneSends([doc]);
    assert.equal(view(h).blocks[alice], true, 'the genuine phone still applies');
  } finally { await h.cleanup(); }
});

test('AC1 another own device: the 409 corrects the account set (phone kept), the change is re-sent at once to both, and both decrypt it', async () => {
  const h = await pairedHarness({ others: 1 });
  try {
    const [, other] = h.live;
    assert.equal(await h.account.emit(events.privacySync(T, { readReceipts: true })), 'sent');
    await h.settled('409 corrected and re-sent');
    assert.deepEqual(readAccountProgress(h.store()).devices, [1, other.deviceId]);
    const last = h.sends().at(-1);
    assert.deepEqual(last.messages.map((m) => m.destinationDeviceId), [1, other.deviceId]);
    assert.equal(h.answers.at(-1), 200);
    const expected = canonical(events.privacySync(T, { readReceipts: true }));
    assert.deepEqual(await h.phoneReads(), [expected], 'the parked 409 entry never reached the phone; the corrected re-send did');
    assert.equal((await h.reads(other)).at(-1), expected, 'the other own device decrypts the same change');
    assert.ok(h.store().get('profile', accountSyncRecordId), 'the corrected set is persisted');
    quiet(h);
  } finally { await h.cleanup(); }
});

/** An in-memory store at exactly maxVersions keys (the chat-requests.test.mjs eviction idiom), for the reducer alone. */
async function atCap(versions) {
  const values = new Map(), store = { get: (ns, id) => values.get(`${ns}/${id}`), put: async (ns, id, v) => { values.set(`${ns}/${id}`, structuredClone(v)); } };
  assert.equal(Object.keys(versions).length, maxVersions);
  await store.put('profile', 'account-state', { format: 'msgr-account-state/1', versions });
  return { store, ownAci: bob, history: null, activity: null };
}

test('MSGR-11.75 N3 at the cap a delete: tombstone outlives older message keys, so a replayed copy of the deleted message stays refused', async () => {
  const deleted = `delete:${bob}:5`, versions = { [deleted]: [1, '1'] };
  for (let i = 0; i < maxVersions - 1; i++) versions[`reaction:${alice}:${i + 10}`] = [i + 10, 'x'];
  const ports = await atCap(versions);
  assert.equal(await applyAccountEvent(ports, events.reaction(alice, 9e12, alice, 5, '👍')), 'applied');
  let kept = readAccountState(ports.store).versions;
  assert.equal(Object.keys(kept).length, maxVersions);
  assert.deepEqual(kept[deleted], [1, '1'], 'the OLDEST key, but a tombstone: kept while other message keys remain');
  assert.equal(kept[`reaction:${alice}:10`], undefined, 'the oldest non-tombstone message key went instead');
  assert.deepEqual(kept[`reaction:${alice}:11`], [11, 'x']);
  assert.equal(await applyAccountEvent(ports, events.text(alice, 5, 'deleted text')), 'unchanged', 'the phone replaying the deleted message records nothing');
  kept = readAccountState(ports.store).versions;
  assert.equal(kept[`sent:${bob}:5`], undefined);
  // Only tombstones left: the oldest goes (the cap stays bounded).
  const tombs = Object.fromEntries(Array.from({ length: maxVersions }, (_, i) => [`delete:${alice}:${i}`, [i + 1, '1']]));
  const only = await atCap(tombs);
  assert.equal(await applyAccountEvent(only, events.reaction(alice, 9e12, alice, 9e12, '👍')), 'applied');
  kept = readAccountState(only.store).versions;
  assert.deepEqual([Object.keys(kept).length, kept[`delete:${alice}:0`], kept[`delete:${alice}:1`]], [maxVersions, undefined, [2, '1']]);
});

test('MSGR-11.75 N3 several new keys at the cap evict that many oldest message keys, equal times in key order (as the stable sort did)', async () => {
  const versions = { [`accept:${alice}`]: [0, '1'] };
  for (let i = 0; i < maxVersions - 1; i++) versions[`reaction:${alice}:${i}`] = [i < 4 ? 10 : i + 10, 'x'];
  const ports = await atCap(versions);
  assert.equal(await applyAccountEvent(ports, events.readSync(9e12, 'read', alice, [9e12, 9e12 + 1, 9e12 + 2])), 'applied');
  const kept = readAccountState(ports.store).versions;
  assert.equal(Object.keys(kept).length, maxVersions);
  assert.deepEqual([0, 1, 2, 3].map((i) => kept[`reaction:${alice}:${i}`]), [undefined, undefined, undefined, [10, 'x']], 'the first three of four equal times');
  assert.deepEqual(kept[`accept:${alice}`], [0, '1'], 'account-wide: never evicted');
  for (const ts of [9e12, 9e12 + 1, 9e12 + 2]) assert.deepEqual(kept[`receipt:${alice}:${ts}`], [9e12, 'read'], 'the keys just set stay');
});

test('MSGR-11.75 N2 applying k events reads and validates the account-state record once, and the next read equals a fresh one', async () => {
  // A token store as device-store.ts: the record's token moves on each commit; get() hands out a copy and is counted.
  const values = new Map(), tokens = new Map();
  let gets = 0;
  const store = {
    get: (ns, id) => { if (id === 'account-state') gets++; const v = values.get(`${ns}/${id}`); return v === undefined ? undefined : structuredClone(v); },
    recordToken: (ns, id) => { const k = `${ns}/${id}`; if (!tokens.has(k)) tokens.set(k, Symbol()); return tokens.get(k); },
    put: async (ns, id, v) => { const k = `${ns}/${id}`, copy = structuredClone(v); await Promise.resolve(); values.set(k, copy); if (tokens.has(k)) tokens.set(k, Symbol()); },
  };
  const ports = { store, ownAci: bob, history: null, activity: null }, k = 8;
  for (let i = 0; i < k; i++) assert.equal(await applyAccountEvent(ports, events.reaction(alice, T + i, alice, T - i, '👍')), 'applied');
  assert.equal(gets, 1, `${gets} reads of the account-state record for ${k} applied events (only the first reads it)`);
  const cached = readAccountState(store);
  assert.equal(gets, 1, 'the committed record is the snapshot');
  assert.ok(Object.isFrozen(cached.versions) && Object.values(cached.versions).every(Object.isFrozen), 'the seeded snapshot is immutable');
  assert.deepEqual(cached, readAccountState({ get: store.get }), 'the seeded snapshot equals a fresh validated read of what was put');
  // Overlapping puts: only the LAST started put may seed, so whatever the snapshot holds is what the store committed last.
  await Promise.all([applyAccountEvent(ports, events.reaction(alice, T + 100, alice, T, '❤️')), applyAccountEvent(ports, events.reaction(alice, T + 101, alice, T + 1, '❤️'))]);
  assert.deepEqual(readAccountState(store), readAccountState({ get: store.get }), 'after overlapping puts the snapshot is the committed record');
});

test('MSGR-11.75 N4 draining k retained documents reads the progress record about once per item, with the same writes and final record', async () => {
  const h = await pairedHarness();
  try {
    const k = 8, inbound = Array.from({ length: k }, (_, i) => events.blockSync(T + i, alice, i % 2 === 0));
    const outbound = Array.from({ length: k }, (_, i) => events.pin(alice, T + 100 + i, alice, T));
    h.disconnect(); h.network.down = true;
    const before = readAccountProgress(h.store()), b64 = (e) => encodeAccountDocument(e).toString('base64');
    await h.store().put('profile', accountSyncRecordId, { ...before, inbound: inbound.map(b64), outbound: outbound.map(b64) });
    const reads = h.progressReads(), puts = h.puts.length;
    await h.account.resume(); await h.settled('retained documents drained');
    assert.ok(h.progressReads() - reads <= 2 * k + 2, `${h.progressReads() - reads} reads of the record for ${2 * k} drained items (one per item + one per list)`);
    const written = h.puts.slice(puts).filter((p) => p.ns === 'profile' && (p.id === 'account-state' || p.id === accountSyncRecordId)).map((p) => p.id);
    assert.deepEqual(written, [...Array.from({ length: k }, () => ['account-state', accountSyncRecordId]).flat(), ...Array(k).fill(accountSyncRecordId)],
      'each inbound item: its apply, then its removal; each outbound item: one write recording the send');
    assert.deepEqual(readAccountProgress(h.store()), { ...before, sends: before.sends + k, refresh: [], inbound: [], outbound: [] });
    assert.deepEqual([applied(h).blockSync, view(h).blocks[alice], h.mailbox.counts().pending], [k, false, k]);
    h.network.down = false; await h.reconnect();
    assert.deepEqual(await h.phoneReads(), outbound.map(canonical), 'the phone decrypts every retained change once, oldest first');
    quiet(h);
  } finally { await h.cleanup(); }
});

test('AC1 the received hook is wired in the production composition root (main.ts), not only in the harness', async () => {
  const { readFile } = await import('node:fs/promises');
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /account: \(envelope, plaintext\) => accountSync\.apply\(envelope, plaintext\)/, 'initial sync hands account documents over');
  // MSGR-14.1-DESKTOP: the message path is a third consumer of the same answers / reconnects and is recomposed with them.
  assert.match(main, /answered: \(entry, answer\) => \{ initialSync\.answered\(entry, answer\); accountSync\.answered\(entry, answer\); messages\.answered\(entry, answer\); \}/, 'answers reach all three');
  assert.match(main, /exclusive: \(work\) => initialSync\.exclusive\(work\)/, 'session use is serialized');
  // MSGR-14.3-DESKTOP: the same reconnect clears every shown typing indicator.
  // MSGR-12.8-DESKTOP: and resumes an accepted, unfinished history import (only its missing parts).
  assert.match(main, /connected: \(\) => \{ void accountSync\.resume\(\); void messages\.resume\(\); typing\.reset\(\); void historyImport\.resume\(\); \}/, 'every authenticated (re)connect resumes retained changes');
  assert.match(main, /initialSync = composeSync\(\); accountSync = composeAccountSync\(\); messages = composeMessages\(\);/, 'a wipe recomposes all three');
});
