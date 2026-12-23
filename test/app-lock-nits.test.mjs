// MSGR-11.288-DESKTOP (review nits of MSGR-16.2): nit 1 lengthening N while the lock is on needs a fresh OS evaluation, nit 3 the idle poll
// follows N (at most 5% late), nit 4 and nit 5 DECLINED with a reason at their site (source and structure pins, no layout claim), nit 6 the
// Lock now button names its shortcut. Nit 2 (no renderer poll) is in app-lock-ui.test.mjs. Each addressed nit has an assertion that is red on
// the base (fixtures/app-lock/prefix-red-msgr-11-288.mjs); the guards (N1d, N1e, N3d, N3e, N4b, N5b) are green before and after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeStore, input, lockHarness, production } from './fixtures/app-lock/harness.mjs';
import { loadModule } from './fixtures/protection/hosts.mjs';

// Tolerant loads and reads: the retained pre-fix run builds the BASE sources, so a missing behavior fails its own test.
const { isLockShortcut } = (await loadModule('app-lock')) ?? {};
const { appLockResponseOk, lockHints } = (await loadModule('app-lock-security')) ?? {};
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8').catch(() => '');
const [indexHtml, securitySource] = await Promise.all([read('../src/renderer/index.html'), read('../src/main/app-lock-security.ts')]);

const record = (enabled, idleMinutes) => ({ format: 'msgr-app-lock/1', enabled, idleMinutes });
const stored = (h) => h.store.records.get('inbox/app-lock');
const withRecord = (enabled, idleMinutes, over = {}) => lockHarness({ store: fakeStore({ 'inbox/app-lock': record(enabled, idleMinutes) }), ...over });

test('MSGR-11.288 N1a lengthening N while on needs the OS evaluation: a cancelled and a throwing prompt both answer unconfirmed and write nothing', async () => {
  for (const mode of ['cancel', 'boom']) {
    const h = withRecord(true, 1, { prompt: mode });
    assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 60 }), 'unconfirmed', mode);
    assert.deepEqual(stored(h), record(true, 1), `${mode}: the record is unchanged`);
    assert.equal(h.prompt.calls.length, 1, `${mode}: exactly one prompt`);
    assert.equal(h.lock.status().idleMinutes, 1);
  }
});

test('MSGR-11.288 N1b lengthening N with a confirmed OS evaluation saves, after exactly one prompt that names the Messenger lock', async () => {
  const h = withRecord(true, 1);
  assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 60 }), 'saved');
  assert.deepEqual(stored(h), record(true, 60));
  assert.equal(h.prompt.calls.length, 1); assert.match(h.prompt.calls[0], /Messenger lock/);
});

test('MSGR-11.288 N1c the production composition answers unconfirmed to a raise (no certified unlock, as switch-off already does), through the real boundary', async () => {
  const h = production({ store: fakeStore({ 'inbox/app-lock': record(true, 1) }) });
  assert.deepEqual({ ...(await h.app.boundary['lock.set']({ enabled: true, idleMinutes: 60 })) }, { schemaVersion: 1, done: false, state: 'unconfirmed', note: 'Not changed: the sign-in was not confirmed' });
  assert.deepEqual(stored(h), record(true, 1));
});

test('MSGR-11.288 N1d guard: shortening N while on needs no prompt', async () => {
  const h = withRecord(true, 60, { prompt: 'cancel' });
  assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 1 }), 'saved'); assert.deepEqual(stored(h), record(true, 1)); assert.equal(h.prompt.calls.length, 0);
});

test('MSGR-11.288 N1e guard: turning the lock on at any N, a locked app and an identical setting need no prompt', async () => {
  const off = withRecord(false, 5, { prompt: 'cancel' });
  assert.equal(await off.lock.setSettings({ enabled: true, idleMinutes: 60 }), 'saved'); assert.deepEqual(stored(off), record(true, 60)); assert.equal(off.prompt.calls.length, 0);
  assert.equal(await off.lock.setSettings({ enabled: true, idleMinutes: 60 }), 'unchanged'); assert.equal(off.prompt.calls.length, 0);
  const locked = withRecord(true, 1, { prompt: 'cancel' }); locked.lock.lockNow('manual');
  assert.equal(await locked.lock.setSettings({ enabled: true, idleMinutes: 60 }), 'refused'); assert.equal(locked.prompt.calls.length, 0);
});

/** Locks the app N = 1 minute after the last input, ticking only through the PRODUCTION timer callback at its own period; returns the lock second. */
async function lockSecond(lastInput) {
  const h = withRecord(true, 1); await h.begin();
  const timer = h.timers.made.at(-1), period = timer.ms / 1000;
  for (let t = 1; t <= 200; t++) {
    h.clock.advance(1000); h.state.idle = Math.max(0, t - lastInput);
    if (t % period === 0) timer.fn();
    if (h.lock.locked()) return t;
  }
  return null;
}

test('MSGR-11.288 N3a at N = 1 minute the idle poll runs every 3 s, not 15 s', async () => {
  const h = withRecord(true, 1); await h.begin();
  assert.equal(h.timers.made.at(-1).ms, 3000);
});

test('MSGR-11.288 N3b the lock lands at most 3 s (5%) after N at every phase of the poll, measured over the timer\'s own expiry', async () => {
  for (let lastInput = 0; lastInput < 15; lastInput++) {
    const at = await lockSecond(lastInput);
    assert.ok(at !== null, `offset ${lastInput}: it locked`);
    const late = at - (lastInput + 60);
    assert.ok(late >= 0, `offset ${lastInput}: not before N (${late})`); assert.ok(late <= 3, `offset ${lastInput}: ${late} s late`);
  }
});

test('MSGR-11.288 N3c lowering N cancels the old poll and arms one at the new, shorter period', async () => {
  const h = lockHarness(); await h.begin();
  assert.equal(h.timers.made.at(-1).ms, 15_000);
  assert.equal(await h.lock.setSettings({ enabled: true, idleMinutes: 1 }), 'saved');
  assert.equal(h.timers.made[0].cancelled, true); assert.equal(h.timers.made.at(-1).cancelled, false); assert.equal(h.timers.made.at(-1).ms, 3000);
});

test('MSGR-11.288 N3d guard: N of 5 minutes and more keeps the 15 s ceiling, and the slept-gap rule still locks at N minutes with the OS idle at 0', async () => {
  for (const n of [5, 15, 30, 60]) { const h = withRecord(true, n); await h.begin(); assert.equal(h.timers.made.at(-1).ms, 15_000, `N=${n}`); }
  for (const n of [1, 60]) {
    const h = withRecord(true, n); await h.begin();
    h.clock.advance(n * 60_000 - 1000); h.lock.tick(); assert.equal(h.lock.locked(), false, `N=${n}: a gap just under N`);
    h.clock.advance(n * 60_000); h.lock.tick(); assert.equal(h.lock.locked(), true, `N=${n}: a gap of N minutes`);
  }
});

test('MSGR-11.288 N3e guard: an explicit stop() cancels the poll, and a cancelled timer that still fires locks nothing (distinct from expiry)', async () => {
  const h = withRecord(true, 1); await h.begin();
  h.lock.stop(); const timer = h.timers.made.at(-1); assert.equal(timer.cancelled, true);
  h.clock.advance(600_000); h.state.idle = 600; timer.fn(); assert.equal(h.lock.locked(), false);
});

test('MSGR-11.288 N4a nit 4 is DECLINED with its reason in a source comment directly before the lock card', () => {
  assert.match(indexHtml, /<!-- MSGR-11\.288-DESKTOP nit 4, DECLINED:[^]*?DesktopSettings\.dc\.html:203[^]*?#privacy-synced[^]*?-->\s*<div id="lock-card"/);
});

test('MSGR-11.288 N4b guard: the lock card stays outside #privacy-synced and the Messages and this computer card keeps its three rows', () => {
  const start = indexHtml.indexOf('<div id="privacy-synced"'), end = indexHtml.indexOf('<div class="settings-card"><div class="settings-row"><span id="privacy-stories-label">');
  assert.ok(start > 0 && end > start, 'the synced block is found');
  const synced = indexHtml.slice(start, end);
  assert.doesNotMatch(synced, /lock-/, 'no lock element inside the synced block');
  assert.ok(indexHtml.indexOf('id="lock-card"') > end, 'the card follows it');
  const messages = synced.slice(synced.indexOf('id="privacy-messages-title"'));
  assert.equal((messages.match(/class="privacy-row/g) ?? []).length, 3, 'Read receipts, Typing indicators, Generate link previews');
});

test('MSGR-11.288 N5a nit 5 is DECLINED as a named gap, in a comment on lockHints and one beside the hint in the page', () => {
  assert.match(securitySource, /MSGR-11\.288-DESKTOP nit 5, a NAMED GAP:[^]*?password[^]*?\nexport const lockHints/);
  assert.match(indexHtml, /Nit 5, DECLINED as a named gap:[^]*?'password'[^]*?-->\s*<div id="lock-card"/);
});

test('MSGR-11.288 N5b guard: no copy changed - the other hint still says sign-in and the dispatcher still refuses the design\'s password sentence', async () => {
  assert.equal(lockHints.other, 'Ask for your computer sign-in to reopen'); assert.equal(lockHints['touch-id'], 'Ask for Touch ID to reopen');
  const status = { ...(await lockHarness().app.boundary['lock.status']()) };
  assert.equal(appLockResponseOk('lock.status', status), true);
  assert.equal(appLockResponseOk('lock.status', { ...status, hint: 'Ask for your computer password to reopen' }), false);
});

test('MSGR-11.288 N6a Lock now names its shortcut with aria-keyshortcuts', () => {
  assert.match(indexHtml, /<button id="lock-now"[^>]*\saria-keyshortcuts="Control\+L Meta\+L"/);
});

test('MSGR-11.288 N6b each declared chord is main\'s shortcut on exactly its platform, so the markup cannot drift from isLockShortcut', () => {
  const chords = (indexHtml.match(/<button id="lock-now"[^>]*\saria-keyshortcuts="([^"]*)"/)?.[1] ?? '').split(' ').filter(Boolean);
  assert.equal(chords.length, 2, 'two chords are declared');
  for (const chord of chords) {
    const [modifier, key] = chord.split('+'), meta = modifier === 'Meta';
    assert.ok(modifier === 'Meta' || modifier === 'Control', chord); assert.equal(key, 'L', chord);
    const press = input({ meta, control: !meta });
    for (const platform of ['darwin', 'win32', 'linux']) assert.equal(isLockShortcut(press, platform), meta === (platform === 'darwin'), `${chord} on ${platform}`);
  }
});
