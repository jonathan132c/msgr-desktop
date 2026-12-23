// MSGR-16.3-DESKTOP (main side, behavior) through the PRODUCTION composition: a peer's screenshotPolicy arrives as a real libsignal frame, the renderer's
// calls go through the production dispatcher (screenshots.status, messages.open / list, search.run), the production lock rule decides over the MSGR-12.2
// display decision (window-protection.ts) and the window is a FAKE that records setContentProtection. Only the network edge, the clock, the window and the
// MSGR-12.2 report / host / records (controlled fixtures, never certification evidence: fixtures/window-protection/certified.mjs) are controlled.
// A flag alone never grants: an UNKNOWN, UNSUPPORTED, FAILED, MISMATCHED, SIMULATED, UNPROTECTED or UNCERTIFIED result withholds the protected chat's
// content (a canary text) and the exact copy says why. Every test name starts with MSGR-16.3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildCapabilityReport } from '../dist/main/protection-capability.js';
import { createElectronCallWindows } from '../dist/main/call-window-electron.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { baselineMatrix, build, certifiedFor, certify, macHost, nativeObservation, probe, requires, win11Host } from './fixtures/window-protection/certified.mjs';

// Dynamic so the suite loads on a pre-fix base (no such module) and goes red on its assertions (fixtures/window-protection/prefix-red-msgr-16-3.mjs).
const { composeDisplayDecision } = await import('../dist/main/window-protection.js').catch(() => ({}));
const ALICE = 'Alice Liddell', BOOK = 'Book club', CANARY = 'canary-body-16-3';
const UNVERIFIED = 'This computer can\'t confirm screenshot blocking', NO_API = 'This computer can\'t block screenshots';
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const deliverFrom = async (f, device, doc) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now })]);
const fakeWindow = (extra = {}) => { const w = { calls: [], destroyed: false, setContentProtection(on) { w.calls.push(on); }, isDestroyed() { return w.destroyed; }, ...extra }; return w; };
const peerPolicy = async (f, on) => { f.h.clock.now += 1000; await deliverFrom(f, f.device(alice, 1), policy(f.h.clock.now, on)); };
const locksOf = async (f, n) => (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'screenshotLock');
const baseline = (host = macHost()) => ({ report: baselineMatrix(build, probe), identity: host, records: [] });
const apply = (f, c) => (c ? f.setCertified(c.report, c.identity, c.records) : f.setCertified());

/** Alice's direct chat holding the canary, on `platform` with `window`, the controlled decision `c` ({report, identity, records}) and (default) her requirement on. */
async function canaryChat(platform, c, { window = fakeWindow(), required = true } = {}) {
  const f = await messagesFixture();
  try {
    f.setPlatform(platform); f.setWindow(window); apply(f, c);
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    const ref = await f.ref(ALICE);
    f.h.clock.now += 1000; await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: CANARY });
    if (required) await peerPolicy(f, true);
    return { f, a1, ref, window };
  } catch (error) { await f.cleanup().catch(() => undefined); throw error; }
}
const textsOf = async (f, ref) => {
  const open = await f.call('messages.open', { chatRef: ref, messageRef: '' }), texts = [];
  for (let index = 0; index < open.count; index++) texts.push((await f.call('messages.list', { index })).text);
  return { open, texts };
};
const searchHits = async (f) => { const run = await f.call('search.run', { text: 'canary', chatRef: '' }); return run.count; };
/** The withheld contract: row locked, no message served, no search hit, the status card present with `title`, and the reason word. */
async function assertWithheld(f, ref, { title, reason, name }) {
  const status = await f.call('screenshots.status', { ref, open: '' });
  assert.equal(status.locked, true, `${name}: locked`); assert.equal(status.shielded, false, `${name}: not shielded`); assert.equal(status.lockTitle, title, `${name}: title`);
  assert.match(status.lockBody, /only shares this chat with devices that block screenshots/);
  const { open, texts } = await textsOf(f, ref);
  assert.equal(open.count, 0, `${name}: no row served`); assert.equal(open.revision, 'locked'); assert.equal(texts.includes(CANARY), false, `${name}: canary absent`);
  assert.equal(await searchHits(f), 0, `${name}: no search hit`);
  assert.equal(f.screenshots.withheldReason(), reason, `${name}: reason`);
  assert.equal(f.screenshots.display.certified(), false, `${name}: not certified`);
}

test('MSGR-16.3 AC1 UNKNOWN: macOS with the baseline report (nothing observed) withholds the protected chat and says it cannot CONFIRM blocking', async () => {
  const { f, ref } = await canaryChat('darwin', baseline());
  try {
    assert.equal(f.screenshots.display.decision().reason, 'unknown');
    await assertWithheld(f, ref, { title: UNVERIFIED, reason: 'unverified', name: 'unknown' });
  } finally { await f.cleanup(); }
});

test('MSGR-16.3 AC1 UNSUPPORTED: Linux has no OS API; the chat stays locked with the earlier copy', async () => {
  const { f, ref } = await canaryChat('linux', null);
  try { await assertWithheld(f, ref, { title: NO_API, reason: 'unsupported', name: 'unsupported' }); } finally { await f.cleanup(); }
});

test('MSGR-16.3 AC1 FAILED: the flag applied to nothing (the OS refused it) withholds the chat; with NO requirement the same window shows what it shows', async () => {
  const broken = fakeWindow({ setContentProtection() { throw new Error('refused'); } });
  const { f, ref } = await canaryChat('darwin', certifiedFor(macHost()), { window: broken });
  try {
    // A poll applies the floor; the refusal is remembered and the chat locks (card, no rows).
    await f.call('screenshots.status', { ref, open: '' });
    assert.equal(f.screenshots.display.certified(), true, 'the decision alone would allow');
    const status = await f.call('screenshots.status', { ref, open: '' });
    assert.equal(status.locked, true); assert.equal(status.lockTitle, UNVERIFIED); assert.equal(f.screenshots.withheldReason(), 'failed');
    assert.equal((await textsOf(f, ref)).texts.includes(CANARY), false); assert.equal(await searchHits(f), 0);
    // The control: no requirement, same broken window: the content is not protected content, so it is served (only protected rendering is withheld).
    await peerPolicy(f, false);
    assert.equal((await textsOf(f, ref)).texts.includes(CANARY), true);
  } finally { await f.cleanup(); }
});

test('MSGR-16.3 AC1 MISMATCHED: a report certified for ANOTHER host identity (macOS version, app build, probe digest) withholds', async () => {
  const observed = macHost();
  const variants = { version: macHost({ osVersion: '14.1' }), build: macHost({ build: { app: '9.9.9', electron: '45.0.0' } }), probe: macHost({ probe: { ...probe, sourceDigest: 'b'.repeat(64) } }) };
  for (const [name, identity] of Object.entries(variants)) {
    const c = certifiedFor(identity, { observeHost: observed });
    const { f, ref } = await canaryChat('darwin', c);
    try {
      assert.equal(f.screenshots.display.decision().reason, 'host-mismatch', name);
      await assertWithheld(f, ref, { title: UNVERIFIED, reason: 'unverified', name });
    } finally { await f.cleanup(); }
  }
});

test('MSGR-16.3 AC1 SIMULATED, UNPROTECTED and UNCERTIFIED results each withhold, and each has its own reason word', async () => {
  const host = macHost();
  const simulated = buildCapabilityReport(baselineMatrix(build, probe), requires.map((c) => nativeObservation(host, c, 'protected', { source: 'simulated' })));
  const cases = [['simulated', { report: simulated, identity: host, records: requires.map((c) => `macos-13-plus:${c}`) }, 'unknown'],
    ['unprotected', certifiedFor(host, { results: { 'screenshot-exclusion': 'unprotected' } }), 'unprotected'],
    ['uncertified', certifiedFor(host, { records: [] }), 'uncertified'],
    ['half-certified', certifiedFor(host, { records: ['macos-13-plus:screenshot-exclusion'] }), 'uncertified']];
  for (const [name, c, reason] of cases) {
    const { f, ref } = await canaryChat('darwin', c);
    try {
      assert.equal(f.screenshots.display.decision().reason, reason, name);
      await assertWithheld(f, ref, { title: UNVERIFIED, reason: 'unverified', name });
    } finally { await f.cleanup(); }
  }
});

test('MSGR-16.3 AC1 positive control: an observed AND certified fixture for exactly this host shields the chat and serves it (and the flag is on)', async () => {
  for (const [platform, host] of [['darwin', macHost()], ['win32', win11Host()]]) {
    const { f, ref, window } = await canaryChat(platform, certifiedFor(host));
    try {
      const status = await f.call('screenshots.status', { ref, open: '' });
      assert.equal(status.locked, false, platform); assert.equal(status.shielded, true, platform); assert.deepEqual(window.calls, [true], platform);
      assert.equal((await textsOf(f, ref)).texts.includes(CANARY), true, platform); assert.equal(f.screenshots.withheldReason(), null);
    } finally { await f.cleanup(); }
  }
});

test('MSGR-16.3 AC2 never infer protection from a flag alone (R2): the OS API present and the flag applied, with no certification, locks and never shields', async () => {
  const { f, ref, window } = await canaryChat('darwin', null); // the PRODUCTION default decision: baseline, this host, no records
  try {
    assert.equal(f.screenshots.display.certified(), false);
    assert.equal(f.screenshots.lock.lockedRef(ref), true); assert.equal(f.screenshots.lock.shields(ref), false);
    const status = await f.call('screenshots.status', { ref, open: '' });
    assert.equal(status.locked, true); assert.equal(status.shielded, false); assert.deepEqual(window.calls, [true], 'the flag is on (the floor) and is still not a claim');
  } finally { await f.cleanup(); }
});

test('MSGR-16.3 AC2 missing native evidence never becomes a protection claim: the retained probe file, an API with no observation and the baseline all deny', async () => {
  const file = JSON.parse(await readFile(new URL('./fixtures/protection/retained/41f0cf5a8fe396e7/native-darwin-arm64.json', import.meta.url), 'utf8'));
  assert.equal(Object.hasOwn(file, 'certified'), false, 'the probe schema has no certification field');
  const rebuilt = buildCapabilityReport(baselineMatrix(file.host.build, file.host.probe), file.observations.map((o) => ({ ...o, host: file.host, evidence: 'test/fixtures/protection/retained/41f0cf5a8fe396e7/native-darwin-arm64.json' })));
  const host = macHost();
  const noObservation = buildCapabilityReport(baselineMatrix(build, probe), requires.map((c) => nativeObservation(host, c, null, { apiPresent: true })));
  for (const [name, report, identity] of [['baseline', baselineMatrix(build, probe), host], ['retained native file', rebuilt, file.host], ['api present, no observation', noObservation, host]]) {
    const display = composeDisplayDecision({ app: { version: '1.0.0' }, report, identity, records: requires.map((c) => `macos-13-plus:${c}`) });
    assert.equal(display.certified(), false, `${name}: denied even with records named`);
    assert.notEqual(display.decision().reason, 'certified', name);
  }
  const source = await readFile(new URL('../src/main/protection-capability.ts', import.meta.url), 'utf8');
  assert.match(source, /export const certifiedRecords = \(\): readonly string\[\] => noCertifications;/);
  assert.match(source, /const noCertifications: readonly string\[\] = Object\.freeze\(\[\]\);/, 'certifiedRecords() is still EMPTY');
});

test('MSGR-16.3 AC2 multi-chat (R5): another column\'s required chat is reported LOCKED with the closed note (its kept content is the renderer\'s to remove); the others are untouched', async () => {
  const g = await groupsFixture(), f = g.f;
  try {
    f.setPlatform('darwin'); f.setWindow(fakeWindow()); apply(f, baseline());
    await f.pairWith(f.device(alice, 1));
    const A = await g.ref(ALICE), G = await g.ref(BOOK);
    await peerPolicy(f, true);
    const s = await g.call('screenshots.status', { ref: G, open: A });
    assert.equal(s.locked, false, 'the active chat is not required'); assert.equal(s.lockedOpen, A); assert.equal(s.openNote, UNVERIFIED);
    assert.equal((await g.call('messages.open', { chatRef: A, messageRef: '' })).count, 0, 'the locked column answers the empty form');
    const certified = certifiedFor(macHost()); apply(f, certified);
    const ok = await g.call('screenshots.status', { ref: G, open: A });
    assert.equal(ok.lockedOpen, ''); assert.equal(ok.openNote, ''); assert.equal(ok.shielded, true, 'a certified fixture shields it instead');
    apply(f, null); f.setPlatform('linux');
    const linux = await g.call('screenshots.status', { ref: '', open: A });
    assert.equal(linux.found, false); assert.equal(linux.lockedOpen, A); assert.equal(linux.openNote, NO_API);
  } finally { await g.cleanup(); }
});

test('MSGR-16.3 AC2 peer feedback (R6): a required direct chat withheld on macOS reports screenshotLock locked: true to the peer\'s devices', async () => {
  const { f } = await canaryChat('darwin', null, { required: false });
  try {
    await f.h.phoneReads();
    await peerPolicy(f, true);
    for (const n of [1, 2]) { const docs = await locksOf(f, n); assert.equal(docs.length, 1, `device ${n}`); assert.equal(docs[0].locked, true); }
    certify(f, 'darwin'); await f.screenshots.lock.resume(); await f.settled('resumed certified');
    for (const n of [1, 2]) { const docs = await locksOf(f, n); assert.equal(docs.length, 1); assert.equal(docs[0].locked, false, 'certified: the report flips to unlocked'); }
  } finally { await f.cleanup(); }
});

// ---- The call window (R3): the same matrix over the production factory with a fake runtime.
function callWindow({ decision, protectable = true, throwOn = false }) {
  const log = [];
  class BrowserWindow {
    constructor() { this.visible = false; this.webContents = { setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve() }; }
    setContentProtection(on) { log.push(`protect:${on}`); if (throwOn && on) throw new Error('refused'); }
    show() { log.push('show'); this.visible = true; } isVisible() { return this.visible; } isMinimized() { return false; } isDestroyed() { return false; }
    on() {} once() {} close() {} destroy() {}
  }
  const display = composeDisplayDecision({ app: { version: '1.0.0' }, ...decision });
  const create = createElectronCallWindows({ BrowserWindow, powerMonitor: { getSystemIdleState: () => 'active', on() {} } },
    { linked: () => true, protectCamera() {}, shielded: () => true, protectable: () => protectable, certified: () => display.certified(), appLock: { locked: () => false, subscribe() {}, bindWindow() {} } });
  return { log, handle: create(() => {}) };
}

test('MSGR-16.3 AC1 call window: the required peer\'s video is withheld for unknown, unsupported, failed and mismatched results, and shown only when certified', () => {
  const host = macHost();
  const cases = [['unknown', { decision: baseline(host) }], ['unsupported', { decision: certifiedFor(host), protectable: false }], ['failed', { decision: certifiedFor(host), throwOn: true }],
    ['mismatched', { decision: certifiedFor(macHost({ osVersion: '14.1' }), { observeHost: host }) }], ['uncertified', { decision: certifiedFor(host, { records: [] }) }]];
  for (const [name, options] of cases) {
    const { log, handle } = callWindow(options);
    assert.equal(handle.mayReveal(), false, name); assert.equal(handle.withheld(), true, name);
    assert.equal(log[0], 'protect:true', `${name}: the flag is on before the first show`); assert.ok(log.indexOf('show') > 0);
  }
  const ok = callWindow({ decision: certifiedFor(host) });
  assert.equal(ok.handle.mayReveal(), true); assert.equal(ok.handle.withheld(), false);
});

test('MSGR-16.3 AC2 flag alone (R3): a call window with protectable() true and certified() false withholds; voice goes on (the window stays and the call is untouched)', () => {
  const { handle } = callWindow({ decision: baseline(macHost()) });
  assert.equal(handle.mayReveal(), false); assert.equal(handle.withheld(), true); assert.equal(handle.isDestroyed(), false, 'the window stays: only the video view is withheld');
});
