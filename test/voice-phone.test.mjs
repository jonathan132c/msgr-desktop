// MSGR-14.24-DESKTOP AC1 "including ones sent from the phone": a RETAINED MSGR-5.5-IOS voice-note capture (the phone's own
// attachment document + the sealed object it uploaded) driven through the production receive -> attachments.voice ->
// voice.play path. Only the relay/object store, time and output sink are controlled. Without a retained phone capture the
// phone case is SKIPPED as incomplete (never passed); the driver itself is proven on a desktop-built self-check capture so
// the seam cannot silently do nothing. Capture format: test/fixtures/voice-notes/phone/README.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { attachmentNamespace, attachmentRecordId } from '../dist/main/attachments.js';
import { peerOpen, peerSeal } from './fixtures/attachments/harness.mjs';
import { outputFixture, receivedVoiceFixture, voiceClock } from './fixtures/voice-notes/harness.mjs';

const phoneDir = new URL('./fixtures/voice-notes/phone/', import.meta.url);
const sha = (b) => createHash('sha256').update(b).digest();
const b64 = (s) => Buffer.from(s, 'base64');

/** Shape of a capture; a real phone capture must name MSGR-5.5-IOS and its device/build/time provenance. */
function checkCapture(capture, { phone }) {
  assert.equal(capture.schema, 'msgr-voice-phone-capture/1');
  const file = capture.document?.attachments?.[0];
  assert.equal(capture.document.kind, 'attachment'); assert.equal(capture.document.attachments.length, 1);
  assert.equal(file.contentType, 'audio/mp4'); assert.equal(file.viewOnce, false);
  assert.ok(Number.isSafeInteger(file.duration) && file.duration > 0, 'integer-millisecond duration');
  const sealed = b64(capture.sealed);
  assert.ok(sha(sealed).equals(b64(file.digest)), 'the sealed object is the one the document names');
  if (phone) {
    assert.equal(capture.producer, 'MSGR-5.5-IOS');
    for (const k of ['device', 'os', 'appBuild', 'capturedAt']) assert.ok(typeof capture.provenance?.[k] === 'string' && capture.provenance[k], `provenance.${k}`);
  }
  return { file, sealed };
}

/** Delivers the capture's document as Alice's message over real libsignal, then plays it through the dispatcher. */
async function playCapture(capture, opts) {
  const { file, sealed } = checkCapture(capture, opts);
  const plain = peerOpen(b64(file.key), b64(file.nonce), sealed);
  assert.equal(plain.subarray(4, 8).toString('latin1'), 'ftyp', 'an MP4/M4A container');
  const clock = voiceClock(), sink = outputFixture(clock), loaded = [];
  const output = (ended, failed) => {
    const host = sink.spawn(ended, failed), load = host.load;
    host.load = async (bytes) => { loaded.push(Buffer.from(bytes)); return load(bytes); };
    return host;
  };
  const f = await receivedVoiceFixture({ clock, output });
  try {
    const { row, chatRef } = await f.receive(undefined, (doc, a) => {
      a.store.objects.set(file.attachmentId, sealed);
      doc.attachments[0] = { ...file };
    });
    assert.equal(row.kind, 'voice');
    const stored = f.a.h.store().get(attachmentNamespace, attachmentRecordId(row.messageRef));
    assert.deepEqual([stored.files[0].duration, stored.files[0].viewOnce], [file.duration, false]);
    const playing = await f.call('voice.play', { chatRef, messageRef: row.messageRef });
    assert.deepEqual([playing.state, playing.messageRef], ['playing', row.messageRef]);
    assert.equal(loaded.length, 1);
    assert.ok(loaded[0].equals(plain), 'the isolated output host received exactly the phone-sealed audio, opened by native crypto');
    assert.ok(sink.hosts[0].bytes.every((b) => b === 0), 'the hand-off buffer is zeroed');
    assert.equal((await f.call('voice.pause', { messageRef: row.messageRef })).state, 'paused');
  } finally { await f.cleanup(); }
}

test('phone-capture driver self-check: a desktop-built capture of the AAC fixture plays through the production path', async () => {
  const audio = await readFile(new URL('./fixtures/voice-notes/received.m4a', import.meta.url));
  const key = randomBytes(32), nonce = randomBytes(12), sealed = peerSeal(key, nonce, audio);
  const capture = { schema: 'msgr-voice-phone-capture/1', producer: 'desktop-self-check', sealed: sealed.toString('base64'),
    document: { v: 1, kind: 'attachment', timestamp: 0, attachments: [{ attachmentId: randomUUID(), contentType: 'audio/mp4',
      digest: sha(sealed).toString('base64'), duration: 12000, fileName: 'voice.m4a', key: key.toString('base64'),
      nonce: nonce.toString('base64'), size: audio.length, viewOnce: false }] } };
  await playCapture(capture, { phone: false });
  // The driver goes red on a capture whose sealed object is not the one its document names.
  const bad = { ...capture, sealed: Buffer.concat([sealed, Buffer.alloc(1)]).toString('base64') };
  await assert.rejects(playCapture(bad, { phone: false }), /the sealed object is the one the document names/);
});

test('a retained MSGR-5.5-IOS phone voice note plays through the production path (incomplete until a real phone capture is retained)', async (t) => {
  const data = await readFile(new URL('capture.json', phoneDir), 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  if (data === null) {
    const pending = JSON.parse(await readFile(new URL('./fixtures/voice-notes/retained/pending.json', import.meta.url), 'utf8'));
    assert.ok(pending.pending.includes('real phone send'), 'absence stays recorded as pending');
    t.skip('INCOMPLETE: no retained MSGR-5.5-IOS phone capture (test/fixtures/voice-notes/phone/capture.json); real phone send pending');
    return;
  }
  await playCapture(JSON.parse(data), { phone: true });
});
