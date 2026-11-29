// MSGR-19.6-DESKTOP AC1 / AC2 / AC4 through the production receive path: real libsignal frames from Alice (another account)
// sealed with the published content-schema `reaction` document, persisted by the real delivery session, authorized before
// decrypt and applied by messages.ts -> reactions.ts applyPeerReaction(), then handed to reaction-notify.ts composed as
// main.ts composes it (fixtures/messages/harness.mjs). The texts and attachments reacted to were sent by this account through
// messages.send and the production attachment path (fixtures/attachments/harness.mjs). Only the window focus and the OS
// notification sender (main.ts: Electron Notification) are seams; the in-window feed is read through the production
// dispatcher (notify.next). Every negative runs beside a positive control in the same harness, so a dormant hook cannot pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentNamespace, attachmentRecordId } from '../dist/main/attachments.js';
import { maxTranscript } from '../dist/main/search.js';
import { readApplied, linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell';
const reactionDoc = (timestamp, targetTimestamp, targetAuthorAci, emoji, remove = false) => ({ v: 1, kind: 'reaction', timestamp, targetTimestamp, targetAuthorAci, emoji, remove });
const liked = (noun) => ({ title: ALICE, body: `${ALICE} liked your ${noun}` });
const none = { schemaVersion: 1, found: false, ref: '', title: '', body: '' };

/** Alice's synced chat without its disappearing timer (the retained vector sets 1 h), as test/reactions.test.mjs. */
async function untimed(f) {
  const store = f.h.store(), a = readApplied(store);
  await store.put(syncNamespace, linkedStateRecordId, { ...a, conversations: a.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === alice ? { ...c, timerSeconds: 0 } : c)) });
  await f.settled('untimed');
}
/** Sends `text` to Alice; both of her devices read it (their sessions exist after). Its document timestamp. */
async function sendText(f, text) {
  f.h.clock.now += 1000;
  const T = f.h.clock.now, answer = await f.call('messages.send', { ref: await f.ref(ALICE), text, quoteRef: '' });
  assert.equal(answer.sent, true, 'fixture: the text was sent');
  await f.settled('sent');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  await f.h.phoneReads();
  return { T, messageRef: answer.messageRef };
}
/** Alice (device 1) reacts; waits for persistence, ack and the message path. */
async function aliceReacts(f, targetTimestamp, targetAuthorAci, emoji = '👍', remove = false) {
  f.h.clock.now += 1000;
  const frame = await f.frame(f.device(alice, 1), reactionDoc(f.h.clock.now, targetTimestamp, targetAuthorAci, emoji, remove));
  await f.deliver([frame]);
  return frame;
}
const take = (f) => f.call('notify.next', {});
/** Everything shown: the OS notifications and every in-window item still pending (taken). */
async function shown(f) {
  const pending = [];
  for (let a = await take(f); a.found; a = await take(f)) pending.push({ ref: a.ref, title: a.title, body: a.body });
  return { os: f.osNotifications.splice(0), pending };
}

test('AC1 window unfocused: Alice reacting to a text this account sent raises ONE OS notification titled with her name, body "<name> liked your comment"', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendText(f, 'my words to react to');
    f.notifyWindow.focused = false;
    await aliceReacts(f, T, f.h.ctx.aci);
    assert.deepEqual(await shown(f), { os: [liked('comment')], pending: [] }, 'exactly one OS notification, nothing in-window');
  } finally { await f.cleanup(); }
});

test('AC1 surface boundary: the same reaction with the window FOCUSED raises no OS notification; one in-window item for that chat, taken once', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendText(f, 'focused words');
    f.notifyWindow.focused = true;
    await aliceReacts(f, T, f.h.ctx.aci, '❤️');
    assert.deepEqual(f.osNotifications, [], 'no OS notification while focused');
    assert.deepEqual(await take(f), { schemaVersion: 1, found: true, ref: await f.ref(ALICE), ...liked('comment') });
    assert.deepEqual(await take(f), none, 'taken once: never delivered again');
  } finally { await f.cleanup(); }
});

test('MSGR-11.196 cross-chat reaction preserves the cached transcript', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T, messageRef } = await sendText(f, 'a target in another chat');
    const own = f.h.ctx.aci, search = f.h.search, ref = await f.ref(ALICE);
    const { id: conversationId } = f.h.chats.members().find((m) => m.row.ref === ref);
    await search.recordMessageHistory(Array.from({ length: maxTranscript }, (_, i) => ({
      conversationId, id: `${alice}:${T - i - 1}`, at: T - i - 1, outgoing: false, text: 'Earlier message', expiresAt: null,
    })));
    assert.equal((await f.call('messages.open', { chatRef: ref, messageRef })).count, maxTranscript);

    const self = await f.ref('Note to Self');
    f.h.clock.now += 1000;
    const note = await f.call('messages.send', { ref: self, text: 'a note in the open chat', quoteRef: '' });
    assert.equal(note.sent, true, 'fixture: the Note to Self message was sent');
    await f.settled('Note to Self sent');
    const opened = await f.call('messages.open', { chatRef: self, messageRef: '' });
    assert.equal(opened.found, true);
    assert.equal(opened.count, 1);
    const cached = search.transcript(self, null);
    assert.equal(cached.messages[0].text, 'a note in the open chat');

    f.notifyWindow.focused = true;
    await aliceReacts(f, T, own);
    const target = search.quotable(ref, messageRef);
    assert.equal(target?.reactions?.[alice]?.[1], '👍', 'the reaction was applied');
    assert.deepEqual(await shown(f), { os: [], pending: [{ ref, ...liked('comment') }] }, 'one in-window notification');
    assert.ok(search.transcript(self, null) === cached, 'the open chat keeps the same cached transcript object');
  } finally { await f.cleanup(); }
});

test('AC2 per content type: a photo this account sent yields "liked your photo", a file "liked your file", a text "liked your comment" (three distinct bodies)', async () => {
  const a = await attachmentsFixture();
  const f = a.f;
  try {
    await untimed(f);
    const ref = await f.ref(ALICE), a1 = f.device(alice, 1);
    f.h.clock.now += 1000;
    const photo = await a.relay(ref, 'IMG_0001.PNG', 'image/png', pngFixture());
    await a.settled('photo sent');
    f.h.clock.now += 1000;
    const file = await a.relay(ref, 'notes.pdf', 'application/pdf', Buffer.from('%PDF-1.7 reaction notes'));
    await a.settled('file sent');
    assert.deepEqual([photo.sent, file.sent], [true, true], 'fixture: both attachments were sent');
    const received = await a.peerReceives(a1);
    await f.reads(f.device(alice, 2));
    const stampOf = (name) => received.find((r) => r.doc.attachments[0].fileName === name).doc.timestamp;
    const { T } = await sendText(f, 'a text among the files');
    f.notifyWindow.focused = false;
    await aliceReacts(f, stampOf('IMG_0001.PNG'), f.h.ctx.aci);
    await aliceReacts(f, stampOf('notes.pdf'), f.h.ctx.aci);
    await aliceReacts(f, T, f.h.ctx.aci);
    const { os } = await shown(f);
    assert.deepEqual(os, [liked('photo'), liked('file'), liked('comment')]);
    assert.equal(new Set(os.map((n) => n.body)).size, 3, 'the three kinds read differently');
  } finally { await a.cleanup(); }
});

test('MSGR-11.196 an applied reaction with off-schema sealed attachment metadata produces no notification', async () => {
  const a = await attachmentsFixture();
  const f = a.f;
  try {
    await untimed(f);
    const ref = await f.ref(ALICE), own = f.h.ctx.aci;
    f.h.clock.now += 1000;
    const file = await a.relay(ref, 'notes.pdf', 'application/pdf', Buffer.from('%PDF-1.7 reaction notes'));
    assert.equal(file.sent, true, 'fixture: the attachment was sent');
    await a.settled('attachment sent');
    const [{ doc }] = await a.peerReceives(f.device(alice, 1));
    await f.reads(f.device(alice, 2));
    const { T } = await sendText(f, 'a valid notification target');

    const store = f.h.store(), recordId = attachmentRecordId(file.messageRef);
    const record = store.get(attachmentNamespace, recordId);
    assert.equal(record.files.length, 1, 'fixture: the attachment metadata exists');
    await store.put(attachmentNamespace, recordId, { ...record, files: [] });

    for (const [focused, emoji] of [[false, '👍'], [true, '❤️']]) {
      f.notifyWindow.focused = focused;
      await aliceReacts(f, doc.timestamp, own, emoji);
      const target = f.h.search.quotable(ref, file.messageRef);
      assert.equal(target?.reactions?.[alice]?.[1], emoji, 'the reaction was applied');
      assert.deepEqual(await shown(f), { os: [], pending: [] }, `invalid metadata emits nothing (focused ${focused})`);
    }

    await aliceReacts(f, T, own);
    assert.deepEqual(await shown(f), { os: [], pending: [{ ref, ...liked('comment') }] }, 'one in-window notification for the valid target');
  } finally { await a.cleanup(); }
});

test('AC4 a reaction to a message this account did NOT author (Alice\'s own, applied) raises nothing; the positive control in the same run does', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendText(f, 'mine');
    f.h.clock.now += 1000;
    const P = f.h.clock.now;
    await f.deliver([await f.frame(f.device(alice, 1), textDoc(P, 'hers'))]);
    f.notifyWindow.focused = false;
    await aliceReacts(f, P, alice, '😂');
    assert.equal((await f.transcript(ALICE)).find((r) => !r.outgoing).reactions, '😂:1:0', 'the reaction WAS applied to her message');
    assert.deepEqual(await shown(f), { os: [], pending: [] }, 'nothing for a message this account did not author');
    f.notifyWindow.focused = true;
    await aliceReacts(f, P, alice, '👍');
    assert.deepEqual(await shown(f), { os: [], pending: [] }, 'nor in-window');
    f.notifyWindow.focused = false;
    await aliceReacts(f, T, f.h.ctx.aci);
    assert.deepEqual(await shown(f), { os: [liked('comment')], pending: [] }, 'positive control: the hook is live');
  } finally { await f.cleanup(); }
});

test('AC4 this account\'s OWN reaction (this computer\'s messages.react, the phone\'s sentSync reaction) raises nothing, focused or not', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T, messageRef } = await sendText(f, 'react to me myself');
    f.h.clock.now += 1000;
    const P = f.h.clock.now;
    await f.deliver([await f.frame(f.device(alice, 1), textDoc(P, 'hers to react to'))]);
    const theirs = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef, ref = await f.ref(ALICE);
    for (const focused of [false, true]) {
      f.notifyWindow.focused = focused;
      f.h.clock.now += 1000;
      for (const target of [messageRef, theirs]) assert.equal((await f.call('messages.react', { ref, messageRef: target, emoji: focused ? '🎉' : '🔥', remove: false })).reacted, true);
      await f.settled('own reactions');
      f.h.clock.now += 1000;
      await f.h.phoneSends([events.reaction(alice, f.h.clock.now, f.h.ctx.aci, T, '✅'), events.reaction(alice, f.h.clock.now + 1, alice, P, '✅')]);
      await f.settled('phone reactions');
      assert.deepEqual(await shown(f), { os: [], pending: [] }, `no notification for this account's own reactions (focused ${focused})`);
    }
    f.notifyWindow.focused = false;
    await aliceReacts(f, T, f.h.ctx.aci);
    assert.deepEqual(await shown(f), { os: [liked('comment')], pending: [] }, 'positive control: the hook is live');
  } finally { await f.cleanup(); }
});

test('AC4 boundaries: a removal, a replay of the same envelope, an older reaction and one naming an unknown message raise nothing beside the one that did', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendText(f, 'react once');
    f.notifyWindow.focused = false;
    const first = await aliceReacts(f, T, f.h.ctx.aci, '👍');
    assert.deepEqual(await shown(f), { os: [liked('comment')], pending: [] }, 'positive control');
    await f.deliver([first]);                                                        // the same envelope again
    await f.deliver([await f.frame(f.device(alice, 2), reactionDoc(f.h.clock.now, T, f.h.ctx.aci, '👍'))]); // the same reaction from her other device
    await f.deliver([await f.frame(f.device(alice, 1), reactionDoc(f.h.clock.now - 500, T, f.h.ctx.aci, '😮'))]); // older than the applied one
    await aliceReacts(f, T + 999, f.h.ctx.aci);                                      // a message this chat does not hold
    await aliceReacts(f, T, f.h.ctx.aci, '👍', true);                                // removed
    assert.equal((await f.transcript(ALICE))[0].reactions, '', 'the removal was applied');
    assert.deepEqual(await shown(f), { os: [], pending: [] }, 'no replay, older, unknown-target or removal notification');
  } finally { await f.cleanup(); }
});

test('the in-window feed carries no identifier: no aci, conversation or message id crosses notify.next', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T } = await sendText(f, 'private words');
    f.notifyWindow.focused = true;
    await aliceReacts(f, T, f.h.ctx.aci);
    const answer = JSON.stringify(await take(f));
    for (const id of [alice, f.h.ctx.aci, `${f.h.ctx.aci}:${T}`, 'conv-alice', '👍', 'private words']) assert.ok(!answer.includes(id), `no ${id} crosses`);
  } finally { await f.cleanup(); }
});
