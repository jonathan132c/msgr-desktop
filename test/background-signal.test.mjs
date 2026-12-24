// MSGR-16.8-DESKTOP AC2: the unread badge follows the SYNCHRONIZED read state. The handler (unread-badge.ts) is correct given its input;
// these tests pin the SIGNAL: that chats.ts's `changed` port really fires after each writer of the activity record, so the badge moves.
// Each named writer is driven through its production path (fixtures/messages/harness.mjs: real libsignal peers, the real encrypted store,
// receipts / account sync / message delete) with the PRODUCTION composeBackground bound to the chats service's `changed` signal exactly as
// main.ts binds it. Each is red against code with no `changed` port (the badge never moves): see the retained pre-fix log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { composeBackground } from '../dist/main/background-compose.js';
import { fakeElectron, fakeFs, tokensCss } from './fixtures/background/fake-electron.mjs';
import { messagesFixture, alice } from './fixtures/messages/harness.mjs';
import { aliceSays } from './fixtures/notifications/peers.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell';
/** The production composition over the fixture's real chats service, its refresh bound to the chats `changed` signal as main.ts binds it. */
function withBadge(f, { windowOpen = true } = {}) {
  const electron = fakeElectron({ platform: 'linux' }), state = { windowOpen };
  const background = composeBackground({ electron, platform: 'linux', packaged: true, store: () => f.h.store(), linked: () => true, chats: () => f.h.chats,
    windowOpen: () => state.windowOpen, openWindow: () => undefined, iconPath: () => '/app/icon.png', tokensCss: () => tokensCss, fs: fakeFs(), env: {}, home: '/home/ada', execPath: '/opt/m' });
  f.h.hooks.chatsChanged = () => background.refresh();
  return { background, electron, state, badge: () => electron.log.badges.at(-1), moves: () => electron.log.badges.length };
}
/** An opted-in tray, so the dot's follow-through is observable too. */
const optIn = async (b) => { await b.background.settings.save({ enabled: true, openAtLogin: false }); b.background.apply(); };

test('MSGR-16.8 AC2 signal (i): an INCOMING 1:1 message moves the badge to the unread count, with no other trigger', async () => {
  const f = await messagesFixture(), b = withBadge(f);
  try {
    assert.equal(b.moves(), 0, 'nothing has asked for a badge yet');
    await aliceSays(f, 'private text one');
    assert.equal(b.badge(), 1);
    await aliceSays(f, 'private text two');
    assert.equal(b.badge(), 2, 'a second message: the count follows');
    assert.doesNotMatch(JSON.stringify(b.electron.log.badges), /private|Alice/, 'only numbers reach the badge surface');
  } finally { await f.cleanup(); }
});

test('MSGR-16.8 AC2 signal (ii): reading the chat HERE (messages.read) clears its share of the badge', async () => {
  const f = await messagesFixture(), b = withBadge(f);
  try {
    await aliceSays(f, 'read me');
    assert.equal(b.badge(), 1, 'control: unread first');
    assert.equal((await f.call('messages.read', { chatRef: await f.ref(ALICE) })).done, true);
    await f.settled('read here');
    assert.equal(b.badge(), 0);
  } finally { await f.cleanup(); }
});

test('MSGR-16.8 AC2 signal (iii): a read made on the PHONE (the synchronized readSync) lowers the badge here', async () => {
  const f = await messagesFixture(), b = withBadge(f);
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'phone reads this'))]);
    assert.equal(b.badge(), 1, 'control: unread first');
    const read = { v: 1, kind: 'readSync', timestamp: f.h.clock.now, type: 'read', targetAuthorAci: alice, timestamps: [T] };
    await f.h.deliver(await f.h.phoneFrames([read]));
    await f.settled('phone read');
    assert.equal(b.badge(), 0, 'read on the phone: nothing unread here');
  } finally { await f.cleanup(); }
});

test('MSGR-16.8 AC2 signal (v): Delete for me of an UNREAD message takes it off the badge', async () => {
  const f = await messagesFixture(), b = withBadge(f);
  try {
    await aliceSays(f, 'delete me');
    assert.equal(b.badge(), 1, 'control: unread first');
    const ref = await f.ref(ALICE), hers = (await f.transcript(ALICE)).find((r) => !r.outgoing).messageRef;
    assert.equal((await f.call('messages.delete', { ref, messageRef: hers })).state, 'deleted');
    await f.settled('deleted');
    assert.equal(b.badge(), 0);
  } finally { await f.cleanup(); }
});

test('MSGR-16.8 AC2 signal (vii): the tray dot follows the same signal with the window closed, and a wipe (unlink / expiry) clears the badge and the tray', async () => {
  const f = await messagesFixture(), b = withBadge(f, { windowOpen: false });
  try {
    await optIn(b);
    const [tray] = b.electron.log.trays, plain = tray.image;
    await aliceSays(f, 'while closed');
    assert.equal(b.badge(), 1); assert.notEqual(tray.image, plain, 'the dot appeared without any window event');
    b.background.wiped();
    assert.equal(b.badge(), 0); assert.equal(tray.destroyed, true);
  } finally { await f.cleanup(); }
});
