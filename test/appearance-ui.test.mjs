// MSGR-16.5-DESKTOP AC1 through the shipped renderer path: the verbatim ui.js (rail toggle), settings-sections.js (Settings >
// Appearance, shown by settings-nav.js) and appearance.js over the shipped index.html markup (fixtures/appearance/appearance-ui.mjs), the production
// dispatcher, the production appearance boundary and a REAL encrypted device store. A relaunch is a store close + reopen, a fresh
// service and a fresh window. "Every window": the production app opens one BrowserWindow today, each loading the same entrypoint,
// so every window runs its own appearance.js over the same record; two harness windows over ONE dispatcher + store prove the
// convergence as a MEASURED change of the second window's html[data-theme] (the live single window's paint is the Electron
// layout evidence's). The theme values themselves are the shared generated tokens.css: html[data-theme] light | dark outranks
// its @media (prefers-color-scheme) block and no attribute lets the OS decide (pinned by workspace-ui.test.mjs and
// design-tokens.test.mjs), so these tests measure the attribute, the rail toggle's label (ui.js repaints it from the OS mode
// only while no explicit mode is set) and the writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appearanceBoundary } from '../dist/main/appearance-boundary.js';
import { appearanceFormat, appearanceNamespace, appearanceRecordId, createAppearance } from '../dist/main/appearance.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { loadAppearanceWindow } from './fixtures/appearance/appearance-ui.mjs';
import { fakeSecretStore } from './fixtures/fake-secret-store.mjs';
import { within } from './fixtures/settings/settings-ui.mjs';

const toLight = 'Switch to light mode', toDark = 'Switch to dark mode';

/** One launch of the main process: the store through the production path, the service and boundary as main.ts composes them. */
async function launch(dataDir, secretStore) {
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true, 'the store opens');
  const box = { store: opened.store };
  const service = createAppearance({ store: () => box.store });
  return { store: opened.store, box, service, handlers: appearanceBoundary(() => service), close: async () => { await service.settled(); opened.store.close(); } };
}
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'msgr-appearance-ui-'));
  const { store: secretStore } = fakeSecretStore();
  const launches = [];
  const next = async () => { const l = await launch(dataDir, secretStore); launches.push(l); return l; };
  t.after(async () => { for (const l of launches) await l.close().catch(() => undefined); await rm(dataDir, { recursive: true, force: true }); });
  return { next };
}
const record = (l) => l.store.get(appearanceNamespace, appearanceRecordId);
function assertStatus(w, state, copy) {
  const note = w.by('appearance-status');
  assert.equal(w.dom.visible(note), true, 'the status copy is visible in Settings > Appearance');
  assert.equal(note.getAttribute('role'), 'status'); assert.equal(note.getAttribute('aria-live'), 'polite');
  assert.equal(note.dataset.state, state); assert.match(note.textContent, copy);
}

/** Pause one actual dispatcher answer; wait on its arrival, never an elapsed delay. Later calls still use production. */
function holdReply(t, channel, occurrence = 1) {
  const entered = Promise.withResolvers(), released = Promise.withResolvers(), saved = Promise.withResolvers();
  let seen = 0;
  t.after(() => released.resolve());
  return {
    reply: (name, _payload, answer) => {
      if (name === 'appearance.set') saved.resolve(answer);
      if (name !== channel || ++seen !== occurrence) return answer;
      entered.resolve(answer);
      return released.promise.then(() => answer);
    },
    entered: () => within(entered.promise, `held ${channel} answer arrived`),
    saved: () => within(saved.promise, 'appearance.set reached the store'),
    release: () => released.resolve(),
  };
}

test('AC1 fresh install: nothing stored leaves html[data-theme] absent, so the OS decides; an OS change repaints (System reacts), with no write', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers, osLight: false });
  await w.idle('restored');
  assertStatus(w, 'idle', /Your theme choice applies to this computer only/);
  assert.doesNotMatch(w.by('appearance').textContent, /Saved on this computer|app opens with your choice after a restart/, 'no save has been confirmed');
  assert.equal(w.theme(), null, 'no override: tokens.css follows prefers-color-scheme');
  assert.deepEqual(w.checked(), ['system'], 'Match system is the checked card');
  assert.equal(w.rail.getAttribute('aria-label'), toLight, 'dark OS');
  w.setOs(true); await w.idle('OS turned light');
  assert.equal(w.rail.getAttribute('aria-label'), toDark, 'System mode reacts to the OS change (measured repaint of the toggle)');
  assert.equal(w.theme(), null);
  w.setOs(false); await w.idle('OS turned dark');
  assert.equal(w.rail.getAttribute('aria-label'), toLight);
  assert.equal(w.reads(), 1, 'one appearance.status at load'); assert.deepEqual(w.sets(), [], 'restoring and following the OS write nothing');
  assert.equal(record(l), undefined, 'nothing stored');
});

test('AC1 explicit choice: a trusted Dark in Settings > Appearance lands exactly one appearance.set and the sealed record', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers });
  await w.idle('restored');
  w.click(w.choice('dark')); await w.idle('dark chosen');
  assertStatus(w, 'saved', /Saved on this computer: the app opens with your choice after a restart/);
  assert.equal(w.theme(), 'dark'); assert.deepEqual(w.checked(), ['dark']);
  assert.deepEqual(w.sets(), ['dark'], 'exactly one write');
  assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' });
  w.click(w.choice('dark')); await w.idle('dark chosen again');
  assert.deepEqual(w.sets(), ['dark'], 'the same choice again writes nothing');
  // Keyboard: arrows move and choose within the group (trusted), and the choice is saved the same way.
  w.choice('dark').focus(); w.key(w.choice('dark'), 'ArrowLeft'); await w.idle('arrow to light');
  assert.equal(w.theme(), 'light'); assert.deepEqual(w.sets(), ['dark', 'light']);
  assert.deepEqual(record(l), { format: appearanceFormat, mode: 'light' });
});

test('AC1 rail toggle: a trusted click on #rail-theme (ui.js) persists the toggled mode; the Settings group follows it', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers, osLight: false });
  await w.idle('restored');
  w.click(w.rail); await w.idle('rail toggled');
  assert.equal(w.theme(), 'light', 'from the dark OS mode the toggle chooses light');
  assert.deepEqual(w.sets(), ['light']); assert.deepEqual(record(l), { format: appearanceFormat, mode: 'light' });
  assert.deepEqual(w.checked(), ['light'], 'settings-sections.js repaints the checked card');
  w.click(w.rail); await w.idle('rail toggled back');
  assert.equal(w.theme(), 'dark'); assert.deepEqual(w.sets(), ['light', 'dark']); assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' });
});

test('AC1 relaunch: the stored choice is restored before any input, in Settings and on the toggle, with no write', async (t) => {
  const s = await setup(t);
  const first = await s.next();
  const w1 = await loadAppearanceWindow({ handlers: first.handlers });
  await w1.idle('first launch');
  w1.click(w1.choice('dark')); await w1.idle('dark chosen');
  await first.close();
  const second = await s.next();
  const w2 = await loadAppearanceWindow({ handlers: second.handlers, osLight: true });
  await w2.idle('relaunched');
  assert.equal(w2.theme(), 'dark', 'restored over a light OS');
  assert.deepEqual(w2.checked(), ['dark']);
  assert.equal(w2.rail.getAttribute('aria-label'), toLight, 'the toggle is labelled for the restored mode');
  assert.deepEqual(w2.sets(), [], 'a restore is never echoed as a write');
});

test('AC1 OS changes only in System mode: with Dark chosen an OS flip changes nothing measured; Match system reacts again (control)', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers, osLight: false });
  await w.idle('restored');
  w.click(w.choice('dark')); await w.idle('dark chosen');
  const label = w.rail.getAttribute('aria-label'), writes = w.sets().length;
  for (const light of [true, false, true]) {
    w.setOs(light); await w.idle(`OS light=${light}`);
    assert.equal(w.theme(), 'dark', 'the explicit mode holds'); assert.equal(w.rail.getAttribute('aria-label'), label, 'no repaint');
  }
  assert.equal(w.sets().length, writes, 'an OS change writes nothing');
  // Positive control, separately: Match system removes the override, saves 'system', and the OS decides again.
  w.click(w.choice('system')); await w.idle('match system');
  assert.equal(w.theme(), null); assert.deepEqual(w.sets(), ['dark', 'system']);
  assert.deepEqual(record(l), { format: appearanceFormat, mode: 'system' });
  assert.equal(w.rail.getAttribute('aria-label'), toDark, 'the OS is light now');
  w.setOs(false); await w.idle('OS dark');
  assert.equal(w.rail.getAttribute('aria-label'), toLight, 'System mode reacts');
});

test('AC1 every window: a choice in one window repaints another over the same store on its 3 s re-read; a hidden window reads nothing', async (t) => {
  const s = await setup(t), l = await s.next();
  const a = await loadAppearanceWindow({ handlers: l.handlers }), b = await loadAppearanceWindow({ handlers: l.handlers });
  await a.idle('window A'); await b.idle('window B');
  a.click(a.choice('light')); await a.idle('A chose light');
  assert.equal(b.theme(), null, 'before B re-reads');
  await b.advance(2999, 'B at 2999 ms');
  assert.equal(b.theme(), null, 'not yet');
  await b.advance(1, 'B at 3000 ms');
  assert.equal(b.theme(), 'light', 'window B repainted (measured attribute change)');
  assert.deepEqual(b.checked(), ['light']);
  assert.deepEqual(b.sets(), [], 'applying another window\'s choice is never echoed as a write');
  // Hidden: B reads nothing while hidden; it converges once visible again.
  b.setHidden(true);
  a.click(a.choice('dark')); await a.idle('A chose dark');
  const readsHidden = b.reads();
  await b.advance(9000, 'B hidden for 9 s');
  assert.equal(b.reads(), readsHidden, 'a hidden page polls nothing'); assert.equal(b.theme(), 'light');
  b.setHidden(false);
  await b.advance(3000, 'B visible again');
  assert.equal(b.theme(), 'dark'); assert.deepEqual(b.sets(), []);
  // And back the other way: B's own choice reaches A.
  b.click(b.rail); await b.idle('B toggled');
  assert.equal(b.theme(), 'light'); assert.deepEqual(b.sets(), ['light']);
  await a.advance(3000, 'A re-reads');
  assert.equal(a.theme(), 'light');
  assert.deepEqual(a.sets(), ['light', 'dark'], 'A wrote only its own two choices');
});

test('AC1 poll cost: outside Settings no appearance.status is asked after the load read; opening Settings re-reads at once, then every 3 s', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers, view: 'workspace' });
  await w.idle('restored in the workspace');
  assert.equal(w.reads(), 1, 'the one load read');
  await w.advance(30000, 'workspace for 30 s');
  assert.equal(w.reads(), 1, 'no IPC poll while Settings is not the view');
  await l.service.save('dark'); // another window
  w.dom.body.dataset.view = 'settings'; await w.idle('Settings opened');
  assert.equal(w.reads(), 2, 'opening Settings re-reads'); assert.equal(w.theme(), 'dark', 'and applies the moved mode');
  await w.advance(3000, 'Settings for 3 s');
  assert.equal(w.reads(), 3, 'the 3 s re-read runs while Settings shows');
  w.dom.body.dataset.view = 'workspace'; await w.idle('back to the workspace');
  await w.advance(30000, 'workspace again');
  assert.equal(w.reads(), 3, 'and stops once it is left'); assert.deepEqual(w.sets(), []);
});

test('AC1 failure boundary: a failed save from the rail toggle outside Settings is SHOWN in the workspace and said once', async (t) => {
  const s = await setup(t), l = await s.next();
  let fail = true;
  l.box.store = {
    get: (...args) => l.store.get(...args),
    put: (...args) => (fail ? Promise.reject(new Error('controlled store write failure')) : l.store.put(...args)),
  };
  const w = await loadAppearanceWindow({ handlers: l.handlers, view: 'workspace' });
  await w.idle('restored in the workspace');
  const note = w.by('appearance-note'), live = w.by('appearance-live');
  assert.equal(w.dom.visible(note), false, 'nothing shown before a choice');
  assert.equal(live.getAttribute('role'), 'status'); assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(w.dom.visible(live), true, 'the live region is never inside a hidden section');
  w.click(w.rail); await w.idle('rail toggled, write rejected');
  assert.equal(w.theme(), 'light', 'the session is themed'); assert.deepEqual(w.sets(), ['light']);
  assert.equal(w.dom.visible(w.by('appearance-status')), false, 'Settings > Appearance is hidden here');
  assert.equal(w.dom.visible(note), true, 'the unsaved copy is visible in the workspace');
  assert.match(note.textContent, /Not saved\. Your theme choice applies only for this session/);
  assert.match(live.textContent, /Not saved\. Your theme choice applies only for this session/, 'and announced');
  // A later save that lands clears both; so does opening Settings, whose own status line then carries the state.
  fail = false;
  w.click(w.rail); await w.idle('rail toggled, saved');
  assert.deepEqual(w.sets(), ['light', 'dark']); assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' });
  assert.equal(w.dom.visible(note), false); assert.equal(live.textContent, '');
  fail = true;
  w.click(w.rail); await w.idle('rail toggled, rejected again');
  assert.equal(w.dom.visible(note), true);
  w.dom.body.dataset.view = 'settings'; await w.idle('Settings opened');
  assert.equal(w.dom.visible(note), false, 'inside Settings the section\'s own status line shows it');
  assertStatus(w, 'unsaved', /Not saved\. Your theme choice applies only for this session/);
  assert.equal(w.theme(), 'light', 'the re-read on opening Settings keeps the session choice');
});

test('AC1 failure boundary: script-made clicks and keys persist nothing; an untrusted rail click is never saved', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers });
  await w.idle('restored');
  for (const mode of ['light', 'dark', 'system']) { w.click(w.choice(mode), { untrusted: true }); w.key(w.choice(mode), 'ArrowRight', { untrusted: true }); }
  await w.idle('script-made choices');
  assert.equal(w.theme(), null, 'settings-sections.js chose nothing'); assert.deepEqual(w.sets(), []);
  w.click(w.rail, { untrusted: true }); await w.idle('script-made rail click');
  assert.deepEqual(w.sets(), [], 'nothing saved'); assert.equal(record(l), undefined);
});

test('AC1 failure boundary: a closed store answers Match system and saves nothing; the choice still themes this session, with no retry storm', async (t) => {
  const s = await setup(t), l = await s.next();
  l.box.store = null;
  const w = await loadAppearanceWindow({ handlers: l.handlers });
  await w.idle('restored over a closed store');
  w.click(w.choice('dark')); await w.idle('dark chosen');
  assert.equal(w.theme(), 'dark', 'the session is themed'); assert.deepEqual(w.sets(), ['dark'], 'one attempt');
  assertStatus(w, 'unsaved', /Not saved\. Your theme choice applies only for this session/);
  assert.doesNotMatch(w.by('appearance').textContent, /Saved on this computer|app opens with your choice after a restart/, 'a refused write never claims success');
  await w.advance(9000, 'three re-reads');
  assert.equal(w.theme(), 'dark', 'an unchanged (system) read never overwrites the session choice'); assert.deepEqual(w.sets(), ['dark'], 'no retry storm');
  assertStatus(w, 'unsaved', /Choose a theme again to retry/);
  l.box.store = l.store;
  assert.equal(record(l), undefined, 'nothing was written');
});

test('AC1 failure boundary: a rejected store write shows unsaved copy, keeps the session theme, and a successful explicit retry clears it', async (t) => {
  const s = await setup(t), l = await s.next();
  let fail = true;
  l.box.store = {
    get: (...args) => l.store.get(...args),
    put: (...args) => { if (fail) return Promise.reject(new Error('controlled store write failure')); return l.store.put(...args); },
  };
  const w = await loadAppearanceWindow({ handlers: l.handlers });
  await w.idle('restored before write failure');
  w.click(w.choice('dark')); await w.idle('store write rejected');
  assert.equal(w.theme(), 'dark'); assert.deepEqual(w.sets(), ['dark']); assert.equal(record(l), undefined);
  assertStatus(w, 'unsaved', /Not saved\. Your theme choice applies only for this session/);
  assert.doesNotMatch(w.by('appearance').textContent, /Saved on this computer|app opens with your choice after a restart/);
  await w.advance(9000, 'polling after write rejection');
  assert.equal(w.theme(), 'dark'); assert.deepEqual(w.sets(), ['dark'], 'no automatic retry');
  assertStatus(w, 'unsaved', /Choose a theme again to retry/);
  fail = false;
  w.click(w.choice('dark')); await w.idle('explicit retry saved');
  assert.deepEqual(w.sets(), ['dark', 'dark']); assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' });
  assertStatus(w, 'saved', /Saved on this computer: the app opens with your choice after a restart/);
  assert.doesNotMatch(w.by('appearance').textContent, /Not saved|only for this session|retry/);
});

test('AC1 startup navigation: Tab and Shift during a delayed read write nothing and allow the saved Dark choice to restore', async (t) => {
  for (const control of ['radio', 'rail']) for (const key of ['Tab', 'Shift']) {
    await t.test(`${key} on ${control}`, async (t) => {
      const s = await setup(t), l = await s.next();
      await l.service.save('dark');
      const held = holdReply(t, 'appearance.status');
      const w = await loadAppearanceWindow({ handlers: l.handlers, osLight: true, reply: held.reply });
      assert.equal((await held.entered()).mode, 'dark', 'the saved preference is waiting to restore');
      const target = control === 'radio' ? w.choice('system') : w.rail;
      target.focus(); w.key(target, key);
      held.release(); await w.idle(`${key} delivered and initial restore settled`);
      assert.deepEqual(w.sets(), [], 'navigation is not a theme choice, even before the stored baseline is known');
      assert.equal(w.theme(), 'dark', 'navigation never invalidates the restore answer');
      assert.deepEqual(w.checked(), ['dark']); assert.equal(w.rail.getAttribute('aria-label'), toLight);
      assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' }, 'navigation never overwrites the encrypted preference');
    });
  }
});

test('AC1 startup race: a trusted choice saves while the first read is delayed, and its stale answer cannot replace the choice', async (t) => {
  const s = await setup(t), l = await s.next();
  await l.service.save('light');
  const held = holdReply(t, 'appearance.status');
  const w = await loadAppearanceWindow({ handlers: l.handlers, reply: held.reply });
  assert.equal((await held.entered()).mode, 'light', 'the pending read captured the old choice');
  w.click(w.choice('dark'));
  assert.equal((await held.saved()).saved, true, 'input does not wait for the first read');
  assert.deepEqual(record(l), { format: appearanceFormat, mode: 'dark' });
  held.release(); await w.idle('startup read and save settled');
  assert.equal(w.theme(), 'dark', 'the late Light answer never overwrites Dark');
  assert.deepEqual(w.checked(), ['dark']); assert.deepEqual(w.sets(), ['dark']);
});

test('AC1 startup failure: a refused initial read does not prevent a trusted choice from persisting', async (t) => {
  const s = await setup(t), l = await s.next();
  const w = await loadAppearanceWindow({ handlers: l.handlers, reply: (channel, _payload, answer) => {
    if (channel === 'appearance.status') throw new Error('controlled read failure');
    return answer;
  } });
  await w.idle('initial read refused');
  w.click(w.choice('light')); await w.idle('choice after read refusal');
  assert.equal(w.theme(), 'light'); assert.deepEqual(w.sets(), ['light']);
  assert.deepEqual(record(l), { format: appearanceFormat, mode: 'light' });
  await w.advance(9000, 'later reads refused');
  assert.equal(w.theme(), 'light'); assert.deepEqual(w.sets(), ['light'], 'no echo or retry storm');
});

test('AC1 startup failure: an unsuccessful save before the first read keeps the session choice when polling resumes', async (t) => {
  const s = await setup(t), l = await s.next();
  l.box.store = null;
  const held = holdReply(t, 'appearance.status');
  const w = await loadAppearanceWindow({ handlers: l.handlers, reply: held.reply });
  await held.entered();
  w.click(w.choice('dark'));
  assert.equal((await held.saved()).saved, false, 'the closed store refused the write');
  held.release(); await w.idle('failed save and stale first read settled');
  await w.advance(9000, 'polling after the refused save');
  assert.equal(w.theme(), 'dark', 'learning the stored baseline preserves this session');
  assert.deepEqual(w.sets(), ['dark']); assert.equal(record(l), undefined);
  assertStatus(w, 'unsaved', /Not saved\. Your theme choice applies only for this session/);
});

test('AC1 rapid choices: one write stays in flight; intervening choices coalesce to the last mode', async (t) => {
  const s = await setup(t), l = await s.next();
  const held = holdReply(t, 'appearance.set');
  const w = await loadAppearanceWindow({ handlers: l.handlers, reply: held.reply });
  await w.idle('restored');
  w.click(w.choice('dark')); await held.entered();
  assertStatus(w, 'saving', /Saving on this computer/);
  assert.doesNotMatch(w.by('appearance').textContent, /Saved on this computer|app opens with your choice after a restart/, 'no success claim while the answer is pending');
  w.click(w.choice('light')); w.click(w.choice('system'));
  assert.deepEqual(w.sets(), ['dark'], 'no second request until the first answer settles');
  held.release(); await w.idle('coalesced choice saved');
  assert.deepEqual(w.sets(), ['dark', 'system'], 'only the final intervening choice is written');
  assert.equal(w.theme(), null); assert.deepEqual(record(l), { format: appearanceFormat, mode: 'system' });
  assertStatus(w, 'saved', /Saved on this computer/);
});

test('AC1 poll race: an old status answer cannot overwrite a newer local choice or echo another write', async (t) => {
  const s = await setup(t), l = await s.next();
  const held = holdReply(t, 'appearance.status', 2);
  const w = await loadAppearanceWindow({ handlers: l.handlers, reply: held.reply });
  await w.idle('restored');
  await l.service.save('light'); // another window
  const polling = w.advance(3000, 'poll with delayed answer');
  assert.equal((await held.entered()).mode, 'light');
  w.click(w.choice('dark')); await held.saved();
  held.release(); await polling;
  assert.equal(w.theme(), 'dark', 'the poll captured Light before this window chose Dark');
  assert.deepEqual(w.sets(), ['dark']); assert.equal(l.service.restore(), 'dark');
});

test('one owner of the rail toggle\'s label: ui.js relabels on any html[data-theme] change; settings-sections.js and appearance.js hold no copy of it', async (t) => {
  const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const path of ['src/renderer/appearance.js', 'src/renderer/settings-sections.js']) {
    const source = (await read(path)).replace(/^\s*\/\/[^\n]*$/gm, '');
    assert.doesNotMatch(source, /Switch to (dark|light) mode/, `${path} carries no rail label copy`);
    assert.doesNotMatch(source, /prefers-color-scheme/, `${path} computes no effective mode`);
  }
  assert.match(await read('src/renderer/ui.js'), /new MutationObserver\(label\)\.observe\(root, \{ attributes: true, attributeFilter: \['data-theme'\] \}\);/);
  // Measured: a restored mode (appearance.js) and a Settings choice (settings-sections.js) both relabel the toggle through ui.js.
  const s = await setup(t), l = await s.next();
  await l.service.save('light');
  const w = await loadAppearanceWindow({ handlers: l.handlers, osLight: false });
  await w.idle('restored light over a dark OS');
  assert.equal(w.rail.getAttribute('aria-label'), toDark, 'relabelled for the restored Light');
  w.click(w.choice('system')); await w.idle('Match system');
  assert.equal(w.rail.getAttribute('aria-label'), toLight, 'relabelled for the dark OS');
});
