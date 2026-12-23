// MSGR-11.289-DESKTOP (review nits of MSGR-16.3-DESKTOP). Nit 1: composeDisplayDecision builds the baseline matrix once per build / probe, not on every decision
// (src/main/window-protection.ts). Nit 2: a preview column screenshot-lock.js emptied is restored through search.js's read lane once main says it is no
// longer locked (src/renderer/screenshot-lock.js, over the fake DOM of fixtures/screenshot-policy/ui.mjs with its opt-in lane: element PRESENCE only, no measured
// layout). Nit 3: call.status says "Video is hidden" only in a video call (src/main/call-boundary.ts, re-derived by call-security.ts). Every test name starts
// with MSGR-11.289. Red on the base 7889b7e: N1a, N1b, N1e, N2a, N2e, N3a, N3c (fixtures/window-protection/prefix-red-msgr-11-289.mjs <base>); the rest are controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { baselineMatrix, certifiedRecords, protectedDisplayDecision } from '../dist/main/protection-capability.js';
import { composeDisplayDecision, protectedRenderingRequires } from '../dist/main/window-protection.js';
import { hostIdentity } from '../dist/main/view-once-compose.js';
import { createElectronCallWindows } from '../dist/main/call-window-electron.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callResponseOk, withheldNoteText } from '../dist/main/call-security.js';
import { callFixture, rowRef } from './fixtures/calls/state.mjs';
import { certifiedFor, macHost } from './fixtures/window-protection/certified.mjs';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';

// ---- Nit 1: the baseline matrix is built once, and the memo never outlives its key ----
const app = { version: '1.0.0', electron: '45.0.0' }, host = { platform: 'darwin', release: '22.1.0', arch: 'arm64', env: {} };
const own = hostIdentity(host, app.version, app.electron, '0'.repeat(64));
/** The counting seam: wraps the REAL baselineMatrix and remembers every build it made. */
const counting = (options = {}) => {
  const c = { n: 0, builds: [], boom: options.boom ?? 0 };
  c.baseline = (build, probe) => { c.n++; c.builds.push(`${build.app}/${build.electron}/${probe.sourceDigest.slice(0, 4)}`); if (c.boom > 0) { c.boom--; throw new Error('unreadable'); } return baselineMatrix(build, probe); };
  return c;
};
const fresh = (identity, records = []) => protectedDisplayDecision(baselineMatrix(identity.build, identity.probe), identity, protectedRenderingRequires, records);

test('MSGR-11.289 N1a the baseline matrix is built ONCE across 50 decision() and 50 certified() calls, and every decision is the fresh computation (allow false)', () => {
  const c = counting(), d = composeDisplayDecision({ app, host, baseline: c.baseline });
  for (let i = 0; i < 50; i++) { d.decision(); d.certified(); }
  assert.equal(c.n, 1, 'one build, not one per decision');
  assert.deepEqual(d.decision(), fresh(own)); assert.equal(d.decision().allow, false); assert.equal(d.certified(), false);
  assert.deepEqual(certifiedRecords(), [], 'production certifies nothing');
});

test('MSGR-11.289 N1b the memo is keyed by the values read on EVERY call: an identity that moves build.app rebuilds, and each decision equals a fresh computation', () => {
  const c = counting(), deps = { app, host, baseline: c.baseline }, d = composeDisplayDecision(deps);
  const at = (version) => ({ ...own, build: { ...own.build, app: version } });
  deps.identity = at('1.0.0'); d.decision(); d.decision();
  assert.deepEqual(d.decision(), fresh(at('1.0.0')));
  deps.identity = at('1.0.1'); d.decision(); d.certified();
  assert.deepEqual(d.decision(), fresh(at('1.0.1')));
  deps.identity = at('1.0.0'); d.decision(); d.decision();                    // equal VALUES in a new object: the one-entry memo moved on, so this builds again
  assert.deepEqual(d.decision(), fresh(at('1.0.0')));
  assert.equal(c.n, 3, 'built on each change of key (1.0.0, 1.0.1, 1.0.0), never per decision');
  deps.identity = { ...own, probe: { ...own.probe, sourceDigest: 'f'.repeat(64) } }; d.decision();
  assert.equal(c.n, 4, 'the probe digest is part of the key too');
});

test('MSGR-11.289 N1c control: a supplied report never touches the baseline seam, and records are still read on every call', () => {
  const c = counting(), certified = certifiedFor(macHost()), deps = { app, host, report: certified.report, identity: certified.identity, records: [], baseline: c.baseline };
  const d = composeDisplayDecision(deps);
  assert.equal(d.decision().allow, false); assert.equal(d.certified(), false, 'observed but not certified');
  deps.records = certified.records;
  assert.equal(d.certified(), true, 'the records read on the NEXT call flipped it');
  deps.records = [];
  assert.equal(d.certified(), false);
  assert.equal(c.n, 0, 'no baseline built when a report is supplied');
});

test('MSGR-11.289 N1d control: what the memo shares is deep-frozen (baselineMatrix freezes its whole result), so no caller can change another\'s decision', () => {
  const report = baselineMatrix(own.build, own.probe), row = report.targets[0].rows[0];
  assert.equal(Object.isFrozen(report), true); assert.equal(Object.isFrozen(report.targets), true); assert.equal(Object.isFrozen(report.targets[0]), true); assert.equal(Object.isFrozen(row), true);
  assert.throws(() => { row.status = 'observed'; }, TypeError);
});

test('MSGR-11.289 N1e a baseline that throws is denied `unknown` and caches nothing: the next call builds again', () => {
  const c = counting({ boom: 1 }), d = composeDisplayDecision({ app, host, baseline: c.baseline });
  assert.deepEqual(d.decision(), { allow: false, reason: 'unknown' }); assert.equal(c.n, 1);
  assert.deepEqual(d.decision(), fresh(own), 'the next call is a real decision'); assert.equal(c.n, 2, 'the failed build was not cached: it built again');
  d.decision(); d.certified();
  assert.equal(c.n, 2, 'a good build IS cached');
});

// ---- Nit 2: the way back for a column this script emptied ----
const REF = 'a'.repeat(32), COL1 = 'b'.repeat(32), COL2 = 'c'.repeat(32), UNVERIFIED = 'This computer can\'t confirm screenshot blocking';
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'direct', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1,
  shielded: false, lockedOpen: '', openNote: '', ...extra });
const lockedOpen = (ref = COL1) => status({ lockedOpen: ref, openNote: UNVERIFIED }), unlocked = () => status();
const columnOf = (ui, ref) => ui.columns.children.find((c) => c.dataset?.ref === ref);
const logOf = (section) => section.children.find((c) => c.className === 'transcript');
const notesOf = (section) => section.children.filter((c) => c.className === 'screenshot-open-note');
const textsOf = (section) => logOf(section).children.map((c) => c.textContent);
/** search.js's lane, faked: every read is recorded, `results` scripts the next answers (else a success), `hold` makes reads wait for release(). */
function fakeLane() {
  const lane = { reads: [], finished: 0, results: [], reconciled: [], hold: null };
  const success = () => ({ o: { found: true, count: 2, revision: 'r1', sequence: 2 }, seen: '2 r1', same: false, answers: [{ found: true, text: 'restored one' }, { found: true, text: 'restored two' }], failed: false });
  lane.readWindow = async (ref, messageRef, unchanged) => {
    lane.reads.push([ref, messageRef, unchanged]);
    if (lane.hold) await lane.hold.promise;
    lane.finished++;
    return lane.results.length > 0 ? lane.results.shift() : success();
  };
  lane.reconcile = (answers, log, ref) => { lane.reconciled.push(ref); log.replaceChildren(...answers.map((a) => ({ className: 'msg', textContent: a.text, children: [], parentNode: null }))); };
  lane.holdReads = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); lane.hold = { promise, release }; };
  lane.releaseReads = () => { const h = lane.hold; lane.hold = null; h.release(); };
  return lane;
}
/** The page over a scripted main answer and the fake lane; a test-local #columns listener plays multichat.js: it applies detail.apply(log) to the named column. */
async function page(current, lane = fakeLane(), { kept = 3, columns = [COL1] } = {}) {
  const ui = await loadScreenshotUi(async (channel) => (channel === 'screenshots.status' ? (typeof current.value === 'function' ? current.value() : current.value)
    : { schemaVersion: 1, done: false, state: 'unavailable', note: '' }), { lane: { readWindow: lane.readWindow, reconcile: lane.reconcile } });
  ui.openColumns(columns, kept);
  const refreshes = [];
  ui.columns.addEventListener('msgr:column-refresh', (event) => { refreshes.push(event.detail.ref); const section = columnOf(ui, event.detail.ref); if (section) event.detail.apply(logOf(section)); });
  return { ui, lane, refreshes };
}

test('MSGR-11.289 N2a a column locked and then unlocked by main is READ once through the lane and refreshed once: the log holds the reconciled nodes, the note is gone, data-locked is false', async () => {
  const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
  await ui.choose(REF);
  assert.equal(logOf(columnOf(ui, COL1)).children.length, 0); assert.equal(notesOf(columnOf(ui, COL1)).length, 1); assert.equal(columnOf(ui, COL1).dataset.locked, 'true');
  current.value = unlocked(); await ui.tick();
  assert.deepEqual(lane.reads, [[COL1, '', '']], 'exactly one read of exactly that chat');
  assert.deepEqual(refreshes, [COL1], 'exactly one msgr:column-refresh, naming the column');
  assert.deepEqual(textsOf(columnOf(ui, COL1)), ['restored one', 'restored two']);
  assert.equal(notesOf(columnOf(ui, COL1)).length, 0); assert.equal(columnOf(ui, COL1).dataset.locked, 'false');
  await ui.tick(); await ui.tick();
  assert.equal(lane.reads.length, 1, 'restored once: later unlocked polls read nothing'); assert.equal(refreshes.length, 1);
});

test('MSGR-11.289 N2b control: while the chat stays in lockedOpen, polls make no read and the column stays empty', async () => {
  const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
  await ui.choose(REF); await ui.tick(); await ui.tick(); await ui.tick();
  assert.equal(lane.reads.length, 0); assert.equal(refreshes.length, 0); assert.equal(logOf(columnOf(ui, COL1)).children.length, 0); assert.equal(notesOf(columnOf(ui, COL1)).length, 1);
});

test('MSGR-11.289 N2c control: a column this script never emptied costs no read over unlocked polls and keeps its own nodes', async () => {
  const current = { value: unlocked() }, { ui, lane, refreshes } = await page(current, fakeLane(), { kept: 2 });
  await ui.choose(REF); await ui.tick(); await ui.tick(); await ui.tick();
  assert.equal(lane.reads.length, 0, 'no per-poll cost'); assert.equal(refreshes.length, 0); assert.deepEqual(textsOf(columnOf(ui, COL1)), ['kept 0', 'kept 1']);
});

test('MSGR-11.289 N2d control: a column that locks AGAIN while its read is in flight gets nothing from that read', async () => {
  const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
  await ui.choose(REF);
  lane.holdReads(); current.value = unlocked(); await ui.tick();               // the restore read starts and waits
  current.value = lockedOpen(); await ui.tick();                                // main locks the chat again before it resolves
  lane.releaseReads(); await ui.settle();
  assert.equal(lane.finished, lane.reads.length, 'every read that started has finished (the race really ran)');
  assert.equal(refreshes.length, 0, 'the stale read was dropped'); assert.equal(logOf(columnOf(ui, COL1)).children.length, 0);
  assert.equal(columnOf(ui, COL1).dataset.locked, 'true'); assert.equal(notesOf(columnOf(ui, COL1)).length, 1);
});

test('MSGR-11.289 N2e a FAILED or not-found read is retried on the next unlocked poll, one at a time, and a later success refreshes exactly once', async () => {
  const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
  await ui.choose(REF);
  lane.holdReads(); lane.results.push({ o: null, seen: '', same: false, answers: [], failed: true });
  current.value = unlocked(); await ui.tick(); await ui.tick();                 // two polls while the first read is still in flight
  assert.equal(lane.reads.length, 1, 'at most one read in flight per column');
  lane.releaseReads(); await ui.settle();
  assert.equal(refreshes.length, 0, 'a failed read dispatches nothing'); assert.equal(logOf(columnOf(ui, COL1)).children.length, 0);
  lane.results.push({ o: { found: false, count: 0, revision: '', sequence: 0 }, seen: '', same: false, answers: [], failed: false });
  await ui.tick();
  assert.equal(lane.reads.length, 2, 'retried on the next unlocked poll'); assert.equal(refreshes.length, 0, 'found: false dispatches nothing either');
  await ui.tick();
  assert.equal(lane.reads.length, 3); assert.deepEqual(refreshes, [COL1]); assert.deepEqual(textsOf(columnOf(ui, COL1)), ['restored one', 'restored two']);
  await ui.tick();
  assert.equal(lane.reads.length, 3, 'done: no further read'); assert.equal(refreshes.length, 1);
});

test('MSGR-11.289 N2f control: a column replaced or re-pointed before its read resolves gets no refresh', async () => {
  for (const how of ['removed', 'repointed']) {
    const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
    await ui.choose(REF);
    lane.holdReads(); current.value = unlocked(); await ui.tick();
    const section = columnOf(ui, COL1);
    if (how === 'removed') section.remove(); else section.dataset.ref = COL2;
    lane.releaseReads(); await ui.settle();
    assert.equal(lane.finished, lane.reads.length, `${how}: the read finished`);
    assert.equal(refreshes.length, 0, how); assert.equal(logOf(section).children.length, 0, how);
  }
});

test('MSGR-11.289 N2g control: a null or invalid answer (a bridge failure) restores nothing; the column stays locked as main last said', async () => {
  const current = { value: lockedOpen() }, { ui, lane, refreshes } = await page(current);
  await ui.choose(REF);
  for (const bad of [null, { found: 'yes' }, 'nonsense']) { current.value = bad; await ui.tick(); }
  assert.equal(lane.reads.length, 0); assert.equal(refreshes.length, 0);
  assert.equal(columnOf(ui, COL1).dataset.locked, 'true'); assert.equal(notesOf(columnOf(ui, COL1)).length, 1); assert.equal(logOf(columnOf(ui, COL1)).children.length, 0);
});

// ---- Nit 3: "Video is hidden" only in a video call ----
function fakeElectron() {
  class BrowserWindow {
    constructor() { this.destroyed = false; this.visible = false; this.handlers = {}; this.webContents = { setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve() }; }
    setContentProtection() {}
    show() { this.visible = true; for (const fn of this.handlers.show ?? []) fn(); }
    isVisible() { return this.visible; } isMinimized() { return false; } isDestroyed() { return this.destroyed; }
    on(event, fn) { (this.handlers[event] ??= []).push(fn); } once(event, fn) { this.on(event, fn); }
    close() { this.destroyed = true; } destroy() { this.destroyed = true; }
  }
  return { BrowserWindow, powerMonitor: { getSystemIdleState: () => 'active', on() {} } };
}
/** The REAL call, controller and boundary over a fake BrowserWindow, a peer whose chat requires blocking and a computer that certifies nothing (production). */
function callFlow() {
  const f = callFixture(), noLock = { locked: () => false, subscribe() {}, bindWindow() {} };
  const windows = createCallWindows({ call: f.call, focusMain() {},
    create: createElectronCallWindows(fakeElectron(), { linked: () => true, protectCamera() {}, shielded: () => true, protectable: () => true, certified: () => false, appLock: noLock }) });
  return { f, windows, status: callBoundary(() => f.call, () => ({}), windows)['call.status'] };
}

test('MSGR-11.289 N3a a VOICE call answers withheld false and no note, while the window handle is still held and its video view still withheld (only the copy moved)', async () => {
  const p = callFlow();
  assert.equal(await p.f.call.place(rowRef), true);
  assert.equal(p.windows.word(), 'shown'); assert.equal(p.windows.withheld(), true, 'the handle still withholds: required and uncertified'); assert.equal(p.windows.mayReveal(), false);
  const answer = p.status({});
  assert.equal(answer.video, false); assert.equal(answer.window, 'shown');
  assert.equal(answer.withheld, false, 'a voice call has no video to hide'); assert.equal(answer.withheldNote, '');
  assert.equal(callResponseOk('call.status', answer), true, 'and the dispatcher accepts that answer');
});

test('MSGR-11.289 N3b control: a VIDEO call with the same peer and policy answers withheld true with the closed note', async () => {
  const p = callFlow();
  assert.equal(await p.f.call.place(rowRef, { video: true }), true);
  const answer = p.status({});
  assert.equal(answer.video, true); assert.equal(answer.withheld, true); assert.equal(answer.withheldNote, withheldNoteText);
  assert.equal(callResponseOk('call.status', answer), true);
});

test('MSGR-11.289 N3c the relay re-derives it: a voice status claiming withheld is refused, a video one is accepted, a withheld without a window stays refused', async () => {
  const voice = callFlow(); await voice.f.call.place(rowRef);
  const video = callFlow(); await video.f.call.place(rowRef, { video: true });
  const quiet = voice.status({}), loud = video.status({});
  assert.equal(callResponseOk('call.status', quiet), true, 'control: the real voice answer');
  assert.equal(callResponseOk('call.status', { ...quiet, withheld: true, withheldNote: withheldNoteText }), false, 'voice + withheld true is not a status main can produce');
  assert.equal(callResponseOk('call.status', { ...loud, withheld: true, withheldNote: withheldNoteText }), true);
  assert.equal(callResponseOk('call.status', { ...loud, window: 'none', withheld: true, withheldNote: withheldNoteText }), false, 'MSGR-16.3: still only with a window');
  assert.equal(callResponseOk('call.status', { ...loud, withheld: true, withheldNote: '' }), false, 'MSGR-16.3: the note is the closed copy exactly when withheld');
});
