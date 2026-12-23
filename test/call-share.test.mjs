// MSGR-15.12-DESKTOP: the PRODUCTION share controller (dist/main/call-share.js) over injected ports (fixtures/calls/share-ports.mjs): the listing's opaque refs,
// bounded control-free labels, own-window exclusion, the 32-row cap, the 60 s expiry versus an explicit release, the OS consent words, the lock, the MSGR-12.2
// decision and the recheck. The timer and the refs are injected; nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElectronShare } from '../dist/main/call-share-electron.js';
import { createShareController, shareDecision, shareLabelOf, shareListMs } from '../dist/main/call-share.js';
import { certifiedRecords } from '../dist/main/protection-capability.js';
import { shareRig, sources } from './fixtures/calls/share-ports.mjs';

const hex = /^[0-9a-f]{32}$/;
const rowsOf = (c, count) => Array.from({ length: count }, (_, index) => c.source(index));

test('MSGR-15.12 the listing is opaque: a per-listing 32-hex ref, a closed kind and a bounded label per row; no source id or thumbnail field exists', async () => {
  const { controller } = shareRig();
  assert.deepEqual(await controller.list(), { state: 'ready', count: 2, revision: 1 });
  const rows = rowsOf(controller, 2);
  assert.deepEqual(rows.map((r) => [r.kind, r.label]), [['display', 'Entire screen'], ['window', 'Quarterly plan']]);
  for (const row of rows) { assert.match(row.ref, hex); assert.deepEqual(Object.keys(row).sort(), ['kind', 'label', 'ref']); assert.doesNotMatch(JSON.stringify(row), /screen:|window:/, 'no source id (screen:1:0) in a row'); }
  assert.equal(controller.source(2), null);
  assert.equal(controller.source(-1), null);
  const second = await controller.list();
  assert.equal(second.revision, 2, 'each listing has its own revision');
  assert.notEqual(rowsOf(controller, 2)[0].ref, rows[0].ref, 'refs are per listing');
});

test('MSGR-15.12 labels are control-stripped, whitespace-collapsed and cut to 96 characters; an empty title reads as its kind', () => {
  assert.equal(shareLabelOf('  Plan\u0000\u001b[31m\ttitle\n\u0085x  ', 'window'), 'Plan [31m title x');
  assert.equal(shareLabelOf('é'.repeat(200), 'window').length, 96);
  assert.equal(Array.from(shareLabelOf('\u{1F600}'.repeat(200), 'window')).length <= 96, true);
  assert.equal(shareLabelOf('   ', 'display'), 'Screen');
  assert.equal(shareLabelOf(undefined, 'window'), 'Window');
});

test('MSGR-15.12 Messenger\'s own windows are never listed, duplicates collapse, anything off-grammar is dropped and at most 32 rows are held', async () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `window:${100 + i}:0`, kind: 'window', name: `Window ${i}` }));
  const { controller } = shareRig({ listing: [sources.display, sources.window, { ...sources.window }, { id: '', kind: 'window', name: 'no id' }, { id: 'x:1', kind: 'camera', name: 'odd kind' }, ...many], own: ['window:42:0'] });
  const list = await controller.list();
  assert.deepEqual([list.state, list.count], ['ready', 32]);
  const labels = rowsOf(controller, 32).map((r) => r.label);
  assert.equal(labels.includes('Quarterly plan'), false, 'the own window is excluded');
  assert.equal(labels.includes('odd kind') || labels.includes('no id'), false);
  assert.equal(controller.source(32), null);
});

test('MSGR-15.12 OS consent: denied or restricted lists nothing (the OS is never asked for sources); not-determined that is still not granted after the prompt is denied', async () => {
  for (const consent of ['denied', 'restricted']) {
    const rig = shareRig({ consent });
    assert.equal((await rig.controller.list()).state, 'denied');
    assert.equal(rig.state.listCalls, 0, `${consent}: getSources was not called`);
    assert.equal(rig.controller.source(0), null);
  }
  const prompt = shareRig({ consent: 'not-determined' });
  assert.deepEqual([(await prompt.controller.list()).state, prompt.state.listCalls], ['denied', 1]);
  let reads = 0;
  const granted = shareRig({ consent: () => (++reads === 1 ? 'not-determined' : 'granted') });
  assert.equal((await granted.controller.list()).state, 'ready', 'granted by the prompt: the second read decides');
  assert.equal(shareRig({ consent: () => { throw new Error('unreadable'); } }).controller !== null, true);
  assert.equal((await shareRig({ consent: () => { throw new Error('unreadable'); } }).controller.list()).state, 'denied', 'an unreadable consent is not a grant');
});

test('MSGR-15.12 the lock and the failure words: locked lists nothing; a throwing list is unavailable; an empty listing is unavailable', async () => {
  const locked = shareRig({ locked: true });
  assert.deepEqual([(await locked.controller.list()).state, locked.state.listCalls], ['locked', 0]);
  const boom = shareRig();
  boom.state.listing = () => { throw new Error('os failure'); };
  assert.equal((await boom.controller.list()).state, 'unavailable');
  assert.equal((await shareRig({ listing: [] }).controller.list()).state, 'unavailable');
  const lockedDuring = shareRig();
  lockedDuring.state.afterList = () => { lockedDuring.state.locked = true; };
  assert.equal((await lockedDuring.controller.list()).state, 'locked', 'a lock that arrives while the OS lists');
});

test('MSGR-15.12 the listing is held for 60 s: after the timer fired, or after release (Cancel), a ref is unavailable; the two are distinct paths with one answer word', async () => {
  const rig = shareRig();
  await rig.controller.list();
  assert.equal(rig.state.timers[0].ms, shareListMs);
  const ref = rig.controller.source(0).ref;
  rig.expire();
  assert.equal(rig.controller.source(0), null);
  assert.deepEqual(rig.controller.take(ref), { state: 'unavailable' });
  await rig.controller.list();
  const cancelled = rig.controller.source(1).ref;
  rig.controller.release();
  assert.equal(rig.state.timers.at(-1).cancelled, true, 'release cancels the expiry timer');
  assert.deepEqual(rig.controller.take(cancelled), { state: 'unavailable' });
  rig.controller.release();
  assert.equal(rig.controller.capturingDisplay(), false);
});

test('MSGR-15.12 a release or a newer listing overtakes a listing in flight: nothing is held from the older one', async () => {
  const rig = shareRig();
  const gate = { open: null };
  rig.state.afterList = () => { rig.controller.release(); gate.open = true; };
  const first = await rig.controller.list();
  assert.equal(first.state, 'unavailable');
  assert.equal(rig.controller.source(0), null);
});

test('MSGR-15.12 take() spends the listing once and answers the chosen source with its raw id only to its caller; a forged, malformed or older ref gives nothing', async () => {
  const rig = shareRig();
  await rig.controller.list();
  const old = rig.controller.source(1).ref;
  await rig.controller.list();
  assert.deepEqual(rig.controller.take(old), { state: 'unavailable' }, 'a ref of an older listing');
  assert.deepEqual(rig.controller.take('f'.repeat(32)), { state: 'unavailable' }, 'a forged ref');
  assert.deepEqual(rig.controller.take('not-a-ref'), { state: 'unavailable' });
  const fresh = rig.controller.source(1).ref;
  const rig2 = shareRig();
  await rig2.controller.list();
  assert.deepEqual(rig2.controller.take(fresh), { state: 'unavailable' }, 'a ref of another controller\'s listing');
  const taken = rig.controller.take(fresh);
  assert.deepEqual(taken, { state: 'ok', id: 'window:42:0', kind: 'window', label: 'Quarterly plan' });
  assert.equal(Object.isFrozen(taken), true);
  assert.deepEqual(rig.controller.take(fresh), { state: 'unavailable' }, 'a listing is spent by one choice');
});

test('MSGR-15.12 take() re-checks the lock and the own-window exclusion at the moment of the choice', async () => {
  const lock = shareRig();
  await lock.controller.list();
  const ref = lock.controller.source(1).ref;
  lock.state.locked = true;
  assert.deepEqual(lock.controller.take(ref), { state: 'locked' });
  assert.equal(lock.controller.source(1), null, 'the listing was dropped');
  const own = shareRig();
  await own.controller.list();
  const target = own.controller.source(1).ref;
  own.state.own = ['window:42:0']; // the window became one of Messenger's own after it was listed
  assert.deepEqual(own.controller.take(target), { state: 'unavailable' });
});

test('MSGR-15.12 MSGR-12.2 policy: a DISPLAY is withheld while the decision denies and protected content is shown; a window of another app is not; an allowing decision lets both through', async () => {
  const rig = shareRig();
  await rig.controller.list();
  const display = rig.controller.source(0).ref, window = rig.controller.source(1).ref;
  rig.state.protectedNow = true;
  assert.deepEqual(rig.controller.take(display), { state: 'withheld' });
  assert.equal(rig.controller.capturingDisplay(), false, 'a withheld choice captures nothing');
  await rig.controller.list();
  const windowAgain = rig.controller.source(0);
  assert.equal(windowAgain.kind, 'window', 'while withheld the display row is not even offered');
  assert.equal(rig.controller.take(windowAgain.ref).state, 'ok', 'a window of another application is not a display capture');
  assert.ok(display && window);
  const quiet = shareRig();
  await quiet.controller.list();
  assert.equal(quiet.controller.take(quiet.controller.source(0).ref).state, 'ok', 'nothing protected is shown: allowed even though the decision denies');
  const allowed = shareRig({ allow: true, protectedNow: true });
  await allowed.controller.list();
  assert.equal(allowed.controller.take(allowed.controller.source(0).ref).state, 'ok', 'an allowing decision (an injected fixture, never evidence)');
  const onlyDisplays = shareRig({ listing: [sources.display], protectedNow: true });
  assert.equal((await onlyDisplays.controller.list()).state, 'withheld');
});

test('MSGR-15.12 recheck() asks again while a display share runs: withheld once the policy denies and protected content is shown; a window share, a quiet screen and a stopped share are null; a throwing port fails closed', async () => {
  const rig = shareRig();
  await rig.controller.list();
  assert.equal(rig.controller.take(rig.controller.source(0).ref).state, 'ok');
  assert.equal(rig.controller.capturingDisplay(), true);
  assert.equal(rig.controller.recheck(), null, 'nothing protected is shown');
  rig.state.protectedNow = true;
  assert.equal(rig.controller.recheck(), 'withheld');
  rig.controller.release();
  assert.deepEqual([rig.controller.recheck(), rig.controller.capturingDisplay()], [null, false]);
  const win = shareRig({ protectedNow: true });
  await win.controller.list();
  assert.equal(win.controller.take(win.controller.source(0).ref).state, 'ok');
  assert.equal(win.controller.capturingDisplay(), false);
  assert.equal(win.controller.recheck(), null, 'a window share is not withheld');
  const doubt = shareRig();
  await doubt.controller.list();
  doubt.controller.take(doubt.controller.source(0).ref);
  doubt.state.protectedNow = () => { throw new Error('unreadable'); };
  assert.equal(doubt.controller.recheck(), 'withheld', 'an unreadable protection answer reads as protected');
});

test('MSGR-15.12 production decision: the baseline report and the EMPTY certifiedRecords() never allow, whatever the host', () => {
  assert.deepEqual([...certifiedRecords()], []);
  for (const platform of ['darwin', 'win32', 'linux']) {
    const decision = shareDecision({ app: { version: '1.0.0' }, host: { platform, release: '23.0.0', arch: 'arm64', env: {} } })();
    assert.equal(decision.allow, false, platform);
  }
});

test('MSGR-15.12 the Electron adapter lists with no pixels, maps the OS consent only on macOS and never offers a window that is gone', async () => {
  const calls = [];
  const runtime = { desktopCapturer: { getSources: async (options) => { calls.push(options); return [{ id: 'screen:1:0', name: 'Screen 1' }, { id: 'window:7:0', name: 'Doc' }, { id: 'tab:1', name: 'odd' }]; } },
    systemPreferences: { getMediaAccessStatus: (type) => { calls.push(type); return 'restricted'; } } };
  const gone = { isDestroyed: () => true, getMediaSourceId: () => 'window:1:0' }, alive = { isDestroyed: () => false, getMediaSourceId: () => 'window:2:0' }, broken = { isDestroyed: () => false, getMediaSourceId: () => { throw new Error('x'); } };
  const mac = createElectronShare(runtime, { platform: 'darwin', windows: () => [gone, alive, broken, null, undefined] });
  assert.deepEqual((await mac.list()).map((s) => [s.id, s.kind]), [['screen:1:0', 'display'], ['window:7:0', 'window']]);
  assert.deepEqual(calls[0], { types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  assert.equal(mac.consent(), 'restricted');
  assert.deepEqual(mac.ownSources(), ['window:2:0']);
  const linux = createElectronShare(runtime, { platform: 'linux', windows: () => [] });
  assert.equal(linux.consent(), 'granted');
  assert.equal(calls.filter((c) => c === 'screen').length, 1, 'only macOS reads the screen-recording status');
});

test('MSGR-15.12 the share modules never log, never import electron, and never touch content protection', async () => {
  for (const file of ['call-share.ts', 'call-share-electron.ts']) {
    const text = await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text.replace(/\/\*[^]*?\*\/|\/\/.*$/gm, ''), /console\.|setContentProtection|certifiedRecords\(\)\.push|import (?!type )[^;]* from 'electron'/, file);
  }
  const controller = await readFile(new URL('../src/main/call-share.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(controller, /from 'electron'/);
  assert.equal(typeof createShareController, 'function');
});
