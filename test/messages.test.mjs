// MSGR-14.1-DESKTOP AC1 through the production path: linked desktop + phone + other accounts (Alice on two devices, Bob,
// a blocked requester, strangers) over real libsignal on every end, the real encrypted store, outbox, delivery session,
// initial/account sync, chat list and search writers, and the production dispatcher (fixtures/messages/harness.mjs). Only
// the network edge and the clock are controlled. Every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { IdentityKeyPair, PreKeyRecord, PreKeySignalMessage } from '@signalapp/libsignal-client';
import { ownSessionNamespace, ownSessionRecordId, peerSessions, peerStateFormat, peerStateNamespace, peerStateRecordId, signalSessionsRecordId,
  usedPrekeysRecordId } from '../dist/main/link-native.js';
import { prekeyStateId, rotationIntervalMs } from '../dist/main/prekeys.js';
import { messagePeers } from '../dist/main/sync-ports.js';
import * as messagesApi from '../dist/main/messages.js';
import { decodeKeyBundle } from '../dist/main/sync-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { accountNamespace, accountStateFormat, accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { privateNeedles } from './fixtures/fake-prekey-deps.mjs';
import { alice, bob, cara, extraMemberAcis, groupId, markers, messagesFixture } from './fixtures/messages/harness.mjs';

const { messagesRecordId, readMessagesProgress } = messagesApi;
// MSGR-11.79-DESKTOP: the progress record's namespace (read through the namespace object: the base has none, i.e. 'profile').
const messagesNamespace = messagesApi.messagesNamespace ?? 'profile';
import { messageFrame, peerDevice, strangerAci, textDoc } from './fixtures/messages/peers.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club';
/** Every byte that left this computer (request bodies, paths, socket frames it sent). */
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
const historyWrites = (f) => f.h.puts.filter((p) => p.id.startsWith('search-history-') || p.id === 'chat-activity').length;

test('MSGR-11.122 peer consumption deletes persisted EC record', async (t) => {
  let f = await messagesFixture();
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  const unchanged = (actual, expected, name) => assert.equal(JSON.stringify(actual) === JSON.stringify(expected), true, name);
  const absent = (id) => {
    const state = f.h.store().get('protocol', prekeyStateId);
    assert.equal(state.oneTime.some((k) => k.id === id), false, 'persisted EC private record absent');
    assert.equal(state.unpublished.oneTime.includes(id), false, 'consumed key never pending again');
    assert.equal(f.h.store().get('protocol', usedPrekeysRecordId).oneTime.includes(id), true);
  };
  try {
    const upload = await f.h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId, a1 = f.device(alice, 1);
    assert.equal((await f.h.maintainPrekeys({ now: f.h.clock.now + rotationIntervalMs,
      publisher: { counts: async () => ({ oneTime: 100, pqOneTime: 100 }), publish: async () => ({ ok: true }) } })).ok, true);
    // Establish a different peer session, without consuming any desktop key.
    const b = f.device(bob);
    await f.h.sync.exclusive(async () => {
      const peers = f.peerLayer();
      assert.equal(await peers.install(bob, decodeKeyBundle(Buffer.from(JSON.stringify(b.bundleBody())), b.deviceId)), 'installed');
      const sealed = await peers.seal(bob, b.deviceId, new Uint8Array(Buffer.from('unrelated peer')));
      assert.equal(await b.open(f.me(), sealed.content), 'unrelated peer');
    });
    const before = f.h.store().get('protocol', prekeyStateId);
    // MSGR-11.123: own-device sessions are one inbox/own-session/<deviceId> record each (the earlier map read only).
    const ownSessions = () => [...f.h.live.map((d) => f.h.store().get(ownSessionNamespace, ownSessionRecordId(d.deviceId))), f.h.store().get('protocol', signalSessionsRecordId)];
    const own = ownSessions();
    assert.equal(typeof own[0]?.value, 'string', 'the phone session is stored');
    const unrelatedId = peerStateRecordId('session', `${bob}.${b.deviceId}`);
    const unrelated = f.h.store().get(peerStateNamespace, unrelatedId);
    const privateHalf = Buffer.from(PreKeyRecord.deserialize(new Uint8Array(Buffer.from(before.oneTime.find((k) => k.id === id).record, 'base64'))).privateKey().serialize());
    await a1.installFromUpload(f.me(), upload, f.h.ctx.registrationId);
    const first = await f.frame(a1, textDoc(f.h.clock.now, 'consumption proof'));
    const envelope = JSON.parse(first);
    assert.equal(envelope.type, 'prekey');
    assert.equal(PreKeySignalMessage.deserialize(new Uint8Array(Buffer.from(envelope.content, 'base64'))).preKeyId(), id);
    await f.deliver([first]);
    assert.equal((await f.transcript(ALICE)).some((row) => row.text === 'consumption proof'), true, 'native plaintext reaches production history');
    absent(id);

    await t.test('MSGR-11.122 consumed EC record stays absent after reload (peer)', async () => {
      f = await f.relaunch(); absent(id);
      const after = f.h.store().get('protocol', prekeyStateId);
      unchanged(after.oneTime, before.oneTime.filter((k) => k.id !== id), 'unrelated EC keys preserved');
      for (const field of ['signed', 'lastResort', 'pq', 'nextId']) unchanged(after[field], before[field], `${field} preserved`);
      unchanged(ownSessions(), own, 'own-device sessions unchanged');
      unchanged(f.h.store().get(peerStateNamespace, unrelatedId), unrelated, 'unrelated peer session unchanged');
      assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, privateNeedles([privateHalf])), []);
    });
    await t.test('MSGR-11.122 fresh session cannot reuse consumed EC prekey (peer)', async () => {
      const fresh = peerDevice({ aci: alice, deviceId: 7, identity: a1.identity });
      await fresh.installFromUpload(f.me(), upload, f.h.ctx.registrationId);
      const sealed = await fresh.seal(f.me(), textDoc(f.h.clock.now + 1, 'reused key must fail'));
      const result = await f.h.sync.exclusive(() => messagePeers({ ctx: f.h.context(), store: f.h.store() }).open(alice, fresh.deviceId, sealed.content));
      assert.deepEqual(result, { ok: false, reason: 'decrypt' }, 'pinned valid identity, fresh address and base key, missing EC record');
      absent(id);
    });
    await t.test('MSGR-11.122 consumption preserves unrelated keys and sessions (peer)', async () => {
      await f.deliver([await f.frame(a1, textDoc(f.h.clock.now + 2, 'established session survives'))]);
      assert.equal((await f.transcript(ALICE)).some((row) => row.text === 'established session survives'), true);
      await f.deliver([await f.frame(b, textDoc(f.h.clock.now + 3, 'unrelated session survives'))]);
      assert.equal(f.messages.refusals().decrypt, 0, 'unrelated peer session continues decrypting');
      const fresh = peerDevice({ aci: alice, deviceId: 8, identity: a1.identity });
      await fresh.installFromUpload(f.me(), { ...upload, oneTimePreKeys: upload.oneTimePreKeys.slice(1, 2) }, f.h.ctx.registrationId);
      await f.deliver([await f.frame(fresh, textDoc(f.h.clock.now + 4, 'same last resort with fresh EC'))]);
      assert.equal((await f.transcript(ALICE)).some((row) => row.text === 'same last resort with fresh EC'), true);
      unchanged(f.h.store().get('protocol', prekeyStateId).lastResort, before.lastResort, 'last-resort Kyber remains reusable');
    });
    assert.deepEqual(logged, []);
  } finally { await f.cleanup(); }
});

test('AC1 send: sealed only to the devices of Alice\'s server-corrected set, each decrypts the exact text once; the phone gets its sentSync', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now;
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-lantern-outbound', quoteRef: '' });
    await f.settled('sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    // The first batch addressed the persisted set (device 1); the server's 409 named device 2; the corrected batch addressed both.
    const puts = f.puts(alice);
    assert.deepEqual(puts.map((p) => [p.status, p.body.messages.map((m) => m.destinationDeviceId)]), [[409, [1]], [200, [1, 2]]]);
    assert.ok(puts.every((p) => p.body.timestamp === T && p.body.messages.every((m) => m.type === 'prekey')), 'PreKeySignalMessages at the message timestamp');
    const doc = canonical(textDoc(T, 'quartz-lantern-outbound', { expireTimerSeconds: 3600 }));
    for (const n of [1, 2]) assert.deepEqual(await f.reads(f.device(alice, n)), [{ type: 'prekey', text: doc }], `Alice device ${n} decrypts it`);
    // A device outside the corrected set gets nothing: a third device that never existed for the server is never addressed.
    assert.ok(puts.every((p) => p.body.messages.every((m) => m.destinationDeviceId <= 2)));
    // This account's other devices get the published MSGR-7.3-IOS own copy.
    assert.deepEqual(await f.h.phoneReads(), [canonical({ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: T,
      content: { v: 1, kind: 'text', timestamp: T, body: 'quartz-lantern-outbound', expireTimerSeconds: 3600 } })]);
    const rows = await f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.text, r.outgoing, r.messageRef]), [['quartz-lantern-outbound', true, sent.messageRef]]);
  } finally { await f.cleanup(); }
});

test('AC1 receive renders once: a redelivered guid, the same text re-sent under a new guid and a relaunch replay give one row', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    const first = await f.frame(a1, textDoc(T, 'quartz-lantern-inbound'));
    await f.deliver([first, first]);
    await f.deliver([await f.frame(a1, textDoc(T, 'quartz-lantern-inbound'))]);
    const rows = await f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.text, r.outgoing]), [['quartz-lantern-inbound', false]], 'exactly one row for (Alice, T)');
    const row = (await Promise.all(Array.from({ length: (await f.call('chats.status')).rows }, (_, index) => f.call('chats.list', { index })))).find((r) => r.title === ALICE);
    assert.equal(row.unreadCount, 1, 'counted once');
    assert.equal(f.decrypts.length, 2, 'the duplicate guid was never handed to the decryptor');
    g = await f.relaunch();
    assert.deepEqual(g.decrypts, [], 'the relaunch replays nothing the cursor already passed');
    assert.deepEqual((await g.transcript(ALICE)).map((r) => r.text), ['quartz-lantern-inbound']);
  } finally { await g.cleanup(); }
});

test('AC1 authorization before decryption: own aci, a blocked requester, a stranger and a non-member group sender are refused undecrypted, writing nothing', async () => {
  const f = await messagesFixture();
  try {
    const caraDevice = peerDevice({ aci: cara }), stranger = peerDevice({ aci: strangerAci() }), T = f.h.clock.now;
    for (const d of [caraDevice, stranger]) await f.pairWith(d);
    const record = () => JSON.stringify(f.h.store().get(messagesNamespace, messagesRecordId) ?? null), before = { record: record(), writes: historyWrites(f) };
    await f.deliver([await f.frame(caraDevice, textDoc(T, 'blocked words')), await f.frame(stranger, textDoc(T, 'stranger words')),
      await f.frame(stranger, textDoc(T, 'own words'), { sourceAci: f.h.ctx.aci, sourceDeviceId: 1 }),
      messageFrame({ type: 'ciphertext', sourceAci: stranger.aci, sourceDeviceId: 1, timestamp: T, content: 'AAAA', groupId })]);
    const refusals = f.messages.refusals();
    assert.deepEqual([refusals.blocked, refusals['unknown-sender'], refusals['foreign-sender']], [1, 2, 1]);
    assert.deepEqual(f.decrypts, [], 'nothing was decrypted');
    assert.deepEqual([record(), historyWrites(f)], [before.record, before.writes], 'no history, activity or progress write');
  } finally { await f.cleanup(); }
});

// The two block signals authorize() refuses a received text on, each set alone in the real store (a blockSync sets both).
const blockedBy = {
  'the account-state key block:<aci> (blockSync)': async (store, aci) => {
    const state = store.get(accountNamespace, accountStateRecordId) ?? { format: accountStateFormat, versions: {} };
    await store.put(accountNamespace, accountStateRecordId, { ...state, versions: { ...state.versions, [`block:${aci}`]: [1, '1'] } });
  },
  'the synced direct conversation\'s blocked flag': async (store, aci) => {
    const applied = readApplied(store);
    await store.put(syncNamespace, linkedStateRecordId, { ...applied, conversations: applied.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === aci ? { ...c, blocked: true } : c)) });
  },
};
for (const [how, block] of Object.entries(blockedBy)) {
  test(`AC1 a blocked direct contact is never sent to, blocked by ${how}: unsupported, no request, write or sentSync`, async () => {
    const f = await messagesFixture();
    try {
      const ref = await f.ref(ALICE);
      await block(f.h.store(), alice);
      await f.settled('blocked');
      const before = { requests: f.h.requests.length, puts: f.h.puts.length, unsupported: f.messages.refusals().unsupported ?? 0 };
      const answer = await f.call('messages.send', { ref, text: 'to a blocked peer', quoteRef: '' });
      await f.settled('refused send');
      assert.deepEqual([answer.sent, answer.state, answer.messageRef], [false, 'unsupported', '']);
      assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts], 'no bundle GET, outbox entry, history, activity or draft write');
      assert.deepEqual(f.puts(alice), [], 'nothing addressed to the blocked peer');
      assert.deepEqual(await f.h.phoneReads(), [], 'no sentSync');
      assert.equal(f.messages.refusals().unsupported, before.unsupported + 1);
    } finally { await f.cleanup(); }
  });
}

test('AC1 a changed identity under a pinned peer is refused as identity, tampered ciphertext as decrypt: two distinct refusals, nothing stored', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 10_000;
    // This computer starts the session from Alice's bundle (pinning her identity); her reply is then a SignalMessage.
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'hello Alice', quoteRef: '' });
    await f.settled('sent'); await f.reads(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'pins the identity'))]);
    const impostor = peerDevice({ aci: alice, deviceId: 3 });
    await f.pairWith(impostor);
    const genuine = JSON.parse(await f.frame(a1, textDoc(T + 1, 'tampered words')));
    assert.equal(genuine.type, 'ciphertext');
    // The SignalMessage's last 8 bytes are its MAC: one flipped bit there must fail authentication.
    const bytes = Buffer.from(genuine.content, 'base64'); bytes[bytes.length - 1] ^= 0x01;
    await f.deliver([await f.frame(impostor, textDoc(T + 2, 'impostor words')), JSON.stringify({ ...genuine, content: bytes.toString('base64') })]);
    const refusals = f.messages.refusals();
    assert.deepEqual([refusals.identity, refusals.decrypt], [1, 1], JSON.stringify(refusals));
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.text), ['pins the identity', 'hello Alice']);
  } finally { await f.cleanup(); }
});

test('AC1 group receive: a member\'s 1:1 sender-key hand-off, then its group message lands once in the group chat', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), T = f.h.clock.now;
    await f.pairWith(b);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    const content = await b.groupSeal(groupId, textDoc(T, 'quartz-lantern-group'));
    const frame = messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content, groupId });
    await f.deliver([frame, frame]);
    assert.deepEqual((await f.transcript(GROUP)).map((r) => [r.text, r.outgoing]), [['quartz-lantern-group', false]]);
    assert.ok(f.decrypts.some((d) => d.group === true && d.aci === bob));
  } finally { await f.cleanup(); }
});

test('AC1 a group member blocked only by its synced direct conversation\'s flag has its group text refused undecrypted, writing nothing', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), T = f.h.clock.now, store = f.h.store();
    await f.pairWith(b);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    // The phone's snapshot carries a direct conversation with Bob, blocked (its flag only: no block:<aci> account-state key).
    const applied = readApplied(store), template = applied.conversations.find((c) => c.kind === 'direct');
    await store.put(syncNamespace, linkedStateRecordId, { ...applied, conversations: [...applied.conversations, { ...template, id: 'conv-bob-direct', recipientAci: bob, blocked: true }] });
    const record = () => JSON.stringify(store.get(messagesNamespace, messagesRecordId) ?? null), before = { record: record(), writes: historyWrites(f), decrypts: f.decrypts.length, blocked: f.messages.refusals().blocked ?? 0 };
    const content = await b.groupSeal(groupId, textDoc(T, 'blocked group words'));
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content, groupId })]);
    assert.equal(f.messages.refusals().blocked, before.blocked + 1, 'refused as blocked');
    assert.equal(f.decrypts.length, before.decrypts, 'nothing was decrypted');
    assert.deepEqual([record(), historyWrites(f)], [before.record, before.writes], 'no history, activity or progress write');
    assert.deepEqual(await f.transcript(GROUP), []);
  } finally { await f.cleanup(); }
});

test('AC1 group send: this device\'s sender key reaches each member device 1:1 first, then ONE group batch only member devices open', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), a1 = f.device(alice, 1), own = f.h.ctx.aci, T = f.h.clock.now, earlier = f.h.requests.length;
    const sent = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-lantern-to-group', quoteRef: '' });
    await f.settled('group send');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    // The hand-off left 1:1 to Bob (a PreKeySignalMessage from a session installed from his bundle), before the group batch.
    assert.deepEqual(f.puts(bob).map((p) => [p.status, p.body.messages.map((m) => [m.destinationDeviceId, m.type])]), [[200, [[1, 'prekey']]]]);
    const order = f.h.requests.slice(earlier).filter((r) => r.method === 'PUT').map((r) => r.path);
    // MSGR-6.20-DESKTOP: after the accepted batch, ONE own-aci sentSync entry for the phone (never a 1:1 copy to Bob).
    assert.deepEqual(order, [`/v1/messages/${bob}`, `/v1/groups/${groupId}/messages`, `/v1/messages/${own}`]);
    // ONE batch: every device of every active member (the phone too, as the server requires; this computer omitted), the
    // same sender-key ciphertext for each, at the message timestamp.
    const [batch, ...more] = f.groupPuts();
    assert.deepEqual(more, []);
    assert.equal(batch.status, 200);
    assert.equal(batch.body.timestamp, T);
    assert.deepEqual(batch.body.messages.map((m) => [m.destinationAci, m.destinationDeviceId, m.type]).sort(), [[bob, 1, 'ciphertext'], [own, 1, 'ciphertext']].sort());
    assert.equal(new Set(batch.body.messages.map((m) => m.content)).size, 1, 'groupEncrypt-ed once');
    const doc = canonical(textDoc(T, 'quartz-lantern-to-group', { expireTimerSeconds: 86400 }));
    assert.deepEqual(await f.groupReads(b), { handoffs: ['prekey'], texts: [doc] }, 'Bob (a member) opens it once');
    // Not authorized: Alice is no member: nothing addressed to her, and the group ciphertext does not open without the hand-off.
    assert.deepEqual(f.puts(alice), []);
    await assert.rejects(a1.groupOpen(f.me(), batch.body.messages[0].content));
    // MSGR-6.20-DESKTOP (flipped from the named gap): the phone gets the published group sentSync, with the groupId and no destinationAci.
    assert.deepEqual(await f.h.phoneReads(), [canonical({ v: 1, kind: 'sentSync', groupId, timestamp: T,
      content: { v: 1, kind: 'text', timestamp: T, body: 'quartz-lantern-to-group', expireTimerSeconds: 86400 } })]);
    assert.deepEqual((await f.transcript(GROUP)).map((r) => [r.text, r.outgoing, r.messageRef]), [['quartz-lantern-to-group', true, sent.messageRef]]);
    // A second text reuses the held sender key: no second hand-off, one more batch Bob opens (the chain moves).
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'second to group', quoteRef: '' });
    await f.settled('second group send');
    assert.equal(f.puts(bob).length, 1, 'no second hand-off');
    assert.deepEqual((await f.groupReads(b)).texts, [canonical(textDoc(T + 1000, 'second to group', { expireTimerSeconds: 86400 }))]);
  } finally { await f.cleanup(); }
});

test('AC1 group send corrected by the server: a synced member\'s device (409) gets the hand-off and the batch; an aci the synced group lacks never does; a re-registered device (410) is re-handed-off', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, T = f.h.clock.now, label = (m) => `${m.destinationAci === own ? 'own' : m.destinationAci === bob ? 'bob' : 'alice'}.${m.destinationDeviceId}`;
    // The relay claims Alice (no member of the synced group) is in the roster, and Bob has a second device.
    f.accounts.get(bob).push(peerDevice({ aci: bob, deviceId: 2, identity: f.device(bob).identity }));
    f.rosters.set(groupId, [own, bob, alice]);
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'hello all', quoteRef: '' });
    await f.settled('corrected group send');
    const first = f.groupPuts();
    assert.ok(first.length >= 2 && first.every((p) => p.status === 409), JSON.stringify(first.map((p) => p.status)));
    assert.deepEqual(first.at(-1).body.messages.map(label).sort(), ['bob.1', 'bob.2', 'own.1'], 'the member device the 409 named was added');
    // Alice is never handed this device's sender key, never fetched and never addressed: the relay cannot enrol a reader.
    assert.deepEqual(f.puts(alice), []);
    assert.equal(first.some((p) => p.body.messages.some((m) => m.destinationAci === alice)), false);
    assert.equal(f.h.requests.some((r) => r.path.startsWith(`/v1/keys/${alice}/`)), false, 'no bundle fetched for a non-member');
    // The server's roster agrees with the synced group again: the next send reaches every member device.
    f.rosters.set(groupId, [own, bob]);
    f.h.clock.now += 500;
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'hello all', quoteRef: '' });
    await f.settled('agreed group send');
    assert.deepEqual(f.groupPuts().slice(first.length).map((p) => [p.status, p.body.messages.map(label).sort()]), [[200, ['bob.1', 'bob.2', 'own.1']]]);
    const later = canonical(textDoc(T + 500, 'hello all', { expireTimerSeconds: 86400 }));
    for (const d of [f.device(bob, 1), f.device(bob, 2)]) assert.deepEqual((await f.groupReads(d)).texts, [later], `${d.aci}.${d.deviceId} opens it once`);
    // Bob re-registers device 1 (new registration id, new prekeys, same account identity): the batch is answered 410, his
    // session is re-installed from the new bundle, he is handed the sender key again, and the corrected batch reaches him.
    const reborn = peerDevice({ aci: bob, deviceId: 1, identity: f.device(bob).identity, registrationId: 9001 }), done = f.groupPuts().length;
    f.accounts.get(bob)[0] = reborn;
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'after reinstall', quoteRef: '' });
    await f.settled('stale group send');
    assert.deepEqual(f.groupPuts().slice(done).map((p) => p.status), [410, 200]);
    const after = await f.groupReads(reborn);
    assert.deepEqual([after.handoffs, after.texts], [['prekey'], [canonical(textDoc(T + 1500, 'after reinstall', { expireTimerSeconds: 86400 }))]]);
  } finally { await f.cleanup(); }
});

test('AC1 group send offline: the text waits in the encrypted record and leaves once, hand-off first, on the next authenticated connect', async () => {
  const f = await messagesFixture();
  try {
    f.h.network.down = true; f.h.disconnect();
    const waiting = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'offline to group', quoteRef: '' });
    await f.settled('offline group send');
    assert.deepEqual([waiting.sent, waiting.state, f.groupPuts().length], [true, 'waiting', 0]);
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200]);
    assert.equal((await f.groupReads(f.device(bob))).texts.length, 1);
    await f.h.reconnect(); await f.settled('again');
    assert.equal(f.groupPuts().length, 1, 'sent once');
  } finally { await f.cleanup(); }
});

// messages.ts bundleConcurrency / offlineRetryMs (read through the namespace so this file still loads against an older build).
const WINDOW = messagesApi.bundleConcurrency ?? 8, COOL_DOWN = messagesApi.offlineRetryMs ?? 30_000;
/** The synced group's active members other than this account, in the order a group send hands them the sender key. */
const othersInGroup = (f) => readApplied(f.h.store()).groups.find((g) => g.groupId === groupId).members
  .filter((m) => m.role !== 'pending' && m.aci !== f.h.ctx.aci).map((m) => m.aci);

test('AC1 group send to a large roster keeps at most bundleConcurrency key-bundle fetches in flight (RED against the unbounded prefetch)', async () => {
  const f = await messagesFixture({ extraMembers: 60 });
  try {
    assert.equal(WINDOW, 8);
    const sent = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'to a large group', quoteRef: '' });
    await f.settled('large group send');
    assert.equal(sent.state, 'queued');
    assert.ok(f.fetches.calls > 60, `every member device's bundle was fetched (${f.fetches.calls})`);
    assert.ok(f.fetches.peak <= WINDOW, `peak in-flight bundle fetches ${f.fetches.peak} <= ${WINDOW}`);
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200]);
    assert.equal((await f.groupReads(f.device(extraMemberAcis(60).at(-1)))).texts.length, 1, 'the last member opens it');
  } finally { await f.cleanup(); }
});

test('AC1 an unreachable member costs at most one window of bundles, and the retained group text does not refetch on every 200 until its cool-down passed (RED against the per-200 burst)', async () => {
  // Reconnect installs the remaining 50+ real peer sessions and seals their hand-offs. This is a stall bound;
  // concurrency, fetch count and cool-down behavior below are measured independently of host wall-clock load.
  const f = await messagesFixture({ extraMembers: 60, settleMs: 180_000 });
  try {
    const k = 10, victim = othersInGroup(f)[k], victimDevices = f.accounts.get(victim);
    f.accounts.delete(victim); // GET /v1/keys/<victim>/1 now fails (404): the member is unreachable
    const waiting = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'one member unreachable', quoteRef: '' });
    await f.settled('send with an unreachable member');
    assert.equal(waiting.state, 'waiting');
    // Members 0..k-1 were handed off (k fetches), the victim's failed, and at most one window ahead was fetched unused;
    // the 200 answers to those k hand-offs arrived after the failure and refetched nothing.
    const seen = f.fetches.calls;
    assert.ok(seen <= k + WINDOW, `${seen} fetches <= ${k + WINDOW}, not the whole roster`);
    // Two more 200 answers inside the cool-down: no second burst.
    for (const n of [1, 2]) f.messages.answered({ id: `message-probe-${n}`, destinationAci: alice }, { kind: 'sent' });
    await f.settled('200s inside the cool-down');
    assert.equal(f.fetches.calls, seen, 'no refetch inside the cool-down');
    // Once the cool-down passed, the next 200 retries it (and stops at the same member again).
    f.h.clock.now += COOL_DOWN + 1;
    f.messages.answered({ id: 'message-probe-3', destinationAci: alice }, { kind: 'sent' });
    await f.settled('200 after the cool-down');
    assert.ok(f.fetches.calls > seen, 'retried after the cool-down');
    assert.deepEqual(f.groupPuts(), [], 'nothing sent while a member is unreachable');
    // The member is reachable again and the computer reconnects: the reconnect retries at once and the text leaves.
    f.accounts.set(victim, victimDevices);
    await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.161 N3 a text\'s relay 200 drains the retained queue while its history re-seal is still held (RED against ack-before-drain on the lane)', async () => {
  const f = await messagesFixture();
  let releaseAck = () => {}, gate;
  try {
    const victim = othersInGroup(f)[0], victimDevices = f.accounts.get(victim);
    f.accounts.delete(victim);
    assert.equal((await f.call('messages.send', { ref: await f.ref(GROUP), text: 'retained behind an ack', quoteRef: '' })).state, 'waiting');
    await f.settled('group text retained');
    assert.deepEqual(f.groupPuts(), []);
    f.accounts.set(victim, victimDevices); f.h.clock.now += COOL_DOWN + 1;
    // Hold the acknowledged text's history read + re-seal (search.ts markSent), as a slow segment validation would.
    const history = f.h.search, acks = [], held = new Promise((resolve) => { releaseAck = resolve; });
    let entered; const reached = new Promise((resolve) => { entered = resolve; });
    f.h.search = { ...history, markSent: async (...args) => { acks.push(args); entered(); await held; return history.markSent(...args); } };
    gate = f.h.holdNextPut(`/v1/groups/${groupId}/messages`);
    f.messages.answered({ id: `message-${f.h.clock.now}-1`, destinationAci: alice }, { kind: 'sent' });
    await within(reached, 'the relay 200 reached the history acknowledgement', 20_000);
    await within(gate.entered, 'the retained group text reached the relay while the acknowledgement is held', 20_000);
    assert.equal(acks.length, 1, 'the acknowledgement is still the one in flight');
    gate.release(); releaseAck(); await f.settled('drain and acknowledgement settled');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200], 'the retained text left once');
    assert.equal(acks.length, 2, 'then the group text\'s own relay 200 acknowledged it (each text once, by its 200)');
  } finally { gate?.release(); releaseAck(); await f.cleanup(); }
});

test('AC1 persists encrypted and the relay holds no plaintext or key: byte scans of the store and of everything sent', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-scan-control-'));
  try {
    const a1 = f.device(alice, 1), b = f.device(bob), T = f.h.clock.now;
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-lantern-outbound', quoteRef: '' });
    await f.pairWith(a1); await f.pairWith(b);
    await f.deliver([await f.frame(a1, textDoc(T, 'quartz-lantern-inbound')), await f.frame(b, await b.distribution(groupId))]);
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, groupId, content: await b.groupSeal(groupId, textDoc(T, 'quartz-lantern-group')) })]);
    await f.call('drafts.set', { ref: await f.ref(ALICE), text: 'quartz-lantern-draft' });
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-lantern-to-group', quoteRef: '' });
    await f.settled('everything written');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200], 'the group send left (as sender-key ciphertext only)');
    assert.equal((await f.transcript(ALICE)).length, 2);
    const pair = f.h.ctx.identityKeyPair();
    // The scanner is proven on a deliberately poisoned control directory first.
    await writeFile(join(control, 'plain.bin'), Buffer.concat([Buffer.from(markers[0]), pair]));
    assert.equal((await scanForSecrets(control, [markers[0], pair])).length, 2, 'canary: the scanner finds planted plaintext and key bytes');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [...markers, pair]), [], 'no message, draft or key bytes at rest');
    const sent = egress(f);
    for (const needle of [...markers, pair.toString('base64')]) assert.equal(sent.includes(needle), false, needle);
    // Bundles fetched carry public halves only (msgr-server's shape: no private field exists in it).
    assert.ok(f.h.requests.filter((r) => r.method === 'GET').every((r) => r.body === null));
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('AC1 a group envelope opens only under the group it is tagged with: a member\'s ciphertext for another group, re-tagged by the relay, is refused', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), T = f.h.clock.now, other = '55555555-5555-4555-8555-555555555555';
    await f.pairWith(b);
    // Bob's sender key for ANOTHER group he shares with this computer is held (stored through the production peer layer).
    assert.equal(await f.peerLayer().distribution(bob, 1, other, (await b.distribution(other)).distributionMessage), true);
    const content = await b.groupSeal(other, textDoc(T, 'retagged words'));
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content, groupId })]);
    assert.deepEqual((await f.transcript(GROUP)).map((r) => r.text), [], 'nothing recorded under the relay\'s tag');
    assert.equal(f.messages.refusals().decrypt, 1);
  } finally { await f.cleanup(); }
});

test('AC1 a sender-key hand-off is stored only for a synced, unblocked group the sender is an active member of', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), other = '55555555-5555-4555-8555-555555555555';
    await f.pairWith(b);
    await f.deliver([await f.frame(b, await b.distribution(other))]);
    const senderKey = (gid) => f.h.store().get(peerStateNamespace, peerStateRecordId('sender-key', `${bob}.1.${gid}`));
    assert.equal(senderKey(other), undefined, 'no sender key stored for a group this computer does not have');
    assert.equal(f.messages.refusals()['unknown-sender'], 1);
    await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    assert.equal(senderKey(groupId)?.format, peerStateFormat, 'the member\'s hand-off for the synced group is stored');
  } finally { await f.cleanup(); }
});

test('AC1 a retained text that can never go (the peer\'s identity changed) is retired, so the texts behind it still leave', async () => {
  const f = await messagesFixture({ aliceDevices: 1 });
  try {
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'pins her identity', quoteRef: '' });
    await f.settled('pinned');
    // Alice reinstalls under a NEW identity key: the 410 re-install meets the pinned key, so this text is retained.
    f.accounts.set(alice, [peerDevice({ aci: alice, deviceId: 1, registrationId: 9002 })]);
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'to the new install', quoteRef: '' });
    await f.settled('identity refused');
    assert.ok(f.messages.refusals()['foreign-identity'] >= 1);
    // A group text queued offline waits BEHIND it.
    f.h.network.down = true; f.h.disconnect();
    f.h.clock.now += 1000;
    assert.equal((await f.call('messages.send', { ref: await f.ref(GROUP), text: 'behind the stuck one', quoteRef: '' })).state, 'waiting');
    await f.settled('offline group send');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200], 'the group text left despite the stuck one ahead of it');
    const fetches = () => f.h.requests.filter((r) => r.method === 'GET' && r.path.startsWith(`/v1/keys/${alice}/`)).length, seen = fetches();
    await f.h.reconnect(); await f.settled('again');
    assert.equal(fetches(), seen, 'the retired text is not re-fetched on every reconnect');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, []);
  } finally { await f.cleanup(); }
});

test('AC1 offline: a text waits sealed-to-nobody in the encrypted record and leaves once on the next authenticated connect', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now;
    f.h.network.down = true; f.h.disconnect();
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'offline words', quoteRef: '' });
    await f.settled('offline send');
    assert.deepEqual([sent.sent, sent.state], [true, 'waiting']);
    assert.deepEqual(f.puts(alice), [], 'nothing reached the relay');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.text), ['offline words'], 'shown at once');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    const doc = canonical(textDoc(T, 'offline words', { expireTimerSeconds: 3600 }));
    assert.deepEqual((await f.reads(f.device(alice, 1))).map((d) => d.text), [doc]);
    await f.h.reconnect(); await f.settled('again');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, 1, 'sent once');
  } finally { await f.cleanup(); }
});

/** The production peer layer (link-native peerSessions) over a real encrypted store, every put recorded with its size. */
async function peerLayerOver(s) {
  const puts = [], me = randomUUID();
  const store = { get: (ns, id) => s.store.get(ns, id), put: (ns, id, v) => { puts.push({ ns, id, bytes: JSON.stringify(v).length }); return s.store.put(ns, id, v); } };
  const layer = peerSessions({ aci: me, deviceId: 2, registrationId: 4242, identityKeyPair: Buffer.from(IdentityKeyPair.generate().serialize()), store });
  return { layer, puts, me };
}
const bundleOf = (p) => decodeKeyBundle(new Uint8Array(Buffer.from(JSON.stringify(p.bundleBody()))), p.deviceId);

test('peer state write cost is flat: each session, identity and sender-key save seals ONE small inbox record, never the protocol namespace, however many peers (RED against one rewritten protocol map)', async () => {
  const s = await freshStore();
  try {
    const { layer, puts, me } = await peerLayerOver(s), per = [], acis = [];
    for (let n = 0; n < 24; n++) {
      const p = peerDevice({ aci: randomUUID() }), before = puts.length;
      acis.push(p.aci);
      assert.equal(await layer.install(p.aci, bundleOf(p)), 'installed');
      const sealed = await layer.seal(p.aci, 1, Buffer.alloc(160));
      assert.ok(sealed, `sealed to peer ${n}`);
      assert.equal(await p.open({ aci: me, deviceId: 2 }, sealed.content), '', 'the peer decrypts it');
      assert.ok(await layer.ownDistribution(randomUUID()), 'a sender key for one more group');
      per.push(puts.slice(before));
    }
    assert.deepEqual(puts.filter((p) => p.ns !== 'inbox').map((p) => `${p.ns}/${p.id}`), [], 'no peer save re-seals the protocol namespace (linked identity, prekeys, own sessions)');
    const largest = (list) => Math.max(...list.map((p) => p.bytes));
    assert.ok(largest(per.at(-1)) <= 2 * largest(per[0]), `the 24th peer's largest write (${largest(per.at(-1))} B) is no bigger than the first's (${largest(per[0])} B)`);
    const reopened = await s.reopen();
    assert.equal(reopened.ok, true);
    const again = peerSessions({ aci: me, deviceId: 2, registrationId: 4242, identityKeyPair: Buffer.from(IdentityKeyPair.generate().serialize()), store: reopened.store });
    for (const aci of [acis[0], acis.at(-1)]) assert.equal(await again.hasSession(aci, 1), true, 'the sessions survive a restart');
    reopened.store.close();
  } finally { await s.cleanup(); }
});

test('peer state from the single-record layout (protocol/peer-sessions, peer-identities) is still read, and a new save never rewrites it', async () => {
  const native = await import('../dist/main/link-native.js');
  const s = await freshStore();
  try {
    const { layer, me } = await peerLayerOver(s), p = peerDevice({ aci: randomUUID() });
    assert.equal(await layer.install(p.aci, bundleOf(p)), 'installed');
    const session = s.store.get(native.peerStateNamespace, native.peerStateRecordId('session', `${p.aci}.1`));
    const identity = s.store.get(native.peerStateNamespace, native.peerStateRecordId('identity', p.aci));
    assert.equal(session?.format, native.peerStateFormat);
    const legacy = await freshStore();
    try {
      await legacy.store.put('protocol', native.peerSessionsRecordId, { format: native.peerSessionsFormat, sessions: { [`${p.aci}.1`]: session.value } });
      await legacy.store.put('protocol', native.peerIdentitiesRecordId, { format: native.peerIdentitiesFormat, identities: { [p.aci]: identity.value } });
      const pinned = peerSessions({ aci: me, deviceId: 2, registrationId: 4242, identityKeyPair: Buffer.from(IdentityKeyPair.generate().serialize()), store: legacy.store });
      assert.equal(await pinned.hasSession(p.aci, 1), true, 'a legacy session is found');
      assert.equal(await pinned.install(p.aci, bundleOf(peerDevice({ aci: p.aci }))), 'foreign-identity', 'a legacy pinned identity still refuses another key');
      assert.ok(await pinned.seal(p.aci, 1, Buffer.alloc(160)), 'sealing over a legacy session works');
      assert.deepEqual(Object.keys(legacy.store.get('protocol', native.peerSessionsRecordId).sessions), [`${p.aci}.1`], 'the legacy map is left as found');
    } finally { await legacy.cleanup(); }
  } finally { await s.cleanup(); }
});
