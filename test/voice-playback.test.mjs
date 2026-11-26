import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackFixture, chat, message, other, deferred } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

test('production dispatcher/controller: play, pause, resume and all rates use the output acknowledgements and media clock', async () => {
  const f = playbackFixture();
  try {
    assert.equal((await f.call('voice.play', { chatRef: chat, messageRef: message })).state, 'playing');
    await f.sink.started;
    assert.ok(f.opened.every((b) => b.every((n) => n === 0)), 'handoff plaintext was zeroed after load');
    f.clock.advance(1000);
    assert.equal((await f.status()).position, 1000);
    assert.equal((await f.call('voice.setSpeed', { messageRef: message, rate: 1.5 })).rate, 1.5);
    f.clock.advance(1000);
    assert.equal((await f.call('voice.pause', { messageRef: message })).position, 2500);
    f.clock.advance(1000);
    assert.equal((await f.status()).position, 2500, 'pause stops the output clock');
    assert.equal((await f.call('voice.play', { chatRef: chat, messageRef: message })).rate, 1.5);
    await f.call('voice.setSpeed', { messageRef: message, rate: 2 });
    f.clock.advance(1000);
    assert.equal((await f.call('voice.setSpeed', { messageRef: message, rate: 1 })).position, 4500);
    assert.deepEqual(f.sink.events, ['load', 'play', 'rate:1.5', 'pause', 'play', 'rate:2', 'rate:1']);
  } finally { await f.cleanup(); }
});
test('a burst of history writes re-derives the playing target once per turn, and a removed note still stops before the writer resumes', async () => {
  let targets = 0, live = true;
  const f = playbackFixture({ target: (c, m) => { targets++; return live && c === chat && m === message ? { expiresAt: null } : null; } });
  try {
    await f.voice.play(chat, message); await f.sink.started;
    targets = 0;
    for (let i = 0; i < 50; i++) f.voice.revalidateSoon();
    assert.equal(targets, 0, 'the write path itself does no history read');
    await null;
    assert.equal(targets, 1, 'fifty writes in one turn cost one re-derivation');
    live = false; f.voice.revalidateSoon();
    const writer = Promise.resolve().then(() => f.sink.hosts[0].stopped);
    assert.equal(await writer, true, 'output is disposed before the writer\'s continuation runs');
    targets = 0; f.voice.revalidateSoon(); await null;
    assert.equal(targets, 0, 'nothing playing: no re-derivation at all');
  } finally { await f.cleanup(); }
});
test('another received note replaces the first; natural completion is an output signal, independent of explicit stop', async () => {
  const f = playbackFixture();
  try {
    await f.voice.play(chat, message); await f.voice.play(chat, other);
    assert.equal(f.sink.hosts[0].stopped, true);
    const state = await f.status(), changed = f.voice.status(state.revision);
    f.sink.hosts[1].ended();
    assert.deepEqual([(await changed).state, (await f.status()).messageRef], ['idle', '']);
    assert.equal(f.sink.hosts[1].stopped, true);
  } finally { await f.cleanup(); }
});
test('unsupported and non-finite rates, malformed refs, foreign chats, and off-schema requests are refused', async () => {
  const f = playbackFixture();
  try {
    await f.voice.play(chat, message);
    for (const rate of [0, 1.25, 3, NaN, Infinity]) await assert.rejects(f.call('voice.setSpeed', { messageRef: message, rate }), /capability refused/);
    for (const payload of [{ chatRef: 'file:///secret', messageRef: message }, { chatRef: other, messageRef: message }, { chatRef: chat, messageRef: message, bytes: 'secret' }]) {
      await assert.rejects(f.call('voice.play', payload), /capability refused/);
    }
  } finally { await f.cleanup(); }
});

test('concurrent status consumers receive the reset and playback transitions without displacing each other', async () => {
  const entered = deferred(), opened = deferred();
  const f = playbackFixture({ open: async () => { entered.resolve(); return opened.promise; } }); let playing;
  try {
    const before = await f.status();
    const first = f.call('voice.status', { revision: before.revision });
    const second = f.call('voice.status', { revision: before.revision });
    playing = f.call('voice.play', { chatRef: chat, messageRef: message });
    await within(entered.promise, 'concurrent status voice fetch entered');
    const updates = await within(Promise.all([first, second]), 'concurrent status state-change broadcast');
    for (const update of updates) {
      assert.ok(update.revision > before.revision, 'a competing status call cannot return the unchanged revision');
      assert.equal(update.state, 'idle'); assert.equal(update.messageRef, '', 'play publishes its stop reset first');
    }
    assert.deepEqual(updates[0], updates[1], 'the change is broadcast to both capability callers');
    assert.equal(f.clock.timers.size, 0, 'the shared wait timer is cancelled on the change');

    const loading = await f.status();
    assert.equal(loading.state, 'loading'); assert.equal(loading.messageRef, message);
    assert.ok(loading.revision > updates[0].revision, 'loading follows the reset while the fetch is held');
    const nextFirst = f.call('voice.status', { revision: loading.revision });
    const nextSecond = f.call('voice.status', { revision: loading.revision });
    opened.resolve({ state: 'ready', bytes: Buffer.from('controlled-output-edge') });
    const started = await within(Promise.all([nextFirst, nextSecond, playing]), 'concurrent status playback broadcast');
    for (const update of started) {
      assert.equal(update.state, 'playing'); assert.equal(update.messageRef, message);
      assert.ok(update.revision > loading.revision);
    }
    assert.deepEqual(started[0], started[1], 'both consumers can wait again after the reset');
    assert.equal(f.clock.timers.size, 0, 'the next state change cancels the shared wait timer');
  } finally { f.voice.stop(); opened.resolve({ state: 'none' }); await Promise.allSettled([playing]); await f.cleanup(); }
});

test('concurrent status consumers share one deadline and can wait again after it expires', async () => {
  const f = playbackFixture();
  try {
    await f.call('voice.play', { chatRef: chat, messageRef: message });
    for (let round = 1; round <= 2; round++) {
      const before = await f.status();
      const first = f.call('voice.status', { revision: before.revision });
      const second = f.call('voice.status', { revision: before.revision });
      assert.equal(f.clock.timers.size, 1, 'concurrent waits arm only one production deadline');
      f.clock.advance(1000);
      const updates = await within(Promise.all([first, second]), `concurrent status deadline ${round}`);
      for (const update of updates) {
        assert.equal(update.revision, before.revision, 'position polling does not invent a state revision');
        assert.equal(update.position, round * 1000, 'both consumers wait for the deadline before sampling position');
      }
      assert.equal(f.clock.timers.size, 0, 'the completed deadline leaves no timer');
    }
  } finally { await f.cleanup(); }
});

test('lock immediately settles all concurrent status consumers with the protected reset', async () => {
  const f = playbackFixture();
  try {
    await f.call('voice.play', { chatRef: chat, messageRef: message });
    const before = await f.status();
    const first = f.call('voice.status', { revision: before.revision });
    const second = f.call('voice.status', { revision: before.revision });
    f.protection.screenLocked(true);
    const updates = await within(Promise.all([first, second]), 'concurrent status protection broadcast');
    for (const update of updates) {
      assert.deepEqual([update.state, update.messageRef, update.position, update.duration, update.rate], ['protected', '', 0, 0, 1]);
      assert.ok(update.revision > before.revision);
    }
    assert.equal(f.sink.hosts[0].stopped, true); assert.equal(f.clock.timers.size, 0);
  } finally { await f.cleanup(); }
});
