// MSGR-16.15-DESKTOP: private diagnostics. Crash collection is off by default and opt-in, nothing is ever uploaded,
// consent persists across restarts, and every log line / crash extra is built by the redacting production builders
// in dist/main/diagnostics.js. Canary fixtures (test/fixtures/diagnostics/canaries.json) are proven PRESENT in each
// raw input before they are asserted ABSENT from the output, so no absence check can pass vacuously.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import vm from 'node:vm';
import * as diagnostics from '../dist/main/diagnostics.js';
import * as rawStore from '../dist/main/diagnostics-store.js';
import { cipher } from './fixtures/diagnostics/cipher.mjs';
import { assertOwnedOnce } from './capability-pin.mjs';
const store = { ...rawStore,
  loadConsent: (dir) => rawStore.loadConsent(dir, cipher),
  saveConsent: (dir, value) => rawStore.saveConsent(dir, value, cipher),
  appendCrashRecord: (dir, value) => rawStore.appendCrashRecord(dir, value, cipher),
};
import { nativeBoundary } from '../dist/main/native-boundary.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';

const root = new URL('../', import.meta.url);
const fixturePath = 'test/fixtures/diagnostics/canaries.json';
const { canaries } = JSON.parse(await readFile(new URL(fixturePath, root), 'utf8'));
const markers = Object.entries(canaries).flatMap(([kind, c]) => c.markers.map((marker) => ({ kind, marker })));
/** Every canary marker found in `text` (the matcher every absence assertion uses). */
const leaks = (text) => markers.filter(({ marker }) => text.includes(marker)).map(({ kind, marker }) => `${kind}:${marker}`);
const rawText = (value) => {
  let str; try { str = String(value); } catch { str = ''; }
  return `${inspect(value, { depth: Infinity, showHidden: true })}\n${str}`;
};
const entry = 'file:///app/dist/renderer/index.html';
const fixedClock = () => new Date('2026-10-25T12:00:00.000Z');
const tempDir = () => mkdtemp(join(tmpdir(), 'msgr-diagnostics-'));

/** Error shapes that reach the production logging path, each carrying canaries somewhere in its graph. */
function errorTable() {
  const { name, content, credential, sdp, ice, attachment } = canaries;
  const fsError = Object.assign(new Error(`ENOENT: no such file, open '/Users/${name.value}/${attachment.value}'`),
    { code: 'ENOENT', path: `/Users/${name.value}/${attachment.value}`, syscall: 'open' });
  const renamed = new Error(content.value); renamed.name = name.value;
  const badCode = Object.assign(new Error(content.value), { code: credential.value });
  const hostileString = { toString: () => `${credential.value} ${content.value}` };
  return [
    ['plain Error with message content', new Error(`${content.value} from ${name.value}`), { errorName: 'Error', errorCode: null }],
    ['TypeError carrying a credential', new TypeError(`bad token ${credential.value}`), { errorName: 'TypeError', errorCode: null }],
    ['fs error naming an attachment path', fsError, { errorName: 'Error', errorCode: 'ENOENT' }],
    ['Error with an SDP/ICE cause chain', new Error('negotiation failed', { cause: new Error(sdp.value, { cause: new Error(ice.value) }) }),
      { errorName: 'Error', errorCode: null }],
    ['AggregateError of call failures', new AggregateError([new Error(ice.value), new RangeError(sdp.value)], `call with ${name.value}`),
      { errorName: 'AggregateError', errorCode: null }],
    ['Error whose name is attacker-chosen', renamed, { errorName: 'Error', errorCode: null }],
    ['Error whose code is not an identifier', badCode, { errorName: 'Error', errorCode: null }],
    ['thrown non-Error string', `${content.value} ${attachment.value}`, { errorName: 'NonError', errorCode: null }],
    ['thrown object with a hostile toString', hostileString, { errorName: 'NonError', errorCode: null }],
    ['thrown payload object', { sdp: sdp.value, ice: ice.value, peer: name.value, code: 'ECONNRESET' }, { errorName: 'NonError', errorCode: null }],
  ];
}

test('canary fixtures: every canary marker is present in its own raw value and the fixture covers every private kind', () => {
  assert.deepEqual(Object.keys(canaries).sort(), ['attachment', 'content', 'credential', 'ice', 'name', 'sdp']);
  for (const [kind, c] of Object.entries(canaries)) for (const marker of c.markers) assert.ok(c.value.includes(marker), `${kind}:${marker}`);
});
test('canary matcher: a deliberately unredacted record is caught (the absence checks are not vacuous)', () => {
  for (const [label, error] of errorTable()) {
    assert.notDeepEqual(leaks(rawText(error)), [], `raw input must carry a canary: ${label}`);
    const naive = JSON.stringify({ event: 'consent.save-failed', detail: rawText(error) });
    assert.notDeepEqual(leaks(naive), [], `naive record must be caught: ${label}`);
  }
});

test('AC2 logs: the redacting logger keeps no canary from any error shape', () => {
  const lines = [];
  const log = diagnostics.createDiagnosticLog((line) => lines.push(line), fixedClock);
  for (const [, error] of errorTable()) log('main.uncaught-exception', error);
  log(`${canaries.name.value} opened ${canaries.attachment.value}`);
  assert.equal(lines.length, errorTable().length + 1);
  for (const line of lines) assert.deepEqual(leaks(line), [], line);
});
test('AC2 identifiers only: a record is exactly {ts, event, errorName, errorCode} with the useful identifiers preserved', () => {
  for (const [label, error, expected] of errorTable()) {
    const record = diagnostics.redactedRecord('main.uncaught-exception', error, fixedClock());
    assert.deepEqual(Object.keys(record), ['ts', 'event', 'errorName', 'errorCode'], label);
    assert.deepEqual(record, { ts: '2026-10-25T12:00:00.000Z', event: 'main.uncaught-exception', ...expected }, label);
  }
  assert.deepEqual(diagnostics.redactedRecord('consent.changed', undefined, fixedClock()),
    { ts: '2026-10-25T12:00:00.000Z', event: 'consent.changed', errorName: null, errorCode: null });
  assert.equal(diagnostics.redactedRecord(canaries.content.value, undefined, fixedClock()).event, 'unregistered-event');
  assert.equal(diagnostics.redactedRecord({ toString: () => 'consent.changed' }, undefined, fixedClock()).event, 'unregistered-event');
});
test('AC2 identifiers only: the event and error-name allowlists are frozen and carry no private data', () => {
  assert.equal(Object.isFrozen(diagnostics.diagnosticEvents), true); assert.equal(Object.isFrozen(diagnostics.errorNames), true);
  for (const id of [...diagnostics.diagnosticEvents, ...diagnostics.errorNames]) {
    assert.match(id, /^[A-Za-z][A-Za-z0-9.-]*$/); assert.deepEqual(leaks(id), []);
  }
  const line = []; diagnostics.createDiagnosticLog((l) => line.push(l), fixedClock)('consent.save-failed', errorTable()[2][1]);
  assert.deepEqual(JSON.parse(line[0]), { ts: '2026-10-25T12:00:00.000Z', event: 'consent.save-failed', errorName: 'Error', errorCode: 'ENOENT' });
});

test('AC2 crash payloads: crash extras keep only allowlisted, identifier-shaped build facts', () => {
  const extra = diagnostics.crashExtra({ appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', userName: canaries.name.value,
    lastMessage: canaries.content.value, sdp: canaries.sdp.value, attachment: canaries.attachment.value, token: canaries.credential.value });
  assert.deepEqual(extra, { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64' });
  for (const [kind, c] of Object.entries(canaries)) {
    const hostile = diagnostics.crashExtra({ appVersion: c.value, platform: c.value, arch: c.value });
    assert.deepEqual(hostile, {}, kind);
  }
  assert.deepEqual(diagnostics.crashExtra(null), {}); assert.deepEqual(diagnostics.crashExtra('darwin'), {});
  for (const field of Object.keys(extra)) assert.doesNotMatch(field, /key|secret|seed|prekey|identity|private|password|pin/i);
});
test('AC2 crash payloads: a crash record keeps only identifiers and drops every private process detail', () => {
  const { name, content, credential, sdp, ice, attachment } = canaries;
  const details = { type: 'Utility', reason: 'crashed', exitCode: 11, name: name.value, serviceName: attachment.value,
    message: content.value, sdp: sdp.value, ice: ice.value, token: credential.value };
  const error = errorTable()[2][1];
  assert.notDeepEqual(leaks(rawText(details)), [], 'the raw details carry canaries');
  const record = diagnostics.crashRecord('child.gone', details, error, { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', user: name.value }, fixedClock());
  assert.deepEqual(record, { ts: '2026-10-25T12:00:00.000Z', event: 'child.gone', errorName: 'Error', errorCode: 'ENOENT',
    processType: 'Utility', reason: 'crashed', exitCode: 11, extra: { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64' } });
  assert.deepEqual(leaks(JSON.stringify(record)), []);
  for (const [kind, c] of Object.entries(canaries)) {
    const hostile = diagnostics.crashRecord(c.value, { type: c.value, reason: c.value, exitCode: c.value }, c.value, { appVersion: c.value }, fixedClock());
    assert.deepEqual(hostile, { ts: '2026-10-25T12:00:00.000Z', event: 'unregistered-event', errorName: 'NonError', errorCode: null,
      processType: null, reason: null, exitCode: null, extra: {} }, kind);
  }
  const accessor = Object.defineProperty({}, 'type', { enumerable: true, get: () => 'renderer' });
  assert.equal(diagnostics.crashRecord('renderer.gone', accessor, undefined, {}).processType, null, 'accessors are never read');
  for (const exitCode of [1.5, Number.NaN, 2 ** 40, '11']) assert.equal(diagnostics.crashRecord('renderer.gone', { exitCode }, undefined, {}).exitCode, null);
});
test('AC1 default off: crash collection runs only for an explicit opt-in; every other consent value fails closed', () => {
  for (const consent of [undefined, null, {}, { optIn: false }, { optIn: 'true' }, { optIn: 1 }, [true], 'optIn',
    Object.create({ optIn: true }), Object.defineProperty({}, 'optIn', { get: () => true })]) {
    assert.equal(diagnostics.crashCollectionSettings(consent, {}), null, inspect(consent));
  }
});
test('AC1 no upload, AC2 no memory dumps: opt-in enables LOCAL redacted records only, never Crashpad minidumps', () => {
  const extra = { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64' };
  const settings = diagnostics.crashCollectionSettings({ optIn: true }, extra);
  assert.deepEqual(settings, { uploadToServer: false, memoryDumps: false, crashReporter: false, extra });
  assert.equal(Object.hasOwn(settings, 'submitURL'), false); assert.equal(Object.isFrozen(settings), true);
});

test('AC1 restart: the production store round-trips opt-in and opt-out through a fresh load from disk', async () => {
  const dir = await tempDir();
  try {
    assert.deepEqual(store.loadConsent(dir), { optIn: false }, 'a never-configured profile is opted out');
    store.saveConsent(dir, { optIn: true });
    assert.deepEqual(store.loadConsent(dir), { optIn: true });
    assert.deepEqual(await readdir(dir), [store.consentFileName], 'the atomic write leaves no temp file');
    store.saveConsent(dir, { optIn: false });
    assert.deepEqual(store.loadConsent(dir), { optIn: false });
    const persisted = await readFile(join(dir, store.consentFileName), 'utf8');
    assert.deepEqual(JSON.parse(cipher.decrypt(persisted)), { schemaVersion: 1, optIn: false }, 'explicit opt-out is recorded, not just absent');
    assert.deepEqual(leaks(persisted), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC1 restart: a missing, corrupt or off-schema consent file always loads as opted OUT, never in', async () => {
  for (const text of ['', '{', 'null', '[]', 'true', '{"optIn":true}', '{"schemaVersion":1,"optIn":"true"}', '{"schemaVersion":1,"optIn":1}',
    '{"schemaVersion":2,"optIn":true}', '{"schemaVersion":1,"optIn":true,"extra":1}', '{"schemaVersion":"1","optIn":true}',
    '{"__proto__":{"optIn":true},"schemaVersion":1}', '{"schemaVersion":1,"optIn":true', '\u0000\u0001']) {
    assert.deepEqual(store.parseConsent(text), { optIn: false }, JSON.stringify(text));
  }
  assert.deepEqual(store.parseConsent('{"schemaVersion":1,"optIn":true}'), { optIn: true });
  assert.deepEqual(store.parseConsent(undefined), { optIn: false });
  const dir = await tempDir();
  try {
    await writeFile(join(dir, store.consentFileName), '{"schemaVersion":1,"optIn":tr');
    assert.deepEqual(store.loadConsent(dir), { optIn: false }, 'truncated file');
    await rm(join(dir, store.consentFileName)); await mkdir(join(dir, store.consentFileName));
    assert.deepEqual(store.loadConsent(dir), { optIn: false }, 'unreadable (a directory)');
    assert.deepEqual(store.loadConsent(join(dir, 'missing', 'profile')), { optIn: false }, 'missing profile dir');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC1 restart: serialization accepts only a boolean opt-in', () => {
  assert.equal(store.serializeConsent({ optIn: true }), '{"schemaVersion":1,"optIn":true}\n');
  for (const bad of [{ optIn: 'yes' }, {}, null]) assert.throws(() => store.serializeConsent(bad), /invalid consent/);
});

function diagnosticsTable({ initial = { optIn: false }, save } = {}) {
  const saved = [], logged = [];
  const handlers = diagnostics.createDiagnosticsHandlers({ initial,
    save: save ?? ((consent) => { saved.push(consent); }), log: (event, error) => logged.push(diagnostics.redactedRecord(event, error, fixedClock())) });
  return { saved, logged, handlers: Object.freeze({ ...nativeBoundary, ...handlers }) };
}
const invoke = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });

test('AC1 relay: diagnostics.setConsent relays the validated optIn to the handler (never a dropped payload)', () => {
  assert.deepEqual(validateCapabilityRequest('diagnostics.setConsent', { optIn: true }),
    { ok: true, channel: 'diagnostics.setConsent', request: { optIn: true } });
  assert.deepEqual(validateCapabilityRequest('diagnostics.setConsent', { optIn: false }).request, { optIn: false });
});
test('AC1 production path: opt-in then opt-out through the dispatcher persist and apply to collection at once', async () => {
  const t = diagnosticsTable();
  assert.deepEqual(await invoke(t.handlers, 'diagnostics.consent', {}), { schemaVersion: 1, optIn: false, collectingThisSession: false });
  assert.deepEqual(await invoke(t.handlers, 'diagnostics.setConsent', { optIn: true }), { schemaVersion: 1, optIn: true, collectingThisSession: true });
  assert.deepEqual(await invoke(t.handlers, 'diagnostics.consent', {}), { schemaVersion: 1, optIn: true, collectingThisSession: true });
  assert.deepEqual(await invoke(t.handlers, 'diagnostics.setConsent', { optIn: false }), { schemaVersion: 1, optIn: false, collectingThisSession: false });
  assert.deepEqual(t.saved, [{ optIn: true }, { optIn: false }]);
  assert.deepEqual(t.logged.map((r) => r.event), ['consent.changed', 'consent.changed']);
});
test('AC1 production path: dispatcher + real store survive a simulated restart, and opt-out differs from never-opted on disk', async () => {
  const dir = await tempDir();
  try {
    const first = diagnosticsTable({ initial: store.loadConsent(dir), save: (c) => store.saveConsent(dir, c) });
    await invoke(first.handlers, 'diagnostics.setConsent', { optIn: true });
    const relaunch = store.loadConsent(dir);
    assert.deepEqual(relaunch, { optIn: true });
    assert.notEqual(diagnostics.crashCollectionSettings(relaunch, {}), null, 'the next launch collects');
    const second = diagnosticsTable({ initial: relaunch, save: (c) => store.saveConsent(dir, c) });
    assert.deepEqual(await invoke(second.handlers, 'diagnostics.setConsent', { optIn: false }),
      { schemaVersion: 1, optIn: false, collectingThisSession: false });
    assert.equal(diagnostics.crashCollectionSettings(store.loadConsent(dir), {}), null, 'the launch after opt-out does not collect');
    assert.deepEqual(await readdir(dir), [store.consentFileName]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC1 + AC2 failures: a store failure is logged redacted and refused to the renderer with no detail', async () => {
  const [, fsError] = errorTable()[2];
  const t = diagnosticsTable({ save: () => { throw fsError; } });
  await assert.rejects(invoke(t.handlers, 'diagnostics.setConsent', { optIn: true }), (error) => {
    assert.equal(error.message, 'capability refused'); assert.deepEqual(leaks(rawText(error)), []); return true;
  });
  assert.deepEqual(t.logged, [{ ts: '2026-10-25T12:00:00.000Z', event: 'consent.save-failed', errorName: 'Error', errorCode: 'ENOENT' }]);
  assert.deepEqual(await invoke(t.handlers, 'diagnostics.consent', {}), { schemaVersion: 1, optIn: false, collectingThisSession: false },
    'a failed save never claims the new state');
});
test('AC1 unavailable host: without a diagnostics cipher both channels refuse, so the toggle shows unavailable (not a fake opt-out)', async () => {
  const compose = (available, saved) => diagnostics.startPrivateDiagnostics({ proc: { on: () => {} }, consent: { optIn: false }, extra: build,
    available, save: (consent) => { saved.push(consent); }, sink: () => {}, appendCrash: () => {}, exit: () => {} });
  const saved = [], down = compose(false, saved);
  await assert.rejects(invoke({ ...nativeBoundary, ...down.handlers }, 'diagnostics.consent', {}), /capability refused/,
    'a host whose consent can never be saved does not report a settable opted-out state');
  await assert.rejects(invoke({ ...nativeBoundary, ...down.handlers }, 'diagnostics.setConsent', { optIn: true }), /capability refused/);
  assert.deepEqual(saved, []); assert.equal(down.collecting(), false);
  const up = compose(true, saved);
  assert.deepEqual(await invoke({ ...nativeBoundary, ...up.handlers }, 'diagnostics.consent', {}), { schemaVersion: 1, optIn: false, collectingThisSession: false });
});
/** Runs the PRODUCTION toggle script (src/renderer/diagnostics.js, verbatim) in a vm context whose bridge is the production
 * dispatcher over `handlers`. Each status write snapshots what the toggle shows; waits are on that write, bounded and named. */
async function loadConsentUi(handlers) {
  const source = await readFile(new URL('src/renderer/diagnostics.js', root), 'utf8');
  const renders = [], calls = []; let onRender = () => {}, text = '';
  const box = { checked: false, disabled: false, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
  const status = { get textContent() { return text; },
    set textContent(value) { text = value; renders.push({ text, disabled: box.disabled, checked: box.checked }); onRender(); } };
  // structuredClone stands in for Electron IPC serialization (a vm-realm object would otherwise fail the prototype check).
  const bridge = Object.freeze({ invoke: (channel, payload) => { calls.push(channel); return invoke(handlers, channel, structuredClone(payload)); } });
  vm.runInNewContext(source, { window: { msgr: bridge },
    document: { getElementById: (id) => ({ 'diagnostics-opt-in': box, 'diagnostics-status': status })[id] ?? null } });
  const rendered = (n) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for: diagnostics toggle render ${n}`)), 5000);
    onRender = () => { if (renders.length >= n) { clearTimeout(timer); resolve(renders.slice()); } }; onRender();
  });
  return { box, renders, calls, rendered };
}
test('AC1 unavailable host, renderer: the production toggle is disabled and reads unavailable when the consent read is refused', async () => {
  const compose = (available) => diagnostics.startPrivateDiagnostics({ proc: { on: () => {} }, consent: { optIn: false }, extra: build,
    available, save: () => {}, sink: () => {}, appendCrash: () => {}, exit: () => {} });
  const down = await loadConsentUi({ ...nativeBoundary, ...compose(false).handlers });
  assert.deepEqual(await down.rendered(1), [{ text: 'The diagnostics setting is unavailable.', disabled: true, checked: false }],
    'a host whose consent can never be saved shows the setting as unavailable, never a settable opted-out toggle');
  assert.deepEqual(down.calls, ['diagnostics.consent'], 'nothing is ever sent to setConsent on an unavailable host');
  const up = await loadConsentUi({ ...nativeBoundary, ...compose(true).handlers });
  assert.deepEqual(await up.rendered(1), [{ text: 'Crash reports are off.', disabled: false, checked: false }],
    'the same script on an available host stays enabled (the disabled state is the refusal, not a default)');
});
test('AC2 across errors: any throwing handler reaches the renderer only as the generic refusal', async () => {
  for (const [label, error] of errorTable()) {
    const handlers = { ...diagnosticsTable().handlers, 'boundary.status': () => { throw error; } };
    await assert.rejects(invoke(handlers, 'boundary.status', {}), (refused) => {
      assert.equal(refused.message, 'capability refused', label); assert.deepEqual(leaks(rawText(refused)), [], label); return true;
    });
  }
});
test('AC1 hostile requests: malformed diagnostics payloads fail closed and never reach the store', async () => {
  const t = diagnosticsTable();
  for (const payload of [{ optIn: 'yes' }, { optIn: 1 }, {}, { optIn: true, upload: true }, null, [true],
    JSON.parse('{"__proto__":{"optIn":true}}'), Object.create({ optIn: true })]) {
    await assert.rejects(invoke(t.handlers, 'diagnostics.setConsent', payload), /capability refused/, inspect(payload));
  }
  const accessor = Object.defineProperty({}, 'optIn', { enumerable: true, get: () => true });
  await assert.rejects(invoke(t.handlers, 'diagnostics.setConsent', accessor), /capability refused/, 'accessor property');
  await assert.rejects(invoke(t.handlers, 'diagnostics.consent', { optIn: true }), /capability refused/);
  assert.deepEqual(t.saved, []);
});

// Controlled crashes: a real process running the production wiring dies holding every canary; the test waits on that
// process's own exit (bounded, named) and then scans every artifact it left in its profile directory.
const crashChild = fileURLToPath(new URL('test/fixtures/diagnostics/crash-child.mjs', root));
function runCrashChild(profile, mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [crashChild, profile, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`timed out waiting for: crash child (${mode}) to exit`)); }, 30000);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
}
/** Every file the crash left in the profile, as relative path -> text. */
async function artifacts(dir) {
  const found = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) { const path = join(e.parentPath ?? e.path, e.name); found[path.slice(dir.length + 1)] = await readFile(path, 'utf8'); }
  }
  return found;
}
const crashFile = join(store.crashDirName, store.crashFileName);
const records = (text) => text.trim().split('\n').map((line) => JSON.parse(line.startsWith('msgr-diagnostics-v1:') ? cipher.decrypt(line) : line));
const withoutTs = ({ ts, ...rest }) => { assert.match(ts, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/); return rest; };
const build = { appVersion: '0.1.0', platform: process.platform, arch: process.arch };

test('AC2 controlled crash: opted in, a real crash holding every canary leaves only redacted crash records and logs', async () => {
  const dir = await tempDir();
  try {
    store.saveConsent(dir, { optIn: true });
    const run = await runCrashChild(dir, 'seeded');
    assert.equal(run.code, 1, `the uncaught exception exits(1): ${run.stdout}`);
    assert.deepEqual(JSON.parse(run.stdout), { held: markers.length, collecting: true }, 'every canary was live in memory at the crash');
    const files = await artifacts(dir);
    assert.deepEqual(Object.keys(files).sort(), [crashFile, store.consentFileName].sort(), 'no minidump or other artifact exists');
    for (const [file, text] of Object.entries(files)) assert.deepEqual(leaks(text), [], file);
    const extra = diagnostics.crashExtra(build);
    assert.deepEqual(records(files[crashFile]).map(withoutTs), [
      { event: 'renderer.gone', errorName: null, errorCode: null, processType: 'renderer', reason: 'crashed', exitCode: 11, extra },
      { event: 'child.gone', errorName: null, errorCode: null, processType: 'Utility', reason: 'oom', exitCode: -1, extra },
      { event: 'main.unhandled-rejection', errorName: 'TypeError', errorCode: null, processType: 'main', reason: null, exitCode: null, extra },
      { event: 'main.uncaught-exception', errorName: 'Error', errorCode: 'ENOENT', processType: 'main', reason: null, exitCode: null, extra },
    ]);
    assert.deepEqual(leaks(run.stderr), [], 'the crash log lines carry no canary');
    assert.deepEqual(records(run.stderr).map((r) => r.event), ['main.unhandled-rejection', 'main.uncaught-exception']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC1 controlled crash: default-off and a live opt-out write no crash artifact; a live opt-in collects at once', async () => {
  for (const [label, seed, mode, collecting] of [['never configured', null, 'seeded', false], ['opted out live', true, 'toggle-off', false],
    ['opted in live', false, 'toggle-on', true]]) {
    const dir = await tempDir();
    try {
      if (seed !== null) store.saveConsent(dir, { optIn: seed });
      const run = await runCrashChild(dir, mode);
      assert.equal(run.code, 1, label); assert.equal(JSON.parse(run.stdout).collecting, collecting, label);
      const files = await artifacts(dir);
      assert.deepEqual(Object.keys(files).sort(), (collecting ? [crashFile, store.consentFileName] : seed === null ? [] : [store.consentFileName]).sort(), label);
      if (collecting) assert.equal(records(files[crashFile]).length, 4, label);
      for (const text of [...Object.values(files), run.stderr]) assert.deepEqual(leaks(text), [], label);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
test('AC2 crash store: records are single-line, owner-only and bounded so a crash loop cannot grow it without limit', async () => {
  const dir = await tempDir();
  try {
    for (const bad of ['', 'a\nb', 'a\rb']) assert.throws(() => store.appendCrashRecord(dir, bad), /invalid crash record/);
    const line = JSON.stringify(diagnostics.crashRecord('renderer.gone', { type: 'renderer', reason: 'crashed', exitCode: 1 }, undefined, build));
    // Sized on the SEALED line the store actually writes (ciphertext + newline), so the loop stops just past the cap.
    const sealedLine = Buffer.byteLength(cipher.encrypt(line)) + 1;
    for (let i = 0; i < Math.ceil(store.crashStoreMaxBytes / sealedLine) + 2; i += 1) store.appendCrashRecord(dir, line);
    const text = await readFile(join(dir, crashFile), 'utf8');
    assert.ok(Buffer.byteLength(text) <= store.crashStoreMaxBytes); assert.ok(records(text).length > 1);
    assert.ok(Buffer.byteLength(text) > store.crashStoreMaxBytes - sealedLine, 'the loop genuinely reached the cap (not a vacuous bound)');
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(dir, crashFile))).mode & 0o077, 0); assert.equal((await stat(join(dir, store.crashDirName))).mode & 0o077, 0);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC2 crash store: a record that cannot fit is dropped before any stored line is read or decrypted', async () => {
  const dir = await tempDir();
  try {
    let decrypts = 0;
    const counting = Object.freeze({ encrypt: (text) => cipher.encrypt(text), decrypt: (text) => { decrypts += 1; return cipher.decrypt(text); } });
    const line = JSON.stringify(diagnostics.crashRecord('renderer.gone', { type: 'renderer', reason: 'crashed', exitCode: 1 }, undefined, build));
    const sealedLine = Buffer.byteLength(cipher.encrypt(line)) + 1, stored = Math.floor(store.crashStoreMaxBytes / sealedLine);
    await mkdir(join(dir, store.crashDirName), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, crashFile), Array.from({ length: stored }, () => cipher.encrypt(line)).join('\n') + '\n', { mode: 0o600 });
    const full = await readFile(join(dir, crashFile), 'utf8');
    assert.ok(Buffer.byteLength(full) + sealedLine > store.crashStoreMaxBytes, 'the store is full for one more record');
    rawStore.appendCrashRecord(dir, line, counting);
    assert.equal(decrypts, 0, 'a full store is not read and decrypted on every crash');
    assert.equal(await readFile(join(dir, crashFile), 'utf8'), full, 'nothing is written past the cap');
    // A record that fits still authenticates EVERY stored line first (a migration must finish before append).
    await writeFile(join(dir, crashFile), cipher.encrypt(line) + '\n' + cipher.encrypt(line) + '\n');
    rawStore.appendCrashRecord(dir, line, counting);
    assert.equal(decrypts, 2); assert.equal(records(await readFile(join(dir, crashFile), 'utf8')).length, 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Absence scan over the production main process: no network or analytics path exists, so with default settings
// there is nothing that COULD send an analytics/crash request (not merely a request that happens to fail).
const networkPatterns = [/\bnet\.(request|fetch)\b/, /\bfetch\s*\(/, /\bhttps?\.(request|get)\b/, /from ['"](node:)?https?['"]/,
  /\bsubmitURL\b/, /uploadToServer\s*:\s*true/, /setUploadToServer/, /import[^;]*\b(analytics|telemetry|sentry|segment|mixpanel)\b/i,
  // MSGR-11.59-DESKTOP N1: the global WebSocket needs no import, so a socket constructor is its own pattern.
  /\bnew\s+WebSocket\b/];
const networkHits = (text) => networkPatterns.filter((p) => p.test(text)).map(String);
test('AC1 no request: the scan catches a planted network or upload call (not vacuous)', () => {
  for (const planted of ["net.request('https://x')", "await fetch('https://x')", "https.request(opts)", "import https from 'node:https'",
    "crashReporter.start({ submitURL: 'https://x', uploadToServer: true })", "import { init } from 'analytics'",
    // MSGR-11.59 N1: no earlier pattern matched a socket constructor. The fix IS this scan, so the overlaid pre-fix run
    // (fixtures/provisioning/prefix-red-msgr-11-59.mjs) cannot show it red; the gap is the base pattern list itself.
    "new WebSocket('wss://x')"]) {
    assert.notDeepEqual(networkHits(planted), [], planted);
  }
});
// The one reviewed network path is MSGR-16.17-DESKTOP's signed-update boundary: a main-process https GET of the
// operator-configured update feed and artifact only (an unconfigured build, the default, never touches the network:
// test/release-config.test.mjs). It is pinned to exactly its known hits, so any other network, upload or analytics
// call anywhere in the main process still fails, and no diagnostics module may reach it. The second reviewed path is
// MSGR-12.6-DESKTOP's device link: link-ports' main-process https PUT /v1/devices/link to the server origin from
// dist/server-config.json only (unconfigured by default: no request). The third is MSGR-12.9-DESKTOP's unlink-ports
// (DELETE /v1/devices/:id and the 401 probe, same origin, only while linked). The fourth is MSGR-14.10-DESKTOP's
// attachment-ports signedTransfer (a bare https PUT/GET of ciphertext to the server-minted signed URL, no credential).
// The fifth is MSGR-14.16-DESKTOP's link-preview-ports (the sending computer's https GET of the page a user explicitly asked
// to preview, every hop's address validated first, no credential). MSGR-11.59-DESKTOP N1: the two main-process sockets are
// reviewed paths too: link-ports socketChannel's provisioning wss socket (MSGR-12.6-DESKTOP, to the configured origin only)
// and unlink-ports' authenticated wss /v1/websocket watcher (MSGR-12.9 / 12.12-DESKTOP, only while linked); each module's
// one `new WebSocket` is part of its pin. All are pinned to exactly their known hits.
const updateNetwork = Object.freeze({ updater: [String(networkPatterns[1])], 'update-ports': [String(networkPatterns[3])],
  'link-ports': [String(networkPatterns[3]), String(networkPatterns[8])],
  'unlink-ports': [String(networkPatterns[3]), String(networkPatterns[8])], 'attachment-ports': [String(networkPatterns[3])],
  'link-preview-ports': [String(networkPatterns[3])] });
test('AC1 no request: the compiled main process and its sources contain no network, upload or analytics call', async () => {
  const files = [];
  for (const [dir, ext] of [['src/main/', '.ts'], ['dist/main/', '.js']]) {
    for (const name of await readdir(new URL(dir, root))) if (name.endsWith(ext)) files.push(dir + name);
  }
  assert.ok(files.includes('dist/main/diagnostics.js') && files.includes('src/main/main.ts'), 'the scan saw the production files');
  for (const file of files) {
    const module = file.replace(/^.*\//, '').replace(/\.(ts|js)$/, '');
    assert.deepEqual(networkHits(await readFile(new URL(file, root), 'utf8')), updateNetwork[module] ?? [], file);
  }
  for (const file of ['src/main/diagnostics.ts', 'src/main/diagnostics-store.ts', 'src/main/diagnostics-crypto.ts']) {
    assert.doesNotMatch(await readFile(new URL(file, root), 'utf8'), /update-ports|updater|update-boundary|link-ports|link-boundary|provisioning/,
      `${file} never reaches the update or link network path`);
  }
});
// Crashpad minidumps are memory snapshots no builder can scrub, so the production main process never starts them.
const dumpPatterns = [/\bcrashReporter\s*\./, /import\s*\{[^}]*\bcrashReporter\b[^}]*\}\s*from\s*['"]electron['"]/, /\bminidump\b.*\bstart/i];
const dumpHits = (text) => dumpPatterns.filter((p) => p.test(text)).map(String);
test('AC2 no memory dumps: the scan catches a planted crashReporter start, and the main process contains none', async () => {
  for (const planted of ['crashReporter.start({ uploadToServer: false })', "import { app, crashReporter } from 'electron';"]) {
    assert.notDeepEqual(dumpHits(planted), [], planted);
  }
  for (const file of ['src/main/main.ts', 'src/main/diagnostics.ts', 'dist/main/main.js', 'dist/main/diagnostics.js']) {
    assert.deepEqual(dumpHits(await readFile(new URL(file, root), 'utf8')), [], file);
  }
});

test('UI: the renderer toggle uses only the reviewed bridge channels and loads as a bundled script under the CSP', async () => {
  const script = await readFile(new URL('src/renderer/diagnostics.js', root), 'utf8');
  const used = [...script.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(used)], ['diagnostics.consent', 'diagnostics.setConsent']);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|innerHTML|outerHTML|eval|Function|import)\b/);
  const html = await readFile(new URL('src/renderer/index.html', root), 'utf8');
  assert.match(html, /<script src="\.\/diagnostics\.js"><\/script>/);
  // The bundled scripts are exactly this toggle, the MSGR-16.17-DESKTOP update UI, the MSGR-12.6-DESKTOP link
  // screen, the MSGR-12.9-DESKTOP Linked devices settings, the MSGR-12.10-DESKTOP linked-state footer and the
  // MSGR-12.12-DESKTOP delivery status, the MSGR-12.7-DESKTOP Conversations region and the authority-free
  // MSGR-13.1-DESKTOP workspace UI state, the MSGR-13.2-DESKTOP chat list and the MSGR-13.3-DESKTOP search, the
  // MSGR-13.8-DESKTOP columns, the MSGR-13.4-DESKTOP chat folders and the authority-free MSGR-13.10-DESKTOP transcript
  // position and the MSGR-13.6-DESKTOP message requests, the MSGR-14.1-DESKTOP composer and the MSGR-14.3-DESKTOP typing
  // indicator, the MSGR-14.11-DESKTOP image viewer and the bridge-free MSGR-14.4-DESKTOP quote picker, and the
  // MSGR-12.13-DESKTOP onboarding and the MSGR-14.12-DESKTOP inline GIF player and the MSGR-14.16-DESKTOP link preview, all external.
  assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).sort(),
    // MSGR-14.7-DESKTOP: the Delete for me confirm script.
    // MSGR-15.7-DESKTOP: the Block / Unblock script.
    // MSGR-16.12-DESKTOP: the Settings list, Appearance / Privacy, the generated license list and release notes and Help and About.
    // MSGR-16.5-DESKTOP: appearance.js, the per-device appearance.
    // MSGR-15.9-DESKTOP: the Call control and the call card (call.js, sorted after MSGR-15.14-DESKTOP's call-settings.js).
    ['<script src="./about.js" defer>', '<script src="./appearance.js" defer>', '<script src="./block.js" defer>', '<script src="./call-settings.js" defer>', '<script src="./call.js" defer>', '<script src="./chats.js" defer>', '<script src="./compose.js" defer>',
      // MSGR-18.3-DESKTOP: the contact profile in the details panel.
      '<script src="./contact-profile.js" defer>', '<script src="./conversation-video.js" defer>', '<script src="./delete.js" defer>', '<script src="./delivery.js" defer>', '<script src="./diagnostics.js">',
      // MSGR-14.28-DESKTOP: the authority-free emoji-only row tagging script.
      '<script src="./emoji-only.js" defer>', '<script src="./folders.js" defer>', '<script src="./footer.js" defer>',
      // MSGR-15.3-DESKTOP: New group and the details panel's group info.
      '<script src="./gif.js" defer>', '<script src="./group-invite.js" defer>', '<script src="./groups-add.js" defer>', '<script src="./groups-members.js" defer>', '<script src="./groups.js" defer>', '<script src="./licenses.js" defer>', '<script src="./link.js" defer>', '<script src="./multichat.js" defer>', '<script src="./onboarding.js" defer>', '<script src="./pins.js" defer>',
      // MSGR-27.3-DESKTOP: the authority-free keyboard half of the shared press style (sorted before preview.js).
      '<script src="./press.js" defer>', '<script src="./preview.js" defer>',
      // MSGR-16.1-DESKTOP: the Settings > Privacy script; MSGR-15.1-DESKTOP: the own-profile editor (onboarding step 2 and Settings > Profile), sorted before profile.js.
      '<script src="./privacy.js" defer>', '<script src="./profile-edit.js" defer>', '<script src="./profile.js" defer>', '<script src="./quote.js" defer>', '<script src="./reactions.js" defer>', '<script src="./release-notes.js" defer>', '<script src="./requests.js" defer>', '<script src="./safety.js" defer>',
      // MSGR-33.11-DESKTOP: the screenshot requirement's locked-chat card, peer banner and switches (sorted between safety.js and search.js).
      '<script src="./screenshot-lock.js" defer>', '<script src="./search.js" defer>', '<script src="./settings-nav.js" defer>', '<script src="./settings-sections.js" defer>', '<script src="./settings.js" defer>',
      // MSGR-33.8-DESKTOP: the authority-free screenshot dot component (sorted between settings.js and sounds-settings.js).
      '<script src="./shots-dot.js" defer>',
      // MSGR-20.3-DESKTOP: the message sounds script; MSGR-20.6-DESKTOP: its Settings > Sounds checkbox (sorted before it).
      '<script src="./sounds-settings.js" defer>', '<script src="./sounds.js" defer>',
      // MSGR-23.4-DESKTOP: the Stories list and its Settings > Privacy switch.
      '<script src="./stories.js" defer>', '<script src="./story-compose.js" defer>', '<script src="./story-media.js" defer>', '<script src="./story-viewer.js" defer>', // MSGR-23.20-DESKTOP: New story (stories.post); MSGR-23.13-DESKTOP: the story viewer
      // MSGR-14.9-DESKTOP: the disappearing-message timer script.
      // MSGR-34.3-DESKTOP: the authority-free time-gap separator placement (sorted between sync.js and timer.js).
      '<script src="./sync.js" defer>', '<script src="./time-gaps.js" defer>', '<script src="./timer.js" defer>', '<script src="./toasts.js" defer>', '<script src="./transcript.js" defer>', '<script src="./typing.js" defer>', '<script src="./ui.js" defer>', '<script src="./update-offer.js" defer>', '<script src="./update.js" defer>',
      // MSGR-16.4-DESKTOP: Settings > Username.
      // MSGR-30.3-DESKTOP: the authority-free verified badge component (sorted between username.js and viewer.js).
      '<script src="./username.js" defer>', '<script src="./verified-badge.js" defer>', '<script src="./viewer.js" defer>',
      // MSGR-14.24-DESKTOP: received voice-note playback controls.
      '<script src="./voice-record.js" defer>', '<script src="./voice.js" defer>'],
    'exactly the reviewed bundled scripts, including MSGR-19.3-DESKTOP toasts, all external');
  assert.doesNotMatch(html, /<script>|<script[^>]*>[^<]+<\/script>|\son[a-z]+=/);
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const directive of ["default-src 'none'", "script-src 'self'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(csp.split('; ').includes(directive), directive);
  }
  assert.ok(csp.split('; ').includes("media-src 'self' blob:"));
  assert.doesNotMatch(csp.replace(/(?:img|media)-src 'self' blob:/g, ''), /unsafe|https?:|\*|data:|blob:/);
});
test('UI: the consent disclosure names every kind of fact a crash record holds, and only those', async () => {
  const html = await readFile(new URL('src/renderer/index.html', root), 'utf8');
  const disclosure = html.match(/<section class="diagnostics"[^]*?<p>([^<]+)<\/p>/)[1];
  // crashRecord(): error type/code (errorName, errorCode), the gone process and its exit (processType, reason,
  // exitCode) and the build facts in extra (appVersion, platform, arch).
  assert.deepEqual(Object.keys(diagnostics.crashRecord('renderer.gone', {}, undefined, {})),
    ['ts', 'event', 'errorName', 'errorCode', 'processType', 'reason', 'exitCode', 'extra']);
  assert.deepEqual(Object.keys(diagnostics.crashExtra(build)), ['appVersion', 'platform', 'arch']);
  assert.doesNotMatch(disclosure, /only error types and codes/, 'the disclosure must not understate the record');
  for (const fact of ['error type and code', 'which part of the app stopped and how it exited', 'app version and platform',
    'never messages, names or files', 'never uploaded']) assert.ok(disclosure.includes(fact), fact);
});

const contract = await readFile(new URL('contracts/msgr-16-15-desktop.yaml', root), 'utf8');
const listed = (name, indent = '    ') => [...(contract.match(new RegExp(`^${indent}${name}:\\n((?:${indent}- .*\\n)+)`, 'm'))?.[1] ?? '')
  .matchAll(/- (\S+)/g)].map((m) => m[1]);
test('contract: the record states the exact log-record and crash-extra fields the production builders emit', () => {
  assert.deepEqual(listed('logRecordFields', '  '), Object.keys(diagnostics.redactedRecord('consent.changed')));
  assert.deepEqual(listed('crashExtraFields', '  '), Object.keys(diagnostics.crashExtra({ appVersion: '1.2.3', platform: 'linux', arch: 'x64' })));
  assert.deepEqual(listed('crashRecordFields', '  '), Object.keys(diagnostics.crashRecord('renderer.gone', {}, undefined, {})));
  for (const flag of ['uploadToServer: false', 'memoryDumps: false', 'crashReporter: false']) assert.match(contract, new RegExp(`^  ${flag}$`, 'm'));
  assert.deepEqual(Object.keys(diagnostics.crashCollectionSettings({ optIn: true }, {})), ['uploadToServer', 'memoryDumps', 'crashReporter', 'extra']);
});
test('contract: the record lists the diagnostics capabilities, which with MSGR-12.1, MSGR-16.17 and MSGR-12.6 cover the whole registry', async () => {
  assert.match(contract, /^key: MSGR-16\.15-DESKTOP$/m);
  assert.deepEqual(listed('capabilities'), ['diagnostics.consent', 'diagnostics.setConsent']);
  // Every record read below goes through own(), so the coverage check at the end names no feature (no shared line).
  const ownedLists = [listed('capabilities')];
  const own = (list) => (ownedLists.push(list), list);
  assert.match(contract, /registrationApi: false\n/); assert.match(contract, /recoveryKeyApi: false\n/);
  assert.deepEqual(listed('fields'), Object.keys(capabilities['diagnostics.consent'].response));
  const base = await readFile(new URL('contracts/msgr-12-1-desktop.yaml', root), 'utf8');
  const baseList = own([...base.match(/^  exposedSurface:\n    capabilities:\n((?:    - .*\n)+)/m)[1].matchAll(/- (\S+)/g)].map((m) => m[1]));
  const update = await readFile(new URL('contracts/msgr-16-17-desktop.yaml', root), 'utf8');
  const updateList = own([...(update.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const link = await readFile(new URL('contracts/msgr-12-6-desktop.yaml', root), 'utf8');
  const linkList = own([...(link.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const unlink = await readFile(new URL('contracts/msgr-12-9-desktop.yaml', root), 'utf8');
  const unlinkList = own([...(unlink.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const idle = await readFile(new URL('contracts/msgr-12-10-desktop.yaml', root), 'utf8');
  const idleList = own([...(idle.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const delivery = await readFile(new URL('contracts/msgr-12-12-desktop.yaml', root), 'utf8');
  const deliveryList = own([...(delivery.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const sync = await readFile(new URL('contracts/msgr-12-7-desktop.yaml', root), 'utf8');
  const syncList = own([...(sync.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const collection = await readFile(new URL('contracts/msgr-11-126-desktop.yaml', root), 'utf8');
  const collectionList = own([...(collection.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(collectionList, ['sync.conversations']);
  const chats = await readFile(new URL('contracts/msgr-13-2-desktop.yaml', root), 'utf8');
  const chatsList = own([...(chats.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const search = await readFile(new URL('contracts/msgr-13-3-desktop.yaml', root), 'utf8');
  const searchList = own([...(search.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const layout = await readFile(new URL('contracts/msgr-13-8-desktop.yaml', root), 'utf8');
  const layoutList = own([...(layout.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const folders = await readFile(new URL('contracts/msgr-13-4-desktop.yaml', root), 'utf8');
  const foldersList = own([...(folders.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const folderUndo = await readFile(new URL('contracts/msgr-13-5-desktop.yaml', root), 'utf8');
  const folderUndoList = own([...(folderUndo.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const requests = await readFile(new URL('contracts/msgr-13-6-desktop.yaml', root), 'utf8');
  const requestsList = own([...(requests.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const messages = await readFile(new URL('contracts/msgr-14-1-desktop.yaml', root), 'utf8');
  const messagesList = own([...(messages.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const attachments = await readFile(new URL('contracts/msgr-14-10-desktop.yaml', root), 'utf8');
  const attachmentsList = own([...(attachments.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const video = await readFile(new URL('contracts/conversation-video-capabilities.yaml', root), 'utf8');
  const videoList = own([...(video.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const thumbs = await readFile(new URL('contracts/msgr-14-20-desktop.yaml', root), 'utf8');
  const thumbsList = own([...(thumbs.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const viewer = await readFile(new URL('contracts/msgr-14-11-desktop.yaml', root), 'utf8');
  const viewerList = own([...(viewer.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const animation = await readFile(new URL('contracts/msgr-14-12-desktop.yaml', root), 'utf8');
  const animationList = own([...(animation.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const links = await readFile(new URL('contracts/msgr-14-15-desktop.yaml', root), 'utf8');
  const linksList = own([...(links.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const typing = await readFile(new URL('contracts/msgr-14-3-desktop.yaml', root), 'utf8');
  const typingList = own([...(typing.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const receipts = await readFile(new URL('contracts/msgr-14-2-desktop.yaml', root), 'utf8');
  const receiptsList = own([...(receipts.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const edit = await readFile(new URL('contracts/msgr-14-6-desktop.yaml', root), 'utf8');
  const editList = own([...(edit.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const safety = await readFile(new URL('contracts/msgr-15-2-desktop.yaml', root), 'utf8');
  const safetyList = own([...(safety.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const onboarding = await readFile(new URL('contracts/msgr-12-13-desktop.yaml', root), 'utf8');
  const onboardingList = own([...(onboarding.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const actions = await readFile(new URL('contracts/msgr-13-7-desktop.yaml', root), 'utf8');
  const actionsList = own([...(actions.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const preview = await readFile(new URL('contracts/msgr-14-16-desktop.yaml', root), 'utf8');
  const previewList = own([...(preview.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const reactions = await readFile(new URL('contracts/msgr-14-5-desktop.yaml', root), 'utf8');
  const reactionsList = own([...(reactions.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const pins = await readFile(new URL('contracts/msgr-14-8-desktop.yaml', root), 'utf8');
  const pinsList = own([...(pins.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const timers = await readFile(new URL('contracts/msgr-14-9-desktop.yaml', root), 'utf8');
  const timersList = own([...(timers.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const report = await readFile(new URL('contracts/msgr-15-8-desktop.yaml', root), 'utf8');
  const reportList = own([...(report.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const deletes = await readFile(new URL('contracts/msgr-14-7-desktop.yaml', root), 'utf8');
  const deleteList = own([...(deletes.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const username = await readFile(new URL('contracts/msgr-16-4-desktop.yaml', root), 'utf8');
  const usernameList = own([...(username.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const block = await readFile(new URL('contracts/msgr-15-7-desktop.yaml', root), 'utf8');
  const blockList = own([...(block.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-16.12-DESKTOP: Settings > Help and About.
  const about = await readFile(new URL('contracts/msgr-16-12-desktop.yaml', root), 'utf8');
  const aboutList = own([...(about.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-16.9-DESKTOP: Settings > Secure backups (read-only).
  const backups = await readFile(new URL('contracts/msgr-16-9-desktop.yaml', root), 'utf8');
  const backupsList = own([...(backups.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-16.5-DESKTOP: the per-device appearance.
  const appearance = await readFile(new URL('contracts/msgr-16-5-desktop.yaml', root), 'utf8');
  const appearanceList = own([...(appearance.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-14.24-DESKTOP: received voice-note playback.
  const voice = await readFile(new URL('contracts/msgr-14-24-desktop.yaml', root), 'utf8');
  const voiceList = own([...(voice.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const recording = await readFile(new URL('contracts/msgr-14-13-desktop.yaml', root), 'utf8');
  const recordList = own([...(recording.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-23.4-DESKTOP: the Stories list and its local switch.
  const stories = await readFile(new URL('contracts/msgr-23-4-desktop.yaml', root), 'utf8');
  const storiesList = own([...(stories.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-23.20-DESKTOP: posting a text story to My story, right after the Stories list's channels.
  const storyPost = await readFile(new URL('contracts/msgr-23-20-desktop.yaml', root), 'utf8');
  const storyPostList = own([...(storyPost.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(storyPostList, ['stories.post']);
  // MSGR-23.22-DESKTOP: the story custom lists, right after posting.
  const storyMedia = await readFile(new URL('contracts/story-media-capabilities.yaml', root), 'utf8');
  const storyMediaList = own([...(storyMedia.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(storyMediaList, ['stories.postMedia', 'stories.ownMedia']);
  const storyLists = await readFile(new URL('contracts/msgr-23-22-desktop.yaml', root), 'utf8');
  const storyListsList = own([...(storyLists.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(storyListsList, ['stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList']);
  const storyGroupsList = own([...((await readFile(new URL('contracts/msgr-23-10-desktop.yaml', root), 'utf8')).match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1])); // MSGR-23.10-DESKTOP
  assert.deepEqual(storyGroupsList, ['stories.groupAudiences', 'stories.groupAudience']);
  // MSGR-16.1-DESKTOP: the Privacy screen.
  const privacy = await readFile(new URL('contracts/msgr-16-1-desktop.yaml', root), 'utf8');
  const privacyList = own([...(privacy.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-19.6-DESKTOP: the in-window reaction notification feed.
  const notify = await readFile(new URL('contracts/msgr-19-6-desktop.yaml', root), 'utf8');
  const notifyList = own([...(notify.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  const profiles = await readFile(new URL('contracts/msgr-15-18-desktop.yaml', root), 'utf8');
  const profilesList = own([...(profiles.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  // MSGR-15.1-DESKTOP: the own-profile editor's three channels.
  const profileEdit = await readFile(new URL('contracts/msgr-15-1-desktop.yaml', root), 'utf8');
  const profileEditList = own([...(profileEdit.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(profileEditList, ['profiles.editView', 'profiles.editSave', 'profiles.pickPicture']);
  // MSGR-15.3-DESKTOP: creating a group and a group chat's info / edit.
  const groups = await readFile(new URL('contracts/msgr-15-3-desktop.yaml', root), 'utf8');
  const groupsList = own([...(groups.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(groupsList, ['groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit']);
  // MSGR-15.4-DESKTOP: a group's members, roles, permissions and Leave.
  const groupMembers = await readFile(new URL('contracts/msgr-15-4-desktop.yaml', root), 'utf8');
  const groupMembersList = own([...(groupMembers.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(groupMembersList, ['groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave']);
  // MSGR-33.5-DESKTOP: disbanding a group, last in the registry.
  const groupDisband = await readFile(new URL('contracts/msgr-33-5-desktop.yaml', root), 'utf8');
  const groupDisbandList = own([...(groupDisband.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(groupDisbandList, ['groups.disband']);
  // MSGR-15.6-DESKTOP: Add members' people and Confirm, appended after groups.disband.
  const groupAdd = await readFile(new URL('contracts/msgr-15-6-desktop.yaml', root), 'utf8');
  const groupAddList = own([...(groupAdd.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(groupAddList, ['groups.addCandidates', 'groups.addMembers']);
  // MSGR-15.5-DESKTOP: invite links, approval and joining by link.
  const groupInvite = await readFile(new URL('contracts/msgr-15-5-desktop.yaml', root), 'utf8');
  const groupInviteList = own([...(groupInvite.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(groupInviteList, ['groups.invite', 'groups.inviteSet', 'groups.inviteApproval', 'groups.approve', 'groups.refuse', 'groups.join']);
  // MSGR-15.14-DESKTOP: Settings > Calls' device pickers, appended after them.
  const callsRecord = await readFile(new URL('contracts/msgr-15-14-desktop.yaml', root), 'utf8');
  const callsList = own([...(callsRecord.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(callsList, ['calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  const shotsRecord = await readFile(new URL('contracts/msgr-33-11-desktop.yaml', root), 'utf8'); // MSGR-33.11-DESKTOP: the screenshot requirement's two channels
  const shotsList = own([...(shotsRecord.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(shotsList, ['screenshots.status', 'screenshots.set']);
  // MSGR-23.13-DESKTOP: the story viewer's five channels.
  const storyViewer = await readFile(new URL('contracts/msgr-23-13-desktop.yaml', root), 'utf8');
  const storyViewerList = own([...(storyViewer.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(storyViewerList, ['stories.open', 'stories.view', 'stories.markViewed', 'stories.media', 'stories.openLink']);
  const storyReplyRecord = await readFile(new URL('contracts/msgr-23-7-desktop.yaml', root), 'utf8'); // MSGR-23.7-DESKTOP: replying to / reacting to a story
  assert.deepEqual(own([...(storyReplyRecord.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1])), ['stories.reply', 'stories.react']);
  // MSGR-23.25-DESKTOP: a video story's private playback, appended after them.
  const storyVideo = await readFile(new URL('contracts/msgr-23-25-desktop.yaml', root), 'utf8');
  assert.deepEqual(own([...(storyVideo.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1])), ['stories.video', 'stories.frame', 'stories.playback']);
  const nicknamesRecord = await readFile(new URL('contracts/msgr-18-6-desktop.yaml', root), 'utf8'); // MSGR-18.6-DESKTOP: a direct contact's private nickname
  assert.deepEqual(own([...(nicknamesRecord.match(/^  capabilities:\n((?:    - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1])), ['nicknames.status', 'nicknames.set']);
  // MSGR-15.9-DESKTOP: voice calls.
  const call = await readFile(new URL('contracts/msgr-15-9-desktop.yaml', root), 'utf8');
  const callList = own([...(call.match(/^  capabilities:\n((?:  - .*\n)+)/m)?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]));
  assert.deepEqual(callList, ['call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer']);
  assertOwnedOnce(capabilities, ownedLists);
  assert.match(contract, /uploadToServer: false\n/); assert.match(contract, /defaultOptIn: false\n/);
});
test('contract: the canary fixture digest is pinned so the proof inputs cannot drift silently', async () => {
  const digest = createHash('sha256').update(await readFile(new URL(fixturePath, root))).digest('hex');
  assert.match(contract, new RegExp(`path: ${fixturePath.replaceAll('.', '\\.')}\\n\\s+sha256: ${digest}\\n`));
  assert.deepEqual(leaks(contract), []);
});
// The encrypted-store tests (ciphertext at rest, no plaintext fallback, legacy migration) live in diagnostics-encrypted.test.mjs.
