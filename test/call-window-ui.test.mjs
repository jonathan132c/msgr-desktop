// MSGR-15.11-DESKTOP: the PRODUCTION call window script (src/renderer/call-window.js) driven over the SHIPPED markup and the SHIPPED call window
// preload (fixtures/calls/call-window-ui.mjs), its bridge answered by the production dispatcher over the production boundary, the REAL call state
// machine (fixtures/calls/state.mjs) and the real window controller (fake windows). The poll runs only on tick(); every wait is bounded and named.
// AC tests fail on the base (no call-window.html / call-window.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { dispatchCapability } from '../dist/main/security.js';
import { callFixture, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';
import { loadCallWindowUi } from './fixtures/calls/call-window-ui.mjs';

const entry = 'file:///app/dist/renderer/index.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const peer = () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Ines Duarte', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 });
const hangups = (f) => f.sent.filter((s) => s.doc.type === 'hangup');
const polls = (ui) => ui.calls.filter((c) => c.channel !== 'call.status' && c.channel !== 'call.peer');

/** The real call, placed and connected (the peer's answer, then the host's `connected`), with a window controller over fake windows. */
async function inCall({ video = false } = {}) {
  const f = callFixture(), made = [], mains = { focused: 0 };
  const windows = createCallWindows({ call: f.call, focusMain: () => { mains.focused++; },
    create: (onClosed) => { const w = { destroyed: false }; made.push(w); return { window: w, show() {}, isMinimized: () => false, isDestroyed: () => w.destroyed,
      destroy() { if (!w.destroyed) { w.destroyed = true; onClosed(); } }, mayReveal: () => true }; } });
  assert.equal(await f.call.place(rowRef, { video }), true);
  f.call.received(peerAci, { callId, type: 'answer', video, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle();
  f.legs[0].events.state('connected');
  assert.equal(f.call.view().state, 'in-call');
  const handlers = { ...callBoundary(() => f.call, peer, windows) };
  const invoke = (channel, payload, { trustedCall = false } = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall });
  const ui = await loadCallWindowUi({ invoke });
  return { f, made, mains, windows, ui };
}

test('MSGR-15.11 AC2 every control has an accessible name and the state lines are said in one live region: Mute microphone (aria-pressed), Leave, Back to chat, disabled Share screen and Raise hand with their reasons', async () => {
  const { ui } = await inCall();
  const s = ui.shows();
  assert.deepEqual([s.peer, s.state, s.live], ['Ines Duarte', 'On call', 'On call']);
  assert.deepEqual(s.mute, { name: 'Mute microphone', pressed: 'false', disabled: false });
  assert.deepEqual([s.leave, s.leaveText], ['Leave call', ''], 'MSGR-11.285 nit 4: icon-only, named Leave call');
  assert.equal(ui.by('call-back').getAttribute('aria-label'), 'Back to chat');
  assert.equal(s.camera, null, 'a voice call has no camera control');
  assert.equal(s.area, false);
  // Raise hand: disabled, named, with its reason as the tooltip. MSGR-15.12-DESKTOP: Share screen is enabled only in a VIDEO call, so in this VOICE call it is
  // disabled and says why in #call-share-note (the video-call forms are test/call-share-ui.test.mjs).
  const hand = ui.by('call-hand');
  assert.equal(hand.disabled, true, 'call-hand is disabled');
  assert.ok(hand.getAttribute('aria-label'), 'call-hand has an accessible name');
  assert.equal(ui.by(hand.getAttribute('aria-describedby')).textContent.length > 10, true, 'call-hand says why');
  assert.equal(hand.getAttribute('title'), ui.by(hand.getAttribute('aria-describedby')).textContent, 'call-hand\'s tooltip is the same reason');
  const share = ui.by('call-share');
  assert.equal(share.disabled, true, 'a voice call cannot share');
  assert.equal(ui.by(share.getAttribute('aria-describedby')).textContent, 'Screen sharing works in video calls', 'Share screen says why');
  assert.deepEqual([share.getAttribute('aria-label'), hand.getAttribute('aria-label')], ['Share screen', 'Raise hand']);
  assert.equal(ui.by('call-live').getAttribute('role'), 'status');
  assert.equal(ui.by('call-live').getAttribute('aria-live'), 'polite');
  assert.equal(ui.by('call-cameras').getAttribute('role'), 'listbox');
  assert.equal(ui.by('call-camera-choose').getAttribute('aria-haspopup'), 'listbox');
  assert.equal(ui.by('call-camera-choose').getAttribute('aria-expanded'), 'false');
});

test('MSGR-15.11 AC2 Mute microphone operates on the active call: ONE call.mute per activation, aria-pressed from the status (never the click), the name fixed, one revision move', async () => {
  const { f, ui } = await inCall();
  const before = f.call.view().revision;
  await ui.click(ui.by('call-mute'));
  assert.deepEqual(polls(ui), [{ channel: 'call.mute', payload: { on: true }, trustedCall: false }]);
  assert.equal(f.legs[0].muted, true, 'the media leg was muted');
  assert.equal(f.call.view().revision, before + 1, 'the one main-process view moved once');
  assert.deepEqual(ui.shows().mute, { name: 'Mute microphone', pressed: 'true', disabled: false });
  await ui.click(ui.by('call-mute'));
  assert.deepEqual(polls(ui).map((c) => c.payload), [{ on: true }, { on: false }]);
  assert.equal(ui.shows().mute.pressed, 'false');
  await ui.click(ui.by('call-mute'), { untrusted: true });
  assert.equal(polls(ui).length, 2, 'a scripted click sends nothing');
  // Not optimistic: when the leg refuses, the control keeps saying what is true.
  f.legs[0].mute = async () => { throw new Error('host refused'); };
  await ui.click(ui.by('call-mute'));
  assert.equal(ui.shows().mute.pressed, 'false');
  assert.equal(f.call.view().muted, false);
});

test('MSGR-15.11 AC2 Mute is disabled until the media connects: nothing to operate on while calling', async () => {
  const f = callFixture(), windows = createCallWindows({ call: f.call, focusMain: () => undefined,
    create: () => ({ window: {}, show() {}, isMinimized: () => false, isDestroyed: () => false, destroy() {}, mayReveal: () => true }) });
  await f.call.place(rowRef);
  const handlers = callBoundary(() => f.call, peer, windows);
  const ui = await loadCallWindowUi({ invoke: (channel, payload, { trustedCall = false } = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  assert.deepEqual([ui.shows().state, ui.shows().mute.disabled, ui.shows().bodyState], ['Calling…', true, 'calling']);
});

test('MSGR-15.11 AC1 Leave ends the call with ONE call.end per activation and exactly one sealed hangup; the ended window says Close and Close dismisses it', async () => {
  const { f, made, ui } = await inCall();
  await ui.click(ui.by('call-leave'));
  assert.deepEqual(polls(ui), [{ channel: 'call.end', payload: {}, trustedCall: false }]);
  assert.deepEqual(hangups(f).map((s) => s.doc), [{ callId, video: false, type: 'hangup' }]);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'hangup']);
  assert.equal(made[0].destroyed, false, 'the ended window stays until Close');
  assert.deepEqual([ui.shows().leave, ui.shows().state, ui.shows().bodyState, ui.shows().mute.disabled], ['Close', 'Call ended', 'ended', true]);
  await ui.click(ui.by('call-leave'));
  assert.deepEqual(polls(ui).map((c) => c.channel), ['call.end', 'call.end']);
  assert.equal(hangups(f).length, 1, 'Close sent nothing');
  assert.equal(f.call.view().state, 'idle');
  assert.equal(made[0].destroyed, true, 'and the window is gone');
});

test('MSGR-15.11 AC1 Back to chat is ONE call.window {action: chat}: the main window is focused and the call goes on', async () => {
  const { f, mains, ui } = await inCall();
  await ui.click(ui.by('call-back'));
  assert.deepEqual(polls(ui), [{ channel: 'call.window', payload: { action: 'chat' }, trustedCall: false }]);
  assert.equal(mains.focused, 1);
  assert.equal(f.call.view().state, 'in-call');
  assert.deepEqual(hangups(f), []);
});

test('MSGR-15.11 AC2 Raise hand never pretends, and Share screen in a VOICE call never does: no handler, no invoke, no channel, however they are pressed; capture code lives in main and the private host only', async () => {
  const { ui } = await inCall();
  const source = await readFile(new URL('../src/renderer/call-window.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /call-hand|desktopCapturer|getDisplayMedia|setDisplayMediaRequestHandler|screen\.|getUserMedia/);
  for (const id of ['call-share', 'call-hand']) {
    await ui.click(ui.by(id));
    await ui.click(ui.by(id), { untrusted: true });
    ui.dom.dispatch(ui.by(id), 'keydown', { isTrusted: true, key: 'Enter' });
    await ui.idle('keyed');
  }
  assert.deepEqual(polls(ui), [], 'zero invokes');
  for (const file of ['src/main/call-window.ts', 'src/main/call-window-electron.ts', 'src/preload/call-window.cjs', 'src/renderer/call-window.html', 'src/renderer/call-window.css'])
    assert.doesNotMatch(await readFile(new URL(`../${file}`, import.meta.url), 'utf8'), /desktopCapturer|getDisplayMedia|setDisplayMediaRequestHandler/, file);
});

test('MSGR-15.11 AC1 each state line is said ONCE in #call-live, however often the call is polled', async () => {
  const { f, ui } = await inCall();
  const live = ui.by('call-live');
  let writes = 0, value = live.textContent;
  Object.defineProperty(live, 'textContent', { configurable: true, get: () => value, set: (v) => { value = v; writes++; } });
  for (let i = 0; i < 4; i++) await ui.tick();
  assert.equal(writes, 0, 'an unchanged call is not said again');
  f.call.received(peerAci, { callId, type: 'hangup', video: false }, f.clock.now);
  await ui.tick();
  await ui.tick();
  assert.deepEqual([value, writes], ['Call ended', 1]);
});

test('MSGR-15.11 AC2 camera (video call): Turn camera on / off names follow the status, the press is the preload\'s ONE trusted route, a scripted click sends nothing; the video area is reported', async () => {
  const { f, ui } = await inCall({ video: true });
  assert.equal(ui.shows().camera, 'Turn camera off', 'the call\'s camera started on its own (MSGR-15.10)');
  assert.deepEqual([ui.shows().choose, ui.shows().area], [true, true]);
  assert.deepEqual(f.legs[0].areas.at(-1), { x: 12, y: 30, width: 320, height: 240 }, 'the area is reported through call.videoArea');
  await ui.click(ui.by('call-camera'));
  assert.deepEqual(polls(ui).filter((c) => c.channel === 'call.camera'), [{ channel: 'call.camera', payload: { on: false }, trustedCall: true }]);
  assert.equal(ui.shows().camera, 'Turn camera on');
  assert.equal(ui.by('call-camera').getAttribute('aria-pressed'), null, 'the name changes, no second state is announced');
  const before = polls(ui).length;
  await ui.click(ui.by('call-camera'), { untrusted: true });
  assert.equal(polls(ui).length, before);
  const areas = f.legs[0].areas.length;
  ui.box.width = 400;
  await ui.resize();
  assert.deepEqual(f.legs[0].areas.at(-1), { x: 12, y: 30, width: 400, height: 240 });
  assert.equal(f.legs[0].areas.length, areas + 1, 'one report per change');
  await ui.tick();
  assert.equal(f.legs[0].areas.length, areas + 1, 'an unchanged rectangle is not re-sent by a poll');
});

test('MSGR-15.11 AC1 the window reads the one main-process view: a call that ended under it paints ended, its peer says who, and nothing is stored here', async () => {
  const { f, ui } = await inCall();
  assert.equal(ui.by('call-peer').textContent, 'Ines Duarte');
  assert.match(ui.source, /call\.status/);
  assert.doesNotMatch(ui.source, /localStorage|sessionStorage|indexedDB|console\./);
  f.call.received(peerAci, { callId, type: 'hangup', video: false }, f.clock.now);
  await ui.tick();
  assert.deepEqual([ui.shows().state, ui.shows().leave], ['Call ended', 'Close']);
  assert.equal(polls(ui).length, 0, 'the window only asked');
});
