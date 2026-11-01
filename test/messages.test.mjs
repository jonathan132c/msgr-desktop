// MSGR-14.1-DESKTOP AC1 through the production path: linked desktop + phone + other accounts (Alice on two devices, Bob,
// a blocked requester, strangers) over real libsignal on every end, the real encrypted store, outbox, delivery session,
// initial/account sync, chat list and search writers, and the production dispatcher (fixtures/messages/harness.mjs). Only
// the network edge and the clock are controlled. Every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { messagesRecordId } from '../dist/main/messages.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, bob, cara, groupId, markers, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, peerDevice, strangerAci, textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club';
/** Every byte that left this computer (request bodies, paths, socket frames it sent). */
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
const historyWrites = (f) => f.h.puts.filter((p) => p.id.startsWith('search-history-') || p.id === 'chat-activity').length;

test('AC1 send: sealed only to the devices of Alice\'s server-corrected set, each decrypts the exact text once; the phone gets its sentSync', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now;
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-lantern-outbound' });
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
    const record = () => JSON.stringify(f.h.store().get('profile', messagesRecordId) ?? null), before = { record: record(), writes: historyWrites(f) };
    await f.deliver([await f.frame(caraDevice, textDoc(T, 'blocked words')), await f.frame(stranger, textDoc(T, 'stranger words')),
      await f.frame(stranger, textDoc(T, 'own words'), { sourceAci: f.h.ctx.aci, sourceDeviceId: 1 }),
      messageFrame({ type: 'ciphertext', sourceAci: stranger.aci, sourceDeviceId: 1, timestamp: T, content: 'AAAA', groupId })]);
    const refusals = f.messages.refusals();
    assert.deepEqual([refusals.blocked, refusals['unknown-sender'], refusals['foreign-sender']], [1, 2, 1]);
    assert.deepEqual(f.decrypts, [], 'nothing was decrypted');
    assert.deepEqual([record(), historyWrites(f)], [before.record, before.writes], 'no history, activity or progress write');
  } finally { await f.cleanup(); }
});

test('AC1 a changed identity under a pinned peer is refused as identity, tampered ciphertext as decrypt: two distinct refusals, nothing stored', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 10_000;
    // This computer starts the session from Alice's bundle (pinning her identity); her reply is then a SignalMessage.
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'hello Alice' });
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

test('AC1 group send: this device\'s sender key reaches each member device 1:1 first, then ONE group batch only member devices open', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), a1 = f.device(alice, 1), own = f.h.ctx.aci, T = f.h.clock.now, earlier = f.h.requests.length;
    const sent = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-lantern-to-group' });
    await f.settled('group send');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    // The hand-off left 1:1 to Bob (a PreKeySignalMessage from a session installed from his bundle), before the group batch.
    assert.deepEqual(f.puts(bob).map((p) => [p.status, p.body.messages.map((m) => [m.destinationDeviceId, m.type])]), [[200, [[1, 'prekey']]]]);
    const order = f.h.requests.slice(earlier).filter((r) => r.method === 'PUT').map((r) => r.path);
    assert.deepEqual(order, [`/v1/messages/${bob}`, `/v1/groups/${groupId}/messages`]);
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
    // Named gap: no group sentSync exists in the published inventory, so the phone gets no own copy.
    assert.deepEqual(await f.h.phoneReads(), []);
    assert.deepEqual((await f.transcript(GROUP)).map((r) => [r.text, r.outgoing, r.messageRef]), [['quartz-lantern-to-group', true, sent.messageRef]]);
    // A second text reuses the held sender key: no second hand-off, one more batch Bob opens (the chain moves).
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'second to group' });
    await f.settled('second group send');
    assert.equal(f.puts(bob).length, 1, 'no second hand-off');
    assert.deepEqual((await f.groupReads(b)).texts, [canonical(textDoc(T + 1000, 'second to group', { expireTimerSeconds: 86400 }))]);
  } finally { await f.cleanup(); }
});

test('AC1 group send corrected by the server: a member the snapshot lacked (409) gets the hand-off and the batch; a re-registered device (410) is re-handed-off', async () => {
  const f = await messagesFixture();
  try {
    const own = f.h.ctx.aci, T = f.h.clock.now;
    f.rosters.set(groupId, [own, bob, alice]);
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'hello all' });
    await f.settled('corrected group send');
    assert.deepEqual(f.groupPuts().map((p) => [p.status, p.body.messages.map((m) => `${m.destinationAci === own ? 'own' : m.destinationAci === bob ? 'bob' : 'alice'}.${m.destinationDeviceId}`).sort()]),
      [[409, ['bob.1', 'own.1']], [200, ['alice.1', 'alice.2', 'bob.1', 'own.1']]]);
    const doc = canonical(textDoc(T, 'hello all', { expireTimerSeconds: 86400 }));
    for (const d of [f.device(alice, 1), f.device(alice, 2), f.device(bob)]) assert.deepEqual((await f.groupReads(d)).texts, [doc], `${d.aci}.${d.deviceId} opens it once`);
    // Bob re-registers device 1 (new registration id, new prekeys, same account identity): the batch is answered 410, his
    // session is re-installed from the new bundle, he is handed the sender key again, and the corrected batch reaches him.
    const reborn = peerDevice({ aci: bob, deviceId: 1, identity: f.device(bob).identity, registrationId: 9001 });
    f.accounts.get(bob)[0] = reborn;
    f.h.clock.now += 1000;
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'after reinstall' });
    await f.settled('stale group send');
    assert.deepEqual(f.groupPuts().slice(2).map((p) => p.status), [410, 200]);
    const after = await f.groupReads(reborn);
    assert.deepEqual([after.handoffs, after.texts], [['prekey'], [canonical(textDoc(T + 1000, 'after reinstall', { expireTimerSeconds: 86400 }))]]);
  } finally { await f.cleanup(); }
});

test('AC1 group send offline: the text waits in the encrypted record and leaves once, hand-off first, on the next authenticated connect', async () => {
  const f = await messagesFixture();
  try {
    f.h.network.down = true; f.h.disconnect();
    const waiting = await f.call('messages.send', { ref: await f.ref(GROUP), text: 'offline to group' });
    await f.settled('offline group send');
    assert.deepEqual([waiting.sent, waiting.state, f.groupPuts().length], [true, 'waiting', 0]);
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.groupPuts().map((p) => p.status), [200]);
    assert.equal((await f.groupReads(f.device(bob))).texts.length, 1);
    await f.h.reconnect(); await f.settled('again');
    assert.equal(f.groupPuts().length, 1, 'sent once');
  } finally { await f.cleanup(); }
});

test('AC1 persists encrypted and the relay holds no plaintext or key: byte scans of the store and of everything sent', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-scan-control-'));
  try {
    const a1 = f.device(alice, 1), b = f.device(bob), T = f.h.clock.now;
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-lantern-outbound' });
    await f.pairWith(a1); await f.pairWith(b);
    await f.deliver([await f.frame(a1, textDoc(T, 'quartz-lantern-inbound')), await f.frame(b, await b.distribution(groupId))]);
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, groupId, content: await b.groupSeal(groupId, textDoc(T, 'quartz-lantern-group')) })]);
    await f.call('drafts.set', { ref: await f.ref(ALICE), text: 'quartz-lantern-draft' });
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-lantern-to-group' });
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

test('AC1 offline: a text waits sealed-to-nobody in the encrypted record and leaves once on the next authenticated connect', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now;
    f.h.network.down = true; f.h.disconnect();
    const sent = await f.call('messages.send', { ref: await f.ref(ALICE), text: 'offline words' });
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
