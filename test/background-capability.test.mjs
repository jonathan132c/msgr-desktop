// MSGR-16.8-DESKTOP: the background switches' IPC surface through the REAL dispatcher and registry (dist/main/security.js) over the PRODUCTION
// composition (fixtures/background/harness.mjs): the closed shapes and copy, two booleans in and out (no count, name, path or key), the
// per-computer sealed record that is never synced, the OS login registration reconciled after the record (a refusal is `refused`, distinct
// from a store failure `unavailable`), persistence across a re-composition, and the app-lock gate. Every negative has a positive control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lockHarness } from './fixtures/app-lock/harness.mjs';
import { backgroundHarness, entry, RECORD } from './fixtures/background/harness.mjs';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { backgroundCapabilities, backgroundHint, backgroundLabels, backgroundNotes, loginLabel } from '../dist/main/background-security.js';
import { backgroundFormat } from '../dist/main/background-state.js';

const channels = ['background.status', 'background.set'];
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const serve = (channel, answer, payload = {}) => call({ [channel]: () => answer }, channel, payload);
const status = { schemaVersion: 1, enabled: false, openAtLogin: false, loginSupported: true, label: backgroundLabels.other, loginLabel, hint: backgroundHint, state: 'ready', note: '' };

test('MSGR-16.8 AC1 settings: both channels are registered with the reviewed shapes, on the preload allowlist in registry order, and carry only booleans and closed words', async () => {
  assert.deepEqual(Object.keys(backgroundCapabilities), channels);
  for (const channel of channels) assert.equal(capabilities[channel], backgroundCapabilities[channel], channel);
  assert.deepEqual(Object.keys(capabilities['background.status'].request), []); assert.deepEqual(Object.keys(capabilities['background.set'].request), ['enabled', 'openAtLogin']);
  const secrets = /aci|name|text|body|title|ref|id\b|key|token|number|hash|count|unread|path|badge/i;
  for (const channel of channels) for (const spec of [capabilities[channel].request, capabilities[channel].response]) assert.doesNotMatch(Object.keys(spec).join(' '), secrets, channel);
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const channel of channels) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`), `${channel} is on the preload allowlist`);
  assert.doesNotMatch(preload, /Tray|setBadgeCount|setLoginItemSettings/, 'the renderer holds no tray, badge or login-item API');
});

test('MSGR-16.8 AC1 settings: a missing, extra or mistyped field is refused whole as malformed-request; two booleans are accepted', () => {
  for (const [enabled, openAtLogin] of [[true, true], [true, false], [false, true], [false, false]]) assert.equal(validateCapabilityRequest('background.set', { enabled, openAtLogin }).ok, true);
  for (const bad of [{}, { enabled: true }, { openAtLogin: true }, { enabled: 1, openAtLogin: false }, { enabled: 'true', openAtLogin: false }, { enabled: true, openAtLogin: null },
    { enabled: true, openAtLogin: false, count: 3 }, { enabled: true, openAtLogin: false, path: '/x' }]) {
    assert.deepEqual(validateCapabilityRequest('background.set', bad), { ok: false, reason: 'malformed-request' }, JSON.stringify(bad));
  }
  assert.equal(validateCapabilityRequest('background.status', {}).ok, true);
  assert.deepEqual(validateCapabilityRequest('background.status', { enabled: true }), { ok: false, reason: 'malformed-request' });
});

test('MSGR-16.8 AC1 settings: the responses carry only main\'s closed copy; the dispatcher refuses any other label, hint, state, note or field', async () => {
  assert.deepEqual({ ...(await serve('background.status', status)) }, status, 'positive control');
  assert.equal((await serve('background.status', { ...status, label: backgroundLabels.darwin })).label, backgroundLabels.darwin);
  for (const bad of [{ ...status, label: 'Keep it running' }, { ...status, loginLabel: 'Start' }, { ...status, hint: 'x' }, { ...status, state: 'broken' }, { ...status, note: 'free text' },
    { ...status, state: 'unavailable', note: backgroundNotes.unavailable, enabled: true }, { ...status, state: 'unavailable', note: backgroundNotes.unavailable, openAtLogin: true },
    { ...status, count: 3 }, { ...status, schemaVersion: 2 }, { ...status, enabled: 'yes' }]) await assert.rejects(serve('background.status', bad), /capability refused/, JSON.stringify(bad));
  assert.equal((await serve('background.status', { ...status, state: 'unavailable', note: backgroundNotes.unavailable })).state, 'unavailable', 'control: unavailable reads OFF / OFF with its note');
  const set = { schemaVersion: 1, done: true, state: 'saved' }, payload = { enabled: true, openAtLogin: false };
  for (const [state, done] of [['saved', true], ['unchanged', true], ['unavailable', false], ['refused', false]]) assert.equal((await serve('background.set', { ...set, state, done }, payload)).state, state, state);
  for (const bad of [{ ...set, state: 'maybe' }, { ...set, done: false }, { ...set, state: 'refused' }, { ...set, note: 'x' }]) await assert.rejects(serve('background.set', bad, payload), /capability refused/, JSON.stringify(bad));
});

test('MSGR-16.8 AC1 settings: the label is chosen in main by platform (menu bar on macOS, tray elsewhere) and the status says ready only with a usable record', async () => {
  const mac = await backgroundHarness({ platform: 'darwin' }).call('background.status');
  assert.deepEqual([mac.label, mac.state, mac.note, mac.enabled, mac.openAtLogin, mac.loginSupported], ['Keep Messenger in the menu bar when closed', 'ready', '', false, false, true]);
  for (const platform of ['win32', 'linux']) assert.equal((await backgroundHarness({ platform }).call('background.status')).label, 'Keep Messenger in the tray when closed', platform);
  const closed = backgroundHarness({ platform: 'linux' }); closed.state.store = null;
  assert.deepEqual({ ...(await closed.call('background.status')) }, { ...status, state: 'unavailable', note: backgroundNotes.unavailable }, 'a closed store: unavailable, both OFF');
  assert.deepEqual({ ...(await closed.call('background.set', { enabled: true, openAtLogin: false })) }, { schemaVersion: 1, done: false, state: 'unavailable' });
});

test('MSGR-16.8 AC1 opt-in: the record is ONE sealed per-computer {format, enabled, openAtLogin}: a set persists, the same values are `unchanged`, nothing is synced, and a re-composition over the same store reads it back', async () => {
  const h = backgroundHarness({ platform: 'linux' });
  assert.equal(h.state.store.get(...RECORD), undefined, 'absent before any choice');
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: false })) }, { schemaVersion: 1, done: true, state: 'saved' });
  assert.deepEqual(h.state.store.get(...RECORD), { format: backgroundFormat, enabled: true, openAtLogin: false });
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: false })) }, { schemaVersion: 1, done: true, state: 'unchanged' });
  assert.equal(h.log.loginSets.length + h.fs.written.length, 0, 'no login item was touched for an unchanged / tray-only choice');
  const again = backgroundHarness({ platform: 'linux', store: h.state.store });
  assert.deepEqual([(await again.call('background.status')).enabled, again.background.launchHidden(['x', '--msgr-background'])], [true, true], 'the opt-in persists');
  assert.equal(again.log.trays.length, 0, 'composition alone creates no tray: main applies it once the store opens'); again.background.apply(); assert.equal(again.log.trays.length, 1);
});

test('MSGR-16.8 AC2 login: opting into start at login registers it AFTER the record saved; turning it off removes it; the status re-reads the OS (a removal made in the OS shows as off)', async () => {
  const h = backgroundHarness({ platform: 'win32' });
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: true })) }, { schemaVersion: 1, done: true, state: 'saved' });
  assert.deepEqual(h.log.loginSets, [{ openAtLogin: true, args: ['--msgr-background'] }]);
  assert.deepEqual([(await h.call('background.status')).openAtLogin, h.state.store.get(...RECORD).openAtLogin], [true, true]);
  h.electron.state.login = false;
  assert.equal((await h.call('background.status')).openAtLogin, false, 'the user removed it in the OS: the switch shows OFF');
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: true })) }, { schemaVersion: 1, done: true, state: 'saved' }, 'turning it on again re-registers it');
  assert.equal(h.electron.state.login, true);
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: false })) }, { schemaVersion: 1, done: true, state: 'saved' });
  assert.deepEqual([h.log.loginSets.at(-1), h.electron.state.login, h.state.store.get(...RECORD).openAtLogin], [{ openAtLogin: false, args: ['--msgr-background'] }, false, false], 'removable');
});

test('MSGR-16.8 AC2 login: an OS refusal is `refused` (the login switch reverts to what it was; the tray choice kept), a DIFFERENT state from a store failure (`unavailable`)', async () => {
  const h = backgroundHarness({ platform: 'darwin', loginFails: true });
  assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: true })) }, { schemaVersion: 1, done: false, state: 'refused' });
  assert.deepEqual(h.state.store.get(...RECORD), { format: backgroundFormat, enabled: true, openAtLogin: false }, 'the record never claims a login item the OS refused');
  const s = await h.call('background.status'); assert.deepEqual([s.enabled, s.openAtLogin], [true, false]);
  const failing = backgroundHarness({ platform: 'linux' }); failing.state.store.put = async () => { throw new Error('disk full'); };
  assert.deepEqual({ ...(await failing.call('background.set', { enabled: true, openAtLogin: true })) }, { schemaVersion: 1, done: false, state: 'unavailable' }, 'a store failure: nothing was registered');
  assert.deepEqual(failing.fs.written, [], 'and no login item written');
});

test('MSGR-16.8 AC1 settings: an OFF-SCHEMA record is `unavailable` with both OFF, is NEVER overwritten, and a valid record is the control', async () => {
  const h = backgroundHarness({ platform: 'linux' });
  for (const bad of [{ format: 'msgr-background/2', enabled: true, openAtLogin: true }, { format: backgroundFormat, enabled: true, openAtLogin: 'y' }, { format: backgroundFormat, enabled: true, openAtLogin: true, extra: 1 }, 'on', null, []]) {
    h.state.store.records.set('inbox/background', bad);
    const s = await h.call('background.status');
    assert.deepEqual([s.state, s.enabled, s.openAtLogin, s.note], ['unavailable', false, false, backgroundNotes.unavailable], JSON.stringify(bad));
    assert.deepEqual({ ...(await h.call('background.set', { enabled: true, openAtLogin: false })) }, { schemaVersion: 1, done: false, state: 'unavailable' });
    assert.deepEqual(h.state.store.get(...RECORD), bad, 'never overwritten');
  }
  h.state.store.records.set('inbox/background', { format: backgroundFormat, enabled: true, openAtLogin: false });
  assert.equal((await h.call('background.status')).state, 'ready', 'control: a valid record is ready again');
});

test('MSGR-16.8 AC1 settings (R12): while the app is locked background.set is refused before its handler runs (the gate), and unlocked it works', async () => {
  const h = backgroundHarness({ platform: 'linux' }), lh = lockHarness();
  const gated = lh.app.gate(h.background.boundary);
  await lh.begin();
  assert.equal((await gated['background.set']({ enabled: true, openAtLogin: false })).done, true, 'control: unlocked');
  lh.lock.lockNow('manual');
  await assert.rejects(gated['background.set']({ enabled: false, openAtLogin: false }), /capability refused/);
  await assert.rejects(gated['background.status']({}), /capability refused/);
  assert.equal(h.state.store.get(...RECORD).enabled, true, 'the record is unchanged');
});
