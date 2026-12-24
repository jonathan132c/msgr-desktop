// MSGR-16.8-DESKTOP: the unread count and the tray dot (src/main/unread-badge.ts), pure; the tray image's dot is painted in the shared accent
// token (src/main/tray-theme.ts, the ONE style file for the tray). Only a number and a boolean ever leave: no name or text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { badgeView, unreadTotal } from '../dist/main/unread-badge.js';
import { accentFrom, paintDot, trayEdge, trayScale, trayTheme } from '../dist/main/tray-theme.js';
import { tokensCss } from './fixtures/background/fake-electron.mjs';

const rows = (...counts) => counts.map((unreadCount) => ({ row: { unreadCount, title: 'Alice Liddell' } }));

test('MSGR-16.8 AC2 count: the total sums the listed chats\' unread counts, ignores anything that is not a positive number, and carries no name', () => {
  assert.equal(unreadTotal(rows(3, 0, 4)), 7);
  assert.equal(unreadTotal([]), 0);
  assert.equal(unreadTotal(rows(-2, 1.9, Number.NaN, Number.POSITIVE_INFINITY, 2)), 3, 'only finite positive counts, whole numbers');
  assert.equal(typeof unreadTotal(rows(1)), 'number');
  assert.equal(unreadTotal(rows(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER, 'never an unsafe integer');
});

test('MSGR-16.8 AC2 count: unlinked, a closed store or an unusable total reads 0 and no dot (fail toward no count); the dot is exactly "unread AND window closed"', () => {
  const base = { linked: true, storeOpen: true, total: 5, windowOpen: false };
  assert.deepEqual({ ...badgeView(base) }, { count: 5, dot: true }, 'control');
  assert.deepEqual({ ...badgeView({ ...base, windowOpen: true }) }, { count: 5, dot: false }, 'the window is open: the count, no dot');
  assert.deepEqual({ ...badgeView({ ...base, total: 0 }) }, { count: 0, dot: false }, 'nothing unread: plain');
  assert.deepEqual({ ...badgeView({ ...base, linked: false }) }, { count: 0, dot: false }, 'unlinked');
  assert.deepEqual({ ...badgeView({ ...base, storeOpen: false }) }, { count: 0, dot: false }, 'store closed');
  for (const total of [Number.NaN, -1, Number.POSITIVE_INFINITY, 0.4]) assert.deepEqual({ ...badgeView({ ...base, total }) }, { count: 0, dot: false }, String(total));
  assert.deepEqual(Object.keys(badgeView(base)), ['count', 'dot'], 'a number and a boolean only');
});

test('MSGR-16.8 AC2 dot: tray-theme.ts is the ONE place for the tray\'s values, reads the shared accent token BY NAME per appearance, and invents no colour', async () => {
  assert.deepEqual({ ...accentFrom(tokensCss, true) }, { r: 0xF2, g: 0xF4, b: 0xF1 }, 'dark: the :root accent');
  assert.deepEqual({ ...accentFrom(tokensCss, false) }, { r: 0x14, g: 0x1A, b: 0x16 }, 'light: the OS-light block\'s accent');
  assert.equal(accentFrom('', true), null, 'an unreadable token is null, never a guessed colour'); assert.equal(accentFrom(':root { --color-accent: red; }', true), null);
  const built = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  assert.notEqual(accentFrom(built, true), null, 'the real tokens.css carries it (dark)'); assert.notEqual(accentFrom(built, false), null, 'and light');
  assert.equal(trayTheme.accentToken, '--color-accent');
  assert.deepEqual([trayEdge('darwin'), trayEdge('win32'), trayEdge('linux'), trayEdge('freebsd')], [16, 16, 22, 22]);
  assert.deepEqual([trayScale('darwin'), trayScale('win32'), trayScale('linux'), trayScale('freebsd')], [2, 2, 1, 1]);
  const theme = await readFile(new URL('../src/main/tray-theme.ts', import.meta.url), 'utf8');
  const code = theme.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(code.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], [], 'no hex colour literal in the tray theme');
});

test('MSGR-16.8 AC2 dot: paintDot paints a circle of the accent colour in the top-right corner of a BGRA bitmap and nowhere else; a wrong-sized bitmap is refused', () => {
  const px = 32, plain = new Uint8Array(px * px * 4).fill(0x80), painted = paintDot(new Uint8Array(plain), px, { r: 1, g: 2, b: 3 });
  const at = (x, y) => [painted[(y * px + x) * 4 + 2], painted[(y * px + x) * 4 + 1], painted[(y * px + x) * 4]];
  const r = (px * trayTheme.dotDiameter) / 2;
  assert.deepEqual(at(Math.round(px - r), Math.round(r)), [1, 2, 3], 'the centre is the accent');
  assert.deepEqual([...painted.slice(0, 4)], [0x80, 0x80, 0x80, 0x80], 'the opposite corner is untouched');
  assert.equal(painted.length, plain.length);
  assert.throws(() => paintDot(new Uint8Array(10), px, { r: 0, g: 0, b: 0 }), /tray bitmap refused/);
});
