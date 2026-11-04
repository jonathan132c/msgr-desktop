// MSGR-14.6-DESKTOP AC1 + AC2 through the production path: messages.edit through the production dispatcher -> messages.ts
// edit() -> message-edit.ts -> search.ts editMessage() over the real encrypted store -> the sealed content-schema `edit`
// document through the real outbox / delivery session to Alice's real-libsignal devices, and the published sentSync edit
// through account-sync.ts to the real-libsignal phone (fixtures/messages/harness.mjs). The receive side is real libsignal
// frames from Alice through authorize-before-decrypt. Only the network edge and the clock are controlled (f.h.clock.now is
// messages.ts's injected `now`); every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editWindowMs } from '../dist/main/message-edit.js';
import { messagesRecordId } from '../dist/main/messages.js';
import { indexRecordId, searchNamespace, shardOf } from '../dist/main/search.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club', DAY = 86_400_000;
const editDoc = (timestamp, targetTimestamp, body) => ({ v: 1, kind: 'edit', timestamp, targetTimestamp, body });
/** Every byte that left this computer (request bodies, paths, socket frames it sent). */
const egress = (f) => [...f.h.requests.map((r) => `${r.path} ${r.body ?? ''}`), ...f.h.acks].join('\n');
const view = (rows) => rows.map((r) => [r.messageRef, r.text, r.outgoing, r.edited, r.editable]);

/** Alice's synced chat without its disappearing timer (the retained vector sets 1 h), so a message outlives the 24 h window. */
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

test('AC1 an own message is editable until just before 24 h (controlled clock): each Alice device decrypts the edit once, the phone its sentSync edit, the SAME row shows the new text', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'quartz-lantern-before');
    f.h.clock.now = T + editWindowMs - 1;
    const E = f.h.clock.now;
    assert.deepEqual(await f.call('messages.edit', { ref, messageRef, text: 'quartz-lantern-after' }), { schemaVersion: 1, edited: true, state: 'queued' });
    await f.settled('edited');
    const doc = canonical(editDoc(E, T, 'quartz-lantern-after'));
    for (const n of [1, 2]) assert.deepEqual((await f.reads(f.device(alice, n))).map((d) => d.text), [doc], `Alice device ${n} decrypts the published edit document once`);
    assert.deepEqual(await f.h.phoneReads(), [canonical({ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: E, content: editDoc(E, T, 'quartz-lantern-after') })]);
    // One row, the same opaque ref (render once, identity kept), re-texted and marked edited; still editable until T + 24 h.
    assert.deepEqual(view(await f.transcript(ALICE)), [[messageRef, 'quartz-lantern-after', true, true, true]]);
  } finally { await f.cleanup(); }
});

test('AC1 at exactly 24 h and a day later the edit is refused as `expired`: no request, no store write, no sentSync, the row unchanged', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'quartz-lantern-before');
    for (const at of [T + editWindowMs, T + editWindowMs + DAY]) {
      f.h.clock.now = at;
      const before = { requests: f.h.requests.length, puts: f.h.puts.length };
      assert.deepEqual(await f.call('messages.edit', { ref, messageRef, text: 'too late now' }), { schemaVersion: 1, edited: false, state: 'expired' }, String(at - T));
      await f.settled('refused edit');
      assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts], 'nothing fetched, queued or written');
    }
    assert.deepEqual(await f.h.phoneReads(), [], 'no sentSync');
    assert.deepEqual(await f.reads(f.device(alice, 1)), [], 'nothing reached Alice');
    assert.deepEqual(view(await f.transcript(ALICE)), [[messageRef, 'quartz-lantern-before', true, false, false]], 'unchanged, and no longer offered for editing');
  } finally { await f.cleanup(); }
});

test('AC1 forged IPC: a peer\'s message, an unknown ref, another chat\'s message, a blank text, an extended payload or a foreign sender is refused WHOLE; nothing written or sent', async () => {
  const f = await messagesFixture();
  try {
    const { ref, messageRef: own } = await sendToAlice(f, 'mine to edit');
    const a1 = f.device(alice, 1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'alice wrote this'))]);
    await f.reads(a1); // its delivery receipt
    const peer = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef, self = await f.ref(SELF);
    const before = { requests: f.h.requests.length, puts: f.h.puts.length, rows: view(await f.transcript(ALICE)) };
    const refused = [[{ ref, messageRef: peer, text: 'hijack' }], [{ ref, messageRef: 'f'.repeat(32), text: 'hijack' }], [{ ref: self, messageRef: own, text: 'hijack' }],
      [{ ref: 'f'.repeat(32), messageRef: own, text: 'hijack' }], [{ ref, messageRef: own, text: '  ' }], [{ ref, messageRef: own, text: 'x'.repeat(4097) }],
      [{ ref, messageRef: own, text: 'hijack', author: alice }], [{ ref, messageRef: own }], [{ ref, messageRef: own, text: 'hijack' }, 'https://evil.example/']];
    for (const [payload, sender = entrypoint] of refused) await assert.rejects(f.call('messages.edit', payload, sender), /capability refused/, JSON.stringify(payload));
    await f.settled('refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts], 'no request and no store write');
    assert.deepEqual(view(await f.transcript(ALICE)), before.rows, 'no row changed');
    assert.deepEqual(await f.reads(a1), [], 'nothing reached Alice');
  } finally { await f.cleanup(); }
});

test('AC1 receive: a peer\'s edit applies only to HER OWN message (the envelope\'s sender), once, within 24 h of its target by the document timestamps', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const { messageRef: mine, T: mineAt } = await sendToAlice(f, 'my own words');
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.deliver([await f.frame(a1, textDoc(T, 'alice first draft'))]);
    const hers = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef;
    const edit = await f.frame(a1, editDoc(T + 1000, T, 'alice fixed it'));
    // Redelivered under the same guid, then the same edit re-sent under a new guid: applied once.
    await f.deliver([edit, edit]);
    await f.deliver([await f.frame(a1, editDoc(T + 1000, T, 'alice fixed it'))]);
    // An older edit, one past 24 h of its target, and one naming THIS account's message by its timestamp: none applies.
    await f.deliver([await f.frame(a1, editDoc(T + 500, T, 'an older edit')), await f.frame(a1, editDoc(T + editWindowMs + 1, T, 'far too late')),
      await f.frame(a1, editDoc(mineAt + 1, mineAt, 'alice rewrites mine'))]);
    const rows = await f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.messageRef, r.text, r.edited]).sort(), [[hers, 'alice fixed it', true], [mine, 'my own words', false]].sort());
    assert.equal(rows.length, 2, 'one row per message');
    assert.ok(f.messages.refusals().unsupported >= 1, 'the out-of-window edit is dropped (content-schema: dropped content)');
    g = await f.relaunch();
    assert.deepEqual((await g.transcript(ALICE)).map((r) => r.text).sort(), ['alice fixed it', 'my own words'], 'nothing re-applied or lost across a relaunch');
  } finally { await g.cleanup(); }
});

test('AC2 offline retry does not duplicate: an edit made offline shows at once, waits sealed-to-nobody, and leaves ONCE on reconnect (and never again after a relaunch)', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    await untimed(f);
    const { ref, T, messageRef } = await sendToAlice(f, 'quartz-lantern-before');
    f.h.clock.now += 1000;
    const E = f.h.clock.now, okPuts = () => f.puts(alice).filter((p) => p.status === 200).length, sentBefore = okPuts();
    f.h.network.down = true; f.h.disconnect();
    // Sealed over the held sessions into ONE encrypted outbox entry (queued), or retained when a session must be fetched (waiting).
    const answer = await f.call('messages.edit', { ref, messageRef, text: 'quartz-lantern-after' });
    assert.deepEqual([answer.edited, ['queued', 'waiting'].includes(answer.state)], [true, true], answer.state);
    await f.settled('offline edit');
    assert.equal(okPuts(), sentBefore, 'nothing reached the relay');
    assert.deepEqual(view(await f.transcript(ALICE)), [[messageRef, 'quartz-lantern-after', true, true, true]], 'shown at once');
    f.h.network.down = false; await f.h.reconnect(); await f.settled('reconnected');
    await f.h.reconnect(); await f.settled('reconnected again');
    assert.equal(okPuts(), sentBefore + 1, 'one edit batch accepted');
    assert.deepEqual((await f.reads(f.device(alice, 1))).map((d) => d.text), [canonical(editDoc(E, T, 'quartz-lantern-after'))], 'Alice decrypts it once');
    const sync = (await f.h.phoneReads()).filter((d) => d.includes('"kind":"edit"'));
    assert.equal(sync.length, 1, 'the phone gets one sentSync edit');
    assert.deepEqual(f.h.store().get('profile', messagesRecordId).outbound, [], 'nothing left retained');
    g = await f.relaunch();
    const afterRelaunch = g.puts(alice).filter((p) => p.status === 200).length;
    await g.h.reconnect(); await g.settled('relaunched and reconnected');
    assert.equal(g.puts(alice).filter((p) => p.status === 200).length, afterRelaunch, 'the relaunched process re-sends nothing');
    assert.deepEqual(view(await g.transcript(ALICE)), [[messageRef, 'quartz-lantern-after', true, true, true]]);
  } finally { await g.cleanup(); }
});

test('AC2 no old plaintext: the old text\'s index postings are dropped (search finds only the new text), and neither text is on disk or on the wire', async () => {
  const f = await messagesFixture();
  const control = await mkdtemp(join(tmpdir(), 'msgr-edit-scan-'));
  try {
    await untimed(f);
    const { ref, messageRef } = await sendToAlice(f, 'quartz-lantern-tangerine');
    f.h.clock.now += 1000;
    await f.call('messages.edit', { ref, messageRef, text: 'quartz-lantern-marigold' });
    await f.settled('edited');
    const tokens = (word) => (f.h.store().get(searchNamespace, indexRecordId(shardOf(word)))?.postings ?? []).map(([token]) => token);
    assert.equal(tokens('tangerine').includes('tangerine'), false, 'the old word has no posting left in its (decrypted) index shard');
    assert.equal(tokens('marigold').includes('marigold'), true, 'the new word is indexed');
    assert.deepEqual(f.h.search.query('tangerine'), [], 'the old text is not searchable');
    assert.deepEqual(f.h.search.query('marigold').map((h) => [h.messageRef, h.text]), [[messageRef, 'quartz-lantern-marigold']], 'the edited message, under its same ref');
    await writeFile(join(control, 'plain.bin'), Buffer.from('quartz-lantern-tangerine'));
    assert.equal((await scanForSecrets(control, ['quartz-lantern-tangerine'])).length, 1, 'canary: the scanner finds planted plaintext');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, ['quartz-lantern-tangerine', 'quartz-lantern-marigold']), [], 'no plaintext at rest');
    const wire = egress(f);
    for (const needle of ['quartz-lantern-tangerine', 'quartz-lantern-marigold']) assert.equal(wire.includes(needle), false, needle);
  } finally { await rm(control, { recursive: true, force: true }); await f.cleanup(); }
});

test('Note to Self edits locally and to this account\'s other devices only; a group message is unsupported (named gap), nothing written', async () => {
  const f = await messagesFixture();
  try {
    const self = await f.ref(SELF), note = await f.call('messages.send', { ref: self, text: 'note before', quoteRef: '' });
    await f.settled('noted'); await f.h.phoneReads();
    const T = f.h.clock.now; f.h.clock.now += 1000;
    const peerPuts = f.h.requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/v1/messages/') && !r.path.endsWith(f.h.ctx.aci)).length;
    assert.equal((await f.call('messages.edit', { ref: self, messageRef: note.messageRef, text: 'note after' })).state, 'queued');
    await f.settled('note edited');
    assert.equal(f.h.requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/v1/messages/') && !r.path.endsWith(f.h.ctx.aci)).length, peerPuts, 'no peer is addressed');
    const synced = (await f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(synced.map((d) => [d.destinationAci, d.content.kind, d.content.body, d.content.targetTimestamp]), [[f.h.ctx.aci, 'edit', 'note after', T]]);
    assert.deepEqual((await f.transcript(SELF)).map((r) => [r.text, r.edited]), [['note after', true]]);
    const group = await f.ref(GROUP), sent = await f.call('messages.send', { ref: group, text: 'to the group', quoteRef: '' });
    await f.settled('group sent');
    const before = { requests: f.h.requests.length, puts: f.h.puts.length };
    assert.deepEqual(await f.call('messages.edit', { ref: group, messageRef: sent.messageRef, text: 'edited group' }), { schemaVersion: 1, edited: false, state: 'unsupported' });
    await f.settled('group refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts]);
  } finally { await f.cleanup(); }
});

test('AC2 edits sync from the phone: a sentSync edit of this account\'s message re-texts it in place; one naming a PEER\'s message timestamp or past 24 h changes nothing', async () => {
  const f = await messagesFixture();
  try {
    await untimed(f);
    const { T, messageRef } = await sendToAlice(f, 'from this computer');
    const a1 = f.device(alice, 1), P = f.h.clock.now - 5000;
    await f.deliver([await f.frame(a1, textDoc(P, 'alice says hi'))]);
    // The account-state edit key is always <own aci>:<target>: a forged phone edit naming Alice's message timestamp cannot reach it.
    await f.h.phoneSends([events.edit(alice, P + 10, P, 'forged over alice'), events.edit(alice, T + editWindowMs + 1, T, 'past the window')]);
    await f.settled('ignored edits');
    assert.deepEqual((await f.transcript(ALICE)).map((r) => [r.text, r.edited]).sort(), [['alice says hi', false], ['from this computer', false]]);
    await f.h.phoneSends([events.edit(alice, T + 2000, T, 'fixed on the phone')]);
    await f.settled('phone edit');
    const rows = await f.transcript(ALICE);
    assert.deepEqual(rows.filter((r) => r.outgoing).map((r) => [r.messageRef, r.text, r.edited]), [[messageRef, 'fixed on the phone', true]]);
    assert.equal(rows.length, 2);
  } finally { await f.cleanup(); }
});

test('AC1 forged IPC: an own ATTACHMENT message (its caption) is refused WHOLE by the main process, not only by the renderer; nothing written or sent', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), path = a.userFile('caption.pdf');
    await writeFile(path, Buffer.from('attachment edit fixture'));
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: ref, caption: 'quartz caption before' });
    await a.settled('attachment sent');
    for (const n of [1, 2]) await a.f.reads(a.f.device(alice, n));
    await a.h.phoneReads();
    const rows = (await a.transcript(ALICE)).map((r) => [r.messageRef, r.kind, r.text, r.editable]);
    assert.deepEqual(rows, [[sent.messageRef, 'attachment', 'quartz caption before', false]], 'the row is not offered for editing');
    const before = { requests: a.h.requests.length, puts: a.h.puts.length };
    await assert.rejects(a.call('messages.edit', { ref, messageRef: sent.messageRef, text: 'quartz caption hijack' }), /capability refused/);
    await a.settled('refused');
    assert.deepEqual([a.h.requests.length, a.h.puts.length], [before.requests, before.puts], 'no request and no store write');
    assert.deepEqual((await a.transcript(ALICE)).map((r) => [r.messageRef, r.kind, r.text, r.editable]), rows, 'the caption is unchanged');
    assert.deepEqual(await a.f.reads(a.f.device(alice, 1)), [], 'nothing reached Alice');
    assert.deepEqual(await a.h.phoneReads(), [], 'no sentSync');
  } finally { await a.cleanup(); }
});
