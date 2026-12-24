// MSGR-16.8-DESKTOP: Settings > Notifications' "When the window is closed" switches (src/renderer/background.js and index.html's #background-card) in a
// vm over a small fake DOM, the production script unchanged. Its only authority is background.* over window.msgr.invoke: main decides the state and
// every label. ELEMENT PRESENCE and behaviour are proven here; the MEASURED layout is test/background-layout.test.mjs (real Electron: attended on a
// host with the runtime, see docs/manual-tests.md MSGR-16.8).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8').catch(() => '');
const [source, indexHtml] = await Promise.all([read('background.js'), read('index.html')]);

class El {
  constructor(tag, id = '') { Object.assign(this, { tagName: tag.toUpperCase(), id, dataset: {}, attrs: new Map(), listeners: new Map(), textContent: '', disabled: false }); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
}
const status = (over = {}) => ({ schemaVersion: 1, enabled: false, openAtLogin: false, loginSupported: true, label: 'Keep Messenger in the tray when closed', loginLabel: 'Open Messenger when you sign in to this computer',
  hint: 'Messages and calls keep arriving while the window is closed. Quit Messenger from its menu to stop.', state: 'ready', note: '', ...over });
function page({ answer = status(), bridge = true } = {}) {
  const document = { hidden: false, byId: new Map(), body: new El('body') };
  document.body.dataset.view = 'settings';
  const make = (tag, id) => { const e = new El(tag, id); document.byId.set(id, e); return e; };
  document.getElementById = (id) => document.byId.get(id) ?? null;
  const card = make('div', 'background-card'); card.dataset.state = 'unavailable';
  const note = make('p', 'background-note'); note.textContent = 'Background settings are not available on this computer yet.';
  const [sw, login] = [make('button', 'background-switch'), make('button', 'background-login')];
  for (const b of [sw, login]) { b.disabled = true; b.setAttribute('aria-checked', 'false'); }
  const label = make('span', 'background-label'), hint = make('span', 'background-hint'), loginLabel = make('span', 'background-login-label');
  const invokes = [], answers = { 'background.status': answer, 'background.set': { schemaVersion: 1, done: true, state: 'saved' } };
  const win = { msgr: bridge ? { invoke: async (channel, payload) => { invokes.push([channel, JSON.parse(JSON.stringify(payload))]); const a = answers[channel]; if (a instanceof Error) throw a; return typeof a === 'function' ? a(payload) : a; } } : undefined };
  vm.runInContext(source, vm.createContext({ document, window: win, Number, Array, String, Object, Promise }));
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const click = async (node, event = {}) => { for (const fn of node.listeners.get('click') ?? []) await fn({ isTrusted: true, target: node, ...event }); await flush(); };
  return { card, note, sw, login, label, hint, loginLabel, invokes, answers, flush, click, sets: () => invokes.filter(([c]) => c === 'background.set') };
}
const checked = (p) => [p.sw.getAttribute('aria-checked'), p.login.getAttribute('aria-checked')];

test('MSGR-16.8 AC1 ui: once main says ready the card shows two role=switch rows with main\'s labels, aria-checked from main\'s answer, and nothing else', async () => {
  const p = page({ answer: status({ enabled: true }) }); await p.flush();
  assert.equal(p.card.dataset.state, 'ready');
  assert.deepEqual(checked(p), ['true', 'false']);
  assert.deepEqual([p.sw.disabled, p.login.disabled], [false, false]);
  assert.deepEqual([p.label.textContent, p.loginLabel.textContent, p.hint.textContent], ['Keep Messenger in the tray when closed', 'Open Messenger when you sign in to this computer',
    'Messages and calls keep arriving while the window is closed. Quit Messenger from its menu to stop.']);
  assert.equal(p.note.textContent, '');
  assert.deepEqual(p.invokes, [['background.status', {}]], 'one status read, nothing else');
});

test('MSGR-16.8 AC1 ui: every word is main\'s (other labels are shown as given); the script holds no label, no storage, network, notification or tray API, and its only authority is background.*', async () => {
  const p = page({ answer: status({ label: 'Alpha', loginLabel: 'Beta', hint: 'Gamma', note: 'Main says so' }) }); await p.flush();
  assert.deepEqual([p.label.textContent, p.loginLabel.textContent, p.hint.textContent, p.note.textContent], ['Alpha', 'Beta', 'Gamma', 'Main says so']);
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  for (const copy of ['Keep Messenger', 'Open Messenger', 'menu bar', 'in the tray']) assert.equal(code.includes(copy), false, `the script holds no "${copy}"`);
  assert.doesNotMatch(code, /localStorage|sessionStorage|fetch\(|XMLHttpRequest|Notification|Tray|badge|innerHTML|eval\(/, 'no storage, network, notification, tray, badge or HTML sink');
  assert.equal([...new Set([...source.matchAll(/bridge\.invoke\('([a-z.]+)'/g)].map((m) => m[1]))].sort().join(), 'background.set,background.status', 'its only authority');
});

test('MSGR-16.8 AC1 ui: a TRUSTED click sends exactly ONE background.set carrying BOTH booleans (the clicked one flipped), then re-reads; an untrusted click sends nothing', async () => {
  const p = page({ answer: status({ enabled: true, openAtLogin: false }) }); await p.flush();
  await p.click(p.sw, { isTrusted: false });
  assert.deepEqual(p.sets(), [], 'a script-made click is refused');
  p.answers['background.status'] = status({ enabled: false, openAtLogin: false });
  await p.click(p.sw);
  assert.deepEqual(p.sets(), [['background.set', { enabled: false, openAtLogin: false }]], 'ONE set; the login value is what main last said');
  assert.deepEqual(checked(p), ['false', 'false'], 'what shows is what main now says');
  assert.equal(p.invokes.at(-1)[0], 'background.status', 'a status read follows the set');
  p.answers['background.status'] = status({ enabled: false, openAtLogin: true });
  await p.click(p.login);
  assert.deepEqual(p.sets().at(-1), ['background.set', { enabled: false, openAtLogin: true }]);
  assert.deepEqual(checked(p), ['false', 'true']);
});

test('MSGR-16.8 AC1 ui: each change is SAID in the status line: saved, and a set that is not kept (unavailable, rejected) or that the OS refused; an unchanged one says nothing', async () => {
  const p = page(); await p.flush();
  await p.click(p.sw);
  assert.equal(p.note.textContent, 'Saved.');
  p.answers['background.set'] = { schemaVersion: 1, done: false, state: 'unavailable' };
  await p.click(p.sw); assert.equal(p.note.textContent, 'Couldn\'t save this choice. It is unchanged.');
  p.answers['background.set'] = new Error('refused');
  await p.click(p.sw); assert.equal(p.note.textContent, 'Couldn\'t save this choice. It is unchanged.', 'a rejected set says so too');
  p.answers['background.set'] = { schemaVersion: 1, done: false, state: 'refused' };
  p.answers['background.status'] = status({ enabled: true, openAtLogin: false });
  await p.click(p.login);
  assert.equal(p.note.textContent, 'This computer didn\'t allow it. It is unchanged.');
  assert.deepEqual(checked(p), ['true', 'false'], 'the refused login item shows reverted: what main kept');
  p.answers['background.set'] = { schemaVersion: 1, done: true, state: 'unchanged' };
  await p.click(p.sw); assert.equal(p.note.textContent, '', 'unchanged is not a failure');
});

test('MSGR-16.8 AC1 ui: with no bridge, a refused or failed status, or main saying unavailable the card says unavailable: both switches disabled and OFF, main\'s note when it gave one', async () => {
  const none = page({ bridge: false }); await none.flush();
  assert.deepEqual([none.card.dataset.state, none.sw.disabled, none.login.disabled, none.note.textContent], ['unavailable', true, true, 'Background settings are not available on this computer yet.']);
  const failed = page({ answer: new Error('refused') }); await failed.flush();
  assert.deepEqual([failed.card.dataset.state, failed.sw.disabled, failed.login.disabled, checked(failed)], ['unavailable', true, true, ['false', 'false']]);
  const closed = page({ answer: status({ state: 'unavailable', note: 'Main\'s own note' }) }); await closed.flush();
  assert.deepEqual([closed.card.dataset.state, closed.sw.disabled, closed.note.textContent], ['unavailable', true, 'Main\'s own note']);
  await closed.click(closed.sw); assert.deepEqual(closed.sets(), [], 'a disabled switch sends nothing, even on a trusted click');
});

test('MSGR-16.8 AC2 ui: where the platform has no login item (loginSupported false) the login switch is disabled while the tray switch works', async () => {
  const p = page({ answer: status({ loginSupported: false }) }); await p.flush();
  assert.deepEqual([p.sw.disabled, p.login.disabled], [false, true]);
  await p.click(p.login); assert.deepEqual(p.sets(), []);
});

test('MSGR-16.8 AC1 ui: index.html carries the card inside #notifications (two role=switch privacy-switch rows, disabled until main answers), the script once after notification-settings.js, and the named design gap', () => {
  const at = indexHtml.indexOf('<section id="notifications"'), end = indexHtml.indexOf('</section>', at), section = indexHtml.slice(at, end);
  const card = section.slice(section.indexOf('<div id="background-card"'));
  assert.match(card, /^<div id="background-card" class="privacy-card" role="group" aria-labelledby="background-heading" data-state="unavailable">/);
  assert.equal([...card.matchAll(/<button id="(background-switch|background-login)" class="privacy-switch" type="button" role="switch" aria-checked="false"/g)].map((m) => m[1]).join(), 'background-switch,background-login');
  assert.equal([...card.matchAll(/<button [^>]* disabled>/g)].length, 2, 'both switches start disabled');
  assert.match(card, /<p id="background-note" class="privacy-hint" role="status">Background settings are not available on this computer yet\.<\/p>/);
  assert.equal(indexHtml.split('<script src="./background.js" defer></script>').length - 1, 1, 'loaded once');
  assert.ok(indexHtml.indexOf('<script src="./notification-settings.js" defer></script><script src="./background.js" defer></script>') > 0, 'right after notification-settings.js');
  const comment = section.slice(section.lastIndexOf('<!--'), section.indexOf('<div id="background-card"'));
  assert.match(comment, /^<!-- MSGR-16\.8-DESKTOP /); assert.match(comment, /no tray, menu bar, dock badge or login-item artboard/);
  assert.doesNotMatch(card, /\sstyle=|\son[a-z]+=/i, 'no inline style or handler: no new visual value');
});
