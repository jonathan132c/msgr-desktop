// MSGR-15.9-DESKTOP: the shipped call script (src/renderer/call.js) driven over the shipped markup (fixtures/calls/call-ui.mjs),
// its bridge the production dispatcher over call-boundary.ts and the production call state machine (fixtures/calls/state.mjs
// ports: fake TURN and media host, the fixture clock). The node DOM does no layout: #call-place's MEASURED visibility at the
// launcher's window size is the driven layout run's (test/layout/call-place.mjs in `npm run layout`, re-read by
// test/workspace-layout.test.mjs; the attended launcher measures it again); this suite pins what the script shows and sends,
// and the shipped CSS rule that keeps a hidden control hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { callFixture, peerAci, rowRef, sdp, turnCredential } from './fixtures/calls/state.mjs';

const entry = 'file:///app/dist/renderer/index.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const peerView = { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };
async function ui() {
  const f = callFixture();
  const handlers = callBoundary(() => f.call, () => peerView);
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  return { f, u };
}

test('MSGR-15.9 #call-place shows only for the selected DIRECT chat; a script-made click sends nothing, a trusted one ONE call.place by its ref', async () => {
  const { f, u } = await ui();
  assert.equal(u.shows().place, 'hidden', 'no chat selected');
  const group = u.row('d'.repeat(32), 'group'), direct = u.row(rowRef, 'direct');
  await u.select(group);
  assert.equal(u.shows().place, 'hidden', 'a group chat has no voice call here');
  await u.select(direct);
  assert.equal(u.shows().place, 'enabled');
  await u.click(u.by('call-place'), { untrusted: true });
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.place'), [], 'a script-made click places nothing');
  await u.click(u.by('call-place'));
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.place').map((c) => c.payload), [{ ref: rowRef, video: false }]);
  assert.equal(f.sent.length, 1, 'ONE sealed offer');
  assert.deepEqual(u.shows(), { place: 'disabled', panel: true, peer: 'Mara Okafor', initials: 'MO', picture: false, state: 'Calling…', accept: false, mute: null,
    end: 'End', live: 'Calling…' });
});

test('MSGR-15.9 the card follows the call: connecting / On call with Mute, End ends it, the ended card\'s Close dismisses it; each line said once', async () => {
  const { f, u } = await ui();
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  f.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle(); await u.tick();
  assert.deepEqual([u.shows().state, u.shows().mute], ['Connecting…', 'Mute microphone']);
  f.legs[0].events.state('connected');
  await u.tick();
  assert.equal(u.shows().state, 'On call');
  await u.click(u.by('call-mute'));
  assert.deepEqual([u.shows().mute, u.by('call-mute').getAttribute('aria-pressed'), f.legs[0].muted], ['Mute microphone', 'true', true],
    'ONE fixed name; aria-pressed alone carries the state');
  await u.click(u.by('call-mute'));
  assert.deepEqual([u.shows().mute, u.by('call-mute').getAttribute('aria-pressed'), f.legs[0].muted], ['Mute microphone', 'false', false]);
  await u.click(u.by('call-end'));
  assert.deepEqual([u.shows().state, u.shows().end, u.shows().place], ['Call ended', 'Close', 'enabled']);
  await u.click(u.by('call-end'));
  assert.equal(u.shows().panel, false, 'Close dismissed the ended card');
  assert.equal(u.shows().live, 'Call ended');
});

test('MSGR-15.9 an incoming call shows Accept and Decline in any view; Accept answers; the recoverable states say what to do', async () => {
  const { f, u } = await ui();
  f.call.received(peerAci, { callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await u.tick();
  assert.deepEqual([u.shows().panel, u.shows().state, u.shows().accept, u.shows().end], [true, 'Incoming voice call', true, 'Decline']);
  assert.equal(u.shows().live, 'Incoming voice call from Mara Okafor', 'a screen reader hears who is calling');
  await u.click(u.by('call-accept'), { untrusted: true });
  await assert.rejects(u.window.msgr.invoke('call.accept', {}), /capability refused/, 'a page script cannot answer through the bridge');
  assert.deepEqual([u.calls.filter((c) => c.channel === 'call.accept'), u.shows().state], [[], 'Incoming voice call'], 'nothing answered, no microphone');
  f.state.next.push({ kind: 'denied' });
  await u.click(u.by('call-accept'));
  assert.deepEqual([u.shows().state, u.shows().accept], ['Microphone access is off. Allow it in your system settings, then try again.', true]);
  await u.click(u.by('call-accept'));
  assert.deepEqual([u.shows().state, f.sent.at(-1).doc.type], ['Connecting…', 'answer']);
  const g = await ui();
  g.f.state.turn = null;
  await g.u.select(g.u.row(rowRef, 'direct'));
  await g.u.click(g.u.by('call-place'));
  assert.equal(g.u.shows().state, 'Calls can’t connect right now. Try again.');
  assert.equal(g.u.shows().place, 'enabled', 'MSGR-11.272: an outgoing call that stopped at relay-unavailable retries from Call');
  g.f.state.turn = turnCredential;
  await g.u.click(g.u.by('call-place'));
  assert.deepEqual([g.u.calls.filter((c) => c.channel === 'call.place').length, g.u.shows().state], [2, 'Calling…']);
});

test('MSGR-15.9 the shipped CSS keeps a hidden #call-place and card hidden, and the call card\'s values come from tokens.css', async () => {
  const css = await readFile(new URL('../src/renderer/call.css', import.meta.url), 'utf8');
  assert.match(css, /\.call-panel\[hidden\], \.call-place\[hidden\], \.call-panel \[hidden\] \{ display: none; \}/);
  for (const token of ['--toast-inset', '--toast-width', '--toast-radius', '--toast-shadow', '--toast-avatar-size', '--color-warn-fade', '--radius-control', '--size-control']) {
    assert.ok(css.includes(`var(${token})`), token);
  }
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b/i, 'no raw colour');
  assert.match(css, /\.call-panel \{[^}]*border: var\(--toast-border\) solid var\(--color-line\);/, 'the toast\'s drawn border (a width alone draws nothing)');
  assert.match(css, /@media \(max-width: 1111px\) \{ \.call-panel \{ left: var\(--toast-inset\); transform: none; \} \}/, 'narrower than 1112 px the card leaves the centre for the top left, clear of #toasts');
  assert.match(css, /@media \(max-width: 767px\) \{ \.call-panel \{ top: auto; bottom: var\(--toast-inset\); \} \}/, 'narrower than 768 px it takes the bottom left');
  assert.match(css, /\.call-button\[aria-pressed="true"\] \{ background: var\(--color-accent-fade\); color: var\(--color-on-accent\); \}/,
    'a pressed Mute is the accent fade (MSGR-27.16), not accent-soft (a few RGB steps from the resting fill)');
  assert.match(css, /\.call-button \{[^}]*background: var\(--color-neutral-fade\);/, 'a resting call button rests on the neutral fade (MSGR-27.6)');
  assert.match(css, /\.call-text \{ flex: 1 1 8rem; min-width: 0;/, 'the peer name keeps a real minimum width');
  assert.match(css, /\.call-actions \{ display: flex; flex: 1 0 100%; justify-content: flex-end;/, 'the actions take their own row');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button id="call-place" class="button-accent call-place" type="button" hidden>Call<\/button>/, 'the artboard\'s accent header call button');
});

test('MSGR-15.9 closing the workspace window ends the call (no card left to end it), and the Dock reopens it whatever hidden host is alive', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  // MSGR-15.13-DESKTOP: windowClosed() = end() for every call except a RINGING one, which the OS notification takes over (test/call-ring.test.mjs R8 / AC1f).
  // MSGR-15.11-DESKTOP: only a call with no window of its own goes through it; one in its own window goes on.
  assert.match(main, /mainWindow\.on\('closed', \(\) => \{ mainWindow = null; if \(call\.windows\.word\(\) === 'none'\) call\.windowClosed\(\); \}\);/, 'the hidden call host is destroyed with the call, so window-all-closed fires');
  assert.match(main, /app\.on\('activate', \(\) => \{ if \(mainWindow === null\) void openWindow\(\); \}\);/, 'a hidden media host never counts as the workspace');
  assert.doesNotMatch(main, /getAllWindows\(\)\.length === 0/);
});

// MSGR-15.11-DESKTOP: the card as the return banner once the call has its OWN window (the production boundary over the REAL call and the real window
// controller, fake windows). Its Mute / camera / video area do not exist here any more: that state lives in the call window alone.
async function bannerUi() {
  const f = callFixture(), made = [], mains = { focused: 0 };
  const windows = createCallWindows({ call: f.call, focusMain: () => { mains.focused++; },
    create: (onClosed) => { const w = { destroyed: false, minimized: false, shown: 0 }; w.userClose = () => { if (!w.destroyed) { w.destroyed = true; onClosed(); } }; made.push(w); return { window: w, show() { w.minimized = false; w.shown++; }, isMinimized: () => w.minimized,
      isDestroyed: () => w.destroyed, destroy() { if (!w.destroyed) { w.destroyed = true; onClosed(); } }, mayReveal: () => true }; } });
  const handlers = callBoundary(() => f.call, () => peerView, windows);
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  return { f, u, made, mains, windows };
}
const windowCalls = (u) => u.calls.filter((c) => c.channel === 'call.window');

test('MSGR-15.11 AC1 return banner: a call with its own window shows the peer, the state and Return to call only; no Mute, camera or video area is duplicated here', async () => {
  const { f, u, made } = await bannerUi();
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  await u.tick();
  assert.equal(made.length, 1);
  assert.deepEqual(u.banner(), { mode: 'banner', ret: 'Return to call', mute: false, camera: false, choose: false, area: false, accept: false, end: null, peer: 'Mara Okafor', state: 'Calling…', panel: true });
  f.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle(); f.legs[0].events.state('connected'); await u.tick();
  assert.deepEqual([u.banner().state, u.banner().mute, u.banner().end], ['On call', false, null], 'in the call, still no Mute / End in the banner');
  await f.call.mute(true);
  await u.tick();
  assert.deepEqual([u.banner().mute, u.by('call-mute').getAttribute('aria-pressed')], [false, 'true'], 'the muted state is the one call view; the banner draws none of it');
  assert.equal(u.calls.filter((c) => c.channel === 'call.mute').length, 0, 'the workspace window sent no mute');
});

test('MSGR-15.11 AC1 Return to call is ONE call.window {action: show} that restores the SAME window, also while it is minimized; navigation never opens a second one', async () => {
  const { f, u, made } = await bannerUi();
  const direct = u.row(rowRef, 'direct'), other = u.row('e'.repeat(32), 'direct');
  await u.select(direct);
  await u.click(u.by('call-place'));
  await u.tick();
  for (const r of [other, direct, other]) { await u.select(r); await u.tick(); }   // chat switches, polls, re-reads
  assert.equal(made.length, 1, 'main-window navigation created and duplicated nothing');
  made[0].minimized = true;
  await u.tick();
  assert.equal(u.banner().ret, 'Return to call', 'still a banner while minimized');
  await u.click(u.by('call-return'), { untrusted: true });
  assert.deepEqual(windowCalls(u), [], 'a scripted click sends nothing');
  await u.click(u.by('call-return'));
  assert.deepEqual(windowCalls(u), [{ channel: 'call.window', payload: { action: 'show' } }]);
  assert.deepEqual([made.length, made[0].minimized, made[0].shown >= 1], [1, false, true]);
  assert.equal(f.call.view().state, 'calling', 'the call was never touched');
});

test('MSGR-15.11 AC1 the window closing ends the call explicitly: the banner becomes the ended card and Close dismisses it', async () => {
  const { f, u, made } = await bannerUi();
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  await u.tick();
  made[0].userClose(); // the title-bar close: the window is gone and reports `closed`, the controller ends the call (call-window.test.mjs); here the card reads the result
  await u.tick();
  assert.deepEqual([u.banner().mode, u.banner().ret, u.banner().state, u.banner().end], ['card', null, 'Call ended', 'Close']);
  assert.equal(f.sent.filter((s) => s.doc.type === 'hangup').length, 1);
  await u.click(u.by('call-end'));
  assert.equal(u.banner().panel, false, 'Close dismissed it');
});

test('MSGR-15.11 AC1 an incoming call rings as the ordinary card (Accept / Decline, no window); once answered it is the banner', async () => {
  const { f, u, made } = await bannerUi();
  f.call.received(peerAci, { callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await u.tick();
  assert.deepEqual([made.length, u.banner().mode, u.banner().accept, u.banner().end, u.banner().ret], [0, 'card', true, 'Decline', null]);
  await u.click(u.by('call-accept'));
  await u.tick();
  assert.deepEqual([made.length, u.banner().mode, u.banner().accept, u.banner().ret, u.banner().end], [1, 'banner', false, 'Return to call', null]);
});

test('MSGR-15.11 AC1 the banner rules cite the board\'s pinned banner vocabulary and keep the MSGR-11.272 card rules', async () => {
  const css = await readFile(new URL('../src/renderer/call.css', import.meta.url), 'utf8');
  assert.match(css, /\.call-panel\[data-mode="banner"\] \{[^}]*min-height: var\(--size-control\);[^}]*border-radius: var\(--call-banner-radius\);/);
  assert.match(css, /--call-banner-radius: 0\.875rem; \/\* Desktop\.dc\.html:65/);
  assert.match(css, /\.call-end \{ background: var\(--color-warn-fade\); color: var\(--color-on-warn\); \}/, 'End keeps the warn fade');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button id="call-return" class="button-accent call-return" type="button" hidden>Return to call<\/button>/);
  assert.equal((html.match(/class="[^"]*\bunlink-confirm\b[^"]*"/g) ?? []).length, 12, 'no new .unlink-confirm button (MSGR-27.10-DESKTOP\'s twelve)');
});
