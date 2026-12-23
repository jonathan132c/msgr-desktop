// MSGR-13.9-DESKTOP, the main process half of the keyboard shortcuts (dist/main/shortcut-keys.js, app-lock.js isLockShortcut), run over
// the PRODUCTION modules and over the PRODUCTION renderer table (src/renderer/shortcuts.js in a vm) so the two cannot drift. Electron's
// default application menu binds Cmd/Ctrl+R (Reload) and Cmd/Ctrl+W (Close Window); the binding keeps the menu off exactly the workspace's
// chords. What a REAL keyboard does through the real menu is measured in test/shortcuts-layout.test.mjs (Electron sendInputEvent) and
// attended in docs/manual-tests.md (MSGR-13.9, PENDING); nothing here claims it. Tolerant loads keep the retained pre-fix run readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fakeWindow, input, production, lockHarness } from './fixtures/app-lock/harness.mjs';
import { loadModule } from './fixtures/protection/hosts.mjs';

const keys = (await loadModule('shortcut-keys')) ?? {};
const { isLockShortcut } = (await loadModule('app-lock')) ?? {};
const { bindWorkspaceShortcuts } = (await loadModule('app-lock-compose')) ?? {};
const platforms = ['darwin', 'win32', 'linux'];
const modifier = (platform) => (platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true });
const other = (platform) => (platform === 'darwin' ? { meta: false, control: true } : { meta: true, control: false });
const chord = (key, platform, over = {}) => ({ type: 'keyDown', key, code: '', alt: false, shift: false, isComposing: false, ...modifier(platform), ...over });

/** The renderer's table, read from the production script (a bare vm: no DOM node, no listener acts). */
async function rendererTable(platform = 'MacIntel') {
  const source = await readFile(new URL('../src/renderer/shortcuts.js', import.meta.url), 'utf8');
  const context = vm.createContext({ window: {}, document: { getElementById: () => null, addEventListener() {}, body: { dataset: {} }, documentElement: { dataset: {} } },
    navigator: { platform }, CustomEvent: class {} });
  vm.runInContext(source, context);
  return context.window.msgrShortcuts;
}

test('MSGR-13.9 isWorkspaceChord: every table chord per platform (darwin Meta, win32 / linux Ctrl), key down only', () => {
  const yes = [['k'], ['K'], ['n'], ['f'], ['l'], ['r'], ['w'], [','], ['1'], ['2'], ['3'], ['4'], ['Enter'], ['ArrowDown', { alt: true }], ['ArrowUp', { alt: true }]];
  for (const platform of platforms) for (const [key, over] of yes) assert.equal(keys.isWorkspaceChord?.(chord(key, platform, over), platform), true, `${platform} ${key}`);
  assert.equal(keys.isWorkspaceChord?.(chord('w', 'darwin', { type: 'keyUp' }), 'darwin'), false, 'a key up is no chord');
});

test('MSGR-13.9 isWorkspaceChord: quit, clipboard, undo, hide, minimize and every other chord keep their menu roles; strict modifiers; no IME composition', () => {
  for (const platform of platforms) {
    for (const key of ['q', 'c', 'v', 'x', 'a', 'z', 'h', 'm', 'p', 's', 't', 'Tab', '5', '0']) assert.equal(keys.isWorkspaceChord?.(chord(key, platform), platform), false, `${platform} ${key}`);
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, other(platform)), platform), false, `${platform}: the other platform's modifier`);
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, { meta: true, control: true }), platform), false, 'both modifiers');
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, { meta: false, control: false }), platform), false, 'no modifier');
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, { shift: true }), platform), false, 'Shift never counts');
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, { alt: true }), platform), false, 'Alt only with the arrows');
    assert.equal(keys.isWorkspaceChord?.(chord('ArrowDown', platform), platform), false, 'the arrows need Alt');
    assert.equal(keys.isWorkspaceChord?.(chord('w', platform, { isComposing: true }), platform), false, 'an IME composition');
    assert.equal(keys.isWorkspaceChord?.(null, platform), false); assert.equal(keys.isWorkspaceChord?.(undefined, platform), false);
  }
  // A layout whose key is not a Latin letter is matched by its physical key; a Dvorak Ctrl+V (physical KeyK) is paste, not K.
  assert.equal(keys.isWorkspaceChord?.(chord('в', 'win32', { code: 'KeyW' }), 'win32'), true);
  assert.equal(keys.isWorkspaceChord?.(chord('v', 'win32', { code: 'KeyK' }), 'win32'), false);
  assert.equal(keys.isWorkspaceChord?.(chord('&', 'win32', { code: 'Digit1' }), 'win32'), true, 'AZERTY digit row');
});

test('MSGR-13.9 bindWorkspaceShortcuts: the default menu is ignored for W, R and every table chord (never preventDefault), and not for Q, C, V, X, A, Z or plain keys', () => {
  for (const platform of platforms) {
    const calls = [], handlers = [];
    const win = { webContents: { on: (event, listener) => { assert.equal(event, 'before-input-event'); handlers.push(listener); }, setIgnoreMenuShortcuts: (v) => calls.push(v) } };
    bindWorkspaceShortcuts?.(win, platform);
    assert.equal(handlers.length, 1, `${platform}: one listener`);
    let prevented = 0; const event = { preventDefault: () => { prevented++; } };
    const answer = (i) => { calls.length = 0; handlers[0](event, i); return calls.at(-1); };
    for (const key of ['w', 'r', 'k', 'n', 'f', 'l', ',', '1', '4', 'Enter']) assert.equal(answer(chord(key, platform)), true, `${platform} ${key}`);
    assert.equal(answer(chord('ArrowUp', platform, { alt: true })), true);
    for (const key of ['q', 'c', 'v', 'x', 'a', 'z']) assert.equal(answer(chord(key, platform)), false, `${platform} ${key}`);
    assert.equal(answer({ type: 'keyDown', key: 'w', meta: false, control: false, alt: false, shift: false }), false, 'a plain letter');
    assert.equal(answer(chord('w', platform, { type: 'keyUp' })), false, 'the key up turns it back off');
    assert.equal(prevented, 0, 'the page still receives every key');
  }
  assert.doesNotThrow(() => bindWorkspaceShortcuts?.(null, 'darwin'));
  assert.doesNotThrow(() => bindWorkspaceShortcuts?.({ webContents: { on() { throw new Error('destroyed'); }, setIgnoreMenuShortcuts() {} } }, 'linux'));
  const throwing = []; bindWorkspaceShortcuts?.({ webContents: { on: (_e, l) => throwing.push(l), setIgnoreMenuShortcuts() { throw new Error('destroyed'); } } }, 'linux');
  assert.doesNotThrow(() => throwing[0]({ preventDefault() {} }, chord('w', 'linux')));
});

test('MSGR-13.9 the renderer table and the main process agree on every row, for every platform (the lock row is the lock\'s)', async () => {
  const sc = await rendererTable();
  assert.ok(sc, 'shortcuts.js exposes its table');
  const rows = sc.table.filter((r) => r.mod);
  assert.deepEqual(Array.from(rows, (r) => r.id).sort(), ['close', 'find', 'focus1', 'focus2', 'focus3', 'focus4', 'lock', 'new', 'next', 'open', 'prev', 'reply', 'search', 'settings']);
  for (const platform of platforms) for (const row of rows) {
    const i = chord(row.key, platform, { alt: row.alt });
    assert.equal(keys.isWorkspaceChord(i, platform), true, `${platform} ${row.id}`);
    assert.equal(isLockShortcut(i, platform), row.id === 'lock', `${platform} ${row.id}: only L is the lock's`);
    assert.equal(keys.isWorkspaceChord(chord(row.key, platform, { ...other(platform), alt: row.alt }), platform), false, `${platform} ${row.id}: the other modifier`);
  }
  // Nothing outside the table is a workspace chord: a sweep of every ASCII letter, digit and arrow.
  const known = new Set(rows.filter((r) => r.key.length === 1).map((r) => r.key));
  for (const platform of platforms) for (const key of 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')) {
    assert.equal(keys.isWorkspaceChord(chord(key, platform), platform), known.has(key), `${platform} ${key}`);
  }
});

test('MSGR-13.9 Lock now (Cmd/Ctrl+L, the main process\'s): macOS Meta only, Windows / Linux Ctrl only, never during an IME composition; production never arms so it never consumes the key', () => {
  for (const [platform, ok, no] of [['darwin', { meta: true, control: false }, { meta: false, control: true }], ['win32', { meta: false, control: true }, { meta: true, control: false }],
    ['linux', { meta: false, control: true }, { meta: true, control: false }]]) {
    assert.equal(isLockShortcut(input(ok), platform), true, `${platform} locks`);
    assert.equal(isLockShortcut(input(no), platform), false, `${platform}: the other platform's modifier`);
    assert.equal(isLockShortcut(input({ ...ok, isComposing: true }), platform), false, `${platform}: an IME composition`);
    const h = lockHarness({ platform }), win = fakeWindow();
    h.app.bindWindow(win);
    let prevented = 0; const event = { preventDefault: () => { prevented++; } };
    win.listeners.get('before-input-event')(event, input({ ...ok, isComposing: true }));
    assert.deepEqual([h.lock.locked(), prevented], [false, 0], `${platform}: composing locks nothing`);
    win.listeners.get('before-input-event')(event, input(no));
    assert.deepEqual([h.lock.locked(), prevented], [false, 0], `${platform}: the other modifier locks nothing`);
    // The armed-policy fixture is a macOS Touch ID path (fixtures/app-lock/harness.mjs), so only darwin engages; win32 / linux have no
    // certified unlock path at all (the named gap), and the key is then left to the page.
    win.listeners.get('before-input-event')(event, input(ok));
    assert.deepEqual([h.lock.locked(), prevented], platform === 'darwin' ? [true, 1] : [false, 0], `${platform}: the armed fixture ${platform === 'darwin' ? 'locks and consumes the key' : 'cannot arm here'}`);
  }
  const p = production(), win = fakeWindow(); p.app.bindWindow(win);
  let prevented = 0; win.listeners.get('before-input-event')({ preventDefault: () => { prevented++; } }, input());
  assert.deepEqual([p.lock.locked(), prevented], [false, 0], 'the production policy is unarmed: the key is not consumed');
});

test('MSGR-13.9 main.ts binds the workspace shortcuts beside the lock shortcut and stays within the size gate', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /import \{ bindWorkspaceShortcuts, composeAppLock \} from '\.\/app-lock-compose\.js';/);
  assert.match(main, /appLock\.bindWindow\(mainWindow\); bindWorkspaceShortcuts\(mainWindow, process\.platform\);/);
  assert.ok(main.split('\n').length <= 700, 'main.ts stays at or under 700 lines');
  const source = await readFile(new URL('../src/main/shortcut-keys.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'electron'|console\.|preventDefault\(\)\s*;/, 'pure: no electron import, nothing logs, no key swallowed');
});
