// MSGR-16.8-DESKTOP: regressions of the main-process wiring (main.ts is edited IN PLACE: it sits at the size gate) and of what the ticket must
// not change: a closed window is destroyed exactly as before (never hidden or vetoed), the tray adds no window, nothing logs, the services
// stop only in will-quit, and the size gates hold. Source scans prove the WIRING; the behaviour behind each line is proven in
// background-presence / background-signal / background-capability.test.mjs over the production composition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const main = await read('src/main/main.ts');
const files = ['background-state', 'background-security', 'background-presence', 'background-boundary', 'background-compose', 'login-item', 'unread-badge', 'tray-theme'];
const lines = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

test('MSGR-16.8 R11 size gates: main.ts stays within its 700-line gate (edited in place), and every new source file is far under the 500-line warning', async () => {
  assert.ok(lines(main) <= 700, `main.ts is ${lines(main)} lines`);
  for (const name of files) assert.ok(lines(await read(`src/main/${name}.ts`)) < 200, name);
  assert.ok(lines(await read('src/renderer/background.js')) < 200);
});

test('MSGR-16.8 R1 R2 close: window-all-closed is the presence policy and nothing else quits there; the window is never intercepted, hidden or vetoed', () => {
  const handlers = [...main.matchAll(/app\.on\('window-all-closed', ([^\n]*)\);/g)];
  assert.equal(handlers.length, 1, 'ONE window-all-closed handler');
  assert.match(handlers[0][1], /^\(\) => background\.windowAllClosed\(\)/);
  assert.doesNotMatch(main, /preventDefault\(\)[^\n]*close|\.on\('close'|\.hide\(\)/, 'no close interception and no hide of the workspace window: a closed window is destroyed as before');
  assert.match(main, /mainWindow\.on\('closed', \(\) => \{ mainWindow = null; if \(call\.windows\.word\(\) === 'none'\) call\.windowClosed\(\); \}\); mainWindow\.on\('closed', \(\) => background\.refresh\(\)\);/, 'the dot appears when the window is gone (after the call logic ran, which the call tests pin unchanged)');
  assert.match(main, /app\.on\('activate', \(\) => \{ if \(mainWindow === null\) void openWindow\(\); \}\)/, 'R2: macOS activate still reopens the window');
});

test('MSGR-16.8 AC1 wiring: the services stop only at will-quit (so an opted-in close keeps delivery and call ringing alive); before-quit also clears the badge and tray', () => {
  const stops = [...main.matchAll(/delivery\.stop\(\)/g)].length;
  assert.equal(stops, 1, 'delivery.stop() has ONE call site');
  const willQuit = main.split('\n').find((l) => l.includes("app.on('will-quit'")) ?? '';
  assert.match(willQuit, /delivery\.stop\(\)/, 'and it is the will-quit handler');
  const beforeQuit = main.split('\n').find((l) => l.includes("app.on('before-quit'")) ?? '';
  for (const piece of ['voiceSuspended = true', 'protectVoice()', 'call.end()', 'updater.stop()', 'usernamesSettings.flushCopy()', "app.on('before-quit', () => background.beforeQuit())"]) assert.ok(beforeQuit.includes(piece), `R8: before-quit still runs ${piece}`);
});

test('MSGR-16.8 AC2 wiring: the chats service signals every activity write to the badge; a store opening applies the stored choice; a wipe removes the login item, tray and badge', () => {
  assert.match(main, /createChats\(\{[^;]*changed: \(\) => background\.refresh\(\) \}\)/, 'ChatsPorts.changed -> background.refresh()');
  assert.match(main, /function profilesOpened\(\): void \{\n  void profiles\.refreshKnown\('launch'\); void refreshOwn\(\); background\.apply\(\);/, 'the tray and badge follow the stored choice from the moment the store opens');
  assert.match(main, /void historyImport\.resume\(\); profilesOpened\(\);/, 'composeLink calls it once the store is open, at launch and after every relink');
  assert.match(main, /stopLink: \(\) => \{[^}]*appLock\.wiped\(\); background\.wiped\(\);/, 'R9: unlink / revocation / idle expiry (the one wipe sequence)');
  assert.match(main, /\.\.\.notes\.boundary, \.\.\.background\.boundary \}\)\)/, 'the two background channels join the ONE total handler table');
});

test('MSGR-16.8 AC2 wiring: a hidden login launch is decided by the record AFTER the store opened, and ONLY that call skips the first window', () => {
  const guarded = [...main.matchAll(/if \(!background\.launchHidden\(process\.argv\)\) void openWindow\(firstScale\);/g)];
  assert.equal(guarded.length, 1);
  assert.equal([...main.matchAll(/void openWindow\(firstScale\)/g)].length, 1, 'the launch window is opened in exactly one place');
  assert.ok(main.indexOf('paintTheme(await restoredAppearance());') < main.indexOf('background.launchHidden('), 'after the launch store open settled (or its bounded wait): a store that never opened shows the window');
});

test('MSGR-16.8 R4 the tray adds no window and nothing here logs: no BrowserWindow in the new modules, no console or logger call, no network or fs authority beyond the one autostart file', async () => {
  for (const name of files) {
    const code = (await read(`src/main/${name}.ts`)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /BrowserWindow|console\.|\blog\(|process\.stderr|fetch\(|node:https|node:http|node:net|ipcMain/, name);
  }
  assert.equal([...main.matchAll(/new BrowserWindow\(/g)].length, 1, 'main.ts still opens ONE window kind (window-protection inventory unchanged)');
});

test('MSGR-16.8 AC1 the tray\'s closed copy and the count never travel: the tray copy is main\'s constants and security.ts holds no count, badge or tray channel', async () => {
  const security = await readFile(new URL('../src/main/background-security.ts', import.meta.url), 'utf8');
  assert.match(security, /trayCopy = Object\.freeze\(\{ tooltip: 'Messenger', open: 'Open Messenger', quit: 'Quit Messenger' \}/);
  const registry = await read('src/main/security.ts');
  assert.doesNotMatch(registry, /'(?:background|tray|badge)\.(?:count|unread|badge|tray)[A-Za-z]*'/, 'no channel carries a count in or out');
});
