// MSGR-16.3-DESKTOP (main side, structure): the platform flag is ON before any sensitive window shows and is never turned off; every window the app can
// create is either a sensitive one that protects before it shows or a hidden host that never shows; the docs and contract carry the pending
// attended matrix and grant no exception. Behavior (what is withheld) is test/window-protection-policy.test.mjs. Every test name starts with MSGR-16.3.
// The production modules run verbatim (dist/main); only the window is a fake that records an ordered call log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createScreenshotShield } from '../dist/main/screenshot-window.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { certify } from './fixtures/window-protection/certified.mjs';

// Loaded dynamically so this suite still loads on a pre-fix base (no such module): its tests then go red on their own assertions (the retained pre-fix run,
// fixtures/window-protection/prefix-red-msgr-16-3.mjs), not on an import error.
const { protectBeforeShow, revealProtected, sensitiveWindowInventory = { sensitive: [], hidden: [] }, withheldReason, composeDisplayDecision, protectedRenderingRequires } =
  await import('../dist/main/window-protection.js').catch(() => ({}));
const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
/** A window whose every call lands in ONE ordered log. */
const fakeWindow = ({ throws = false, destroyed = false } = {}) => {
  const w = { log: [], destroyed, setContentProtection(on) { w.log.push(`setContentProtection:${on}`); if (throws && on) throw new Error('refused'); }, show() { w.log.push('show'); },
    isDestroyed() { return w.destroyed; } };
  return w;
};
const shieldOf = (win) => createScreenshotShield({ window: () => win });

test('MSGR-16.3 AC1 ordering: revealProtected turns the flag on, THEN shows; a destroyed window is never shown', () => {
  const win = fakeWindow();
  assert.equal(revealProtected(win, shieldOf(win)), 'applied');
  assert.deepEqual(win.log, ['setContentProtection:true', 'show']);
  const gone = fakeWindow({ destroyed: true });
  assert.equal(revealProtected(gone, shieldOf(gone)), 'failed');
  assert.deepEqual(gone.log, [], 'neither a flag call nor a show on a destroyed window');
});

test('MSGR-16.3 AC1 failure boundary: a window whose flag the OS refuses is reported `failed` and still shown (the withheld state must render); protectBeforeShow alone shows nothing', () => {
  const win = fakeWindow({ throws: true });
  assert.equal(revealProtected(win, shieldOf(win)), 'failed');
  assert.deepEqual(win.log, ['setContentProtection:true', 'show']);
  const early = fakeWindow();
  assert.equal(protectBeforeShow(shieldOf(early)), 'applied');
  assert.deepEqual(early.log, ['setContentProtection:true'], 'protect before show never shows');
});

test('MSGR-16.3 AC1 production wiring: main.ts openWindow protects right after creation, before loadURL and any show; the only reveal is screenshots.reveal', async () => {
  const source = await read('src/main/main.ts');
  const start = source.indexOf('async function openWindow('), end = source.indexOf('\n}\n', start), body = source.slice(start, end);
  assert.ok(start > 0 && end > start, 'openWindow found');
  const at = (needle) => { const i = body.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at('new BrowserWindow(') < at('screenshots.protectWindow('), 'the flag follows creation');
  assert.ok(at('screenshots.protectWindow(') < at('loadURL(entrypoint)'), 'and precedes the first load');
  assert.ok(at('screenshots.protectWindow(') < at("once('ready-to-show'"), 'and the reveal');
  assert.match(body, /once\('ready-to-show', \(\) => \{ if \(mainWindow\) screenshots\.reveal\(mainWindow\); \}\)/);
  assert.equal(/\.show\(\)/.test(body), false, 'openWindow shows nothing itself');
  assert.equal(source.split('\n').length <= 700, true, 'main.ts stays under the 700-line gate');
});

test('MSGR-16.3 AC1 call window: the flag is on before the first show even when no requirement exists, and is never turned off', async () => {
  const { createElectronCallWindows } = await import('../dist/main/call-window-electron.js');
  const log = [];
  class BrowserWindow {
    constructor() { this.webContents = { setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve() }; this.visible = false; }
    setContentProtection(on) { log.push(`protect:${on}`); }
    show() { log.push('show'); this.visible = true; } isVisible() { return this.visible; } isMinimized() { return false; } isDestroyed() { return false; }
    on() {} once() {} close() {} destroy() {}
  }
  let required = false;
  const create = createElectronCallWindows({ BrowserWindow, powerMonitor: { getSystemIdleState: () => 'active', on() {} } },
    { linked: () => true, protectCamera() {}, shielded: () => required, protectable: () => true, certified: () => true, appLock: { locked: () => false, subscribe() {}, bindWindow() {} } });
  const handle = create(() => {});
  assert.deepEqual(log, ['protect:true', 'show']);
  required = true; handle.refresh(); required = false; handle.refresh();
  assert.deepEqual(log, ['protect:true', 'show'], 'no refresh turns the flag off or churns it');
});

// ---- The window inventory (R9): a new BrowserWindow that neither protects nor stays hidden is a red test.
/** The problems in `files` ({name: source}) against the inventory: an unlisted window, a sensitive one that never protects, a hidden one that can show. */
export function inventoryProblems(files, inventory = sensitiveWindowInventory) {
  const problems = [];
  for (const [name, source] of Object.entries(files)) {
    const creates = /new (?:runtime\.)?BrowserWindow\(/.test(source);
    const listedSensitive = inventory.sensitive.includes(name), listedHidden = inventory.hidden.includes(name);
    if (!creates) { if (listedSensitive || listedHidden) problems.push(`${name}: listed but creates no window`); continue; }
    if (!listedSensitive && !listedHidden) { problems.push(`${name}: creates a window the inventory does not name`); continue; }
    if (listedSensitive && !/protectWindow\(|shield\.apply\(true\)/.test(source)) problems.push(`${name}: a sensitive window with no protect-before-show call`);
    if (listedHidden && (!/show: false/.test(source) || /\.show\(|showInactive\(/.test(source))) problems.push(`${name}: a hidden host that is not hidden or can show`);
  }
  return problems;
}
const mainSources = async () => {
  const dir = new URL('src/main/', root), out = {};
  for (const name of await readdir(dir)) if (name.endsWith('.ts')) out[name] = await readFile(new URL(name, dir), 'utf8');
  return out;
};

test('MSGR-16.3 AC1 inventory: every BrowserWindow src/main creates is a sensitive window that protects before it shows or a hidden host that never shows', async () => {
  assert.deepEqual(inventoryProblems(await mainSources()), []);
  assert.deepEqual([...sensitiveWindowInventory.sensitive].sort(), ['call-window-electron.ts', 'main.ts']);
  assert.ok(sensitiveWindowInventory.hidden.length >= 5);
});

test('MSGR-16.3 R9 the inventory guard goes red for a new window with no protection, an unlisted one and a hidden host that can show', () => {
  assert.deepEqual(inventoryProblems({ 'new-thing.ts': 'const w = new BrowserWindow({ show: true }); w.show();' }), ['new-thing.ts: creates a window the inventory does not name']);
  assert.deepEqual(inventoryProblems({ 'main.ts': 'new BrowserWindow({});' }), ['main.ts: a sensitive window with no protect-before-show call']);
  assert.deepEqual(inventoryProblems({ 'voice-record-host.ts': 'new runtime.BrowserWindow({ show: false }); win.show();' }), ['voice-record-host.ts: a hidden host that is not hidden or can show']);
  assert.deepEqual(inventoryProblems({ 'main.ts': 'new BrowserWindow({}); screenshots.protectWindow();' }), []);
});

test('MSGR-16.3 R1 the floor on the production status path: a poll turns the flag ON and no poll, whatever is shown or unlinked, ever turns it off', async () => {
  const f = await messagesFixture();
  try {
    const win = { calls: [], setContentProtection(on) { win.calls.push(on); }, isDestroyed: () => false };
    f.setPlatform('darwin'); f.setWindow(win); certify(f, 'darwin');
    await f.pairWith(f.device(alice, 1));
    const ref = await f.ref('Alice Liddell');
    for (const [r, open] of [[ref, ''], ['', ''], ['', ref], [ref, ''], ['', '']]) await f.call('screenshots.status', { ref: r, open });
    assert.deepEqual(win.calls, [true], 'one call, ever, and never false');
  } finally { await f.cleanup(); }
});

test('MSGR-16.3 withheldReason: the flag only chooses the copy; it never grants', () => {
  const allow = { allow: true, reason: 'certified' }, deny = { allow: false, reason: 'unknown' };
  assert.equal(withheldReason(false, true, allow), 'unsupported', 'no OS API is unsupported even over an allow');
  assert.equal(withheldReason(true, false, allow), 'failed', 'a flag that did not apply');
  assert.equal(withheldReason(true, true, deny), 'unverified', 'the API present and the flag applied is still unverified');
  assert.equal(withheldReason(true, true, allow), null);
  assert.deepEqual([...protectedRenderingRequires], ['screenshot-exclusion', 'recording-history']);
});

test('MSGR-16.3 AC2 no switch: no setting, flag or environment variable can turn the floor off or admit an uncertified display', async () => {
  for (const name of ['window-protection.ts', 'screenshot-compose.ts', 'screenshot-boundary.ts']) {
    const source = await read(`src/main/${name}`);
    assert.equal(/process\.env\.[A-Z_]/.test(source.replace(/\/\*[^]*?\*\//g, '').replace(/\/\/.*$/gm, '')), false, `${name} reads no environment variable of its own`);
  }
  const source = await read('src/main/window-protection.ts');
  assert.doesNotMatch(source, /import .* from '\.\/(?!protection-capability|screenshot-window|view-once-compose)/, 'imports no other records source');
  const display = composeDisplayDecision({ app: { version: '1.0.0' } });
  assert.equal(display.certified(), false, 'the production default (baseline, no records) is never certified');
});

test('MSGR-16.3 AC2 owner: docs/manual-tests.md and the contract name MSGR-16.14-DESKTOP as the certification owner, PENDING, with operator approval for any exception', async () => {
  const text = await read('docs/manual-tests.md');
  const at = text.indexOf('## MSGR-16.3-DESKTOP');
  assert.ok(at >= 0, 'the section exists');
  const rest = text.slice(at + 10), next = rest.search(/\n## /), section = next < 0 ? text.slice(at) : text.slice(at, at + 10 + next);
  for (const needle of ['PENDING', 'MSGR-16.14-DESKTOP', 'operator approval', 'macOS', 'Windows', 'Debian', 'NOT available']) assert.ok(section.includes(needle), needle);
  assert.equal(/\*\*(PASSED|FAILED)/.test(section), false, 'never claimed as run');
  const contract = await read('contracts/msgr-16-3-desktop.yaml');
  assert.match(contract, /key: MSGR-16\.3-DESKTOP/);
  assert.match(contract, /MSGR-16\.14-DESKTOP owns the attended matrix/);
  assert.match(contract, /grants no exception/);
});
