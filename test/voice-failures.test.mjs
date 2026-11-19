import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { attachmentNamespace, attachmentRecordId, storedAttachmentId } from '../dist/main/attachments.js';
import { receivedVoiceFixture } from './fixtures/voice-notes/harness.mjs';

for (const fault of ['refuse', 'drop', 'truncate', 'ticket', 'digest', 'tag', 'key']) test(`production received voice failure: ${fault}`, async () => {
  const f = await receivedVoiceFixture();
  try {
    const { row, chatRef } = await f.receive(undefined, (doc, a) => {
      const file = doc.attachments[0];
      if (['refuse', 'drop', 'truncate'].includes(fault)) a.store.faults.get.push(fault);
      else if (fault === 'ticket') a.store.objects.delete(file.attachmentId);
      else if (fault === 'digest') file.digest = Buffer.alloc(32, 9).toString('base64');
      else if (fault === 'key') file.key = Buffer.alloc(32, 9).toString('base64');
      else {
        const bytes = a.store.objects.get(file.attachmentId); bytes[bytes.length - 1] ^= 1;
        file.digest = createHash('sha256').update(bytes).digest('base64'); // delivered fully, correct digest, bad tag
      }
    });
    const expected = ['digest', 'tag', 'key'].includes(fault) ? 'decrypt' : 'transport';
    assert.equal(row.attachmentState, expected);
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, expected);
    assert.equal(f.sink.hosts.length, 0, 'no partial output or decoding');
    assert.equal(f.a.store.calls.filter((c) => c.method === 'GET').length, fault === 'ticket' ? 0 : 1);
    if (['refuse', 'drop', 'truncate'].includes(fault)) {
      assert.equal((await f.call('attachments.retry', { messageRef: row.messageRef })).state, 'ready');
      assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    }
  } finally { await f.cleanup(); }
});
test('authenticated malformed audio is a decode failure, after transport and native AEAD succeed', async () => {
  const f = await receivedVoiceFixture({ output: () => ({ load: async () => { throw new Error('voice decode'); }, stop() {} }) });
  try {
    const { row, chatRef } = await f.receive(Buffer.from('malformed AAC'));
    assert.equal(row.attachmentState, 'ready');
    const r = await f.call('voice.play', { chatRef, messageRef: row.messageRef });
    assert.equal(r.state, 'decode'); assert.equal(r.duration, 0);
  } finally { await f.cleanup(); }
});
test('corrupt cached ciphertext becomes retryable without output or automatic fetch; explicit retry restores playback', async () => {
  const f = await receivedVoiceFixture();
  try {
    const { doc, row, chatRef } = await f.receive(), id = storedAttachmentId(doc.attachments[0].attachmentId);
    const sealed = await f.a.h.store().getAttachment(id); sealed[0] ^= 1;
    await f.a.h.store().putAttachment(id, sealed);
    const requests = f.a.store.calls.length, revision = f.a.attachments.revision([row.messageRef]);
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'decrypt');
    assert.equal(f.a.store.calls.length, requests); assert.equal(f.sink.hosts.length, 0);
    assert.equal(f.a.attachments.row(row.messageRef).state, 'decrypt');
    assert.ok(f.a.attachments.revision([row.messageRef]) > revision, 'the transcript must repaint its retry control');
    assert.equal(f.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef)).files[0].stored, false);
    assert.equal((await f.call('attachments.retry', { messageRef: row.messageRef })).state, 'ready');
    assert.equal(f.a.store.calls.filter((c) => c.method === 'GET').length, 2, 'Try again performs a fresh ciphertext GET');
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    assert.equal(f.sink.hosts.length, 1);
  } finally { await f.cleanup(); }
});
