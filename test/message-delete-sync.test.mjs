// MSGR-14.7-DESKTOP AC2 named regressions (tests named MSGR-14.7 R<n>): an account-scoped deleteSync from the PHONE through the
// production path (the real-libsignal phone -> sync.ts -> account-sync.ts -> the deleteSync reducer over the real encrypted
// store; fixtures/messages/harness.mjs, fixtures/attachments/harness.mjs, fixtures/history/harness.mjs), and what may come after
// it. This suite imports no module the ticket adds, so test/fixtures/message-delete/prefix-red.mjs runs it unchanged on the
// pre-fix base: R2, R3, R4, R5 and R6 were red there (test/fixtures/message-delete/retained/); R1 was already green (a pin).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { accountNamespace, accountStateRecordId, accountView } from '../dist/main/account-sync-reducers.js';
import { attachmentNamespace, attachmentRecordId } from '../dist/main/attachments.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { historyHarness } from './fixtures/history/harness.mjs';
import { dayMs } from './fixtures/history/phone.mjs';
import { otherAci as peer } from './fixtures/provisioning/phone.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
const texts = async (f, title) => (await f.transcript(title)).map((r) => r.text);

test('MSGR-14.7 R1 (pin) a peer message the phone deleted stays deleted when its envelope is redelivered under a NEW guid', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), P = f.h.clock.now - 1000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-r1-keep')), await f.frame(a1, textDoc(P + 1, 'quartz-r1-gone'))]);
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, P + 1)]);
    await f.settled('phone deleted');
    assert.deepEqual(await texts(f, ALICE), ['quartz-r1-keep']);
    await f.deliver([await f.frame(a1, textDoc(P + 1, 'quartz-r1-gone'))]);
    assert.deepEqual(await texts(f, ALICE), ['quartz-r1-keep'], 'the redelivered copy is not stored again');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 R2 a deleteSync that arrives BEFORE its message (deleted on the phone first) keeps the later-arriving envelope out', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), P = f.h.clock.now - 1000;
    await f.pairWith(a1);
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, P)]);
    await f.settled('deleted first');
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-r2-late')), await f.frame(a1, textDoc(P + 1, 'quartz-r2-other'))]);
    assert.deepEqual(await texts(f, ALICE), ['quartz-r2-other'], 'only the message that was not deleted is stored');
    assert.deepEqual(f.h.search.query('quartz-r2-late'), []);
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 R3 a deleteSync of this account\'s message in Note to Self or a group (no synced direct chat to place it in) removes it', async () => {
  const f = await messagesFixture();
  try {
    const self = await f.ref(SELF), group = await f.ref(GROUP), T = f.h.clock.now;
    await f.call('messages.send', { ref: self, text: 'quartz-r3-note', quoteRef: '' }); f.h.clock.now += 1000;
    await f.call('messages.send', { ref: group, text: 'quartz-r3-group', quoteRef: '' });
    await f.settled('sent'); await f.h.phoneReads();
    await f.h.phoneSends([events.deleteSync(f.h.clock.now + 10, f.h.ctx.aci, T), events.deleteSync(f.h.clock.now + 11, f.h.ctx.aci, T + 1000)]);
    await f.settled('phone deleted');
    assert.deepEqual([await texts(f, SELF), await texts(f, GROUP)], [[], []]);
    assert.deepEqual(accountView(f.h.store()).deleted, [`${f.h.ctx.aci}:${T}`, `${f.h.ctx.aci}:${T + 1000}`].sort());
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 R4 a deleteSync of an attachment message nulls its attachment pointer record with the row', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), path = a.userFile('r4.pdf');
    await writeFile(path, Buffer.from('attachment r4 fixture'));
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: ref, caption: 'quartz r4 caption' });
    await a.settled('attachment sent'); await a.h.phoneReads();
    assert.notEqual(a.h.store().get(attachmentNamespace, attachmentRecordId(sent.messageRef)) ?? null, null);
    // The message's <own aci>:<timestamp> id, read from the main-process history (the phone names it the same way).
    const id = a.h.search.transcript(ref, null).messages[0].id, at = Number(id.slice(id.lastIndexOf(':') + 1));
    await a.h.phoneSends([events.deleteSync(a.h.clock.now + 10, a.h.ctx.aci, at)]);
    await a.settled('phone deleted');
    assert.deepEqual(await a.transcript(ALICE), []);
    assert.equal(a.h.store().get(attachmentNamespace, attachmentRecordId(sent.messageRef)), null, 'pointer nulled');
  } finally { await a.cleanup(); }
});

test('MSGR-14.7 R5 a history import never brings back a message this account deleted', async () => {
  const h = await historyHarness();
  try {
    const now = h.clock.now, deleted = now - 2 * dayMs, kept = now - dayMs;
    await h.store().put('profile', 'account-state', { format: 'msgr-account-state/1', versions: { [`delete:${peer}:${deleted}`]: [now - 10, '1'] } });
    const s = { cutoff: now - 45 * dayMs, conversations: [{ id: 'c1', kind: 'direct', peerAci: peer, title: 'Ana' }],
      messages: [{ body: 'garnet-r5-deleted', conversationId: 'c1', direction: 'incoming', id: 'm1', senderAci: peer, timestamp: deleted },
        { body: 'garnet-r5-kept', conversationId: 'c1', direction: 'incoming', id: 'm2', senderAci: peer, timestamp: kept }], media: [] };
    const a = h.archive(s), session = h.session();
    await h.run(session, h.decision(session, a));
    assert.deepEqual((h.transcript('c1')?.messages ?? []).map((m) => m.text), ['garnet-r5-kept']);
  } finally { await h.cleanup(); }
});

test('MSGR-14.7 R6 a deleteSync of an unread incoming message takes its unread count off the chat', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE), a1 = f.device(alice, 1), P = f.h.clock.now - 1000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-r6-one')), await f.frame(a1, textDoc(P + 1, 'quartz-r6-two'))]);
    const unread = async () => { const s = await f.call('chats.status'); for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.ref === ref) return r.unreadCount; } return -1; };
    assert.equal(await unread(), 2);
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, P + 1)]);
    await f.settled('phone deleted');
    assert.deepEqual(await texts(f, ALICE), ['quartz-r6-one']);
    assert.equal(await unread(), 1);
  } finally { await f.cleanup(); }
});

// MSGR-11.112-DESKTOP (review nits of MSGR-14.7-DESKTOP; tests named MSGR-11.112 N<k>). Pre-fix red run retained as
// fixtures/message-delete/retained/msgr-11-112-prefix-red.log (fixtures/message-delete/prefix-red-msgr-11-112.mjs <base>).

/**
 * The message path's store (h.store(): messages.ts, receipts, quotes, deletes) replaced by a forwarding copy of the real one, so a
 * scenario can observe or fault the account-state record AT that port: `unreadable()` true makes it unreadable there (as an
 * off-schema record: readAccountState throws, failing closed); `reads` counts every get of it. Nothing else changes.
 */
function accountPort(f, unreadable = () => false) {
  const real = f.h.store(), port = { reads: 0, faults: 0 }, wrapped = {};
  for (const [k, v] of Object.entries(real)) wrapped[k] = typeof v === 'function' ? v.bind(real) : v;
  const account = (ns, id) => ns === accountNamespace && id === accountStateRecordId;
  const fault = () => { port.faults++; throw new Error('account state refused'); };
  wrapped.get = (ns, id) => { if (account(ns, id)) { if (unreadable()) fault(); port.reads++; } return real.get(ns, id); };
  wrapped.recordToken = (ns, id) => { if (account(ns, id) && unreadable()) fault(); return real.recordToken(ns, id); };
  f.h.store = () => wrapped;
  return port;
}

test('MSGR-11.112 N1 a message deleted before it arrived is NOT stored when the account state turns unreadable after authorization (fail closed)', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), P = f.h.clock.now - 1000;
    await f.pairWith(a1);
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, P)]);
    await f.settled('deleted first');
    // Authorization (before decrypt) reads the state fine; from the decrypt on, the record is unreadable at the message path's store.
    const from = f.decrypts.length, fault = { on: true }, port = accountPort(f, () => fault.on && f.decrypts.length > from);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-n1-deleted'))]);
    fault.on = false;
    assert.ok(port.faults > 0, 'the account state was unreadable after decryption');
    assert.deepEqual(await texts(f, ALICE), [], 'the deleted message was not stored on an unreadable state');
    assert.deepEqual(f.h.search.query('quartz-n1-deleted'), []);
  } finally { await f.cleanup(); }
});

test('MSGR-11.112 N1 a history import with an unreadable account state imports nothing and stays importing; once readable it skips the deleted one', async () => {
  const h = await historyHarness();
  try {
    const now = h.clock.now, deleted = now - 2 * dayMs, kept = now - dayMs;
    await h.store().put('profile', 'account-state', { format: 'msgr-account-state/1', versions: { [`delete:${peer}:${deleted}`]: 'off-schema' } });
    const s = { cutoff: now - 45 * dayMs, conversations: [{ id: 'c1', kind: 'direct', peerAci: peer, title: 'Ana' }],
      messages: [{ body: 'garnet-n1-deleted', conversationId: 'c1', direction: 'incoming', id: 'm1', senderAci: peer, timestamp: deleted },
        { body: 'garnet-n1-kept', conversationId: 'c1', direction: 'incoming', id: 'm2', senderAci: peer, timestamp: kept }], media: [] };
    const a = h.archive(s), session = h.session();
    await h.run(session, h.decision(session, a));
    assert.deepEqual((h.transcript('c1')?.messages ?? []).map((m) => m.text), [], 'nothing imported while the delete set is unreadable');
    assert.equal(h.record()?.state, 'importing', 'the import is kept for a later resume');
    // Control: the state readable again, the next resume imports the rest and still skips the deleted message.
    await h.store().put('profile', 'account-state', { format: 'msgr-account-state/1', versions: { [`delete:${peer}:${deleted}`]: [now - 10, '1'] } });
    await h.service.resume(); await h.settled('resumed');
    assert.deepEqual((h.transcript('c1')?.messages ?? []).map((m) => m.text), ['garnet-n1-kept']);
  } finally { await h.cleanup(); }
});

test('MSGR-11.112 N2 a phone deleteSync of a peer\'s <author>:<ts> held in TWO chats purges neither (never the wrong one); held in one, it goes', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), P = f.h.clock.now - 1000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-n2-direct')), await f.frame(a1, textDoc(P + 1, 'quartz-n2-only'))]);
    // The same author reused P in the shared group (ids are unique only per chat): the group copy, as its receive records it.
    const group = f.h.chats.members().find((m) => m.row.kind === 'group').id;
    assert.equal(await f.h.search.recordMessageHistory([{ conversationId: group, id: `${alice}:${P}`, at: P, outgoing: false, text: 'quartz-n2-group', expiresAt: null, quote: null }]), 1);
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, P), events.deleteSync(f.h.clock.now + 1, alice, P + 1)]);
    await f.settled('phone deleted');
    assert.deepEqual(await texts(f, ALICE), ['quartz-n2-direct'], 'the direct message is not taken for the group one; the unambiguous one went');
    assert.deepEqual(await texts(f, GROUP), ['quartz-n2-group'], 'the ambiguous group copy is not guessed at either');
    assert.deepEqual(accountView(f.h.store()).deleted, [`${alice}:${P}`, `${alice}:${P + 1}`].sort(), 'both deletes recorded: no later copy is stored');
  } finally { await f.cleanup(); }
});

test('MSGR-11.112 N4 (pin, nit declined) a redelivered duplicate text reads the account-state record no more: the token-memoized read is a cache hit', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), P = f.h.clock.now - 1000, port = accountPort(f);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-n4-once'))]);
    const before = port.reads;
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-n4-once'))]);
    assert.equal(port.reads, before, 'no account-state record read (nor re-validation) for the duplicate');
    assert.deepEqual(await texts(f, ALICE), ['quartz-n4-once']);
  } finally { await f.cleanup(); }
});
