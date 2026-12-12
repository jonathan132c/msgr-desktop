// MSGR-15.14-DESKTOP: Settings > Calls through the PRODUCTION call-settings.js, run verbatim in a vm over fixtures/settings/dom.mjs and the
// shipped #calls markup, with the production dispatcher and boundary over the production service (fake ports only: fixtures/call-devices).
// Input is real events with isTrusted chosen by the test; every wait is on the effect's own signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../dist/main/security.js';
import { callDevicesBoundary } from '../dist/main/call-devices-boundary.js';
import { callCopy } from '../dist/main/call-devices.js';
import { createDom } from './fixtures/settings/dom.mjs';
import { harness, within } from './fixtures/call-devices/harness.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function calls({ focused = true, shown = true, ...options } = {}) {
  const h = harness(options), handlers = callDevicesBoundary(h.service, () => focused);
  const html = await read('src/renderer/index.html'), dom = createDom();
  const section = dom.parse(html, '<section id="calls"', 'section');
  dom.body.appendChild(section);
  const sent = [];
  const bridge = Object.freeze({ invoke: (channel, payload) => {
    sent.push({ channel, payload: structuredClone(payload) });
    return (async () => structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
  } });
  const pageListeners = {}, addPageListener = dom.document.addEventListener; // the fake routes only 'scroll' to the document
  dom.document.addEventListener = (type, fn) => { (pageListeners[type] ??= []).push(fn); addPageListener(type, fn); };
  const context = vm.createContext({ window: { msgr: bridge }, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout, clearTimeout, Promise });
  if (shown) section.hidden = false;
  vm.runInContext(await read('src/renderer/call-settings.js'), context, { filename: 'call-settings.js' });
  const by = (id) => dom.byId.get(id), status = by('calls-status');
  let statusWrites = 0; // every rewrite of the live region (a screen reader announces each)
  let text = status.textContent;
  Object.defineProperty(status, 'textContent', { configurable: true, get: () => text, set: (v) => { statusWrites++; text = String(v); } });
  const until = (name, ok) => within((async () => { while (!ok()) await new Promise((r) => setImmediate(r)); })(), name);
  const count = (channel) => sent.filter((c) => c.channel === channel).length;
  const kind = (k) => ({ button: by(`calls-${k}-choose`), select: by(`calls-${k}-device`) });
  const options_ = (k) => kind(k).select.children.map((o) => [o.value, o.textContent, o.disabled]);
  return { h, dom, section, sent, by, status, until, count, kind, options: options_, statusWrites: () => statusWrites,
    page: (type) => { for (const fn of pageListeners[type] ?? []) fn({ type, target: dom.document, isTrusted: true }); },
    press: (k, trusted = true) => dom.dispatch(kind(k).button, 'click', { isTrusted: trusted }),
    change: (k, value, trusted = true) => { kind(k).select.value = value; dom.dispatch(kind(k).select, 'change', { isTrusted: trusted }); },
    open: async (k) => { dom.dispatch(kind(k).button, 'click'); await until(`${k} picker shown`, () => !kind(k).select.hidden); } };
}

test('MSGR-15.14 the shipped Calls section has a labelled Choose button and a hidden labelled picker per kind, and one polite live region', async () => {
  const f = await calls({ shown: false });
  for (const k of ['microphone', 'speaker', 'camera']) {
    const { button, select } = f.kind(k);
    assert.equal(button.textContent, `Choose ${k}`); assert.equal(button.getAttribute('type'), 'button');
    assert.equal(button.getAttribute('aria-controls'), select.id); assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(select.hidden, true); assert.ok(select.getAttribute('aria-label'));
  }
  assert.equal(f.status.getAttribute('role'), 'status'); assert.equal(f.status.getAttribute('aria-live'), 'polite');
  assert.equal(f.section.getAttribute('aria-labelledby'), 'calls-title');
  const html = await read('src/renderer/index.html');
  assert.match(html, /<link rel="stylesheet" href="\.\/call-settings\.css">/); assert.match(html, /<script src="\.\/call-settings\.js" defer><\/script>/);
  const css = await read('src/renderer/call-settings.css');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no literal colour: every colour is a tokens.css var()');
  assert.match(css, /--call-target:\s*var\(--size-control\);/, 'the 44 px target is the shared tokens.css control size');
  assert.deepEqual([...css.replace(/:root\s*\{[^}]*\}/, '').matchAll(/(?<![\w-])(\d+)px/g)].filter((m) => m[1] !== '1').map((m) => m[0]), [], 'no raw px outside :root except 1 px hairlines');
});

test('MSGR-15.14 AC1 nothing is listed or asked while Settings > Calls is closed or untouched; a script-made click asks nothing', async () => {
  const closed = await calls({ shown: false });
  for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(closed.sent, [], 'a hidden section asks main nothing at all');
  const f = await calls();
  await f.until('the section reads the status', () => f.count('calls.devices') >= 1);
  f.press('microphone', false);
  for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
  assert.deepEqual([f.count('calls.allow'), f.count('calls.device'), f.h.asks, f.h.listings.length], [0, 0, [], 0]);
  assert.deepEqual(['microphone', 'speaker', 'camera'].map((k) => f.kind(k).select.hidden), [true, true, true]);
  assert.equal(f.section.getAttribute('data-state'), 'unasked');
});

test('MSGR-15.14 AC1 a trusted Choose asks in context, lists the permitted devices and opens the labelled picker with focus', async () => {
  const f = await calls();
  await f.open('microphone');
  assert.deepEqual(f.options('microphone'), [['', 'System default', false], [f.options('microphone')[1][0], 'Desk microphone', false], [f.options('microphone')[2][0], 'Headset microphone', false]]);
  assert.match(f.options('microphone')[1][0], /^[0-9a-f]{32}$/);
  assert.equal(f.kind('microphone').select.value, '', 'nothing is selected the user did not choose');
  assert.equal(f.dom.document.activeElement, f.kind('microphone').select);
  assert.equal(f.kind('microphone').button.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(f.h.asks, ['microphone'], 'only that kind was asked');
  assert.equal(f.kind('speaker').select.hidden, true);
  assert.equal(f.section.getAttribute('data-state'), 'ready');
  assert.ok(!JSON.stringify(f.sent).includes('raw-'), 'no device id ever crossed');
  f.dom.dispatch(f.kind('microphone').select, 'keydown', { key: 'Escape' });
  assert.equal(f.kind('microphone').select.hidden, true); assert.equal(f.dom.document.activeElement, f.kind('microphone').button);
  assert.equal(f.count('calls.choose'), 0, 'opening and closing the picker chose nothing');
});

test('MSGR-15.14 AC1 only a trusted change on the picker sends the user\'s own option; a script-made change and the unavailable row send nothing', async () => {
  const f = await calls();
  await f.open('speaker');
  const [, , second] = f.options('speaker');
  f.change('speaker', second[0], false);
  for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
  assert.equal(f.count('calls.choose'), 0, 'a script-made change persists nothing');
  f.change('speaker', second[0]);
  await f.until('the choice reached main', () => f.h.writes.length === 1);
  assert.deepEqual(f.sent.filter((c) => c.channel === 'calls.choose').map((c) => c.payload), [{ kind: 'speaker', ref: second[0] }]);
  assert.equal(f.h.writes[0].value.speaker.length, 64);
  f.change('speaker', 'unavailable');
  for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
  assert.equal(f.count('calls.choose'), 1, 'the disabled unavailable row is never sent');
});

test('MSGR-15.14 AC2 a denied permission is announced once in the polite live region, keeps focus on the button and lists nothing', async () => {
  const f = await calls();
  f.h.state.os.camera = false;
  const { button, select } = f.kind('camera');
  button.focus();
  f.press('camera');
  await f.until('the denial is announced', () => f.status.textContent === callCopy.denied('camera'));
  assert.equal(f.dom.document.activeElement, button, 'focus stays on the control that was pressed');
  assert.equal(select.hidden, true); assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.section.getAttribute('data-state'), 'denied');
  assert.equal(f.count('calls.device'), 0); assert.equal(f.h.listings.length, 0);
  const writes = f.statusWrites();
  f.press('camera');
  await f.until('asked again', () => f.count('calls.allow') === 2);
  for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
  assert.equal(f.statusWrites(), writes, 'the same text is not announced again');
});

test('MSGR-15.14 AC2 an unplug is announced, shows the chosen device unavailable and the call falls back to OFF; the renderer never picks another device', async () => {
  const f = await calls();
  await f.open('microphone');
  const [, , headset] = f.options('microphone');
  f.change('microphone', headset[0]);
  await f.until('the choice is sealed', () => f.h.writes.length === 1);
  await f.until('the picker shows the choice', () => f.kind('microphone').select.value === headset[0]);
  const before = f.statusWrites(), original = f.h.state.present.microphone;
  f.h.change('microphone', [original[0]]);
  await f.until('the unplug is announced', () => f.status.textContent === callCopy.gone('microphone'));
  await f.until('the picker shows it unavailable', () => f.options('microphone').some((o) => o[2] === true));
  assert.equal(f.statusWrites(), before + 1, 'announced once');
  assert.deepEqual(f.options('microphone').map((o) => o[1]), ['System default', 'Desk microphone', 'Microphone unavailable']);
  assert.equal(f.kind('microphone').select.value, 'unavailable', 'the gone device is shown, the remaining one is NOT selected');
  assert.equal(f.count('calls.choose'), 1, 'only the user\'s own choice was ever sent');
  const call = await f.h.service.forCall({ ready() {}, failed() {} });
  assert.equal(f.h.acquisitions.at(-1).selection.microphone, null, 'a call would open no microphone');
  call.dispose();
  f.h.change('microphone', original);
  await f.until('the replug clears the notice', () => f.status.textContent === '');
  await f.until('the choice is back', () => f.kind('microphone').select.value === headset[0]);
});

test('MSGR-15.14 lock, hide or unlink closes every open picker and says nothing; nothing is asked while the section or the page is hidden', async () => {
  const f = await calls();
  await f.open('camera');
  f.h.state.allowed = false; f.h.service.protect();
  await f.until('the picker closed', () => f.kind('camera').select.hidden);
  assert.equal(f.dom.document.activeElement, f.kind('camera').button, 'focus returns to the Choose button, never to <body>');
  assert.deepEqual([f.section.getAttribute('data-state'), f.status.textContent, f.kind('camera').button.getAttribute('aria-expanded')], ['protected', '', 'false']);
  const polls = f.count('calls.devices');
  f.section.hidden = true; // Settings is not the view
  f.h.state.allowed = true; f.h.service.revalidate(); // moves the revision: the one poll in flight returns, no new one is asked
  await f.until('the in-flight poll returned', () => f.count('calls.devices') === polls);
  for (let turn = 0; turn < 5; turn++) await new Promise((r) => setImmediate(r));
  assert.equal(f.count('calls.devices'), polls, 'a hidden section asks nothing');
  f.dom.document.hidden = true; f.section.hidden = false;
  for (let turn = 0; turn < 5; turn++) await new Promise((r) => setImmediate(r));
  assert.equal(f.count('calls.devices'), polls, 'a hidden page asks nothing');
  f.dom.document.hidden = false; f.section.hidden = true; f.section.hidden = false;
  await f.until('showing the section resumes the poll', () => f.count('calls.devices') > polls);
});

test('MSGR-15.14 review: a page hide that closes the open picker returns focus to its Choose button', async () => {
  const f = await calls();
  await f.open('microphone');
  assert.equal(f.dom.document.activeElement, f.kind('microphone').select);
  f.dom.document.hidden = true;
  f.page('visibilitychange');
  assert.equal(f.kind('microphone').select.hidden, true);
  assert.equal(f.dom.document.activeElement, f.kind('microphone').button, 'focus is on the Choose button, never <body>');
});
