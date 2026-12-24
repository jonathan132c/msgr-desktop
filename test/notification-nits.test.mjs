// MSGR-11.291-DESKTOP (review nits of MSGR-16.6): nit 1 a lowered content level closes what revealed more (reason `level`; nothing is
// reposted, the next message shows at the new level), nit 2 a deleted message's notification closes (`deleted`), nit 3 the notifier reads ONE listed row per message
// (the rest DECLINED), nit 4 burst coalescing DECLINED, nit 5 one OS lock seen through two triggers closes and reposts once, nit 6 the roving tab
// stop follows the clicked radio, nit 7 an unavailable answer keeps focus out of <body>. The notifier tests run over the PRODUCTION composition
// (fixtures/messages/harness.mjs composes the SAME composeNotifications main.ts calls; only the Notification constructor, focus, platform, the
// timer and the lock signal are seams); the settings tests run the real renderer script in a vm over a fake DOM that follows the browser's focus
// rules (fixtures/notifications/settings-dom.mjs; element focus STATE, not a measured Electron focus: a named gap). N* tests pin a nit and were red
// on the base; R* tests are regressions that were green before and stay green. Pre-fix red run retained as
// fixtures/notifications/retained/msgr-11-291-prefix-red.log (fixtures/notifications/prefix-red-msgr-11-291.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// Loaded tolerantly, so the retained pre-fix run (a base without these members) fails each test on its own missing behavior, not on one load error.
const notifyModule = await import('../dist/main/message-notify.js').catch(() => ({}));
import { lockHarness } from './fixtures/app-lock/harness.mjs';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { ALICE, aliceSays, bobSaysInGroup, level, pair, shown } from './fixtures/notifications/peers.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { page, status } from './fixtures/notifications/settings-dom.mjs';

const CANARY = 'quartz-lantern-nit-canary', DORA = '55555555-5555-4555-8555-555555555555';
const GENERIC = { title: 'Messenger', body: 'New message' };
const failure = 'Couldn\'t save this choice. It is unchanged.';
const src = (name) => readFile(new URL(`../src/main/${name}`, import.meta.url), 'utf8');
const live = (f) => f.handles.filter((h) => h.closes === 0);
const reasons = (f) => f.closeReasons.map((r) => r.reason);
/** The messageRef the transcript gives the (incoming) message whose text is `text`. */
const refOf = async (f, text) => (await f.transcript(ALICE)).find((r) => r.text === text).messageRef;
const deleteForMe = async (f, text) => {
  const ref = await f.ref(ALICE), messageRef = await refOf(f, text);
  assert.equal((await f.call('messages.delete', { ref, messageRef })).state, 'deleted', `fixture: ${text} deleted`);
  await f.settled('deleted');
};
/** A pending message request from Dora, added by a newer phone snapshot through the production initial-sync path. */
async function addRequest(f) {
  const snapshot = JSON.parse(vector.snapshot);
  for (const g of snapshot.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
  snapshot.conversations.push({ id: 'conv-dora', kind: 'direct', recipientAci: DORA, title: 'Dora Quinn', timerSeconds: 0, pinned: false, blocked: false, requestState: 'pending' });
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot), 'utf8'), { timestamp: vector.timestamp + 5 })));
  await f.settled('request applied');
  assert.deepEqual(f.h.chats.pending().map((p) => p.title), ['Dora Quinn'], 'fixture: a pending request');
}
const ports = (over = {}) => {
  const members = Array.from({ length: 10 }, (_, i) => ({ id: `conv-${i}`, aci: `aci-${i}`, groupId: null, timerSeconds: 0, row: { ref: `ref-${i}`, title: `Chat ${i}`, kind: 'direct' } }));
  const calls = { members: 0, member: 0 }, posted = [];
  return { members, calls, posted, ports: { members: () => { calls.members++; return members; }, pending: () => [], history: () => ({ quotable: () => ({ text: 'hi', expiresAt: null }), holds: () => true }),
    attachmentKind: () => null, names: () => new Map(), level: () => 'nameAndMessage', focused: () => false, locked: () => false, redacted: () => false,
    chatNotify: () => 'all', // MSGR-16.7-DESKTOP: the REQUIRED per-chat level port (absent reads `muted`); every chat here alerts
    platform: () => notifyModule.platformActions('linux'), supported: () => true, notify: (o) => { posted.push(o); return { close: () => undefined, on: () => undefined }; },
    send: async () => undefined, markRead: async () => undefined, surface: () => undefined, timer: () => () => undefined, now: () => 0, ...over } };
};

// ---- nit 1: a lowered content level ----
test('MSGR-11.291 N1a lowering the level to `nothing` closes the named notification (reason `level`), posts nothing new, and the old handle is inert', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    f.setNotifyPlatform('darwin');
    await aliceSays(f, `named ${CANARY}`);
    assert.deepEqual([f.handles.length, f.handles[0].options.body, Object.hasOwn(f.handles[0].options, 'hasReply')], [1, `named ${CANARY}`, true], 'control: shown named, with its reply field');
    f.osNotifications.splice(0);
    await level(f, 'nothing');
    assert.deepEqual([f.handles[0].closes, reasons(f), f.handles.length, f.osNotifications], [1, ['level'], 1, []]);
    const puts = f.puts(alice).length;
    f.handles[0].emit('reply', 'to the closed one'); f.handles[0].emit('action', 0);
    await f.settled('events on the closed handle');
    assert.equal(f.puts(alice).length, puts, 'the old handle is inert: nothing was sent');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N1b lowering the level to `name` closes the notification that carried the text (nothing reposted); at `name` a notification names the chat only, so lowering again to `nothing` closes that one too', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, `named ${CANARY}`);
    await level(f, 'name');
    assert.deepEqual([f.handles[0].closes, reasons(f), f.handles.length, live(f).length], [1, ['level'], 1, 0]);
    await aliceSays(f, `second ${CANARY}`);
    assert.deepEqual([live(f).length, live(f)[0].options], [1, { title: ALICE, body: 'New message' }], 'control: the next message shows at the new level');
    await level(f, 'nothing');
    assert.deepEqual([live(f).length, reasons(f), JSON.stringify(f.handles[1].options).includes(CANARY)], [0, ['level', 'level'], false], 'the notification shown at `name` never held the text');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N1c raising the level, the same level and a refused set close nothing (raising never re-reveals)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await level(f, 'nothing');
    await aliceSays(f, `generic ${CANARY}`);
    assert.deepEqual([f.handles.length, f.handles[0].options.body], [1, 'New message']);
    await level(f, 'name'); await level(f, 'nameAndMessage');
    assert.deepEqual([f.handles.length, f.handles[0].closes, reasons(f)], [1, 0, []], 'raising touched nothing');
    assert.deepEqual(await f.call('notifications.set', { level: 'nameAndMessage' }), { schemaVersion: 1, done: true, state: 'unchanged' });
    assert.deepEqual(await f.notes.boundary['notifications.set']({ level: 'everything' }), { schemaVersion: 1, done: false, state: 'unavailable' });
    assert.deepEqual([f.handles.length, f.handles[0].closes, reasons(f)], [1, 0, []], 'unchanged and refused sets close nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N1d lowering to `nothing` closes a message REQUEST\'s notification (it named the sender)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await addRequest(f);
    const dora = peerDevice({ aci: DORA });
    await pair(f, dora);
    f.h.clock.now += 1000;
    await f.deliver([await f.frame(dora, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: 'from a stranger' })]);
    assert.deepEqual(shown(f), [{ title: 'Dora Quinn', body: 'New message' }], 'control: the request names its sender');
    await level(f, 'nothing');
    assert.deepEqual([f.handles.map((h) => h.closes), reasons(f)], [[1], ['level']]);
  } finally { await f.cleanup(); }
});

// ---- nit 2: a deleted message ----
test('MSGR-11.291 N2a Delete for me of the shown message closes its notification (reason `deleted`) and posts nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, `to be deleted ${CANARY}`);
    assert.deepEqual([f.handles.length, f.handles[0].closes], [1, 0], 'control: shown and live');
    await deleteForMe(f, `to be deleted ${CANARY}`);
    assert.deepEqual([f.handles[0].closes, reasons(f), f.handles.length, f.notifyTimers().length], [1, ['deleted'], 1, 0]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N2b the phone\'s deleteSync of the shown message closes its notification too (reason `deleted`)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const T = await aliceSays(f, `phone deletes ${CANARY}`);
    assert.equal(f.handles[0].closes, 0, 'control: live');
    await f.h.phoneSends([events.deleteSync(f.h.clock.now, alice, T)]);
    await f.settled('phone deleted');
    assert.deepEqual([f.handles[0].closes, reasons(f), f.handles.length], [1, ['deleted'], 1]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N2c (the signal pin) main.ts\'s search `changed` calls notes.historyChanged(), beside the voice revalidation it already ran', async () => {
  const main = await src('main.ts');
  const at = main.indexOf('createMessageSearch({'), call = main.slice(at, main.indexOf('\nexport const voice', at));
  assert.match(call, /changed: \(\) => \{ voice\.revalidateSoon\(\); notes\.historyChanged\(\); \}/);
  const compose = await src('notification-compose.ts');
  assert.match(compose, /historyChanged: \(\) => messages\.historyChanged\(\)/, 'composeNotifications hands it to the message notifier');
});

// ---- nit 3: one listed row per message ----
test('MSGR-11.291 N3a with the `member` port the notifier builds ONE listed row per message (members() never called) and posts the same options as the members() path', () => {
  const withPort = ports(), without = ports();
  withPort.ports.member = (id) => { withPort.calls.member++; return withPort.members.find((m) => m.id === id) ?? null; };
  const a = notifyModule.createMessageNotifier(withPort.ports), b = notifyModule.createMessageNotifier(without.ports);
  withPort.members.forEach((m, i) => { a.received(m.id, `aci-${i}`, 1000 + i); b.received(m.id, `aci-${i}`, 1000 + i); });
  assert.deepEqual([withPort.calls.members, withPort.calls.member, without.calls.members], [0, 10, 10]);
  assert.equal(withPort.posted.length, 10); assert.deepEqual(withPort.posted, without.posted);
});

test('MSGR-11.291 N3b through the production composition, three fresh messages cost the notifier no members() build (it asks listedMember, one row each)', async () => {
  const f = await messagesFixture({ notifications: true, countChats: true });
  try {
    for (const n of [1, 2, 3]) await aliceSays(f, `fresh ${n}`);
    assert.deepEqual(shown(f).map((o) => o.body), ['fresh 1', 'fresh 2', 'fresh 3'], 'control: shown');
    assert.deepEqual([f.notifyReads.members, f.notifyReads.listedMember], [0, 3]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N3c the declined part of nit 3 (the history re-derive) is a source comment on received()', async () => {
  const source = await src('message-notify.ts');
  const received = source.slice(source.indexOf('timestamp: number, mentioned: boolean) {'), source.indexOf('lockChanged(locked: boolean) {'));
  assert.match(received, /MSGR-11\.291-DESKTOP nit 3[\s\S]*DECLINED[\s\S]*RE-DERIVED from the encrypted history on purpose/);
});

// ---- nit 4: declined ----
test('MSGR-11.291 N4 burst coalescing is DECLINED with its reason, as a source comment on post()', async () => {
  const source = await src('message-notify.ts');
  const comment = source.slice(source.lastIndexOf('/**', source.indexOf('const post = (')), source.indexOf('const post = ('));
  assert.match(comment, /MSGR-11\.291-DESKTOP nit 4 DECLINED[\s\S]*ONE notification per chat[\s\S]*debounce[\s\S]*batch-end/);
});

// ---- nit 5: one OS lock, two triggers ----
test('MSGR-11.291 N5a one OS lock reaching the notifier through BOTH triggers (the armed app lock and bindPower\'s lock-screen) closes and reposts each chat once', async () => {
  const f = await messagesFixture({ notifications: true }), lh = lockHarness();
  try {
    await lh.begin(); f.bindAppLock(lh.app); f.setNotifyPlatform('darwin');
    await aliceSays(f, `one ${CANARY}`); await bobSaysInGroup(f, `two ${CANARY}`);
    assert.equal(f.handles.length, 2, 'fixture: two chats shown');
    lh.lock.lockNow('system'); // the app lock's subscriber
    f.setScreenLocked(true); // bindPower: the same OS lock again
    assert.deepEqual([f.handles.length, reasons(f).filter((r) => r === 'locked').length, f.handles.slice(2).map((h) => h.closes)], [4, 2, [0, 0]]);
    for (const h of f.handles.slice(2)) assert.deepEqual(h.options, { ...GENERIC, silent: true });
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 N5b the replacement of a doubly-triggered lock is still the live handle: its click surfaces the window', async () => {
  const f = await messagesFixture({ notifications: true }), lh = lockHarness();
  try {
    await lh.begin(); f.bindAppLock(lh.app);
    await aliceSays(f, 'a message');
    lh.lock.lockNow('system'); f.setScreenLocked(true);
    f.handles[1].emit('click');
    assert.deepEqual([f.surfaces.length, f.handles[1].closes], [1, 0]);
  } finally { await f.cleanup(); }
});

// ---- nits 6 and 7: the settings radiogroup ----
test('MSGR-11.291 N6a after a mouse click the clicked radio is the ONE tab stop and keeps focus (not the level checked before)', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  assert.deepEqual(p.radios().map((b) => b.tabIndex), [-1, 0, -1], 'control: the checked level is the tab stop before the click');
  p.answers['notifications.status'] = status({ level: 'nothing' });
  await p.click(p.radios()[2]);
  assert.deepEqual(p.sets(), [['notifications.set', { level: 'nothing' }]]);
  assert.deepEqual(p.radios().map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true']);
  assert.deepEqual([p.radios().map((b) => b.tabIndex), p.document.activeElement === p.radios()[2]], [[-1, -1, 0], true]);
  assert.equal(p.radios().filter((b) => b.tabIndex === 0).length, 1, 'exactly one tab stop');
});

test('MSGR-11.291 N6b a re-read while a radio is focused never moves focus (the arrow keys\' roving stop survives it)', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  await p.fire(p.options, 'keydown', { key: 'ArrowDown', target: p.radios()[1] });
  assert.deepEqual([p.document.activeElement === p.radios()[2], p.radios().map((b) => b.tabIndex)], [true, [-1, -1, 0]]);
  p.answers['notifications.status'] = status({ level: 'nothing' });
  await p.reread();
  assert.deepEqual([p.document.activeElement === p.radios()[2], p.radios().map((b) => b.tabIndex), p.radios().map((b) => b.getAttribute('aria-checked'))], [true, [-1, -1, 0], ['false', 'false', 'true']]);
  p.other.focus(); await p.reread();
  assert.deepEqual([p.document.activeElement === p.other, p.radios().map((b) => b.tabIndex)], [true, [-1, -1, 0]], 'focus elsewhere: the tab stop stays on the checked level, nothing steals focus');
});

test('MSGR-11.291 N7a when the answer after a click is unavailable, focus lands on the status line that carries the note, not on <body>', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  p.answers['notifications.set'] = { schemaVersion: 1, done: false, state: 'unavailable' };
  p.answers['notifications.status'] = status({ state: 'unavailable', note: 'Main\'s note' });
  await p.click(p.radios()[2]);
  assert.deepEqual([p.options.hidden, p.radios().length, p.section.dataset.state], [true, 0, 'unavailable']);
  assert.notEqual(p.document.activeElement, p.document.body, 'focus did not drop to <body>');
  assert.deepEqual([p.document.activeElement === p.said, p.said.tabIndex, p.said.textContent], [true, -1, failure]);
  // The same answer when the status itself (not a failed save) carries main's note.
  const q = page({ answer: status({ level: 'name' }) }); await q.flush();
  q.radios()[1].focus(); q.answers['notifications.status'] = status({ state: 'unavailable', note: 'Main\'s note' });
  await q.reread();
  assert.deepEqual([q.document.activeElement === q.said, q.said.textContent], [true, 'Main\'s note']);
});

test('MSGR-11.291 N7b with focus OUTSIDE the radiogroup an unavailable re-read moves no focus', async () => {
  const p = page({ answer: status({ level: 'name' }) }); await p.flush();
  p.other.focus();
  p.answers['notifications.status'] = status({ state: 'unavailable', note: 'Main\'s note' });
  await p.reread();
  assert.deepEqual([p.document.activeElement === p.other, p.said.textContent, p.said.tabIndex], [true, 'Main\'s note', 0]);
});

// ---- regressions (green before and after) ----
test('MSGR-11.291 R1 raising the level never re-reveals a notification shown at the lower one; the NEXT message shows the raised content', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await level(f, 'name');
    await aliceSays(f, `secret ${CANARY}`);
    await level(f, 'nameAndMessage');
    assert.deepEqual([live(f).length, live(f)[0].options.body, JSON.stringify(live(f).map((h) => h.options)).includes(CANARY), reasons(f)], [1, 'New message', false, []]);
    await aliceSays(f, 'a new message');
    assert.equal(f.handles.at(-1).options.body, 'a new message', 'control: the NEXT message shows content again');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R2 a refused or unchanged set closes nothing and every answer keeps its shape', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'stays');
    assert.deepEqual(await f.call('notifications.set', { level: 'nameAndMessage' }), { schemaVersion: 1, done: true, state: 'unchanged' });
    assert.deepEqual(await f.notes.boundary['notifications.set']({ level: 'bogus' }), { schemaVersion: 1, done: false, state: 'unavailable' });
    assert.deepEqual([f.handles[0].closes, reasons(f)], [0, []]);
    assert.deepEqual(await f.call('notifications.set', { level: 'name' }), { schemaVersion: 1, done: true, state: 'saved' }, 'the saved answer\'s shape is unchanged');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R3 three texts to ONE chat still mean three posts and two `superseded` closes (no coalescing)', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    for (const n of [1, 2, 3]) await aliceSays(f, `message ${n}`);
    assert.deepEqual([f.handles.map((h) => h.closes), reasons(f)], [[1, 1, 0], ['superseded', 'superseded']]);
    assert.equal(f.handles[2].options.body, 'message 3');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R4 a disappearing message still closes `expired` on its injected timer, distinct from `deleted`, and no timer stays armed after either', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'it will vanish');
    assert.equal(f.notifyTimers().length, 1);
    f.advance(3_600_000 + 2000);
    assert.deepEqual([f.handles[0].closes, reasons(f), f.notifyTimers().length], [1, ['expired'], 0]);
    await aliceSays(f, 'a later one');
    assert.deepEqual([f.handles.length, f.notifyTimers().length], [2, 1], 'control: a later message posts and arms ONE timer again');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R5 deleting a DIFFERENT message of the same chat, or a message of another chat, keeps the shown notification', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'older one'); await aliceSays(f, 'the shown one');
    await bobSaysInGroup(f, 'in the group');
    assert.deepEqual(live(f).map((h) => h.options.body), ['the shown one', 'Someone: in the group']);
    await deleteForMe(f, 'older one');
    assert.deepEqual(live(f).map((h) => h.options.body), ['the shown one', 'Someone: in the group'], 'the shown notifications stay');
    assert.deepEqual(reasons(f), ['superseded']);
  } finally { await f.cleanup(); }
});

// Round 1 review: historyChanged() re-derived EVERY live chat on each history write (search.ts's generation bump drops its cache).
/** Hand-built history whose per-chat chatStamp the test moves; counts every derive the notifier asks for (holds / holdsMany). */
const stampedHistory = () => {
  const stamps = new Map(), gone = new Set(), asked = { derives: 0, refs: [] };
  const history = { quotable: () => ({ text: 'hi', expiresAt: null }), chatStamp: (ref) => [stamps.get(ref) ?? 0],
    holds: (ref, m) => { asked.derives++; asked.refs.push(ref); return !gone.has(m); },
    holdsMany: (ref, ms) => { asked.derives++; asked.refs.push(ref); return ms.map((m) => !gone.has(m)); } };
  return { history, stamps, gone, asked };
};
test('MSGR-11.291 R10 a history write to ONE chat re-derives only that chat: the other live chats (unchanged chatStamp) cost no derive', () => {
  const p = ports(), s = stampedHistory();
  p.ports.history = () => s.history;
  const notifier = notifyModule.createMessageNotifier(p.ports);
  p.members.forEach((m, i) => notifier.received(m.id, `aci-${i}`, 1000 + i));
  assert.equal(p.posted.length, 10, 'control: ten live chats');
  notifier.historyChanged();
  assert.equal(s.asked.derives, 10, 'control: the first drain after a post checks each chat once and keeps its stamp');
  s.asked.derives = 0; s.asked.refs = [];
  notifier.historyChanged();
  assert.deepEqual([s.asked.derives], [0], 'no chat changed: nothing re-derived');
  s.stamps.set('ref-3', 1);
  notifier.historyChanged();
  assert.deepEqual(s.asked.refs, ['ref-3'], 'only the chat whose stored segments changed is re-derived');
  notifier.historyChanged();
  assert.deepEqual(s.asked.refs, ['ref-3'], 'its new stamp is remembered: the next unrelated drain derives nothing');
});
test('MSGR-11.291 R11 a changed chat whose shown message is gone still closes `deleted`; a null stamp (store closed, doubt) re-checks', () => {
  const closed = [], p = ports({ closed: (ref, reason) => closed.push([ref, reason]) }), s = stampedHistory();
  p.ports.history = () => s.history;
  const notifier = notifyModule.createMessageNotifier(p.ports);
  p.members.slice(0, 2).forEach((m, i) => notifier.received(m.id, `aci-${i}`, 1000 + i));
  notifier.historyChanged();
  assert.deepEqual(closed, [], 'control: both held at the baseline drain');
  s.history.holds = (ref) => { s.asked.derives++; s.asked.refs.push(ref); return ref !== 'ref-0'; };
  s.history.holdsMany = (ref, ms) => { s.asked.derives++; s.asked.refs.push(ref); return ms.map(() => ref !== 'ref-0'); };
  notifier.historyChanged();
  assert.deepEqual(closed, [], 'unchanged stamps: kept without a derive');
  s.stamps.set('ref-0', 1);
  notifier.historyChanged();
  assert.deepEqual(closed, [['ref-0', 'deleted']]);
  s.history.chatStamp = () => null;
  s.asked.refs = [];
  notifier.historyChanged();
  assert.deepEqual([s.asked.refs, closed.length], [['ref-1'], 1], 'a null stamp is doubt: the chat is re-checked (still held, kept)');
});
test('MSGR-11.291 R12 the stamp skip asks holdsMany (keep false) so it never churns search.ts\'s 4-entry derive LRU; holds() is the fallback only', () => {
  const p = ports(), s = stampedHistory(), used = [];
  p.ports.history = () => s.history;
  const notifier = notifyModule.createMessageNotifier(p.ports);
  notifier.received('conv-0', 'aci-0', 1000);
  s.history.holds = () => { used.push('holds'); return true; };
  s.history.holdsMany = (ref, ms) => { used.push('holdsMany'); return ms.map(() => true); };
  notifier.historyChanged();
  assert.deepEqual(used, ['holdsMany']);
  delete s.history.holdsMany; delete s.history.chatStamp;
  notifier.historyChanged(); notifier.historyChanged();
  assert.deepEqual(used, ['holdsMany', 'holds', 'holds'], 'a hand-built port without chatStamp / holdsMany re-checks every drain through holds(), as before');
});

test('MSGR-11.291 R13 (the signal pin) over the PRODUCTION search, a write to another chat leaves the shown chat\'s chatStamp identical, and a delete in it moves it', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, 'stamped'); await aliceSays(f, 'stamped too');
    const ref = await f.ref(ALICE), same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    const before = f.h.search.chatStamp(ref);
    assert.ok(Array.isArray(before) && before.length > 2, 'control: a real per-segment stamp (record tokens supported)');
    await bobSaysInGroup(f, 'elsewhere');
    assert.ok(same(before, f.h.search.chatStamp(ref)), 'another chat\'s write keeps the stamp, so historyChanged() skips this chat');
    await deleteForMe(f, 'stamped');
    assert.ok(!same(before, f.h.search.chatStamp(ref)), 'a delete in this chat moves its stamp, so it is re-checked');
    assert.deepEqual(live(f).map((h) => h.options.body), ['stamped too', 'Someone: elsewhere'], 'the shown notifications stay');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R6 the first lock still closes every handle and posts ONE silent generic copy per chat; a message after the unlock shows content', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await aliceSays(f, `before ${CANARY}`); await bobSaysInGroup(f, `before too ${CANARY}`);
    f.setScreenLocked(true);
    assert.deepEqual([f.handles.length, f.handles.map((h) => h.closes), reasons(f)], [4, [1, 1, 0, 0], ['locked', 'locked']]);
    for (const h of f.handles.slice(2)) assert.deepEqual(h.options, { ...GENERIC, silent: true });
    f.setScreenLocked(false);
    await aliceSays(f, 'after');
    assert.equal(f.handles.at(-1).options.body, 'after');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R7 a message REQUEST still shows the sender\'s name and "New message" with no action (the member port answers null, the request path runs)', async () => {
  const f = await messagesFixture({ notifications: true, countChats: true });
  try {
    f.setNotifyPlatform('darwin');
    await addRequest(f);
    const dora = peerDevice({ aci: DORA });
    await pair(f, dora);
    f.h.clock.now += 1000;
    await f.deliver([await f.frame(dora, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: `from a stranger ${CANARY}` })]);
    const [note] = shown(f);
    assert.deepEqual(note, { title: 'Dora Quinn', body: 'New message' });
    await level(f, 'name');
    assert.deepEqual([f.handles.length, f.handles[0].closes], [1, 0], 'a request already says only the sender\'s name: `name` leaves it alone');
  } finally { await f.cleanup(); }
});

test('MSGR-11.291 R8 with no `member` port (hand-built ports) received() behaves as before, and a port answering ANOTHER chat\'s row is not trusted', () => {
  const plain = ports(), forged = ports();
  forged.ports.member = () => forged.members[7]; // always chat 7, whatever was asked
  const a = notifyModule.createMessageNotifier(plain.ports), b = notifyModule.createMessageNotifier(forged.ports);
  a.received('conv-3', 'aci-3', 1000); b.received('conv-3', 'aci-3', 1000);
  assert.deepEqual([plain.calls.members, forged.calls.members], [1, 1], 'both fell back to members().find');
  assert.deepEqual(forged.posted, plain.posted); assert.equal(forged.posted[0].title, 'Chat 3');
});

test('MSGR-11.291 R9 the radiogroup\'s keys and its ONE trusted set per click hold under the focus-following DOM', async () => {
  const p = page(); await p.flush();
  const key = (target, k) => p.fire(p.options, 'keydown', { key: k, target });
  const [a, b, c] = p.radios();
  await key(a, 'ArrowDown'); assert.equal(p.document.activeElement, b);
  await key(c, 'ArrowRight'); assert.equal(p.document.activeElement, a, 'wraps forward');
  await key(a, 'End'); assert.equal(p.document.activeElement, c); await key(b, 'Home'); assert.equal(p.document.activeElement, a);
  assert.deepEqual(p.sets(), [], 'moving never chooses');
  await p.click(c, { isTrusted: false });
  assert.deepEqual(p.sets(), [], 'a script-made click is refused');
  await p.click(c);
  assert.deepEqual(p.sets(), [['notifications.set', { level: 'nothing' }]], 'ONE set, the clicked radio\'s value');
});
