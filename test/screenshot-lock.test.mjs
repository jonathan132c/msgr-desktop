// MSGR-33.11-DESKTOP AC7 and AC8 (main side) through the production path: a peer's screenshotPolicy arrives as a real libsignal frame, the
// lock rule (screenshot-lock.ts, on the harness's default platform 'linux', where protection is unavailable) puts the direct chat in its locked
// state, and the feedback leaves ONLY as one 1:1 screenshotLock over messages.ts pinLane() to the peer's devices (never a sentSync, never
// to a group); a peer's screenshotLock arrives the same way and drives the banner screenshots.status answers. Only the network edge and the
// clock are controlled (fixtures/messages/harness.mjs); every wait is on a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageFrame } from './fixtures/messages/peers.mjs';
import { alice, groupId, messagesFixture } from './fixtures/messages/harness.mjs';

const ALICE = 'Alice Liddell', T = 1_800_000_000_000, NAME = 'Alice Liddell';
const BANNER = `${NAME} can't read this chat until they turn on Block screenshots.`;
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const lockDoc = (timestamp, locked) => ({ v: 1, kind: 'screenshotLock', timestamp, locked });
const locksOf = async (f, n) => (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'screenshotLock');
const history = async (f) => f.h.search.transcript(await f.ref(ALICE), null).messages;
/** A session from `device` without a one-time prekey (Alice's first device already used the published one). */
async function pairSecond(f, device) { const upload = await f.h.publishPrekeys(); await device.installFromUpload(f.me(), { ...upload, oneTimePreKeys: [] }, f.h.ctx.registrationId); }
async function paired() {
  const f = await messagesFixture();
  await f.pairWith(f.device(alice, 1));
  return f;
}
const deliverFrom = async (f, device, doc, options = {}) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now, ...options })]);

test('MSGR-33.12 AC3 (supersedes MSGR-33.11 AC4(d)): screenshotProtectionAvailable is false on linux and every other platform, true on darwin and win32', async () => {
  // Read through the namespace (a pre-fix base answers false for darwin / win32: the assertion is red there, not the load).
  const protection = await import('../dist/main/screenshot-protection.js').catch(() => ({}));
  for (const platform of ['linux', 'freebsd', 'aix', '']) assert.equal(protection.screenshotProtectionAvailable?.(platform), false, platform);
  for (const platform of ['darwin', 'win32']) assert.equal(protection.screenshotProtectionAvailable?.(platform), true, platform);
});

test('MSGR-33.11 AC7: a direct chat that becomes locked sends exactly ONE screenshotLock true to the peer\'s devices, none to own devices or a group; unlocking sends ONE false; a re-evaluation sends none', async () => {
  const f = await paired();
  try {
    const a1 = f.device(alice, 1);
    await f.h.phoneReads();
    await deliverFrom(f, a1, policy(T, true));
    for (const n of [1, 2]) {
      const docs = await locksOf(f, n);
      assert.equal(docs.length, 1, `Alice device ${n}: exactly one screenshotLock`);
      assert.deepEqual(docs[0], lockDoc(docs[0].timestamp, true));
    }
    assert.deepEqual((await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => JSON.stringify(d).includes('screenshotLock')), [], 'none to own devices, and never a sentSync');
    assert.equal(f.groupPuts().length, 0, 'none to any group route');
    // No change: a newer same-value policy, a reconnect (the first-evaluation sweep) and a relaunch send nothing.
    await deliverFrom(f, a1, policy(T + 10, true));
    await f.h.reconnect(); await f.settled('reconnected');
    for (const n of [1, 2]) assert.deepEqual(await locksOf(f, n), [], `no lock document for device ${n}`);
    const g = await f.relaunch(); await g.settled('relaunched');
    for (const n of [1, 2]) assert.deepEqual(await locksOf(g, n), [], 'a relaunch re-sends nothing');
    // The peer withdraws: ONE locked:false.
    await deliverFrom(g, g.device(alice, 1), policy(T + 20, false));
    for (const n of [1, 2]) {
      const docs = await locksOf(g, n);
      assert.equal(docs.length, 1); assert.deepEqual(docs[0], lockDoc(docs[0].timestamp, false));
    }
    await g.cleanup();
  } catch (error) { await f.cleanup().catch(() => undefined); throw error; }
});

test('MSGR-33.11 AC7: the first evaluation after install reports an already-locked chat once (an absent record counts as unlocked) and nothing for an unlocked one or a locked group', async () => {
  const f = await paired();
  try {
    await f.screenshots.state.update((s) => ({ ...s, peers: { [alice]: { on: true, ts: T } }, groups: { [groupId]: { on: true, revision: 3 } } }));
    await f.screenshots.lock.resume(); await f.settled('first evaluation');
    for (const n of [1, 2]) { const docs = await locksOf(f, n); assert.equal(docs.length, 1); assert.equal(docs[0].locked, true); }
    assert.equal(f.groupPuts().length, 0, 'a group locked by its flag sends no screenshotLock anywhere');
    await f.screenshots.lock.resume(); await f.settled('second evaluation');
    for (const n of [1, 2]) assert.deepEqual(await locksOf(f, n), []);
  } finally { await f.cleanup(); }
  const g = await paired();
  try {
    await g.screenshots.state.update((s) => ({ ...s, peers: { [alice]: { on: false, ts: T } } }));
    await g.screenshots.lock.resume(); await g.settled('unlocked at install');
    for (const n of [1, 2]) assert.deepEqual(await locksOf(g, n), [], 'an unlocked chat at install reports nothing');
  } finally { await g.cleanup(); }
});

test('MSGR-33.11 AC8: a screenshotLock from one of the peer\'s devices shows the banner until EVERY device\'s newest report is unlocked; an older report is ignored; no row, unread or notification; the composer still sends', async () => {
  const f = await paired();
  try {
    const a1 = f.device(alice, 1), a2 = f.device(alice, 2);
    await pairSecond(f, a2);
    const ref = await f.ref(ALICE), banner = async () => (await f.call('screenshots.status', { ref, open: '' })).banner;
    assert.equal(await banner(), '');
    const rows = (await history(f)).length, unread = (await f.call('chats.list', { index: 0 })).unreadCount;
    await deliverFrom(f, a2, lockDoc(T, true));
    assert.equal(await banner(), BANNER);
    await deliverFrom(f, a2, lockDoc(T - 5, false));                       // older: ignored
    assert.equal(await banner(), BANNER, 'an older report changes nothing');
    await deliverFrom(f, a1, lockDoc(T + 1, true));
    await deliverFrom(f, a2, lockDoc(T + 5, false));                       // newer false from device 2; device 1 still reports locked
    assert.equal(await banner(), BANNER, 'the banner stays while any device\'s newest report is locked');
    assert.equal(f.screenshots.state.read().locks[alice][2]?.locked, false);
    // Neither document is a row, an unread count or a notification, and the chat is not locked for this computer.
    assert.equal((await history(f)).length, rows); assert.equal((await f.call('chats.list', { index: 0 })).unreadCount, unread);
    assert.equal(f.osNotifications.length, 0); assert.equal((await f.call('notify.next')).found, false);
    assert.equal((await f.call('screenshots.status', { ref, open: '' })).locked, false);
    // Sending still works while the banner shows.
    f.h.clock.now += 1000;
    const before = f.puts(alice).filter((p) => p.status === 200).length;
    assert.equal((await f.call('messages.send', { ref, text: 'still-sends', quoteRef: '' })).state, 'queued');
    await f.settled('sent');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, before + 1, 'one peer PUT followed');
    await deliverFrom(f, a1, lockDoc(T + 9, false));
    assert.equal(await banner(), '', 'every device\'s newest report is unlocked: the banner is gone');
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 R7 / AC8: a screenshotLock in a group envelope changes no state', async () => {
  const f = await paired();
  try {
    const { twoWay } = await import('./fixtures/groups/disband.mjs');
    const { bob } = await import('./fixtures/messages/harness.mjs');
    const x = f.device(bob);
    await twoWay(f, x);
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: f.h.clock.now, content: await x.groupSeal(groupId, lockDoc(T, true)), groupId })]);
    assert.deepEqual(f.screenshots.state.read().locks, {});
  } finally { await f.cleanup(); }
});
