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
  assert.match(main, /mainWindow\.on\('closed', \(\) => \{ mainWindow = null; call\.windowClosed\(\); \}\);/, 'the hidden call host is destroyed with the call, so window-all-closed fires');
  assert.match(main, /app\.on\('activate', \(\) => \{ if \(mainWindow === null\) void openWindow\(\); \}\);/, 'a hidden media host never counts as the workspace');
  assert.doesNotMatch(main, /getAllWindows\(\)\.length === 0/);
});
