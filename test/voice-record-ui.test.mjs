// MSGR-14.13-DESKTOP AC1 (UI side): what the shipped composer (voice-record.js) shows and sends through the shipped preload for
// Record / Stop / Cancel, the microphone picker and a microphone denial, over the whole production chain
// (fixtures/voice-notes/record-chain.mjs). Visibility is the element and its ancestors not hidden; geometry is the retained
// Electron record-ui evidence's (test/probe/voice-record.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { recordChain } from './fixtures/voice-notes/record-chain.mjs';

const showing = (f) => ['voice-record-start', 'voice-record-stop', 'voice-record-send', 'voice-record-cancel', 'voice-record-mics', 'voice-record-time']
  .filter((id) => f.shown(id));
const noteText = (f) => f.$('voice-record-note').textContent;

test('a trusted Record shows Recording with its timer and Stop / Cancel; an untrusted Stop does nothing; Stop sends the note', async () => {
  const f = await recordChain();
  assert.deepEqual(showing(f), ['voice-record-start', 'voice-record-mics'], 'an open direct chat offers Record and the picker');
  f.press();
  await f.until(() => noteText(f) === 'Recording', 'composer shows Recording');
  assert.deepEqual(showing(f), ['voice-record-stop', 'voice-record-cancel', 'voice-record-time']);
  f.clock.advance(65_000);
  await f.until(() => f.$('voice-record-time').textContent === '1:05', 'composer timer reads 1:05');
  f.speak();
  f.dom.dispatch(f.$('voice-record-stop'), 'click', { isTrusted: false });
  assert.equal((await f.recorder.status(-1)).state, 'recording', 'a script-made Stop is ignored');
  f.dom.dispatch(f.$('voice-record-stop'), 'click');
  await f.until(() => (f.$('voice-record-note').textContent === '' && f.transfers.length === 1 && f.shown('voice-record-start')), 'composer back at Record after Sent');
  assert.equal((await f.recorder.status(-1)).state, 'sent');
  assert.deepEqual(showing(f), ['voice-record-start', 'voice-record-mics']);
});

test('a microphone denial is said, leaves only Record, and nothing is captured', async () => {
  const f = await recordChain();
  f.os.microphone = false;
  f.press();
  await f.until(() => noteText(f) === 'Microphone access denied.', 'composer says the denial');
  assert.deepEqual(showing(f), ['voice-record-start', 'voice-record-mics']);
  assert.deepEqual([f.count('track live'), f.transfers.length], [0, 0]);
});

test('the picker chooses the microphone Record then uses, shows it selected, and Cancel returns to Record without sending', async () => {
  const f = await recordChain();
  f.dom.dispatch(f.$('voice-record-mics'), 'click');
  await f.until(() => !f.picker.hidden, 'picker opened');
  assert.deepEqual(f.picker.children.map((o) => o.textContent), ['System default', 'Input A', 'Input B']);
  assert.equal(f.$('voice-record-mics').getAttribute('aria-expanded'), 'true');
  f.picker.value = f.picker.children[2].value;
  f.dom.dispatch(f.picker, 'change');
  await f.happened('answer voice.recordChoose');
  f.dom.dispatch(f.$('voice-record-mics'), 'click');
  await f.until(() => f.picker.hidden, 'picker closed');
  f.dom.dispatch(f.$('voice-record-mics'), 'click');
  await f.happened('answer voice.recordList', 2);
  await f.until(() => !f.picker.hidden, 'picker reopened');
  assert.equal(f.picker.value, f.picker.children[2].value, 'the chosen microphone stays selected');
  f.press();
  await f.until(() => noteText(f) === 'Recording', 'recording from the chosen microphone');
  assert.equal(f.picker.hidden, true, 'starting closes the picker');
  assert.deepEqual(f.details('getUserMedia').at(-1).audio, { deviceId: { exact: 'raw-device-b' } });
  f.dom.dispatch(f.$('voice-record-cancel'), 'click');
  await f.until(() => f.shown('voice-record-start') && noteText(f) === '', 'composer back at Record after Cancel');
  await f.happened('track stopped');
  assert.equal(f.transfers.length, 0, 'Cancel sends nothing');
});
