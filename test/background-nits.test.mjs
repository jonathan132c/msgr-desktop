// MSGR-11.292-DESKTOP (review nits of MSGR-16.8): five nits, each driven through its production path and red against the base (see the retained
// pre-fix log, fixtures/background/retained/msgr-11-292-prefix-red.log). N1 chats.ts signals only a write that can move the unread total and once
// per queue drain; N2 the badge is written only when the count moved; N3 the unavailable card names its switches (the no-answer case DECLINED);
// N4 the tray follows an OS appearance change; N5 the Linux Exec line is the Desktop Entry spec's two layers and a control character is refused.
// R1-R6 pin what must NOT change. Element presence and text only for N3: no measured layout of the main-answered unavailable state (a named gap).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createChats } from '../dist/main/chats.js';
import { createLoginItem } from '../dist/main/login-item.js';
import { backgroundHarness } from './fixtures/background/harness.mjs';
import { accentDark, accentLight, dotPixel, fakeElectron, fakeFs, tokensCss } from './fixtures/background/fake-electron.mjs';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { aliceSays } from './fixtures/notifications/peers.mjs';
import { composeBackground } from '../dist/main/background-compose.js';

const memoryStore = () => { const records = new Map(); return { records, get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, value) => { records.set(`${ns}/${id}`, JSON.parse(JSON.stringify(value))); } }; };
const activityOf = (store, id) => store.get('session', 'chat-activity')?.activity.find((a) => a.conversationId === id);
const counting = () => { const store = memoryStore(), seen = []; return { store, seen, chats: createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1_000, changed: () => seen.push(store.get('session', 'chat-activity')?.activity.map((a) => a.unreadCount) ?? null) }) }; };
const write = (chats, id, at, unreadCount) => chats.recordConversationActivity(id, { at, unreadCount, mentioned: false });
const optIn = async (h) => { await h.background.settings.save({ enabled: true, openAtLogin: false }); h.background.apply(); };

// ---- nit 1: chats.ts `changed` ----
test('MSGR-11.292 N1a: a write that cannot move the unread total fires no signal (the record still changes)', async () => {
  const { store, seen, chats } = counting();
  await write(chats, 'zero', 10, 0);
  await write(chats, 'zero', 20, 0);
  assert.equal(activityOf(store, 'zero').lastActivityAt, 20, 'the write really happened');
  assert.equal(seen.length, 0, 'unread 0 -> 0 at a newer time: the badge total cannot move');
  await write(chats, 'busy', 30, 2);
  assert.equal(seen.length, 1, 'control: an unread change signals');
  await write(chats, 'busy', 30, 2);
  assert.equal(seen.length, 1, 'the same unread at the same time signals nothing');
  await chats.removeLocal('zero');
  assert.equal(seen.length, 1, 'removing a chat with nothing unread leaves the total as it was');
});

test('MSGR-11.292 N1b: a burst queued without awaiting fires `changed` once, after the last record landed', async () => {
  const { seen, chats } = counting();
  await Promise.all([1, 2, 3, 4, 5].map((n) => write(chats, 'c', 10 + n, n)));
  assert.deepEqual(seen, [[5]], 'ONE signal, with the final record already stored');
});

test('MSGR-11.292 N1c: an unread change, a removal or forget of unread, a returning unread chat and a failed last write still signal', async () => {
  const a = counting();
  await write(a.chats, 'c', 10, 1); await write(a.chats, 'c', 11, 3);
  assert.equal(a.seen.length, 2, 'every unread change');
  await write(a.chats, 'c', 20, 3);
  assert.equal(a.seen.length, 3, 'unread chat, newer activity: a removed chat may come back, so the total can move');
  await a.chats.removeLocal('c');
  assert.equal(a.seen.length, 4, 'Delete (this device only) of an unread chat');
  await write(a.chats, 'g', 30, 4); await a.chats.forget('g');
  assert.equal(a.seen.length, 6, 'a forgotten group with unread');
  const b = counting();
  const results = await Promise.allSettled([write(b.chats, 'c', 10, 2), write(b.chats, 'c', 11, -1)]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.deepEqual(b.seen, [[2]], 'a failed last job still delivers the earlier job\'s mark');
});

test('MSGR-11.292 N1d: a real sender (messages.send in a chat with nothing unread) rebuilds no chat list for the badge', async () => {
  const f = await messagesFixture();
  try {
    let members = 0;
    const electron = fakeElectron({ platform: 'linux' });
    const background = composeBackground({ electron, platform: 'linux', packaged: true, store: () => f.h.store(), linked: () => true, chats: () => ({ members: () => { members++; return f.h.chats.members(); } }),
      windowOpen: () => true, openWindow: () => undefined, iconPath: () => '/app/icon.png', tokensCss: () => tokensCss, fs: fakeFs(), env: {}, home: '/home/ada', execPath: '/opt/m' });
    f.h.hooks.chatsChanged = () => background.refresh();
    await aliceSays(f, 'hello');
    const ref = await f.ref('Alice Liddell');
    assert.equal((await f.call('messages.read', { chatRef: ref })).done, true);
    await f.settled('read here');
    const before = members, at = Math.max(...f.h.store().get('session', 'chat-activity').activity.map((x) => x.lastActivityAt));
    f.h.clock.now += 1000;
    assert.equal((await f.call('messages.send', { ref, text: 'a reply', quoteRef: '' })).sent, true);
    await f.settled('sent');
    assert.ok(Math.max(...f.h.store().get('session', 'chat-activity').activity.map((x) => x.lastActivityAt)) > at, 'the send wrote activity');
    assert.equal(members - before, 0, 'no unread moved, so the badge asked for no chat list');
  } finally { await f.cleanup(); }
});

// ---- nit 2: the badge is written only on change ----
test('MSGR-11.292 N2a: refresh() with an unchanged count writes the badge once', () => {
  const h = backgroundHarness({ unread: [2] });
  h.background.refresh(); h.background.refresh(); h.background.refresh();
  assert.deepEqual(h.log.badges, [2]);
});

test('MSGR-11.292 N2b: a changed count still writes; quit, beforeQuit and a wipe write 0 even when 0 was the last value', async () => {
  const h = backgroundHarness({ unread: [2] });
  h.background.refresh(); h.state.unread = [2, 1]; h.background.refresh();
  assert.deepEqual(h.log.badges, [2, 3]);
  for (const stop of ['quit', 'beforeQuit', 'wiped']) {
    const s = backgroundHarness({ unread: [] }); await optIn(s);
    s.background.refresh();
    assert.equal(s.log.badges.at(-1), 0, `${stop}: 0 shown`);
    const shown = s.log.badges.length;
    s.background[stop]();
    assert.deepEqual([s.log.badges.length, s.log.badges.at(-1)], [shown + 1, 0], `${stop}: an explicit stop or wipe clears unconditionally`);
    if (stop === 'quit') assert.deepEqual(s.log.order.slice(-3), ['badge:0', 'tray-destroy', 'quit']);
  }
});

test('MSGR-11.292 N2c: a setBadgeCount that throws is retried by the next refresh', () => {
  const h = backgroundHarness({ unread: [2] });
  let calls = 0; const record = h.electron.app.setBadgeCount;
  h.electron.app.setBadgeCount = (n) => { if (++calls === 1) throw new Error('no badge surface'); return record(n); };
  h.background.refresh(); h.background.refresh();
  assert.deepEqual([calls, h.log.badges], [2, [2]]);
});

test('MSGR-11.292 N2d: apply() (a store opening) re-asserts the badge from the current state', async () => {
  const h = backgroundHarness({ unread: [] });
  h.background.refresh();
  h.background.apply();
  assert.deepEqual(h.log.badges, [0, 0], 'a badge a crash left behind is overwritten when the store opens');
});

// ---- nit 3: the unavailable card names its switches ----
class El {
  constructor(id = '') { Object.assign(this, { id, dataset: {}, attrs: new Map(), listeners: new Map(), textContent: '', disabled: false }); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
}
const source = await readFile(new URL('../src/renderer/background.js', import.meta.url), 'utf8');
const indexHtml = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
async function page(answer, { bridge = true } = {}) {
  const document = { hidden: false, byId: new Map(), body: new El('body') };
  const make = (id) => { const e = new El(id); document.byId.set(id, e); return e; };
  document.getElementById = (id) => document.byId.get(id) ?? null;
  make('background-card'); make('background-note').textContent = 'Background settings are not available on this computer yet.';
  for (const id of ['background-switch', 'background-login']) { const b = make(id); b.disabled = true; b.setAttribute('aria-checked', 'false'); }
  for (const id of ['background-label', 'background-hint', 'background-login-label']) make(id);
  const win = { msgr: bridge ? { invoke: async () => { if (answer instanceof Error) throw answer; return answer; } } : undefined };
  vm.runInContext(source, vm.createContext({ document, window: win, Number, Array, String, Object, Promise }));
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
  return (id) => document.byId.get(id);
}
const unavailable = { schemaVersion: 1, enabled: false, openAtLogin: false, loginSupported: true, label: 'Keep Messenger in the tray when closed', loginLabel: 'Open Messenger when you sign in to this computer',
  hint: 'Messages and calls keep arriving while the window is closed.', state: 'unavailable', note: 'Not available until this computer is linked.' };

test('MSGR-11.292 N3a: main answers `unavailable`: both switches are named by main\'s words, disabled and OFF', async () => {
  const el = await page(unavailable);
  assert.equal(el('background-card').dataset.state, 'unavailable');
  assert.deepEqual([el('background-label').textContent, el('background-login-label').textContent, el('background-hint').textContent], [unavailable.label, unavailable.loginLabel, unavailable.hint]);
  for (const id of ['background-switch', 'background-login']) {
    assert.equal(el(id).disabled, true); assert.equal(el(id).getAttribute('aria-checked'), 'false');
    const named = indexHtml.match(new RegExp(`id="${id}"[^>]*aria-labelledby="([^"]+)"`))?.[1];
    assert.ok(named, `${id} is named by an element`);
    assert.ok(named.split(' ').every((n) => (el(n)?.textContent ?? '') !== ''), `${id}: every aria-labelledby id resolves to text`);
  }
  assert.equal(el('background-note').textContent, unavailable.note);
});

test('MSGR-11.292 N3b: no answer at all (no bridge, a refused or failed status) leaves the labels empty and the switches disabled; the decline is stated in the source', async () => {
  for (const [name, el] of [['no bridge', await page(null, { bridge: false })], ['refused', await page(new Error('refused'))], ['null', await page(null)]]) {
    assert.deepEqual([el('background-label').textContent, el('background-login-label').textContent], ['', ''], name);
    assert.deepEqual([el('background-switch').disabled, el('background-login').disabled], [true, true], name);
  }
  const branch = source.slice(source.indexOf('if (!ready) {'), source.indexOf("signal('unavailable'); return;"));
  assert.match(branch, /MSGR-11\.292-DESKTOP nit 3 DECLINED for the no-answer case/, 'the declined case carries its reason where the fill logic lives');
});

test('MSGR-11.292 N3c: the script still holds no label copy of its own', () => {
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  for (const copy of ['Keep Messenger', 'Open Messenger', 'menu bar', 'in the tray']) assert.equal(code.includes(copy), false, `the script holds no "${copy}"`);
});

// ---- nit 4: the tray follows the OS appearance ----
const trayHarness = async (options) => { const h = backgroundHarness(options); await optIn(h); return { h, tray: h.log.trays[0] }; };

test('MSGR-11.292 N4a: an appearance change re-images the tray once, with the new appearance\'s accent', async () => {
  const { h, tray } = await trayHarness({ windowOpen: false, unread: [1] });
  assert.deepEqual(dotPixel(tray.image), accentLight); assert.equal(tray.setImages.length, 0);
  h.electron.setDark(true);
  assert.equal(tray.setImages.length, 1, 'ONE new image');
  assert.deepEqual(dotPixel(tray.image), accentDark);
});

test('MSGR-11.292 N4b: the new image is built from the dark icon variant', async () => {
  const { h } = await trayHarness({ windowOpen: false, unread: [1] });
  h.electron.setDark(true);
  assert.match(h.log.paths.at(-1), /app-icon-dark\.png$/);
});

test('MSGR-11.292 N4c: an `updated` with no change swaps nothing, and one while not opted in creates no tray', async () => {
  const { h, tray } = await trayHarness({ windowOpen: false, unread: [1] });
  h.electron.emitUpdated(); h.electron.emitUpdated();
  assert.equal(tray.setImages.length, 0, 'the same appearance is the same image');
  const off = backgroundHarness({ windowOpen: false, unread: [1] });
  off.electron.setDark(true);
  assert.equal(off.log.trays.length, 0);
});

test('MSGR-11.292 N4d: the plain icon (window open, no dot) follows the appearance too', async () => {
  const { h, tray } = await trayHarness({ windowOpen: true, unread: [1] });
  const first = tray.image;
  h.electron.setDark(true);
  assert.equal(tray.setImages.length, 1);
  assert.notEqual(tray.image, first, 'a new image object');
  assert.match(h.log.paths.at(-1), /app-icon-dark\.png$/);
});

// ---- nit 5: the Linux Exec line ----
/** An independent reader of the Desktop Entry spec: the string-type escape first, then the Exec quoting, then `%%`. null = invalid. */
function decodeExec(line) {
  let value = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '\\') { value += line[i]; continue; }
    const next = { s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' }[line[++i]];
    if (next === undefined) return null;
    value += next;
  }
  const argv = []; let arg = null, quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) {
      if (c === '"') { quoted = false; continue; }
      if (c === '\\') { const n = value[++i]; if (!['"', '`', '$', '\\'].includes(n)) return null; arg += n; continue; }
      if (['`', '$'].includes(c)) return null;
      arg += c;
    } else if (c === '"') { quoted = true; arg ??= ''; }
    else if (c === ' ') { if (arg !== null) { argv.push(arg); arg = null; } }
    else { arg = (arg ?? '') + c; }
  }
  if (quoted) return null;
  if (arg !== null) argv.push(arg);
  const out = [];
  for (const a of argv) { let r = ''; for (let i = 0; i < a.length; i++) { if (a[i] === '%') { if (a[i + 1] !== '%') return null; i++; } r += a[i]; } out.push(r); }
  return out;
}
const linux = (execPath) => { const e = fakeElectron({ platform: 'linux' }), fs = fakeFs(); return { fs, item: createLoginItem({ platform: 'linux', app: e.app, fs, env: {}, home: '/h', execPath }) }; };
const execLine = (fs) => [...fs.files.values()][0].split('\n').find((l) => l.startsWith('Exec=')).slice(5);

test('MSGR-11.292 N5a: the Exec line is the spec\'s two layers; a spec reader gets the exact path back', () => {
  const path = '/opt/My "App"/m$x`y\\z%w';
  const { fs, item } = linux(path);
  assert.equal(item.set(true), true);
  assert.equal(execLine(fs), '"/opt/My \\\\"App\\\\"/m\\\\$x\\\\`y\\\\\\\\z%%w" --msgr-background');
  assert.deepEqual(decodeExec(execLine(fs)), [path, '--msgr-background']);
});

test('MSGR-11.292 N5b: a path with a line break or control character is refused before anything is written; turning off still works', () => {
  for (const bad of ['/opt/a\nb', '/opt/a\rb', '/opt/a\tb', '/opt/a\u0000b', '/opt/a\u007fb']) {
    const { fs, item } = linux(bad);
    assert.equal(item.set(true), false, JSON.stringify(bad));
    assert.deepEqual([fs.written, fs.dirs.size, item.read()], [[], 0, false], 'no directory, temp file or rename');
    assert.equal(item.set(false), true, 'off is never refused');
  }
});

test('MSGR-11.292 N5c: through the composition a refused path answers `refused`, the record keeps the login switch off and the tray stays', async () => {
  const h = backgroundHarness({ platform: 'linux', execPath: '/opt/bad\npath' });
  const answer = await h.call('background.set', { enabled: true, openAtLogin: true });
  assert.equal(answer.state, 'refused');
  const record = h.background.settings.read();
  assert.deepEqual([record.enabled, record.openAtLogin], [true, false]);
  assert.equal(h.background.tray(), true);
  assert.deepEqual(h.fs.written, [], 'nothing written for the refused path');
});

// ---- regressions: nothing else moves ----
test('MSGR-11.292 R1: the badge still follows the count down and up, and the dot only while the window is closed', async () => {
  const h = backgroundHarness({ unread: [2], windowOpen: false }); await optIn(h);
  assert.deepEqual(h.log.badges, [2]);
  h.state.unread = []; h.background.refresh();
  assert.deepEqual(h.log.badges, [2, 0]);
  h.state.unread = [3]; h.state.windowOpen = true; h.background.refresh();
  assert.deepEqual(h.log.badges, [2, 0, 3]);
});

test('MSGR-11.292 R2: Quit clears the badge, destroys the tray and then quits; a window close keeps the count', async () => {
  const h = backgroundHarness({ unread: [2] }); await optIn(h);
  h.background.windowAllClosed();
  assert.equal(h.log.quits, 0); assert.deepEqual(h.log.badges, [2]);
  h.background.quit();
  assert.deepEqual(h.log.order.slice(-3), ['badge:0', 'tray-destroy', 'quit']);
});

test('MSGR-11.292 R3: after a wipe, opening the store again re-asserts the badge from the current state', async () => {
  const h = backgroundHarness({ unread: [4] }); await optIn(h);
  h.background.wiped();
  assert.equal(h.log.badges.at(-1), 0);
  h.background.apply();
  assert.equal(h.log.badges.at(-1), 4);
});

test('MSGR-11.292 R4: an unchanged refresh swaps no tray image', async () => {
  const { h, tray } = await trayHarness({ windowOpen: false, unread: [1] });
  h.background.refresh(); h.background.refresh();
  assert.equal(tray.setImages.length, 0);
  h.state.windowOpen = true; h.background.refresh();
  assert.equal(tray.setImages.length, 1, 'the dot going away is still one swap');
});

test('MSGR-11.292 R5: a refused write signals nothing and a throwing listener fails nothing', async () => {
  const { seen, chats } = counting();
  await assert.rejects(write(chats, 'c', 1, -1), /activity refused/);
  assert.equal(seen.length, 0);
  const store = memoryStore();
  const noisy = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1_000, changed: () => { throw new Error('badge broke'); } });
  await write(noisy, 'n', 5, 2);
  assert.equal(activityOf(store, 'n').unreadCount, 2);
  await write(noisy, 'n', 6, 3);
});

test('MSGR-11.292 R6: a plain path and a percent sign keep their bytes; macOS and Windows registrations are unchanged', () => {
  const plain = linux('/opt/Messenger/messenger'); plain.item.set(true);
  assert.equal(execLine(plain.fs), '"/opt/Messenger/messenger" --msgr-background');
  const pct = linux('/opt/100%/m'); pct.item.set(true);
  assert.equal(execLine(pct.fs), '"/opt/100%%/m" --msgr-background');
  const e = fakeElectron({ platform: 'darwin' });
  createLoginItem({ platform: 'darwin', app: e.app, fs: fakeFs(), env: {}, home: '/h', execPath: '/opt/bad\npath' }).set(true);
  assert.deepEqual(e.log.loginSets, [{ openAtLogin: true, type: 'mainAppService' }], 'the path is not part of a macOS registration');
});
