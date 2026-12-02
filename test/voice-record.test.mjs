import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { createCaptureProtocol, recordingProtocol } from '../dist/main/voice-record-media.js';
import { createElectronRecording } from '../dist/main/voice-record-host.js';
import { createVoiceRecorder } from '../dist/main/voice-record.js';
import { bindWorkspaceCapabilities, canRecordVoice, createVoiceRecordConsent, voiceRecordBoundary } from '../dist/main/voice-record-boundary.js';
import { dispatchCapability, validateCapabilityRequest, voiceRecordPermission, mayRecordMediaRequest } from '../dist/main/security.js';
import { voiceProtection } from '../dist/main/voice-lifecycle.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { within } from './fixtures/unlink/harness.mjs';
import { createDom } from './fixtures/settings/dom.mjs';
import { chat, entrypoint, deferred, voiceClock } from './fixtures/voice-notes/harness.mjs';

test('the shipped composer exposes a Record control', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="voice-record-start"'));
});

test('the shipped IPC handler waits for native Record and refuses native Cancel', async () => {
  const f = fixture(), handlers = new Map(), prompts = [];
  const senderFrame = { url: entrypoint }, sender = { mainFrame: senderFrame };
  const win = { isFocused: () => true, isDestroyed: () => false, webContents: sender };
  const shown = deferred(), accepted = deferred();
  bindWorkspaceCapabilities(voiceRecordBoundary(f.recorder), { entrypoint, window: () => win,
    eligible: (ref) => ref === chat, consent: createVoiceRecordConsent(),
    ipc: { handle: (route, handle) => handlers.set(route, handle), removeHandler: (route) => handlers.delete(route) },
    dialog: { showMessageBox(parent, options) {
      assert.equal(parent, win);
      prompts.push(options);
      if (prompts.length === 1) return Promise.resolve({ response: options.cancelId });
      shown.resolve();
      return accepted.promise;
    } } });
  const start = () => handlers.get('voice-record:trusted-start')({ sender, senderFrame }, { chatRef: chat });
  assert.equal(handlers.has('voice.recordStart'), false);
  await assert.rejects(start(), /capability refused/);
  assert.equal(f.opens.length, 0);
  const starting = start();
  await within(shown.promise, 'second native confirmation opened');
  assert.equal(f.opens.length, 0);
  accepted.resolve({ response: prompts[1].buttons.indexOf('Record') });
  assert.equal((await within(starting, 'native Record released the IPC handler')).state, 'requesting');
  assert.equal(f.opens.length, 1);
  await f.call('Cancel');
});

test('microphone capture requires native confirmation from the still-current window', async () => {
  const confirm = createVoiceRecordConsent();
  const answer = deferred();
  let current = true;
  let prompts = 0;
  const prompt = () => { prompts++; return answer.promise; };
  const pending = confirm.ask(() => current, prompt);
  assert.equal(await confirm.ask(() => current, prompt), false);
  assert.equal(prompts, 1);
  current = false;
  answer.resolve(true);
  assert.equal(await pending, false, 'a grant cannot survive a changed window');
  assert.equal(await confirm.ask(() => true, async () => false), false, 'dismissal does not grant capture');
  assert.equal(await confirm.ask(() => true, async () => true), true);
});

test('a native Record confirmation cannot survive a lock followed by an unlock', async () => {
  const consent = createVoiceRecordConsent();
  const policy = createMediaProtection({ linked: () => true }, { hidden: false });
  const protection = voiceProtection(policy, { protect: consent.invalidate });
  const answer = deferred();
  const pending = consent.ask(policy.revealAllowed, () => answer.promise);
  protection.screenLocked(true);
  protection.screenLocked(false);
  assert.equal(policy.revealAllowed(), true);
  answer.resolve(true);
  assert.equal(await within(pending, 'invalidated native microphone confirmation'), false);
  assert.equal(await consent.ask(policy.revealAllowed, async () => true), true);
});

function fixture(options = {}) {
  const clock = voiceClock(), opens = [], transfers = [], listed = [];
  const delivered = deferred(), uploadEntered = deferred(), policy = createMediaProtection({ linked: () => true }, { hidden: false });
  const inputs = [{ id: 'raw-device-a', label: 'Input A' }, { id: 'raw-device-b', label: 'Input B' }];
  const flags = { blocked: false, checks: 0 };
  const rows = [{ ref: chat, kind: 'direct' }, { ref: 'b'.repeat(32), kind: 'group' }, { ref: 'c'.repeat(32), kind: 'noteToSelf' }];
  const recorder = createVoiceRecorder({ allowed: () => policy.revealAllowed(), now: clock.now, timer: clock.timer,
    eligible: (ref) => {
      flags.checks++;
      return canRecordVoice({ rows: () => rows }, { status: () => ({ known: true, blocked: flags.blocked }) }, ref);
    },
    list: options.list ?? (async (publish) => { listed.push(true); publish(inputs); }),
    capture: options.capture ?? ((id, events) => {
      const capture = { id, events, disposed: false, flushes: 0, finish() { capture.flushes++; return options.flush?.promise ?? Promise.resolve(); },
        dispose() { capture.disposed = true; } };
      opens.push(capture); return capture;
    }),
    stage: (bytes, duration) => {
      const transfer = { original: bytes, erased: false, duration, attempts: 0, body: Buffer.from(bytes) };
      transfers.push(transfer);
      return { discard: () => { transfer.erased = true; }, send: async (_chat, signal) => {
        transfer.attempts++;
        uploadEntered.resolve();
        if (options.upload) await options.upload.promise;
        if (signal.aborted) return 'failed';
        delivered.resolve();
        return options.fail && transfer.attempts === 1 ? 'unsent' : 'sent';
      } };
    },
  });
  const handlers = voiceRecordBoundary(recorder);
  const call = (action, payload = {}, trustedRecord = true) => dispatchCapability(handlers,
    { entrypoint, senderUrl: entrypoint, channel: 'voice.record' + action, payload, trustedRecord });
  const ready = () => {
    const opened = opens.at(-1); opened.events.ready(); opened.events.frame(0, Buffer.from('synthetic AAC packet')); return opened;
  };
  return { clock, inputs, flags, listed, opens, transfers, delivered, uploadEntered, call, ready, recorder,
    protection: voiceProtection(policy, recorder) };
}

test('listing, wrong chats, blocked chat and denied microphone produce no note', async () => {
  const f = fixture();
  assert.equal((await f.call('List')).devices, 2);
  for (const ref of ['b', 'c', 'd'].map((c) => c.repeat(32))) assert.equal((await f.call('Start', { chatRef: ref })).state, 'unsupported');
  f.flags.blocked = true;
  assert.equal((await f.call('Start', { chatRef: chat })).state, 'unsupported');
  assert.equal(f.opens.length, 0);
  f.flags.blocked = false;
  assert.equal((await f.call('Start', { chatRef: chat })).state, 'requesting');
  f.opens[0].events.failed('denied');
  assert.equal((await f.call('Status', { revision: -1 })).state, 'denied');
  assert.ok(f.opens[0].disposed);
  assert.equal(f.transfers.length, 0);
});

test('chooser binds an opaque ref to exactly one microphone across busy selection and device loss', async () => {
  const f = fixture();
  await f.call('List');
  const a = await f.call('Device', { index: 0 }), b = await f.call('Device', { index: 1 });
  assert.match(b.ref, /^[a-f0-9]{32}$/);
  assert.notEqual(b.ref, f.inputs[1].id);
  await f.call('Choose', { ref: b.ref });
  await f.call('Start', { chatRef: chat });
  const opened = f.ready();
  assert.equal(opened.id, 'raw-device-b');
  assert.equal((await f.call('Choose', { ref: a.ref })).device, 1);
  opened.events.devices(f.inputs.slice(0, 1)); opened.events.failed('device');
  assert.ok(opened.disposed);
  assert.equal((await f.call('Start', { chatRef: chat })).state, 'device');
  assert.equal(f.opens.length, 1);
  assert.equal(f.transfers.length, 0);
  const recovered = await f.call('Choose', { ref: '' });
  assert.deepEqual([recovered.state, recovered.device], ['idle', -1]);
  assert.equal((await f.call('List')).state, 'idle');
  await f.call('Choose', { ref: a.ref }); await f.call('Start', { chatRef: chat });
  assert.equal(f.opens[1].id, 'raw-device-a');
  await f.call('Cancel');
  const fresh = fixture();
  await fresh.call('List');
  assert.notEqual((await fresh.call('Device', { index: 1 })).ref, b.ref);
});

test('one picker reply carries all 32 bounded inputs and a failed refresh retires cached choices', async () => {
  const inputs = Array.from({ length: 32 }, (_, i) => ({ id: 'raw-device-' + i, label: 'Microphone ' + i }));
  let failed = false;
  const f = fixture({ list: async (publish) => { if (failed) throw new Error('device unavailable'); publish(inputs); } });
  const list = await f.call('List');
  assert.equal(list.refreshed, true);
  assert.deepEqual(list.entries.map((entry) => entry.label), inputs.map((input) => input.label));
  assert.ok(list.entries.every((entry) => /^[0-9a-f]{32}$/.test(entry.ref)));
  await f.call('Choose', { ref: list.entries[2].ref });
  failed = true;
  const stale = await f.call('List');
  assert.deepEqual([stale.refreshed, stale.entries, stale.devices, stale.device], [false, [], 0, -2]);
  assert.equal((await f.call('Device', { index: 2 })).found, false);
  assert.equal((await f.call('Start', { chatRef: chat })).state, 'device');
  assert.equal(f.opens.length, 0);
});

test('refresh reports an unplugged selection before Record while other inputs remain', async () => {
  const f = fixture();
  await f.call('List');
  await f.call('Choose', { ref: (await f.call('Device', { index: 1 })).ref });
  f.inputs.pop();
  const view = await f.call('List');
  assert.deepEqual([view.state, view.devices, view.device], ['idle', 1, -2]);
  assert.equal((await f.call('Start', { chatRef: chat })).state, 'device');
  assert.equal(f.opens.length, 0);
  assert.equal((await f.call('Choose', { ref: '' })).device, -1);
});

test('the composer opens a full picker in one list call and announces a failed refresh', async () => {
  const f = fixture(), dom = createDom(), { document, body } = dom, calls = [];
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  body.appendChild(dom.parse(html, '<div id="voice-record"', 'div'));
  const rows = dom.element('div', { id: 'chat-rows' });
  rows.appendChild(dom.element('button', { 'aria-selected': 'true', 'data-kind': 'direct', 'data-ref': chat }));
  body.dataset.view = 'workspace';
  const picker = document.getElementById('voice-record-device'), button = document.getElementById('voice-record-mics');
  picker.append = (child) => picker.appendChild(child);
  picker.replaceChildren = (...children) => { picker.textContent = ''; children.forEach(picker.append); };
  f.inputs.push(...Array.from({ length: 30 }, (_, i) => ({ id: 'extra-' + i, label: 'Input ' + i })));
  let fail = false;
  const window = { addEventListener() {}, msgr: { async invoke(channel, payload) {
    calls.push(channel);
    if (fail && channel === 'voice.recordList') throw new Error('unavailable');
    return f.call(channel.slice('voice.record'.length), structuredClone(payload));
  } } };
  runInNewContext(await readFile(new URL('../src/renderer/voice-record.js', import.meta.url), 'utf8'),
    { window, document, MutationObserver: dom.MutationObserver });
  const click = () => within(button.listeners.click[0]({ isTrusted: true }), 'picker handler settled');
  await click();
  assert.equal(picker.children.length, 33);
  assert.deepEqual(calls, ['voice.recordStatus', 'voice.recordList']);
  await click();
  fail = true;
  await click();
  assert.equal(picker.hidden, true);
  assert.equal(picker.children.length, 0);
  assert.match(document.getElementById('voice-record-note').textContent, /Could not refresh microphones/);
  const record = document.getElementById('voice-record-start');
  record.listeners['voice-record-request'][0]();
  await f.call('Start', { chatRef: chat });
  f.opens.at(-1).events.failed('denied');
  await within(record.listeners['voice-record-status'][0](), 'composer received microphone denial');
  assert.equal(document.getElementById('voice-record-note').textContent, 'Microphone access denied.');
});

test('a successful refresh clears the last concrete input even with redacted defaults', async () => {
  for (const remaining of [[], [{ id: 'default', label: '' }, { id: 'communications', label: '' }]]) {
    let inputs = [{ id: 'physical', label: 'Physical input' }];
    const f = fixture({ list: async (devices) => {
      const host = createCaptureProtocol({ post() {}, dispose() {} },
        { devices, ready() {}, failed: assert.fail, frame: assert.fail }, null);
      host.loaded();
      await Promise.resolve();
      host.receive({ protocol: recordingProtocol, kind: 'devices', items: inputs });
    } });
    assert.equal((await f.call('List')).devices, 1);
    await f.call('Choose', { ref: (await f.call('Device', { index: 0 })).ref });
    inputs = remaining;
    const refreshed = await f.call('List');
    assert.equal(refreshed.devices, 0);
    assert.equal(refreshed.device, -2);
    assert.equal((await f.call('Start', { chatRef: chat })).state, 'device');
    assert.equal(f.opens.length, 0);
  }
});

test('the Electron recorder geometry probe detects clipping inside the viewport', async () => {
  const source = await readFile(new URL('probe/voice-record.mjs', import.meta.url), 'utf8');
  const expression = source.match(/const sizes = await run\(`([^`]+)`\);/)?.[1];
  assert.ok(expression, 'exercise the exact expression sent to Electron');
  const bounds = { left: 30, top: 30, right: 78, bottom: 78, width: 48, height: 48 };
  const root = { overflowX: 'visible', overflowY: 'visible' };
  const ancestor = { parentElement: root, overflowX: 'hidden', overflowY: 'visible', clientLeft: 0, clientTop: 0,
    clientWidth: 60, clientHeight: 200 };
  for (const node of [root, ancestor]) node.getBoundingClientRect = () => ({ left: 0, top: 0 });
  const control = { parentElement: ancestor, id: 'voice-record-start', closest: () => true, getBoundingClientRect: () => bounds };
  const document = { documentElement: root, querySelectorAll: () => [control] };
  const measure = () => runInNewContext(expression, { document, innerWidth: 480, innerHeight: 800,
    getComputedStyle: (node) => ({ ...node, getPropertyValue: () => '48px' }), requestAnimationFrame: queueMicrotask });
  assert.equal((await within(measure(), 'clipped control geometry'))[0].visible, false);
  ancestor.clientWidth = 100;
  assert.equal((await within(measure(), 'unclipped control geometry'))[0].visible, true);
});

test('explicit stop creates one bounded recording and sealed retry does not reacquire', async () => {
  const f = fixture({ fail: true });
  await f.call('Start', { chatRef: chat });
  const host = f.ready();
  f.clock.advance(43);
  const first = await f.call('Stop');
  assert.deepEqual([first.state, first.limit], ['unsent', false]);
  const item = f.transfers[0];
  assert.equal(item.duration, 21);
  assert.equal(item.body.toString('ascii', 4, 12), 'ftypM4A ');
  assert.ok(item.original.every((byte) => byte === 0));
  assert.ok(host.disposed);
  assert.equal((await f.call('Send')).state, 'sent');
  assert.deepEqual([f.opens.length, host.flushes, item.attempts], [1, 1, 2]);
});

test('frames avoid chat queries while a chat change still retires the active capture', async () => {
  const f = fixture();
  await f.call('Start', { chatRef: chat });
  const host = f.ready(), before = f.flags.checks;
  for (let index = 1; index < 100; index++) host.events.frame(index, Uint8Array.of(1));
  assert.equal(f.flags.checks, before);
  f.flags.blocked = true;
  f.recorder.revalidate();
  assert.equal(host.disposed, true);
  assert.equal((await f.call('Stop')).state, 'idle');
  assert.equal(f.transfers.length, 0);
});

test('600000 ms deadline is exclusive with explicit Stop and stale deadline is inert', async () => {
  const f = fixture();
  await f.call('Start', { chatRef: chat }); const first = f.ready();
  const oldTimer = [...f.clock.timers][0].fn;
  f.clock.advance(599999);
  assert.equal((await f.call('Status', { revision: -1 })).state, 'recording');
  f.clock.advance(1);
  const sending = await f.call('Status', { revision: -1 });
  await f.call('Stop');
  await within(f.delivered.promise, 'deadline uploads recording');
  const result = await within(f.call('Status', { revision: sending.revision }), 'deadline publishes sent state');
  assert.deepEqual([result.state, result.elapsed, result.limit, first.flushes], ['sent', 600000, true, 1]);
  await f.call('Start', { chatRef: chat }); const second = f.ready();
  oldTimer();
  assert.equal(second.flushes, 0);
  assert.equal((await f.call('Status', { revision: -1 })).state, 'recording');
  await f.call('Cancel');
});

for (const phase of ['permission', 'capture', 'flush', 'upload', 'retry']) test(`lock discards recording during ${phase}, including late replies`, async () => {
  const held = deferred(), f = fixture({ flush: phase === 'flush' ? held : null, upload: phase === 'upload' ? held : null, fail: phase === 'retry' });
  await f.call('Start', { chatRef: chat });
  const host = f.opens[0];
  if (phase !== 'permission') f.ready();
  let finishing;
  if (['flush', 'upload', 'retry'].includes(phase)) {
    finishing = f.call('Stop');
    if (phase === 'retry') await finishing;
  }
  if (phase === 'upload') {
    await within(f.uploadEntered.promise, 'encrypted stage entered upload');
    const state = await f.call('Status', { revision: -1 });
    assert.equal(state.state, 'sending');
    assert.equal(f.transfers[0].attempts, 1);
  }
  f.protection.screenLocked(true);
  assert.ok(host.disposed);
  assert.equal(f.clock.timers.size, 0);
  assert.ok(f.transfers.every((transfer) => transfer.erased));
  host.events.ready();
  const late = Buffer.from('late media');
  host.events.frame(1, late);
  assert.ok(late.every((b) => b === 0));
  held.resolve(); await finishing;
  assert.equal((await f.call('Send')).state, 'protected');
  f.protection.screenLocked(false);
  assert.equal((await f.call('Status', { revision: -1 })).state, 'idle');
});

test('installed capture session checks and requests follow listing, native authorization and disposal', async () => {
  let request, check, contents, command, port, partitions = 0;
  const session = {
    setPermissionRequestHandler(fn) { request = fn; },
    setPermissionCheckHandler(fn) { check = fn; },
    webRequest: { onBeforeRequest() {} },
  };
  const adapter = createElectronRecording({
    session: { fromPartition(name, options) {
      assert.equal(name, 'msgr-voice-record'); assert.deepEqual(options, { cache: false });
      partitions++; return session;
    } },
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super(); assert.equal(options.webPreferences.session, session);
        this.webContents = contents = Object.assign(new EventEmitter(), {
          mainFrame: { postMessage() {} }, getURL() { return this.mainFrame.url; },
          setWindowOpenHandler() {}, isDestroyed: () => false, isCrashed: () => false, forcefullyCrashRenderer() {},
        });
      }
      async loadURL(url) { this.webContents.mainFrame.url = url; }
      isDestroyed() { return false; }
      destroy() { this.emit('closed'); }
    },
    MessageChannelMain: class {
      constructor() {
        command = deferred();
        this.port1 = port = Object.assign(new EventEmitter(), { postMessage: command.resolve, start() {}, close() {} });
        this.port2 = { close() {} };
      }
    },
  });
  const list = adapter.list(() => {}, new AbortController().signal);
  const entry = contents.getURL(), listing = contents;
  assert.match(entry, /\/dist\/renderer\/voice-record-media\.html$/);
  const requested = (wc, override = {}, permission = 'media') => {
    let answer;
    request(wc, permission, (allowed) => { answer = allowed; }, { requestingUrl: entry, isMainFrame: true, mediaTypes: ['audio'], ...override });
    return answer;
  };
  const checked = (wc, override = {}, permission = 'media') => check(wc, permission, 'file://', {
    requestingUrl: entry, securityOrigin: 'file://', isMainFrame: true, mediaType: 'audio', ...override });
  listing.emit('did-finish-load');
  assert.equal((await within(command.promise, 'list command reached private host')).kind, 'list');
  assert.equal(checked(listing), true); assert.equal(requested(listing), false);
  port.emit('message', { data: { protocol: recordingProtocol, kind: 'devices', items: [] } });
  await within(list, 'listing disposed');
  assert.equal(checked(listing), false); assert.equal(requested(listing), false);

  const grant = deferred();
  const host = adapter.capture('', { failed: assert.fail }, () => grant.promise);
  try {
    contents.emit('did-finish-load');
    assert.equal(checked(contents), false); assert.equal(requested(contents), false);
    grant.resolve(true);
    assert.equal((await within(command.promise, 'authorized start reached private host')).kind, 'start');
    assert.equal(partitions, 1);
    assert.equal(checked(contents), true); assert.equal(requested(contents), true);
    for (const override of [{ isMainFrame: false }, { requestingUrl: entry + '?other' }]) {
      assert.equal(checked(contents, override), false); assert.equal(requested(contents, override), false);
    }
    for (const mediaType of ['video', 'unknown', undefined]) assert.equal(checked(contents, { mediaType }), false);
    for (const mediaTypes of [['audio', 'video'], ['video'], [], undefined]) assert.equal(requested(contents, { mediaTypes }), false);
    assert.equal(checked(null), false);
    assert.equal(requested(listing), false); assert.equal(checked(listing), false);
    assert.equal(requested(contents, {}, 'display-capture'), false); assert.equal(checked(contents, {}, 'display-capture'), false);
    contents.mainFrame.url = entry + '?navigated';
    assert.equal(checked(contents), false); assert.equal(requested(contents), false);
    contents.mainFrame.url = entry;
  } finally { host.dispose(); }
  assert.equal(checked(contents), false); assert.equal(requested(contents), false);
});

test('private capture grants audio only to its authorized top frame and rejects malformed frames', async () => {
  const entry = 'file:///app/dist/renderer/voice-record-media.html';
  for (const [active, permission, url, frame, media] of [
    [false, 'media', entry, true, ['audio']], [true, 'media', entry, false, ['audio']],
    [true, 'media', entry + '?foreign', true, ['audio']], [true, 'media', entry, true, ['video']],
    [true, 'media', entry, true, ['audio', 'video']], [true, 'display-capture', entry, true, ['audio']],
  ]) assert.equal(voiceRecordPermission(active, permission, entry, url, frame, media), false);
  assert.equal(voiceRecordPermission(true, 'media', entry, entry, true, ['audio']), true);
  assert.equal(mayRecordMediaRequest(new URL('./voice-record-worklet.js', entry).href, entry), true);
  assert.equal(mayRecordMediaRequest(new URL('./voice-media.js', entry).href, entry), false);
  const errors = [], posted = deferred(), frames = [];
  const host = createCaptureProtocol({ post: posted.resolve, dispose() {} },
    { ready() {}, devices() {}, frame: (_i, b) => frames.push(Buffer.from(b)), failed: (e) => errors.push(e) }, 'selected-id');
  host.loaded(async () => true);
  assert.equal((await within(posted.promise, 'authorized start command')).deviceId, 'selected-id');
  host.receive({ protocol: recordingProtocol, kind: 'ready' });
  const bytes = new Uint8Array(1025).fill(1);
  bytes.fill = () => { throw new Error('oversized input must never be scrubbed'); };
  host.receive({ protocol: recordingProtocol, kind: 'frame', index: 0, bytes });
  host.receive({ protocol: recordingProtocol, kind: 'frame', index: 0, bytes });
  const bounded = Uint8Array.of(1);
  host.receive({ protocol: recordingProtocol, kind: 'frame', index: 0, bytes: bounded });
  assert.deepEqual(errors, ['failed']);
  assert.equal(frames.length, 0);
  assert.ok(bytes.every((byte) => byte === 1));
  assert.equal(bounded[0], 0);
});

test('private ready and frames received before native authorization fail closed', async () => {
  for (const state of ['ready', 'frame']) {
    const permission = deferred(), errors = [], commands = [], accepted = [];
    const host = createCaptureProtocol({ post: (value) => commands.push(value), dispose() {} },
      { ready: () => accepted.push('ready'), frame: () => accepted.push('frame'), devices() {}, failed: (reason) => errors.push(reason) },
      'selected-id');
    host.loaded(() => permission.promise);
    const bytes = Uint8Array.of(42);
    host.receive(state === 'ready' ? { protocol: recordingProtocol, kind: state }
      : { protocol: recordingProtocol, kind: state, index: 0, bytes });
    host.receive({ protocol: recordingProtocol, kind: 'frame', index: 0, bytes });
    permission.resolve(true);
    // Registered after the protocol's authorization continuation.
    await within(permission.promise.then(() => undefined), 'late native authorization settles');
    assert.deepEqual([errors, commands, accepted, bytes[0]], [['failed'], [], [], 0]);
  }
});

test('the public registry accepts a recording start for an opaque chat', () => {
  assert.equal(validateCapabilityRequest('voice.recordStart', { chatRef: 'a'.repeat(32) }).ok, true);
});

test('a generic capability call cannot authorize the microphone', async () => {
  const f = fixture();
  await assert.rejects(f.call('Start', { chatRef: chat, trustedRecord: true }, false), /capability refused/);
  await assert.rejects(f.call('Start', { chatRef: chat }, false), /capability refused/);
  assert.equal(f.opens.length, 0);
});

test('only a trusted pointer or keyboard gesture on the shipped Record control reaches the preload IPC', async () => {
  const listeners = () => {
    const callbacks = new Map();
    return { addEventListener: (type, listener) => callbacks.set(type, listener), emit: (type, event) => callbacks.get(type)?.(event),
      dispatchEvent: (event) => callbacks.get(event.type)?.(event) };
  };
  const record = listeners(), controls = {}, selected = { dataset: { kind: 'direct', ref: chat }, getAttribute: () => 'true' };
  const elements = { 'voice-record-start': record, 'voice-record': controls, 'chat-rows': { children: [selected] } };
  const document = { ...listeners(), body: { dataset: { view: 'workspace' } }, getElementById: (id) => elements[id] };
  const calls = [];
  let bridge;
  const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async (channel, payload) => calls.push([channel, payload.chatRef]) } };
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  runInNewContext(source, { require: () => electron, document, Event, navigator: { userActivation: { isActive: true } } });
  document.emit('DOMContentLoaded');
  const trusted = { isTrusted: true };
  document.emit('pointerdown', { ...trusted, button: 0, composedPath: () => [controls] });
  await assert.rejects(bridge.invoke('voice.recordStart', { chatRef: chat }), /capability refused/);
  await assert.rejects(bridge.invoke('voice-record:trusted-start', { chatRef: chat }), /capability refused/);
  record.emit('click', trusted);
  record.emit('click', { isTrusted: false });
  assert.deepEqual(calls, []);
  document.emit('pointerdown', { ...trusted, button: 0, composedPath: () => [record] });
  document.emit('pointerup', { ...trusted, composedPath: () => [controls] });
  record.emit('click', trusted);
  assert.deepEqual(calls, []);
  document.emit('pointerdown', { ...trusted, button: 0, composedPath: () => [record] });
  document.emit('pointerup', { ...trusted, composedPath: () => [record] });
  record.emit('click', trusted);
  record.emit('click', trusted);
  document.emit('keydown', { ...trusted, target: record, key: 'Enter' });
  record.emit('click', trusted);
  assert.deepEqual(calls, Array.from({ length: 2 }, () => ['voice-record:trusted-start', chat]));
});

async function captureHost({ systemDefault = false } = {}) {
  const [source, workletSource] = await Promise.all(['voice-record-media.js', 'voice-record-worklet.js']
    .map((file) => readFile(new URL('../src/renderer/' + file, import.meta.url), 'utf8')));
  const permission = deferred(), requested = deferred(), ready = deferred(), failed = deferred();
  const mediaEvents = new Map(), windowEvents = new Map();
  const input = { kind: 'audioinput', deviceId: 'raw-device-b', label: 'Input B' };
  let inputs = [input], stops = 0, command, finishing, processor, Worklet, flushes = 0;
  const track = { readyState: 'live', getSettings: () => ({ deviceId: input.deviceId }), addEventListener() {},
    stop() { stops++; this.readyState = 'ended'; } };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  const window = { addEventListener: (type, listener) => windowEvents.set(type, listener) };
  let enumerations = 0;
  const mediaDevices = { enumerateDevices: async () => { enumerations++; return inputs; }, getUserMedia: (constraints) => { requested.resolve(constraints); return permission.promise; },
    addEventListener: (type, listener) => mediaEvents.set(type, listener) };
  class AudioEncoder {
    state = 'configured';
    constructor({ output }) { this.output = output; }
    static async isConfigSupported() { return { supported: true }; }
    configure() {}
    encode() { this.output({ byteLength: 1, copyTo(bytes) { bytes[0] = 42; } }); }
    async flush() { flushes++; }
    close() { this.state = 'closed'; }
  }
  class AudioContext {
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async resume() {}
    async close() {}
  }
  class AudioWorkletNode {
    constructor() {
      processor = new Worklet();
      this.port = { close() {}, postMessage: (data) => processor.port.onmessage({ data }) };
      processor.port.postMessage = (data) => this.port.onmessage({ data });
    }
    connect() {}
    disconnect() {}
  }
  const f = fixture({ capture(id, events) {
    const host = createCaptureProtocol({
      post: (data) => {
        const done = port.onmessage({ data });
        if (data.kind === 'start') command = done;
        if (data.kind === 'finish') finishing = done;
      },
      dispose: () => windowEvents.get('pagehide')(),
    },
      { ...events, ready() { events.ready(); ready.resolve(); }, failed(state) { events.failed(state); failed.resolve(); } }, id);
    const port = { postMessage: (data) => host.receive(data) };
    runInNewContext(workletSource, { Float32Array, AudioWorkletProcessor: class { port = {}; },
      registerProcessor: (_name, ctor) => { Worklet = ctor; } });
    runInNewContext(source, { window, navigator: { mediaDevices }, Float32Array, Uint8Array, AudioContext, AudioWorkletNode, AudioEncoder,
      AudioData: class { close() {} } });
    windowEvents.get('message')({ source: window, data: 'msgr-voice-record-port/1', ports: [port] });
    host.loaded(async () => true);
    return host.capture;
  } });
  await f.call('List');
  if (!systemDefault) await f.call('Choose', { ref: (await f.call('Device', { index: 1 })).ref });
  return { ...f, permission, requested, ready, failed, stream, stops: () => stops, command: () => command,
    finishing: () => finishing, flushes: () => flushes, enumerations: () => enumerations, input,
    addPartial: () => { processor.process([[[0.5, 0.25]]]); return processor.samples; },
    setInputs: (entries) => { inputs = entries; },
    disappear: (check = []) => { inputs = check; return mediaEvents.get('devicechange')(); } };
}

test('the capture script reports a real getUserMedia rejection as denied', async () => {
  const f = await captureHost();
  await f.call('Start', { chatRef: chat });
  await within(f.requested.promise, 'capture script requested microphone');
  f.permission.reject(new DOMException('permission denied', 'NotAllowedError'));
  await within(f.failed.promise, 'permission refusal reached recorder');
  assert.equal((await f.call('Status', { revision: -1 })).state, 'denied');
  assert.equal(f.transfers.length, 0);
});

test('the capture script stops the exact selected microphone when enumeration loses it', async () => {
  const f = await captureHost();
  await f.call('Start', { chatRef: chat });
  const constraints = await within(f.requested.promise, 'capture script requested the exact selected microphone');
  assert.equal(constraints.audio.deviceId.exact, 'raw-device-b');
  assert.equal(constraints.video, false);
  f.permission.resolve(f.stream);
  await within(f.ready.promise, 'capture script started the selected microphone');
  await f.disappear();
  await within(f.failed.promise, 'device removal reached recorder');
  const lost = await f.call('Status', { revision: -1 });
  assert.deepEqual([lost.state, lost.device], ['device', -2]);
  assert.equal(f.stops(), 1);
  assert.equal(f.transfers.length, 0);
});

test('devicechange immediately retires a live default track whose concrete input disappeared', async () => {
  const f = await captureHost({ systemDefault: true });
  await f.call('Start', { chatRef: chat });
  f.permission.resolve(f.stream);
  await within(f.ready.promise, 'recording from a concrete default input');
  await within(f.disappear([{ kind: 'audioinput', deviceId: 'other', label: 'Other' }]), 'devicechange checked the default');
  assert.equal((await f.call('Status', { revision: -1 })).state, 'device');
  assert.equal(f.stops(), 1);
  assert.equal((await f.call('Stop')).state, 'device');
  assert.equal(f.transfers.length, 0);
});

for (const change of ['unchanged', 'removed', 'new default']) {
  test(`Stop checks a live System default track against concrete devices: ${change}`, async () => {
    const f = await captureHost({ systemDefault: true });
    await f.call('Start', { chatRef: chat });
    assert.equal((await within(f.requested.promise, 'system microphone acquisition')).audio, true);
    f.permission.resolve(f.stream);
    await within(f.ready.promise, 'recording from the original default input');
    f.addPartial();
    const next = { kind: 'audioinput', deviceId: 'raw-device-a', label: 'Input A' };
    // The track stays live. Stop can run before the browser delivers devicechange.
    if (change === 'removed') f.setInputs([next]);
    if (change === 'new default') f.setInputs([next, f.input]);
    const result = await within(f.call('Stop'), 'Stop resolved the concrete system input');
    assert.equal(result.state, change === 'unchanged' ? 'sent' : 'device');
    assert.equal(f.stops(), 1);
    assert.equal(f.transfers.length, change === 'unchanged' ? 1 : 0);
  });
}

test('Stop cannot flush while an already-started device check can report selected input loss', async () => {
  const f = await captureHost(), enumeration = deferred();
  await f.call('Start', { chatRef: chat });
  f.permission.resolve(f.stream);
  await within(f.ready.promise, 'exact capture became ready');
  const check = f.disappear(enumeration.promise);
  const stopping = f.call('Stop');
  assert.equal(f.stops(), 1);
  enumeration.resolve([]);
  await within(check, 'pending devicecheck reports disappearance');
  await within(f.finishing(), 'renderer Stop releases the device check');
  assert.equal((await within(stopping, 'Stop settles after disappearance')).state, 'device');
  assert.equal(f.flushes(), 0);
  assert.equal(f.transfers.length, 0);
});

test('a burst of device changes during slow enumeration coalesces and Stop checks the latest inputs', async () => {
  const f = await captureHost(), first = deferred();
  await f.call('Start', { chatRef: chat });
  f.permission.resolve(f.stream);
  await within(f.ready.promise, 'capture became ready for device changes');
  const initial = f.enumerations(), checked = f.disappear(first.promise);
  for (let i = 0; i < 64; i++) f.disappear([]);
  assert.equal(f.enumerations(), initial + 1);
  const stopping = f.call('Stop');
  first.resolve([f.input]);
  await within(checked, 'coalesced device check reaches latest inputs');
  assert.equal((await within(stopping, 'Stop settles after the last device change')).state, 'device');
  assert.deepEqual([f.enumerations(), f.flushes(), f.transfers.length], [initial + 2, 0, 0]);
});

test('Stop zeroes the worklet partial PCM after handing it to the encoder', async () => {
  const f = await captureHost();
  await f.call('Start', { chatRef: chat });
  f.permission.resolve(f.stream);
  await within(f.ready.promise, 'capture became ready');
  const pcm = f.addPartial();
  assert.equal(pcm[0], 0.5);
  await within(f.call('Stop'), 'Stop settles after the encoder flush');
  assert.equal(f.stops(), 1);
  assert.ok(pcm.every((sample) => sample === 0));
  assert.equal(f.flushes(), 1);
  assert.equal(f.transfers.length, 1);
});

test('direct Cancel stops a late getUserMedia track without starting a recording', async () => {
  const f = await captureHost();
  await f.call('Start', { chatRef: chat });
  await within(f.requested.promise, 'capture script waiting for permission before Cancel');
  assert.equal((await f.call('Cancel')).state, 'idle');
  f.permission.resolve(f.stream);
  await within(f.command(), 'capture script released the late permission result');
  assert.equal(f.stops(), 1);
  assert.equal((await f.call('Status', { revision: -1 })).state, 'idle');
  assert.equal(f.transfers.length, 0);
});
