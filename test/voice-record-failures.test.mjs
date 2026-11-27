// MSGR-14.13-DESKTOP AC1 / AC4 named failures through the PRODUCTION recorder + attachment path: permission denial (OS and
// Chromium), the chosen microphone unavailable or unplugged, cancel, an upload failure (staged, then Send again) and no
// plaintext on disk or on the wire. Controlled edges only (fixtures/voice-record/harness.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { readM4a, recordFixture } from './fixtures/voice-record/harness.mjs';

const zeroed = (b) => b.every((x) => x === 0);
const posts = (r) => r.a.routeCalls.filter((c) => c.method === 'POST').length;
const puts = (r) => r.a.store.calls.filter((c) => c.method === 'PUT').length;

test('AC1 the OS refusing the microphone leaves recording off: no capture host, nothing staged, no retry without a new start', async () => {
  const r = await recordFixture({ access: false });
  try {
    const answer = await r.call('voice.recordStart', { chatRef: r.chatRef });
    assert.equal(answer.state, 'denied');
    assert.deepEqual([r.access.asked, r.capture.hosts.length, r.staged.length, r.sends.length], [1, 0, 0, 0]);
    assert.equal((await r.call('voice.recordStatus', { revision: -1 })).state, 'denied');
    assert.equal((await r.call('voice.recordStop')).state, 'denied', 'Stop has nothing to stop');
    assert.equal(r.access.asked, 1, 'asked only in the context of a start');
  } finally { await r.cleanup(); }
});

test('AC1 Chromium refusing the capture session (getUserMedia NotAllowedError) is `denied`: the host is disposed, nothing recorded', async () => {
  const r = await recordFixture({ capture: { start: 'denied' } });
  try {
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'denied');
    assert.deepEqual([r.capture.hosts.length, r.capture.last().disposed, r.copies.length, r.staged.length], [1, 1, 0, 0]);
  } finally { await r.cleanup(); }
});

test('AC1 the chosen microphone unavailable at start is `device`: no fall-back to another microphone, nothing recorded', async () => {
  const r = await recordFixture();
  try {
    await r.call('voice.recordList');
    const usb = await r.call('voice.recordDevice', { index: 1 });
    await r.call('voice.recordChoose', { ref: usb.ref });
    r.capture.state.devices = r.capture.state.devices.filter((d) => d.deviceId !== 'mic-usb');
    const answer = await r.call('voice.recordStart', { chatRef: r.chatRef });
    assert.equal(answer.state, 'device');
    assert.equal(r.capture.last().startedWith, 'mic-usb', 'asked for exactly the chosen one, never another');
    assert.deepEqual([r.capture.last().disposed, r.staged.length], [1, 0]);
  } finally { await r.cleanup(); }
});

test('AC1 the microphone unplugged mid-recording is `device`: capture stopped, buffers zeroed, nothing staged or sent', async () => {
  const r = await recordFixture();
  try {
    await r.call('voice.recordStart', { chatRef: r.chatRef });
    r.capture.last().emit(15); r.capture.last().lose();
    assert.equal((await r.call('voice.recordStatus', { revision: -1 })).state, 'device');
    assert.ok(r.copies.length === 15 && r.copies.every(zeroed));
    assert.deepEqual([r.capture.last().disposed, r.staged.length, r.sends.length], [1, 0, 0]);
    // A new start works again (one recording at a time, nothing stuck).
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'recording');
  } finally { await r.cleanup(); }
});

test('AC1 an upload failure stays staged (`unsent`) and Send again re-issues the slot request and the PUT; exactly one note arrives', async () => {
  const r = await recordFixture();
  try {
    r.a.store.faults.put.push('refuse');
    const { stopped } = await r.record(30);
    assert.equal(stopped.state, 'unsent');
    assert.ok(stopped.elapsed > 0, 'the note keeps its duration');
    assert.deepEqual([posts(r), puts(r), r.discards.length], [1, 1, 0], 'the staged slot is kept');
    assert.equal((await r.a.peerReceives(r.a.f.device(alice, 1))).length, 0);
    const again = await r.call('voice.recordSend');
    await r.a.settled('retried note');
    assert.equal(again.state, 'sent');
    assert.deepEqual([posts(r), puts(r), r.sends.length, new Set(r.sends).size], [2, 2, 2, 1], 'the same staged ref, a fresh slot and PUT');
    assert.equal((await r.a.peerReceives(r.a.f.device(alice, 1))).length, 1);
  } finally { await r.cleanup(); }
});

test('AC1 cancel discards an unsent note: its slot is dropped and Send again sends nothing', async () => {
  const r = await recordFixture();
  try {
    r.a.store.faults.put.push('drop');
    const { stopped } = await r.record(10);
    assert.equal(stopped.state, 'unsent');
    const ref = r.staged.at(-1).ref;
    assert.equal((await r.call('voice.recordCancel')).state, 'idle');
    assert.deepEqual(r.discards, [ref]);
    assert.equal((await r.call('voice.recordSend')).state, 'idle');
    assert.deepEqual([puts(r), r.sends.length], [1, 1]);
  } finally { await r.cleanup(); }
});

test('AC1 recorded audio is persisted and uploaded ENCRYPTED: no plaintext temp file, no plaintext egress, ciphertext stored', async () => {
  const r = await recordFixture();
  try {
    await r.record(60);
    const plain = r.staged[0].copy, frames = readM4a(plain).frames;
    // Distinctive plaintext needles: the container header and a run of AAC frames.
    const needles = [plain.subarray(0, 64), Buffer.concat(frames.slice(10, 14)), Buffer.concat(frames.slice(40, 44))];
    assert.deepEqual(await scanForSecrets(r.a.h.linked.s.dir, needles), [], 'no plaintext under the data directory');
    assert.deepEqual(await scanForSecrets(r.a.files, needles), [], 'no plaintext user file');
    for (const n of needles) assert.ok(!r.a.egress().includes(n), 'no plaintext left this computer');
    const blobs = r.a.writes.filter((w) => w.kind === 'blob');
    assert.equal(blobs.length, 1, 'the sealed object is stored for this computer\'s own playback');
    assert.equal(blobs[0].size, plain.length + 16, 'one AEAD chunk: the sealed length');
  } finally { await r.cleanup(); }
});

test('a group, Note to Self or unlisted chat is never recorded: unsupported / refused before any microphone access', async () => {
  const r = await recordFixture();
  try {
    const group = await r.a.f.ref('Book club');
    assert.equal((await r.call('voice.recordStart', { chatRef: group })).state, 'unsupported');
    await assert.rejects(r.call('voice.recordStart', { chatRef: 'e'.repeat(32) }), /capability refused/);
    assert.deepEqual([r.access.asked, r.capture.hosts.length], [0, 0]);
  } finally { await r.cleanup(); }
});
