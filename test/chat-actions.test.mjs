// MSGR-13.7-DESKTOP AC1/AC2 (main process): Pin / Unpin reorders the rows and syncs ONCE (one own-device convPinSync the phone
// decrypts), converging across replay / older / newer / offline / restart and holding against later snapshots in both
// directions; Mark as read clears the badge and syncs once (the existing messages.read path); Delete (this device only) purges
// this computer's history, index, attachment records, draft and activity, sends NOTHING (the session/outbox record and the
// account state byte-identical, no request at the network edge, the phone receives nothing) and a later snapshot cannot
// bring the chat back. Everything runs the PRODUCTION path: dispatcher -> chat-actions-boundary.ts -> chat-actions.ts ->
// account-sync.ts emit / chats.ts / search.ts over the real store and the real outbox/delivery session
// (fixtures/chat-actions/state.mjs over fixtures/account-sync/harness.mjs: real libsignal phone; fakes only at the network
// edge and the clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAccountState } from '../dist/main/account-sync-reducers.js';
import { attachmentRecordId } from '../dist/main/attachments.js';
import { readThumb, thumbRecordId, writeThumb } from '../dist/main/attachment-thumbs.js';
import { messageRef } from '../dist/main/search.js';
import { createChatActions } from '../dist/main/chat-actions.js';
import { actionsFixture, alice, composeActions, groupId, pinDoc, refs } from './fixtures/chat-actions/state.mjs';

const refused = /capability refused/;
const own = (f) => f.h.ctx.aci;
/** Own-aci PUTs (account-state sends) at the network edge since `from`. */
const ownSends = (f, from) => f.h.requests.slice(from).filter((r) => r.method === 'PUT' && r.path === `/v1/messages/${own(f)}`);
const pinnedOf = async (f) => Object.fromEntries((await f.rows()).map((r) => [r.ref, r.onTop]));

test('AC1 pin: pinning a chat moves it into the pinned block (measured order), applied once and synced as ONE convPinSync', async () => {
  const f = await actionsFixture();
  try {
    assert.deepEqual(await f.order(), [refs.alice, refs.note, refs.group], 'the vector: Alice and Note to Self pinned by the phone, Book club not');
    const net = f.h.requests.length;
    assert.deepEqual(await f.call('chats.pin', { ref: refs.group, onTop: true }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual(await f.order(), [refs.alice, refs.group, refs.note], 'Book club joined the pinned block (pinned first, then by id)');
    assert.equal((await pinnedOf(f))[refs.group], true, 'chats.list answers onTop for the row');
    assert.equal(ownSends(f, net).length, 1, 'exactly one own-aci send for the action');
    const docs = await f.phoneGets();
    assert.deepEqual(docs, [pinDoc(docs[0].timestamp, 'group', groupId, true)], 'the phone decrypts exactly one convPinSync naming the group');
    assert.equal(docs[0].timestamp, f.h.clock.now);
    assert.deepEqual(readAccountState(f.h.store()).versions[`chatpin:group:${groupId}`], [docs[0].timestamp, '1']);
    // The same state again is a no-op: nothing applied, nothing sent.
    const puts = f.h.accountPuts(), sent = f.h.requests.length;
    assert.deepEqual(await f.call('chats.pin', { ref: refs.group, onTop: true }), { schemaVersion: 1, done: true });
    await f.settled('second pin');
    assert.deepEqual([f.h.accountPuts(), f.h.requests.length, (await f.phoneGets()).length], [puts, sent, 0], 'no second sync');
  } finally { await f.cleanup(); }
});

test('AC1 unpin: a chat the PHONE pinned unpins here and stays unpinned when a later snapshot still says pinned', async () => {
  const f = await actionsFixture();
  try {
    assert.equal((await f.call('chats.pin', { ref: refs.alice, onTop: false })).done, true);
    await f.settled();
    assert.deepEqual(await f.order(), [refs.note, refs.alice, refs.group], 'Alice left the pinned block');
    const [doc] = await f.phoneGets();
    assert.deepEqual(doc, pinDoc(doc.timestamp, 'direct', alice, false));
    await f.snapshot({ 'conv-alice': { pinned: true } });
    assert.equal(f.h.store().get('profile', 'linked-state').conversations.find((c) => c.id === 'conv-alice').pinned, true, 'canary: the snapshot did say pinned');
    assert.deepEqual(await f.order(), [refs.note, refs.alice, refs.group], 'the converged unpin wins over the stale snapshot flag');
  } finally { await f.cleanup(); }
});

test('AC1 convergence: replays, an older and a newer convPinSync from another own device converge last-writer-wins, never echoed', async () => {
  const f = await actionsFixture();
  try {
    await f.call('chats.pin', { ref: refs.group, onTop: true }); await f.settled();
    const [doc] = await f.phoneGets();
    const sends = f.h.sends().length, applied = f.h.account.stats().extensions.convPinSync;
    await f.h.phoneSends([doc, doc, pinDoc(doc.timestamp - 5, 'group', groupId, false)]);
    assert.equal(f.h.account.stats().extensions.convPinSync, applied, 'a replay and an older change apply nothing');
    assert.equal((await pinnedOf(f))[refs.group], true);
    await f.h.phoneSends([pinDoc(doc.timestamp + 5, 'group', groupId, false)]);
    assert.equal(f.h.account.stats().extensions.convPinSync, applied + 1, 'the newer one from another device applies once');
    assert.deepEqual(await f.order(), [refs.alice, refs.note, refs.group], 'unpinned there, unpinned here');
    assert.equal(f.h.sends().length, sends, 'an applied or ignored synced change is never echoed');
  } finally { await f.cleanup(); }
});

test('AC1 Note to Self pins under this account\'s own aci; a relaunch keeps the converged order without sending again', async () => {
  const f = await actionsFixture();
  let f2 = null;
  try {
    await f.call('chats.pin', { ref: refs.note, onTop: false }); await f.settled();
    const [doc] = await f.phoneGets();
    assert.deepEqual(doc, pinDoc(doc.timestamp, 'noteToSelf', own(f), false));
    const h2 = await f.h.relaunch();
    f2 = composeActions(h2);
    await f2.settled('relaunch settled');
    assert.deepEqual(await f2.order(), [refs.alice, refs.group, refs.note], 'read back from the reopened encrypted store');
    assert.deepEqual([h2.sends().length, (await f2.phoneGets()).length], [0, 0], 'a relaunch re-sends nothing');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('AC1 offline: the pin applies at once, its ONE send waits in the encrypted outbox and reaches the phone once on reconnect', async () => {
  const f = await actionsFixture();
  try {
    f.h.disconnect(); f.h.network.down = true;
    const sends = f.h.sends().length;
    assert.equal((await f.call('chats.pin', { ref: refs.group, onTop: true })).done, true, 'applied locally though nothing could be sent');
    await f.settled('offline pin');
    assert.deepEqual(await f.order(), [refs.alice, refs.group, refs.note]);
    assert.equal(f.h.sends().length, sends, 'nothing reached the relay');
    f.h.network.down = false; await f.h.reconnect();
    const docs = await f.phoneGets();
    assert.deepEqual(docs.map((d) => d.kind), ['convPinSync'], 'sent once after the reconnect');
  } finally { await f.cleanup(); }
});

test('AC1 mark read: the menu\'s Mark as read (messages.read) clears the unread badge and syncs ONE readSync, nothing else', async () => {
  const f = await actionsFixture();
  try {
    const at = f.h.clock.now - 60_000;
    await f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: `${alice}:${at}`, at, outgoing: false, text: 'are you there', expiresAt: null },
      { conversationId: 'conv-alice', id: `${alice}:${at + 1}`, at: at + 1, outgoing: false, text: 'hello?', expiresAt: null }]);
    await f.h.chats.recordConversationActivity('conv-alice', { at: at + 1, unreadCount: 2, mentioned: false });
    assert.equal((await f.rows()).find((r) => r.ref === refs.alice).unreadCount, 2, 'canary: the badge shows 2');
    const net = f.h.requests.length;
    assert.deepEqual(await f.call('messages.read', { chatRef: refs.alice }), { schemaVersion: 1, done: true });
    await f.settled('read synced');
    assert.equal((await f.rows()).find((r) => r.ref === refs.alice).unreadCount, 0, 'the badge is gone');
    assert.equal(ownSends(f, net).length, 1);
    const docs = await f.phoneGets();
    assert.deepEqual(docs.map((d) => [d.kind, d.type, d.targetAuthorAci, d.timestamps]), [['readSync', 'read', alice, [at, at + 1]]], 'exactly one readSync');
    assert.deepEqual(f.h.requests.slice(net).filter((r) => r.method === 'PUT' && r.path !== `/v1/messages/${own(f)}`), [], 'read receipts are off: nothing to the peer');
  } finally { await f.cleanup(); }
});

/** Book club with two messages (one with an attachment pointer + thumbnail), a draft and unread activity, all on this computer. */
async function seedGroup(f) {
  const at = f.h.clock.now - 120_000, ids = [`${own(f)}:${at}`, `22222222-2222-4222-8222-222222222222:${at + 1}`];
  await f.h.search.recordMessageHistory([{ conversationId: 'conv-group', id: ids[0], at, outgoing: true, text: 'agenda draft zebra', expiresAt: null },
    { conversationId: 'conv-group', id: ids[1], at: at + 1, outgoing: false, text: 'zebra crossing photo', expiresAt: null }]);
  await f.h.chats.recordConversationActivity('conv-group', { at: at + 1, unreadCount: 1, mentioned: false });
  await f.h.mailbox.saveDraft('conv-group', 'unsent words', at + 2);
  const ref = messageRef('conv-group', ids[1]);
  await f.h.store().put('inbox', attachmentRecordId(ref), { format: 'msgr-attachment/1', outgoing: false, state: 'ready', files: [{ attachmentId: 'a1',
    contentType: 'image/png', key: 'a2V5', nonce: 'bm9uY2U=', digest: 'ZGlnZXN0', size: 4, fileName: null, stored: true }] });
  await writeThumb(f.h.store(), ref, { width: 1, height: 1, thumb: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } });
  await f.settled('seeded');
  return { ids, ref };
}

test('AC2 delete: removes ONLY this computer\'s copy (history, index, attachment records, draft, activity) and sends nothing', async () => {
  const f = await actionsFixture();
  try {
    const { ref } = await seedGroup(f);
    assert.equal(f.h.search.query('zebra').length, 2, 'canary: both messages are searchable');
    const outbox = JSON.stringify(f.h.store().get('session', 'outbox')), account = JSON.stringify(f.h.store().get('profile', 'account-state'));
    const net = f.h.requests.length, entries = f.h.mailbox.outbox().length;
    assert.deepEqual(await f.call('chats.delete', { ref: refs.group }), { schemaVersion: 1, done: true });
    await f.settled('delete settled');
    assert.deepEqual(await f.order(), [refs.alice, refs.note], 'the row is gone');
    assert.deepEqual(f.h.search.query('zebra'), [], 'nothing is found');
    assert.deepEqual(f.h.search.transcript(refs.group, null)?.messages ?? [], [], 'no message is left in its history');
    assert.equal(f.h.mailbox.drafts().some((d) => d.conversationId === 'conv-group'), false, 'its draft is gone');
    assert.equal(f.h.chats.activity('conv-group'), null, 'its activity (time, unread) is gone');
    assert.equal(f.h.store().get('inbox', attachmentRecordId(ref)), null, 'the attachment pointer (its only key) is tombstoned');
    assert.equal(readThumb(f.h.store(), ref), null, 'the protected thumbnail is gone');
    assert.equal(f.h.store().get('inbox', thumbRecordId(ref)), null);
    // Nothing account-wide: the outbox and the account state are byte-identical, no request left, the phone got nothing.
    assert.equal(JSON.stringify(f.h.store().get('session', 'outbox')), outbox, 'the session/outbox record is byte-identical');
    assert.equal(JSON.stringify(f.h.store().get('profile', 'account-state')), account, 'no account-state change (no deleteSync, no event at all)');
    assert.deepEqual([f.h.requests.slice(net), f.h.mailbox.outbox().length - entries], [[], 0], 'no network request and no outbox entry');
    assert.deepEqual(await f.phoneGets(), [], 'the phone receives nothing: its copy is untouched');
    assert.ok(f.h.store().get('profile', 'linked-state').conversations.some((c) => c.id === 'conv-group'), 'the synced conversation itself is kept (it is the phone\'s)');
  } finally { await f.cleanup(); }
});

test('AC2 regression (R2): a later phone snapshot still listing the deleted chat does not bring it back; a NEW message does, without the old history', async () => {
  const f = await actionsFixture();
  try {
    const old = f.h.clock.now - 60_000;
    await f.h.phoneSends([{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: old, content: { v: 1, kind: 'text', timestamp: old, body: 'old words' } }]);
    assert.equal(f.h.search.query('old').length, 1, 'canary: the old message is held');
    await f.call('chats.delete', { ref: refs.alice }); await f.settled('deleted');
    await f.snapshot();
    assert.equal((await f.order()).includes(refs.alice), false, 'the re-applied snapshot lists conv-alice, the row stays gone');
    // A replay of the OLD message from the phone neither revives the chat nor its text (its id is tombstoned).
    await f.h.phoneSends([{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: old, content: { v: 1, kind: 'text', timestamp: old, body: 'old words' } }]);
    assert.equal((await f.order()).includes(refs.alice), false);
    const fresh = f.h.clock.now + 1;
    f.h.clock.now = fresh;
    await f.h.phoneSends([{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: fresh, content: { v: 1, kind: 'text', timestamp: fresh, body: 'new words' } }]);
    assert.ok((await f.order()).includes(refs.alice), 'newer activity shows the chat again');
    assert.deepEqual(f.h.search.transcript(refs.alice, null).messages.map((m) => m.text), ['new words'], 'only what came after the delete');
  } finally { await f.cleanup(); }
});

test('AC2 delete persists across a relaunch; New message for the contact shows the chat again', async () => {
  const f = await actionsFixture();
  let f2 = null;
  try {
    await f.call('chats.delete', { ref: refs.alice }); await f.settled('deleted');
    const h2 = await f.h.relaunch();
    f2 = composeActions(h2);
    await f2.settled('relaunch settled');
    assert.equal((await f2.order()).includes(refs.alice), false, 'still gone after the reopen');
    const contact = h2.chats.contacts().find((c) => c.name === 'Alice Liddell');
    assert.equal(await h2.chats.start(contact.ref), refs.alice, 'the existing thread, not a second one');
    await h2.chats.settled();
    assert.ok((await f2.order()).includes(refs.alice), 'shown again');
    assert.deepEqual(h2.sends(), [], 'nothing sent');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('AC2 the local tombstone fails closed: an off-schema chat-removed record lists nothing, refuses a delete and is never overwritten', async () => {
  const f = await actionsFixture();
  try {
    const bad = { format: 'msgr-chat-removed/2', removed: [] };
    await f.h.store().put('session', 'chat-removed', bad);
    assert.deepEqual(await f.order(), [], 'no rows on doubt');
    assert.deepEqual(f.h.chats.members(), []);
    await assert.rejects(f.h.chats.removeLocal('conv-alice'), /chat state unreadable/);
    assert.deepEqual(f.h.store().get('session', 'chat-removed'), bad, 'never overwritten');
  } finally { await f.cleanup(); }
});

/**
 * MSGR-11.99-DESKTOP N1: the production actions over the fixture's harness with ONE controlled failure at a purge boundary:
 * `search` (search.ts deleteConversation), `pointer` (the attachment pointer's null in nullMessageRecords) or `draft`
 * (outbox.ts saveDraft). Everything else is the harness's own store, search, chats and mailbox.
 */
function failingActions(h, fail) {
  const store = () => { const s = h.store(); return s && { get: (ns, id) => s.get(ns, id),
    put: (ns, id, v) => (fail.at === 'pointer' && ns === 'inbox' && id.startsWith('attachment/') ? Promise.reject(new Error('injected pointer failure')) : s.put(ns, id, v)) }; };
  const search = () => ({ deleteConversation: (id) => (fail.at === 'search' ? Promise.reject(new Error('injected search failure')) : h.search.deleteConversation(id)) });
  return createChatActions({ store, linked: () => true, ownAci: () => h.ctx.aci, chats: () => h.chats, search,
    saveDraft: (id, text, at) => (fail.at === 'draft' ? Promise.reject(new Error('injected draft failure')) : h.mailbox.saveDraft(id, text, at)),
    emit: (event) => h.account.emit(event), now: () => h.clock.now });
}
/** Book club's purge completed: no history, index, attachment pointer, thumbnail or draft left on this computer. */
function assertPurged(h, ref, how) {
  assert.deepEqual(h.search.query('zebra'), [], `${how}: nothing is found`);
  assert.deepEqual(h.search.transcript(refs.group, null)?.messages ?? [], [], `${how}: no message left in its history`);
  assert.equal(h.store().get('inbox', attachmentRecordId(ref)), null, `${how}: the attachment pointer is tombstoned`);
  assert.equal(h.store().get('inbox', thumbRecordId(ref)), null, `${how}: the thumbnail is tombstoned`);
  assert.equal(h.mailbox.drafts().some((d) => d.conversationId === 'conv-group'), false, `${how}: the draft is gone`);
}
for (const [at, retry] of [['search', 'next action'], ['pointer', 'relaunch'], ['draft', 'next action'], ['search', 'relaunch']]) {
  test(`MSGR-11.99 N1 a delete failing at the ${at} step hides the chat at once and its purge completes on the ${retry}`, async () => {
    const f = await actionsFixture();
    let f2 = null;
    try {
      const { ref } = await seedGroup(f);
      const outbox = JSON.stringify(f.h.store().get('session', 'outbox')), account = JSON.stringify(f.h.store().get('profile', 'account-state'));
      const net = f.h.requests.length, fail = { at };
      await assert.rejects(failingActions(f.h, fail).deleteLocal(refs.group), new RegExp(`injected ${at} failure`));
      await f.settled('failed delete settled');
      assert.deepEqual(await f.order(), [refs.alice, refs.note], 'the tombstone landed first: the chat is hidden');
      const canary = { search: f.h.search.query('zebra').length, pointer: f.h.store().get('inbox', attachmentRecordId(ref)) === null ? 0 : 1,
        draft: f.h.mailbox.drafts().filter((d) => d.conversationId === 'conv-group').length }[at];
      assert.ok(canary > 0, `canary: the ${at} failure really left purge work behind`);
      fail.at = null;
      let h = f.h;
      if (retry === 'relaunch') { h = await f.h.relaunch(); f2 = composeActions(h); await f2.settled('relaunch settled'); }
      // The next action: Alice is already pinned, so this pin changes and sends nothing itself.
      assert.equal(await (f2 ?? f).actions.pin(refs.alice, true), true);
      await (f2 ?? f).settled('retry settled');
      assertPurged(h, ref, `${at} / ${retry}`);
      assert.deepEqual(await (f2 ?? f).order(), [refs.alice, refs.note], 'still hidden after the retry');
      assert.equal(JSON.stringify(h.store().get('session', 'outbox')), outbox, 'the session/outbox record is byte-identical');
      assert.equal(JSON.stringify(h.store().get('profile', 'account-state')), account, 'no account-state change');
      assert.deepEqual(f2 ? h.sends() : f.h.requests.slice(net), [], 'nothing at the network edge');
      assert.deepEqual(await (f2 ?? f).phoneGets(), [], 'the phone receives nothing');
    } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
  });
}

test('MSGR-11.99 N1 a chat listed again before the retry still has its RETAINED message refs nulled when its entry is dropped', async () => {
  const f = await actionsFixture();
  try {
    const { ref } = await seedGroup(f);
    await assert.rejects(failingActions(f.h, { at: 'pointer' }).deleteLocal(refs.group), /injected pointer failure/);
    await f.settled('failed delete settled');
    const [entry] = f.h.store().get('inbox', 'chat-purge').pending;
    assert.ok(entry.messages.includes(ref), 'canary: the removed message ref was retained in the journal');
    assert.notEqual(f.h.store().get('inbox', attachmentRecordId(ref)), null, 'canary: the pointer was left behind');
    f.h.clock.now += 1_000;
    await f.h.chats.recordConversationActivity('conv-group', { at: f.h.clock.now, unreadCount: 1, mentioned: false });
    assert.ok((await f.order()).includes(refs.group), 'canary: newer activity lists the chat again');
    assert.equal(await f.actions.pin(refs.alice, true), true);
    await f.settled('drained');
    assert.equal(f.h.store().get('inbox', attachmentRecordId(ref)), null, 'the retained pointer is nulled');
    assert.equal(f.h.store().get('inbox', thumbRecordId(ref)), null, 'the retained thumbnail is nulled');
    assert.deepEqual(f.h.store().get('inbox', 'chat-purge').pending, [], 'the entry left the journal');
    assert.ok((await f.order()).includes(refs.group), 'the chat listed again stays listed');
  } finally { await f.cleanup(); }
});

test('MSGR-11.99 N1 an off-schema pending-purge record fails closed: a delete is refused before the tombstone and it is never overwritten', async () => {
  const f = await actionsFixture();
  try {
    const bad = { format: 'msgr-chat-purge/2', pending: [] };
    await f.h.store().put('inbox', 'chat-purge', bad);
    await assert.rejects(f.actions.deleteLocal(refs.group), /chat action refused/);
    await f.settled('refused');
    assert.ok((await f.order()).includes(refs.group), 'nothing was removed');
    assert.deepEqual(f.h.store().get('inbox', 'chat-purge'), bad, 'never overwritten');
  } finally { await f.cleanup(); }
});

test('refusals: a malformed ref or flag is refused whole; a well-formed ref no longer listed (or unlinked) does nothing', async () => {
  const f = await actionsFixture();
  try {
    for (const ref of ['', 'conv-alice', refs.alice.toUpperCase(), `${refs.alice}0`, alice]) {
      await assert.rejects(f.call('chats.pin', { ref, onTop: true }), refused, ref);
      await assert.rejects(f.call('chats.delete', { ref }), refused, ref);
    }
    const puts = f.h.puts.length;
    assert.deepEqual(await f.call('chats.pin', { ref: 'f'.repeat(32), onTop: true }), { schemaVersion: 1, done: false });
    assert.deepEqual(await f.call('chats.delete', { ref: 'f'.repeat(32) }), { schemaVersion: 1, done: false });
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.delete', { ref: refs.alice }), { schemaVersion: 1, done: false });
    assert.deepEqual(await f.call('chats.pin', { ref: refs.alice, onTop: false }), { schemaVersion: 1, done: false });
    assert.equal(f.h.puts.length, puts, 'nothing written');
  } finally { await f.cleanup(); }
});

test('no identifier crosses: every chats.pin / chats.delete / chats.list answer carries no aci, group id or conversation id', async () => {
  const f = await actionsFixture();
  try {
    await f.call('chats.pin', { ref: refs.group, onTop: true }); await f.rows(); await f.call('chats.delete', { ref: refs.note }); await f.settled();
    const text = f.responses.join('\n');
    for (const secret of [alice, groupId, own(f), 'conv-alice', 'conv-group', 'note-to-self']) assert.equal(text.includes(secret), false, secret);
  } finally { await f.cleanup(); }
});
