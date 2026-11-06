// MSGR-14.20-DESKTOP AC3/AC4/AC5: the media worker's isolation and the protection's signal wiring, run rather than read.
//   - the compiled worker (dist/main/media-worker.js) in a SEPARATE OS process with the production fork options' marker-only
//     environment, through the production utilityChannel + createMediaDecoder: its parentPort branch answers, a Uint8Array
//     crosses the process boundary both ways, a kill mid-request rejects and the next request re-forks (fixtures/attachments/
//     worker-host.mjs gives Node the utilityProcess parentPort shape: it stands in for Electron's fork);
//   - bindWindow / bindScreenLock (the ONE wiring main.ts uses) over event-emitter fakes, each signal alone;
//   - the evidence bookkeeping: the probe's media phase is a required launch check (the REAL utilityProcess fork, window and
//     powerMonitor on macOS), and what no run here proves is recorded incomplete in fixtures/attachments/retained/README.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createMediaDecoder, mediaWorkerEnv, mediaWorkerForkOptions, utilityChannel } from '../dist/main/media-decoder.js';
import { bindScreenLock, bindWindow, createMediaProtection } from '../dist/main/media-protection.js';
import { jpegFixture, metadataIn } from './fixtures/attachments/exif-fixtures.mjs';
import { animatedGif, gifMetadataIn } from './fixtures/attachments/gif-fixtures.mjs';
import { requiredChecks } from './probe/evidence.mjs';

const host = new URL('./fixtures/attachments/worker-host.mjs', import.meta.url);
const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
/** A worker host process forked with the PRODUCTION fork options' environment, its stderr piped for the hang signal. */
function forkHost(mode) {
  return fork(host, [mode], { env: mediaWorkerForkOptions().env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
}
/** The ChildProcess in the UtilityProcess shape utilityChannel takes. */
const asUtility = (cp) => ({ postMessage: (m) => { cp.send(m); }, on: (event, fn) => { cp.on(event, fn); }, kill: () => cp.kill('SIGKILL') });
const exited = (cp) => cp.exitCode !== null || cp.signalCode !== null ? Promise.resolve() : once(cp, 'exit');

test('the production fork options give the worker its own service name, no stdio and ONLY the marker environment (never {}, fresh per fork)', () => {
  const a = mediaWorkerForkOptions(), b = mediaWorkerForkOptions();
  assert.deepEqual(a, { serviceName: 'msgr-media-decoder', stdio: 'ignore', env: { MSGR_MEDIA_WORKER: '1' } });
  assert.deepEqual(mediaWorkerEnv, { MSGR_MEDIA_WORKER: '1' });
  // Electron 45 forks a utilityProcess given env {} with the WHOLE parent environment (measured by the probe), so the
  // production env must never be empty.
  assert.ok(Object.keys(a.env).length > 0);
  assert.notEqual(a.env, b.env);
});
// macOS CoreFoundation sets __CF_USER_TEXT_ENCODING in every new process itself (a uid-derived encoding id, nothing inherited).
const osInjected = new Set(['__CF_USER_TEXT_ENCODING']);
test('a worker process forked with that environment inherits no environment variable (not the test runner\'s)', async () => {
  assert.ok(Object.keys(process.env).length > 0, 'canary: the test runner itself has an environment');
  const cp = forkHost('env');
  const [message] = await within(once(cp, 'message'), 15000, 'env report from the worker host');
  await within(exited(cp), 15000, 'env host exit');
  assert.deepEqual(message.env.filter((name) => !osInjected.has(name)), ['MSGR_MEDIA_WORKER']);
});
test('utilityChannel maps post/message/exit/kill onto the utility process one to one', () => {
  const child = Object.assign(new EventEmitter(), { posted: [], killed: 0, postMessage(m) { this.posted.push(m); }, kill() { this.killed++; return true; } });
  const c = utilityChannel(child), heard = [], exits = [];
  c.onMessage((m) => heard.push(m)); c.onExit(() => exits.push('exit'));
  c.post({ v: 'msgr-media-decode/1', id: 1, bytes: new Uint8Array([1]) });
  child.emit('message', { reply: 1 }); child.emit('exit', 9); c.kill();
  assert.deepEqual([child.posted.length, heard, exits, child.killed], [1, [{ reply: 1 }], ['exit'], 1]);
});
test('separate process: an Exif/GPS JPEG crosses to the worker\'s parentPort branch and comes back sanitized with a thumbnail', async () => {
  const forks = [];
  const decoder = createMediaDecoder(() => { const cp = forkHost('serve'); forks.push(cp); return utilityChannel(asUtility(cp)); });
  try {
    const input = new Uint8Array(jpegFixture({ metadata: true }));
    assert.ok(metadataIn(input).length > 0, 'canary: the input carries the metadata the scan looks for');
    const r = await within(decoder.prepare(input), 15000, 'sanitized reply from the worker process');
    assert.equal(forks.length, 1);
    assert.notEqual(forks[0].pid, process.pid, 'the worker ran in another OS process');
    assert.equal(r.ok, true);
    assert.equal(r.format, 'jpeg');
    assert.ok(r.bytes instanceof Uint8Array, 'the sanitized bytes crossed back as a Uint8Array');
    assert.deepEqual(metadataIn(r.bytes), []);
    assert.ok(r.thumb && r.thumb.rgba.length === r.thumb.width * r.thumb.height * 4, 'a thumbnail decoded from the sanitized bytes');
  } finally { decoder.stop(); await Promise.all(forks.map((cp) => within(exited(cp), 15000, 'worker exit after stop'))); }
});
test('MSGR-14.16-DESKTOP separate process: a fetched page is read as text in the worker process; only its title / description cross back', async () => {
  const forks = [];
  const decoder = createMediaDecoder(() => { const cp = forkHost('serve'); forks.push(cp); return utilityChannel(asUtility(cp)); });
  try {
    const page = new Uint8Array(Buffer.from('<head><script>steal()</script><meta property="og:title" content="Isolated &amp; read"><title>t</title></head>'));
    const preview = await within(decoder.preview(page), 15000, 'preview reply from the worker process');
    assert.notEqual(forks[0].pid, process.pid, 'parsed in another OS process');
    assert.deepEqual(preview, { title: 'Isolated & read', description: null });
  } finally { decoder.stop(); await Promise.all(forks.map((cp) => within(exited(cp), 15000, 'worker exit after stop'))); }
});
test('MSGR-14.11-DESKTOP separate process: the viewer rendition of the same JPEG is decoded in the worker process and crosses back alone (no image bytes)', async () => {
  const forks = [];
  const decoder = createMediaDecoder(() => { const cp = forkHost('serve'); forks.push(cp); return utilityChannel(asUtility(cp)); });
  try {
    const r = await within(decoder.view(new Uint8Array(jpegFixture({ metadata: true }))), 15000, 'viewer rendition from the worker process');
    assert.notEqual(forks[0].pid, process.pid, 'decoded in another OS process');
    assert.deepEqual([r.ok, r.view.width, r.view.height, r.view.rgba instanceof Uint8Array, r.view.rgba.length, 'bytes' in r], [true, 16, 16, true, 16 * 16 * 4, false]);
  } finally { decoder.stop(); await Promise.all(forks.map((cp) => within(exited(cp), 15000, 'worker exit after stop'))); }
});
test('MSGR-14.12-DESKTOP separate process: a GIF with comment / XMP / ICC / plain-text blocks is sanitized in the worker process, and its player frames cross back alone (no image bytes)', async () => {
  const forks = [];
  const decoder = createMediaDecoder(() => { const cp = forkHost('serve'); forks.push(cp); return utilityChannel(asUtility(cp)); });
  try {
    const input = new Uint8Array(animatedGif());
    assert.ok(gifMetadataIn(input).length > 0, 'canary: the input carries the metadata the scan looks for');
    const r = await within(decoder.prepare(input), 15000, 'sanitized GIF from the worker process');
    assert.notEqual(forks[0].pid, process.pid, 'sanitized in another OS process');
    assert.deepEqual([r.ok, r.format, gifMetadataIn(r.bytes), r.thumb.width], [true, 'gif', [], 4]);
    const f = await within(decoder.frames(input), 15000, 'GIF frames from the worker process');
    assert.deepEqual([f.ok, f.frames.delays, f.frames.plays, f.frames.rgba instanceof Uint8Array, f.frames.rgba.length, 'bytes' in f], [true, [100, 200, 300], 0, true, 3 * 4 * 4 * 4, false]);
    assert.equal(forks.length, 1, 'one worker answered both');
  } finally { decoder.stop(); await Promise.all(forks.map((cp) => within(exited(cp), 15000, 'worker exit after stop'))); }
});
test('separate process: a worker killed mid-request rejects that request, and the next request re-forks a new process that answers', async () => {
  const forks = [], modes = ['hang', 'serve'];
  let spawned;
  const firstSpawn = new Promise((resolve) => { spawned = resolve; });
  const decoder = createMediaDecoder(() => { const cp = forkHost(modes.shift() ?? 'serve'); forks.push(cp); spawned(cp); return utilityChannel(asUtility(cp)); });
  try {
    const input = new Uint8Array(jpegFixture({ metadata: true }));
    const first = decoder.prepare(input);
    const firstSettled = first.then(() => 'resolved', (e) => e.message);
    const hanging = await within(firstSpawn, 15000, 'the first worker forked');
    await within(once(hanging.stderr, 'data'), 15000, 'the hanging worker received the request');
    process.kill(forks[0].pid, 'SIGKILL');
    assert.equal(await within(firstSettled, 15000, 'the in-flight request settles'), 'media worker exited');
    const second = await within(decoder.prepare(input), 15000, 'reply from the re-forked worker');
    assert.equal(forks.length, 2);
    assert.notEqual(forks[1].pid, forks[0].pid);
    assert.equal(second.ok, true);
    assert.deepEqual(metadataIn(second.bytes), []);
  } finally { decoder.stop(); await Promise.all(forks.map((cp) => within(exited(cp), 15000, 'worker exit after stop'))); }
});

/** A BrowserWindow-shaped fake: events plus the two queries bindWindow reads. */
const fakeWindow = (state = { minimized: false, visible: true }) => Object.assign(new EventEmitter(), { state, isMinimized: () => state.minimized, isVisible: () => state.visible });
test('bindWindow: minimize ALONE and hide ALONE protect; restore and show reveal only a really shown window; closed protects', () => {
  const win = fakeWindow(), p = createMediaProtection({ linked: () => true }, { hidden: false });
  bindWindow(win, p);
  win.state.minimized = true; win.emit('minimize');
  assert.equal(p.reasons().hidden, true, 'minimize');
  win.state.minimized = false; win.emit('restore');
  assert.equal(p.revealAllowed(), true, 'restore of a visible window');
  win.state.visible = false; win.emit('hide');
  assert.equal(p.reasons().hidden, true, 'hide');
  win.state.visible = true; win.emit('show');
  assert.equal(p.revealAllowed(), true, 'show');
  win.state.minimized = true; win.emit('show');
  assert.equal(p.reasons().hidden, true, 'a show while still minimized stays hidden');
  win.state.minimized = false; win.state.visible = false; win.emit('restore');
  assert.equal(p.reasons().hidden, true, 'a restore of an invisible window stays hidden');
  win.state.visible = true; win.emit('show'); win.emit('closed');
  assert.equal(p.reasons().hidden, true, 'closed');
});
test('bindWindow fails toward protected when the window query throws (a destroyed window)', () => {
  const win = Object.assign(new EventEmitter(), { isMinimized: () => { throw new Error('fixture: destroyed'); }, isVisible: () => { throw new Error('fixture: destroyed'); } });
  const p = createMediaProtection({ linked: () => true }, { hidden: false });
  bindWindow(win, p);
  win.emit('show');
  assert.equal(p.reasons().hidden, true);
  win.emit('restore');
  assert.equal(p.reasons().hidden, true);
});
test('bindScreenLock: a lock already in place at launch counts; lock-screen ALONE protects and unlock-screen restores', () => {
  const monitor = Object.assign(new EventEmitter(), { idle: 'active', getSystemIdleState(threshold) { assert.equal(threshold, 1); return this.idle; } });
  const p = createMediaProtection({ linked: () => true }, { hidden: false });
  bindScreenLock(monitor, p);
  assert.equal(p.revealAllowed(), true);
  monitor.emit('lock-screen');
  assert.deepEqual(p.reasons(), { hidden: false, locked: true, unlinked: false });
  monitor.emit('unlock-screen');
  assert.equal(p.revealAllowed(), true);
  const locked = Object.assign(new EventEmitter(), { getSystemIdleState: () => 'locked' }), q = createMediaProtection({ linked: () => true }, { hidden: false });
  bindScreenLock(locked, q);
  assert.equal(q.reasons().locked, true, 'locked at launch');
});

test('evidence: the probe\'s media phase (the REAL utilityProcess fork, window and powerMonitor) is a required launch check', () => {
  const media = requiredChecks.filter((name) => name.startsWith('media: ') || name.startsWith('protection: '));
  assert.ok(media.length >= 8, media.join(' | '));
  for (const needed of [/separate utility process/, /inherits no environment/, /utilityProcess port/, /re-forked/, /minimize \/ restore/, /hide \/ show/, /lock-screen/, /attachments\.thumbnail/,
    /viewer rendition/, /attachments\.image/]) {
    assert.ok(media.some((name) => needed.test(name)), `a required check matches ${needed}`);
  }
});
test('evidence: what no run here proves is recorded incomplete, never passed (retained README)', async () => {
  const readme = await readFile(new URL('./fixtures/attachments/retained/README.md', import.meta.url), 'utf8');
  const incomplete = readme.slice(readme.indexOf('Not evidence of'));
  assert.ok(incomplete.length > 0 && readme.includes('Not evidence of'));
  for (const gap of ['real OS screen lock', 'Windows', 'Linux', 'occlusion', 'GIF', 'image viewer']) assert.ok(incomplete.includes(gap), `README records ${gap} as incomplete`);
});
