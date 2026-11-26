import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { playbackFixture, chat, message, entrypoint } from './fixtures/voice-notes/harness.mjs';

test('reviewed voice surface has only opaque refs, rates, revision and bounded playback state', async () => {
  assert.deepEqual(capabilities['voice.play'].request, { chatRef: 'string', messageRef: 'string' });
  assert.deepEqual(capabilities['voice.setSpeed'].request, { messageRef: 'string', rate: 'number' });
  assert.deepEqual(capabilities['voice.status'].request, { revision: 'number' });
  for (const channel of ['voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status']) {
    assert.deepEqual(Object.keys(capabilities[channel].response), ['schemaVersion', 'state', 'messageRef', 'position', 'duration', 'rate', 'revision']);
  }
  const f = playbackFixture();
  try {
    await assert.rejects(dispatchCapability(f.handlers, { senderUrl: 'file:///app/dist/renderer/voice-media.html', entrypoint, channel: 'voice.play', payload: { chatRef: chat, messageRef: message } }), /capability refused/);
    await assert.rejects(dispatchCapability({ 'voice.status': () => ({ schemaVersion: 1, state: 'idle', messageRef: '', position: 0, duration: 0, rate: 1, revision: 0, bytes: 'secret' }) },
      { senderUrl: entrypoint, entrypoint, channel: 'voice.status', payload: { revision: -1 } }), /capability refused/);
    f.flags.live = false; await assert.rejects(f.call('voice.play', { chatRef: chat, messageRef: message }), /capability refused/);
    assert.equal(f.sink.hosts.length, 0);
  } finally { await f.cleanup(); }
});

test('malformed voice refs, speeds and revisions are refused before the handler runs', async () => {
  const cases = [
    ['voice.play', { chatRef: 'file:///private', messageRef: message }],
    ['voice.play', { chatRef: chat, messageRef: 'b'.repeat(33) }],
    ['voice.pause', { messageRef: '' }],
    ...[NaN, Infinity, -Infinity, 0, 1.25, 3].map((rate) => ['voice.setSpeed', { messageRef: message, rate }]),
    ...[-2, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map((revision) => ['voice.status', { revision }]),
  ];
  let calls = 0;
  for (const [channel, payload] of cases) await assert.rejects(dispatchCapability({ [channel]: () => { calls++; } },
    { senderUrl: entrypoint, entrypoint, channel, payload }), /^Error: capability refused$/);
  assert.equal(calls, 0, 'shape-correct but invalid values never reach native work');
});

test('voice replies refuse content-bearing states, invalid refs and non-finite or unbounded numbers', async () => {
  const base = { schemaVersion: 1, state: 'playing', messageRef: message, position: 500, duration: 1000, rate: 1.5, revision: 4 };
  const call = (response) => dispatchCapability({ 'voice.status': () => response },
    { senderUrl: entrypoint, entrypoint, channel: 'voice.status', payload: { revision: -1 } });
  assert.deepEqual(await call(base), base);
  for (const changes of [
    { schemaVersion: 2 }, { state: 'private decoder content' }, { messageRef: 'file:///private' },
    { position: NaN }, { position: -1 }, { position: 1001 }, { position: 1.25 },
    { duration: Infinity }, { duration: 600001 }, { duration: -1 },
    { rate: NaN }, { rate: Infinity }, { rate: 1.25 },
    { revision: -1 }, { revision: 1.25 }, { revision: Number.MAX_SAFE_INTEGER + 1 },
  ]) await assert.rejects(call({ ...base, ...changes }), /^Error: capability refused$/);
});
