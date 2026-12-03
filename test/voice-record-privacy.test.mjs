import test from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import { createVoiceRecorder } from '../dist/main/voice-record.js';
import { bindWorkspaceCapabilities, canRecordVoice, createVoiceRecordConsent, voiceRecordBoundary } from '../dist/main/voice-record-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { chat, deferred, entrypoint, receivedVoiceFixture, voiceClock } from './fixtures/voice-notes/harness.mjs';
import { blockFixture, refs } from './fixtures/block/state.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';

// Copy the bytes at the filesystem boundary, before either a rename/unlink or the writer zeroes its buffers.
// The shared store uses FileHandle.writeFile for its atomic writes. Observe direct file writes as well.
function observeWrites(t) {
  const writes = [], open = fs.open;
  for (const [api, method] of [[fs, 'writeFile'], [nodeFs, 'writeFile'], [nodeFs, 'writeFileSync']]) {
    const write = api[method];
    t.mock.method(api, method, (path, data, ...options) => {
      writes.push({ path, bytes: Buffer.from(data) });
      return write(path, data, ...options);
    });
  }
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    const write = handle.writeFile.bind(handle);
    handle.writeFile = (data, ...options) => {
      writes.push({ path: args[0], bytes: Buffer.from(data) });
      return write(data, ...options);
    };
    return handle;
  });
  syncBuiltinESMExports();
  return writes;
}

test('recording and sending keep media, microphone identity and attachment keys out of filesystem writes', async (t) => {
  const f = await receivedVoiceFixture(), { a, clock } = f;
  const marker = 'synthetic-recording-privacy-packet', id = 'synthetic-private-input-id', label = 'Synthetic private microphone';
  let events;
  const chatRef = await a.f.ref('Alice Liddell');
  const recorder = createVoiceRecorder({
    allowed: () => a.protection.revealAllowed(), eligible: (ref) => ref === chatRef,
    list: async (receive) => receive([{ id, label }]), now: clock.now, timer: clock.timer,
    capture(selected, sink) {
      assert.equal(selected, id);
      events = sink;
      return { finish: async () => {}, dispose() {} };
    },
    stage: a.attachments.stageVoice,
  });
  const handlers = voiceRecordBoundary(recorder);
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload, trustedRecord: true });
  try {
    const peer = a.f.device(alice, 1);
    await a.f.pairWith(peer);
    await a.settled('linked recording fixture ready');
    const writes = observeWrites(t);
    const planted = join(a.files, 'write-observer-control');
    await fs.writeFile(planted, marker);
    await fs.unlink(planted);
    assert.ok(writes.some(({ bytes }) => bytes.includes(marker)), 'a deleted plaintext file is observable');
    writes.length = 0;
    let consoleCalls = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
      t.mock.method(console, method, () => { consoleCalls++; });
    }

    await call('voice.recordList');
    const device = await call('voice.recordDevice', { index: 0 });
    assert.ok(device.found && device.label === label && device.ref !== id);
    await call('voice.recordChoose', { ref: device.ref });
    assert.equal((await call('voice.recordStart', { chatRef })).state, 'requesting');
    events.ready();
    events.frame(0, Buffer.from(marker));
    assert.equal((await call('voice.recordStatus', { revision: -1 })).state, 'recording');
    assert.equal(writes.length, 0, 'capture stays in memory');

    a.store.faults.put.push('drop');
    assert.equal((await call('voice.recordStop')).state, 'unsent');
    assert.equal((await call('voice.recordSend')).state, 'sent');
    await a.settled('voice ciphertext and peer envelope published');
    const [{ doc, plaintext }] = await a.peerReceives(peer);
    assert.ok(plaintext.includes(marker), 'the peer received the marked media');
    assert.ok(writes.some(({ path }) => path.includes(sep + 'attachments' + sep) && path.endsWith('.tmp')),
      'the observer saw the managed attachment before atomic rename');
    const { key, nonce } = doc.attachments[0];
    const markers = [marker, id, label, 'ftypM4A ', key, nonce];
    const privateBytes = [...markers.map((s) => Buffer.from(s)), Buffer.from(key, 'base64'), Buffer.from(nonce, 'base64')];
    const egress = a.egress();
    for (const value of privateBytes) {
      assert.ok(!writes.some(({ bytes }) => bytes.includes(value)), 'filesystem write contained private data');
      assert.ok(!egress.includes(value), 'transport contained private data');
    }
    assert.equal((await scanForSecrets(a.h.linked.s.dir, privateBytes)).length, 0, 'profile contained private data');
    assert.deepEqual(await fs.readdir(a.files), []);
    assert.equal(consoleCalls, 0, 'recording, interrupted upload and retry produced console output');
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    recorder.protect();
    await f.cleanup();
  }
});

function recorderFor(eligible) {
  const clock = voiceClock(), acquisitions = [];
  const recorder = createVoiceRecorder({
    eligible, allowed: () => true, now: clock.now, timer: clock.timer,
    list: async (publish) => publish([{ id: 'input-a', label: 'A' }, { id: 'input-b', label: 'B' }]),
    capture(id) { acquisitions.push(id); return { dispose() {}, finish: async () => {} }; },
    stage: () => assert.fail('no note was stopped for publication'),
  });
  const handlers = voiceRecordBoundary(recorder);
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload, trustedRecord: true });
  return { handlers, call, acquisitions };
}

test('a microphone reference saved by a previous launch cannot select the same hardware on relaunch', async () => {
  const first = recorderFor(() => true);
  const previous = await first.call('voice.recordList');
  const second = recorderFor(() => true);
  const current = await second.call('voice.recordList');
  assert.notEqual(previous.entries[1].ref, current.entries[1].ref);
  await second.call('voice.recordChoose', { ref: current.entries[0].ref });
  assert.equal((await second.call('voice.recordChoose', { ref: previous.entries[1].ref })).device, 0);
  assert.deepEqual([...first.acquisitions, ...second.acquisitions], []);
  await second.call('voice.recordStart', { chatRef: chat });
  assert.deepEqual(second.acquisitions, ['input-a']);
  await second.call('voice.recordCancel');
});

test('the Record prompt checks the linked chat list and refuses a contact blocked while it is open', async () => {
  const f = await blockFixture();
  try {
    const eligible = (ref) => canRecordVoice(f.h.chats, f.block, ref);
    const recording = recorderFor(eligible);
    const routes = new Map(), shown = deferred(), answer = deferred();
    const senderFrame = { url: entrypoint }, sender = { mainFrame: senderFrame };
    const win = { webContents: sender, isDestroyed: () => false, isFocused: () => true };
    let prompts = 0;
    bindWorkspaceCapabilities(recording.handlers, {
      entrypoint, window: () => win, eligible, consent: createVoiceRecordConsent(),
      ipc: { removeHandler: (name) => routes.delete(name), handle: (name, fn) => routes.set(name, fn) },
      dialog: { showMessageBox() { prompts++; shown.resolve(); return answer.promise; } },
    });
    const start = (chatRef) => routes.get('voice-record:trusted-start')({ sender, senderFrame }, { chatRef });
    const rows = f.h.chats.rows();
    const group = rows.find((row) => row.kind === 'group'), self = rows.find((row) => row.kind === 'noteToSelf');
    assert.ok(group && self);
    assert.ok((await f.list()).some((request) => request.ref === refs.dora));
    for (const ref of [refs.dora, group.ref, self.ref, 'f'.repeat(32)]) {
      await assert.rejects(within(start(ref), 'ineligible Record settled'), /capability refused/);
    }
    assert.equal(prompts, 0);
    const pending = start(refs.alice);
    await within(shown.promise, 'accepted contact opened the native prompt');
    assert.equal((await f.call('chats.block', { ref: refs.alice })).done, true);
    answer.resolve({ response: 1 });
    await assert.rejects(within(pending, 'late confirmation rechecked the block'), /capability refused/);
    await assert.rejects(start(refs.alice), /capability refused/);
    assert.equal(prompts, 1);
    assert.deepEqual(recording.acquisitions, []);
  } finally { await f.cleanup(); }
});
