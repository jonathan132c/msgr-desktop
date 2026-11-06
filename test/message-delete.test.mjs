// MSGR-14.7-DESKTOP AC1 + AC2 through the production path: messages.delete through the production dispatcher ->
// message-delete-boundary.ts -> message-delete.ts (the target re-derived from the listed chat's encrypted history) ->
// account-sync.ts emit (the deleteSync reducer applied locally first: search.ts deleteMessage over the real encrypted store,
// attachment records, chat activity) -> ONE sealed own-device deleteSync through the real outbox / delivery session to the
// real-libsignal phone (fixtures/messages/harness.mjs over fixtures/account-sync/harness.mjs); Alice's real-libsignal devices
// prove nothing reaches the peer. Only the network edge and the clock are controlled; every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { attachmentNamespace, attachmentRecordId } from '../dist/main/attachments.js';
import { parseMessageId } from '../dist/main/message-delete.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, bob, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
const view = (rows) => rows.map((r) => [r.messageRef, r.text, r.outgoing]);
const peerPuts = (f) => f.h.requests.filter((r) => r.method === 'PUT' && (r.path === `/v1/messages/${alice}` || r.path === `/v1/messages/${bob}` || r.path.startsWith('/v1/groups/'))).length;
const revision = async (f, title) => (await f.call('messages.open', { chatRef: await f.ref(title), messageRef: '' })).revision;
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');

test('MSGR-14.7 the target id is exactly <lowercase aci>:<decimal timestamp>; anything else names no deleteSync target', () => {
  assert.deepEqual(parseMessageId(`${alice}:1700000000000`), { id: `${alice}:1700000000000`, authorAci: alice, timestamp: 1700000000000 });
  for (const id of [`${alice}:`, `${alice}:01`, `${alice}:1.5`, 'AAAAAAAA-1111-4111-8111-111111111111:1', ':1', 'conv-alice:1', `${alice}:99999999999999999`]) assert.equal(parseMessageId(id), null, id);
});

/** Two own texts to Alice and one from her (both her devices and the phone have read what they were sent). */
async function conversation(f) {
  const ref = await f.ref(ALICE), sent = [];
  for (const text of ['quartz-delete-first', 'quartz-delete-second']) {
    sent.push((await f.call('messages.send', { ref, text, quoteRef: '' })).messageRef);
    await f.settled('sent'); f.h.clock.now += 1000;
  }
  const a1 = f.device(alice, 1), P = f.h.clock.now - 500;
  for (const n of [1, 2]) await f.reads(f.device(alice, n)); // her session to this computer comes from what she read
  await f.deliver([await f.frame(a1, textDoc(P, 'quartz-delete-hers'))]);
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  await f.h.phoneReads();
  const hers = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef;
  return { ref, sent, hers, P, a1 };
}

test('MSGR-14.7 AC1 a confirmed delete removes ONLY the selected message (row, index, revision) and syncs ONE sealed deleteSync to the phone; nothing reaches the peer', async () => {
  const f = await messagesFixture();
  try {
    const { ref, sent, hers, P } = await conversation(f);
    const before = { peer: peerPuts(f), revision: await revision(f, ALICE) };
    const D = f.h.clock.now;
    assert.deepEqual(await f.call('messages.delete', { ref, messageRef: hers }), { schemaVersion: 1, deleted: true, state: 'deleted' });
    await f.settled('deleted');
    // Only the selected message is gone; the same author's other messages and this account's are untouched.
    assert.deepEqual(view(await f.transcript(ALICE)), [[sent[0], 'quartz-delete-first', true], [sent[1], 'quartz-delete-second', true]]);
    assert.notEqual(await revision(f, ALICE), before.revision, 'messages.open revision moved (the renderer repaints)');
    assert.deepEqual(f.h.search.query('quartz-delete-hers'), [], 'its search entry is gone');
    assert.deepEqual(f.h.search.query('quartz').map((h) => h.messageRef).sort(), [...sent].sort(), 'the other messages stay searchable');
    // The phone decrypts exactly the published closed-inventory deleteSync (no field added).
    assert.deepEqual(await f.h.phoneReads(), [canonical(events.deleteSync(D, alice, P))]);
    assert.deepEqual(accountView(f.h.store()).deleted, [`${alice}:${P}`]);
    // The peer keeps its copy: nothing addressed to Alice (or anyone else) left this computer, and her devices read nothing.
    assert.equal(peerPuts(f), before.peer, 'no PUT to a peer or group');
    for (const n of [1, 2]) assert.deepEqual(await f.reads(f.device(alice, n)), [], `Alice device ${n}`);
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 an own message is deleted the same way (the deleteSync names this account as its author); the peer is never told', async () => {
  const f = await messagesFixture();
  try {
    const { ref, sent, hers } = await conversation(f);
    const D = f.h.clock.now, peer = peerPuts(f);
    assert.equal((await f.call('messages.delete', { ref, messageRef: sent[0] })).state, 'deleted');
    await f.settled('own deleted');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.messageRef), [sent[1], hers]);
    const [doc] = (await f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual([doc.kind, doc.targetAuthorAci, doc.timestamp], ['deleteSync', f.h.ctx.aci, D]);
    assert.equal(peerPuts(f), peer);
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 the quote of a deleted original resolves unavailable through the production delete (no text in any answer, revision moved)', async () => {
  const f = await messagesFixture();
  try {
    const { ref, hers } = await conversation(f);
    const reply = (await f.call('messages.send', { ref, text: 'quartz-delete-reply', quoteRef: hers })).messageRef;
    await f.settled('replied'); await f.h.phoneReads();
    const quoted = (await f.transcript(ALICE)).find((r) => r.messageRef === reply);
    assert.deepEqual([quoted.quoteState, quoted.quoteText], ['available', 'quartz-delete-hers']);
    const before = await revision(f, ALICE);
    await f.call('messages.delete', { ref, messageRef: hers });
    await f.settled('original deleted');
    const rows = await f.transcript(ALICE), after = rows.find((r) => r.messageRef === reply);
    assert.deepEqual([after.quoteState, after.quoteText, after.quoteRef], ['unavailable', '', '']);
    assert.notEqual(await revision(f, ALICE), before);
    assert.equal(JSON.stringify(f.responses.slice(-rows.length)).includes('quartz-delete-hers'), false, 'the deleted text is in no answer');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 the deleted unread message leaves the chat\'s unread count (the only notification state this computer keeps)', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE), a1 = f.device(alice, 1), P = f.h.clock.now - 2000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(P, 'quartz-unread-one')), await f.frame(a1, textDoc(P + 1, 'quartz-unread-two'))]);
    const unread = async () => { const s = await f.call('chats.status'); for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.ref === ref) return r.unreadCount; } return -1; };
    assert.equal(await unread(), 2);
    const target = (await f.transcript(ALICE)).find((r) => r.text === 'quartz-unread-two').messageRef;
    await f.call('messages.delete', { ref, messageRef: target });
    await f.settled('unread deleted');
    assert.equal(await unread(), 1, 'one unread left: the other message');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 forged IPC: a malformed / unknown ref, another chat\'s message, an extended payload or a foreign sender is refused WHOLE; nothing written or sent', async () => {
  const f = await messagesFixture();
  try {
    const { ref, sent, hers } = await conversation(f);
    const self = await f.ref(SELF);
    const before = { requests: f.h.requests.length, puts: f.h.puts.length, rows: view(await f.transcript(ALICE)) };
    const refused = [[{ ref, messageRef: 'f'.repeat(32) }], [{ ref: self, messageRef: hers }], [{ ref: 'f'.repeat(32), messageRef: hers }], [{ ref: 'nope', messageRef: hers }],
      [{ ref, messageRef: hers.toUpperCase() }], [{ ref, messageRef: hers, author: alice }], [{ ref }], [{ ref, messageRef: sent[0] }, 'https://evil.example/']];
    for (const [payload, sender = entrypoint] of refused) await assert.rejects(f.call('messages.delete', payload, sender), /capability refused/, JSON.stringify(payload));
    await f.settled('refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts], 'no request and no store write');
    assert.deepEqual(view(await f.transcript(ALICE)), before.rows);
    assert.deepEqual(await f.h.phoneReads(), [], 'no deleteSync');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 Note to Self and a group message delete locally and to this account\'s devices only (no peer or group PUT)', async () => {
  const f = await messagesFixture();
  try {
    const self = await f.ref(SELF), group = await f.ref(GROUP);
    const note = await f.call('messages.send', { ref: self, text: 'quartz-note', quoteRef: '' });
    const said = await f.call('messages.send', { ref: group, text: 'quartz-group', quoteRef: '' });
    await f.settled('sent both'); await f.h.phoneReads();
    const peer = peerPuts(f);
    assert.equal((await f.call('messages.delete', { ref: self, messageRef: note.messageRef })).state, 'deleted');
    assert.equal((await f.call('messages.delete', { ref: group, messageRef: said.messageRef })).state, 'deleted');
    await f.settled('deleted both');
    assert.deepEqual([await f.transcript(SELF), await f.transcript(GROUP)].map((rows) => rows.length), [0, 0]);
    assert.deepEqual((await f.h.phoneReads()).map((d) => JSON.parse(d).kind), ['deleteSync', 'deleteSync']);
    assert.equal(peerPuts(f), peer, 'nothing to a peer or the group');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC2 restart: the delete persists across a relaunch, and the peer\'s envelope redelivered under a NEW guid afterwards is never stored again', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const { ref, sent, hers, P, a1 } = await conversation(f);
    await f.call('messages.delete', { ref, messageRef: hers });
    await f.settled('deleted');
    g = await f.relaunch();
    assert.deepEqual((await g.transcript(ALICE)).map((r) => r.messageRef), sent, 'still deleted after the relaunch');
    await g.deliver([await g.frame(a1, textDoc(P, 'quartz-delete-hers'))]);
    await g.deliver([await g.frame(a1, textDoc(P, 'quartz-delete-hers'))]);
    assert.deepEqual((await g.transcript(ALICE)).map((r) => r.messageRef), sent, 'a replayed delivery cannot resurrect it');
    assert.deepEqual(g.h.search.query('quartz-delete-hers'), []);
  } finally { await g.cleanup(); }
});

test('MSGR-14.7 AC2 replayed deleteSync: the same delete again (new guid), an older one and a second local delete converge once; the second local call is refused whole', async () => {
  const f = await messagesFixture();
  try {
    const { ref, sent, hers, P } = await conversation(f);
    await f.call('messages.delete', { ref, messageRef: hers });
    await f.settled('deleted'); await f.h.phoneReads();
    const puts = f.h.accountPuts();
    await f.h.phoneSends([events.deleteSync(f.h.clock.now + 5, alice, P), events.deleteSync(1, alice, P)]);
    await f.settled('replayed');
    assert.equal(f.h.accountPuts(), puts, 'a replayed or older delete changes nothing');
    await assert.rejects(f.call('messages.delete', { ref, messageRef: hers }), /capability refused/, 'a deleted message is no longer a target');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.messageRef), sent);
    assert.deepEqual(await f.h.phoneReads(), [], 'nothing sent again');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 offline: the delete shows at once, its deleteSync waits retained and leaves ONCE on reconnect', async () => {
  const f = await messagesFixture();
  try {
    const { ref, sent, hers, P } = await conversation(f);
    f.h.network.down = true; f.h.disconnect();
    const D = f.h.clock.now;
    assert.equal((await f.call('messages.delete', { ref, messageRef: hers })).state, 'deleted');
    await f.settled('offline delete');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => r.messageRef), sent, 'removed here at once');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    await f.h.reconnect(); await f.settled('reconnected again');
    assert.deepEqual(await f.h.phoneReads(), [canonical(events.deleteSync(D, alice, P))], 'the phone gets it once');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC1 no plaintext: the deleted text is not on the wire, and the at-rest scan finds neither text (scanner canary first)', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-delete-scan-'));
  try {
    const { ref, hers } = await conversation(f);
    await f.call('messages.delete', { ref, messageRef: hers });
    await f.settled('deleted');
    await writeFile(join(control, 'plain.bin'), Buffer.from('quartz-delete-hers'));
    assert.equal((await scanForSecrets(control, ['quartz-delete-hers'])).length, 1, 'canary: the scanner finds planted plaintext');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, ['quartz-delete-hers', 'quartz-delete-first']), [], 'no plaintext at rest');
    assert.equal(egress(f).includes('quartz-delete-hers'), false, 'no plaintext on the wire');
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('MSGR-14.7 AC1 an attachment message: its pointer record is nulled with the row (the stored ciphertext has no key left)', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), path = a.userFile('delete.pdf');
    await writeFile(path, Buffer.from('attachment delete fixture'));
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: ref, caption: 'quartz delete caption' });
    await a.settled('attachment sent'); await a.h.phoneReads();
    assert.notEqual(a.h.store().get(attachmentNamespace, attachmentRecordId(sent.messageRef)) ?? null, null, 'the pointer exists first');
    assert.equal((await a.call('messages.delete', { ref, messageRef: sent.messageRef })).state, 'deleted');
    await a.settled('attachment deleted');
    assert.equal(a.h.store().get(attachmentNamespace, attachmentRecordId(sent.messageRef)), null, 'pointer nulled');
    assert.deepEqual(await a.transcript(ALICE), []);
  } finally { await a.cleanup(); }
});
