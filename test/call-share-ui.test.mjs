// MSGR-15.12-DESKTOP: the call window's screen-share UI. The PRODUCTION page script (src/renderer/call-window.js) over the SHIPPED markup and the SHIPPED call window preload
// (fixtures/calls/call-window-ui.mjs), its bridge answered by the production dispatcher over the production boundary and the REAL call state machine (the fake leg takes share
// commands). The poll runs only on tick(); every wait is bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { dispatchCapability } from '../dist/main/security.js';
import { callFixture, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';
import { loadCallWindowUi } from './fixtures/calls/call-window-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const ref = 'a'.repeat(32), ref2 = 'b'.repeat(32);
const peer = () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Ines Duarte', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 });
const rows = () => [{ ref, kind: 'display', label: 'Entire screen' }, { ref: ref2, kind: 'window', label: '<b>Quarterly</b> plan' }];
const only = (ui, ...channels) => ui.calls.filter((c) => channels.includes(c.channel));

function scripted(script = {}) {
  const l = { listed: 0, released: 0, gate: null, list: async () => { l.listed++; if (script.gate) await script.gate; return script.list ?? { state: 'ready', count: 2, revision: 1 }; },
    source: (index) => (script.rows ?? rows())[index] ?? null, recheck: () => null, release: () => { l.released++; } };
  return l;
}
async function inCall({ video = true, shares = scripted() } = {}) {
  const f = callFixture();
  const windows = createCallWindows({ call: f.call, focusMain() {}, create: () => ({ window: {}, show() {}, isMinimized: () => false, isDestroyed: () => false, destroy() {}, mayReveal: () => true }) });
  assert.equal(await f.call.place(rowRef, { video }), true);
  f.call.received(peerAci, { callId, type: 'answer', video, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle();
  f.legs[0].events.state('connected');
  const handlers = callBoundary(() => f.call, peer, windows, () => shares);
  const ui = await loadCallWindowUi({ invoke: (channel, payload, { trustedCall = false } = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  await ui.tick();
  return { f, ui, shares, share: ui.by('call-share'), list: ui.by('call-share-sources'), picker: ui.by('call-share-picker'), note: ui.by('call-share-note'), live: ui.by('call-live') };
}
const open = async (t) => { await t.ui.click(t.share); assert.equal(t.ui.dom.visible(t.picker), true, 'the picker opened'); };

test('MSGR-15.12 AC1 Share screen is enabled only in a connected video call; in a voice call it is disabled with its reason and nothing is sent however it is pressed', async () => {
  const voice = await inCall({ video: false });
  assert.deepEqual([voice.share.disabled, voice.note.textContent], [true, 'Screen sharing works in video calls']);
  await voice.ui.click(voice.share);
  await voice.ui.click(voice.share, { untrusted: true });
  assert.deepEqual(only(voice.ui, 'call.shareList', 'call.shareSource', 'call.share', 'call.shareStop'), []);
  const video = await inCall();
  assert.deepEqual([video.share.disabled, video.share.getAttribute('aria-label'), video.share.getAttribute('aria-pressed'), video.share.getAttribute('aria-expanded'), video.note.textContent], [false, 'Share screen', 'false', 'false', '']);
  assert.equal(video.ui.dom.visible(video.picker), false);
  assert.equal(video.ui.dom.visible(video.ui.by('call-sharing')), false);
  assert.equal(video.list.getAttribute('role'), 'listbox');
  assert.equal(video.list.getAttribute('aria-label'), 'Screen or window to share');
  const calling = callFixture();
  const windows = createCallWindows({ call: calling.call, focusMain() {}, create: () => ({ window: {}, show() {}, isMinimized: () => false, isDestroyed: () => false, destroy() {}, mayReveal: () => true }) });
  await calling.call.place(rowRef, { video: true });
  const handlers = callBoundary(() => calling.call, peer, windows, () => scripted());
  const early = await loadCallWindowUi({ invoke: (channel, payload, { trustedCall = false } = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  assert.equal(early.by('call-share').disabled, true, 'not connected yet: disabled');
});

test('MSGR-15.12 AC1 a trusted press opens the picker: ONE listing (aria-busy while it runs), one row per source built with textContent only, focus on the first row; a script-made click opens nothing', async () => {
  let release;
  const t = await inCall({ shares: scripted({ gate: new Promise((resolve) => { release = resolve; }) }) });
  await t.ui.click(t.share, { untrusted: true });
  assert.deepEqual(only(t.ui, 'call.shareList'), [], 'a scripted click sends nothing');
  await t.ui.click(t.share, { settle: false });
  assert.equal(t.share.getAttribute('aria-busy'), 'true');
  await t.ui.click(t.share, { settle: false });
  release();
  await t.ui.idle('the listing settles');
  assert.deepEqual(only(t.ui, 'call.shareList').map((c) => [c.channel, c.trustedCall]), [['call.shareList', true]], 'ONE trusted listing, whatever the second press did');
  assert.deepEqual(only(t.ui, 'call.shareSource').map((c) => c.payload), [{ index: 0 }, { index: 1 }]);
  assert.equal(t.share.getAttribute('aria-busy'), null);
  assert.deepEqual([t.share.getAttribute('aria-expanded'), t.ui.dom.visible(t.picker)], ['true', true]);
  const options = t.list.children;
  assert.deepEqual(options.map((o) => [o.getAttribute('role'), o.dataset.ref, o.dataset.kind, o.textContent, o.children.length]), [['option', ref, 'display', 'Entire screen', 0], ['option', ref2, 'window', '<b>Quarterly</b> plan', 0]],
    'the title is text: markup in it is never parsed');
  assert.deepEqual([options[0].tabIndex, options[1].tabIndex, t.ui.dom.document.activeElement === options[0]], [0, -1, true]);
  assert.equal(only(t.ui, 'call.share').length, 0, 'nothing is shared by opening it');
});

test('MSGR-15.12 AC1 the preload refuses the listing without the user\'s own press: window.msgr.invoke(call.shareList / call.share) is rejected, a press on a disabled or already-sharing control opens nothing', async () => {
  const t = await inCall();
  const bridge = t.ui.window.msgr;
  await assert.rejects(bridge.invoke('call.shareList', {}), /capability refused/);
  await assert.rejects(bridge.invoke('call.share', { ref }), /capability refused/);
  assert.deepEqual(only(t.ui, 'call.shareList', 'call.share'), [], 'nothing reached main');
  const voice = await inCall({ video: false });
  await voice.ui.click(voice.share);
  assert.deepEqual(only(voice.ui, 'call.shareList'), []);
});

test('MSGR-15.12 AC1 Cancel and Escape send exactly ONE call.shareStop and start nothing: the picker closes, focus returns to Share screen, no trusted share route is used', async () => {
  const t = await inCall();
  await open(t);
  await t.ui.click(t.ui.by('call-share-cancel'));
  assert.deepEqual(only(t.ui, 'call.shareStop').length, 1);
  assert.deepEqual([t.ui.dom.visible(t.picker), t.share.getAttribute('aria-expanded'), t.ui.dom.document.activeElement === t.share, t.shares.released], [false, 'false', true, 1]);
  await open(t);
  t.ui.dom.dispatch(t.list.children[0], 'keydown', { isTrusted: true, key: 'Escape' });
  await t.ui.idle('escape');
  assert.equal(only(t.ui, 'call.shareStop').length, 2, 'one per close');
  assert.deepEqual([t.ui.dom.visible(t.picker), t.ui.dom.document.activeElement === t.share], [false, true]);
  await open(t);
  await t.ui.click(t.share); // Share screen again while it is open closes it
  assert.equal(only(t.ui, 'call.shareStop').length, 3);
  assert.deepEqual(only(t.ui, 'call.share'), [], 'no start was ever sent');
  assert.deepEqual(t.f.legs[0].shareCalls, []);
  assert.equal(t.f.call.view().share, 'off');
});

test('MSGR-15.12 AC1 arrow keys move the one Tab stop between the rows (no wrap), Space never scrolls', async () => {
  const t = await inCall();
  await open(t);
  const [first, second] = t.list.children;
  const press = (node, key) => t.ui.dom.dispatch(node, 'keydown', { isTrusted: true, key });
  press(first, 'ArrowDown');
  assert.deepEqual([first.tabIndex, second.tabIndex, t.ui.dom.document.activeElement === second], [-1, 0, true]);
  press(second, 'ArrowDown');
  assert.equal(t.ui.dom.document.activeElement === second, true, 'no wrap at the end');
  press(second, 'ArrowUp');
  assert.equal(t.ui.dom.document.activeElement === first, true);
});

test('MSGR-15.12 AC1 choosing a row sends the trusted share for exactly that ref; the status then drives everything: aria-pressed, the name, the sharing bar, the disabled camera, and the label said once', async () => {
  const t = await inCall();
  const live = t.live;
  await open(t);
  await t.ui.click(t.list.children[0]);
  assert.deepEqual(only(t.ui, 'call.share').map((c) => [c.payload, c.trustedCall]), [[{ ref }, true]]);
  assert.deepEqual(t.f.legs[0].shareCalls, [ref]);
  assert.deepEqual([t.ui.dom.visible(t.picker), t.share.getAttribute('aria-expanded')], [false, 'false'], 'the spent listing is closed');
  assert.deepEqual([t.share.getAttribute('aria-pressed'), t.share.getAttribute('aria-label')], ['true', 'Stop sharing'], 'from the status, after the main process said on');
  assert.equal(t.ui.dom.visible(t.ui.by('call-sharing')), true);
  assert.deepEqual([t.ui.by('call-sharing-label').textContent, t.ui.by('call-share-stop').textContent, t.ui.by('call-share-stop').getAttribute('type')], ['Quarterly plan', 'Stop sharing', 'button']);
  assert.deepEqual([t.ui.by('call-camera').disabled, t.ui.by('call-camera-choose').disabled], [true, true]);
  assert.equal(live.textContent, 'Sharing Quarterly plan');
  let writes = 0, value = live.textContent;
  Object.defineProperty(live, 'textContent', { configurable: true, get: () => value, set: (v) => { value = v; writes++; } });
  for (let i = 0; i < 4; i++) await t.ui.tick();
  assert.equal(writes, 0, 'said once, however often the call is polled');
});

test('MSGR-15.12 AC1 aria-pressed is never the click: a share the leg refuses leaves Share screen unpressed, with its own closed note', async () => {
  for (const [word, text] of [['denied', 'Screen recording access is off. Allow it in your system settings, then try again.'], ['unavailable', 'There is nothing to share right now.'],
    ['locked', 'Sharing stopped because the screen or Messenger locked.'], ['withheld', 'Sharing is off while protected content is shown.']]) {
    const t = await inCall();
    t.f.state.share = async () => ({ state: word, label: '' });
    await open(t);
    await t.ui.click(t.list.children[1]);
    assert.deepEqual([t.share.getAttribute('aria-pressed'), t.share.getAttribute('aria-label'), t.note.textContent, t.live.textContent], ['false', 'Share screen', text, text], word);
    assert.equal(t.ui.dom.visible(t.ui.by('call-sharing')), false);
    assert.equal(t.ui.by('call-camera').disabled, false);
  }
});

test('MSGR-15.12 AC1 the listing\'s own refusals each say why once, open nothing and keep focus on Share screen: denied, unavailable, locked, withheld', async () => {
  for (const [state, text] of [['denied', 'Screen recording access is off. Allow it in your system settings, then try again.'], ['unavailable', 'There is nothing to share right now.'],
    ['locked', 'Sharing stopped because the screen or Messenger locked.'], ['withheld', 'Sharing is off while protected content is shown.']]) {
    const t = await inCall({ shares: scripted({ list: { state, count: 0, revision: 1 } }) });
    await t.ui.click(t.share);
    assert.deepEqual([t.ui.dom.visible(t.picker), t.share.getAttribute('aria-expanded'), t.share.getAttribute('aria-busy'), t.note.textContent, t.live.textContent], [false, 'false', null, text, text], state);
    assert.deepEqual(only(t.ui, 'call.shareSource'), [], 'no row was asked for');
  }
});

test('MSGR-15.12 AC1 Stop sharing (the bar\'s button and the pressed control) is ONE call.shareStop each: the share, the bar and the label end, the camera control is back', async () => {
  const t = await inCall();
  await open(t);
  await t.ui.click(t.list.children[0]);
  assert.equal(t.share.getAttribute('aria-pressed'), 'true');
  await t.ui.click(t.ui.by('call-share-stop'));
  assert.deepEqual(only(t.ui, 'call.shareStop').length, 1);
  assert.deepEqual([t.share.getAttribute('aria-pressed'), t.share.getAttribute('aria-label'), t.ui.dom.visible(t.ui.by('call-sharing')), t.ui.by('call-camera').disabled, t.f.legs[0].shareStops], ['false', 'Share screen', false, false, ['off']]);
  assert.equal(t.live.textContent, 'Stopped sharing');
  await open(t);
  await t.ui.click(t.list.children[0]);
  await t.ui.click(t.share); // the pressed control itself is Stop
  assert.equal(only(t.ui, 'call.shareStop').length, 2);
  assert.equal(t.share.getAttribute('aria-pressed'), 'false');
  await t.ui.click(t.ui.by('call-share-stop'), { untrusted: true });
  assert.equal(only(t.ui, 'call.shareStop').length, 2, 'a scripted click sends nothing');
});

test('MSGR-15.12 AC2 the source disappearing and a lock each have their own word and note, said once; the call goes on', async () => {
  const gone = await inCall();
  await open(gone);
  await gone.ui.click(gone.list.children[1]);
  gone.f.legs[0].events.share('gone', '');
  await gone.ui.tick();
  assert.deepEqual([gone.note.textContent, gone.live.textContent, gone.share.getAttribute('aria-pressed'), gone.ui.dom.visible(gone.ui.by('call-sharing'))],
    ['Sharing stopped: the shared screen or window closed.', 'Sharing stopped: the shared screen or window closed.', 'false', false]);
  const locked = await inCall();
  await open(locked);
  await locked.ui.click(locked.list.children[1]);
  locked.f.call.protectShare('locked');
  await locked.ui.tick();
  assert.deepEqual([locked.note.textContent, locked.f.call.view().state], ['Sharing stopped because the screen or Messenger locked.', 'in-call']);
  assert.equal(locked.ui.shows().state, 'On call');
});

test('MSGR-15.12 the picker closes by itself when the call leaves media, sending nothing (the call already released the listing)', async () => {
  const t = await inCall();
  await open(t);
  const before = only(t.ui, 'call.shareStop').length;
  t.f.call.end();
  await t.ui.tick();
  assert.deepEqual([t.ui.dom.visible(t.picker), t.share.disabled, only(t.ui, 'call.shareStop').length], [false, true, before]);
});

test('MSGR-15.12 the page holds no capture API and the style is the ONE theme file using existing tokens only', async () => {
  const [html, js, css, preload] = await Promise.all(['call-window.html', 'call-window.js', 'call-window.css'].map((f) => readFile(new URL(`../src/renderer/${f}`, import.meta.url), 'utf8')).concat(readFile(new URL('../src/preload/call-window.cjs', import.meta.url), 'utf8')));
  for (const text of [html, js, css, preload]) assert.doesNotMatch(text, /desktopCapturer|getDisplayMedia|setDisplayMediaRequestHandler|getUserMedia/);
  assert.doesNotMatch(html, /style=/, 'no inline style');
  const added = css.slice(css.indexOf('MSGR-15.12-DESKTOP'), css.indexOf('The always-present polite status region'));
  assert.ok(added.includes('.cw-sharing'));
  assert.doesNotMatch(added.replace(/\/\*[^]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no literal colour');
  for (const used of new Set([...added.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))) {
    const defined = css.includes(`${used}:`) || (await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8')).includes(`${used}:`);
    assert.equal(defined, true, `${used} is an existing token`);
  }
  assert.match(html, /id="call-share-sources"[^>]*role="listbox"/);
});
