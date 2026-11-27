// MSGR-14.13-DESKTOP AC1 / AC4: the PRODUCTION recorder (voice-record.ts), muxer (voice-mux.ts) and boundary over the real
// attachment path (fixtures/voice-record/harness.mjs). Controlled edges only: the capture host (genuine AAC frames of the
// retained fixture), the OS microphone answer, the injected clock / timer and the relay / object store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { durationMs, maxFrameBytes, muxM4a } from '../dist/main/voice-mux.js';
import { maxRecordMs } from '../dist/main/voice-record.js';
import { alice } from './fixtures/messages/harness.mjs';
import { deferred } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { fixtureAac, readM4a, recordFixture } from './fixtures/voice-record/harness.mjs';

const zeroed = (b) => b.every((x) => x === 0);

test('the muxed note is ONE unfragmented AAC-LC M4A carrying exactly the encoded frames (the shared voice-note layout)', async () => {
  const aac = await fixtureAac(), frames = aac.frames.slice(0, 50);
  const m4a = muxM4a({ config: aac.config, sampleRate: aac.sampleRate, channels: aac.channels, frames });
  const back = readM4a(m4a);
  assert.deepEqual([back.ftyp, back.fragmented, back.sampleRate, back.channels, back.timescale, back.duration, back.sttsEntries, back.sttsDelta],
    ['ftyp', false, aac.sampleRate, aac.channels, aac.sampleRate, 50 * 1024, 1, 1024]);
  assert.ok(back.config.equals(aac.config), 'the encoder\'s AudioSpecificConfig, verbatim');
  assert.equal(back.frames.length, 50);
  back.frames.forEach((f, i) => assert.ok(f.equals(frames[i]), `frame ${i}`));
  assert.equal(m4a.toString('latin1', 8, 12), 'M4A ');
  assert.equal(durationMs(50, 48000), 1067);
});

test('the muxer refuses anything outside the shared layout, whole', async () => {
  const aac = await fixtureAac(), ok = { config: aac.config, sampleRate: aac.sampleRate, channels: aac.channels, frames: aac.frames.slice(0, 3) };
  for (const [name, change] of [['no frames', { frames: [] }], ['oversized frame', { frames: [new Uint8Array(maxFrameBytes + 1)] }],
    ['empty frame', { frames: [new Uint8Array(0)] }], ['rate', { sampleRate: 96000 }], ['channels', { channels: 3 }],
    ['not AAC-LC', { config: Uint8Array.from([0x28, 0x08]) }], ['past 600 s', { sampleRate: 8000, frames: Array.from({ length: 4688 }, () => new Uint8Array(4)) }]]) {
    assert.throws(() => muxM4a({ ...ok, ...change }), /voice mux refused/, name);
  }
});

test('AC1 start / stop use the CHOSEN microphone: listed in context, chosen by an opaque ref, opened exactly; System default is ""', async () => {
  const r = await recordFixture();
  try {
    const listed = await r.call('voice.recordList');
    assert.deepEqual([listed.state, listed.devices, listed.device], ['idle', 2, -1]);
    const usb = await r.call('voice.recordDevice', { index: 1 });
    assert.deepEqual([usb.found, usb.label, usb.selected], [true, 'USB Microphone', false]);
    assert.match(usb.ref, /^[0-9a-f]{32}$/); assert.doesNotMatch(JSON.stringify(usb), /mic-usb/, 'no device id crosses');
    assert.equal((await r.call('voice.recordChoose', { ref: usb.ref })).device, 1);
    assert.equal((await r.call('voice.recordDevice', { index: 1 })).selected, true);
    const { started, stopped } = await r.record(30);
    assert.deepEqual([started.state, stopped.state, stopped.limit], ['recording', 'sent', false]);
    assert.equal(r.capture.hosts.at(-1).startedWith, 'mic-usb', 'getUserMedia got exactly the chosen microphone');
    // The same ref stays valid across a re-list; '' goes back to the system default for the next note.
    await r.call('voice.recordList');
    assert.equal((await r.call('voice.recordDevice', { index: 1 })).ref, usb.ref);
    assert.equal((await r.call('voice.recordChoose', { ref: '' })).device, -1);
    await r.record(10);
    assert.equal(r.capture.hosts.at(-1).startedWith, '');
  } finally { await r.cleanup(); }
});

test('the microphone is never switched mid-note, and an unknown microphone ref is refused whole', async () => {
  const r = await recordFixture();
  try {
    await r.call('voice.recordList');
    const usb = await r.call('voice.recordDevice', { index: 1 });
    await r.call('voice.recordStart', { chatRef: r.chatRef });
    await assert.rejects(r.call('voice.recordChoose', { ref: usb.ref }), /capability refused/);
    await assert.rejects(r.call('voice.recordChoose', { ref: 'f'.repeat(32) }), /capability refused/);
    assert.equal(r.capture.hosts.length, 2, 'one listing host, then ONE capture host');
    // A second start while recording is the same recording (one at a time), not a second microphone.
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'recording');
    assert.equal(r.capture.hosts.length, 2);
  } finally { await r.cleanup(); }
});

test('AC4 three distinct terminals on the injected timer: explicit stop (sent), the 10-minute limit (kept and sent, `limit`) and cancel (discarded)', async () => {
  const r = await recordFixture();
  try {
    // Explicit stop.
    const explicit = await r.record(20);
    assert.deepEqual([explicit.stopped.state, explicit.stopped.limit], ['sent', false]);
    // The limit: nothing but the injected timer ends it, and the note is kept and sent.
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(20);
    r.clock.advance(maxRecordMs - 1);
    assert.equal((await r.recorder.status(-1)).state, 'recording', 'still recording one millisecond before the limit');
    r.clock.advance(1);
    await within(r.recorder.settled(), 'limit stop sent');
    await r.a.settled('limit note sent');
    const limited = await r.recorder.status(-1);
    assert.deepEqual([limited.state, limited.limit], ['sent', true]);
    assert.equal(r.capture.hosts.at(-1).stopped, 1, 'the limit flushed the encoder like a stop');
    // Cancel: discarded, nothing staged or sent.
    const before = r.sends.length, stagedBefore = r.staged.length;
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(20);
    const cancelled = await r.call('voice.recordCancel');
    assert.deepEqual([cancelled.state, cancelled.limit], ['idle', false]);
    assert.deepEqual([r.sends.length, r.staged.length, r.capture.hosts.at(-1).stopped, r.capture.hosts.at(-1).disposed], [before, stagedBefore, 0, 1]);
    // Alice received exactly the two kept notes.
    const got = await r.a.peerReceives(r.a.f.device(alice, 1));
    assert.equal(got.length, 2);
  } finally { await r.cleanup(); }
});

test('every capture buffer, the muxed plaintext and the AudioSpecificConfig are zeroed once staged; cancel zeroes what was captured', async () => {
  const r = await recordFixture();
  try {
    await r.record(25);
    assert.equal(r.copies.length, 25);
    assert.ok(r.copies.every(zeroed), 'the recorder\'s frame copies');
    assert.ok(r.capture.relayed.every(zeroed), 'each relayed frame (the structured-clone copy) is erased at once');
    assert.ok(r.staged.every((s) => zeroed(s.audio)), 'the M4A plaintext handed to the sealer');
    assert.ok(r.capture.state.configs.every(zeroed), 'the encoder configuration');
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(12);
    await r.call('voice.recordCancel');
    assert.equal(r.copies.length, 37); assert.ok(r.copies.every(zeroed));
  } finally { await r.cleanup(); }
});

test('the frames the encoder flushes while the stop is pending are kept: the note carries its tail, every copy still zeroed', async () => {
  const r = await recordFixture({ capture: { tail: 3 } });
  try {
    const { stopped } = await r.record(10);
    assert.equal(stopped.state, 'sent');
    assert.equal(readM4a(r.staged.at(-1).copy).frames.length, 13, 'the 10 recorded frames and the 3 flushed at stop');
    assert.equal(r.copies.length, 13); assert.ok(r.copies.every(zeroed));
  } finally { await r.cleanup(); }
});

test('a late start answer belongs to an old generation: cancelled while asking, the host is disposed and nothing records', async () => {
  const r = await recordFixture({ capture: { start: 'hold' } });
  try {
    const pending = r.call('voice.recordStart', { chatRef: r.chatRef });
    await r.capture.spawned(1);
    assert.equal((await r.recorder.status(-1)).state, 'requesting');
    assert.equal((await r.call('voice.recordCancel')).state, 'idle');
    r.capture.state.release();
    assert.equal((await pending).state, 'idle', 'the late recording answer is dropped');
    r.capture.last().emit(5);
    assert.deepEqual([r.capture.last().disposed, r.copies.length, (await r.recorder.status(-1)).state], [1, 0, 'idle']);
  } finally { await r.cleanup(); }
});

test('status waits on the revision and is woken by every change; one shared bounded wait', async () => {
  const r = await recordFixture();
  try {
    const first = await r.call('voice.recordStatus', { revision: -1 });
    const waiting = r.call('voice.recordStatus', { revision: first.revision }), again = r.call('voice.recordStatus', { revision: first.revision });
    const started = deferred();
    void r.call('voice.recordStart', { chatRef: r.chatRef }).then(started.resolve);
    const [woken, shared] = await Promise.all([waiting, again]);
    assert.ok(woken.revision > first.revision); assert.equal(shared.revision, woken.revision);
    await started.promise;
  } finally { await r.cleanup(); }
});
