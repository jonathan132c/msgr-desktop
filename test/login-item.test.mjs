// MSGR-16.8-DESKTOP AC2: start at login is user-controlled, persists, is removable, and registers NO extra background service
// (src/main/login-item.ts over a fake app and file system): one registration per platform, read back from the OS, `refused` on a failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { autostartFile, backgroundFlag, createLoginItem } from '../dist/main/login-item.js';
import { fakeElectron, fakeFs } from './fixtures/background/fake-electron.mjs';

const make = (platform, { env = {}, loginFails = false } = {}) => {
  const e = fakeElectron({ platform, loginFails }), fs = fakeFs();
  return { e, fs, item: createLoginItem({ platform, app: e.app, fs, env, home: '/home/ada', execPath: '/opt/Messenger/messenger' }) };
};

test('MSGR-16.8 AC2 login: macOS registers the app itself (mainAppService) and nothing else; off removes it; the OS state is re-read each time', () => {
  const { e, item } = make('darwin');
  assert.equal(item.supported(), true); assert.equal(item.read(), false);
  assert.equal(item.set(true), true);
  assert.deepEqual(e.log.loginSets, [{ openAtLogin: true, type: 'mainAppService' }], 'exactly one registration of the main app');
  assert.equal(item.read(), true, 'read() is the OS\'s answer');
  assert.deepEqual(e.log.loginReads.at(-1), { type: 'mainAppService' });
  assert.equal(item.set(false), true);
  assert.deepEqual(e.log.loginSets.at(-1), { openAtLogin: false, type: 'mainAppService' });
  assert.equal(item.read(), false, 'removable');
  e.state.openedAtLogin = true; assert.equal(item.wasOpenedAtLogin(), true); e.state.openedAtLogin = false; assert.equal(item.wasOpenedAtLogin(), false);
});

test('MSGR-16.8 AC2 login: Windows registers the Run value with the background argument only; off removes it', () => {
  const { e, item } = make('win32');
  assert.equal(item.set(true), true);
  assert.deepEqual(e.log.loginSets, [{ openAtLogin: true, args: [backgroundFlag] }], 'no type, no service name, no task');
  assert.deepEqual(e.log.loginReads.at(-1), { args: [backgroundFlag] });
  assert.equal(item.set(false), true);
  assert.deepEqual(e.log.loginSets.at(-1), { openAtLogin: false, args: [backgroundFlag] });
  assert.equal(item.read(), false);
  assert.equal(item.wasOpenedAtLogin(), false, 'only macOS reports it; the argument is the signal elsewhere');
});

test('MSGR-16.8 AC2 login: Linux writes exactly ONE autostart .desktop file whose Exec carries the background argument (temp file, then rename), and off deletes it', () => {
  const { e, fs, item } = make('linux');
  assert.equal(item.read(), false);
  assert.equal(item.set(true), true);
  const file = `/home/ada/.config/autostart/${autostartFile}`;
  assert.deepEqual([...fs.files.keys()], [file], 'one file, no leftover temp');
  assert.deepEqual(fs.written, [`${file}.tmp`, file], 'written through a temp file then renamed');
  assert.match(fs.files.get(file), /^\[Desktop Entry\]\nType=Application\nName=Messenger\nExec="\/opt\/Messenger\/messenger" --msgr-background\n/);
  assert.deepEqual(e.log.loginSets, [], 'no Electron login-item call on Linux');
  assert.equal(item.read(), true);
  assert.equal(item.set(false), true);
  assert.deepEqual([...fs.files.keys()], [], 'the file does not exist afterwards'); assert.equal(item.read(), false);
});

test('MSGR-16.8 AC2 login: XDG_CONFIG_HOME is honoured when absolute, ignored when relative; an Exec path with spaces and quotes is quoted', () => {
  const abs = make('linux', { env: { XDG_CONFIG_HOME: '/cfg' } }); abs.item.set(true);
  assert.deepEqual([...abs.fs.files.keys()], [`/cfg/autostart/${autostartFile}`]);
  const rel = make('linux', { env: { XDG_CONFIG_HOME: 'relative/dir' } }); rel.item.set(true);
  assert.deepEqual([...rel.fs.files.keys()], [`/home/ada/.config/autostart/${autostartFile}`], 'a relative XDG_CONFIG_HOME is not trusted');
  const e = fakeElectron({ platform: 'linux' }), fs = fakeFs();
  createLoginItem({ platform: 'linux', app: e.app, fs, env: {}, home: '/h', execPath: '/opt/My "App"/m$x' }).set(true);
  // MSGR-11.292-DESKTOP nit 5 deliberately changed these bytes: the Exec quoting is followed by the Desktop Entry string escape (every backslash
  // doubled), so the old `\"` (an invalid GKeyFile escape) is now `\\"`; test/background-nits.test.mjs N5a decodes them back with a spec reader.
  assert.match([...fs.files.values()][0], /Exec="\/opt\/My \\\\"App\\\\"\/m\\\\\$x" --msgr-background\n/);
  const pct = fakeFs();
  createLoginItem({ platform: 'linux', app: e.app, fs: pct, env: {}, home: '/h', execPath: '/opt/100%/m' }).set(true);
  assert.match([...pct.files.values()][0], /Exec="\/opt\/100%%\/m" --msgr-background\n/, 'a percent sign is not a field code');
});

test('MSGR-16.8 AC2 login: no extra background service is registered on any platform (every fake call and path written, plus a scan of src/main)', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const { e, fs, item } = make(platform); item.set(true); item.set(false); item.set(true);
    for (const call of e.log.loginSets) { assert.deepEqual(Object.keys(call).filter((k) => !['openAtLogin', 'type', 'args'].includes(k)), [], `${platform}: no service name or path`); assert.ok(call.type === undefined || call.type === 'mainAppService', platform); }
    for (const path of fs.written) assert.match(path, /\/autostart\/msgr-desktop\.desktop(\.tmp)?$/, 'Linux touches only the one autostart path');
  }
  const dir = new URL('../src/main/', import.meta.url);
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.ts')) continue;
    assert.doesNotMatch(await readFile(new URL(name, dir), 'utf8'), /agentService|daemonService|LaunchAgents|LaunchDaemons|systemd|schtasks/, `${name} registers no extra service`);
  }
});

test('MSGR-16.8 AC2 login: an OS write that fails, or that reads back differently, answers false (the caller reports `refused`); an unsupported platform and a non-boolean answer false', () => {
  const failing = make('darwin', { loginFails: true });
  assert.equal(failing.item.set(true), false, 'the OS did not take it: read-back is off');
  assert.equal(failing.item.read(), false);
  const throwing = make('win32'); throwing.e.app.setLoginItemSettings = () => { throw new Error('denied'); };
  assert.equal(throwing.item.set(true), false);
  const readOnlyFs = make('linux'); readOnlyFs.fs.mkdirSync = () => { throw new Error('EACCES'); };
  assert.equal(readOnlyFs.item.set(true), false);
  const unsupported = make('freebsd');
  assert.deepEqual([unsupported.item.supported(), unsupported.item.set(true), unsupported.item.read()], [false, false, false]);
  assert.equal(make('linux').item.set('yes'), false);
  assert.equal(failing.item.wasOpenedAtLogin(), false);
});
