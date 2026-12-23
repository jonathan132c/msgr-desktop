// MSGR-16.2-DESKTOP: the app lock's production paths (dist/main/app-lock*.js, composed as main.ts composes them) with controlled time, idle
// seconds, store and OS prompt. Nothing here is real authentication: Touch ID is a fake systemPreferences and the certification record is a
// fixture, so the real prompt, a no-hardware Mac, Windows Hello and Linux stay attended (docs/manual-tests.md, MSGR-16.14-DESKTOP).
import test from 'node:test';
import assert from 'node:assert/strict';
import { armedPolicy, authenticated, fakeStore, fakeWindow, input, lockHarness, production, scriptedLock } from './fixtures/app-lock/harness.mjs';
import { loadModule } from './fixtures/protection/hosts.mjs';
import { reauthFreshMs } from '../dist/main/protection-capability.js';

// Tolerant loads: the retained pre-fix run (a base with no app lock) fails each test on its own missing behavior, not one load error.
const { bindLockShortcut, isLockShortcut } = (await loadModule('app-lock')) ?? {};
const { lockedScript, unlockedScript } = (await loadModule('app-lock-compose')) ?? {};

const record = (enabled, idleMinutes) => ({ format: 'msgr-app-lock/1', enabled, idleMinutes });
const stored = (h) => h.store.records.get('inbox/app-lock');

test('MSGR-16.2 AC1 idle: with no record the default is 5 minutes, locking at exactly 300 s of OS idle time and not at 299', async () => {
  const h = lockHarness(); await h.begin();
  assert.equal(h.lock.status().idleMinutes, 5); assert.equal(h.lock.status().enabled, true);
  h.idleFor(299); assert.equal(h.lock.locked(), false, '299 s: still open');
  h.idleFor(1); assert.equal(h.lock.locked(), true, '300 s: locked'); assert.equal(h.lock.status().reason, 'idle');
});

test('MSGR-16.2 AC1 idle: a configured N (1, 15, 30, 60 minutes) locks at its own boundary and not one second before', async () => {
  for (const n of [1, 15, 30, 60]) {
    const h = lockHarness({ store: fakeStore({ 'inbox/app-lock': record(true, n) }) }); await h.begin();
    h.idleFor(n * 60 - 1); assert.equal(h.lock.locked(), false, `N=${n}: one second early`);
    h.idleFor(1); assert.equal(h.lock.locked(), true, `N=${n}: on the boundary`);
  }
});

test('MSGR-16.2 AC1 idle: a computer that slept (a gap of N minutes between polls) locks even when the OS idle time reads 0', async () => {
  const h = lockHarness(); await h.begin();
  h.clock.advance(299_000); h.lock.tick(); assert.equal(h.lock.locked(), false, '299 s gap');
  h.clock.advance(300_000); h.lock.tick(); assert.equal(h.lock.locked(), true, '300 s gap'); assert.equal(h.lock.status().reason, 'idle');
});

test('MSGR-16.2 AC1 idle: idle time from before the last unlock never counts (the prompt itself may not reset the OS clock)', async () => {
  const h = lockHarness(); await h.begin();
  h.idleFor(300); assert.equal(h.lock.locked(), true);
  assert.equal((await h.lock.unlock()).state, 'unlocked');
  h.clock.advance(15_000); h.state.idle = 4000; h.lock.tick();
  assert.equal(h.lock.locked(), false, 'only 15 s since the unlock, whatever the OS reports');
});

test('MSGR-16.2 AC1 idle: a changed N re-arms the poll under a new generation, so the OLD timer\'s tick is inert (explicit stop, apart from expiry)', async () => {
  const h = lockHarness(); await h.begin();
  assert.equal(h.timers.made.length, 1); assert.equal(h.timers.made[0].ms, 15_000);
  assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 15 }), 'saved');
  assert.equal(h.timers.made[0].cancelled, true, 'the old poll was stopped'); assert.equal(h.timers.made.length, 2);
  h.clock.advance(900_000); h.state.idle = 5000;
  h.timers.made[0].fn(); assert.equal(h.lock.locked(), false, 'a stale tick locks nothing');
  h.timers.made[1].fn(); assert.equal(h.lock.locked(), true, 'the new generation\'s tick (15 minutes idle) locks');
});

test('MSGR-16.2 AC1 idle: the poll runs every 15 s and stop() cancels it', async () => {
  const h = lockHarness(); await h.begin(); assert.equal(h.timers.made[0].ms, 15_000);
  h.lock.stop(); assert.equal(h.timers.made[0].cancelled, true);
  h.clock.advance(900_000); h.state.idle = 900; h.timers.made[0].fn(); assert.equal(h.lock.locked(), false);
});

test('MSGR-16.2 AC1 shortcut: Cmd+L on macOS, Ctrl+L elsewhere, key down only, no other modifier', () => {
  const yes = [['darwin', input()], ['darwin', input({ key: 'L' })], ['darwin', input({ key: 'x', code: 'KeyL' })], ['win32', input({ meta: false, control: true })], ['linux', input({ meta: false, control: true })]];
  for (const [platform, i] of yes) assert.equal(isLockShortcut(i, platform), true, `${platform} ${JSON.stringify(i)}`);
  const no = [['darwin', input({ control: true, meta: false })], ['darwin', input({ meta: false })], ['darwin', input({ meta: true, control: true })], ['darwin', input({ alt: true })], ['darwin', input({ shift: true })],
    ['darwin', input({ type: 'keyUp' })], ['darwin', input({ key: 'k', code: 'KeyK' })], ['win32', input()], ['linux', input({ meta: true })], ['win32', input({ meta: false, control: true, alt: true })],
    ['win32', input({ meta: false, control: true, shift: true })], ['linux', null], ['linux', undefined]];
  for (const [platform, i] of no) assert.equal(isLockShortcut(i, platform), false, `${platform} ${JSON.stringify(i)}`);
});

test('MSGR-16.2 AC1 shortcut: bound in the MAIN process, it locks synchronously (protect and every window\'s protection before it returns) and consumes the key', () => {
  const h = lockHarness(), win = fakeWindow();
  h.app.bindWindow(win);
  const fire = win.listeners.get('before-input-event'); assert.equal(typeof fire, 'function');
  let prevented = 0; const event = { preventDefault: () => { prevented++; } };
  fire(event, input({ key: 'k', code: 'KeyK' })); assert.equal(prevented, 0); assert.equal(h.lock.locked(), false, 'another key locks nothing');
  fire(event, input());
  assert.equal(h.lock.locked(), true, 'locked before the handler returned (no await)'); assert.equal(prevented, 1);
  assert.deepEqual(h.log.order, ['protect', 'subscriber:locked'], 'protect() runs before the subscribers, both synchronously');
  assert.equal(h.lock.status().reason, 'manual');
  fire(event, input()); assert.equal(h.log.protect, 1, 'a repeat keeps the one lock'); assert.equal(prevented, 2);
});

test('MSGR-16.2 AC1 shortcut: an unarmed lock engages nothing and does not swallow the key; an unlinked computer holds nothing to cover', () => {
  const dormant = production(), win = fakeWindow(); dormant.app.bindWindow(win);
  let prevented = 0; win.listeners.get('before-input-event')({ preventDefault: () => { prevented++; } }, input());
  assert.equal(dormant.lock.locked(), false); assert.equal(prevented, 0); assert.equal(dormant.log.protect, 0);
  const bare = lockHarness({ content: false }); assert.equal(bare.lock.lockNow('manual'), false);
  assert.doesNotThrow(() => bindLockShortcut(null, bare.lock, 'darwin'));
  assert.doesNotThrow(() => bindLockShortcut({ webContents: { on: () => { throw new Error('destroyed'); } } }, bare.lock, 'darwin'));
});

test('MSGR-16.2 AC1 windows: locking runs ONE fixed literal in EVERY window (the workspace and the call window), and unlocking runs the other', async () => {
  const h = lockHarness(); h.lock.lockNow('manual');
  assert.deepEqual(h.main.scripts, [lockedScript]); assert.deepEqual(h.call.scripts, [lockedScript]);
  assert.match(lockedScript, /^document\.documentElement\.dataset\.appLock='locked';document\.dispatchEvent\(new Event\('app-lock:changed'\)\)$/);
  assert.doesNotMatch(lockedScript + unlockedScript, /\$\{|\+|`/, 'a constant: nothing is built from data');
  await h.lock.unlock(); assert.deepEqual(h.main.scripts, [lockedScript, unlockedScript]); assert.deepEqual(h.call.scripts, [lockedScript, unlockedScript]);
});

test('MSGR-16.2 AC1 windows: a window that cannot run the script (destroyed) never keeps the lock off', () => {
  const h = lockHarness(); h.main.webContents.executeJavaScript = () => { throw new Error('Object has been destroyed'); };
  h.call.webContents.executeJavaScript = () => Promise.reject(new Error('gone'));
  assert.equal(h.lock.lockNow('manual'), true); assert.equal(h.lock.locked(), true); assert.equal(h.log.protect, 1);
});

test('MSGR-16.2 AC1 launch: a relaunch locks again at start() when armed, so a restart can never bypass the lock', () => {
  const h = lockHarness({ content: false }); h.lock.start();
  assert.equal(h.lock.locked(), true); assert.equal(h.lock.status().reason, 'launch');
  const disabled = lockHarness({ store: fakeStore({ 'inbox/app-lock': record(false, 5) }) }); disabled.lock.start(); assert.equal(disabled.lock.locked(), false);
});

test('MSGR-16.2 AC1 launch: a held lock whose record now reads disabled is released', () => {
  const h = lockHarness(); h.lock.start(); h.lock.lockNow('manual');
  h.store.records.set('inbox/app-lock', record(false, 5)); h.lock.tick(); assert.equal(h.lock.locked(), false);
});

test('MSGR-16.2 AC1 system: the OS lock-screen and suspend events lock fail closed, with their own reason, distinct from idle', async () => {
  for (const event of ['lock-screen', 'suspend']) {
    const handlers = new Map(), h = lockHarness();
    h.app.start({ on: (name, fn) => { handlers.set(name, fn); } });
    assert.deepEqual([...handlers.keys()].sort(), ['lock-screen', 'suspend']);
    assert.equal((await h.lock.unlock()).state, 'unlocked'); assert.equal(h.lock.locked(), false);
    handlers.get(event)(); assert.equal(h.lock.locked(), true, event); assert.equal(h.lock.status().reason, 'system');
  }
  const dormant = production(), handlers = new Map(); dormant.app.start({ on: (name, fn) => { handlers.set(name, fn); } });
  handlers.get('suspend')(); assert.equal(dormant.lock.locked(), false, 'an unarmed lock engages nothing');
  assert.doesNotThrow(() => lockHarness().app.start({ on: () => { throw new Error('no monitor'); } }));
});

test('MSGR-16.2 AC1 hidden: the wipe (unlink, revocation, idle expiry) releases a held lock without a prompt: nothing is left to cover', () => {
  const h = lockHarness(); h.lock.lockNow('manual'); h.app.wiped(); assert.equal(h.lock.locked(), false);
});

test('MSGR-16.2 AC2 unlock: a successful native evaluation for THIS lock unlocks, only after the prompt resolved, with the current session nonce', async () => {
  const h = lockHarness({ prompt: 'hold' }); h.lock.lockNow('manual');
  const asking = h.lock.unlock();
  assert.equal(h.prompt.calls.length, 1); assert.equal(h.prompt.calls[0], 'unlock Messenger'); assert.equal(h.lock.locked(), true, 'locked while the OS prompt is up');
  h.prompt.release(); const answer = await asking;
  assert.deepEqual({ ...answer }, { state: 'unlocked', reason: 'none' }); assert.equal(h.lock.locked(), false);
  assert.equal((await h.lock.unlock()).state, 'unlocked', 'not locked: nothing to ask'); assert.equal(h.prompt.calls.length, 1);
});

test('MSGR-16.2 AC2 unlock: the production defaults (baseline report, EMPTY certifiedRecords) never arm, whatever the OS prompt could do', async () => {
  const h = production();
  assert.equal(h.lock.armed(), false); const s = h.lock.status();
  assert.equal(s.availability, 'uncertified'); assert.equal(s.armed, false);
  assert.equal(h.lock.lockNow('manual'), false); h.lock.start(); assert.equal(h.lock.locked(), false);
  h.idleFor(3600); assert.equal(h.lock.locked(), false, 'no idle time locks it');
  assert.equal(h.prompt.calls.length, 0);
});

test('MSGR-16.2 AC2 unlock: without a certification record the lock cannot arm (so it cannot lock a user out), and a denied decision keeps a held lock locked', async () => {
  const bare = lockHarness({ policy: { ...armedPolicy(), records: [] } });
  assert.equal(bare.lock.armed(), false); assert.equal(bare.lock.status().availability, 'uncertified'); assert.equal(bare.lock.lockNow('manual'), false);
  const denied = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock),
    { decide: { path: () => ({ allow: true, reason: 'certified' }), unlock: () => ({ allow: false, reason: 'uncertified' }) } });
  denied.lock.lockNow('manual');
  assert.deepEqual({ ...(await denied.lock.unlock()) }, { state: 'locked', reason: 'uncertified' }, 'the OS said yes, the policy said no');
});

test('MSGR-16.2 AC2 cancel: a cancelled prompt stays locked with its own reason, and the next ask prompts again', async () => {
  const h = lockHarness({ prompt: 'cancel' }); h.lock.lockNow('manual');
  const a = await h.lock.unlock(); assert.deepEqual({ ...a }, { state: 'locked', reason: 'cancelled' }); assert.equal(h.lock.locked(), true);
  await h.lock.unlock(); assert.equal(h.prompt.calls.length, 2);
});

test('MSGR-16.2 AC2 failure: a failed evaluation stays locked as `failed`, distinct from a cancel', async () => {
  const h = lockHarness({ prompt: 'boom' }); h.lock.lockNow('manual');
  const a = await h.lock.unlock(); assert.deepEqual({ ...a }, { state: 'locked', reason: 'failed' }); assert.equal(h.lock.locked(), true);
});

test('MSGR-16.2 AC2 unavailable: a service that went away (no hardware, no API) while locked stays locked as `unavailable`', async () => {
  const h = lockHarness(); h.lock.lockNow('manual'); h.prompt.mode = 'none';
  assert.deepEqual({ ...(await h.lock.unlock()) }, { state: 'locked', reason: 'unavailable' });
  const noApi = lockHarness({ prompt: 'absent' }); assert.equal(noApi.lock.lockNow('manual'), false, 'no prompt API: it cannot arm');
  assert.equal(noApi.lock.status().availability, 'unavailable');
});

test('MSGR-16.2 AC2 unavailable: Windows Hello and Linux answer unavailable / unsupported (Electron 45 has no API there) and never arm', () => {
  for (const platform of ['win32', 'linux']) {
    const h = lockHarness({ platform }); assert.equal(h.lock.armed(), false, platform);
    assert.equal(['unsupported', 'uncertified', 'unavailable'].includes(h.lock.status().availability), true, platform); assert.equal(h.lock.lockNow('manual'), false);
  }
});

test('MSGR-16.2 AC2 storage: credential storage is not authentication, and a simulated success is not native', async () => {
  const storage = scriptedLock(async () => ({ kind: 'storage', status: 'available', source: 'native' })); storage.lock.lockNow('manual');
  assert.deepEqual({ ...(await storage.lock.unlock()) }, { state: 'locked', reason: 'not-authentication' });
  const simulated = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock, { source: 'simulated' })); simulated.lock.lockNow('manual');
  assert.deepEqual({ ...(await simulated.lock.unlock()) }, { state: 'locked', reason: 'simulated' });
  const wrongMethod = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock, { method: 'windows-hello' })); wrongMethod.lock.lockNow('manual');
  assert.equal((await wrongMethod.lock.unlock()).state, 'locked', 'a result for another method is not this computer\'s observed path');
  const odd = scriptedLock(async () => null); odd.lock.lockNow('manual'); assert.equal((await odd.lock.unlock()).state, 'locked');
  const throws = scriptedLock(async () => { throw new Error('boom'); }); throws.lock.lockNow('manual'); assert.equal((await throws.lock.unlock()).reason, 'failed');
});

test('MSGR-16.2 AC2 stale: a success older than the freshness window stays locked, one at its edge unlocks', async () => {
  const old = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock, { at: clock.now() - reauthFreshMs - 1 })); old.lock.lockNow('manual');
  assert.deepEqual({ ...(await old.lock.unlock()) }, { state: 'locked', reason: 'stale' });
  const edge = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock, { at: clock.now() - reauthFreshMs })); edge.lock.lockNow('manual');
  assert.equal((await edge.lock.unlock()).state, 'unlocked');
  const future = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock, { at: clock.now() + 5 })); future.lock.lockNow('manual');
  assert.equal((await future.lock.unlock()).reason, 'stale', 'a result from the future is not fresh');
});

test('MSGR-16.2 AC2 replay: a success bound to a PREVIOUS lock\'s nonce stays locked after a re-lock', async () => {
  let earlier = null;
  const h = scriptedLock(async (_r, nonce, clock) => { earlier ??= authenticated(nonce, clock); return earlier; });
  h.lock.lockNow('manual'); assert.equal((await h.lock.unlock()).state, 'unlocked');
  h.lock.lockNow('manual'); // a NEW lock, a new nonce
  assert.deepEqual({ ...(await h.lock.unlock()) }, { state: 'locked', reason: 'stale' }, 'the earlier result carries the earlier nonce');
});

test('MSGR-16.2 AC2 replay: a re-lock DURING a pending prompt makes the late success stale (the lock generation moved)', async () => {
  let release;
  const h = scriptedLock((_r, nonce, clock) => new Promise((resolve) => { release = () => resolve(authenticated(nonce, clock)); }),
    { state: { read: () => ({ enabled: true, idleMinutes: 5, intact: true }), save: async () => true } });
  h.lock.lockNow('manual'); const asking = h.lock.unlock();
  // Meanwhile the lock is released by a wipe and a NEW lock engages: a different generation under a different nonce.
  h.lock.wiped(); assert.equal(h.lock.locked(), false); h.lock.lockNow('system'); assert.equal(h.lock.locked(), true);
  release(); const answer = await asking;
  assert.equal(answer.state, 'locked'); assert.equal(h.lock.locked(), true, 'the late success unlocks nothing');
});

test('MSGR-16.2 AC2 replay: two concurrent unlocks make exactly ONE prompt (single flight) and share its answer', async () => {
  const h = lockHarness({ prompt: 'hold' }); h.lock.lockNow('manual');
  const a = h.lock.unlock(), b = h.lock.unlock();
  assert.equal(h.prompt.calls.length, 1); h.prompt.release();
  assert.deepEqual([{ ...(await a) }, { ...(await b) }], [{ state: 'unlocked', reason: 'none' }, { state: 'unlocked', reason: 'none' }]);
});

test('MSGR-16.2 AC2 forged: turning the lock OFF needs its own fresh successful evaluation; cancel, failure and a locked app refuse it', async () => {
  const cancel = lockHarness({ prompt: 'cancel' });
  assert.equal(await cancel.lock.setSettings({ enabled: false, idleMinutes: 5 }), 'unconfirmed'); assert.equal(stored(cancel), undefined, 'nothing written');
  assert.equal(cancel.lock.status().enabled, true);
  const boom = lockHarness({ prompt: 'boom' }); assert.equal(await boom.lock.setSettings({ enabled: false, idleMinutes: 5 }), 'unconfirmed');
  const ok = lockHarness();
  assert.equal(await ok.lock.setSettings({ enabled: false, idleMinutes: 5 }), 'saved'); assert.deepEqual(stored(ok), record(false, 5)); assert.equal(ok.prompt.calls.length, 1);
  assert.equal(await ok.lock.setSettings({ enabled: true, idleMinutes: 30 }), 'saved', 'turning it ON needs no prompt'); assert.equal(ok.prompt.calls.length, 1);
  const locked = lockHarness(); locked.lock.lockNow('manual');
  assert.equal(await locked.lock.setSettings({ enabled: false, idleMinutes: 5 }), 'refused'); assert.equal(locked.prompt.calls.length, 0);
  assert.equal(await ok.lock.setSettings({ enabled: true, idleMinutes: 7 }), 'refused', 'N is one of the closed presets');
  assert.equal(await ok.lock.setSettings({ enabled: 'yes', idleMinutes: 5 }), 'refused');
  assert.equal(await ok.lock.setSettings({ enabled: true, idleMinutes: 30 }), 'unchanged');
});

test('MSGR-16.2 AC2 forged: a lock that engages WHILE the switch-off record is written stays held until an OS unlock (never released without a prompt)', async () => {
  let enabled = true, finish = null, saving;
  const started = new Promise((resolve) => { saving = resolve; });
  const h = scriptedLock(async (_r, nonce, clock) => authenticated(nonce, clock), { state: { read: () => ({ enabled, idleMinutes: 5, intact: true }),
    save: (s) => new Promise((resolve) => { finish = () => { enabled = s.enabled; resolve(true); }; saving(); }) } });
  const setting = h.lock.setSettings({ enabled: false, idleMinutes: 5 });
  await started; // the confirmation passed and the store write is in flight
  assert.equal(h.lock.lockNow('manual'), true, 'Cmd/Ctrl+L during the write engages');
  finish(); await setting;
  assert.equal(h.lock.status().locked, true, 'status() does not release it'); h.lock.tick(); assert.equal(h.lock.locked(), true, 'nor does the idle tick');
  assert.equal((await h.lock.unlock()).state, 'unlocked', 'only the OS prompt opens it'); assert.equal(h.lock.status().locked, false);
});

test('MSGR-16.2 AC2 forged: the production composition cannot be switched off either (no certified unlock, so the confirmation can never succeed)', async () => {
  const h = production(); assert.equal(await h.lock.setSettings({ enabled: false, idleMinutes: 5 }), 'unconfirmed');
});

test('MSGR-16.2 AC1 record: an off-schema record reads as the locking default, is reported, and is NEVER overwritten', async () => {
  for (const junk of [{ format: 'msgr-app-lock/2', enabled: false, idleMinutes: 5 }, { format: 'msgr-app-lock/1', enabled: false, idleMinutes: 7 }, { format: 'msgr-app-lock/1', enabled: 'no', idleMinutes: 5 },
    { enabled: false, format: 'msgr-app-lock/1', idleMinutes: 5 }, { format: 'msgr-app-lock/1', enabled: false, idleMinutes: 5, extra: 1 }, 'junk', null]) {
    const h = lockHarness({ store: fakeStore({ 'inbox/app-lock': junk }) }), before = JSON.stringify(stored(h));
    const s = h.lock.status(); assert.equal(s.enabled, true, JSON.stringify(junk)); assert.equal(s.idleMinutes, 5);
    assert.equal(h.app.state.read().intact, false);
    assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 15 }), 'unavailable'); assert.equal(JSON.stringify(stored(h)), before, 'never overwritten');
    assert.equal(h.lock.lockNow('manual'), true, 'a corrupt record still locks');
  }
});

test('MSGR-16.2 AC1 record: a closed store reads as the default, the record is per computer (no sender or sync port) and a refused setting throws', async () => {
  const h = lockHarness(); h.state.closed = true; assert.equal(h.lock.status().idleMinutes, 5);
  assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 15 }), 'unavailable');
  await assert.rejects(h.app.state.save({ enabled: true, idleMinutes: 3 }), /refused/); await assert.rejects(h.app.state.save({ enabled: 1, idleMinutes: 5 }), /refused/);
  const src = await (await import('node:fs/promises')).readFile(new URL('../src/main/app-lock-state.ts', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]), ['./chats.js'], 'its only import is the store type: no sender, outbox or account-sync port');
  assert.doesNotMatch(src, /console\.|\.emit\(|\blog\(/, 'never synced, nothing logs');
});

test('MSGR-16.2 AC1 hidden: the window media protection reads an app lock as locked, so no thumbnail, viewer, GIF, voice, story or view-once reveals', async () => {
  const { createMediaProtection } = await import('../dist/main/media-protection.js'), { voiceProtection } = await import('../dist/main/voice-lifecycle.js');
  const policy = createMediaProtection({ linked: () => true }, { hidden: false, locked: false });
  let protects = 0; const wrapped = voiceProtection(policy, { protect: () => { protects++; } });
  assert.equal(wrapped.revealAllowed(), true); const rev = policy.revision();
  wrapped.appLocked(true);
  assert.equal(wrapped.revealAllowed(), false); assert.equal(wrapped.reasons().locked, true); assert.equal(protects, 1, 'the voice, recorder and view-once protect at once');
  assert.deepEqual(Object.keys(wrapped.reasons()), ['hidden', 'locked', 'unlinked'], 'no new reasons key'); assert.notEqual(policy.revision(), rev);
  wrapped.appLocked(false); assert.equal(wrapped.revealAllowed(), true);
  wrapped.appLocked(true); wrapped.screenLocked(true); wrapped.appLocked(false); assert.equal(wrapped.revealAllowed(), false, 'the OS screen lock still holds');
});
