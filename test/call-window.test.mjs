// MSGR-15.11-DESKTOP: the call's own OS window, through the production controller (dist/main/call-window.js createCallWindows) over the REAL call
// state machine (fixtures/calls/state.mjs: createCall over controlled ports, a fake media host, a fixture clock whose timers fire only through
// their own callbacks) and a fake window runtime (the part of a BrowserWindow the controller drives). Every wait is the machine's own promise or one
// event-loop turn (settle). AC tests fail on the base (no call-window.ts: the import itself fails; fixtures/calls/prefix-red-msgr-15-11.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallWindows } from '../dist/main/call-window.js';
import { callFixture, offerTimeoutMs, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const incoming = (video = false) => ({ callId, type: 'offer', video, sdp: sdp({ byte: 'CD' }) });

/** A fake window runtime: `userClose()` is the title-bar close button (the window is gone and reports `closed`), destroy() the controller's own. */
function fakeRuntime() {
  const made = [], mains = { focused: 0 };
  const create = (onClosed) => {
    const w = { minimized: false, destroyed: false, shown: 0, reveal: true };
    const handle = { window: w, show() { w.minimized = false; w.shown++; }, isMinimized: () => w.minimized, isDestroyed: () => w.destroyed,
      destroy() { if (!w.destroyed) { w.destroyed = true; onClosed(); } }, mayReveal: () => w.reveal && !w.minimized };
    w.userClose = () => { if (!w.destroyed) { w.destroyed = true; onClosed(); } };
    made.push(w);
    return handle;
  };
  return { made, mains, create, focusMain: () => { mains.focused++; } };
}
function fixture(options) {
  const f = callFixture(options), rt = fakeRuntime();
  const windows = createCallWindows({ call: f.call, create: rt.create, focusMain: rt.focusMain });
  return { ...f, ...rt, windows };
}
const hangups = (f) => f.sent.filter((s) => s.doc.type === 'hangup');

test('MSGR-15.11 AC1 one window per call: opened once the call left, idempotent, none for a call that never left, a new one only after the old is gone', async () => {
  const f = fixture();
  assert.equal(f.made.length, 0);
  assert.equal(f.windows.word(), 'none');
  assert.equal(await f.call.place(rowRef), true);
  assert.equal(f.made.length, 1, 'ONE window once the sealed offer left');
  assert.equal(f.windows.word(), 'shown');
  assert.equal(f.windows.open(), true);
  assert.equal(f.windows.open(), true);
  assert.equal(f.made.length, 1, 'open() while a window exists only focuses it');
  assert.ok(f.made[0].shown >= 2, 'it focused the same window');
  for (let i = 0; i < 3; i++) await f.call.mute(true);          // navigation never touches it; status reads create nothing
  assert.equal(f.made.length, 1);
  assert.equal(f.windows.current(), f.made[0]);
  f.made[0].userClose();
  assert.equal(f.windows.word(), 'none');
  f.call.end();                                                  // the ended card's Close
  assert.equal(await f.call.place(rowRef), true);
  assert.equal(f.made.length, 2, 'a NEW call gets exactly one new window');
  assert.equal(f.made[0].destroyed, true);
  assert.equal(f.windows.current(), f.made[1]);
});

test('MSGR-15.11 AC1 a call that never left this computer opens no window (relay unavailable, microphone denied or off, an offer that could not be sent)', async () => {
  const relay = fixture({ turn: null });
  assert.equal(await relay.call.place(rowRef), false);
  assert.equal(relay.call.view().state, 'relay-unavailable');
  assert.equal(relay.made.length, 0);
  const denied = fixture();
  denied.state.next = [{ kind: 'denied' }];
  assert.equal(await denied.call.place(rowRef), false);
  assert.equal(denied.call.view().state, 'mic-denied');
  assert.equal(denied.made.length, 0);
  const off = fixture();
  off.state.next = [{ kind: 'off' }];
  assert.equal(await off.call.place(rowRef), false);
  assert.equal(off.call.view().state, 'mic-off');
  assert.equal(off.made.length, 0);
  const unsent = fixture({ sendOk: false });
  assert.equal(await unsent.call.place(rowRef), false);
  assert.equal(unsent.call.view().state, 'ended');
  assert.equal(unsent.made.length, 0);
});

test('MSGR-15.11 AC1 an incoming call rings in the workspace banner only: no window while ringing, exactly one once it is answered', async () => {
  const f = fixture();
  f.call.received(peerAci, incoming(), f.clock.now);
  assert.equal(f.call.view().state, 'ringing');
  assert.equal(f.made.length, 0);
  assert.equal(f.windows.word(), 'none');
  assert.equal(await f.call.accept(), true);
  assert.equal(f.call.view().state, 'connecting');
  assert.equal(f.made.length, 1);
  assert.equal(f.windows.word(), 'shown');
  const missed = fixture();
  missed.call.received(peerAci, incoming(), missed.clock.now);
  missed.call.received(peerAci, { callId, type: 'hangup', video: false }, missed.clock.now);
  assert.equal(missed.made.length, 0, 'a call that was never answered never had a window');
});

test('MSGR-15.11 AC1 minimize preserves the call: nothing ends, nothing is sent, the camera stops (protectCamera) and voice goes on; restoring keeps the one window', async () => {
  const f = fixture();
  assert.equal(await f.call.place(rowRef, { video: true }), true);
  await f.settle();
  const leg = f.legs[0], cameraCommands = leg.cameraCalls.length;
  f.made[0].minimized = true;
  assert.equal(f.windows.word(), 'minimized');
  assert.equal(f.windows.mayReveal(), false, 'a minimized window may reveal no media');
  f.call.protectCamera();                                        // what the window's own protection runs on minimize
  assert.equal(leg.protects, 1, 'THIS call\'s camera stopped');
  assert.equal(leg.stopped, false, 'the call (and the microphone) go on');
  assert.deepEqual(hangups(f), [], 'no hangup was sent');
  assert.notEqual(f.call.view().state, 'ended');
  assert.equal(f.windows.show(), true);
  assert.equal(f.windows.word(), 'shown');
  assert.equal(f.made.length, 1, 'Return to call restores the SAME window');
  assert.equal(leg.cameraCalls.length, cameraCommands, 'restoring never turns the camera back on by itself');
  assert.equal(f.windows.mayReveal(), true);
  const voice = fixture();
  await voice.call.place(rowRef);
  voice.call.protectCamera();
  assert.equal(voice.legs[0].protects, 0, 'a voice call has no camera to stop');
});

test('MSGR-15.11 AC1 close ends the call explicitly: ONE sealed hangup (reason hangup), the host stopped once; a timeout is not a close', async () => {
  const f = fixture();
  await f.call.place(rowRef);
  await f.settle();
  f.made[0].userClose();
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'hangup']);
  assert.deepEqual(hangups(f).map((s) => s.doc), [{ callId, video: false, type: 'hangup' }], 'exactly one hangup, with no reason');
  assert.equal(f.legs[0].stopped, true);
  assert.equal(f.legs[0].ops.filter((op) => op === 'stop').length, 1);
  assert.equal(f.windows.word(), 'none');

  const t = fixture();
  await t.call.place(rowRef);
  assert.equal(t.advance(offerTimeoutMs), 1, 'the offer timer fired through its own callback');
  assert.deepEqual([t.call.view().state, t.call.view().reason], ['ended', 'timeout']);
  assert.equal(t.made[0].destroyed, false, 'an ended call keeps its window open showing the ended line');
  assert.equal(t.windows.word(), 'shown');
  assert.deepEqual(hangups(t).map((s) => s.doc.reason), ['timeout'], 'the timer, not a close');
  const before = t.sent.length;
  t.made[0].userClose();
  assert.deepEqual([t.call.view().state, t.windows.word()], ['idle', 'none'], 'closing an ended call dismisses it');
  assert.equal(t.sent.length, before, 'and sends nothing');
});

test('MSGR-15.11 AC1 an ended call\'s Close (inside the window) destroys the window silently; a peer hangup keeps it open until then', async () => {
  const f = fixture();
  await f.call.place(rowRef);
  f.call.received(peerAci, { callId, type: 'hangup', video: false }, f.clock.now);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'peer-hangup']);
  assert.equal(f.windows.word(), 'shown');
  assert.equal(f.call.end(), true);                                // the window's Close
  assert.equal(f.windows.word(), 'none');
  assert.equal(f.made[0].destroyed, true);
  assert.deepEqual(hangups(f), [], 'nothing was sent by a dismissal');
});

test('MSGR-15.11 AC1 unlink, revocation and the wipe destroy the window synchronously and silently, never a hangup', async () => {
  const f = fixture();
  await f.call.place(rowRef);
  f.call.unlinked();
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'unlinked']);
  assert.equal(f.made[0].destroyed, true, 'destroyed in the same turn');
  assert.equal(f.windows.word(), 'none');
  assert.deepEqual(hangups(f), []);
  const w = fixture();
  await w.call.place(rowRef);
  w.call.received(peerAci, { callId, type: 'hangup', video: false }, w.clock.now);     // ended, window open at wipe time
  w.windows.closeAll();                                                                // main.ts resetWindows
  assert.equal(w.made[0].destroyed, true);
  assert.equal(w.windows.current(), null, 'resetWindows never has a call window left to navigate to the workspace');
  assert.deepEqual(hangups(w), []);
  const live = fixture();
  await live.call.place(rowRef);
  live.windows.closeAll();
  assert.equal(live.call.view().state, 'calling', 'a silent release ends nothing by itself');
});

test('MSGR-15.11 AC1 Back to chat focuses the workspace window and the call goes on; Return to call with no window is refused', async () => {
  const f = fixture();
  assert.equal(f.windows.show(), false);
  await f.call.place(rowRef);
  assert.equal(f.windows.chat(), true);
  assert.equal(f.mains.focused, 1);
  assert.equal(f.call.view().state, 'calling');
  assert.equal(f.made.length, 1);
});

test('MSGR-15.11 AC1 a window that cannot be created never breaks the call', async () => {
  const f = callFixture();
  const windows = createCallWindows({ call: f.call, create: () => { throw new Error('no display'); }, focusMain: () => undefined });
  assert.equal(await f.call.place(rowRef), true);
  assert.equal(windows.word(), 'none');
  assert.equal(windows.open(), false);
  assert.equal(f.call.view().state, 'calling');
});
