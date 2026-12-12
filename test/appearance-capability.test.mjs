// MSGR-16.5-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over appearance-boundary.ts
// and appearance.ts on a REAL encrypted device store: the registry entries (newest last), the exact schemas, the preload and
// main.ts wiring, whole-call refusals (malformed payload, a mode outside the closed set, extra fields, a foreign sender) with
// nothing written, and no identifier or key in any answer. MSGR-11.162-DESKTOP N1: the launch restore waits for the store open,
// not the whole composeLink (source pins: main.ts imports electron).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as boundaryModule from '../dist/main/appearance-boundary.js';
import { appearanceFormat, appearanceNamespace, appearanceRecordId, createAppearance } from '../dist/main/appearance.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { fakeSecretStore, snapshotTree } from './fixtures/fake-secret-store.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/index.html';
const refused = /capability refused/;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-appearance-cap-'));
  const opened = await openDeviceStore(dir, fakeSecretStore().store);
  assert.equal(opened.ok, true);
  const box = { store: opened.store };
  const service = createAppearance({ store: () => box.store });
  const handlers = boundaryModule.appearanceBoundary(() => service);
  t.after(async () => { await service.settled(); opened.store.close(); await rm(dir, { recursive: true, force: true }); });
  const call = (channel, payload, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });
  return { dir, box, store: opened.store, service, handlers, call };
}

test('the registry gains exactly appearance.status and appearance.set, appended after backups.status (then MSGR-14.24-DESKTOP voice.*, MSGR-23.4-DESKTOP stories.* and MSGR-16.1-DESKTOP privacy.*): a mode word in, a mode word / saved flag out; no id, aci or key field', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-57, -55), ['appearance.status', 'appearance.set']); // MSGR-15.9-DESKTOP appended six call.*, MSGR-15.14-DESKTOP the four calls.* channels
  assert.deepEqual(capabilities['appearance.status'], { request: {}, response: { schemaVersion: 'number', mode: 'string' } });
  assert.deepEqual(capabilities['appearance.set'], { request: { mode: 'string' }, response: { schemaVersion: 'number', saved: 'boolean' } });
  for (const channel of ['appearance.status', 'appearance.set']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|device|account/i, `${channel}.${field}`);
    }
  }
  assert.deepEqual(Object.keys(boundaryModule), ['appearanceBoundary']);
  assert.match(await read('src/preload/preload.cjs'), /'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  const main = await read('src/main/main.ts');
  assert.match(main, /const appearance = createAppearance\(\{ store: \(\) => openStore \}\);/, 'main.ts composes the service over the one device store, its only port');
  assert.match(main, /\.\.\.appearanceBoundary\(\(\) => appearance, paintTheme\),/, 'main.ts serves the appearance table');
});

test('AC1 first paint: main.ts sets nativeTheme.themeSource from the restored record BEFORE the window loads, follows every set, and resets on a wipe', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /const paintTheme = \(mode: AppearanceMode\): void => \{ nativeTheme\.themeSource = mode; \};/);
  const ready = main.slice(main.indexOf('void app.whenReady()'));
  assert.ok(ready.indexOf('launchLink = composeLink();') >= 0 && ready.indexOf('launchLink = composeLink();') < ready.indexOf('paintTheme(await restoredAppearance());'),
    'the restore waits on the launch\'s store open');
  assert.ok(ready.indexOf('paintTheme(await restoredAppearance());') >= 0, 'the stored mode paints the OS colour scheme');
  assert.ok(ready.indexOf('paintTheme(await restoredAppearance());') < ready.indexOf('void openWindow(firstScale);'), 'before the window exists, so its first paint is right');
  assert.match(main, /resetWindows: \(\) => \{ paintTheme\('system'\);/, 'a wipe removes the record, so the session goes back to Match system');
  assert.match(main, /setTimeout\(\(\) => resolve\(null\), appearanceRestoreWaitMs\)/, 'the wait for the store is bounded');
});

test('MSGR-11.162 N1: the launch restore waits for the store open only, not the rest of composeLink (disappearing sweep, stories start); the 1500 ms cap stays', async () => {
  const main = await read('src/main/main.ts');
  const link = main.slice(main.indexOf('export async function composeLink()'));
  const opened = link.indexOf('openStore = opened.store; storeOpened();');
  assert.ok(opened >= 0 && opened < link.indexOf('await disappearing.sweepNow()'), 'composeLink signals the open store BEFORE the sweep and the stories start');
  const restore = main.slice(main.indexOf('async function restoredAppearance()'));
  assert.match(restore.slice(0, restore.indexOf('return appearance.restore();')),
    /await Promise\.race\(\[launchStore, launchLink\.then\(\(\) => null, \(\) => null\), new Promise\(\(resolve\) => \{ timer = setTimeout\(\(\) => resolve\(null\), appearanceRestoreWaitMs\); \}\)\]\);/,
    'the race: store opened (the awaited signal), composeLink settled (an early return: unconfigured / failed open) or the timer');
  const ready = main.slice(main.indexOf('void app.whenReady()'));
  const armed = ready.indexOf('launchStore = new Promise((resolve) => { storeOpened = resolve; });');
  assert.ok(armed >= 0 && armed < ready.indexOf('launchLink = composeLink();'), 'the signal exists before composeLink can resolve it');
});

test('AC1: appearance.set hands every closed-set mode to the session theme (main\'s nativeTheme), saved or not; a refused mode touches nothing', async (t) => {
  const f = await fixture(t);
  const painted = [];
  const handlers = boundaryModule.appearanceBoundary(() => f.service, (mode) => painted.push(mode));
  const call = (payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel: 'appearance.set', payload });
  assert.deepEqual(await call({ mode: 'dark' }), { schemaVersion: 1, saved: true });
  f.box.store = null;
  assert.deepEqual(await call({ mode: 'light' }), { schemaVersion: 1, saved: false });
  f.box.store = f.store;
  await assert.rejects(call({ mode: 'blue' }), refused);
  await assert.rejects(handlers['appearance.set']({ mode: 'blue' }), /appearance refused/, 'the handler itself refuses a mode outside the set');
  assert.deepEqual(painted, ['dark', 'light'], 'the session theme follows each choice; nothing for a refused mode');
  await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel: 'appearance.status', payload: {} });
  assert.deepEqual(painted, ['dark', 'light'], 'a status read paints nothing');
});

test('AC1: appearance.status answers Match system on a fresh store; appearance.set persists Light / Dark / System and status follows (production dispatcher)', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode: 'system' });
  for (const mode of ['dark', 'light', 'system', 'dark']) {
    assert.deepEqual(await f.call('appearance.set', { mode }), { schemaVersion: 1, saved: true }, mode);
    assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode });
  }
  assert.deepEqual(f.store.get(appearanceNamespace, appearanceRecordId), { format: appearanceFormat, mode: 'dark' }, 'the mode word only');
  // A closed store: Match system read, nothing saved (saved: false), never an error the renderer must handle.
  f.box.store = null;
  assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode: 'system' });
  assert.deepEqual(await f.call('appearance.set', { mode: 'light' }), { schemaVersion: 1, saved: false });
  f.box.store = f.store;
  assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode: 'dark' });
});

test('a mode outside the closed set, a malformed payload, extra fields or a foreign sender is refused whole before anything is written', async (t) => {
  const f = await fixture(t);
  await f.call('appearance.set', { mode: 'light' });
  await f.service.settled();
  const before = await snapshotTree(f.dir);
  const calls = [['appearance.set', { mode: 'blue' }], ['appearance.set', { mode: 'Dark' }], ['appearance.set', { mode: '' }], ['appearance.set', { mode: 1 }],
    ['appearance.set', { mode: null }], ['appearance.set', {}], ['appearance.set', { mode: 'dark', sync: true }], ['appearance.set', { theme: 'dark' }],
    ['appearance.set', ['dark']], ['appearance.set', null], ['appearance.status', { mode: 'dark' }], ['appearance.status', null], ['appearance.sync', {}]];
  for (const [channel, payload] of calls) await assert.rejects(f.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
  await assert.rejects(f.call('appearance.set', { mode: 'dark' }, 'https://example.com/'), refused);
  await assert.rejects(f.call('appearance.status', {}, 'file:///etc/passwd'), refused);
  await f.service.settled();
  assert.deepEqual(await snapshotTree(f.dir), before, 'no refused call moved a byte of the store');
  assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode: 'light' });
});

test('an off-schema stored record answers Match system and is never overwritten through the capability', async (t) => {
  const f = await fixture(t);
  await f.store.put(appearanceNamespace, appearanceRecordId, { format: appearanceFormat, mode: 'dark', chatColor: 'ultramarine' });
  assert.deepEqual(await f.call('appearance.status', {}), { schemaVersion: 1, mode: 'system' });
  assert.deepEqual(await f.call('appearance.set', { mode: 'light' }), { schemaVersion: 1, saved: false });
  assert.deepEqual(f.store.get(appearanceNamespace, appearanceRecordId), { format: appearanceFormat, mode: 'dark', chatColor: 'ultramarine' });
});
