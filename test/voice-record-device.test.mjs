// MSGR-14.13-DESKTOP AC1 (device side): the microphone is asked for in context and only for the open direct chat, a dismissal
// or an OS denial leaves recording off, and Start / Stop / Cancel capture from the CHOSEN microphone with no fallback. Runs the
// whole production chain (fixtures/voice-notes/record-chain.mjs); native OS permission and phone playback stay incomplete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chat, group, recordChain } from './fixtures/voice-notes/record-chain.mjs';

test('Record asks in context, only for the open direct chat in the focused window, and a dismissal leaves recording off', async () => {
  const f = await recordChain();
  assert.equal(f.count('prompt'), 0, 'nothing asks for the microphone before Record');
  f.state.answer = 'Cancel';
  f.press();
  const { parent, options } = await f.happened('prompt');
  assert.equal(parent.webContents.mainFrame.url, 'file:///app/dist/renderer/index.html', 'the prompt is parented to the workspace window');
  assert.deepEqual([options.message, options.buttons, options.defaultId, options.cancelId], ['Record a voice message?', ['Cancel', 'Record'], 0, 0]);
  assert.match(options.detail, /selected microphone/);
  await f.happened('answer voice-record:trusted-start');
  assert.equal((await f.recorder.status(-1)).state, 'idle');
  assert.deepEqual([f.count('capture window'), f.count('askForMediaAccess'), f.count('getUserMedia')], [0, 0, 0], 'a dismissal opens no microphone');
  assert.equal(f.shown('voice-record-start'), true); assert.equal(f.shown('voice-record-stop'), false);
  await assert.rejects(f.ipc('voice-record:trusted-start', { chatRef: group }), /capability refused/, 'a group chat is never asked for');
  f.state.focused = false; f.state.answer = 'Record';
  await assert.rejects(f.ipc('voice-record:trusted-start', { chatRef: chat }), /capability refused/, 'an unfocused window is never asked for');
  await assert.rejects(f.ipc('voice.recordStart', { chatRef: chat }), /no handler/, 'the generic channel has no IPC route at all');
  assert.equal(f.count('prompt'), 1);
  assert.equal(f.count('capture window'), 0);
});

test('the OS denying the microphone leaves recording off: no track, no frames, no upload; a later grant is asked again', async () => {
  const f = await recordChain();
  f.os.microphone = false;
  f.press();
  await f.reach('denied');
  assert.equal(f.count('askForMediaAccess') + f.count('getUserMedia'), 1, 'the OS was asked exactly once (macOS askForMediaAccess, else getUserMedia)');
  assert.equal(f.count('track live'), 0);
  await f.happened('capture window destroyed');
  assert.equal((await f.ipc('voice.recordStop', {})).state, 'denied', 'Stop after a denial records nothing');
  assert.equal(f.transfers.length, 0);
  f.os.microphone = true;
  await f.until(() => f.shown('voice-record-start'), 'composer offers Record after the denial');
  f.press();
  await f.happened('prompt', 2);
  await f.reach('recording');
  assert.equal((await f.ipc('voice.recordCancel', {})).state, 'idle');
  await f.happened('track stopped');
  assert.equal(f.transfers.length, 0);
});

test('Start, Stop and Cancel capture from the chosen microphone; an unplugged choice fails without a fallback', async () => {
  const f = await recordChain();
  const list = await f.ipc('voice.recordList', {});
  assert.deepEqual(list.entries.map((e) => e.label), ['Input A', 'Input B']);
  const [a, b] = list.entries.map((e) => e.ref);
  await f.ipc('voice.recordChoose', { ref: b });
  f.press();
  await f.reach('recording');
  assert.deepEqual(f.details('getUserMedia').at(-1), { video: false, audio: { deviceId: { exact: 'raw-device-b' } } });
  f.speak();
  assert.equal((await f.ipc('voice.recordStop', {})).state, 'sent');
  assert.deepEqual(f.details('track stopped'), ['raw-device-b']);
  assert.equal(f.transfers.length, 1);
  assert.equal(f.transfers[0].body.toString('ascii', 4, 12), 'ftypM4A ', 'the shared wire format: an AAC M4A');

  await f.ipc('voice.recordChoose', { ref: a });
  await f.until(() => f.shown('voice-record-start'), 'composer offers Record again');
  f.press();
  await f.reach('recording');
  assert.deepEqual(f.details('getUserMedia').at(-1).audio, { deviceId: { exact: 'raw-device-a' } });
  assert.equal((await f.ipc('voice.recordCancel', {})).state, 'idle');
  await f.happened('track stopped', 2);
  assert.deepEqual(f.details('track stopped'), ['raw-device-b', 'raw-device-a']);
  assert.equal(f.transfers.length, 1, 'Cancel uploads nothing');

  f.os.inputs = f.os.inputs.filter((d) => d.deviceId !== 'raw-device-a');
  await f.until(() => f.shown('voice-record-start'), 'composer offers Record after Cancel');
  f.press();
  await f.reach('device');
  assert.deepEqual(f.details('getUserMedia').at(-1).audio, { deviceId: { exact: 'raw-device-a' } }, 'the unplugged choice is asked for exactly, never another input');
  assert.equal(f.count('track live'), 2);
  assert.equal(f.transfers.length, 1);
});
