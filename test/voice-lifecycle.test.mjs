import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { bindScreenLock } from '../dist/main/media-protection.js';
import { createUnlinkService } from '../dist/main/unlink.js';
import { createIdleExpiry, idleUseFormat } from '../dist/main/idle-expiry.js';
import { within } from './fixtures/unlink/harness.mjs';
import { playbackFixture, receivedVoiceFixture, chat, message, other, deferred } from './fixtures/voice-notes/harness.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';

for (const paused of [false, true]) test(`lock alone immediately stops ${paused ? 'paused' : 'active'} output and clears state; unlock never resumes`, async () => {
  const f = playbackFixture(), monitor = new EventEmitter(); monitor.getSystemIdleState = () => 'active';
  bindScreenLock(monitor, f.protection);
  try {
    await f.voice.play(chat, message); if (paused) await f.voice.pause(message);
    const before = await f.status(), changed = f.voice.status(before.revision);
    monitor.emit('lock-screen');
    assert.equal(f.sink.hosts[0].stopped, true, 'stop requested before lock signal returns');
    const reset = await changed;
    assert.deepEqual([reset.state, reset.messageRef, reset.position, reset.duration, reset.rate], ['protected', '', 0, 0, 1]);
    monitor.emit('unlock-screen'); assert.equal((await f.status()).state, 'protected');
    assert.equal(f.sink.hosts.length, 1);
  } finally { await f.cleanup(); }
});
for (const scenario of ['fetch', 'decode']) test(`late ${scenario} result cannot play after lock and unlock`, async () => {
  const held = deferred(), entered = deferred();
  const f = playbackFixture(scenario === 'fetch' ? { open: async () => { entered.resolve(); return held.promise; } }
    : { output: (ended, failed) => { const host = f.sink.spawn(ended, failed); host.load = () => { entered.resolve(); return held.promise; }; return host; } });
  try {
    const playing = f.voice.play(chat, message); await within(entered.promise, `${scenario} entered`); f.protection.screenLocked(true); f.protection.screenLocked(false);
    const bytes = Buffer.from('late-protected-bytes');
    if (scenario === 'fetch') held.resolve({ state: 'ready', bytes }); else { assert.equal(f.sink.hosts[0].stopped, true); held.resolve({ duration: 10000 }); }
    await playing;
    if (scenario === 'fetch') assert.ok(bytes.every((n) => n === 0));
    assert.equal(f.sink.events.includes('play'), false); assert.equal((await f.status()).messageRef, '');
  } finally { held.resolve(scenario === 'fetch' ? { state: 'none' } : { duration: 10000 }); await f.cleanup(); }
});
for (const action of ['start', 'resume', 'pause', 'speed']) for (const refuses of [false, true]) {
  test(`late ${action} ${refuses ? 'refusal' : 'acknowledgement'} cannot restore output after lock and fresh playback`, async () => {
    const held = deferred(), entered = deferred(); let hold = action === 'start';
    const f = playbackFixture({ output: (ended, failed) => {
      const host = f.sink.spawn(ended, failed);
      for (const method of ['play', 'pause', 'speed']) {
        const invoke = host[method].bind(host);
        host[method] = async (...args) => {
          const result = await invoke(...args);
          if (hold && host === f.sink.hosts[0]) { entered.resolve(); return held.promise; }
          return result;
        };
      }
      return host;
    } });
    let pending;
    try {
      if (action !== 'start') {
        await f.voice.play(chat, message);
        if (action === 'resume') await f.voice.pause(message);
        hold = true;
      }
      pending = action === 'pause' ? f.voice.pause(message) : action === 'speed' ? f.voice.setSpeed(message, 2) : f.voice.play(chat, message);
      await within(entered.promise, `${action} output acknowledgement held`);
      f.protection.screenLocked(true);
      assert.equal(f.sink.hosts[0].stopped, true, 'output is stopped before the lock handler returns');
      f.protection.screenLocked(false); await f.voice.play(chat, other);
      if (refuses) held.reject(new Error('controlled late output refusal')); else held.resolve({ position: 1234 });
      await pending;
      f.sink.hosts[0].ended(); f.sink.hosts[0].failed();
      const current = await f.status();
      assert.deepEqual([current.state, current.messageRef, current.position, current.rate], ['playing', other, 0, 1]);
      assert.equal(f.sink.hosts[1].stopped, false, 'old callbacks cannot dispose the new generation');
    } finally { held.resolve({ position: 0 }); await pending; await f.cleanup(); }
  });
}
test('confirmed unlink stops before a held marker/DELETE', async () => {
  const f = playbackFixture(), marker = deferred(), entered = deferred(), deleted = deferred();
  const service = createUnlinkService({ protect: () => { f.flags.linked = false; f.voice.protect(); },
    context: () => ({ state: 'ready-for-initial-sync', deviceId: 2, deviceAuth: () => ({ username: 'fixture', password: 'fixture' }) }),
    markUnlink: () => { entered.resolve(); return marker.promise; }, deleteDevice: () => deleted.promise,
    wipe: async () => undefined, watch: () => { throw new Error('unused'); }, probe: async () => 'linked', delay: async () => undefined });
  try {
    await f.voice.play(chat, message); const unlink = service.confirmUnlink(); await within(entered.promise, 'unlink marker entered');
    assert.equal(f.sink.hosts[0].stopped, true); assert.equal((await f.status()).messageRef, '');
    marker.resolve(); deleted.resolve(503); assert.equal(await unlink, 'unlinked');
  } finally { marker.resolve(); deleted.resolve(503); service.stop(); await service.settled(); await f.cleanup(); }
});
test('production idle check expires playback through the shared unlink entry', async () => {
  const f = playbackFixture(), t0 = 1800000000000;
  const service = createUnlinkService({ context: () => ({ state: 'unlinked' }), protect: () => { f.flags.linked = false; f.voice.protect(); }, wipe: async () => undefined });
  const idle = createIdleExpiry({ linked: () => f.flags.linked, read: () => ({ format: idleUseFormat, lastUseAt: t0, highWater: t0 }), write: async () => undefined,
    now: () => t0 + f.clock.now(), monotonic: f.clock.now, expire: () => service.expireIdle() });
  try {
    await f.voice.play(chat, message); f.clock.advance(45 * 86400000); await idle.check();
    assert.equal(f.sink.hosts[0].stopped, true); assert.equal((await f.status()).messageRef, '');
  } finally { service.stop(); await f.cleanup(); }
});
test('remote revocation stops playback through the production watcher and wipe entry', async () => {
  const f = playbackFixture(), ended = deferred(), wiped = deferred();
  const service = createUnlinkService({ context: () => ({ state: 'ready-for-initial-sync', deviceAuth: () => ({ username: 'fixture', password: 'fixture' }) }),
    protect: () => { f.flags.linked = false; f.voice.protect(); }, watch: () => ({ ended: ended.promise, close() {} }), wipe: async () => { wiped.resolve(); } });
  try {
    await f.voice.play(chat, message); service.start(); ended.resolve({ kind: 'revoked', code: 4403, opened: true, openMs: 1 });
    await within(wiped.promise, 'remote revocation wipe entered'); assert.equal(f.sink.hosts[0].stopped, true);
  } finally { service.stop(); await service.settled(); await f.cleanup(); }
});
test('late open after unlink and relink cannot replace a fresh authorized note', async () => {
  const held = deferred(), entered = deferred(); let opens = 0;
  const f = playbackFixture({ open: async () => { if (++opens === 1) { entered.resolve(); return held.promise; } return { state: 'ready', bytes: Buffer.from('fresh') }; } });
  const old = f.voice.play(chat, message), bytes = Buffer.from('old protected bytes');
  try {
    await within(entered.promise, 'old open entered'); f.flags.linked = false; f.voice.protect(); f.flags.linked = true;
    await f.voice.play(chat, other); held.resolve({ state: 'ready', bytes }); await old;
    assert.equal((await f.status()).messageRef, other); assert.equal(f.sink.hosts.length, 1); assert.ok(bytes.every((n) => n === 0));
  } finally { held.resolve({ state: 'ready', bytes }); await f.cleanup(); }
});
test('expiry timer, live message deletion and explicit stop independently dispose output', async () => {
  for (const cause of ['expiry', 'delete', 'stop']) {
    const f = playbackFixture();
    try {
      f.flags.expiresAt = 500; await f.voice.play(chat, message);
      if (cause === 'expiry') f.clock.advance(500);
      else if (cause === 'delete') { f.flags.live = false; f.voice.revalidate(); }
      else f.voice.stop();
      assert.equal(f.sink.hosts[0].stopped, true, cause); assert.equal((await f.status()).messageRef, '', cause);
    } finally { await f.cleanup(); }
  }
});
for (const paused of [false, true]) test(`four-week expiry keeps ${paused ? 'paused' : 'active'} playback valid across Node's timer limit`, async () => {
  const delays = [], limit = 2_147_483_647, lifetime = 28 * 86400000;
  const f = playbackFixture({ timer: (fn, ms) => {
    delays.push(ms);
    // Apply Node's real overflow rule at the timer port; no multi-week wall-clock wait is needed.
    return f.clock.timer(fn, ms > limit || ms < 1 ? 1 : Math.trunc(ms));
  } });
  const clock = f.clock;
  try {
    f.flags.expiresAt = lifetime;
    await f.voice.play(chat, message); if (paused) await f.voice.pause(message);
    assert.deepEqual(delays, [limit]);
    clock.advance(1);
    assert.equal((await f.status()).state, paused ? 'paused' : 'playing', 'no immediate overflow cancellation');
    clock.advance(limit - 1);
    assert.equal(f.sink.hosts[0].stopped, false, 'first bounded wake is before the deadline');
    assert.deepEqual(delays, [limit, lifetime - limit]);
    clock.advance(lifetime - limit - 1);
    assert.equal((await f.status()).messageRef, message, 'still valid immediately before expiry');
    const before = await f.status(), expired = f.voice.status(before.revision);
    clock.advance(1);
    assert.equal((await expired).messageRef, '');
    assert.equal(f.sink.hosts[0].stopped, true);
    assert.equal(clock.timers.size, 0, 'expiry and revision wait timers are disposed');
  } finally { await f.cleanup(); }
});
test('expiry rechecks the wall deadline after an early wake caused by a backward clock change', async () => {
  let wall = 0;
  const f = playbackFixture({ wallNow: () => wall });
  try {
    f.flags.expiresAt = 500; await f.voice.play(chat, message);
    wall = 100; f.clock.advance(500);
    assert.equal(f.sink.hosts[0].stopped, false, 'a timer wake alone is not expiry');
    wall = 499; f.clock.advance(399);
    assert.equal((await f.status()).messageRef, message);
    wall = 500; f.clock.advance(1);
    assert.equal(f.sink.hosts[0].stopped, true); assert.equal((await f.status()).messageRef, '');
  } finally { await f.cleanup(); }
});
// The unlink / account-sync / search ports are optional (other harnesses omit them), so the production composition is the
// only place the lifecycle signal can silently go missing. Pin that main.ts actually delivers every one of them.
test('main.ts wires recording and playback invalidation into the production composition', () => {
  const main = readFileSync(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const suspend = 'voiceSuspended = true; protectVoice();';
  assert.match(main, /export const protection = voiceProtection\(createMediaProtection\(/, 'lock / hide drive the ONE policy through the voice wrapper');
  assert.match(main, /\{ protect: protectVoice \}\)/, 'the wrapper protects both production controllers');
  assert.match(main, /function protectVoice\(\): void \{ confirmVoiceRecord\.invalidate\(\); voiceRecorder\.protect\(\); voice\.protect\(\); callDevices\.protect\(\); storyVideo\.protect\(\); viewOnce\.protect\(\); \}/); // MSGR-15.14-DESKTOP: and the call devices' hosts; MSGR-23.25-DESKTOP: and the story video host; MSGR-14.14-DESKTOP: and the view-once viewer
  // MSGR-15.9-DESKTOP: the same entry ends a live call (call.unlinked(): its media host destroyed synchronously) right after it.
  assert.ok(main.includes(`renewingPorts({ context: () => link.context(), protect: () => { ${suspend} call.unlinked(); }`), 'unlink / revocation / idle expiry entry protects first');
  assert.ok(main.includes(`stopLink: () => { ${suspend}`), 'the wipe sequence suspends playback before the link stops');
  assert.ok(main.includes(`app.on('before-quit', () => { ${suspend}`), 'quit stops output');
  assert.equal(main.split('changed: revalidateVoice').length - 1, 2, 'snapshot and account-state changes revalidate the active note directly');
  // History writes are the hot path (every receive, receipt, edit and import batch): coalesced per microtask turn.
  // MSGR-11.291-DESKTOP: the same `changed` also closes a deleted message's notification (notes.historyChanged()).
  assert.equal(main.split('changed: () => { voice.revalidateSoon(); notes.historyChanged(); }').length - 1, 1, 'history changes revalidate the active note');
  assert.ok(main.includes('...voiceBoundary(() => voice, screenshots.lockedRef)'), 'the voice capabilities are registered');
  assert.ok(main.includes('...voiceRecordBoundary(voiceRecorder)'));
  // MSGR-16.2-DESKTOP: the table is the app lock's gate over `handlers` (the ONE enforcement point: every route, the trusted recording route included, reaches dispatchCapability over it).
  assert.ok(main.includes('bindWorkspaceCapabilities(appLock.gate(handlers), { ipc: ipcMain, dialog, window: () => mainWindow, entrypoint, consent: confirmVoiceRecord,'),
    'the production window serves recording through the same native-confirmation handler as the Electron probe');
  assert.ok(main.includes('target: (chatRef, messageRef) => findVoiceTarget(chats, search, attachments, chatBlock, chatRef, messageRef)'), 'tests and production use the same live target authorization, including the converged block policy');
  assert.ok(main.includes('allowed: () => !voiceSuspended && protection.revealAllowed()'), 'playback is gated by the shared protection policy');
});
test('lock cancels a rescheduled four-week expiry and its late callback cannot stop a fresh note', async () => {
  const f = playbackFixture(), limit = 2_147_483_647;
  try {
    f.flags.expiresAt = 28 * 86400000; await f.voice.play(chat, message);
    f.clock.advance(limit);
    assert.equal(f.clock.timers.size, 1);
    const late = [...f.clock.timers][0].fn;
    f.protection.screenLocked(true);
    assert.equal(f.clock.timers.size, 0, 'the rearmed timer is cancelled synchronously');
    f.protection.screenLocked(false); f.flags.expiresAt = null;
    await f.voice.play(chat, other); late();
    assert.equal((await f.status()).messageRef, other); assert.equal(f.sink.hosts[1].stopped, false);
  } finally { await f.cleanup(); }
});

for (const cause of ['pending', 'blocked']) for (const paused of [false, true]) {
  test(`a phone snapshot making the chat ${cause} cancels ${paused ? 'paused' : 'playing'} output before held progress writes, without a status poll`, async () => {
    const f = await receivedVoiceFixture(), changed = deferred(); let delivered, progress;
    const h = f.a.h;
    try {
      const { row, chatRef } = await f.receive();
      await f.call('voice.play', { chatRef, messageRef: row.messageRef });
      if (paused) await f.call('voice.pause', { messageRef: row.messageRef });
      const host = f.sink.hosts[0], snapshot = JSON.parse(vector.snapshot);
      const conversation = snapshot.conversations.find((c) => c.id === 'conv-alice');
      if (cause === 'pending') conversation.requestState = 'pending'; else conversation.blocked = true;
      const revalidate = h.hooks.protectedChanged;
      // Observe the production snapshot-change callback, then hold the very next store operation. Cancellation must
      // already have happened while the coordinator is still waiting to persist progress; no voice.status can cause it.
      h.hooks.protectedChanged = () => {
        revalidate();
        progress ??= h.holdPut(); changed.resolve();
      };
      const frames = await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)), { timestamp: vector.timestamp + 2 }));
      delivered = h.deliver(frames);
      await within(changed.promise, `${cause} snapshot applied and playback revalidated`);
      await within(progress.entered, `${cause} snapshot progress write held`);
      assert.equal(host.stopped, true, 'output is disposed before later receive bookkeeping can complete');
      assert.ok(host.bytes.every((b) => b === 0), 'the handoff holds no plaintext');
      assert.equal(f.clock.timers.size, 0, 'no status consumer or playback deadline drove cancellation');
      if (cause === 'pending') assert.ok(h.chats.pending().some((r) => r.ref === chatRef));
      else assert.equal(h.store().get(syncNamespace, linkedStateRecordId).conversations.find((c) => c.id === 'conv-alice').blocked, true);
      assert.deepEqual([(await f.voice.status(-1)).state, (await f.voice.status(-1)).messageRef], ['idle', '']);
      progress.release(); await delivered;
      await assert.rejects(f.call('voice.play', { chatRef, messageRef: row.messageRef }), /capability refused/);
      assert.equal(f.sink.hosts.length, 1, 'the changed snapshot cannot restart output');
    } finally {
      progress?.release(); await delivered; await f.cleanup();
    }
  });
}

test('a snapshot store refusal leaves still-authorized playback intact', async () => {
  const f = await receivedVoiceFixture(), h = f.a.h, refused = deferred();
  try {
    const { row, chatRef } = await f.receive();
    await f.call('voice.play', { chatRef, messageRef: row.messageRef });
    const snapshot = JSON.parse(vector.snapshot);
    snapshot.conversations.find((c) => c.id === 'conv-alice').requestState = 'pending';
    h.faults.put = (ns, id) => {
      if (ns !== syncNamespace || id !== linkedStateRecordId) return false;
      refused.resolve(); return true;
    };
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)), { timestamp: vector.timestamp + 2 })));
    await within(refused.promise, 'snapshot persistence refused');
    assert.equal(f.sink.hosts[0].stopped, false, 'a failed write did not revoke the chat');
    assert.equal((await f.voice.status(-1)).state, 'playing');
    assert.ok(h.chats.rows().some((r) => r.ref === chatRef));
  } finally { h.faults.put = null; await f.cleanup(); }
});
