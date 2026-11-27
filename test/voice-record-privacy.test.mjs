// MSGR-14.13-DESKTOP AC3 "No secrets, names, attachments or message content are logged": every recording path (success,
// denial, a lost microphone, a failed upload and its retry, cancel, protection) runs through the production recorder with
// every console method spied, and its failures cross the boundary as payload-free words only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { recordFixture } from './fixtures/voice-record/harness.mjs';

const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
function spyConsole() {
  const lines = [], saved = methods.map((m) => [m, console[m]]);
  for (const m of methods) console[m] = (...args) => { lines.push([m, args]); };
  return { lines, restore: () => { for (const [m, fn] of saved) console[m] = fn; } };
}

test('no recording path writes anything to the console, and refusals carry no payload', async () => {
  const spy = spyConsole();
  const r = await recordFixture();
  try {
    await r.call('voice.recordList');
    await r.record(20);
    r.a.store.faults.put.push('refuse');
    await r.record(10); await r.call('voice.recordSend'); await r.a.settled('retry');
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(5); r.capture.last().lose();
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(5); await r.call('voice.recordCancel');
    await r.call('voice.recordStart', { chatRef: r.chatRef }); r.capture.last().emit(5); r.protection.screenLocked(true);
    r.access.answer = false; r.protection.screenLocked(false);
    assert.equal((await r.call('voice.recordStart', { chatRef: r.chatRef })).state, 'denied');
    for (const [channel, payload] of [['voice.recordStart', { chatRef: 'secret-chat' }], ['voice.recordChoose', { ref: 'mic-usb' }], ['voice.recordDevice', { index: 99 }]]) {
      const error = await r.call(channel, payload).then(() => null, (e) => e);
      assert.equal(error?.message, 'capability refused', channel); assert.equal(Object.keys(error).length, 0, 'no extra fields');
    }
    await assert.rejects(r.recorder.start('not-a-ref'), /^Error: record refused$/);
  } finally { await r.cleanup(); spy.restore(); }
  assert.deepEqual(spy.lines, [], 'nothing logged');
});

test('the recorder, its channel, host and capture script hold no logging call at all', async () => {
  for (const path of ['src/main/voice-record.ts', 'src/main/voice-record-media.ts', 'src/main/voice-record-electron.ts', 'src/main/voice-record-boundary.ts',
    'src/main/voice-mux.ts', 'src/renderer/voice-record.js', 'src/renderer/voice-record-ui.js', 'src/preload/voice-record.cjs']) {
    const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /console\.|\.log\(|recordCrash|withDiagnostics|process\.std(out|err)/, path);
  }
});
