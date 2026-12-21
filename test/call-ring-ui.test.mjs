// MSGR-15.13-DESKTOP: the SHIPPED call card (src/renderer/call.js over the shipped markup and preload, fixtures/calls/call-ui.mjs) driven through
// the production dispatcher over call-boundary.ts and the PRODUCTION ring (fixtures/calls/ring.mjs: call-ring.ts withRinging(createCall)).
// The card is the ring while the window is focused (Accept / Decline visible, ONE announcement), and an Answer from the OS notification moves
// the same card to connecting. The node DOM does no layout; the measured window change needs Electron (docs/manual-tests.md, PENDING).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callBoundary } from '../dist/main/call-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { offer, peerAci, ringRig, secondCallId } from './fixtures/calls/ring.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const peerView = { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };

async function ui(options) {
  const rig = await ringRig(options);
  const handlers = callBoundary(() => rig.call, () => peerView);
  const u = await loadCallUi({ invoke: (channel, payload, { trustedCall }) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall }) });
  // Every write of the live region, in order (call.js writes it only when the text changes).
  const node = u.by('call-live'), said = [];
  let value = node.textContent;
  Object.defineProperty(node, 'textContent', { get: () => value, set: (v) => { value = v; said.push(v); }, configurable: true });
  return { rig, u, said };
}

test('MSGR-15.13 AC1n the running fixture rings once: the card shows Accept / Decline, no notification, and #call-live says it ONCE across polls and a replayed offer', async () => {
  const { rig, u, said } = await ui({ window: 'focused' });
  rig.call.received(peerAci, offer(), rig.clock.now);
  for (let i = 0; i < 5; i++) await u.tick();
  rig.call.received(peerAci, offer(), rig.clock.now);
  await u.tick();
  assert.deepEqual([u.shows().panel, u.shows().state, u.shows().accept, u.shows().end], [true, 'Incoming voice call', true, 'Decline']);
  assert.deepEqual(said, ['Incoming voice call from Mara Okafor'], 'announced exactly once');
  assert.equal(rig.notes.made.length, 0, 'the card is the ring while the window is in front');
});

test('MSGR-15.13 AC1o an Answer from the notification answers the same call: the card moves to connecting with Mute, and the notification is closed', async () => {
  const { rig, u } = await ui({ window: 'hidden' });
  rig.call.received(peerAci, offer(), rig.clock.now);
  await u.tick();
  assert.equal(rig.notes.made.length, 1);
  rig.notes.made[0].action(0);
  await rig.settle(); await u.tick();
  assert.deepEqual([u.shows().state, u.shows().mute, u.shows().accept], ['Connecting…', 'Mute microphone', false]);
  assert.deepEqual(rig.sent.map((s) => s.doc.type), ['answer']);
  assert.equal(rig.notes.made[0].closed, 1);
  assert.deepEqual(u.calls.filter((c) => c.channel === 'call.accept'), [], 'no renderer route was used: the notification is a main-process event');
});

test('MSGR-15.13 AC1p the card\'s Accept or Decline closes the notification, and a Decline there is the one hangup', async () => {
  const accepted = await ui({ window: 'unfocused' });
  accepted.rig.call.received(peerAci, offer(), accepted.rig.clock.now);
  await accepted.u.tick();
  await accepted.u.click(accepted.u.by('call-accept'));
  assert.deepEqual([accepted.u.shows().state, accepted.rig.notes.made[0].closed], ['Connecting…', 1]);
  const declined = await ui({ window: 'unfocused' });
  declined.rig.call.received(peerAci, offer(), declined.rig.clock.now);
  await declined.u.tick();
  await declined.u.click(declined.u.by('call-end'));
  assert.deepEqual([declined.u.shows().state, declined.rig.notes.made[0].closed, declined.rig.sent.map((s) => s.doc.type)], ['Call ended', 1, ['hangup']]);
  declined.rig.notes.made[0].action(0); declined.rig.notes.made[0].action(1);
  await declined.rig.settle();
  assert.deepEqual(declined.rig.sent.map((s) => s.doc.type), ['hangup'], 'a late action on the closed notification does nothing');
});

test('MSGR-15.13 AC1q a mic-denied Answer leaves Accept on the card, and the second ring of another call is announced as its own', async () => {
  const { rig, u, said } = await ui({ window: 'hidden' });
  rig.state.next.push({ kind: 'denied' });
  rig.call.received(peerAci, offer(), rig.clock.now);
  await u.tick();
  rig.notes.made[0].action(0);
  await rig.settle(); await u.tick();
  assert.deepEqual([u.shows().state, u.shows().accept], ['Microphone access is off. Allow it in your system settings, then try again.', true]);
  assert.equal(rig.notes.made.length, 1, 'no second notification for the same call');
  assert.equal(rig.windows.s.mode, 'focused', 'the Answer brought the window forward');
  await u.click(u.by('call-end')); // the card is still the way to decline
  rig.windows.set('hidden');
  rig.call.received(peerAci, offer({ callId: secondCallId }), rig.clock.now);
  await u.tick();
  assert.equal(rig.notes.made.length, 2, 'a new call, a new ring');
  assert.equal(said.filter((s) => s === 'Incoming voice call from Mara Okafor').length, 2, 'each call announced once');
});
