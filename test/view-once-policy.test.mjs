// MSGR-14.14-DESKTOP AC2: the production viewer consumes MSGR-12.2-DESKTOP's conservative capability policy; lock / unlink clear it
// immediately; attended certification stays release-blocking (MSGR-16.14-DESKTOP). Every policy a test builds here is a CONTROLLED
// fixture proving the rules (fixtures/protection/hosts.mjs, fixtures/view-once/harness.mjs); none is evidence, and none reaches the
// production composition, whose records are certifiedRecords() (empty). The signal test builds that production composition with
// NOTHING injected, so a decision port that is dormant by accident (never consulted, or always allowing) goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { certifiedRecords, baselineMatrix, buildCapabilityReport, parseCapabilityReport, targetIds } from '../dist/main/protection-capability.js';
import { voiceProtection } from '../dist/main/voice-lifecycle.js';
import { refusedNotes, viewOnceNote } from '../dist/main/view-once-security.js';
import { hostIdentity } from '../dist/main/view-once-compose.js';
import { heldBoundary } from './fixtures/attachments/harness.mjs';
import { pngFixture, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { build, linuxHost, macHost, nativeObservation, probe, win11Host } from './fixtures/protection/hosts.mjs';
import { allowing, baseline, everything, viewOnceFixture } from './fixtures/view-once/harness.mjs';

const empty = (state, reason = '') => ({ schemaVersion: 1, state, note: viewOnceNote(state, reason), width: 0, height: 0, rgba: '' });
const source = (name) => readFile(new URL(`../src/main/${name}`, import.meta.url), 'utf8');
/** What the viewer did with the item: nothing was read, decoded or consumed. */
const untouched = async (v, ref) => {
  assert.equal(v.log.some((e) => e.kind === 'read-blob'), false, 'the ciphertext was never read');
  assert.equal(v.views.calls, 0, 'nothing was decoded');
  assert.equal(v.consumeRecord(ref), undefined, 'nothing was consumed');
  assert.ok(await v.blob(ref), 'the (encrypted) ciphertext is still stored');
};
const refusedWith = async (policy, reason, note) => {
  const v = await viewOnceFixture({ policy });
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    assert.deepEqual(await v.open(ref), empty('refused', reason));
    assert.equal((await v.open(ref)).note, note);
    const service = await v.viewOnce.service.open(ref);
    assert.deepEqual([service.state, service.reason, service.rgba], ['refused', reason, null]);
    assert.deepEqual(await v.status(ref), { schemaVersion: 1, state: 'refused', note });
    await untouched(v, ref);
  } finally { await v.cleanup(); }
};

test('MSGR-14.14 AC2 signal: the PRODUCTION decision port on this very host (nothing injected) refuses with a 12.2 reason, and reads, decodes and consumes nothing', async () => {
  const v = await viewOnceFixture({ production: true });
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const t = await v.open(ref);
    assert.deepEqual([t.schemaVersion, t.state, t.width, t.height, t.rgba], [1, 'refused', 0, 0, '']);
    assert.ok(Object.values(refusedNotes).includes(t.note), 'main-process copy that says why');
    const service = await v.viewOnce.service.open(ref);
    assert.ok(['unknown', 'unsupported', 'host-mismatch'].includes(service.reason), `the production baseline withholds: ${service.reason}`);
    await untouched(v, ref);
    assert.equal((await v.status(ref)).state, 'refused');
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC2 signal: the same code path allows once an observed native protected report and certification for the exact host are injected (the gate is wired, not dormant by accident)', async () => {
  const v = await viewOnceFixture({ policy: allowing(macHost()) });
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const t = await v.open(ref);
    assert.deepEqual([t.state, t.width, t.height], ['ready', pngSize.width, pngSize.height]);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC2 production composition: this host\'s identity is derived (macOS from the Darwin kernel, Windows, Linux from the session), and the default records are the empty certifiedRecords()', async () => {
  const input = (platform, release, env = {}) => ({ platform, release, arch: 'x64', env });
  assert.deepEqual([hostIdentity(input('darwin', '22.1.0'), '1', '2', 'a'.repeat(64)).osVersion, hostIdentity(input('darwin', '22.1.0'), '1', '2', 'a'.repeat(64)).compositor], ['13.1.0', 'quartz']);
  assert.deepEqual([hostIdentity(input('win32', '10.0.22631'), '1', '2', 'a'.repeat(64)).compositor, hostIdentity(input('linux', '6.1.0', { XDG_SESSION_TYPE: 'Wayland' }), '1', '2', 'a'.repeat(64)).compositor], ['dwm', 'wayland']);
  assert.equal(hostIdentity(input('linux', '6.1.0'), '1', '2', 'a'.repeat(64)).compositor, 'unknown');
  assert.deepEqual([...certifiedRecords()], []);
  const compose = await source('view-once-compose.ts'), protection = await source('protection-capability.ts'), main = await source('main.ts');
  assert.match(compose, /const records = deps\.records \?\? certifiedRecords\(\);/);
  assert.match(compose, /const report = deps\.report \?\? baselineMatrix\(/);
  assert.match(protection, /const noCertifications: readonly string\[\] = Object\.freeze\(\[\]\);/, 'MSGR-12.2\'s certification list is untouched and empty');
  const composition = /const viewOnce = composeViewOnce\(\{[^\n]*\}\);/.exec(main)?.[0] ?? '';
  assert.notEqual(composition, '', 'main.ts composes the viewer in one place');
  assert.doesNotMatch(composition, /\b(records|report|identity)\s*:/, 'no mocked report, identity or record reaches the production composition');
});

test('MSGR-14.14 AC2 unknown protection is refused: the baseline on macOS and Windows 11 withholds (reason unknown), a simulated observation changes nothing', async () => {
  for (const host of [macHost(), win11Host()]) await refusedWith(baseline(host), 'unknown', refusedNotes.unverified);
  const simulated = buildCapabilityReport(baselineMatrix(build, probe), everything.map((c) => nativeObservation(macHost(), c, 'protected', { source: 'simulated' })));
  assert.equal(simulated.refused.length, 2, 'both simulated rows were refused by the report');
  await refusedWith({ report: simulated, identity: macHost(), records: everything.map((c) => `macos-13-plus:${c}`) }, 'unknown', refusedNotes.unverified);
});

test('MSGR-14.14 AC2 unsupported protection is refused: Debian X11 and Ubuntu Wayland (no OS exclusion API) say unsupported; observed unprotected, no certification and an unlisted host are refused', async () => {
  for (const host of [linuxHost('debian', 'x11'), linuxHost('ubuntu', 'wayland')]) await refusedWith(baseline(host), 'unsupported', refusedNotes.unsupported);
  await refusedWith(allowing(macHost(), { results: { 'screenshot-exclusion': 'unprotected' } }), 'unprotected', refusedNotes.unprotected);
  await refusedWith(allowing(macHost(), { records: [] }), 'uncertified', refusedNotes.unverified);
  await refusedWith({ ...allowing(macHost()), identity: macHost({ osVersion: '12.0' }) }, 'host-mismatch', refusedNotes.unverified);
  const half = allowing(macHost(), { records: ['macos-13-plus:screenshot-exclusion'] });
  await refusedWith(half, 'uncertified', refusedNotes.unverified);
});

test('MSGR-14.14 AC2 hidden ALONE, locked ALONE and unlinked ALONE each answer protected with nothing read or decoded; lifting it opens once', async () => {
  for (const [apply, lift] of [[(v) => v.protection.windowHidden(true), (v) => v.protection.windowHidden(false)], [(v) => v.protection.screenLocked(true), (v) => v.protection.screenLocked(false)],
    [(v) => { v.links.closed = true; }, (v) => { v.links.closed = false; }]]) {
    const v = await viewOnceFixture();
    try {
      const ref = await v.receiveViewOnce(pngFixture());
      apply(v);
      assert.deepEqual(await v.open(ref), empty('protected'));
      assert.deepEqual(await v.status(ref), { schemaVersion: 1, state: 'protected', note: viewOnceNote('protected') });
      assert.deepEqual(await v.status(''), { schemaVersion: 1, state: 'protected', note: viewOnceNote('protected') });
      await untouched(v, ref);
      lift(v);
      assert.equal((await v.open(ref)).state, 'ready');
    } finally { await v.cleanup(); }
  }
});

test('MSGR-14.14 AC2 a locked chat answers protected with nothing read or decoded', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    v.locked.add(ref);
    assert.deepEqual(await v.open(ref), empty('protected'));
    await untouched(v, ref);
    v.locked.delete(ref);
    assert.equal((await v.open(ref)).state, 'ready');
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC2 lock immediately clears viewer state: the production wrapper aborts the in-flight open, zeroes the plaintext, signals the renderer once, and nothing is consumed or shown', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const protection = voiceProtection(v.protection, { protect: () => v.viewOnce.protect() }); // main.ts: voiceProtection(createMediaProtection, { protect: protectVoice })
    const held = heldBoundary('decode');
    v.mediaWorker.state.beforeReply = async () => { await held.enter('decode'); };
    const opening = v.open(ref);
    await held.reached();
    protection.screenLocked(true); // powerMonitor lock-screen
    assert.ok(v.views.inputs[0].every((b) => b === 0), 'the owned plaintext is zero in the same synchronous call');
    assert.deepEqual(v.signals, ['view-once:clear']);
    assert.deepEqual(await v.status(''), { schemaVersion: 1, state: 'protected', note: viewOnceNote('protected') }, 'the very next ask is protected');
    v.mediaWorker.state.beforeReply = null; held.release();
    assert.deepEqual(await opening, empty('protected'));
    assert.equal(v.consumeRecord(ref), undefined);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC2 unlink immediately clears viewer state: the protect hook runs before the store closes, settled() covers the lane, and the next open is protected', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const held = heldBoundary('consume write');
    v.state.holdConsume = async () => { await held.enter('consume'); };
    const opening = v.open(ref);
    await held.reached();
    v.links.closed = true; v.viewOnce.protect(); // stopLink / renewing.protect -> protectVoice
    assert.deepEqual(v.signals, ['view-once:clear']);
    let drained = false;
    const settled = v.viewOnce.settled().then(() => { drained = true; });
    held.release();
    assert.deepEqual(await opening, empty('protected'), 'a protection change before the pixels crossed drops them');
    await settled;
    assert.equal(drained, true, 'closeStore awaits viewOnce.settled(): no lane work outlives the store');
    assert.deepEqual(await v.open(ref), empty('protected'));
    const main = await source('main.ts');
    assert.match(main, /function protectVoice\(\): void \{[^\n]*viewOnce\.protect\(\); \}/, 'protectVoice (hide, minimize, lock, unlink, revocation, idle expiry) clears the viewer');
    assert.match(main, /stopLink: \(\) => \{ voiceSuspended = true; protectVoice\(\);/);
    assert.match(main, /renewing = renewingPorts\(.*protect: \(\) => \{ voiceSuspended = true; protectVoice\(\);/);
    assert.match(main, /closeStore: async \(\) => \{[^\n]*await viewOnce\.settled\(\);/);
    assert.match(main, /\.\.\.viewOnce\.boundary/);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC2 attended certification stays release-blocking: the retained baseline keeps release blocked under MSGR-16.14-DESKTOP, listing every target\'s view-once-window', async () => {
  const report = parseCapabilityReport(JSON.stringify(baselineMatrix(build, probe)));
  assert.deepEqual([report.release.blocked, report.release.owner], [true, 'MSGR-16.14-DESKTOP']);
  for (const id of targetIds) assert.ok(report.release.outstanding.includes(`${id}:view-once-window`), id);
  const contract = await readFile(new URL('../contracts/msgr-14-14-desktop.yaml', import.meta.url), 'utf8');
  assert.match(contract, /RELEASE STAYS BLOCKED/); assert.match(contract, /MSGR-16\.14-DESKTOP/);
  const manual = await readFile(new URL('../docs/manual-tests.md', import.meta.url), 'utf8');
  const entry = /## MSGR-14\.14[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(manual)?.[1] ?? '';
  assert.match(entry, /Status: \*\*PENDING \(attended; not executed/); assert.match(entry, /`certifiedRecords\(\)` is empty/); assert.match(entry, /MSGR-16\.14-DESKTOP/);
  for (const os of ['macOS 13', 'Windows 10 and 11', 'Debian', 'Ubuntu', 'X11 and Wayland']) assert.match(entry, new RegExp(os));
});

test('MSGR-14.14 AC2 the MSGR-12.2 decision has ONE consumer owner here: no other module computes protected display', async () => {
  const names = ['view-once.ts', 'view-once-compose.ts', 'view-once-boundary.ts', 'view-once-state.ts', 'view-once-security.ts'];
  const code = async (name) => (await source(name)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');
  const users = [];
  for (const name of names) if (/protectedDisplayDecision|rowDecision|certifiedRecords/.test(await code(name))) users.push(name);
  assert.deepEqual(users, ['view-once-compose.ts'], 'only the composition names the policy; the service takes it as a port');
  assert.doesNotMatch(await code('view-once.ts'), /process\.platform|os\.release|setContentProtection/);
});
