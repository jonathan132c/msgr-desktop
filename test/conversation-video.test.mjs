import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';

test('the video picker sends an encrypted clip that uses the chat’s shorter timer and opens only while visible', async () => {
  const a = await attachmentsFixture();
  try {
    const plain = plaintextOf(4096);
    a.dialogs.pickPath = a.userFile('clip.mp4');
    await writeFile(a.dialogs.pickPath, plain);
    const sent = await a.call('attachments.pickVideo', { chatRef: await a.f.ref('Alice Liddell') });
    await a.settled('video queued');
    assert.equal(sent.sent, true);
    const [peer] = await a.peerReceives(a.f.device(alice));
    assert.deepEqual(peer.plaintext, plain);
    assert.equal(peer.doc.attachments[0].expireAfterSendSeconds, 3_600);
    assert.equal(peer.doc.expireTimerSeconds, 3_600);
    const [row] = await a.transcript('Alice Liddell');
    assert.equal(row.kind, 'video');
    a.protection.windowHidden(true);
    assert.equal((await a.call('attachments.video', { messageRef: sent.messageRef })).state, 'protected');
    a.protection.windowHidden(false);
    const video = await a.call('attachments.video', { messageRef: sent.messageRef });
    assert.equal(video.state, 'ready');
    assert.equal(video.mime, 'video/mp4');
    assert.deepEqual(Buffer.from(video.bytes), plain);
    a.f.advance(3_600_000);
    assert.equal((await a.transcript('Alice Liddell')).length, 0);
    assert.equal((await a.call('attachments.video', { messageRef: sent.messageRef })).state, 'none');
  } finally { await a.cleanup(); }
});

test('a photo selected in the videos-only dialog is refused before upload', async () => {
  const a = await attachmentsFixture();
  try {
    a.dialogs.pickPath = a.userFile('photo.png');
    await writeFile(a.dialogs.pickPath, plaintextOf(2048));
    const result = await a.call('attachments.pickVideo', { chatRef: await a.f.ref('Alice Liddell') });
    assert.equal(result.state, 'unsupported');
    assert.deepEqual(a.routeCalls, []);
  } finally { await a.cleanup(); }
});
