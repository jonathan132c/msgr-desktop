// MSGR-16.5-DESKTOP AC2 (fonts scale with OS text size), the main-process half: text-size.ts reads the OS text-size setting
// (Windows Accessibility > Text size, GNOME text-scaling-factor) through an injected runner and maps it to the window's
// Chromium default font size (webPreferences.defaultFontSize), the rem base every renderer font size is a multiple of. The
// renderer half (type scales exactly with defaultFontSize) is the Electron layout probe's (test/layout/text-size.mjs);
// main.ts passing defaultFontSizeFor(osTextScale(...)) into every window it opens is pinned here against the source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { baseFontSize, defaultFontSizeFor, osTextScale, parseGnomeTextScale, parseWindowsTextScale } from '../dist/main/text-size.js';

const regOut = (hex) => `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Accessibility\r\n    TextScaleFactor    REG_DWORD    0x${hex}\r\n\r\n`;

test('AC2 Windows: TextScaleFactor (100..225 %) is the scale; anything else reads as no setting', () => {
  assert.equal(parseWindowsTextScale(regOut('64')), 1);
  assert.equal(parseWindowsTextScale(regOut('96')), 1.5);
  assert.equal(parseWindowsTextScale(regOut('e1')), 2.25);
  for (const bad of [regOut('63'), regOut('e2'), regOut('zz'), '', 'ERROR: The system was unable to find the specified registry key or value.',
    '    TextScaleFactor    REG_SZ    150']) assert.equal(parseWindowsTextScale(bad), null, JSON.stringify(bad));
});

test('AC2 GNOME: text-scaling-factor (0.5..3) is the scale; anything else reads as no setting', () => {
  assert.equal(parseGnomeTextScale('1.0\n'), 1);
  assert.equal(parseGnomeTextScale('1.25\n'), 1.25);
  assert.equal(parseGnomeTextScale('3.0'), 3);
  for (const bad of ['', '0.4', '3.5', 'nan', '-1.5', '1,5', 'uint32 2']) assert.equal(parseGnomeTextScale(bad), null, JSON.stringify(bad));
});

test('AC2: the scale becomes the window\'s default font size (the rem base): 16 px at 1, 24 px at 1.5; a non-scale is 16', () => {
  assert.equal(baseFontSize, 16);
  assert.equal(defaultFontSizeFor(1), 16); assert.equal(defaultFontSizeFor(1.5), 24); assert.equal(defaultFontSizeFor(1.25), 20); assert.equal(defaultFontSizeFor(2.25), 36);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(defaultFontSizeFor(bad), 16, String(bad));
});

test('AC2: osTextScale asks each OS its own setting through the runner (no shell); a failure, an off-range value or macOS is 1', async () => {
  const calls = [];
  const run = (answers) => async (file, args) => { calls.push([file, ...args]); const a = answers[file]; if (a instanceof Error) throw a; return a; };
  assert.equal(await osTextScale('win32', run({ reg: regOut('96') })), 1.5);
  assert.deepEqual(calls.at(-1), ['reg', 'query', 'HKCU\\Software\\Microsoft\\Accessibility', '/v', 'TextScaleFactor']);
  assert.equal(await osTextScale('linux', run({ gsettings: '1.25\n' })), 1.25);
  assert.deepEqual(calls.at(-1), ['gsettings', 'get', 'org.gnome.desktop.interface', 'text-scaling-factor']);
  const asked = calls.length;
  assert.equal(await osTextScale('darwin', run({})), 1, 'macOS: named gap, no setting read');
  assert.equal(calls.length, asked, 'nothing is run on macOS');
  assert.equal(await osTextScale('win32', run({ reg: new Error('value absent: the 100 % default') })), 1);
  assert.equal(await osTextScale('linux', run({ gsettings: new Error('no gsettings') })), 1);
  assert.equal(await osTextScale('linux', run({ gsettings: '9.0' })), 1);
});

test('AC2 wiring: main.ts reads the OS text size for every window it opens and passes it as webPreferences.defaultFontSize', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /import \{ defaultFontSizeFor, execTextSize, osTextScale \} from '\.\/text-size\.js';/);
  assert.match(main, /const scale = await osTextScale\(process\.platform, execTextSize\);/);
  assert.match(main, /webPreferences: \{ \.\.\.windowPreferences\(\), preload, defaultFontSize: defaultFontSizeFor\(scale\) \}/);
  const source = await readFile(new URL('../src/main/text-size.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /(^|[^.\w])exec\(|execSync|spawn\(|shell:\s*true/m, 'execFile only, never a shell');
  assert.match(source, /execFile\(file, \[\.\.\.args\], \{ timeout: textSizeReadTimeoutMs, windowsHide: true, encoding: 'utf8' \}/);
});
