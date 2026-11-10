// MSGR-14.5-DESKTOP AC1 + AC2 through the production path: messages.react through the production dispatcher -> reactions-boundary.ts
// -> messages.ts react() -> reactions.ts sendReaction() -> search.ts reactToMessage() over the real encrypted store (applied
// locally first) -> the sealed content-schema `reaction` document through the real outbox / delivery session to Alice's
// real-libsignal devices, and the published sentSync reaction through account-sync.ts to the real-libsignal phone
// (fixtures/messages/harness.mjs). The receive side is real libsignal frames from Alice through authorize-before-decrypt, and
// the phone's sentSync reactions through the account-state reducer. Only the network edge and the clock are controlled
// (f.h.clock.now is every module's injected `now`); every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatRef } from '../dist/main/chats.js';
import { messagesRecordId } from '../dist/main/messages.js';
import { historyRecordId, manifestRecordId, messageRef, searchNamespace } from '../dist/main/search.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, bob, cara, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
const reactionDoc = (timestamp, targetTimestamp, targetAuthorAci, emoji, remove = false) => ({ v: 1, kind: 'reaction', timestamp, targetTimestamp, targetAuthorAci, emoji, remove });
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
/** What a row shows of its reactions (messages.list: the summary, never who). */
const shown = (rows) => rows.map((r) => [r.text, r.reactions]);
/** Every sealed history record (manifest + segments) and the account state, decrypted: byte-compared to prove "nothing written". */
function stateOf(f) {
  const store = f.h.store(), manifest = store.get(searchNamespace, manifestRecordId);
  const segments = (manifest?.conversations ?? []).flatMap((c, n) => Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s))));
  return JSON.stringify({ manifest, segments, account: store.get('profile', 'account-state') });
}
/** Alice's synced chat without its disappearing timer (the retained vector sets 1 h). */
async function untimed(f) {
  const store = f.h.store(), a = readApplied(store);
  await store.put(syncNamespace, linkedStateRecordId, { ...a, conversations: a.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === alice ? { ...c, timerSeconds: 0 } : c)) });
  await f.settled('untimed');
}
/** Sends `text` to Alice at the controlled now; both of her devices and the phone read what it produced (their ratchets move). */
async function sendToAlice(f, text) {
  const ref = await f.ref(ALICE), T = f.h.clock.now, answer = await f.call('messages.send', { ref, text, quoteRef: '' });
  await f.settled('sent');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  await f.h.phoneReads();
  return { ref, T, messageRef: answer.messageRef };
}
const react = (f, ref, messageRef, emoji, remove = false) => f.call('messages.react', { ref, messageRef, emoji, remove });

test('AC1 add / change / remove: each Alice device decrypts the published reaction document once per change, the phone its sentSync reaction, and the SAME row shows it', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'quartz-lantern-react'), own = f.h.ctx.aci;
    const steps = [['❤️', false], ['👍', false], ['', true]], expected = [];
    for (const [emoji, remove] of steps) {
      f.h.clock.now += 1000;
      const R = f.h.clock.now, before = (await f.call('messages.open', { chatRef: ref, messageRef: '' })).revision;
      assert.deepEqual(await react(f, ref, messageRef, emoji, remove), { schemaVersion: 1, reacted: true, state: 'queued' }, `${emoji} ${remove}`);
      await f.settled('reacted');
      const wire = remove ? '👍' : emoji, doc = reactionDoc(R, T, own, wire, remove);
      for (const n of [1, 2]) assert.deepEqual((await f.reads(f.device(alice, n))).map((d) => d.text), [canonical(doc)], `Alice device ${n} decrypts it once`);
      assert.deepEqual(await f.h.phoneReads(), [canonical({ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: R, content: doc })], 'the phone gets the sentSync reaction');
      expected.push(remove ? '' : `${emoji}:1:1`);
      const rows = await f.transcript(ALICE);
      assert.deepEqual(rows.map((r) => [r.messageRef, r.reactions]), [[messageRef, expected.at(-1)]], 'one row, the same ref, its reaction');
      assert.notEqual((await f.call('messages.open', { chatRef: ref, messageRef: '' })).revision, before, 'the revision moved (the renderer repaints)');
    }
    // The same emoji again, and a remove with nothing to remove: nothing written or sent.
    const quiet = { requests: f.h.requests.length, puts: f.h.puts.length };
    assert.deepEqual(await react(f, ref, messageRef, '', true), { schemaVersion: 1, reacted: true, state: 'queued' });
    await f.settled('no-op');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [quiet.requests, quiet.puts], 'a no-op writes and sends nothing');
  } finally { await f.cleanup(); }
});

test('AC1 receive: a peer\'s reaction is the ENVELOPE sender\'s, lands on the named message of its own chat, and sums with this account\'s; one naming another author or chat is dropped', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef: mine } = await sendToAlice(f, 'my words'), own = f.h.ctx.aci, a1 = f.device(alice, 1), P = f.h.clock.now - 60_000;
    await f.deliver([await f.frame(a1, textDoc(P, 'alice words'))]);
    const theirs = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef;
    f.h.clock.now += 1000;
    await f.deliver([await f.frame(a1, reactionDoc(f.h.clock.now, T, own, '👍')), await f.frame(a1, reactionDoc(f.h.clock.now, P, alice, '❤️'))]);
    await react(f, ref, theirs, '❤️'); await f.settled('reacted too');
    const rows = await f.transcript(ALICE), by = (r) => rows.find((x) => x.messageRef === r).reactions;
    assert.deepEqual([by(mine), by(theirs)], ['👍:1:0', '❤️:2:1'], 'per message: the emoji, how many, whether this account did');
    // Alice naming a third party as the author, or a message this chat does not hold, reaches nothing.
    const before = stateOf(f), dropped = f.messages.refusals().unsupported;
    await f.deliver([await f.frame(a1, reactionDoc(f.h.clock.now + 1, P, bob, '😂')), await f.frame(a1, reactionDoc(f.h.clock.now + 1, T + 999, own, '😂'))]);
    assert.equal(stateOf(f), before, 'nothing written for a third party\'s or an unknown message');
    assert.equal(f.messages.refusals().unsupported, dropped + 2, 'both dropped (unsupported)');
    const joined = JSON.stringify([...rows, ...f.responses]);
    for (const id of [alice, own, `${own}:${T}`, `${alice}:${P}`, 'conv-alice']) assert.ok(!joined.includes(id), `no identifier crosses: ${id}`);
  } finally { await f.cleanup(); }
});

test('AC1 converges under duplicate and out-of-order sync: redelivery, a replay under a new guid, an older reaction after a newer one and a stale add after a remove all leave ONE identical slot, across a relaunch', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    await untimed(f);
    const { T } = await sendToAlice(f, 'converge on me'), own = f.h.ctx.aci, a1 = f.device(alice, 1), a2 = f.device(alice, 2), R = f.h.clock.now + 10_000;
    const newer = await f.frame(a1, reactionDoc(R + 2, T, own, '😂'));
    await f.deliver([newer, newer]);                                                  // the same guid twice
    await f.deliver([await f.frame(a2, reactionDoc(R + 2, T, own, '😂'))]);          // the same reaction from her other device
    await f.deliver([await f.frame(a1, reactionDoc(R + 1, T, own, '👍'))]);          // older, after the newer
    const settledSlot = stateOf(f);
    assert.deepEqual(shown(await f.transcript(ALICE)), [['converge on me', '😂:1:0']]);
    await f.deliver([await f.frame(a1, reactionDoc(R + 3, T, own, '😂', true))]);    // removed
    await f.deliver([await f.frame(a1, reactionDoc(R + 2, T, own, '😮'))]);          // a stale add after the remove
    assert.deepEqual(shown(await f.transcript(ALICE)), [['converge on me', '']], 'the removal holds');
    const removed = stateOf(f);
    assert.notEqual(removed, settledSlot);
    // An equal timestamp: the emoji sorting later by UTF-8 bytes wins, whatever the arrival order (the producer's tie-break).
    await f.deliver([await f.frame(a1, reactionDoc(R + 9, T, own, '👍')), await f.frame(a1, reactionDoc(R + 9, T, own, '😂'))]);
    const tie = stateOf(f);
    assert.deepEqual(shown(await f.transcript(ALICE)), [['converge on me', `${Buffer.compare(Buffer.from('😂'), Buffer.from('👍')) > 0 ? '😂' : '👍'}:1:0`]]);
    g = await f.relaunch();
    assert.equal(stateOf(g), tie, 'nothing re-applied or lost across a relaunch (byte-identical history and account state)');
  } finally { await g.cleanup(); }
});

test('AC1 across devices: the phone\'s sentSync reaction marks the message as this account\'s; one that arrives BEFORE its text lands once the text does; this computer\'s own echo changes nothing', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const own = f.h.ctx.aci, a1 = f.device(alice, 1), P = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'alice says hi'))]);
    await f.h.phoneSends([events.reaction(alice, P + 10, alice, P, '🎉')]);
    await f.settled('phone reaction');
    assert.deepEqual(shown(await f.transcript(ALICE)), [['alice says hi', '🎉:1:1']]);
    // Out of order: the phone's reaction to ITS OWN text, then the text itself.
    const S = f.h.clock.now - 30_000;
    await f.h.phoneSends([events.reaction(alice, S + 5, own, S, '🔥')]);
    await f.settled('reaction first');
    await f.h.phoneSends([events.text(alice, S, 'sent from the phone')]);
    await f.settled('text second');
    const rows = await f.transcript(ALICE);
    assert.deepEqual(shown(rows).sort(), [['alice says hi', '🎉:1:1'], ['sent from the phone', '🔥:1:1']].sort());
    // Replaying both changes nothing.
    const before = stateOf(f);
    await f.h.phoneSends([events.reaction(alice, S + 5, own, S, '🔥'), events.reaction(alice, P + 10, alice, P, '🎉')]);
    await f.settled('replayed');
    assert.equal(stateOf(f), before);
  } finally { await f.cleanup(); }
});

test('MSGR-11.132-DESKTOP invalid phone additions change neither account LWW state nor history, with absent or existing reactions', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendToAlice(f, 'invalid reaction target'), own = f.h.ctx.aci, key = `reaction:${own}:${T}`, R = T + 1000;
    for (const existing of [false, true]) {
      if (existing) { await f.h.phoneSends([events.reaction(alice, R, own, T, '👍')]); await f.settled('valid phone addition'); }
      const before = stateOf(f), puts = f.h.accountPuts(), refusals = f.h.account.refusals(), unchanged = f.h.account.stats().unchanged;
      const invalid = ['not-emoji', '👍👍', ''];
      await f.h.phoneSends(invalid.map((emoji, i) => events.reaction(alice, R + 10 + i, own, T, emoji)));
      await f.settled('invalid phone additions ignored');
      assert.equal(stateOf(f), before, 'byte-identical history and account state, not just an unchanged visible chip');
      assert.equal(f.h.accountPuts(), puts, 'no ordering-state write');
      assert.deepEqual(f.h.account.refusals(), refusals, 'authenticated semantic no-ops, not malformed or unauthorized documents');
      assert.equal(f.h.account.stats().unchanged, unchanged + invalid.length);
      assert.deepEqual(f.h.store().get('profile', 'account-state')?.versions[key], existing ? [R, '👍'] : undefined);
      assert.deepEqual(shown(await f.transcript(ALICE)), [['invalid reaction target', existing ? '👍:1:1' : '']]);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-11.132-DESKTOP a newer invalid phone addition cannot suppress a later-arriving valid lower-timestamp reaction', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendToAlice(f, 'valid reaction wins'), own = f.h.ctx.aci, R = T + 1000, before = stateOf(f);
    await f.h.phoneSends([events.reaction(alice, R + 100, own, T, 'invalid')]);
    await f.settled('newer invalid addition ignored');
    assert.equal(stateOf(f), before, 'invalid addition must not win the account-state key');
    const valid = events.reaction(alice, R, own, T, '🎉');
    await f.h.phoneSends([valid]); await f.settled('older valid addition applied');
    assert.deepEqual(f.h.store().get('profile', 'account-state').versions[`reaction:${own}:${T}`], [R, '🎉']);
    assert.deepEqual(shown(await f.transcript(ALICE)), [['valid reaction wins', '🎉:1:1']]);
    const applied = stateOf(f);
    await f.h.phoneSends([valid]); await f.settled('valid addition replayed');
    assert.equal(stateOf(f), applied, 'one reaction, unchanged on a new-guid replay');
  } finally { await f.cleanup(); }
});

test('MSGR-11.132-DESKTOP invalid phone reaction before text cannot poison the valid reaction replay', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const own = f.h.ctx.aci, T = f.h.clock.now - 30_000, R = T + 1000, before = stateOf(f);
    await f.h.phoneSends([events.reaction(alice, R + 100, own, T, '👍👍')]);
    await f.settled('invalid reaction before text ignored');
    assert.equal(stateOf(f), before, 'no reaction key even while its target is absent');
    await f.h.phoneSends([events.reaction(alice, R, own, T, '🔥')]);
    await f.settled('valid reaction retained before text');
    assert.deepEqual(f.h.store().get('profile', 'account-state').versions[`reaction:${own}:${T}`], [R, '🔥']);
    await f.h.phoneSends([events.text(alice, T, 'text after reaction')]);
    await f.settled('text replays valid reaction');
    assert.deepEqual(shown(await f.transcript(ALICE)), [['text after reaction', '🔥:1:1']]);
    const applied = stateOf(f);
    await f.h.phoneSends([events.text(alice, T, 'text after reaction'), events.reaction(alice, R, own, T, '🔥')]);
    await f.settled('text and reaction replayed');
    assert.equal(stateOf(f), applied, 'one text and one reaction after replay');
  } finally { await f.cleanup(); }
});

test('MSGR-11.132-DESKTOP phone removal ignores its emoji, keeps its tombstone and rejects a stale valid addition', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendToAlice(f, 'removed reaction'), own = f.h.ctx.aci, R = T + 1000;
    await f.h.phoneSends([events.reaction(alice, R, own, T, '👍'), events.reaction(alice, R + 2, own, T, 'not-emoji', true)]);
    await f.settled('phone removal applied');
    assert.deepEqual(f.h.store().get('profile', 'account-state').versions[`reaction:${own}:${T}`], [R + 2, '']);
    assert.deepEqual(shown(await f.transcript(ALICE)), [['removed reaction', '']]);
    const removed = stateOf(f);
    await f.h.phoneSends([events.reaction(alice, R + 1, own, T, '🎉'), events.reaction(alice, R + 3, own, T, 'invalid')]);
    await f.settled('stale add and invalid newer add ignored');
    assert.equal(stateOf(f), removed, 'the dated removal survives both additions');
  } finally { await f.cleanup(); }
});

test('AC1 persists encrypted: no reaction or target id in the clear at rest or on the wire (the scanner first proven on planted plaintext)', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-reaction-scan-'));
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'scan around me'), own = f.h.ctx.aci, emoji = '🦊';
    f.h.clock.now += 1000;
    assert.equal((await react(f, ref, messageRef, emoji)).reacted, true);
    await f.settled('reacted');
    const needles = [emoji, `${own}:${T}`, '"kind":"reaction"'];
    await writeFile(join(control, 'plain.bin'), Buffer.from(needles.join(' ')));
    assert.equal((await scanForSecrets(control, needles)).length, needles.length, 'canary: the scanner finds each planted needle');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, needles), [], 'nothing in the clear at rest');
    const wire = egress(f);
    for (const needle of needles) assert.equal(wire.includes(needle), false, needle);
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('AC1 offline: a reaction made offline shows at once and leaves ONCE on reconnect (never again after a relaunch)', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'offline target'), own = f.h.ctx.aci;
    f.h.clock.now += 1000;
    const R = f.h.clock.now, ok = () => f.puts(alice).filter((p) => p.status === 200).length, sentBefore = ok();
    f.h.network.down = true; f.h.disconnect();
    const answer = await react(f, ref, messageRef, '😢');
    assert.deepEqual([answer.reacted, ['queued', 'waiting'].includes(answer.state)], [true, true], answer.state);
    await f.settled('offline reaction');
    assert.equal(ok(), sentBefore, 'nothing reached the relay');
    assert.deepEqual(shown(await f.transcript(ALICE)), [['offline target', '😢:1:1']], 'shown at once');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    await f.h.reconnect(); await f.settled('reconnected again');
    assert.equal(ok(), sentBefore + 1, 'one reaction batch accepted');
    assert.deepEqual((await f.reads(f.device(alice, 1))).map((d) => d.text), [canonical(reactionDoc(R, T, own, '😢'))], 'Alice decrypts it once');
    assert.equal((await f.h.phoneReads()).filter((d) => d.includes('"kind":"reaction"')).length, 1, 'the phone gets one sentSync reaction');
    assert.deepEqual(f.h.store().get('profile', messagesRecordId).outbound, [], 'nothing left retained');
    g = await f.relaunch();
    const after = g.puts(alice).filter((p) => p.status === 200).length;
    await g.h.reconnect(); await g.settled('relaunched and reconnected');
    assert.equal(g.puts(alice).filter((p) => p.status === 200).length, after, 'the relaunched process re-sends nothing');
    assert.deepEqual(shown(await g.transcript(ALICE)), [['offline target', '😢:1:1']]);
  } finally { await g.cleanup(); }
});

test('AC2 DELETED target: a message deleted (deleteSync) gains no reaction: messages.react is refused whole, a peer\'s and the phone\'s are dropped; history and account state byte-identical, nothing sent', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'soon deleted'), own = f.h.ctx.aci, a1 = f.device(alice, 1);
    f.h.clock.now += 1000;
    await react(f, ref, messageRef, '❤️'); await f.settled('reacted before the delete');
    await f.reads(a1); await f.reads(f.device(alice, 2)); await f.h.phoneReads();
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, own, T)]);
    await f.settled('deleted');
    assert.deepEqual(await f.transcript(ALICE), [], 'gone');
    const before = { state: stateOf(f), requests: f.h.requests.length, peer: f.puts(alice).length };
    await assert.rejects(react(f, ref, messageRef, '👍'), /capability refused/, 'refused whole');
    await f.deliver([await f.frame(a1, reactionDoc(f.h.clock.now + 5, T, own, '😂'))]);
    await f.h.phoneSends([events.reaction(alice, f.h.clock.now + 6, own, T, '🎉')]);
    await f.settled('late reactions');
    assert.equal(stateOf(f), before.state, 'no reaction written, the deleted message never re-added');
    assert.equal(f.puts(alice).length, before.peer, 'nothing sealed to Alice');
    assert.deepEqual(await f.h.phoneReads(), [], 'no sentSync');
    assert.equal(f.h.store().get('profile', 'account-state').versions[`reaction:${own}:${T}`], undefined, 'the delete dropped the reaction key and nothing re-added it');
  } finally { await f.cleanup(); }
});

test('AC2 EXPIRED target (disappearing timer, not a delete): once expiresAt passed on the injected clock, nothing reacts to it and NO write happens (not even a prune)', async () => {
  const f = await messagesFixture();
  try {
    // Alice's synced chat keeps its 1 h timer: the message expires an hour after it was sent.
    const { ref, T, messageRef } = await sendToAlice(f, 'disappearing'), own = f.h.ctx.aci, a1 = f.device(alice, 1);
    f.h.clock.now = T + 3_600_000;
    const before = { state: stateOf(f), puts: f.h.puts.length, peer: f.puts(alice).length };
    await assert.rejects(react(f, ref, messageRef, '👍'), /capability refused/, 'refused whole');
    await f.settled('refused');
    assert.equal(f.h.puts.length, before.puts, 'no store write at all');
    await f.deliver([await f.frame(a1, reactionDoc(f.h.clock.now, T, own, '😂'))]);
    await f.h.phoneSends([events.reaction(alice, f.h.clock.now + 1, own, T, '🎉')]);
    await f.settled('late reactions');
    assert.equal(JSON.stringify(JSON.parse(stateOf(f)).segments), JSON.stringify(JSON.parse(before.state).segments), 'the expired slot is unchanged (no reaction, no prune write)');
    assert.equal(f.puts(alice).length, before.peer, 'nothing sealed to Alice');
    // One millisecond earlier the same message still took a reaction (the boundary is the expiry itself).
    const g = await messagesFixture();
    try {
      const s = await sendToAlice(g, 'still here');
      g.h.clock.now = s.T + 3_600_000 - 1;
      assert.equal((await react(g, s.ref, s.messageRef, '👍')).reacted, true);
    } finally { await g.cleanup(); }
  } finally { await f.cleanup(); }
});

test('AC2 privacy: a pending message request is never a listed row, so a reaction toward it is refused whole: nothing at the relay, in the outbox or the store (positive control: the accepted chat)', async () => {
  const f = await messagesFixture();
  try {
    // The retained snapshot's Cara is a pending request (blocked there); unblocked, still pending, as a fresh requester is.
    const store = f.h.store(), a = readApplied(store);
    await store.put(syncNamespace, linkedStateRecordId, { ...a, conversations: a.conversations.map((c) => (c.id === 'conv-cara' ? { ...c, blocked: false, requestState: 'pending' } : c)) });
    const c1 = peerDevice({ aci: cara }), T = f.h.clock.now - 60_000;
    f.accounts.set(cara, [c1]);
    await f.pairWith(c1);
    await f.deliver([await f.frame(c1, textDoc(T, 'hello from a request'))]);
    const requestChat = chatRef('conv-cara'), requestMessage = messageRef('conv-cara', `${cara}:${T}`);
    assert.equal(f.h.chats.rows().some((r) => r.ref === requestChat), false, 'the request is not a row');
    assert.equal(f.h.search.transcript(requestChat, requestMessage)?.messages.length, 1, 'its message is held');
    const before = { state: stateOf(f), requests: f.h.requests.length, outbox: JSON.stringify(f.h.store().get('profile', messagesRecordId)) };
    await assert.rejects(react(f, requestChat, requestMessage, '👍'), /capability refused/);
    await f.settled('refused');
    assert.deepEqual([stateOf(f), f.h.requests.length, JSON.stringify(f.h.store().get('profile', messagesRecordId))], [before.state, before.requests, before.outbox],
      'no write, no request, no outbox entry');
    assert.deepEqual(f.puts(cara), [], 'nothing ever reached the requester');
    // Positive control: the same call shape on the accepted chat is taken.
    await untimed(f);
    const s = await sendToAlice(f, 'accepted chat');
    assert.equal((await react(f, s.ref, s.messageRef, '👍')).reacted, true);
  } finally { await f.cleanup(); }
});

test('forged IPC is refused WHOLE: malformed refs, another chat\'s message, free text or two emoji, an extended payload or a foreign sender; nothing written or sent', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, messageRef } = await sendToAlice(f, 'mine'), self = await f.ref(SELF);
    const before = { state: stateOf(f), requests: f.h.requests.length };
    const refused = [[{ ref, messageRef, emoji: 'ok', remove: false }], [{ ref, messageRef, emoji: '👍👍', remove: false }], [{ ref, messageRef, emoji: '', remove: false }],
      [{ ref, messageRef, emoji: '\u0000', remove: false }], [{ ref: self, messageRef, emoji: '👍', remove: false }], [{ ref, messageRef: 'f'.repeat(32), emoji: '👍', remove: false }],
      [{ ref: 'f'.repeat(32), messageRef, emoji: '👍', remove: false }], [{ ref, messageRef, emoji: '👍', remove: 'no' }], [{ ref, messageRef, emoji: '👍' }],
      [{ ref, messageRef, emoji: '👍', remove: false, reactor: alice }], [{ ref, messageRef, emoji: '👍', remove: false }, 'https://evil.example/']];
    for (const [payload, sender = entrypoint] of refused) await assert.rejects(f.call('messages.react', payload, sender), /capability refused/, JSON.stringify(payload));
    await f.settled('refused');
    assert.deepEqual([stateOf(f), f.h.requests.length], [before.state, before.requests]);
  } finally { await f.cleanup(); }
});

test('Note to Self reacts locally and to this account\'s other devices only; a group message is unsupported (named gap), nothing written', async () => {
  const f = await messagesFixture();
  try {
    const self = await f.ref(SELF), note = await f.call('messages.send', { ref: self, text: 'note to react to', quoteRef: '' });
    await f.settled('noted'); await f.h.phoneReads();
    f.h.clock.now += 1000;
    const peerPuts = () => f.h.requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/v1/messages/') && !r.path.endsWith(f.h.ctx.aci)).length, peers = peerPuts();
    assert.deepEqual(await react(f, self, note.messageRef, '✅'), { schemaVersion: 1, reacted: true, state: 'queued' });
    await f.settled('noted reaction');
    assert.equal(peerPuts(), peers, 'no peer is addressed');
    const synced = (await f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(synced.map((d) => [d.destinationAci, d.content.kind, d.content.emoji, d.content.targetAuthorAci]), [[f.h.ctx.aci, 'reaction', '✅', f.h.ctx.aci]]);
    assert.deepEqual(shown(await f.transcript(SELF)), [['note to react to', '✅:1:1']]);
    const group = await f.ref(GROUP), sent = await f.call('messages.send', { ref: group, text: 'to the group', quoteRef: '' });
    await f.settled('group sent');
    assert.equal((await f.transcript(GROUP)).every((r) => r.reactable === false), true, 'a group row is not offered');
    const before = { state: stateOf(f), requests: f.h.requests.length };
    assert.deepEqual(await react(f, group, sent.messageRef, '👍'), { schemaVersion: 1, reacted: false, state: 'unsupported' });
    await f.settled('group refused');
    assert.deepEqual([stateOf(f), f.h.requests.length], [before.state, before.requests]);
  } finally { await f.cleanup(); }
});
