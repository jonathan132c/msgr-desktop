// MSGR-14.13-DESKTOP AC1 "in the shared wire-contract format, so the sent note plays in desktop playback and on the phone":
// the recorded note leaves through the PRODUCTION recorder -> voice-mux -> attachments.ts sealer / upload -> messages.ts
// sendAttachment path (fixtures/voice-record/harness.mjs), and is then read (1) by the phone's side (Alice's devices: the
// producer-side AEAD written independently in fixtures/attachments/harness.mjs and the MSGR-5.5-IOS content-schema rules),
// (2) by this computer's own desktop playback, and (3) by a RECEIVING desktop's production receive -> attachments.voice ->
// voice.play path. Real phone playback stays an attended native observation (docs/evidence/voice-notes-msgr-14.13-desktop.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { attachmentNamespace, attachmentRecordId, maxVoiceBytes, storedAttachmentId } from '../dist/main/attachments.js';
import { durationMs } from '../dist/main/voice-mux.js';
import { alice } from './fixtures/messages/harness.mjs';
import { outputFixture, receivedVoiceFixture, voiceClock } from './fixtures/voice-notes/harness.mjs';
import { readM4a, recordFixture } from './fixtures/voice-record/harness.mjs';

const sha = (b) => createHash('sha256').update(b).digest();

test('AC1 the phone side opens the sent note: audio/mp4, integer-millisecond duration, not view-once, an unfragmented AAC-LC M4A', async () => {
  const r = await recordFixture();
  try {
    const { stopped } = await r.record(47);
    assert.equal(stopped.state, 'sent');
    const sent = r.staged[0].copy;
    for (const n of [1, 2]) {
      const [got] = await r.a.peerReceives(r.a.f.device(alice, n));
      const file = got.doc.attachments[0];
      assert.deepEqual([got.doc.attachments.length, file.contentType, file.viewOnce, file.size, file.fileName], [1, 'audio/mp4', false, sent.length, undefined]);
      assert.equal(file.duration, durationMs(47, r.aac.sampleRate), 'the producer\'s integer-millisecond duration');
      assert.equal(stopped.elapsed, file.duration);
      assert.ok(file.size <= maxVoiceBytes);
      assert.ok(got.plaintext.equals(sent), `Alice device ${n} opens exactly the recorded M4A`);
      const m4a = readM4a(got.plaintext);
      assert.deepEqual([m4a.ftyp, m4a.fragmented, m4a.frames.length, m4a.sttsDelta], ['ftyp', false, 47, 1024]);
      assert.ok(m4a.config.equals(r.aac.config));
      m4a.frames.forEach((f, i) => assert.ok(f.equals(r.aac.frames[i]), `genuine AAC frame ${i}`));
    }
  } finally { await r.cleanup(); }
});

test('AC1 this computer plays its OWN sent note through desktop playback (digest before decrypt; the isolated host gets the exact M4A)', async () => {
  const r = await recordFixture();
  try {
    await r.record(30);
    const sent = r.staged[0].copy;
    const [row] = (await r.a.transcript('Alice Liddell')).filter((m) => m.outgoing && m.kind !== 'text');
    assert.deepEqual([row.kind, row.outgoing, row.attachmentState], ['voice', true, 'sent']);
    const stored = r.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef));
    assert.deepEqual([stored.outgoing, stored.files[0].contentType, stored.files[0].duration, stored.files[0].viewOnce, stored.files[0].stored],
      [true, 'audio/mp4', durationMs(30, r.aac.sampleRate), false, true]);
    const playing = await r.call('voice.play', { chatRef: r.chatRef, messageRef: row.messageRef });
    assert.deepEqual([playing.state, playing.messageRef], ['playing', row.messageRef]);
    assert.ok(r.loaded[0].equals(sent), 'the output host received exactly the recorded note');
    assert.ok(r.sink.hosts[0].bytes.every((b) => b === 0), 'the hand-off buffer is zeroed');
    assert.equal((await r.call('voice.pause', { messageRef: row.messageRef })).state, 'paused');
  } finally { await r.cleanup(); }
});

test('AC1 an own note whose stored ciphertext no longer verifies is `decrypt` (never transport) and its sent record is kept', async () => {
  const r = await recordFixture();
  try {
    await r.record(12);
    const [row] = (await r.a.transcript('Alice Liddell')).filter((m) => m.kind === 'voice');
    const stored = r.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef)), id = storedAttachmentId(stored.files[0].attachmentId);
    const sealed = Buffer.from(await r.a.h.store().getAttachment(id)); sealed[sealed.length - 1] ^= 1;
    await r.a.h.store().putAttachment(id, sealed);
    assert.equal((await r.call('voice.play', { chatRef: r.chatRef, messageRef: row.messageRef })).state, 'decrypt');
    assert.equal(r.loaded.length, 0, 'nothing reached the output host');
    assert.equal(r.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef)).state, 'sent');
  } finally { await r.cleanup(); }
});

test('AC1 a receiving desktop plays the sent note through its production receive -> attachments.voice -> voice.play path', async () => {
  const r = await recordFixture();
  let doc, sealed, plain;
  try {
    await r.record(40);
    const [got] = await r.a.peerReceives(r.a.f.device(alice, 1));
    doc = got.doc; plain = got.plaintext; sealed = r.a.store.objects.get(doc.attachments[0].attachmentId);
    assert.ok(sha(sealed).equals(Buffer.from(doc.attachments[0].digest, 'base64')), 'the stored object is the one the pointer names');
  } finally { await r.cleanup(); }
  const clock = voiceClock(), sink = outputFixture(clock), loaded = [];
  const output = (ended, failed) => { const host = sink.spawn(ended, failed), load = host.load; host.load = async (b) => { loaded.push(Buffer.from(b)); return load(b); }; return host; };
  const f = await receivedVoiceFixture({ clock, output });
  try {
    const { row, chatRef } = await f.receive(undefined, (d, a) => { a.store.objects.set(doc.attachments[0].attachmentId, sealed); d.attachments[0] = { ...doc.attachments[0] }; });
    assert.deepEqual([row.kind, row.outgoing], ['voice', false]);
    assert.equal((await f.call('voice.play', { chatRef, messageRef: row.messageRef })).state, 'playing');
    assert.ok(loaded[0].equals(plain), 'the receiving desktop\'s isolated host got the exact recorded M4A');
  } finally { await f.cleanup(); }
});
