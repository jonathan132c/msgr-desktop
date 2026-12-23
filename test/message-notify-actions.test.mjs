// MSGR-16.6-DESKTOP AC2 (Reply / Mark as read) through the production receive and send paths (see message-notify.test.mjs): a notification's
// action event is what the OS would send (fixtures/messages/harness.mjs FakeNotification.emit), and it reaches the SAME messages.send and
// receipts.markRead the renderer uses; what leaves this computer is read back by decrypting it on the peer's device. Only the Notification
// constructor, the platform, focus and the clock are seams. Every negative has a positive control in the same harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { ALICE, GROUP, aliceSays, bobSaysInGroup, pair, relayPuts, shown } from './fixtures/notifications/peers.mjs';

const REPLY = 'quartz-lantern-reply-text', DORA = '55555555-5555-4555-8555-555555555555';
const privacy = (timestamp, readReceipts) => ({ v: 1, kind: 'privacySync', timestamp, readReceipts, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0 });
/** The documents `device` decrypted from what this computer sent it since the last call, parsed. */
const docsAt = async (f, device) => (await f.reads(device)).map((d) => JSON.parse(d.text));
const textsAt = async (f, device) => (await docsAt(f, device)).filter((d) => d.kind === 'text');
const unread = async (f, title) => {
  const s = await f.call('chats.status');
  for (let index = 0; index < s.rows; index++) { const row = await f.call('chats.list', { index }); if (row.title === title) return row.unreadCount; }
  throw new Error(`no listed chat ${title}`);
};
/** Drains what Alice's two devices read so far, so the next read shows only what an action sent. */
const drain = async (f) => { for (const n of [1, 2]) await f.reads(f.device(alice, n)); await f.h.phoneReads(); };
const keysOf = (o) => Object.keys(o).sort();

test('MSGR-16.6 AC2 platform: macOS offers a reply field and Mark as read, Windows only the button, Linux and an unknown OS NOTHING (no `actions`, no `hasReply`, not an empty or disabled one)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const expected = { darwin: { title: ALICE, body: 'hello', hasReply: true, replyPlaceholder: 'Reply', actions: [{ type: 'button', text: 'Mark as read' }] },
      win32: { title: ALICE, body: 'hello', actions: [{ type: 'button', text: 'Mark as read' }] }, linux: { title: ALICE, body: 'hello' }, freebsd: { title: ALICE, body: 'hello' } };
    for (const [platform, options] of Object.entries(expected)) {
      f.setNotifyPlatform(platform);
      await aliceSays(f, 'hello');
      const got = shown(f);
      assert.deepEqual(got, [options], platform);
      assert.deepEqual(keysOf(got[0]), keysOf(options), `${platform}: exactly these keys`);
      if (platform === 'linux' || platform === 'freebsd') for (const k of ['actions', 'hasReply', 'replyPlaceholder']) assert.equal(Object.hasOwn(got[0], k), false, `${platform}: no ${k} property`);
    }
    f.setNotifySupported(false);
    const before = f.handles.length;
    await aliceSays(f, 'unsupported OS');
    assert.equal(f.handles.length, before, 'Notification.isSupported() false: no constructor call');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 once and correct chat: a Reply on one chat\'s notification sends exactly ONE text to THAT chat\'s peer and nothing to another; a second event on the spent handle sends nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    await aliceSays(f, 'question for Alice'); await bobSaysInGroup(f, 'question for the group');
    const [forAlice, forGroup] = [f.handles.find((h) => h.options.title === ALICE), f.handles.find((h) => h.options.title === GROUP)];
    assert.ok(forAlice && forGroup, 'fixture: both chats were notified');
    await drain(f);
    forAlice.emit('reply', `  ${REPLY}  `);
    await f.settled('reply sent');
    const sent = [...await textsAt(f, f.device(alice, 1))].filter((d) => d.body === REPLY);
    assert.equal(sent.length, 1, 'exactly one text reached Alice, trimmed, decrypted on her device');
    assert.equal(f.groupPuts().length, 0, 'nothing went to the other chat');
    assert.equal(forAlice.closes, 1, 'the notification closed');
    assert.equal(forGroup.closes, 0, 'the other chat\'s notification is untouched');
    const puts = relayPuts(f);
    forAlice.emit('reply', 'again'); forAlice.emit('action', 0);
    await f.settled('spent handle');
    assert.equal(relayPuts(f), puts, 'a second event on a spent handle is inert');
    const aliceUnread = await unread(f, ALICE);
    assert.ok(await unread(f, GROUP) >= 1, 'fixture: the group has unread messages');
    forGroup.emit('action', 0); // positive control: the other chat\'s own handle still works (Mark as read of a group clears its unread count)
    await f.settled('group read');
    assert.equal(await unread(f, GROUP), 0);
    assert.equal(await unread(f, ALICE), aliceUnread, 'Alice\'s unread count is untouched by the group\'s action');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 Mark as read: records read once and clears the unread count; the target is the chat captured when the notification was posted', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('win32');
    const T = await aliceSays(f, 'to be read');
    await bobSaysInGroup(f, 'someone else\'s chat');
    const n = f.handles.find((h) => h.options.title === ALICE);
    await drain(f);
    n.emit('action', 0); n.emit('action', 0);
    await f.settled('marked read');
    assert.equal(await unread(f, ALICE), 0);
    assert.ok(await unread(f, GROUP) >= 1, 'another chat is untouched');
    const syncs = (await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => d.kind === 'readSync');
    assert.deepEqual(syncs.map((d) => d.timestamps), [[T]], 'exactly ONE own-device readSync, naming exactly that chat\'s message');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 receipts: with read receipts OFF Mark as read syncs the phone but sends Alice no read receipt; with them ON exactly one', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('win32');
    const T = await aliceSays(f, 'first');
    await drain(f);
    f.handles[0].emit('action', 0);
    await f.settled('read, receipts off');
    assert.deepEqual([...await docsAt(f, f.device(alice, 1)), ...await docsAt(f, f.device(alice, 2))].filter((d) => d.kind === 'receipt' && d.type === 'read'), [], 'no read receipt to the peer');
    assert.equal((await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => d.kind === 'readSync').length, 1, 'the phone still hears of the read');
    // The synced setting turns on (the phone's privacySync): the next read tells Alice, exactly once.
    await f.h.phoneSends([privacy(f.h.clock.now + 5000, true)]);
    const T2 = await aliceSays(f, 'second');
    await drain(f);
    f.handles.at(-1).emit('action', 0);
    await f.settled('read, receipts on');
    const receipts = [...await docsAt(f, f.device(alice, 1))].filter((d) => d.kind === 'receipt' && d.type === 'read');
    assert.deepEqual(receipts.map((d) => d.timestamps), [[T2]], 'ONE read receipt naming only the newly read message');
    assert.ok(T < T2);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 requests: a message REQUEST notifies with no actions, and forged reply / action events on it send, record and accept nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    // A newer phone snapshot (merged by conversation id) adds Dora's PENDING direct request, through the production initial-sync path.
    const snapshot = JSON.parse(vector.snapshot);
    for (const g of snapshot.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    snapshot.conversations.push({ id: 'conv-dora', kind: 'direct', recipientAci: DORA, title: 'Dora Quinn', timerSeconds: 0, pinned: false, blocked: false, requestState: 'pending' });
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot), 'utf8'), { timestamp: vector.timestamp + 5 })));
    await f.settled('request applied');
    assert.deepEqual(f.h.chats.pending().map((p) => p.title), ['Dora Quinn'], 'fixture: a pending request');
    // Control first: Alice's ordinary chat offers the actions.
    await aliceSays(f, 'a friend');
    assert.equal(Object.hasOwn(shown(f)[0], 'actions'), true, 'control');
    const dora = peerDevice({ aci: DORA });
    await pair(f, dora);
    f.h.clock.now += 1000;
    await f.deliver([await f.frame(dora, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: `hello from a stranger ${REPLY}` })]);
    const [note] = shown(f), handle = f.handles.at(-1);
    assert.deepEqual(note, { title: 'Dora Quinn', body: 'New message' }, 'the sender\'s name and "New message", never the text');
    for (const k of ['actions', 'hasReply', 'replyPlaceholder']) assert.equal(Object.hasOwn(note, k), false, `no ${k}`);
    const puts = relayPuts(f), pending = f.h.chats.pending().length, count = await unread(f, ALICE);
    handle.emit('reply', 'forged'); handle.emit('action', 0); handle.emit('action', 1);
    await f.settled('forged events');
    assert.deepEqual([relayPuts(f), f.h.chats.pending().length, await unread(f, ALICE), f.handles.length], [puts, pending, count, f.handles.length], 'nothing sent, accepted or recorded');
    assert.equal(f.h.chats.members().some((m) => m.aci === DORA), false, 'still not an accepted chat');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 requests: a chat that stops being a listed chat between the post and the action refuses it (re-derived at action time), sending nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    await aliceSays(f, 'before it becomes a request');
    const snapshot = JSON.parse(vector.snapshot);
    for (const g of snapshot.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    snapshot.conversations = snapshot.conversations.map((c) => (c.recipientAci === alice ? { ...c, requestState: 'pending' } : c));
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot), 'utf8'), { timestamp: vector.timestamp + 6 })));
    await f.settled('alice is now a request');
    assert.equal(f.h.chats.members().some((m) => m.aci === alice), false, 'fixture: no longer a listed chat');
    await drain(f);
    const puts = relayPuts(f);
    f.handles[0].emit('reply', REPLY);
    await f.settled('refused');
    assert.deepEqual([relayPuts(f), f.handles[0].closes], [puts, 1], 'nothing sent and the notification closed');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 reply text: an empty or whitespace-only reply, and one over the 4096-character limit, send nothing and close the notification', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    for (const bad of ['', '   \n ', 'x'.repeat(4097)]) {
      await aliceSays(f, 'answer me'); await drain(f);
      const puts = relayPuts(f), n = f.handles.at(-1);
      n.emit('reply', bad);
      await f.settled('bad reply');
      assert.deepEqual([relayPuts(f), n.closes], [puts, 1], `${bad.length} chars: dropped`);
    }
    await aliceSays(f, 'answer me again'); await drain(f);
    f.handles.at(-1).emit('reply', 'x'.repeat(4096)); // positive control: exactly the limit is sent
    await f.settled('limit reply');
    assert.equal((await textsAt(f, f.device(alice, 1))).filter((d) => d.body === 'x'.repeat(4096)).length, 1);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 click: a click only surfaces the window (sends and records nothing), and only on the chat\'s live notification', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('linux');
    await aliceSays(f, 'one'); await aliceSays(f, 'two'); await drain(f);
    const puts = relayPuts(f), count = await unread(f, ALICE);
    f.handles[0].emit('click'); // superseded: inert
    assert.equal(f.surfaces.length, 0);
    f.handles[1].emit('click');
    assert.equal(f.surfaces.length, 1, 'the live notification surfaces the window');
    await f.settled('click');
    assert.deepEqual([relayPuts(f), await unread(f, ALICE), f.handles[1].closes], [puts, count, 0], 'nothing sent, read or closed by a click');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC2 in-app: reading the chat in the app (messages.read) closes its notification, and a wiped group\'s notifications are cancelled through the same notifier', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'read me in the window');
    await bobSaysInGroup(f, 'a group message');
    const [forAlice, forGroup] = [f.handles.find((h) => h.options.title === ALICE), f.handles.find((h) => h.options.title === GROUP)];
    await f.call('messages.read', { chatRef: await f.ref(ALICE) });
    await f.settled('read in the app');
    assert.deepEqual([forAlice.closes, forGroup.closes, f.closeReasons.at(-1)?.reason], [1, 0, 'read']);
    f.notes.cancel([await f.ref(GROUP)]);
    assert.deepEqual([forGroup.closes, f.closeReasons.at(-1)?.reason], [1, 'cancelled']);
    const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
    assert.match(main, /cancel: \(refs\) => notes\.cancel\(refs\)/, 'main.ts wires the group wipe to the notifier');
    assert.match(main, /messagesBoundary\(\(\) => messages, notes\.receipts\(\(\) => receipts\)\)/, 'and the in-app read to the same notifier');
  } finally { await f.cleanup(); }
});
