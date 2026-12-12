// MSGR-33.14-DESKTOP AC1 through the production inbound dispatcher: a groupDisband is a HINT. The linked desktop, the member who sends it
// (an active member of the group with NO direct chat) and the other accounts are real libsignal devices over the real encrypted store,
// the production messages.ts receive loop fed by the real delivery session (persist, ack, process), the production httpsGroups client
// over the relay fake transcribed from msgr-server's group routes, group-disband.ts and THE wipe routine (group-wipe.ts), all composed
// as main.ts composes them (fixtures/messages/harness.mjs, fixtures/groups/state.mjs). Only the relay (the HTTP edge) and the clock are
// controlled. Every wait is on a production settled() signal, bounded and named.
// Signal first (MSGR-33.14 fix-cause): the clauses that go red on the base (no handler: the document is `unsupported` and nothing is wiped)
// are the 404 wipe, the retry on connect and the own-device ones; the 200 / 403 drops and the no-request guards are green controls there
// (retained: fixtures/groups/retained/msgr-33-14-prefix-red.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentRecordId } from '../dist/main/attachments.js';
import { chatRef } from '../dist/main/chats.js';
import { messageRef } from '../dist/main/search.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { GROUP_ATTACHMENT, MARKER, alice, assertWiped, controls, disbandFrame, disbandText, groupId, held, seedBookClub, sender } from './fixtures/groups/disband.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';

const gets = (g) => g.relay.used('GET', `/v1/groups/${groupId}`).length;
/** A fixture with the group seeded through production paths; `body` gets (g, ctx). */
async function withGroup(body, { seed = true } = {}) {
  const g = await groupsFixture({ extraMembers: 1 });
  try { await body(g, seed ? await seedBookClub(g) : { gid: groupId, conversations: [], ids: [], refs: [] }); } finally { await g.cleanup(); }
}
const deliverDisband = async (g, options) => g.f.deliver([await disbandFrame(g.f, g.f.device(sender), options)]);

test('MSGR-33.14 AC1 a groupDisband whose GET answers 200 is dropped: nothing is deleted, one GET, no journal', async () => {
  await withGroup(async (g, ctx) => {
    const before = await held(g, ctx), control = await controls(g);
    assert.ok(before.group && before.conversations.length > 0 && before.senderKeys.length >= 2 && before.groupFile && before.pointers >= 1 && before.accountKeys.length >= 2, 'fixture: the group is fully held');
    await deliverDisband(g);
    assert.equal(gets(g), 1, 'exactly one GET /v1/groups/<id>');
    assert.deepEqual(await held(g, ctx), before, 'every held record is byte-for-byte what it was');
    assert.deepEqual(await controls(g), control);
  });
});

test('MSGR-33.14 AC1 a groupDisband whose GET answers 403 is dropped: nothing is deleted (a pre-handler 403 and the handler\'s own "not a member" 403)', async () => {
  await withGroup(async (g, ctx) => {
    const before = await held(g, ctx);
    g.relay.mode.get = 'forbidden';
    await deliverDisband(g);
    assert.equal(gets(g), 1);
    assert.deepEqual(await held(g, ctx), before, 'a pre-handler 403 deletes nothing');
    g.relay.mode.get = undefined;
    const record = g.relay.groups.get(groupId);
    record.members = record.members.filter((m) => m.aci !== g.own);
    await deliverDisband(g, { text: disbandText(groupId, 1_800_000_000_001) });
    assert.equal(gets(g), 2);
    assert.deepEqual(await held(g, ctx), before, 'the handler\'s notMember 403 deletes nothing');
  });
});

test('MSGR-33.14 AC1 a network error is retried on the next connect: nothing is deleted meanwhile, then the 404 wipes', async () => {
  await withGroup(async (g, ctx) => {
    const before = await held(g, ctx);
    g.relay.mode.get = 'down';
    await deliverDisband(g);
    assert.equal(gets(g), 1);
    assert.deepEqual(await held(g, ctx), { ...before, disbandJournal: [groupId] }, 'only the pending check is recorded');
    // No timer retries it: another settle with the relay still down asks nothing.
    await g.settled('still down');
    assert.equal(gets(g), 1, 'no timer-driven retry');
    g.relay.disband(groupId); g.relay.mode.get = undefined;
    await g.f.h.reconnect(); await g.settled('reconnected');
    assert.equal(gets(g), 2, 'asked again on the connect');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC1 the pending check survives a relaunch: every connect after it asks again, a bare 404 keeps it and the handler\'s 404 wipes', async () => {
  await withGroup(async (g, ctx) => {
    g.relay.mode.get = 'down';
    await deliverDisband(g);
    assert.deepEqual((await held(g, ctx)).disbandJournal, [groupId]);
    g.relay.disband(groupId); g.relay.mode.get = undefined;
    // The relaunch's own first connect reaches the new composition before the group relay is chained onto it (fixtures/groups/state.mjs):
    // its GET meets the harness's bare 404, which proves nothing about the group, so the group stays held and the hint stays journalled.
    await g.relaunch(); await g.settled('relaunched');
    const kept = await held(g, ctx);
    assert.deepEqual([kept.group, kept.disbandJournal], [true, [groupId]], 'the journal survived the restart and a bare 404 changed nothing');
    await g.f.h.reconnect(); await g.settled('reconnected after the relaunch');
    assert.equal(gets(g), 2, 'the relay was asked again on the next connect');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC1 a groupDisband whose GET answers 404 wipes the group: conversation, messages, reactions, pins, draft, attachment file, group key, sender keys, notifications, no system row', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, control = await controls(g), requests = (await f.call('chats.status')).requests, osBefore = f.osNotifications.length, putsBefore = f.puts(sender).length;
    const ownBefore = await held(g, ctx);
    assert.ok(ownBefore.activity.length > 0 && ownBefore.stories === 1 && ownBefore.drafts.length === 1, 'fixture: activity, a story and a draft are held');
    g.relay.disband(groupId);
    await deliverDisband(g);
    const after = await assertWiped(g, ctx);
    assert.equal(after.pointers, 0);
    assert.deepEqual(await controls(g), control, 'a direct chat\'s file and transcript are untouched');
    assert.deepEqual(f.wipeCancels.filter((r) => r === ctx.ref), [ctx.ref], 'the group conversation\'s notifications were cancelled');
    assert.deepEqual(ctx.conversations.map(chatRef), [ctx.ref]);
    // The 1:1 conversation of the SENDER: none, no request, no started record, no OS notification, no receipt.
    assert.equal(f.h.chats.members().some((m) => m.aci === sender), false, 'no direct chat with the sender');
    assert.equal(f.h.chats.pending().some((p) => p.aci === sender), false, 'no message request');
    assert.equal((await f.call('chats.status')).requests, requests, 'the request count is unchanged');
    assert.equal(f.h.store().get('session', 'chat-started'), undefined, 'no chat started');
    assert.equal(f.osNotifications.length, osBefore, 'no OS notification');
    assert.equal(f.reactionNotes.next(), null, 'no in-window notification');
    assert.equal(f.puts(sender).length, putsBefore, 'no delivery receipt to the sender');
    assert.equal(f.h.search.query(MARKER).length, 0);
    assert.equal(await f.h.store().getAttachment(`msgr-attachment/${GROUP_ATTACHMENT}`), undefined);
  });
});

test('MSGR-33.14 AC1 the wipe keeps what another chat still holds: a file another live pointer names and the reaction / pin keys of an id another chat holds live', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, store = f.h.store(), shared = `${sender}:${ctx.T}`;
    // A direct chat holds a message with the SAME <author>:<ts> id as the member's group text, and a pointer naming the group's file.
    await f.h.search.recordMessageHistory([{ conversationId: ctx.direct, id: shared, at: ctx.T, outgoing: false, text: 'quartz-direct-shared', expiresAt: null }]);
    await store.put('inbox', attachmentRecordId(messageRef(ctx.direct, shared)), { format: 'msgr-attachment/1', outgoing: false, state: 'ready',
      files: [{ attachmentId: GROUP_ATTACHMENT, contentType: 'image/png', key: 'a2V5', nonce: 'bm9uY2U=', digest: 'ZGlnZXN0', size: 8, fileName: null, stored: true }] });
    const versions = () => Object.keys(store.get('profile', 'account-state')?.versions ?? {});
    assert.ok(versions().includes(`reaction:${shared}`) && versions().includes(`pin:${shared}`), 'fixture: the phone\'s reaction and pin keys exist');
    g.relay.disband(groupId);
    await deliverDisband(g);
    const after = await held(g, ctx);
    assert.deepEqual([after.group, after.conversations, after.pointers, after.wipeJournal], [false, [], 0, 0], 'the group itself is wiped');
    assert.equal(after.groupFile, true, 'the file a direct chat\'s live pointer still names stays');
    assert.ok(versions().includes(`reaction:${shared}`) && versions().includes(`pin:${shared}`), 'the keys of an id the direct chat holds live stay');
    assert.equal(versions().includes(`draft:group:${groupId}`), false, 'the group\'s own draft key is still dropped');
    assert.deepEqual(after.senderKeys, [], 'every sender key is dropped');
  });
});

test('MSGR-33.14 AC1 a groupDisband for a group not held, or from a sender who is not an active member of the held one, makes no request', async () => {
  await withGroup(async (g) => {
    const other = '77777777-7777-4777-8777-777777777777';
    await g.f.pairWith(g.f.device(sender)); await g.f.pairWith(g.f.device(alice, 1));
    await deliverDisband(g, { text: disbandText(other) });
    assert.equal(g.relay.used('GET').length, 0, 'an unheld group: no GET');
    // Alice has a direct chat (so authorize-before-decrypt admits her) but is not on the group's roster.
    await g.f.deliver([await disbandFrame(g.f, g.f.device(alice, 1))]);
    assert.equal(g.relay.used('GET').length, 0, 'a non-member sender: no GET');
    assert.deepEqual((await held(g, { gid: groupId, conversations: [], ids: [], refs: [] })).disbandJournal, [], 'nothing journalled');
    assert.equal(g.f.h.chats.members().some((m) => m.groupId === groupId), true, 'the group is still held');
  }, { seed: false });
});

test('MSGR-33.14 AC1 a duplicate groupDisband while one check is pending makes no second request', async () => {
  await withGroup(async (g) => {
    await g.f.pairWith(g.f.device(sender));
    g.relay.mode.get = 'down';
    await deliverDisband(g);
    await deliverDisband(g, { text: disbandText(groupId, 1_800_000_000_002) });
    assert.equal(gets(g), 1, 'one GET for two documents');
    assert.deepEqual((await held(g, { gid: groupId, conversations: [], ids: [], refs: [] })).disbandJournal, [groupId], 'one pending entry');
  }, { seed: false });
});

test('MSGR-33.14 AC1 refusals before any request: a group-tagged envelope is unsupported, a malformed id malformed, tampered ciphertext decrypt, a typing tag unsupported', async () => {
  await withGroup(async (g) => {
    const f = g.f, x = f.device(sender), refusals = () => f.messages.refusals();
    await f.pairWith(x);
    // The sender's FIRST message to this computer, tampered: a new session derived from altered bytes fails its MAC (a later
    // prekey message of an established session would ignore an altered tail, so the tamper goes first).
    const decrypt = refusals().decrypt;
    await deliverDisband(g, { tamper: true });
    assert.equal(refusals().decrypt, decrypt + 1, `tampered ciphertext is a decrypt failure, never a network failure ${JSON.stringify(refusals())}`);
    await f.deliver([await f.frame(x, await x.distribution(groupId))]);
    const unsupported = refusals().unsupported;
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: sender, sourceDeviceId: 1, timestamp: f.h.clock.now, groupId, content: await x.groupSeal(groupId, disbandText()) })]);
    assert.equal(refusals().unsupported, unsupported + 1, 'a groupDisband inside a group envelope is unsupported');
    const malformed = refusals().malformed;
    await deliverDisband(g, { text: disbandText('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA') });
    assert.equal(refusals().malformed, malformed + 1, 'a non-lowercase group id is malformed');
    await deliverDisband(g, { type: 'typing' });
    assert.equal(refusals().unsupported, unsupported + 2, 'a groupDisband under the typing tag is unsupported');
    assert.equal(g.relay.used('GET').length, 0, 'no request for any of them');
    assert.deepEqual((await held(g, { gid: groupId, conversations: [], ids: [], refs: [] })).disbandJournal, [], 'nothing journalled');
  }, { seed: false });
});

test('MSGR-33.14 AC1 the own phone\'s groupDisband (a plain ciphertext envelope from this aci, never `sync`) is checked and wipes through sync.ts', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, ownFrame = async (text) => messageFrame({ type: 'ciphertext', sourceAci: f.h.ctx.aci, sourceDeviceId: f.h.phone.deviceId, timestamp: f.h.clock.now,
      content: await f.h.phone.seal(f.h.ctx.deviceId, text) });
    // A document of another kind from the own phone applies nothing and asks nothing.
    const before = await held(g, ctx);
    await f.deliver([await ownFrame(JSON.stringify(textDoc(f.h.clock.now, 'quartz-own-text')))]);
    assert.equal(g.relay.used('GET').length, 0, 'a non-disband own document asks nothing');
    assert.deepEqual(await held(g, ctx), before);
    g.relay.disband(groupId);
    await f.deliver([await ownFrame(disbandText())]);
    assert.equal(gets(g), 1, 'one GET');
    await assertWiped(g, ctx);
  });
});
