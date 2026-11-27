// MSGR-14.13-DESKTOP AC2: lock, hide / minimize, unlink, revocation and idle expiry IMMEDIATELY stop recording and any
// playback and remove the protected resources (in-progress capture buffers, unsent drafts, recording state), through the
// production recorder, playback controller and main.ts's ONE protection wrapper (fixtures/voice-record/harness.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createUnlinkService } from '../dist/main/unlink.js';
import { deferred } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { recordFixture } from './fixtures/voice-record/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';

const zeroed = (b) => b.every((x) => x === 0);
/** Records and sends one note, then plays it back (this computer's own note) and starts a second recording. */
async function playingAndRecording(r) {
  const { stopped } = await r.record(20);
  assert.equal(stopped.state, 'sent');
  const [row] = (await r.a.transcript('Alice Liddell')).filter((m) => m.kind === 'voice');
  assert.equal((await r.call('voice.play', { chatRef: r.chatRef, messageRef: row.messageRef })).state, 'playing');
  await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(15);
  assert.equal((await r.recorder.status(-1)).state, 'recording');
}
for (const [cause, act] of [['screen lock', (r) => r.protection.screenLocked(true)], ['window hidden / minimized', (r) => r.protection.windowHidden(true)]]) {
  test(`AC2 ${cause} stops the recording AND the playback at once, zeroing every capture buffer; it never resumes on its own`, async () => {
    const r = await recordFixture();
    try {
      await playingAndRecording(r);
      const copies = r.copies.length;
      act(r);
      // Synchronous: no await between the signal and these reads.
      assert.equal(r.recorder.permits('check'), false, 'the capture session refuses the microphone at once');
      assert.equal(r.capture.last().disposed, 1, 'the capture host (and its microphone tracks) is gone');
      assert.ok(r.copies.slice(copies - 15).every(zeroed) && r.copies.every(zeroed), 'in-progress capture buffers zeroed');
      assert.equal(r.sink.hosts[0].stopped, true, 'the playback output is stopped');
      const [rec, play] = [await r.recorder.status(-1), await r.voice.status(-1)];
      assert.deepEqual([rec.state, rec.elapsed, play.state, play.messageRef], ['protected', 0, 'protected', '']);
      assert.equal(r.staged.length, 1, 'nothing of the cut recording was staged or sent');
      // Lifting the protection resumes nothing.
      if (cause === 'screen lock') r.protection.screenLocked(false); else r.protection.windowHidden(false);
      assert.equal((await r.recorder.status(-1)).state, 'protected');
      assert.equal(r.capture.hosts.filter((h) => h.disposed === 0).length, 0);
      // A protected start is refused at once (no microphone, no host).
      r.protection.screenLocked(true);
      assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'protected');
      assert.equal(r.access.asked, 2);
    } finally { await r.cleanup(); }
  });
}

test('AC2 lock removes an UNSENT draft: its staged slot (key and ciphertext) is dropped and the recording state cleared', async () => {
  const r = await recordFixture();
  try {
    r.a.store.faults.put.push('refuse');
    const { stopped } = await r.record(10);
    assert.equal(stopped.state, 'unsent');
    const ref = r.staged.at(-1).ref;
    r.protection.screenLocked(true);
    assert.deepEqual(r.discards, [ref]);
    await assert.rejects(r.a.attachments.send(ref, r.chatRef, ''), /attachment refused/, 'the staged slot no longer exists');
    r.protection.screenLocked(false);
    assert.equal((await r.call('voice.recordSend')).state, 'protected', 'nothing left to send again');
  } finally { await r.cleanup(); }
});

test('AC2 a lock while the upload is in flight never zeroes the slot under it; a failed in-flight upload is dropped when it returns', async () => {
  const r = await recordFixture({ holdSend: true });
  try {
    r.a.store.faults.put.push('drop');
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'recording');
    r.capture.last().emit(10);
    const stopping = r.call('voice.recordStop');
    await r.sendGate.reached(1);
    r.protection.screenLocked(true);
    assert.deepEqual(r.discards, [], 'the in-flight slot is not dropped under its upload');
    assert.equal((await r.recorder.status(-1)).state, 'protected');
    r.sendGate.release();
    await stopping; await within(r.recorder.settled(), 'in-flight send settled');
    assert.deepEqual(r.discards, [r.staged.at(-1).ref], 'the failed upload\'s slot is dropped once it returned');
    assert.equal((await r.recorder.status(-1)).state, 'protected');
  } finally { await r.cleanup(); }
});

test('AC2 the wipe stops the attachment path before awaiting the recorder: an in-flight note is never uploaded or sent after unlink', async () => {
  const r = await recordFixture({ holdSend: true });
  try {
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'recording');
    r.capture.last().emit(10);
    const stopping = r.call('voice.recordStop');
    await r.sendGate.reached(1);
    const uploads = r.a.routeCalls.length, objects = r.a.store.calls.length;
    // main.ts closeStore's order: protect (stopLink), then attachments.stop(), then recorder.settled().
    r.recorder.protect(); r.a.attachments.stop();
    r.sendGate.release();
    await stopping; await within(r.recorder.settled(), 'recorder settled after the attachment path stopped');
    assert.deepEqual([r.a.routeCalls.length, r.a.store.calls.length], [uploads, objects], 'no upload-url and no signed PUT after the stop');
    assert.deepEqual(r.discards, [r.staged.at(-1).ref], 'the refused slot is dropped once it returned');
    assert.equal((await r.a.peerReceives(r.a.f.device(alice, 1))).length, 0, 'the peer received nothing');
  } finally { await r.cleanup(); }
});

test('AC2 unlink, revocation and idle expiry stop the recording through the shared unlink entry before any marker or network wait', async () => {
  const r = await recordFixture(), marker = deferred(), entered = deferred();
  const protect = () => { r.flags.suspended = true; r.voice.protect(); r.recorder.protect(); };
  const service = createUnlinkService({ protect,
    context: () => ({ state: 'ready-for-initial-sync', deviceId: 2, deviceAuth: () => ({ username: 'fixture', password: 'fixture' }) }),
    markUnlink: () => { entered.resolve(); return marker.promise; }, deleteDevice: async () => 204,
    wipe: async () => undefined, watch: () => { throw new Error('unused'); }, probe: async () => 'linked', delay: async () => undefined });
  try {
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(8);
    const unlink = service.confirmUnlink();
    await within(entered.promise, 'unlink marker entered');
    assert.equal(r.capture.last().disposed, 1); assert.ok(r.copies.every(zeroed));
    assert.equal((await r.recorder.status(-1)).state, 'protected');
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'protected', 'suspended until relink');
    marker.resolve(); await unlink;
  } finally { marker.resolve(); service.stop(); await service.settled(); await r.cleanup(); }
});

// The protect entries are main.ts composition: pin that every one of them stops the recorder beside playback.
test('main.ts stops the recorder at every playback invalidation entry and settles it before the store closes', () => {
  const main = readFileSync(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const suspend = 'voiceSuspended = true; voice.protect(); recorder.protect();';
  assert.ok(main.includes('{ protect: () => { recorder.protect(); return voice.protect(); } }'), 'hide / minimize / lock through the ONE wrapper');
  assert.ok(main.includes(`protect: () => { ${suspend} }`), 'unlink / revocation / idle expiry entry');
  assert.ok(main.includes(`stopLink: () => { ${suspend}`), 'the wipe sequence');
  assert.ok(main.includes(`app.on('before-quit', () => { ${suspend}`), 'quit');
  // The attachment and message services stop BEFORE the recorder is awaited: an in-flight upload is aborted, never waited on or sent.
  assert.ok(main.includes('await voice.settled(); messages.stop(); attachments.stop(); await recorder.settled();'), 'closeStore aborts the upload, then waits for the recorder before the store closes');
  assert.ok(main.includes('allowed: () => !voiceSuspended && protection.revealAllowed(), chat: (chatRef) => recordChat(chats, chatBlock, chatRef)'), 'the same protection gates recording');
  assert.ok(main.includes('bindRecordPermission((kind) => recorder.permits(kind));'), 'the capture session asks the recorder');
  assert.ok(main.includes('...voiceRecordBoundary(() => recorder)'), 'the record capabilities are registered');
});
