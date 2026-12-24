// MSGR-16.8-DESKTOP AC1: opting into background presence keeps the process (so delivery and call ringing) alive after the last window
// closes, gives explicit Open / Quit controls, and Quit actually stops the process and clears the badge. The PRODUCTION composition
// (dist/main/background-compose.js) over a fake Electron; the native process exit and the real tray are test/probe's / attended (docs/manual-tests.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundHarness, RECORD } from './fixtures/background/harness.mjs';
import { accentDark, accentLight, dotPixel, dotted } from './fixtures/background/fake-electron.mjs';

const optIn = async (h, login = false) => { assert.equal((await h.call('background.set', { enabled: true, openAtLogin: login })).done, true, 'fixture: opted in'); };

test('MSGR-16.8 AC1 close: the window-all-closed policy per platform and opt-in (R1 not opted in on Windows / Linux still quits; R2 macOS never quits here)', async () => {
  for (const [platform, optedIn, quits] of [['win32', false, 1], ['linux', false, 1], ['win32', true, 0], ['linux', true, 0], ['darwin', false, 0], ['darwin', true, 0]]) {
    const h = backgroundHarness({ platform, packaged: true });
    if (optedIn) await optIn(h);
    h.background.windowAllClosed();
    assert.equal(h.log.quits, quits, `${platform} opted in ${optedIn}`);
  }
});

test('MSGR-16.8 AC1 close: an off-schema record is NOT an opt-in (the process still quits on Windows / Linux), and a closed store is not either', () => {
  const h = backgroundHarness({ platform: 'linux' });
  h.state.store.records.set('inbox/background', { format: 'msgr-background/1', enabled: true, openAtLogin: true, extra: 1 });
  h.background.windowAllClosed();
  assert.equal(h.log.quits, 1, 'fail toward no hidden process');
  const closed = backgroundHarness({ platform: 'win32' }); closed.state.store = null; closed.background.windowAllClosed();
  assert.equal(closed.log.quits, 1);
});

test('MSGR-16.8 AC1 control: opting in creates the tray with the closed copy only (Open Messenger, separator, Quit Messenger; tooltip Messenger), opting out destroys it', async () => {
  const h = backgroundHarness({ platform: 'win32' });
  h.background.apply();
  assert.equal(h.log.trays.length, 0, 'not opted in: no tray');
  await optIn(h);
  assert.equal(h.log.trays.length, 1);
  const [tray] = h.log.trays, [menu] = h.log.menus;
  assert.equal(tray.tooltip, 'Messenger', 'never a count or a name');
  assert.deepEqual(menu.template.map((i) => i.type ?? i.label), ['Open Messenger', 'separator', 'Quit Messenger']);
  assert.equal(tray.menu, menu);
  assert.deepEqual(await h.call('background.set', { enabled: false, openAtLogin: false }).then((r) => ({ ...r })), { schemaVersion: 1, done: true, state: 'saved' });
  assert.equal(tray.destroyed, true, 'turning it off removes the tray');
  assert.equal(h.background.tray(), false);
});

test('MSGR-16.8 AC1 open: Open Messenger and a tray click go through the ONE open-window path; a window that is gone is recreated by it, never a second one here', async () => {
  const h = backgroundHarness({ platform: 'linux' }); await optIn(h);
  const [tray] = h.log.trays, open = h.log.menus[0].template[0];
  open.click(); assert.equal(h.state.opened, 1);
  tray.handlers.get('click')(); assert.equal(h.state.opened, 2);
  h.state.windowOpen = false; open.click();
  assert.equal(h.state.opened, 3, 'with no window the same path recreates it (main.ts: surfaceWindow over openWindow, protectWindow + reveal on the new window)');
});

test('MSGR-16.8 AC1 quit: the Quit item clears the badge and the tray BEFORE app.quit, once; it is distinct from a window close', async () => {
  const h = backgroundHarness({ platform: 'win32', unread: [4] }); await optIn(h);
  h.background.refresh(); assert.equal(h.log.badges.at(-1), 4);
  h.log.order.length = 0;
  h.log.menus[0].template[2].click();
  assert.deepEqual(h.log.order, ['badge:0', 'tray-destroy', 'quit'], 'badge to 0, tray gone, then quit');
  assert.equal(h.log.quits, 1);
  h.background.windowAllClosed(); assert.equal(h.log.quits, 1, 'after a quit nothing opted in restarts or re-quits the tray');
  h.background.apply(); assert.equal(h.log.trays.length, 1, 'no tray is recreated while quitting');
});

test('MSGR-16.8 AC1 quit: Cmd+Q / a logout (before-quit) also clears a stale badge and the tray; a closed window alone does neither', async () => {
  const h = backgroundHarness({ platform: 'darwin', unread: [2] }); await optIn(h);
  h.background.refresh(); assert.equal(h.log.badges.at(-1), 2);
  h.state.windowOpen = false; h.background.refresh();
  assert.equal(h.log.badges.at(-1), 2, 'a window close keeps the count');
  h.background.beforeQuit();
  assert.equal(h.log.badges.at(-1), 0); assert.equal(h.log.trays[0].destroyed, true); assert.equal(h.log.quits, 0, 'before-quit does not quit again');
});

test('MSGR-16.8 AC1 launch: a stale badge left by a crash is overwritten from the CURRENT state when the store opens', () => {
  const h = backgroundHarness({ platform: 'linux', unread: [] });
  h.background.apply();
  assert.equal(h.log.badges.at(-1), 0, 'nothing unread: the badge is set to 0, not left alone');
  const unlinked = backgroundHarness({ platform: 'linux', unread: [9], linked: false }); unlinked.background.apply();
  assert.equal(unlinked.log.badges.at(-1), 0, 'unlinked reads 0 whatever the list holds');
});

test('MSGR-16.8 AC1 wipe: unlink, revocation or idle expiry removes the login item, the tray and the badge (distinct from an explicit Quit: the process stays up)', async () => {
  const h = backgroundHarness({ platform: 'linux', unread: [3] }); await optIn(h, true);
  assert.equal(h.fs.files.size, 1, 'fixture: the login item exists');
  h.background.wiped();
  assert.equal(h.fs.files.size, 0, 'login item removed'); assert.equal(h.log.trays[0].destroyed, true); assert.equal(h.log.badges.at(-1), 0);
  assert.equal(h.log.quits, 0, 'a wipe never quits the process: it relinks');
  h.state.store.records.clear(); h.background.apply();
  assert.equal(h.log.trays.length, 1, 'the store wipe took the record: after a relink nothing is opted in, so no new tray');
});

test('MSGR-16.8 AC2 launch: a login launch stays windowless ONLY with the argument (or the macOS signal) AND an intact opt-in; every doubt shows the window', async () => {
  const argv = ['/opt/Messenger/messenger', '--msgr-background'], plain = ['/opt/Messenger/messenger'];
  const h = backgroundHarness({ platform: 'linux' });
  assert.equal(h.background.launchHidden(argv), false, 'flag but not opted in');
  await optIn(h);
  assert.equal(h.background.launchHidden(argv), true, 'control: flag + opted in');
  assert.equal(h.background.launchHidden(plain), false, 'opted in but a normal launch shows the window');
  h.state.store.records.set('inbox/background', { format: 'msgr-background/1', enabled: true, openAtLogin: true, extra: 1 });
  assert.equal(h.background.launchHidden(argv), false, 'an off-schema record');
  h.state.store.records.set('inbox/background', { format: 'msgr-background/1', enabled: true, openAtLogin: true });
  h.state.store = null; assert.equal(h.background.launchHidden(argv), false, 'a store that never opened');
  const mac = backgroundHarness({ platform: 'darwin' }); await optIn(mac);
  mac.electron.state.openedAtLogin = true; assert.equal(mac.background.launchHidden(plain), true, 'macOS: the OS says it opened at login');
  mac.state.store.records.clear(); assert.equal(mac.background.launchHidden(plain), false);
});

test('MSGR-16.8 AC2 dot: the tray shows the dot only with unread AND the window closed; open or nothing unread is the plain icon; the dot is the accent token', async () => {
  const h = backgroundHarness({ platform: 'win32', unread: [2], dark: true }); await optIn(h);
  const [tray] = h.log.trays;
  assert.equal(dotted(tray.image), false, 'window open: plain'); assert.equal(h.log.badges.at(-1), 2, 'the count shows whether or not the window is open');
  h.state.windowOpen = false; h.background.refresh();
  assert.equal(dotted(tray.image), true, 'window closed with unread: the dot');
  assert.deepEqual(dotPixel(tray.image), accentDark, 'painted in the shared accent token');
  h.state.unread = []; h.background.refresh(); assert.equal(dotted(tray.image), false, 'nothing unread: plain again');
  h.state.unread = [1]; h.state.windowOpen = true; h.background.refresh(); assert.equal(dotted(tray.image), false, 'reopened: plain');
  assert.equal(tray.image.width, 32, 'a 2x bitmap of the 16 logical edge on Windows'); assert.equal(tray.image.scaleFactor, 2);
  const light = backgroundHarness({ platform: 'linux', dark: false, unread: [1], windowOpen: false }); await optIn(light);
  assert.deepEqual(dotPixel(light.log.trays[0].image), accentLight, 'light appearance: the light accent'); assert.equal(light.log.trays[0].image.width, 22, 'Linux: 22 at 1x');
  const before = h.log.trays[0].setImages.length; h.background.refresh(); assert.equal(h.log.trays[0].setImages.length, before, 'no image swap when nothing changed');
});

test('MSGR-16.8 AC2 login: opting in without the login switch registers nothing; a development run (not packaged) offers no login item', async () => {
  const h = backgroundHarness({ platform: 'win32' }); await optIn(h, false);
  assert.deepEqual(h.log.loginSets, [], 'the tray opt-in alone touches no login item');
  const dev = backgroundHarness({ platform: 'win32', packaged: false });
  const status = await dev.call('background.status');
  assert.equal(status.loginSupported, false);
  assert.deepEqual({ ...(await dev.call('background.set', { enabled: true, openAtLogin: true })) }, { schemaVersion: 1, done: false, state: 'unavailable' });
  assert.equal(dev.state.store.get(...RECORD), undefined, 'nothing saved');
});
