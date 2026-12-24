// MSGR-16.6-DESKTOP: Settings > Notifications' radiogroup (src/renderer/notification-settings.js and index.html's section) in a vm over a small fake
// DOM, the production script unchanged. Its only authority is notifications.* over window.msgr.invoke: main decides the state, the levels and every
// word shown. Presence and behaviour are proven here; the MEASURED layout is test/notification-settings-layout.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8').catch(() => '');
const [source, indexHtml] = await Promise.all([read('notification-settings.js'), read('index.html')]);

class El {
  constructor(tag, id = '') { Object.assign(this, { tagName: tag.toUpperCase(), id, dataset: {}, children: [], parentNode: null, attrs: new Map(), listeners: new Map(), textContent: '', className: '', type: '', disabled: false, hidden: false, tabIndex: 0 }); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } return this; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (selector === '[data-value]' && n.dataset?.value !== undefined) return n; return null; }
  focus() { this.ownerDocument.activeElement = this; }
}
const labels = 'Name and message\nName only\nNo name or message';
const status = (over = {}) => ({ schemaVersion: 1, level: 'nameAndMessage', levels: 'nameAndMessage name nothing', labels, state: 'ready', note: '', ...over });
function page({ answer = status(), bridge = true } = {}) {
  const document = { hidden: false, activeElement: null, byId: new Map(), body: new El('body') };
  document.body.ownerDocument = document; document.body.dataset.view = 'settings';
  const make = (tag, id, parent = document.body) => { const e = new El(tag, id); e.ownerDocument = document; if (id) document.byId.set(id, e); parent.append(e); return e; };
  document.getElementById = (id) => document.byId.get(id) ?? null;
  document.createElement = (tag) => { const e = new El(tag); e.ownerDocument = document; return e; };
  const section = make('section', 'notifications'); section.dataset.state = 'unavailable';
  const options = make('div', 'notifications-options', section); options.hidden = true;
  const said = make('p', 'notifications-status', section); said.textContent = 'Notifications are not available on this computer yet.';
  const invokes = [], answers = { 'notifications.status': answer, 'notifications.set': { schemaVersion: 1, done: true, state: 'saved' } };
  const win = { msgr: bridge ? { invoke: async (channel, payload) => { invokes.push([channel, JSON.parse(JSON.stringify(payload))]); const a = answers[channel]; if (a instanceof Error) throw a; return typeof a === 'function' ? a(payload) : a; } } : undefined };
  const context = vm.createContext({ document, window: win, Element: El, Number, Array, String, Object, Promise });
  vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const fire = async (node, type, event = {}) => {
    const ev = { isTrusted: true, target: node, preventDefault() { this.prevented = true; }, ...event };
    for (const fn of node.listeners.get(type) ?? []) await fn(ev);
    await flush();
    return ev;
  };
  // The click / key events the page's listener on the group hears, as a browser bubbles them from the radio.
  const click = (radio, event = {}) => fire(options, 'click', { target: radio, ...event });
  return { document, section, options, said, invokes, answers, flush, fire, click, radios: () => options.children,
    sets: () => invokes.filter(([c]) => c === 'notifications.set') };
}

test('MSGR-16.6 AC1 ui: once main says ready the section shows a radiogroup of main\'s three labels, the current level checked, ONE tab stop, main\'s note in the status line', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  assert.equal(p.section.dataset.state, 'ready');
  assert.equal(p.options.hidden, false);
  assert.deepEqual(p.radios().map((b) => [b.getAttribute('role'), b.textContent, b.dataset.value, b.getAttribute('aria-checked'), b.type]),
    [['radio', 'Name and message', 'nameAndMessage', 'false', 'button'], ['radio', 'Name only', 'name', 'true', 'button'], ['radio', 'No name or message', 'nothing', 'false', 'button']]);
  assert.deepEqual(p.radios().map((b) => b.tabIndex), [-1, 0, -1], 'roving tabindex: the checked level is the one tab stop');
  assert.deepEqual(p.radios().map((b) => b.className), ['timer-option', 'timer-option', 'timer-option'], 'the Privacy vocabulary: no new class');
  assert.equal(p.said.textContent, '');
  assert.deepEqual(p.invokes, [['notifications.status', {}]], 'one status read, nothing else');
});

test('MSGR-16.6 AC1 ui: every word is main\'s (a different label from main is shown as given; the script holds none)', async () => {
  const p = page({ answer: status({ labels: 'Alpha\nBeta\nGamma', note: 'Main says so' }) }); await p.flush();
  assert.deepEqual(p.radios().map((b) => b.textContent), ['Alpha', 'Beta', 'Gamma']);
  assert.equal(p.said.textContent, 'Main says so');
  for (const copy of ['Name and message', 'Name only', 'No name or message']) assert.equal(source.includes(copy), false, `the script holds no "${copy}"`);
  assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, ''), /localStorage|sessionStorage|fetch\(|XMLHttpRequest|Notification|innerHTML|eval\(/, 'no storage, network, notification API or HTML sink');
  assert.equal([...source.matchAll(/bridge\.invoke\('([a-z.]+)'/g)].map((m) => m[1]).sort().join(), 'notifications.set,notifications.status', 'its only authority');
});

test('MSGR-16.6 AC1 ui: a TRUSTED click sends exactly ONE notifications.set with that level, then reads the status again; an untrusted click sends nothing', async () => {
  const p = page(); await p.flush();
  await p.click(p.radios()[2], { isTrusted: false });
  assert.deepEqual(p.sets(), [], 'a script-made click is refused');
  p.answers['notifications.status'] = status({ level: 'nothing' });
  await p.click(p.radios()[2]);
  assert.deepEqual(p.sets(), [['notifications.set', { level: 'nothing' }]], 'ONE set');
  assert.deepEqual(p.radios().map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true'], 'what shows is what main now says');
  assert.equal(p.invokes.at(-1)[0], 'notifications.status', 'a status read follows the set');
  await p.click(p.options);
  assert.equal(p.sets().length, 1, 'a click on the group itself chooses nothing');
});

test('MSGR-16.6 AC1 ui: arrow keys and Home / End move a roving tabindex (wrapping) and choose nothing; Space / Enter are the click above', async () => {
  const p = page(); await p.flush();
  const key = (target, k) => p.fire(p.options, 'keydown', { key: k, target });
  const [a, b, c] = p.radios();
  assert.equal((await key(a, 'ArrowDown')).prevented, true);
  assert.deepEqual([p.document.activeElement === b, p.radios().map((x) => x.tabIndex)], [true, [-1, 0, -1]]);
  await key(c, 'ArrowRight'); assert.equal(p.document.activeElement, a, 'wraps forward');
  await key(a, 'ArrowUp'); assert.equal(p.document.activeElement, c, 'wraps back');
  await key(b, 'End'); assert.equal(p.document.activeElement, c); await key(b, 'Home'); assert.equal(p.document.activeElement, a);
  assert.equal((await key(a, 'x')).prevented, undefined, 'another key is left alone');
  assert.deepEqual(p.sets(), [], 'moving never chooses');
});

test('MSGR-16.6 AC1 ui: with no bridge, a refused status, a failed status or main saying unavailable the section says unavailable: no radio, main\'s note when it gave one', async () => {
  const none = page({ bridge: false }); await none.flush();
  assert.deepEqual([none.section.dataset.state, none.radios().length, none.options.hidden, none.said.textContent], ['unavailable', 0, true, 'Notifications are not available on this computer yet.']);
  const failed = page({ answer: new Error('refused') }); await failed.flush();
  assert.deepEqual([failed.section.dataset.state, failed.radios().length, failed.options.hidden, failed.said.textContent], ['unavailable', 0, true, 'Notifications are not available on this computer yet.']);
  const closed = page({ answer: status({ level: 'nothing', state: 'unavailable', note: 'Main\'s own note' }) }); await closed.flush();
  assert.deepEqual([closed.section.dataset.state, closed.radios().length, closed.options.hidden, closed.said.textContent], ['unavailable', 0, true, 'Main\'s own note']);
  assert.equal(page().radios().length, 0, 'control: the same page before main answers shows no radio yet');
});

test('MSGR-16.6 AC1 ui: a set that main refuses is not shown as chosen: the status read after it decides what is checked', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  p.answers['notifications.set'] = { schemaVersion: 1, done: false, state: 'unavailable' };
  await p.click(p.radios()[2]);
  assert.equal(p.sets().length, 1);
  assert.deepEqual(p.radios().map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false'], 'still the level main holds');
  p.answers['notifications.set'] = new Error('refused');
  await p.click(p.radios()[0]);
  assert.deepEqual(p.radios().map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false'], 'a rejected set changes nothing either');
});

test('MSGR-16.6 AC1 ui: a set main answers unavailable, or a set that rejects, reverts the radio AND says the save failed in the status line; the next saved set clears it', async () => {
  const failure = 'Couldn\'t save this choice. It is unchanged.';
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  p.answers['notifications.set'] = { schemaVersion: 1, done: false, state: 'unavailable' };
  await p.click(p.radios()[2]);
  assert.deepEqual(p.radios().map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false'], 'reverted to the stored level');
  assert.equal(p.said.textContent, failure, 'a failed save is said, not silent');
  assert.equal(p.said.textContent !== '', true);
  p.said.textContent = '';
  p.answers['notifications.set'] = new Error('refused');
  await p.click(p.radios()[0]);
  assert.deepEqual([p.radios().map((b) => b.getAttribute('aria-checked')), p.said.textContent], [['false', 'true', 'false'], failure], 'a rejected set says so too');
  p.answers['notifications.set'] = { schemaVersion: 1, done: true, state: 'saved' };
  p.answers['notifications.status'] = status({ level: 'nothing' });
  await p.click(p.radios()[2]);
  assert.deepEqual([p.radios().map((b) => b.getAttribute('aria-checked')), p.said.textContent], [['false', 'false', 'true'], ''], 'control: a saved set shows main\'s note (empty)');
  p.answers['notifications.set'] = { schemaVersion: 1, done: false, state: 'unchanged' };
  await p.click(p.radios()[2]);
  assert.equal(p.said.textContent, '', 'control: unchanged is not a failure');
});

test('MSGR-16.6 AC1 ui: index.html carries the section (data-settings-only, hidden, unavailable until main answers), the radiogroup in the Privacy vocabulary, the script once, and the named design gap', () => {
  const at = indexHtml.indexOf('<section id="notifications"'), end = indexHtml.indexOf('</section>', at), section = indexHtml.slice(at, end);
  assert.match(section, /^<section id="notifications" class="devices settings-section" aria-labelledby="notifications-title" data-state="unavailable" data-settings-only hidden>/);
  assert.match(section, /<div id="notifications-options" class="timer-options privacy-options" role="radiogroup" aria-label="Notification content" hidden><\/div>/);
  assert.match(section, /<p id="notifications-status" class="settings-hint" role="status">Notifications are not available on this computer yet\.<\/p>/);
  assert.equal(indexHtml.split('<script src="./notification-settings.js" defer></script>').length - 1, 1, 'loaded once');
  const comment = indexHtml.slice(indexHtml.lastIndexOf('<!--', at), at);
  assert.match(comment, /^<!-- MSGR-16\.6-DESKTOP /); assert.match(comment, /no Notifications artboard in design\/msgr\/Desktop\.dc\.html \(its only Notifications row is Group details > Mentions only, MSGR-16\.7\)/);
  assert.doesNotMatch(indexHtml, /Notification\.requestPermission|new Notification/, 'the renderer has no notification API');
});
