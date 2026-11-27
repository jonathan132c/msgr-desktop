// MSGR-14.13-DESKTOP AC3: capture is isolated. The microphone is opened only by a hidden sandboxed capture host in its own
// in-memory partition, whose session grants `media` for audio, from its own entrypoint, while the recorder permits it, and
// nothing else (the default session stays deny-all); it loads only its own page and script, has no account preload or network;
// its private channel re-derives every message and terminates the host on any doubt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mayRequest, mayVoiceRecordRequest, permissionDecision, recordPermission } from '../dist/main/security.js';
import { createRecordMedia, recordDeadlineMs, recordMessage, recordProtocol } from '../dist/main/voice-record-media.js';
import { voiceClock } from './fixtures/voice-notes/harness.mjs';
import { recordFixture } from './fixtures/voice-record/harness.mjs';

const src = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/voice-record.html';

test('the capture session grants ONLY audio `media` to its own entrypoint while permitted; everything else, and the default session, is refused', () => {
  assert.equal(recordPermission('media', entry, ['audio'], entry, true), true);
  assert.equal(recordPermission('media', entry, undefined, entry, true), true, 'a media permission check (no type) while permitted');
  for (const [name, args] of [['not permitted', ['media', entry, ['audio'], entry, false]], ['video', ['media', entry, ['video'], entry, true]],
    ['audio + video', ['media', entry, ['audio', 'video'], entry, true]], ['unknown type', ['media', entry, ['unknown'], entry, true]],
    ['another page', ['media', 'file:///app/dist/renderer/index.html', ['audio'], entry, true]], ['the workspace entry', ['media', 'file:///app/dist/renderer/index.html', ['audio'], 'file:///app/dist/renderer/index.html', true]],
    ...['notifications', 'geolocation', 'clipboard-read', 'display-capture', 'midi', 'openExternal', 'fullscreen'].map((p) => [p, [p, entry, ['audio'], entry, true]])]) {
    assert.equal(recordPermission(...args), false, name);
  }
  assert.equal(permissionDecision(), false, 'the default session keeps refusing every permission');
});

test('the capture host loads exactly its page and script: no other bundled file, no workspace page, no network', () => {
  assert.equal(mayVoiceRecordRequest(entry, entry), true);
  assert.equal(mayVoiceRecordRequest('file:///app/dist/renderer/voice-record.js', entry), true);
  for (const url of ['file:///app/dist/renderer/index.html', 'file:///app/dist/renderer/voice-media.js', 'file:///app/dist/renderer/voice-record.js?x=1',
    `${entry}?x=1`, 'https://example.com/voice-record.js', 'file:///etc/passwd', 'blob:file:///x']) assert.equal(mayVoiceRecordRequest(url, entry), false, url);
  assert.equal(mayVoiceRecordRequest(entry, 'file:///app/dist/renderer/index.html'), false, 'only for the capture entry');
  // The workspace filter would admit the capture page's files (same directory): only the capture session uses the capture rule.
  assert.equal(mayRequest(entry, 'file:///app/dist/renderer/'), true);
});

test('the production host: its own in-memory partition, sandboxed preferences, the capture rules on its session, no account preload', async () => {
  const host = await src('src/main/voice-record-electron.ts'), main = await src('src/main/main.ts');
  assert.match(host, /export const recordPartition = 'msgr-voice-record';/);
  assert.match(host, /session\.fromPartition\(recordPartition, \{ cache: false \}\)/, 'in memory (no persist:), cache-less');
  assert.match(host, /webPreferences: \{ \.\.\.windowPreferences\(\), session: privateSession,/);
  assert.match(host, /preload: fileURLToPath\(new URL\('\.\.\/preload\/voice-record\.cjs'/);
  assert.doesNotMatch(host, /preload\.cjs'|voice-media\.cjs'/, 'never the account preload nor the playback host\'s');
  assert.match(host, /setPermissionRequestHandler\([^]*recordPermission\(/); assert.match(host, /setPermissionCheckHandler\([^]*recordPermission\(/);
  assert.match(host, /setDevicePermissionHandler\(\(\) => false\)/);
  assert.match(host, /onBeforeRequest\(\(details, callback\) => callback\(\{ cancel: !mayVoiceRecordRequest\(details\.url, page\) \}\)\)/);
  assert.match(host, /show: false/); assert.match(host, /setWindowOpenHandler\(\(\) => windowOpenAction\(\)\)/);
  // The default session's handlers are unchanged: deny-all.
  assert.match(main, /session\.defaultSession\.setPermissionRequestHandler\(\(_contents, _permission, callback\) => callback\(permissionDecision\(\)\)\);/);
  assert.match(main, /session\.defaultSession\.setPermissionCheckHandler\(\(\) => permissionDecision\(\)\);/);
  const preload = await src('src/preload/voice-record.cjs'), page = await src('src/renderer/voice-record.html'), script = await src('src/renderer/voice-record.js');
  assert.doesNotMatch(preload, /contextBridge|exposeInMainWorld|ipcRenderer\.(send|sendSync|on|invoke|postMessage)\b/);
  assert.match(page, /content="default-src 'none'; script-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'"/);
  assert.doesNotMatch(script, /fetch\(|XMLHttpRequest|WebSocket|localStorage|indexedDB|console\.|msgr\.invoke|innerHTML/);
  assert.match(script, /audio\.deviceId = \{ exact: deviceId \}/, 'the chosen microphone exactly, never a preference');
  assert.match(script, /new AudioEncoder\(/); assert.match(script, /codec: 'mp4a\.40\.2'/);
  assert.match(script, /^'use strict';\n/); assert.match(script, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/);
});

test('the recorder permits the microphone only while a trusted start is pending or a capture / listing host is live', async () => {
  const r = await recordFixture({ capture: { start: 'hold' } });
  try {
    assert.deepEqual([r.recorder.permits('request'), r.recorder.permits('check')], [false, false], 'idle: nothing');
    const pending = r.call('voice.recordStart', { chatRef: r.chatRef });
    await r.capture.spawned(1);
    assert.deepEqual([r.recorder.permits('request'), r.recorder.permits('check')], [true, true], 'the start in progress');
    r.capture.state.release(); await pending;
    assert.deepEqual([r.recorder.permits('request'), r.recorder.permits('check')], [false, true], 'recording: checks only, no new grant');
    r.protection.screenLocked(true);
    assert.deepEqual([r.recorder.permits('request'), r.recorder.permits('check')], [false, false], 'protected: nothing');
  } finally { await r.cleanup(); }
});

/** A scripted channel: what main posted, and replies delivered as the host would. */
function channel() {
  const c = { posted: [], stopped: 0, message: null, failure: null,
    post: (v) => c.posted.push(v), onMessage: (fn) => { c.message = fn; }, onFailure: (fn) => { c.failure = fn; }, stop: () => { c.stopped++; } };
  return c;
}
const events = () => { const e = { frames: [], losses: 0, failures: 0 }; return Object.assign(e, { frame: (b) => e.frames.push(Buffer.from(b)), lost: () => { e.losses++; }, failed: () => { e.failures++; } }); };

test('the private channel: strict replies; a malformed, unsolicited or late message, or a deadline, terminates the host', async () => {
  const base = { v: recordProtocol, id: 1, generation: 1, state: 'recording', sampleRate: 48000 };
  assert.ok(recordMessage(base)); assert.equal(recordMessage({ ...base, extra: 1 }), null); assert.equal(recordMessage({ ...base, sampleRate: 96000 }), null);
  assert.equal(recordMessage({ v: recordProtocol, id: 1, generation: 1, state: 'frame', bytes: new Uint8Array(4) }), null, 'a frame is an event (id 0)');
  assert.equal(recordMessage({ v: recordProtocol, id: 0, generation: 1, state: 'frame', bytes: new Uint8Array(8193) }), null);
  assert.equal(recordMessage({ v: recordProtocol, id: 2, generation: 1, state: 'listed', devices: [{ deviceId: 'a', label: 'x\u0007' }] }), null);
  for (const fault of ['malformed', 'unsolicited', 'wrong generation', 'deadline']) {
    const c = channel(), e = events(), clock = voiceClock(), host = createRecordMedia(c, clock.timer, e);
    const started = host.start('');
    const posted = c.posted[0];
    assert.deepEqual(Object.keys(posted).sort(), ['command', 'deviceId', 'generation', 'id', 'v']);
    if (fault === 'malformed') c.message({ ...posted, state: 'recording', sampleRate: 'x' });
    else if (fault === 'unsolicited') c.message({ v: recordProtocol, id: 9, generation: posted.generation, state: 'recording', sampleRate: 48000 });
    else if (fault === 'wrong generation') c.message({ v: recordProtocol, id: posted.id, generation: posted.generation + 1, state: 'recording', sampleRate: 48000 });
    else clock.advance(recordDeadlineMs);
    await assert.rejects(started, /^Error: record failed$/, fault);
    assert.deepEqual([c.stopped, e.failures], [1, 1], fault);
    c.message({ v: recordProtocol, id: 0, generation: posted.generation, state: 'frame', bytes: new Uint8Array(4) });
    assert.equal(e.frames.length, 0, `${fault}: nothing after termination`);
  }
});

test('frames flow only while recording or stopping; the host losing the microphone is `lost`, terminating it', async () => {
  const c = channel(), e = events(), clock = voiceClock(), host = createRecordMedia(c, clock.timer, e);
  const started = host.start('mic-usb'); const g = c.posted[0].generation;
  assert.equal(c.posted[0].deviceId, 'mic-usb');
  c.message({ v: recordProtocol, id: 1, generation: g, state: 'recording', sampleRate: 48000 });
  assert.deepEqual(await started, { state: 'recording', sampleRate: 48000 });
  c.message({ v: recordProtocol, id: 0, generation: g, state: 'frame', bytes: Uint8Array.from([1, 2, 3]) });
  const stopping = host.stop();
  c.message({ v: recordProtocol, id: 0, generation: g, state: 'frame', bytes: Uint8Array.from([4]) });
  c.message({ v: recordProtocol, id: 2, generation: g, state: 'stopped', config: Uint8Array.from([0x11, 0x90]), sampleRate: 48000, channels: 1 });
  assert.deepEqual((await stopping).channels, 1);
  assert.equal(e.frames.length, 2);
  c.message({ v: recordProtocol, id: 0, generation: g, state: 'lost' });
  assert.deepEqual([e.losses, c.stopped], [1, 1]);
});
