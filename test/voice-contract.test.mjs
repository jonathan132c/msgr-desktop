import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { attachmentNamespace, attachmentRecordId, createAttachments } from '../dist/main/attachments.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { chunkPlaintextBytes, encodeAttachment } from '../dist/main/attachments-codec.js';
import { receivedVoiceFixture, deferred } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { alice, events } from './fixtures/account-sync/phone.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';

test('received voice contract: duration milliseconds and viewOnce persist encrypted; playback uses stored ciphertext offline', async () => {
  const f = await receivedVoiceFixture();
  try {
    const { doc, row, chatRef } = await f.receive();
    assert.equal(row.kind, 'voice');
    const stored = f.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef));
    assert.deepEqual([stored.files[0].duration, stored.files[0].viewOnce], [10000, false]);
    const wire = decodePeerDocument(Buffer.concat([Buffer.from(JSON.stringify(doc)), Buffer.alloc(1)]));
    // Canonical production encoder/decoder, independent producer-side ciphertext from the attachment fixture.
    assert.equal(decodePeerDocument(encodeAttachment(wire)).attachments[0].duration, 10000);
    const gets = f.a.store.calls.length;
    f.a.store.faults.get.push('refuse');
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    assert.equal(f.a.store.calls.length, gets, 'cached encrypted notes require no fetch');
    assert.ok(f.sink.hosts[0].bytes.every((b) => b === 0), 'handoff is zeroed');
  } finally { await f.cleanup(); }
});
test('cached voice playback authenticates each native chunk once before handing plaintext to isolated output', async (t) => {
  const f = await receivedVoiceFixture(); let observed;
  try {
    const bytes = Buffer.alloc(2 * chunkPlaintextBytes + 37, 73), { doc, row, chatRef } = await f.receive(bytes);
    const native = crypto.createDecipheriv, fileKey = Buffer.from(doc.attachments[0].key, 'base64');
    let opens = 0;
    observed = t.mock.method(crypto, 'createDecipheriv', (...args) => {
      if (args[0] === 'aes-256-gcm' && Buffer.isBuffer(args[1]) && args[1].equals(fileKey)) opens++;
      return native(...args);
    });
    syncBuiltinESMExports();
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    assert.equal(opens, 3, 'one authenticated, cancellable opening per chunk, with no preliminary decrypt pass');
    assert.equal(f.sink.hosts.length, 1); assert.ok(f.sink.hosts[0].bytes.every((b) => b === 0));
    fileKey.fill(0);
  } finally { observed?.mock.restore(); syncBuiltinESMExports(); await f.cleanup(); }
});
test('lock during the real cached ciphertext digest cancels before native opening; a fresh authorized play remains possible', async (t) => {
  const f = await receivedVoiceFixture(), entered = deferred(); let observedHash, observedOpen, playing;
  try {
    const { doc, row, chatRef } = await f.receive(Buffer.alloc(2 * chunkPlaintextBytes + 37, 73));
    const sealed = f.a.store.objects.get(doc.attachments[0].attachmentId), fileKey = Buffer.from(doc.attachments[0].key, 'base64');
    const nativeHash = crypto.createHash, nativeOpen = crypto.createDecipheriv;
    let opens = 0;
    observedHash = t.mock.method(crypto, 'createHash', (...args) => {
      const hash = nativeHash(...args), update = hash.update.bind(hash);
      hash.update = (bytes, ...rest) => {
        const result = update(bytes, ...rest);
        if (Buffer.isBuffer(bytes) && bytes.equals(sealed.subarray(0, chunkPlaintextBytes))) entered.resolve();
        return result;
      };
      return hash;
    });
    observedOpen = t.mock.method(crypto, 'createDecipheriv', (...args) => {
      if (args[0] === 'aes-256-gcm' && Buffer.isBuffer(args[1]) && args[1].equals(fileKey)) opens++;
      return nativeOpen(...args);
    });
    syncBuiltinESMExports();
    playing = f.call('voice.play', { chatRef, messageRef: row.messageRef });
    await within(entered.promise, 'cached voice digest first ciphertext slice');
    f.protection.screenLocked(true);
    assert.equal((await playing).state, 'protected');
    assert.equal(opens, 0, 'cancellation stopped before any voice plaintext was allocated');
    assert.equal(f.sink.hosts.length, 0);
    assert.equal(f.a.attachments.row(row.messageRef).state, 'ready', 'cancellation is not persisted as ciphertext corruption');
    f.protection.screenLocked(false);
    assert.equal((await f.voice.status(-1)).state, 'protected', 'unlock never resumes');
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    assert.equal(opens, 3); fileKey.fill(0);
  } finally {
    f.voice.protect(); await playing;
    observedHash?.mock.restore(); observedOpen?.mock.restore(); syncBuiltinESMExports(); await f.cleanup();
  }
});
test('encrypted metadata survives store reopen; missing historical duration is readable; missing viewOnce is fail-closed for playback', async () => {
  const f = await receivedVoiceFixture(); let reopened;
  try {
    const { row } = await f.receive();
    // Reopen the actual sealed store, then read through a fresh production attachment service.
    reopened = await f.a.h.linked.s.reopen(); assert.equal(reopened.ok, true);
    const make = () => createAttachments({ store: () => reopened.store, auth: () => null, live: () => true });
    assert.equal(make().row(row.messageRef).durationMs, 10000);
    const key = attachmentRecordId(row.messageRef), record = reopened.store.get('inbox', key);
    delete record.files[0].duration; await reopened.store.put('inbox', key, record);
    assert.equal(make().row(row.messageRef).durationMs, 0);
    delete record.files[0].viewOnce; await reopened.store.put('inbox', key, record);
    assert.equal(make().row(row.messageRef).voice, undefined);
    record.files[0].duration = -1; await reopened.store.put('inbox', key, record);
    assert.equal(make().row(row.messageRef).state, 'decrypt');
  } finally { reopened?.store?.close(); await f.cleanup(); }
});
test('a second received note in the same chat lands as its own voice row; playing it replaces the first note\'s output', async () => {
  const f = await receivedVoiceFixture();
  try {
    const first = await f.receive(), second = await f.receive(Buffer.from('a second controlled note'));
    const rows = (await f.a.transcript('Alice Liddell')).filter((r) => r.kind === 'voice');
    assert.deepEqual(rows.map((r) => r.messageRef).sort(), [first.row.messageRef, second.row.messageRef].sort());
    assert.notEqual(second.row.messageRef, first.row.messageRef);
    assert.equal((await f.call('voice.play', { chatRef: first.chatRef, messageRef: first.row.messageRef })).state, 'playing');
    const now = await f.call('voice.play', { chatRef: second.chatRef, messageRef: second.row.messageRef });
    assert.deepEqual([now.state, now.messageRef], ['playing', second.row.messageRef]);
    assert.deepEqual(f.sink.hosts.map((h) => h.stopped), [true, false], 'one active note: the first host is disposed');
  } finally { await f.cleanup(); }
});
test('view-once messages cannot become ordinary playable voice notes', async () => {
  const f = await receivedVoiceFixture();
  try {
    const { row, chatRef } = await f.receive(undefined, (doc) => { doc.attachments[0].viewOnce = true; });
    assert.equal(row.kind, 'viewOnce'); // MSGR-14.14-DESKTOP: a view-once row is its own kind (neither `voice` nor a plain `attachment`)
    await assert.rejects(f.call('voice.play', { chatRef, messageRef: row.messageRef }), /capability refused/);
    assert.equal(f.sink.hosts.length, 0);
  } finally { await f.cleanup(); }
});

for (const cause of ['foreign-chat', 'blocked', 'pending', 'deleted', 'expired']) test(`live production voice authorization refuses a ${cause} target before opening ciphertext`, async () => {
  const f = await receivedVoiceFixture();
  try {
    const received = await f.receive(undefined, (doc) => { if (cause === 'expired') doc.expireTimerSeconds = 30; });
    const { row } = received; let chatRef = received.chatRef;
    if (cause === 'foreign-chat') {
      chatRef = f.a.h.chats.rows().find((r) => r.ref !== chatRef)?.ref;
      assert.ok(chatRef, 'a different genuinely listed chat is available');
    } else if (cause === 'blocked') {
      await f.a.h.phoneSends([events.blockSync(f.a.h.clock.now, alice, true)]);
      assert.ok(f.a.h.chats.rows().some((r) => r.ref === chatRef), 'an accepted blocked chat remains listed; listing alone cannot authorize playback');
      assert.equal(f.a.h.store().get('profile', 'account-state').versions[`block:${alice}`][1], '1', 'the phone block was applied');
    } else if (cause === 'pending') {
      const snapshot = JSON.parse(vector.snapshot), conversation = snapshot.conversations.find((c) => c.id === 'conv-alice');
      conversation.requestState = 'pending';
      await f.a.h.deliver(await f.a.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)), { timestamp: vector.timestamp + 2 })));
      assert.ok(f.a.h.chats.pending().some((r) => r.ref === chatRef), 'the phone snapshot moved the chat into requests');
    } else if (cause === 'deleted') {
      assert.equal((await f.call('messages.delete', { ref: chatRef, messageRef: row.messageRef })).deleted, true);
    } else {
      const deadline = f.a.h.search.quotable(chatRef, row.messageRef)?.expiresAt;
      assert.ok(Number.isSafeInteger(deadline) && deadline > f.a.h.clock.now, 'receive recorded the real expiry deadline');
      f.a.h.clock.now = deadline;
    }
    const reads = f.a.reads.entries.length, requests = f.a.store.calls.length;
    await assert.rejects(f.call('voice.play', { chatRef, messageRef: row.messageRef }), /capability refused/);
    assert.equal(f.a.reads.entries.length, reads, 'no encrypted attachment read was authorized');
    assert.equal(f.a.store.calls.length, requests); assert.equal(f.sink.hosts.length, 0);
  } finally { await f.cleanup(); }
});
