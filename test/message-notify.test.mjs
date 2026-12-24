// MSGR-16.6-DESKTOP AC1 (content modes grouped by chat) through the production receive path: real libsignal frames from Alice and Bob
// (other accounts) -> delivery session -> messages.ts authorize-before-decrypt -> record() -> the optional `messageNotify` port ->
// message-notify.ts composed by notification-compose.ts (the SAME composeNotifications main.ts calls; fixtures/messages/harness.mjs) ->
// a fake Electron Notification constructor. Only the Notification constructor, the window focus, the platform, the injected timer and
// the lock signal are seams. The content level is set through the production notifications.set over the dispatcher. Every negative
// runs beside a positive control in the same harness, so a dormant hook cannot pass (the source scan pins the wiring itself).
// Pre-fix red run retained as fixtures/notifications/retained/msgr-16-6-prefix-red.log (fixtures/notifications/prefix-red-msgr-16-6.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// Loaded tolerantly, so the retained pre-fix run (a base with no message notifier) fails each test on its own missing behavior, not on one load error.
const notifyModule = await import('../dist/main/message-notify.js').catch(() => ({}));
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { ALICE, GROUP, aliceSays, bobSaysInGroup, level, pair, saysInGroup, shown } from './fixtures/notifications/peers.mjs';

const CANARY = 'quartz-lantern-notification-canary';

test('MSGR-16.6 AC1 content: the DEFAULT level is name and message: one native notification titled with the chat and carrying the text (positive control for every other level)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    assert.deepEqual(await f.call('notifications.status'), { schemaVersion: 1, level: 'nameAndMessage', levels: 'nameAndMessage name nothing', labels: 'Name and message\nName only\nNo name or message', state: 'ready', note: '' });
    await aliceSays(f, `see you at four ${CANARY}`);
    assert.deepEqual(shown(f), [{ title: ALICE, body: `see you at four ${CANARY}` }]);
    assert.equal(f.handles.length, 1); assert.equal(f.handles[0].shown, true);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 content: each level produces its exact payload, and in `name` and `nothing` the text is nowhere in the options (a canary text)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const expected = { nameAndMessage: { title: ALICE, body: `the plan ${CANARY}` }, name: { title: ALICE, body: 'New message' }, nothing: { title: 'Messenger', body: 'New message' } };
    for (const l of ['nameAndMessage', 'name', 'nothing']) {
      await level(f, l);
      await aliceSays(f, `the plan ${CANARY}`);
      const options = shown(f);
      assert.deepEqual(options, [expected[l]], l);
      if (l !== 'nameAndMessage') assert.equal(JSON.stringify(options).includes(CANARY), false, `${l}: the text never reaches the notification`);
    }
    assert.deepEqual(await f.call('notifications.status').then((s) => s.level), 'nothing', 'the choice persisted through the dispatcher');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 content: a group text is titled with the group and "<sender>: <text>"; at `name` it says only "New message"', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    await saysInGroup(f, alice, `from the group ${CANARY}`);
    assert.deepEqual(shown(f), [{ title: GROUP, body: `${ALICE}: from the group ${CANARY}` }], 'a member the list names, by that name');
    await bobSaysInGroup(f, 'unnamed');
    assert.deepEqual(shown(f), [{ title: GROUP, body: 'Someone: unnamed' }], 'a member nothing names');
    await level(f, 'name');
    await bobSaysInGroup(f, `second ${CANARY}`);
    const options = shown(f);
    assert.deepEqual(options, [{ title: GROUP, body: 'New message' }]);
    assert.equal(JSON.stringify(options).includes(CANARY), false);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 content: an image says "Photo", any other file "File", from the sealed pointer, and a download TRANSPORT failure and a DECRYPT failure change neither word nor reveal bytes', async () => {
  const a = await attachmentsFixture({ notifications: true });
  const f = a.f;
  try {
    const a1 = f.device(alice, 1);
    await pair(f, a1);
    const send = async (doc) => { f.h.clock.now += 1000; await f.deliver([await f.frame(a1, { ...doc, timestamp: f.h.clock.now })]); await a.settled('attachment received'); return shown(f); };
    const plain = Buffer.from(`${CANARY} image bytes`);
    assert.deepEqual(await send(a.peerUpload(plain, { fileName: 'holiday-secret.png', contentType: 'image/png' })), [{ title: ALICE, body: 'Photo' }]);
    assert.deepEqual(await send(a.peerUpload(plain, { fileName: 'holiday-secret.pdf', contentType: 'application/pdf' })), [{ title: ALICE, body: 'File' }]);
    a.store.faults.get.push('refuse'); // a download TRANSPORT failure
    const transport = await send(a.peerUpload(plain, { fileName: 'holiday-secret.png', contentType: 'image/png' }));
    a.store.faults.tamper = true; // a DECRYPT failure (digest / tag)
    const decrypt = await send(a.peerUpload(plain, { fileName: 'holiday-secret.png', contentType: 'image/png' }));
    assert.deepEqual([transport, decrypt], [[{ title: ALICE, body: 'Photo' }], [{ title: ALICE, body: 'Photo' }]], 'both failures still say Photo');
    for (const o of [...transport, ...decrypt]) assert.equal(JSON.stringify(o).includes('holiday-secret') || JSON.stringify(o).includes(CANARY), false, 'no file name or byte');
    // `name` hides even the kind.
    await level(f, 'name');
    assert.deepEqual(await send(a.peerUpload(plain, { contentType: 'image/png' })), [{ title: ALICE, body: 'New message' }]);
  } finally { await a.cleanup(); }
});

test('MSGR-16.6 AC1 content: a view-once item says "New message" (never the kind or the name of the file), beside an ordinary image that says "Photo"', async () => {
  const a = await attachmentsFixture({ notifications: true });
  const f = a.f;
  try {
    const a1 = f.device(alice, 1);
    await pair(f, a1);
    const send = async (doc) => { f.h.clock.now += 1000; await f.deliver([await f.frame(a1, { ...doc, timestamp: f.h.clock.now })]); await a.settled('attachment received'); return shown(f); };
    const doc = a.peerUpload(Buffer.from('once'), { contentType: 'image/png', fileName: 'once.png' });
    assert.deepEqual(await send(doc), [{ title: ALICE, body: 'Photo' }], 'control');
    const once = a.peerUpload(Buffer.from('once'), { contentType: 'image/png', fileName: 'once.png' });
    once.attachments[0].viewOnce = true;
    assert.deepEqual(await send(once), [{ title: ALICE, body: 'New message' }]);
  } finally { await a.cleanup(); }
});

test('MSGR-16.6 AC1 group: three texts in ONE chat leave exactly one live notification (the previous one closed each time), another chat is independent', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    for (const n of [1, 2, 3]) await aliceSays(f, `message ${n} ${CANARY}`);
    assert.equal(f.handles.length, 3, 'three posts');
    assert.deepEqual(f.handles.map((h) => h.closes), [1, 1, 0], 'the two superseded ones were closed, the latest is live');
    assert.deepEqual(f.closeReasons.map((r) => r.reason), ['superseded', 'superseded']);
    assert.equal(f.handles[2].options.body, `message 3 ${CANARY}`, 'the live one carries the latest text');
    await bobSaysInGroup(f, 'another chat');
    assert.equal(f.handles.length, 4); assert.deepEqual(f.handles.map((h) => h.closes), [1, 1, 0, 0], 'a different chat never closes this one');
    assert.equal(f.handles[3].options.title, GROUP);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 group: at most 32 chats keep a live notification (the oldest is closed), over the policy module itself', () => {
  const closed = [], posted = [];
  const members = Array.from({ length: 33 }, (_, i) => ({ id: `conv-${i}`, aci: `aci-${i}`, groupId: null, timerSeconds: 0, row: { ref: `ref-${i}`, title: `Chat ${i}`, kind: 'direct' } }));
  const n = notifyModule.createMessageNotifier({ members: () => members, pending: () => [], history: () => ({ quotable: () => ({ text: 'hi', expiresAt: null }), holds: () => true }), attachmentKind: () => null, names: () => new Map(),
    level: () => 'nameAndMessage', chatNotify: () => 'all', focused: () => false, locked: () => false, redacted: () => false, platform: () => notifyModule.platformActions('linux'), supported: () => true,
    notify: (o) => { posted.push(o); const handle = { close: () => closed.push(o.title), on: () => undefined }; return handle; },
    send: async () => undefined, markRead: async () => undefined, surface: () => undefined, timer: () => () => undefined, now: () => 0 });
  members.forEach((m, i) => n.received(m.id, `aci-${i}`, 1000 + i));
  assert.equal(posted.length, 33); assert.deepEqual(closed, ['Chat 0'], 'the 33rd chat closed the oldest one');
  n.received('conv-5', 'aci-5', 5000);
  assert.deepEqual(closed, ['Chat 0', 'Chat 5'], 'a newer message in a tracked chat replaces its own notification, not another');
});

test('MSGR-16.6 AC1 group: a notification superseded by a newer message is inert: a reply on it sends nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    await aliceSays(f, 'first'); await aliceSays(f, 'second');
    const before = f.puts(alice).length;
    f.handles[0].emit('reply', 'to the superseded one'); f.handles[0].emit('action', 0);
    await f.settled('superseded events');
    assert.equal(f.puts(alice).length, before, 'no PUT to Alice');
    f.handles[1].emit('reply', 'to the live one'); // positive control: the live handle works
    await f.settled('live reply');
    assert.equal(f.puts(alice).length > before, true, 'the live notification\'s reply was sent');
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 expiry: a shown message with a disappearing timer closes its notification at its expiry on the injected timer, distinct from a supersede close', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'it will vanish'); // Alice\'s retained synced chat carries a 1 h timer
    assert.equal(f.notifyTimers().length, 1, 'ONE cancellable timer armed');
    assert.equal(f.handles[0].closes, 0);
    f.advance(3_600_000 - 1500);
    assert.equal(f.handles[0].closes, 0, 'not yet');
    f.advance(2000);
    assert.deepEqual([f.handles[0].closes, f.closeReasons.at(-1)?.reason, f.notifyTimers().length], [1, 'expired', 0]);
    // A later message in the same chat supersedes and cancels the previous timer (an explicit close is another reason).
    await aliceSays(f, 'one'); await aliceSays(f, 'two');
    assert.deepEqual([f.notifyTimers().length, f.closeReasons.at(-1)?.reason], [1, 'superseded']);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 surfaces: the window FOCUSED posts no OS notification, and an OS without notification support never constructs one; each beside a positive control', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.notifyWindow.focused = true;
    await aliceSays(f, 'while you are looking');
    assert.deepEqual([f.handles.length, f.osNotifications.length], [0, 0], 'focused: nothing');
    f.notifyWindow.focused = false; f.setNotifySupported(false);
    await aliceSays(f, 'unsupported');
    assert.equal(f.handles.length, 0, 'isSupported() false: the constructor is never called');
    f.setNotifySupported(true);
    await aliceSays(f, 'control');
    assert.deepEqual(shown(f).map((o) => o.body), ['control']);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 freshness: a duplicate of a recorded message (a second guid, the same author and time) and a reaction raise no second message notification', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.h.clock.now += 1000;
    const a1 = f.device(alice, 1), T = f.h.clock.now;
    await pair(f, a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'only once'))]);
    await f.deliver([await f.frame(a1, textDoc(T, 'only once'))]);
    assert.deepEqual(shown(f), [{ title: ALICE, body: 'only once' }], 'exactly one');
    await f.deliver([await f.frame(a1, { v: 1, kind: 'reaction', timestamp: T + 5, targetTimestamp: T, targetAuthorAci: alice, emoji: '👍', remove: false })]);
    assert.deepEqual(f.osNotifications, [], 'a reaction to the peer\'s own message notifies nobody (and no message notification)');
    await aliceSays(f, 'a different one'); // control: a fresh message still notifies
    assert.deepEqual(shown(f).map((o) => o.body), ['a different one']);
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 wiring (the signal pin): main.ts passes `messageNotify` to the message path and composes notifications through composeNotifications', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const compose = main.slice(main.indexOf('function composeMessages()'), main.indexOf('// Encrypted attachments (MSGR-14.10-DESKTOP)'));
  assert.match(compose, /messageNotify: \(c, a, t, m\) => notes\.messages\.received\(c, a, t, m\)/, 'composeMessages passes the optional port');
  assert.match(main, /const notes = composeNotifications\(\{/);
  assert.match(main, /appLock\.subscribe\(\(on\) => \{ protection\.appLocked\(on\); notes\.lockChanged\(on\); \}\)/, 'the app lock reaches the notifier');
  assert.match(main, /notes\.bindPower\(powerMonitor\)/, 'the OS screen lock reaches the notifier');
  assert.match(main, /\.\.\.notes\.boundary/, 'the capabilities are served');
  assert.equal(/reactionNotes/.test(main), false, 'no leftover pre-move composition');
  const messages = await readFile(new URL('../src/main/messages.ts', import.meta.url), 'utf8');
  assert.match(messages, /recordConversationActivity\(conversationId, \{[^\n]*\}\); ports\.messageNotify\?\.\(conversationId, author, timestamp, mention\);/, 'record() hands over a fresh message after its activity write, with its valid-mention bit (MSGR-16.7)');
  assert.match(messages, /mentioned: \(before\?\.mentioned \?\? false\) \|\| mention/, 'the chat\'s @ is set by a valid mention only');
  assert.match(messages, /verdict\.group !== null && mentionsMe\(doc, r\.ctx\.aci\)/, 'a mention counts in a GROUP envelope only, from the decrypted document');
});
