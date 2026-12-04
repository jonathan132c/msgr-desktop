// MSGR-14.3-DESKTOP AC1 / AC2 through the production path: typing.ts composed as main.ts composes it over the REAL message path
// (fixtures/messages/harness.mjs `typing: true`: messages.ts over the encrypted store, real libsignal peers, the real outbox and
// delivery session, the synced Typing indicators switch), every call through the production dispatcher. Time is ONLY the
// harness clock: advance() moves it and fires each due typing timer through its own callback (the production expiry path).
// Every wait is on a production settled() signal, bounded and named.
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { accountNamespace, accountStateFormat, accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { inboxNamespace, mailboxNamespace, outboxRecordId } from '../dist/main/outbox.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { typingIdleMs, typingResendMs, typingShowMs } from '../dist/main/typing.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { alice, bob, cara, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, peerDevice, strangerAci, textDoc } from './fixtures/messages/peers.mjs';
import { readMessagesProgress } from '../dist/main/messages.js';
import * as messagesDist from '../dist/main/messages.js';
import { reportService } from './fixtures/report/state.mjs';
import { PreKeySignalMessage } from '@signalapp/libsignal-client';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
const typingDoc = (action, timestamp) => ({ v: 1, kind: 'typing', action, timestamp });
const status = async (f, title) => f.call('typing.status', { ref: await f.ref(title) });
const set = async (f, title, active) => f.call('typing.set', { ref: await f.ref(title), active });
/** The sealed session/outbox record and the sent-history segments (MSGR-11.120-DESKTOP: inbox/outbox-sent-*) as the store
 * holds them (JSON), so any write to the outbox, pending, parked or sent, shows. */
const outboxRecord = (f) => JSON.stringify([f.h.store().get(mailboxNamespace, outboxRecordId) ?? null,
  ...f.h.store().ids(inboxNamespace).filter((id) => id.startsWith('outbox-sent-')).sort().map((id) => [id, f.h.store().get(inboxNamespace, id)])]);
/** Alice's first device, paired so its envelopes decrypt here. */
async function withAlice() {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  return { f, a1, T: f.h.clock.now };
}
/** What Alice's devices decrypt of everything this computer sent them since the last read (each read once). */
const aliceReads = async (f) => [...await f.reads(f.device(alice, 1)), ...await f.reads(f.device(alice, 2))].map((d) => d.text);

test('AC1 a peer\'s typing start shows only in ITS chat: typing.status answers that chat active with one phrase, every other chat idle', async () => {
  const { f, a1, T } = await withAlice();
  try {
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: false, phrase: '' }, 'pre-fix red anchor: nothing before the start');
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` });
    for (const other of [SELF, GROUP]) assert.deepEqual(await status(f, other), { schemaVersion: 1, active: false, phrase: '' }, `${other} shows nothing`);
    assert.equal(f.typing.stats().shown, 1);
  } finally { await f.cleanup(); }
});

test('AC1 expiry: with no stop, the indicator clears only when the clock passes 15 s, through the service\'s own timer callback', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    assert.equal(f.typingTimers().length, 1, 'one expiry timer armed by the production service');
    assert.equal(f.advance(typingShowMs - 1), 0);
    assert.equal((await status(f, ALICE)).active, true, 'still shown just before 15 s');
    assert.equal(f.advance(1), 1, 'the expiry timer fired');
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: false, phrase: '' });
    assert.deepEqual([f.typing.stats().expired, f.typingTimers().length], [1, 0]);
  } finally { await f.cleanup(); }
});

test('AC1 explicit stop (distinct from expiry): a stopped clears at once and cancels the expiry timer, which then never fires', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    f.advance(5000);
    await f.deliver([await f.frame(a1, typingDoc('stopped', T + 5000))]);
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: false, phrase: '' }, 'cleared before any expiry');
    assert.equal(f.typingTimers().length, 0, 'the expiry timer was cancelled');
    assert.equal(f.advance(typingShowMs), 0);
    assert.equal(f.typing.stats().expired, 0, 'it was the stop, not the timer');
  } finally { await f.cleanup(); }
});

test('AC1 the sender\'s text ends its typing; a replayed start older than 15 s is never shown', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    await f.deliver([await f.frame(a1, textDoc(T + 1, 'here it is'))]);
    assert.equal((await status(f, ALICE)).active, false, 'the text ended it');
    // MSGR-14.17-DESKTOP: a start not newer than the text's stop is ignored anyway, so the replays below are dated after it.
    f.advance(2 * typingShowMs);
    const stale = f.h.clock.now - typingShowMs;
    await f.deliver([await f.frame(a1, typingDoc('started', stale), { timestamp: stale })]);
    assert.equal((await status(f, ALICE)).active, false, 'a stale start is ignored');
    // The positive control: 1 ms inside the 15 s window, the same replayed start shows, so it was the age that hid it.
    const fresh = f.h.clock.now - typingShowMs + 1;
    await f.deliver([await f.frame(a1, typingDoc('started', fresh), { timestamp: fresh })]);
    assert.deepEqual([(await status(f, ALICE)).active, f.typing.stats().shown], [true, 2], 'a start just inside 15 s shows');
  } finally { await f.cleanup(); }
});

test('AC1 reconnect: an indicator seen before a disconnect is gone after the reconnect; only a fresh start shows it again', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    assert.equal((await status(f, ALICE)).active, true);
    f.h.disconnect();
    await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: false, phrase: '' }, 'no stale indicator survives the reconnect');
    assert.equal(f.typingTimers().length, 0, 'its timer went with it');
    await f.deliver([await f.frame(a1, typingDoc('started', T + 1))]);
    assert.equal((await status(f, ALICE)).active, true, 'a post-reconnect start shows');
  } finally { await f.cleanup(); }
});

test('AC1 a blocked requester, a stranger and this account\'s own aci are refused before decryption: no indicator anywhere', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const caraDevice = peerDevice({ aci: cara }), stranger = peerDevice({ aci: strangerAci() }), T = f.h.clock.now;
    for (const d of [caraDevice, stranger]) await f.pairWith(d);
    await f.deliver([await f.frame(caraDevice, typingDoc('started', T)), await f.frame(stranger, typingDoc('started', T)),
      await f.frame(stranger, typingDoc('started', T), { sourceAci: f.h.ctx.aci, sourceDeviceId: 1 })]);
    assert.deepEqual(f.decrypts, [], 'nothing was decrypted');
    assert.equal(f.typing.stats().shown, 0);
    const r = f.messages.refusals();
    assert.deepEqual([r.blocked, r['unknown-sender'], r['foreign-sender']], [1, 1, 1]);
  } finally { await f.cleanup(); }
});

test('AC1 a typing document under a group sender key is unsupported (content-schema: only text in a group envelope) and never shown', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const b1 = f.device(bob, 1), T = f.h.clock.now;
    const groupFrame = async (doc) => messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content: await b1.groupSeal(groupId, doc), groupId });
    await f.pairWith(b1);
    await f.deliver([await f.frame(b1, await b1.distribution(groupId))]);
    const before = f.messages.refusals().unsupported;
    await f.deliver([await groupFrame(typingDoc('started', T))]);
    assert.ok(f.decrypts.some((d) => d.group), 'decrypted under the sender key');
    assert.deepEqual(await status(f, GROUP), { schemaVersion: 1, active: false, phrase: '' }, 'pre-fix red anchor: the group typing was shown');
    assert.deepEqual([f.typing.stats().shown, f.messages.refusals().unsupported - before], [0, 1], 'counted unsupported');
    // The positive sibling: the same sender key carries a text that IS recorded, so it was the kind that was refused.
    await f.deliver([await groupFrame(textDoc(T + 1, 'group hello'))]);
    assert.ok((await f.transcript(GROUP)).some((r) => r.text === 'group hello'));
  } finally { await f.cleanup(); }
});

test('AC1 outbound: typing in Alice\'s chat seals ONE started to Alice\'s devices only (no other peer, no own-device copy), then the phone\'s rhythm', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const T = f.h.clock.now, delivered = () => f.puts(alice).filter((p) => p.status === 200), outboxBefore = outboxRecord(f);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true }, 'pre-fix red anchor: a signal leaves');
    await f.settled('started sent');
    // The first send learns Alice's second device from the server's 409 and is re-sent at once, as a text would be.
    assert.deepEqual(f.puts(alice).map((p) => [p.status, p.body.messages.map((m) => m.destinationDeviceId)]), [[409, [1]], [200, [1, 2]]]);
    assert.deepEqual(await aliceReads(f), [canonical(typingDoc('started', T)), canonical(typingDoc('started', T))], 'each device decrypts the content-schema typing document');
    // More changes inside 10 s send nothing; each one re-arms the 5 s idle stop.
    for (let i = 1; i <= 4; i++) { f.advance(1000); assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: false }); }
    await f.settled('throttled');
    assert.equal(delivered().length, 1, 'at most one started per 10 s');
    // Emptying the field stops it at once.
    assert.deepEqual(await set(f, ALICE, false), { schemaVersion: 1, signalled: true });
    await f.settled('stopped sent');
    assert.deepEqual(await aliceReads(f), [canonical(typingDoc('stopped', T + 4000)), canonical(typingDoc('stopped', T + 4000))]);
    assert.deepEqual(f.puts(bob), [], 'nothing to any other peer');
    assert.deepEqual(await f.h.phoneReads(), [], 'typing is never copied to this account\'s other devices');
    assert.equal(delivered().length, 2, 'exactly two delivered sends in all');
    // MSGR-14.23-DESKTOP: each item's envelope `type` is now the relay's routing tag `typing`, so that one expected field is
    // checked on its own and removed before the plaintext scan, which still reads every other batch and item field.
    for (const p of f.puts(alice)) {
      assert.ok(p.body.messages.every((m) => m.type === 'typing'), 'every typing item carries the relay tag');
      assert.doesNotMatch(JSON.stringify({ ...p.body, messages: p.body.messages.map(({ type, ...m }) => m) }), /typing|started|stopped/, 'only ciphertext on the wire');
    }
    // Ephemeral: the 409 got its bounded immediate re-send, yet nothing about typing was written to the persisted outbox.
    assert.equal(outboxRecord(f), outboxBefore, 'the sealed session/outbox record is byte-identical: no typing entry, sent or parked');
    assert.deepEqual(f.h.mailbox.counts(), { pending: 0, parked: 0 });
  } finally { await f.cleanup(); }
});

/** `promise`, or a named failure once `ms` pass first (a bound on a production signal, never a sleep before an assertion). */
async function within(promise, name, ms = 10000) {
  let timer;
  const bound = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${name}`)), ms); });
  try { return await Promise.race([promise, bound]); } finally { clearTimeout(timer); }
}

test('AC1 a typing send in flight never holds the message lane: the user\'s text is queued while its round trip is still pending', async () => {
  const f = await messagesFixture({ typing: true });
  const gate = f.holdSendNow();
  try {
    const typed = set(f, ALICE, true);
    await within(gate.entered, 'the typing send reached the relay edge');
    const sent = await within(f.call('messages.send', { ref: await f.ref(ALICE), text: 'not behind typing', quoteRef: '' }),
      'pre-fix red anchor: messages.send waited behind the held typing round trip');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued'], 'the text was queued while the typing PUT was unanswered');
    gate.release();
    assert.deepEqual(await within(typed, 'the released typing send answered'), { schemaVersion: 1, signalled: true });
    await f.settled('released');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, 2, 'the text and the typing signal both reached Alice');
  } finally { gate.release(); await f.cleanup(); }
});

test('AC2 a typing signal whose send failed is never persisted: a later reconnect (after the switch was turned off) sends nothing', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const T = f.h.clock.now;
    // The positive sibling first: online, the started is delivered (and Alice's device set and sessions are learned).
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true });
    await f.settled('started delivered');
    assert.deepEqual(f.puts(alice).map((p) => p.status), [409, 200]);
    await aliceReads(f);
    const outboxBefore = outboxRecord(f);
    // Still online (the socket stays attached), but the relay never answers this PUT: the send throws.
    f.advance(typingResendMs); f.h.network.down = true;
    await set(f, ALICE, true); await f.settled('send failed');
    assert.equal(outboxRecord(f), outboxBefore, 'pre-fix red anchor: the failed typing send left a pending session/outbox entry');
    assert.deepEqual(f.h.mailbox.counts(), { pending: 0, parked: 0 });
    // The user turns Typing indicators off; then the socket drops and an authenticated reconnect flushes the outbox.
    await f.h.phoneSends([events.privacySync(T + typingResendMs + 1, { typingIndicators: false })]); await f.settled('typing off');
    f.h.network.down = false;
    const sentBefore = f.puts(alice).length;
    f.h.disconnect(); await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.puts(alice).slice(sentBefore), [], 'nothing about the earlier typing leaves after the reconnect');
    assert.deepEqual(await aliceReads(f), [], 'Alice decrypts nothing more');
    assert.equal(outboxRecord(f), outboxBefore);
  } finally { await f.cleanup(); }
});

test('AC1 outbound: 5 s without a change sends stopped through the idle timer; a chat switch stops the previous chat; 10 s later started again', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const T = f.h.clock.now, own = () => f.puts(f.h.ctx.aci).length, ownBefore = own();
    await set(f, ALICE, true); await f.settled('started');
    assert.equal(f.advance(typingIdleMs), 1, 'the idle stop fired'); await f.settled('idle stop');
    assert.deepEqual((await aliceReads(f)).sort(), [canonical(typingDoc('started', T)), canonical(typingDoc('stopped', T + typingIdleMs))].flatMap((d) => [d, d]).sort());
    f.advance(typingResendMs);
    await set(f, ALICE, true); await f.settled('started again');
    await set(f, SELF, true); await f.settled('switched');
    const docs = (await aliceReads(f)).map((d) => JSON.parse(d).action).sort();
    assert.deepEqual(docs, ['started', 'started', 'stopped', 'stopped'], 'a new start, then the switch stopped it');
    assert.equal(own(), ownBefore, 'Note to Self sends nothing');
  } finally { await f.cleanup(); }
});

test('AC2 typing disabled: NO signal leaves (no seal, no bundle fetch, no outbox entry); enabled again the same calls send (positive sibling)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const T = f.h.clock.now;
    await f.h.phoneSends([events.privacySync(T + 1, { typingIndicators: false })]); await f.settled('typing off');
    assert.equal(readApplied(f.h.store()).settings.typingIndicators, false, 'the synced switch is off');
    const before = { requests: f.h.requests.length, outbox: JSON.stringify(f.h.mailbox.counts()) };
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: false });
    f.advance(typingIdleMs); await set(f, ALICE, false); await f.settled('nothing sent');
    assert.deepEqual([f.h.requests.length, JSON.stringify(f.h.mailbox.counts())], [before.requests, before.outbox], 'no request and no outbox entry');
    assert.deepEqual(f.puts(alice), []);
    assert.equal(f.typing.stats().sent, 0);
    // Incoming typing is still shown with the switch off (as the phone).
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    assert.equal((await status(f, ALICE)).active, true);
    // The positive sibling: switched back on, the very same call sends.
    await f.h.phoneSends([events.privacySync(T + 2, { typingIndicators: true })]); await f.settled('typing on');
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true });
    await f.settled('sent');
    assert.deepEqual(f.puts(alice).map((p) => p.status), [409, 200], 'sent (the 409 teaches Alice\'s second device, then it is delivered)');
  } finally { await f.cleanup(); }
});

// MSGR-22.3-DESKTOP: a group chat now sends its typing through the group send path (test/group-typing-send.test.mjs); this
// case keeps the request, offline and blocked-peer clauses.
test('AC2 no typing signal before Accept, to a blocked peer, or while offline (never queued for later)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    // Cara's request, unblocked so it is listed as a pending request: its ref is no chat row, so typing.set is refused whole.
    const applied = readApplied(f.h.store()), outboxBefore = outboxRecord(f);
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, conversations: applied.conversations.map((c) => (c.recipientAci === cara ? { ...c, blocked: false } : c)) });
    const request = f.h.chats.pending().find((r) => r.aci === cara);
    assert.ok(request, 'cara is a pending request');
    await assert.rejects(f.call('typing.set', { ref: request.ref, active: true }), /capability refused/);
    // Offline: nothing is sealed or queued, and the reconnect flushes nothing for it.
    f.h.disconnect();
    f.advance(typingResendMs);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: false });
    await f.h.reconnect(); await f.settled('reconnected');
    // A blocked direct peer (block:<aci> account state): nothing either.
    const state = f.h.store().get(accountNamespace, accountStateRecordId) ?? { format: accountStateFormat, versions: {} };
    await f.h.store().put(accountNamespace, accountStateRecordId, { ...state, versions: { ...state.versions, [`block:${alice}`]: [1, '1'] } });
    f.advance(typingResendMs);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: false });
    await f.settled('nothing sent');
    assert.deepEqual([f.puts(alice), f.puts(cara)], [[], []]);
    assert.equal(outboxRecord(f), outboxBefore, 'nothing was stored in the session/outbox for later');
  } finally { await f.cleanup(); }
});

// MSGR-15.8-DESKTOP AC2, a NAMED REGRESSION pin (listed apart): typing metadata stays hidden from a REPORTED request sender,
// even after another device later accepts the request (the row then lists, but the converged block holds every seal). The
// request half is structural on the base (typing addresses listed rows only); the pin holds it across the Report
// (the production chat-report.ts over this harness, fixtures/report/state.mjs reportService).
test('MSGR-15.8 AC2 regression: no typing signal ever leaves to a reported request sender, not even once its chat is accepted elsewhere', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const applied = readApplied(f.h.store()), outboxBefore = outboxRecord(f);
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, conversations: applied.conversations.map((c) => (c.recipientAci === cara ? { ...c, blocked: false } : c)) });
    const request = f.h.chats.pending().find((r) => r.aci === cara);
    assert.ok(request, 'canary: cara is a pending request');
    const report = reportService(f.h);
    assert.equal(await report.report(request.ref), true, 'reported through the production service');
    await report.settled(); await f.settled('reported');
    assert.equal(f.h.chats.pending().some((r) => r.aci === cara), false, 'no longer a request');
    await assert.rejects(f.call('typing.set', { ref: request.ref, active: true }), /capability refused/, 'not a listed chat');
    // Another device accepts the request later: the row lists again, but the converged block (block:<cara> = 1) holds the seal.
    await f.h.account.apply({}, encodeAccountDocument({ v: 1, kind: 'acceptSync', timestamp: f.h.clock.now + 1, peerAci: cara }));
    await f.settled('accepted elsewhere');
    assert.ok(f.h.chats.members().some((m) => m.aci === cara), 'canary: accepted elsewhere, so the chat is a listed row now');
    f.advance(typingResendMs);
    await f.call('typing.set', { ref: request.ref, active: true });
    await f.settled('typed');
    assert.deepEqual(f.puts(cara), [], 'nothing ever reached the relay for the reported sender');
    assert.deepEqual(f.h.mailbox.outbox().filter((e) => e.destinationAci === cara), [], 'nothing addressed to it waits in the outbox');
    assert.notEqual(outboxRecord(f), outboxBefore, 'canary: the Report did write the outbox (its one own-device blockSync)');
  } finally { await f.cleanup(); }
});

test('AC1 a start suppressed offline opens no 10 s window: the first change after the reconnect sends started at once', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    f.h.disconnect();
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: false }, 'offline: suppressed');
    await f.h.reconnect(); await f.settled('reconnected');
    f.advance(1000);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true }, 'pre-fix red anchor: the suppressed start held the next one back for 10 s');
    await f.settled('started sent');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, 1);
  } finally { await f.cleanup(); }
});

// MSGR-14.23-DESKTOP: the relay decides "no alert push" from the envelope TYPE TAG alone (msgr-server wakeKindOf /
// WAKEABLE_TYPE_CODES), so a typing batch must say `typing` on every item and a received `typing`-tagged envelope must be
// decrypted (its bytes are a PreKeySignalMessage or a SignalMessage either way). The relay's wake decision itself is the
// server's; here the tag on the wire and the receive path are what is established.
/** What one sealed item's bytes are: 'prekey' when they parse as a PreKeySignalMessage, else 'ciphertext' (a SignalMessage). */
const formOf = (content) => { try { PreKeySignalMessage.deserialize(new Uint8Array(Buffer.from(content, 'base64'))); return 'prekey'; } catch { return 'ciphertext'; } };
const guidOf = (frame) => JSON.parse(frame).guid;

test('MSGR-14.23 AC1/AC2 every item of every typing batch is tagged `typing` (409 batch, its corrected re-send, PreKey and Signal bytes); texts and receipts never are', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const a1 = f.device(alice, 1), a2 = f.device(alice, 2);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true });
    await f.settled('started sent');
    const first = f.puts(alice);
    assert.deepEqual(first.map((p) => [p.status, p.body.messages.map((m) => [m.destinationDeviceId, m.type])]),
      [[409, [[1, 'typing']]], [200, [[1, 'typing'], [2, 'typing']]]], 'pre-fix red anchor: the typing batch was tagged prekey');
    assert.ok(first.flatMap((p) => p.body.messages).every((m) => formOf(m.content) === 'prekey'), 'a first send: PreKeySignalMessage bytes, still tagged typing');
    // Alice's device opens it, then replies with a text: the session is confirmed, so the next seal to her is a SignalMessage.
    assert.deepEqual((await f.reads(a1)).map((d) => [d.type, JSON.parse(d.text).kind]), [['typing', 'typing']]);
    await f.reads(a2);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now, 'a reply'))]);
    f.advance(typingResendMs);
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true });
    await f.settled('started again');
    // AC2 sibling: a text right after typing, to the same peer over the same sessions.
    assert.equal((await f.call('messages.send', { ref: await f.ref(ALICE), text: 'sent after typing', quoteRef: '' })).state, 'queued');
    await f.settled('text sent');
    const later = f.puts(alice).slice(first.length);
    assert.ok(later.length > 0 && later.every((p) => p.status === 200), 'every later batch delivered');
    // Every item Alice decrypts is tagged `typing` exactly when it carries a typing document; a receipt or a text stays wakeable.
    const reads = [...await f.reads(a1), ...await f.reads(a2)].map((d) => [d.type, JSON.parse(d.text).kind]);
    for (const [type, kind] of reads) assert.ok(kind === 'typing' ? type === 'typing' : type === 'prekey' || type === 'ciphertext', `a ${kind} document tagged ${type}`);
    assert.deepEqual([...new Set(reads.map(([, kind]) => kind))].sort(), ['receipt', 'text', 'typing'], 'all three kinds were sent');
    const signalTyping = later.flatMap((p) => p.body.messages).filter((m) => m.type === 'typing' && m.destinationDeviceId === 1 && formOf(m.content) === 'ciphertext');
    assert.ok(signalTyping.length > 0, 'a typing batch carrying SignalMessage bytes is tagged typing too');
  } finally { await f.cleanup(); }
});

test('MSGR-14.23 AC3 a `typing`-tagged envelope renders the indicator in BOTH byte forms (PreKeySignalMessage, then SignalMessage)', async () => {
  const { f, a1, T } = await withAlice();
  try {
    const forms = [], form = (t) => forms.push(t);
    await f.deliver([await f.frame(a1, typingDoc('started', T), { type: 'typing', form })]);
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` }, 'pre-fix red anchor: a typing-tagged envelope was never decrypted');
    await f.deliver([await f.frame(a1, typingDoc('stopped', T + 1), { type: 'typing', form, timestamp: T + 1 })]);
    assert.equal((await status(f, ALICE)).active, false, 'a typing-tagged stopped clears it');
    // Confirm Alice's session: this computer sends her a text she opens, so her next seal is a SignalMessage.
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'confirm the session', quoteRef: '' }); await f.settled('text sent');
    await f.reads(a1);
    // Dated after the stop (MSGR-14.17-DESKTOP: a start not newer than the sender's last stop is ignored).
    await f.deliver([await f.frame(a1, typingDoc('started', T + 2), { type: 'typing', form, timestamp: T + 2 })]);
    assert.deepEqual(forms, ['prekey', 'prekey', 'ciphertext'], 'both byte forms were delivered under the typing tag');
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` }, 'the SignalMessage form renders it');
    assert.equal(f.typing.stats().shown, 2);
  } finally { await f.cleanup(); }
});

test('MSGR-14.23 AC3 a text document under the `typing` tag is refused unsupported: no history row, no indicator (the no-wake tag carries only typing)', async () => {
  const { f, a1, T } = await withAlice();
  try {
    const before = f.messages.refusals().unsupported;
    await f.deliver([await f.frame(a1, textDoc(T, 'silent text'), { type: 'typing' })]);
    assert.equal(f.messages.refusals().unsupported - before, 1, 'pre-fix red anchor: the typing-tagged envelope was never handled');
    assert.equal(f.decrypts.length, 1, 'decrypted once (the kind is inside the ciphertext)');
    assert.ok(!(await f.transcript(ALICE)).some((r) => r.text === 'silent text'), 'nothing recorded');
    assert.equal(f.typing.stats().shown, 0);
  } finally { await f.cleanup(); }
});

test('MSGR-14.23 AC3 a `typing`-tagged envelope between two texts: shown, the replay cursor passes it, each text recorded once across a relaunch', async () => {
  const { f, a1, T } = await withAlice();
  let g = null;
  try {
    const frames = [await f.frame(a1, textDoc(T, 'before typing'), { timestamp: T }), await f.frame(a1, typingDoc('started', T + 1), { type: 'typing', timestamp: T + 1 }),
      await f.frame(a1, textDoc(T + 2, 'after typing'), { timestamp: T + 2 })];
    await f.deliver(frames);
    assert.equal(f.typing.stats().shown, 1, 'pre-fix red anchor: the typing-tagged envelope was skipped');
    const progress = readMessagesProgress(f.h.store());
    assert.equal(progress.cursor, guidOf(frames[2]), 'the cursor passed the typing envelope');
    assert.ok(progress.processed.includes(guidOf(frames[1])), 'the typing envelope was handled');
    g = await f.relaunch();
    const texts = (await g.transcript(ALICE)).map((r) => r.text).filter((t) => t.endsWith(' typing')).sort();
    assert.deepEqual(texts, ['after typing', 'before typing'], 'each text once after the relaunch replay');
    assert.equal(g.typing.stats().shown, 0, 'nothing replayed after the cursor');
  } finally { if (g) await g.cleanup(); else await f.cleanup(); }
});

// MSGR-14.18-DESKTOP: typing.ts checks the switch (and messages.ts typing() the block and the listed row) when a signal is
// REQUESTED, but the document is sealed later, on the serial lane, and a 409/410 re-send later still. These cases hold the
// lane (fixtures/messages/harness.mjs holdLane: another job on the SAME sync.ts exclusive queue messages.ts seals on) and
// change the state INSIDE that job, through the production account-state reducers (account-sync.ts apply(): what a decrypted
// privacySync / blockSync from the phone runs, on that very queue), so the change lands after the request and before the
// seal or re-send. The measured signal is the relay capture (PUT /v1/messages/<alice>) and the persisted records.
// Pre-fix red run retained in fixtures/typing/retained/ (fixtures/typing/prefix-red.mjs).
/** The production account-state apply of `event`, as sync.ts hands a decrypted own-device document to it (on the lane). */
const phoneApplies = (f, event) => () => f.h.account.apply({}, encodeAccountDocument(event));
/**
 * Requests a typing start in Alice's chat while the lane is held; resolves once its seal is queued behind the held job, with
 * the request's own (still pending) answer wrapped, so this resolving never waits on it.
 */
async function startBehind(f, lane) {
  await within(lane.entered, 'another job holds the serial lane');
  const queued = f.laneQueued(), typed = set(f, ALICE, true);
  await within(queued, 'the typing seal is queued on the lane behind the held job');
  assert.equal(f.typing.stats().sent, 1, 'the request-time checks passed: the switch was on and the delivery session online');
  return { typed };
}

test('MSGR-14.18 AC1 a typing start waiting behind another lane job, then a privacySync turning typing indicators off applied before its seal: nothing reaches the relay', async () => {
  const f = await messagesFixture({ typing: true }), lane = f.holdLane();
  try {
    const outboxBefore = outboxRecord(f), progressBefore = JSON.stringify(readMessagesProgress(f.h.store()));
    const { typed } = await startBehind(f, lane);
    await within(lane.release(phoneApplies(f, events.privacySync(f.h.clock.now + 1, { typingIndicators: false }))), 'the privacySync applied on the lane');
    assert.equal(readApplied(f.h.store()).settings.typingIndicators, false, 'the synced switch is off before the seal runs');
    assert.deepEqual(await within(typed, 'the queued typing request answered'), { schemaVersion: 1, signalled: false }, 'pre-fix red anchor: the queued start was sealed and sent');
    await f.settled('nothing sent');
    assert.deepEqual(f.puts(alice), [], 'the relay capture holds nothing for Alice');
    assert.equal(outboxRecord(f), outboxBefore, 'the sealed session/outbox record is byte-identical');
    assert.equal(JSON.stringify(readMessagesProgress(f.h.store())), progressBefore, 'nothing retained, no device set or session refresh recorded');
  } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
});

test('MSGR-14.18 AC1 positive control: the same held lane released with the switch still on, the queued start IS sealed and reaches Alice', async () => {
  const f = await messagesFixture({ typing: true }), lane = f.holdLane();
  try {
    const { typed } = await startBehind(f, lane);
    await within(lane.release(() => undefined), 'the held job finished');
    assert.deepEqual(await within(typed, 'the queued typing request answered'), { schemaVersion: 1, signalled: true });
    await f.settled('started sent');
    assert.deepEqual(f.puts(alice).map((p) => p.status), [409, 200], 'the hold alone suppresses nothing (the 409 teaches Alice\'s second device)');
  } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
});

test('MSGR-14.18 AC1 a typing start waiting behind another lane job, then the peer blocked (blockSync) or the chat no longer listed before its seal: nothing reaches the relay', async () => {
  const delist = (f) => async () => {
    const applied = readApplied(f.h.store());
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      conversations: applied.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === alice ? { ...c, requestState: 'pending' } : c)) });
  };
  for (const [name, change] of [['blocked', (f) => phoneApplies(f, events.blockSync(f.h.clock.now + 1, alice, true))], ['no longer listed', delist]]) {
    const f = await messagesFixture({ typing: true }), lane = f.holdLane();
    try {
      const outboxBefore = outboxRecord(f), { typed } = await startBehind(f, lane);
      await within(lane.release(change(f)), `${name}: applied on the lane`);
      assert.deepEqual(await within(typed, `${name}: the queued typing request answered`), { schemaVersion: 1, signalled: false }, `${name}: pre-fix red anchor: sealed and sent`);
      await f.settled(`${name}: nothing sent`);
      assert.deepEqual(f.puts(alice), [], `${name}: the relay capture holds nothing for Alice`);
      assert.equal(outboxRecord(f), outboxBefore, `${name}: the session/outbox record is byte-identical`);
    } finally { await lane.release().catch(() => undefined); await f.cleanup(); }
  }
});

test('MSGR-14.18 AC2 a typing document answered 409, then the peer blocked before the bounded re-send: no re-send reaches the relay, nothing is retained, nothing leaves later', async () => {
  const f = await messagesFixture({ typing: true }), relay = f.holdSendNow();
  let lane = null;
  try {
    const outboxBefore = outboxRecord(f);
    // The first batch addresses Alice's device 1 only; the scripted relay answers 409 (her second device is missing).
    const typed = set(f, ALICE, true);
    await within(relay.entered, 'the first typing batch reached the relay edge (held, unanswered)');
    lane = f.holdLane();
    await within(lane.entered, 'another job holds the serial lane');
    const queued = f.laneQueued();
    relay.release();
    await within(queued, 'the 409 answer\'s correction and re-send is queued on the lane behind the held job');
    // Between the answer and the re-send: the phone blocks Alice (the production blockSync reducer, on the lane).
    await within(lane.release(phoneApplies(f, events.blockSync(f.h.clock.now + 1, alice, true))), 'the blockSync applied on the lane');
    assert.deepEqual(await within(typed, 'the first send answered'), { schemaVersion: 1, signalled: true }, 'the 409-answered batch did reach the relay');
    await f.settled('correction settled');
    assert.deepEqual(f.puts(alice).map((p) => [p.status, p.body.messages.map((m) => m.destinationDeviceId)]), [[409, [1]]],
      'pre-fix red anchor: the corrected re-send to devices [1, 2] reached the relay');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'the dropped typing item was never retained');
    assert.equal(outboxRecord(f), outboxBefore, 'the session/outbox record is byte-identical: nothing parked or pending for it');
    f.h.disconnect(); await f.h.reconnect(); await f.settled('reconnected');
    assert.deepEqual(f.puts(alice).map((p) => p.status), [409], 'nothing for that document leaves after a reconnect either');
  } finally { relay.release(); if (lane) await lane.release().catch(() => undefined); await f.cleanup(); }
});

// MSGR-14.17-DESKTOP (tests named MSGR-14.17): a typing indicator never outlives the sender's stop or a sent file. Each case
// runs through the production receive / send path (real libsignal peers, the controlled relay fake) and was red on the
// pre-fix base (fixtures/typing/prefix-red.mjs <base> MSGR-14.17, retained/prefix-red-typing-msgr-14-17.log).
const idle = { schemaVersion: 1, active: false, phrase: '' };
/** A content-schema attachment document (the producer's fields; its pointer is never fetched: the sink is the scenario's). */
const attachmentDoc = (timestamp) => ({ v: 1, kind: 'attachment', timestamp, attachments: [{ attachmentId: randomUUID(), contentType: 'application/octet-stream',
  digest: Buffer.alloc(32, 1).toString('base64'), key: Buffer.alloc(32, 2).toString('base64'), nonce: Buffer.alloc(12, 3).toString('base64'), size: 64, viewOnce: false }] });

test('MSGR-14.17 AC1 a peer\'s started (sentAt T) received AFTER its stopped (sentAt T+1) leaves typing.status inactive; in order, a newer start still shows', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('stopped', T + 1), { timestamp: T + 1 })]);
    await f.deliver([await f.frame(a1, typingDoc('started', T), { timestamp: T })]);
    assert.deepEqual(await status(f, ALICE), idle, 'pre-fix red anchor: the start that arrived after its own stop revived the indicator');
    assert.equal(f.typingTimers().length, 0, 'no expiry timer was armed for it');
    await f.deliver([await f.frame(a1, typingDoc('started', T + 1), { timestamp: T + 1 })]);
    assert.deepEqual(await status(f, ALICE), idle, 'a start at the same sentAt as the stop is not newer either');
    // The other order (positive control): a start newer than the stop shows, and its own later stop clears it.
    await f.deliver([await f.frame(a1, typingDoc('started', T + 2), { timestamp: T + 2 })]);
    assert.deepEqual(await status(f, ALICE), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` }, 'a newer start shows');
    await f.deliver([await f.frame(a1, typingDoc('stopped', T + 3), { timestamp: T + 3 })]);
    assert.deepEqual(await status(f, ALICE), idle, 'its stop clears it');
    assert.equal(f.typing.stats().expired, 0, 'nothing here was the expiry timer');
  } finally { await f.cleanup(); }
});

test('MSGR-14.17 AC2 one character typed and deleted within 1 s, the started PUT held at the relay: the capture records started before stopped', async () => {
  const f = await messagesFixture({ typing: true });
  let relay = null;
  try {
    // Alice's device set learned first (a text's 409 + corrected re-send), so each typing document is ONE batch to [1, 2].
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'before typing', quoteRef: '' }); await f.settled('text delivered');
    await aliceReads(f);
    const before = f.puts(alice).length;
    relay = f.holdNextSendNow();
    const typed = set(f, ALICE, true);
    await within(relay.entered, 'the started PUT reached the relay edge (held, unanswered)');
    f.advance(400);
    const queued = f.laneQueued(), deleted = set(f, ALICE, false);
    await within(queued, 'the stopped seal is queued on the lane');
    // A later lane job runs only once the stopped was sealed and staged; one macrotask turn then drains its continuations.
    const barrier = f.holdLane();
    await within(barrier.entered, 'the lane passed the stopped seal'); await within(barrier.release(), 'the barrier job finished');
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(f.puts(alice).slice(before), [], 'nothing reached the relay while the started is held');
    relay.release();
    assert.deepEqual(await within(typed, 'the started answered'), { schemaVersion: 1, signalled: true });
    assert.deepEqual(await within(deleted, 'the stopped answered'), { schemaVersion: 1, signalled: true });
    await f.settled('both delivered');
    assert.deepEqual(f.puts(alice).slice(before).map((p) => p.status), [200, 200], 'two batches, each delivered');
    for (const n of [1, 2]) {
      const actions = (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text)).map((d) => `${d.kind}:${d.action}`);
      assert.deepEqual(actions, ['typing:started', 'typing:stopped'], `pre-fix red anchor: the stopped overtook the held started (device ${n})`);
    }
  } finally { relay?.release(); await f.cleanup(); }
});

test('MSGR-14.17 AC3 a peer shown typing, then their attachment message received: typing.status inactive at once, with no clock advance', async () => {
  const { f, a1, T } = await withAlice();
  try {
    await f.deliver([await f.frame(a1, typingDoc('started', T))]);
    assert.equal((await status(f, ALICE)).active, true, 'positive control: shown typing');
    // A refused attachment (no sink composed: `unavailable`) ends nothing.
    const unavailable = f.messages.refusals().unavailable;
    await f.deliver([await f.frame(a1, attachmentDoc(T + 1), { timestamp: T + 1 })]);
    assert.deepEqual([f.messages.refusals().unavailable - unavailable, (await status(f, ALICE)).active], [1, true], 'a refused attachment leaves the indicator');
    const recorded = [];
    f.h.hooks.attachments = () => ({ received: async (_ref, doc) => { recorded.push(doc.timestamp); }, holds: () => false });
    await f.deliver([await f.frame(a1, attachmentDoc(T + 2), { timestamp: T + 2 })]);
    assert.deepEqual(recorded, [T + 2], 'the attachment was accepted through the production receive path');
    assert.deepEqual(await status(f, ALICE), idle, 'pre-fix red anchor: the indicator outlived the sent file');
    assert.deepEqual([f.typingTimers().length, f.typing.stats().expired], [0, 0], 'its expiry timer cancelled, never fired (no advance)');
  } finally { await f.cleanup(); }
});

// MSGR-11.134-DESKTOP (tests named MSGR-11.134; the MSGR-14.17-DESKTOP review nit): one peer's typing chain had no deadline of
// its own, so a stalled sendNow PUT held every later typing document for that peer (its stopped included) for as long as the
// relay kept it. Each round trip now races its own typingSendDeadlineMs on the injected timer port (the harness's
// sendDeadlines, fired only by advance()). Red on the pre-fix base (fixtures/typing/prefix-red.mjs <base> MSGR-11.134,
// retained/prefix-red-typing-msgr-11-134.log), where the export is absent and the planned value stands in.
const deadlineMs = messagesDist.typingSendDeadlineMs ?? 10_000;
/** Alice's device set learned first (a text's 409 + corrected re-send), so each typing document is ONE batch to [1, 2]. */
async function learnAlice(f) {
  await f.call('messages.send', { ref: await f.ref(ALICE), text: 'before typing', quoteRef: '' }); await f.settled('text delivered');
  await aliceReads(f);
  return f.puts(alice).length;
}

test('MSGR-11.134 AC1 a started PUT stalled at the relay holds the same peer\'s stopped only until its deadline: then the stopped reaches each of Alice\'s devices', async () => {
  const f = await messagesFixture({ typing: true });
  let relay = null;
  try {
    const before = await learnAlice(f);
    relay = f.holdNextSendNow();
    const typed = set(f, ALICE, true);
    await within(relay.entered, 'the started PUT reached the relay edge (held, never answered)');
    const armedWhileHeld = f.sendDeadlines().length;
    f.advance(400);
    const queued = f.laneQueued(), deleted = set(f, ALICE, false);
    await within(queued, 'the stopped seal is queued on the lane');
    // A later lane job runs only once the stopped was sealed and staged behind the started; one macrotask turn drains it.
    const barrier = f.holdLane();
    await within(barrier.entered, 'the lane passed the stopped seal'); await within(barrier.release(), 'the barrier job finished');
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(f.puts(alice).slice(before), [], 'nothing reached the relay while the started is held');
    // The measured boundary: 1 ms before the started's deadline nothing fires and the stopped still waits behind it.
    f.advance(deadlineMs - 400 - 1);
    const armedAtBoundary = f.sendDeadlines().length;
    assert.deepEqual(f.puts(alice).slice(before), [], 'negative control: the stopped still waits at deadline - 1 ms');
    f.advance(1);
    assert.deepEqual(await within(deleted, 'pre-fix red anchor: the stopped left once the stalled started passed its deadline'), { schemaVersion: 1, signalled: true });
    assert.deepEqual([armedWhileHeld, armedAtBoundary], [1, 1], 'the held round trip armed ONE deadline, still unfired at deadline - 1 ms');
    assert.deepEqual(await within(typed, 'the stalled started answered at its deadline'), { schemaVersion: 1, signalled: false }, 'expiry answers as a failed send');
    assert.deepEqual(f.sendDeadlines(), [], 'the stopped\'s own deadline was cancelled when its round trip settled');
    assert.deepEqual(f.puts(alice).slice(before).map((p) => p.status), [200], 'only the stopped reached the relay; the started is still held');
    const stoppedAt = [];
    for (const n of [1, 2]) {
      const docs = (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text));
      assert.deepEqual(docs.map((d) => `${d.kind}:${d.action}`), ['typing:stopped'], `device ${n} decrypts the stopped document`);
      stoppedAt.push(docs[0].timestamp);
    }
    // Released late, the started still leaves (it was never cancelled), dated before the stop: a receiver ignores a started
    // not newer than that sender's last stop (MSGR-14.17-DESKTOP), so the late arrival never revives the indicator.
    relay.release();
    await f.settled('the late started answered');
    for (const n of [1, 2]) {
      const docs = (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text));
      assert.deepEqual(docs.map((d) => `${d.kind}:${d.action}`), ['typing:started'], `device ${n} gets the late started`);
      assert.ok(docs[0].timestamp < stoppedAt[n - 1], `device ${n}: the late started is dated before the stop`);
    }
    assert.deepEqual(f.sendDeadlines(), [], 'no deadline is left armed');
  } finally { relay?.release(); await f.cleanup(); }
});

test('MSGR-11.134 AC2 a round trip that settles before its deadline cancels it: each send (the 409 batch and its re-send) armed one, none is left armed', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    assert.deepEqual(await set(f, ALICE, true), { schemaVersion: 1, signalled: true });
    await f.settled('started sent');
    assert.deepEqual(f.puts(alice).map((p) => p.status), [409, 200], 'the unchanged first send: 409, then the corrected re-send');
    assert.equal(f.sendDeadlines.armed(), 2, 'pre-fix red anchor: no round trip armed a deadline');
    assert.deepEqual(f.sendDeadlines(), [], 'each deadline was cancelled when its round trip settled');
    assert.deepEqual(await aliceReads(f), [canonical(typingDoc('started', f.h.clock.now)), canonical(typingDoc('started', f.h.clock.now))], 'unchanged delivery');
  } finally { await f.cleanup(); }
});

test('MSGR-11.134 AC2 explicit stop (distinct from the deadline): stop() with a stalled round trip sends nothing further; its later deadline only answers false', async () => {
  const f = await messagesFixture({ typing: true });
  let relay = null;
  try {
    const before = await learnAlice(f);
    relay = f.holdNextSendNow();
    const typed = set(f, ALICE, true);
    await within(relay.entered, 'the started PUT reached the relay edge (held)');
    f.messages.stop();
    assert.equal(await f.messages.typing(await f.ref(ALICE), 'stopped'), false, 'a stopped message path seals and sends nothing');
    f.advance(deadlineMs);
    assert.deepEqual(await within(typed, 'pre-fix red anchor: the stalled started answered at its deadline after stop()'), { schemaVersion: 1, signalled: false });
    assert.deepEqual(f.sendDeadlines(), [], 'the deadline fired once; nothing is left armed');
    relay.release();
    await within(f.messages.settled(), 'the stopped message path quiesced once the held PUT was answered');
    assert.deepEqual(f.puts(alice).slice(before).map((p) => p.status), [200], 'only the started that had already left reached the relay');
    for (const n of [1, 2]) assert.deepEqual((await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text).action), ['started'], `device ${n}: no stopped after stop()`);
  } finally { relay?.release(); await f.cleanup(); }
});
