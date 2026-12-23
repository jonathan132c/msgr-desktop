// MSGR-16.6-DESKTOP AC1 (locked state) through the production receive path (see message-notify.test.mjs): the lock is driven by the
// PRODUCTION app-lock composition (fixtures/app-lock/harness.mjs lockHarness over the armed-policy FIXTURE: production never arms before
// MSGR-16.14-DESKTOP, so this proves the wiring, never a certified unlock path) subscribed as main.ts subscribes it, and, separately, by
// the powerMonitor `lock-screen` signal through the production bindPower. Only the Notification constructor, focus, platform and the
// lock signal are seams. Every negative has a positive control in the same harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lockHarness } from './fixtures/app-lock/harness.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { ALICE, aliceSays, relayPuts, shown } from './fixtures/notifications/peers.mjs';

const CANARY = 'quartz-lantern-lock-canary', SECRET = 'a-reply-typed-before-the-lock-engaged';
const GENERIC = { title: 'Messenger', body: 'New message' };
const absent = (o, ...keys) => assert.deepEqual(keys.filter((k) => Object.hasOwn(o, k)), [], `no ${keys.join(' / ')} key`);
/** A fixture with the app lock unlocked and bound, on macOS (Reply and Mark as read both offered). */
async function lockedFixture(platform = 'darwin') {
  const f = await messagesFixture({ notifications: true }), lh = lockHarness();
  await lh.begin(); f.bindAppLock(lh.app); f.setNotifyPlatform(platform);
  return { f, lh };
}
const has = async (f, text) => (await f.transcript(ALICE)).some((r) => r.text === text);

test('MSGR-16.6 AC1 locked: the app lock closes every shown notification and posts ONE silent generic replacement per chat with no actions; no text after the lock; unlocking posts nothing and never re-reveals', async () => {
  const { f, lh } = await lockedFixture();
  try {
    await aliceSays(f, `named before the lock ${CANARY}`);
    assert.deepEqual(f.handles.length, 1); assert.equal(f.handles[0].options.body, `named before the lock ${CANARY}`, 'control: shown named, with its actions');
    assert.equal(Object.hasOwn(f.handles[0].options, 'actions'), true);
    f.osNotifications.splice(0);
    lh.lock.lockNow('manual');
    assert.deepEqual([f.handles[0].closes, f.handles.length], [1, 2], 'the named one closed, ONE replacement posted');
    assert.deepEqual(f.handles[1].options, { ...GENERIC, silent: true });
    absent(f.handles[1].options, 'actions', 'hasReply', 'replyPlaceholder');
    assert.equal(JSON.stringify(f.osNotifications).includes(CANARY), false, 'nothing posted after the lock holds the text');
    await lh.lock.unlock();
    assert.equal(lh.lock.locked(), false, 'fixture: unlocked');
    assert.deepEqual([f.handles.length, f.handles[1].closes], [2, 0], 'unlocking posts nothing and closes nothing');
    assert.equal(JSON.stringify(f.handles.slice(1).map((h) => h.options)).includes(CANARY), false, 'it never re-reveals');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 locked: a lock with nothing shown posts nothing (control), and a message that ARRIVES while locked is generic (at the default level) with no actions; the next one after unlock shows its content', async () => {
  const { f, lh } = await lockedFixture();
  try {
    lh.lock.lockNow('manual');
    assert.equal(f.handles.length, 0, 'a lock with no tracked notification posts nothing');
    await aliceSays(f, `arrives locked ${CANARY}`);
    assert.deepEqual(shown(f), [GENERIC], 'level nameAndMessage, yet generic and not silent');
    absent(f.handles[0].options, 'actions', 'hasReply', 'silent');
    await lh.lock.unlock();
    await aliceSays(f, `arrives unlocked ${CANARY}`);
    const last = shown(f);
    assert.deepEqual(last.map((o) => o.body), [`arrives unlocked ${CANARY}`], 'positive control: unlocked, content and actions again');
    assert.equal(Object.hasOwn(last[0], 'hasReply'), true);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 locked reply: a reply emitted after the lock engaged sends nothing and the handle is closed, before AND after unlock; a fresh notification\'s reply sends exactly one', async () => {
  const { f, lh } = await lockedFixture();
  try {
    await aliceSays(f, 'a message to answer');
    const a1 = f.device(alice, 1), a2 = f.device(alice, 2);
    await f.reads(a1); await f.reads(a2);
    const named = f.handles[0], puts = relayPuts(f);
    lh.lock.lockNow('manual');
    named.emit('reply', SECRET); named.emit('action', 0);
    await f.settled('reply during the lock');
    assert.equal(relayPuts(f), puts, 'no request of any kind left');
    assert.deepEqual([...await f.reads(a1), ...await f.reads(a2)], [], 'Alice decrypts nothing');
    assert.equal(await has(f, SECRET), false, 'no history row with the reply text');
    assert.equal(named.closes, 1);
    await lh.lock.unlock();
    named.emit('reply', SECRET); f.handles[1].emit('reply', SECRET); // the old named handle and the generic replacement
    await f.settled('reply after unlock on the old handles');
    assert.equal(relayPuts(f), puts, 'still nothing after unlock: an old generation stays inert');
    await aliceSays(f, 'a later message');
    f.handles.at(-1).emit('reply', 'allowed now');
    await f.settled('reply on a fresh notification');
    const sent = [...await f.reads(a1)].map((d) => d.text).filter((t) => t.includes('allowed now'));
    assert.equal(sent.length, 1, 'exactly one reply reached Alice');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 locked reply: Mark as read while locked records nothing (the unread count stays); after unlock a fresh notification\'s Mark as read clears it', async () => {
  const { f, lh } = await lockedFixture();
  try {
    await aliceSays(f, 'unread one');
    const unread = async () => (await f.call('chats.status'), (await f.call('chats.list', { index: 0 })).unreadCount);
    const before = await unread();
    assert.ok(before >= 1, 'fixture: unread');
    const puts = relayPuts(f);
    lh.lock.lockNow('manual');
    f.handles[0].emit('action', 0);
    await f.settled('mark as read while locked');
    assert.deepEqual([await unread(), relayPuts(f)], [before, puts], 'neither a read state nor a sync');
    await lh.lock.unlock();
    await aliceSays(f, 'unread two');
    f.handles.at(-1).emit('action', 0);
    await f.settled('mark as read after unlock');
    assert.equal(await unread(), 0, 'positive control: the unlocked notification marks the chat read');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 screen lock: the OS lock-screen signal is a second trigger with the same effect, and unlocking the screen never re-reveals', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    await aliceSays(f, `before the screen lock ${CANARY}`);
    f.osNotifications.splice(0);
    f.setScreenLocked(true);
    assert.deepEqual([f.handles[0].closes, f.handles.length], [1, 2]);
    assert.deepEqual(f.handles[1].options, { ...GENERIC, silent: true });
    await aliceSays(f, `while the screen is locked ${CANARY}`);
    assert.deepEqual(shown(f).slice(-1), [{ ...GENERIC }], 'a new message while the screen is locked is generic');
    f.setScreenLocked(false);
    assert.equal(JSON.stringify(f.osNotifications).includes(CANARY), false, 'unlocking the screen reveals nothing');
    await aliceSays(f, 'after');
    assert.deepEqual(shown(f).map((o) => o.body), ['after'], 'control: content returns for a new message');
  } finally { await f.cleanup(); }
});
