// MSGR-11.272-DESKTOP (review nits of MSGR-15.9-DESKTOP's call card), over the PRODUCTION script and stylesheet:
//  N1 Call is enabled again in an OUTGOING call's recoverable states (mic-denied, relay-unavailable), so the card's "try again" copy is
//     actionable; call.ts place() accepts exactly that (retryable && !incoming). An incoming call's retry stays Accept.
//  N2 a pressed Mute has a non-colour cue (a check glyph, ::before, empty CSS alt) beside the accent fade; the accessible name stays the
//     ONE fixed "Mute microphone".
//  N3 the ended card's Close rests on the neutral fade (dismissing is not destructive); End and Decline keep the warn fade.
// The node DOM does no layout: N2 / N3's rendered values are MEASURED in Electron by test/layout/call-place.mjs (callCard, `npm run
// layout`) and re-derived by test/workspace-layout.test.mjs. Pre-fix red run retained as fixtures/calls/retained/msgr-11-272-prefix-red.log
// (fixtures/calls/prefix-red-msgr-11-272.mjs <base>). N4 (the TURN fixture) is test/call-turn-fixture.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callBoundary } from '../dist/main/call-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { callFixture, peerAci, rowRef, sdp, turnCredential } from './fixtures/calls/state.mjs';
import { loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';
const entry = 'file:///app/dist/renderer/index.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const peerView = { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };
const relayCopy = 'Calls can’t connect right now. Try again.', micCopy = 'Microphone access is off. Allow it in your system settings, then try again.';
async function ui() {
  const f = callFixture();
  const handlers = callBoundary(() => f.call, () => peerView);
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  return { f, u };
}
const places = (u) => u.calls.filter((c) => c.channel === 'call.place').length;
/** An outgoing call answered and connected: the card in-call with Mute. */
async function inCall(f, u) {
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  f.call.received(peerAci, { callId: f.sent.at(-1).doc.callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle(); await u.tick();
  f.legs[0].events.state('connected');
  await u.tick();
}

test('MSGR-11.272 N1a an outgoing call that stopped at relay-unavailable re-enables Call, and a retry places a call', async () => {
  const { f, u } = await ui();
  f.state.turn = null;
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  assert.equal(u.shows().state, relayCopy);
  assert.equal(u.shows().place, 'enabled', 'the card says Try again, so Call must be pressable');
  f.state.turn = turnCredential;
  await u.click(u.by('call-place'));
  assert.equal(places(u), 2, 'a second trusted call.place went out');
  assert.equal(u.shows().state, 'Calling…');
  assert.deepEqual([f.sent.length, f.sent.at(-1).doc.type], [1, 'offer'], 'ONE offer, sent by the retry');
  assert.equal(u.shows().place, 'disabled', 'a live call keeps Call disabled');
});

test('MSGR-11.272 N1b an outgoing call that stopped at mic-denied re-enables Call, and a retry places a call', async () => {
  const { f, u } = await ui();
  f.state.next.push({ kind: 'denied' });
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  assert.equal(u.shows().state, micCopy);
  assert.deepEqual([u.shows().place, u.shows().accept], ['enabled', false], 'an outgoing call has no Accept');
  await u.click(u.by('call-place'));
  assert.equal(places(u), 2);
  assert.deepEqual([u.shows().state, u.shows().place], ['Calling…', 'disabled']);
});

test('MSGR-11.272 N1c regression guard: an INCOMING call in mic-denied keeps Call disabled and retries from Accept', async () => {
  const { f, u } = await ui();
  await u.select(u.row(rowRef, 'direct'));
  f.call.received(peerAci, { callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await u.tick();
  assert.equal(u.shows().place, 'disabled', 'ringing');
  f.state.next.push({ kind: 'denied' });
  await u.click(u.by('call-accept'));
  assert.deepEqual([u.shows().state, u.shows().accept, u.shows().place], [micCopy, true, 'disabled'], 'main refuses place while incoming: its retry is Accept');
  await u.click(u.by('call-accept'));
  assert.deepEqual([u.shows().state, f.sent.at(-1).doc.type], ['Connecting…', 'answer']);
  assert.equal(places(u), 0, 'Call was never pressed');
});

test('MSGR-11.272 N1d regression guard: calling, connecting and in-call keep Call disabled', async () => {
  const { f, u } = await ui();
  await u.select(u.row(rowRef, 'direct'));
  await u.click(u.by('call-place'));
  assert.deepEqual([u.shows().state, u.shows().place], ['Calling…', 'disabled']);
  f.call.received(peerAci, { callId: f.sent.at(-1).doc.callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle(); await u.tick();
  assert.deepEqual([u.shows().state, u.shows().place], ['Connecting…', 'disabled']);
  f.legs[0].events.state('connected');
  await u.tick();
  assert.deepEqual([u.shows().state, u.shows().place], ['On call', 'disabled']);
});

const root = new URL('../', import.meta.url);
const { componentRules, contexts, declared, computed } = await loadCascade(root);
const pressed = '.call-button[aria-pressed="true"]::before';

test('MSGR-11.272 N2a a pressed Mute carries a visible check glyph with an empty accessible alt, on that one rule only', () => {
  const hit = declared('call.css', pressed, 'content');
  assert.ok(hit, 'call.css declares content on the pressed Mute\'s ::before');
  assert.equal(norm(hit.value), '"\\2713" / ""');
  // MSGR-11.282-DESKTOP nit 5: the self view's focus ring (.call-self:focus-visible::after) is an EMPTY generated box (content: ""), not a glyph.
  const withContent = componentRules.filter((r) => r.file === 'call.css' && r.decls.some((d) => d.prop === 'content' && norm(d.value) !== '""'));
  assert.deepEqual(withContent.map((r) => r.selectors.join()), [pressed], 'no resting or other rule paints a glyph');
  assert.equal(declared('call.css', '.call-button[aria-pressed="true"]', 'background')?.value.trim(), 'var(--color-accent-fade)', 'the accent fade is kept beside the cue');
});

test('MSGR-11.272 N2b the cue never reaches the accessible name: Mute stays ONE fixed name, aria-pressed alone carries the state', async () => {
  const { f, u } = await ui();
  await inCall(f, u);
  assert.deepEqual([u.shows().mute, u.by('call-mute').getAttribute('aria-pressed')], ['Mute microphone', 'false']);
  await u.click(u.by('call-mute'));
  assert.deepEqual([u.shows().mute, u.by('call-mute').getAttribute('aria-pressed')], ['Mute microphone', 'true']);
  await u.click(u.by('call-mute'));
  assert.deepEqual([u.shows().mute, u.by('call-mute').getAttribute('aria-pressed')], ['Mute microphone', 'false']);
});

test('MSGR-11.272 N3a the ended card\'s Close rests on the neutral fade with the text ink, in every theme context; End keeps the warn fade', () => {
  const ended = '.call-panel[data-state="ended"] .call-end';
  assert.equal(contexts.length, 6);
  for (const ctx of contexts) {
    assert.equal(computed('call.css', ended, 'background', ctx), norm(resolve('var(--color-neutral-fade)', ctx.vars)), `${ctx.name}: ended Close fill`);
    assert.equal(computed('call.css', ended, 'color', ctx), norm(resolve('var(--color-text)', ctx.vars)), `${ctx.name}: ended Close ink`);
    assert.equal(computed('call.css', '.call-end', 'background', ctx), norm(resolve('var(--color-warn-fade)', ctx.vars)), `${ctx.name}: End keeps the warn fade`);
  }
});

test('MSGR-11.272 N3b the signal arrives: the card\'s data-state is ended only on the ended card, whose button reads Close', async () => {
  const { f, u } = await ui();
  const state = () => [u.by('call-panel').dataset.state, u.shows().end];
  f.call.received(peerAci, { callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await u.tick();
  assert.deepEqual(state(), ['ringing', 'Decline']);
  await u.click(u.by('call-accept'));
  await u.tick();
  assert.deepEqual(state(), ['connecting', 'End']);
  await u.click(u.by('call-end'));
  assert.deepEqual(state(), ['ended', 'Close']);
  await u.click(u.by('call-end'));
  assert.equal(u.shows().panel, false);
});
