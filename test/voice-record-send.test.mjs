import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { access, cp, readFile, readdir } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { attachmentNamespace, attachmentRecordId, storedAttachmentId } from '../dist/main/attachments.js';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { activityRecordId } from '../dist/main/chats.js';
import { createMailbox, outboxRecordId } from '../dist/main/outbox.js';
import { createMessageSearch, manifestRecordId } from '../dist/main/search.js';
import { createVoiceRecorder } from '../dist/main/voice-record.js';
import { createVoiceMedia } from '../dist/main/voice-media.js';
import { voiceLimitMs, voiceMaxFrames } from '../dist/main/voice-mux.js';
import { createUnlinkService } from '../dist/main/unlink.js';
import { recordUnlinkIntent, wipeDeviceState } from '../dist/main/wipe.js';
import { canRecordVoice, voiceRecordBoundary } from '../dist/main/voice-record-boundary.js';
import { createChatBlock } from '../dist/main/chat-block.js';
import { dispatchCapability } from '../dist/main/security.js';
import { deferred, entrypoint, receivedVoiceFixture } from './fixtures/voice-notes/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { heldBoundary } from './fixtures/attachments/harness.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const canary = 'synthetic recording packet canary';

async function setup(options) {
  const f = await receivedVoiceFixture(options);
  const { a, clock } = f, opens = [];
  const chatRef = await a.f.ref('Alice Liddell'), device = a.f.device(alice, 1);
  await a.f.pairWith(device);
  const block = createChatBlock({ store: () => a.h.store(), linked: () => a.h.chats.linked(), members: () => a.h.chats.members(),
    pending: () => a.h.chats.pending(), client: () => null, emit: (event) => a.h.account.emit(event), now: () => a.h.clock.now });
  const recorder = createVoiceRecorder({ allowed: () => a.protection.revealAllowed(),
    eligible: (ref) => canRecordVoice(a.h.chats, block, ref), now: clock.now, timer: clock.timer, list: async () => undefined,
    capture: (id, events) => {
      const host = { id, events, disposed: false, finish: async () => undefined, dispose() { host.disposed = true; } };
      opens.push(host); return host;
    },
    stage: a.attachments.stageVoice,
  });
  const handlers = { ...f.handlers, ...voiceRecordBoundary(recorder) };
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload, trustedRecord: true });
  const begin = async () => {
    assert.equal((await call('voice.recordStart', { chatRef })).state, 'requesting');
    const host = opens.at(-1);
    host.events.ready();
    for (let index = 0; index < 24; index++) {
      const bytes = Buffer.from(canary + index);
      host.events.frame(index, bytes);
      assert.ok(bytes.every((byte) => byte === 0));
    }
    clock.advance(512);
    return host;
  };
  return { ...f, chatRef, device, opens, recorder, call, begin,
    async cleanup() { recorder.protect(); await f.cleanup(); } };
}

test('ticket refusal leaves an unsent note and Send again requests a fresh ticket for its sealed stage', async () => {
  const f = await setup(), { a } = f, route = a.h.hooks.route, tickets = [];
  a.h.hooks.route = (method, path, body) => {
    if (method === 'POST' && path === '/v1/attachments/upload-url') {
      tickets.push(JSON.parse(body).contentLength);
      if (tickets.length === 1) return { status: 503, body: new Uint8Array() };
    }
    return route(method, path, body);
  };
  try {
    const host = await f.begin();
    assert.equal((await f.call('voice.recordStop')).state, 'unsent');
    assert.ok(host.disposed);
    assert.equal(tickets.length, 1);
    assert.deepEqual(a.store.calls, []);
    assert.deepEqual(await a.transcript('Alice Liddell'), []);
    a.store.faults.put.push('drop');
    assert.equal((await f.call('voice.recordSend')).state, 'unsent');
    assert.equal(tickets.length, 2);
    assert.equal((await f.call('voice.recordSend')).state, 'sent');
    await a.settled('ticket refusal retry delivered');
    const puts = a.store.calls.filter((c) => c.method === 'PUT');
    assert.deepEqual(tickets, Array(3).fill(puts[0].body.length));
    assert.equal(puts.length, 2);
    assert.notEqual(puts[0].path, puts[1].path);
    assert.ok(puts[0].body.equals(puts[1].body));
    assert.equal(f.opens.length, 1);
    const first = await a.peerReceives(f.device), second = await a.peerReceives(a.f.device(alice, 2));
    assert.deepEqual(a.f.puts(alice).map((put) => put.status), [409, 200]);
    assert.equal(first.length, 1);
    assert.deepEqual(second, first, 'the corrected peer set received the committed attachment document');
    assert.equal((await a.transcript('Alice Liddell')).length, 1);
  } finally { await f.cleanup(); }
});

test('a rejected outbox write after PUT keeps the sealed retry and delivers only its second envelope', async () => {
  const f = await setup(), { a } = f;
  try {
    await f.begin();
    let refused = 0;
    a.h.faults.observeMailbox = true;
    a.h.faults.put = (_ns, id) => id === outboxRecordId && ++refused === 1;
    assert.equal((await f.call('voice.recordStop')).state, 'unsent');
    await a.settled('rejected delivery handoff settled');
    assert.equal(refused, 1);
    assert.equal(a.store.objects.size, 1);
    assert.deepEqual(await a.transcript('Alice Liddell'), []);
    await a.h.reconnect();
    assert.deepEqual(await a.peerReceives(f.device), []);
    assert.equal((await f.call('voice.recordSend')).state, 'sent');
    await a.settled('second handoff delivered');
    const puts = a.store.calls.filter((c) => c.method === 'PUT');
    assert.equal(puts.length, 2);
    assert.notEqual(puts[0].path, puts[1].path);
    assert.ok(puts[0].body.equals(puts[1].body));
    assert.equal(f.opens.length, 1);
    assert.equal((await a.peerReceives(f.device)).length, 1);
    assert.equal((await a.transcript('Alice Liddell')).length, 1);
  } finally { await f.cleanup(); }
});

test('a failed history write rolls back the persisted outbox handoff before Send again', async () => {
  const f = await setup(), { a } = f;
  try {
    await f.begin();
    a.h.faults.put = (_ns, id) => id === manifestRecordId;
    assert.equal((await f.call('voice.recordStop')).state, 'unsent');
    await a.settled('local history and delivery rollback');
    assert.deepEqual(await a.transcript('Alice Liddell'), []);
    await a.h.reconnect();
    assert.deepEqual(await a.peerReceives(f.device), []);
    a.h.faults.put = null;
    assert.equal((await f.call('voice.recordSend')).state, 'sent');
    await a.settled('retried after local history write failure');
    assert.equal((await a.peerReceives(f.device)).length, 1);
    assert.equal((await a.transcript('Alice Liddell')).length, 1);
    assert.equal(f.opens.length, 1);
  } finally { await f.cleanup(); }
});

test('reopening during a cancelled history write cannot deliver the recording', async () => {
  const f = await setup(), { a } = f;
  const held = a.h.holdPut((_ns, id) => id === manifestRecordId);
  let stopping;
  try {
    await f.begin();
    stopping = f.call('voice.recordStop');
    await within(held.entered, 'voice history manifest write');
    assert.equal((await f.call('voice.recordCancel')).state, 'idle');

    // Read the same disk checkpoint a fresh process would see before the held write can roll back.
    const { dir, secret } = a.h.linked.s;
    const snapshot = join(a.files, 'abandoned');
    await cp(join(dir, storeDirName), join(snapshot, storeDirName), { recursive: true });
    const reopened = await openDeviceStore(snapshot, secret.store);
    assert.equal(reopened.ok, true);
    try {
      const mailbox = createMailbox(() => reopened.store);
      let attempted = 0;
      await mailbox.flush(async () => { attempted++; return { kind: 'retry' }; });
      assert.equal(attempted, 0, 'the cancelled note must never become eligible for delivery');
      const pointer = a.writes.find((write) => write.kind === 'record');
      assert.equal(reopened.store.get(pointer.ns, pointer.id), undefined);
      assert.equal(await reopened.store.getAttachment(a.writes.find((write) => write.kind === 'blob').id), undefined);
      assert.deepEqual(await readdir(join(snapshot, storeDirName, 'attachments')), []);
      const search = createMessageSearch({ store: () => reopened.store, now: () => a.h.clock.now, linked: () => true });
      assert.equal(search.transcript(f.chatRef, null)?.messages.length ?? 0, 0);
    } finally { reopened.store.close(); }
  } finally {
    held.release();
    await stopping;
    await f.cleanup();
  }
});

test('Cancel before durable promotion discards even a fully prepared recording', async (t) => {
  const f = await setup(), { a } = f, promotion = heldBoundary('encrypted journal prepared');
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (source, destination) => {
    await rename(source, destination);
    if (destination.endsWith('voice-publication.rec.tmp')) await promotion.enter();
  });
  syncBuiltinESMExports();
  let stopping;
  try {
    await f.begin();
    stopping = f.call('voice.recordStop');
    await promotion.reached();
    assert.equal((await f.call('voice.recordCancel')).state, 'idle');
    promotion.release();
    await stopping;
    await a.settled('cancelled publication retired');
    assert.equal((await a.transcript('Alice Liddell')).length, 0);
    assert.equal((await a.peerReceives(f.device)).length, 0);
    const { dir, secret } = a.h.linked.s;
    const reopened = await openDeviceStore(dir, secret.store);
    assert.ok(reopened.ok);
    try {
      const mailbox = createMailbox(() => reopened.store);
      assert.equal(mailbox.outbox().filter((entry) => entry.destinationAci === alice).length, 0);
      assert.deepEqual(await readdir(join(dir, storeDirName, 'attachments')), []);
    } finally { reopened.store.close(); }
  } finally { promotion.release(); await stopping; t.mock.restoreAll(); syncBuiltinESMExports(); await f.cleanup(); }
});

test('reopening after promotion recovers one original envelope, history row and managed attachment', async (t) => {
  const f = await setup(), { a } = f, { dir, secret } = a.h.linked.s;
  const snapshot = join(a.files, 'promoted'), rename = fs.rename;
  let copied = false;
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (!copied && destination.endsWith('.att')) {
      // Simulate process death after authorization and before the first promoted file lands.
      await cp(join(dir, storeDirName), join(snapshot, storeDirName), { recursive: true });
      copied = true;
    }
    return rename(source, destination);
  });
  syncBuiltinESMExports();
  try {
    a.h.disconnect();
    await f.begin();
    assert.equal((await f.call('voice.recordStop')).state, 'sent');
    await a.settled('promoted recording queued offline');
    assert.ok(copied);
    const [row] = await a.transcript('Alice Liddell');
    const originals = a.h.mailbox.outbox().filter((entry) => entry.state === 'pending' && entry.destinationAci === alice);
    assert.equal(originals.length, 1);
    const reopened = await openDeviceStore(snapshot, secret.store);
    assert.ok(reopened.ok);
    try {
      const mailbox = createMailbox(() => reopened.store), delivered = [];
      const flush = () => mailbox.flush(async (entry) => { delivered.push(entry); return { kind: 'sent' }; });
      await flush();
      await flush();
      assert.ok(isDeepStrictEqual(delivered, originals), 'recovered envelope matches the original exactly');
      const record = attachmentRecordId(row.messageRef), db = reopened.store;
      assert.ok(isDeepStrictEqual(db.get(attachmentNamespace, record), a.h.store().get(attachmentNamespace, record)));
      const blob = a.writes.find((write) => write.kind === 'blob').id;
      assert.ok((await db.getAttachment(blob)).equals(await a.h.store().getAttachment(blob)));
      const search = createMessageSearch({ store: () => db, now: () => a.h.clock.now, linked: () => true });
      assert.deepEqual(search.transcript(f.chatRef, null)?.messages.map((message) => message.messageRef), [row.messageRef]);
    } finally { reopened.store.close(); }
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await f.cleanup(); }
});

test('the ten-minute deadline uploads every AAC frame and the isolated player accepts the resulting M4A', async () => {
  const tone = await readFile(new URL('fixtures/voice-notes/received.m4a', import.meta.url));
  const sizes = tone.indexOf('stsz'), offsets = tone.indexOf('stco');
  assert.ok(sizes > 0 && offsets > 0);
  const start = tone.readUInt32BE(offsets + 12), size = tone.readUInt32BE(sizes + 8) || tone.readUInt32BE(sizes + 16);
  const packet = tone.subarray(start, start + size);
  assert.ok(packet.length > 0 && packet.length <= 1024);
  const source = await readFile(new URL('../dist/renderer/voice-media.js', import.meta.url), 'utf8');
  let decoded = 0;
  const f = await setup({ output: (ended, failed) => {
    const events = new Map(), window = { addEventListener: (type, fn) => events.set(type, fn) };
    let reply;
    const port = { start() {}, close() {}, postMessage: (data) => reply(data) };
    // The genuine private player validates the full-size container before invoking this controlled Web Audio edge.
    class AudioContext {
      currentTime = 0;
      async decodeAudioData() {
        decoded++;
        return { duration: 600, numberOfChannels: 1, sampleRate: 48000, length: 28_800_000, getChannelData: () => new Float32Array(1) };
      }
      async close() {}
      async resume() {}
      createBufferSource() { return { playbackRate: {}, connect() {}, start() {}, stop() {}, disconnect() {} }; }
    }
    runInNewContext(source, { window, AudioContext, Uint8Array });
    events.get('message')({ source: window, data: 'msgr-voice-port/1', ports: [port] });
    return createVoiceMedia({
      post: (data) => { const copy = structuredClone(data); queueMicrotask(() => port.onmessage({ data: copy })); },
      onMessage: (handle) => { reply = handle; }, onFailure() {}, stop: () => events.get('pagehide')(),
    }, f.clock.timer, ended, failed);
  } });
  try {
    assert.equal((await f.call('voice.recordStart', { chatRef: f.chatRef })).state, 'requesting');
    const host = f.opens[0];
    host.events.ready();
    for (let i = 0; i < voiceMaxFrames; i++) host.events.frame(i, Buffer.from(packet));
    f.clock.advance(voiceLimitMs - 1);
    const before = await f.call('voice.recordStatus', { revision: -1 });
    assert.equal(before.state, 'recording');
    f.clock.advance(1);
    const view = await within((async () => {
      let state = await f.call('voice.recordStatus', { revision: -1 });
      while (state.state === 'sending') state = await f.call('voice.recordStatus', { revision: state.revision });
      return state;
    })(), 'full note publishes', 20000);
    assert.deepEqual([view.state, view.elapsed, view.limit], ['sent', voiceLimitMs, true]);
    await f.a.settled('ten-minute note delivered');
    const [{ doc, plaintext }] = await f.a.peerReceives(f.device);
    assert.equal(doc.attachments[0].duration, 600_000);
    const timing = plaintext.indexOf('stts');
    assert.deepEqual([plaintext.readUInt32BE(timing + 12), plaintext.readUInt32BE(timing + 16)], [28_125, 1024]);
    const [{ messageRef }] = await f.a.transcript('Alice Liddell');
    f.a.store.objects.clear();
    const playback = await f.call('voice.play', { chatRef: f.chatRef, messageRef });
    assert.deepEqual([playback.state, playback.duration, decoded], ['playing', 600_000, 1]);
    assert.equal(f.a.store.calls.filter((c) => c.method === 'GET').length, 0);
  } finally { await f.cleanup(); }
});

test('confirmed unlink retires active recording and playback before DELETE and wipes the store', async () => {
  const f = await setup(), { a } = f, { dir } = a.h.linked.s;
  const deleting = heldBoundary('confirmed unlink DELETE');
  const wrappedKey = join(dir, storeDirName, 'key.wrapped');
  const service = createUnlinkService({
    protect: () => { a.protection.screenLocked(true); f.recorder.protect(); f.voice.protect(); },
    context: a.h.context,
    markUnlink: (deviceId) => recordUnlinkIntent(dir, deviceId),
    deleteDevice: async () => { await deleting.enter(); return 204; },
    wipe: async (pending) => { await a.settled('messages drained before wipe'); a.h.store().close(); await wipeDeviceState(dir, pending); },
  });
  let unlink;
  try {
    await f.begin();
    assert.equal((await f.call('voice.recordStop')).state, 'sent');
    await a.settled('note available for simultaneous playback');
    const [{ messageRef }] = await a.transcript('Alice Liddell');
    assert.equal((await f.call('voice.play', { chatRef: f.chatRef, messageRef })).state, 'playing');
    const host = await f.begin();
    await access(wrappedKey);
    unlink = service.confirmUnlink();
    assert.ok(host.disposed);
    assert.ok(f.sink.hosts[0].stopped);
    assert.equal(f.clock.timers.size, 0);
    await deleting.reached();
    const late = Buffer.from(canary);
    host.events.frame(24, late);
    assert.ok(late.every((byte) => byte === 0));
    assert.equal((await f.call('voice.recordStop')).state, 'protected');
    assert.equal((await a.transcript('Alice Liddell')).length, 1);
    assert.equal(a.store.calls.filter((c) => c.method === 'PUT').length, 1);
    deleting.release();
    assert.equal(await within(unlink, 'confirmed unlink completes the wipe'), 'unlinked');
    await assert.rejects(access(wrappedKey), { code: 'ENOENT' });
  } finally { deleting.release(); await unlink; service.stop(); await f.cleanup(); }
});

test('Cancel during capture clears the timer and rejects late frames without uploading', async () => {
  const f = await setup();
  try {
    const host = await f.begin();
    assert.equal((await f.call('voice.recordCancel')).state, 'idle');
    assert.ok(host.disposed);
    assert.equal(f.clock.timers.size, 0);
    const late = Buffer.from(canary);
    host.events.frame(24, late);
    assert.ok(late.every((byte) => byte === 0));
    assert.equal((await f.call('voice.recordStop')).state, 'idle');
    assert.deepEqual(f.a.routeCalls, []);
    assert.deepEqual(f.a.writes, []);
    assert.deepEqual(await f.a.transcript('Alice Liddell'), []);
  } finally { await f.cleanup(); }
});

for (const fault of ['refuse', 'drop']) test(`recording ${fault} retries sealed bytes, persists duration, and plays its sent row offline`, async () => {
  const f = await setup();
  const { a, call, chatRef } = f;
  try {
    const host = await f.begin();
    a.store.faults.put.push(fault);
    assert.equal((await call('voice.recordStop')).state, 'unsent');
    assert.ok(host.disposed);
    assert.deepEqual(await a.transcript('Alice Liddell'), []);
    assert.equal((await call('voice.recordSend')).state, 'sent');
    assert.equal(f.opens.length, 1);
    await a.settled('recording delivered');
    const put = a.store.calls.filter((c) => c.method === 'PUT');
    assert.equal(put.length, 2);
    assert.notEqual(put[0].path, put[1].path);
    assert.ok(put[0].body.equals(put[1].body));
    assert.ok(!a.egress().includes(Buffer.from(canary)));
    const notes = await a.peerReceives(f.device);
    assert.equal(notes.length, 1);
    const [{ doc, plaintext }] = notes, file = doc.attachments[0];
    assert.deepEqual([file.contentType, file.duration, file.viewOnce], ['audio/mp4', 512, false]);
    assert.equal(plaintext.toString('ascii', 4, 12), 'ftypM4A ');
    assert.ok(plaintext.includes(Buffer.from(canary)));
    assert.ok(!plaintext.includes(Buffer.from('moof')));
    const stts = plaintext.indexOf('stts');
    assert.deepEqual([plaintext.readUInt32BE(stts + 12), plaintext.readUInt32BE(stts + 16)], [24, 1024]);
    const rows = await a.transcript('Alice Liddell');
    assert.equal(rows.length, 1);
    const [row] = rows, ref = row.messageRef;
    assert.deepEqual([row.outgoing, row.kind, row.attachmentState], [true, 'voice', 'sent']);
    const db = a.h.store(), pointer = db.get(attachmentNamespace, attachmentRecordId(ref));
    assert.equal(pointer.files[0].duration, file.duration);
    const id = storedAttachmentId(file.attachmentId), ciphertext = await db.getAttachment(id);
    assert.ok(ciphertext.equals(put[1].body));
    assert.deepEqual(a.writes.map((write) => write.kind), ['blob', 'record']);
    assert.deepEqual(await readdir(a.files), []);
    const { dir, secret } = a.h.linked.s;
    assert.deepEqual(await scanForSecrets(dir, [canary, file.key, file.nonce]), []);
    const reopened = await openDeviceStore(dir, secret.store);
    assert.equal(reopened.ok, true);
    try {
      assert.deepEqual(reopened.store.get(attachmentNamespace, attachmentRecordId(ref)), pointer);
      assert.ok((await reopened.store.getAttachment(id)).equals(ciphertext));
    } finally { reopened.store.close(); }
    a.store.objects.clear();
    assert.equal((await call('voice.play', { chatRef, messageRef: ref })).state, 'playing');
    assert.equal((await call('voice.pause', { messageRef: ref })).state, 'paused');
    assert.equal((await call('voice.setSpeed', { messageRef: ref, rate: 2 })).rate, 2);
    await call('voice.stop');
    ciphertext[0] ^= 1; await db.putAttachment(id, ciphertext);
    assert.equal((await call('voice.play', { chatRef, messageRef: ref })).state, 'decrypt');
    assert.equal(f.sink.hosts.length, 1);
    assert.deepEqual(db.get(attachmentNamespace, attachmentRecordId(ref)), pointer);
    assert.equal(a.store.calls.filter((c) => c.method === 'GET').length, 0);
  } finally { await f.cleanup(); }
});

test('protection while a real attachment upload ticket is pending prevents PUT and history', async () => {
  const f = await setup(), barrier = heldBoundary('recording upload ticket');
  const h = f.a.h, previous = h.hooks.route;
  h.hooks.route = async (method, path, body) => {
    if (method === 'POST' && path === '/v1/attachments/upload-url') await barrier.enter();
    return previous(method, path, body);
  };
  let stopping;
  try {
    await f.begin();
    stopping = f.call('voice.recordStop');
    await barrier.reached();
    f.a.protection.screenLocked(true); f.recorder.protect();
    assert.equal((await f.call('voice.recordStatus', { revision: -1 })).state, 'protected');
    barrier.release();
    await stopping;
    assert.equal(f.a.store.calls.length, 0);
    assert.deepEqual(await f.a.transcript('Alice Liddell'), []);
  } finally { barrier.release(); await stopping; await f.cleanup(); }
});

test('protection aborts the real signed PUT and discards its sealed retry before a late reply', async () => {
  const f = await setup(), barrier = heldBoundary('recording signed PUT'), retired = deferred();
  f.a.store.faults.beforePut = () => barrier.enter();
  f.a.store.faults.retiredPut = retired.resolve;
  let stopping;
  try {
    await f.begin();
    stopping = f.call('voice.recordStop');
    await barrier.reached();
    f.a.protection.screenLocked(true); f.recorder.protect();
    await stopping;
    barrier.release();
    await within(retired.promise, 'late signed PUT is retired');
    assert.equal((await f.call('voice.recordSend')).state, 'protected');
    assert.equal(f.a.store.objects.size, 0);
    assert.deepEqual(await f.a.transcript('Alice Liddell'), []);
    assert.deepEqual(f.a.writes, []);
  } finally { barrier.release(); await stopping; await f.cleanup(); }
});

for (const phase of ['managed ciphertext', 'history publication', 'conversation publication', 'outbox persistence']) {
  test(`protection during ${phase} rolls back a recording before delivery`, async () => {
    const f = await setup(), { a } = f;
    const member = a.h.chats.members().find((m) => m.row.ref === f.chatRef);
    const activity = a.h.chats.activity(member.id);
    let peerDocument;
    a.writeHooks.document = (bytes) => { peerDocument = bytes; };
    const blob = heldBoundary('managed recording ciphertext');
    a.h.faults.observeMailbox = phase === 'outbox persistence';
    if (phase === 'managed ciphertext') a.writeHooks.blob = () => blob.enter();
    const held = phase === 'managed ciphertext' ? { entered: blob.reached(), release: blob.release } :
      a.h.holdPut((_ns, id) => phase === 'history publication' ? id.startsWith('search-history-') :
        id === (phase === 'outbox persistence' ? outboxRecordId : activityRecordId));
    let stopping;
    try {
      await f.begin();
      stopping = f.call('voice.recordStop');
      await within(held.entered, phase);
      assert.equal((await f.call('voice.recordStatus', { revision: -1 })).state, 'sending');
      f.a.protection.screenLocked(true); f.recorder.protect();
      if (phase !== 'managed ciphertext') assert.ok(peerDocument.every((byte) => byte === 0));
      assert.equal((await f.call('voice.recordStatus', { revision: -1 })).state, 'protected');
      f.a.protection.screenLocked(false);
      assert.deepEqual(await a.transcript('Alice Liddell'), [], 'unlock cannot reveal an uncommitted recording');
      const record = a.writes.find((write) => write.kind === 'record');
      if (phase !== 'managed ciphertext') {
        const messageRef = record.id.slice('attachment/'.length);
        await assert.rejects(f.call('voice.play', { chatRef: f.chatRef, messageRef }), /capability refused/);
        assert.equal(f.sink.hosts.length, 0);
      }
      held.release(); await stopping;
      await a.settled('recording publication rolled back');
      assert.deepEqual(await a.peerReceives(f.device), []);
      assert.deepEqual(await a.transcript('Alice Liddell'), []);
      assert.deepEqual(a.h.chats.activity(member.id), activity);
      const db = a.h.store();
      assert.equal(await db.getAttachment(a.writes.find((write) => write.kind === 'blob').id), undefined);
      for (const write of a.writes.filter((write) => write.kind === 'record')) assert.equal(db.get(write.ns, write.id), undefined);
    } finally { held.release(); await stopping; await f.cleanup(); }
  });
}

test('Cancel denies playback and hides the recording while the conversation write is still held', async (t) => {
  const f = await setup(), { a } = f, held = a.h.holdPut((_ns, id) => id === activityRecordId);
  let stopping, document, conversions = 0;
  a.writeHooks.document = (bytes) => {
    document = bytes;
    t.mock.method(bytes, 'toString', function (encoding, ...rest) {
      if (encoding === 'base64') conversions++;
      return Buffer.prototype.toString.call(this, encoding, ...rest);
    });
  };
  try {
    await f.begin();
    stopping = f.call('voice.recordStop');
    await within(held.entered, 'provisional activity write');
    assert.ok(document.some((byte) => byte !== 0));
    assert.equal(conversions, 0, 'no retry string before durable publication');
    const messageRef = a.writes.find((write) => write.kind === 'record').id.slice('attachment/'.length);
    for (const cancel of [false, true]) {
      if (cancel) {
        assert.equal((await f.call('voice.recordCancel')).state, 'idle');
        assert.ok(document.every((byte) => byte === 0), 'the outstanding peer document was erased before releasing the write');
      }
      assert.deepEqual(await a.transcript('Alice Liddell'), []);
      await assert.rejects(f.call('voice.play', { chatRef: f.chatRef, messageRef }), /capability refused/);
      assert.equal(f.sink.hosts.length, 0);
    }
    held.release(); await stopping;
    assert.equal(conversions, 0, 'a late continuation cannot acquire retry ownership');
    assert.deepEqual(await a.peerReceives(f.device), []);
  } finally { held.release(); await stopping; await f.cleanup(); }
});

test('a partially written history segment never grants playback of an uncommitted second note', async () => {
  const f = await setup(), { a } = f;
  let held, stopping;
  try {
    await f.begin();
    assert.equal((await f.call('voice.recordStop')).state, 'sent');
    const [first] = await a.transcript('Alice Liddell');
    held = a.h.holdPut((_ns, id) => id === manifestRecordId);
    await f.begin();
    stopping = f.call('voice.recordStop');
    await within(held.entered, 'second note segment persisted, history manifest pending');
    const ref = a.writes.filter((w) => w.kind === 'record').at(-1).id.slice('attachment/'.length);
    assert.notEqual(ref, first.messageRef);
    for (const lock of [false, true]) {
      if (lock) {
        a.protection.screenLocked(true); f.recorder.protect();
        a.protection.screenLocked(false);
      }
      assert.deepEqual((await a.transcript('Alice Liddell')).map((row) => row.messageRef), [first.messageRef]);
      await assert.rejects(f.call('voice.play', { chatRef: f.chatRef, messageRef: ref }), /capability refused/);
      assert.equal(f.sink.hosts.length, 0);
    }
    held.release(); await stopping;
    await a.settled('second note retired');
    assert.equal((await a.peerReceives(f.device)).length, 1);
  } finally { held?.release(); await stopping; await f.cleanup(); }
});
