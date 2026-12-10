// MSGR-20.3-DESKTOP: message sounds through the production renderer. The verbatim ui.js + chats.js + search.js + transcript.js
// (+ compose.js, + multichat.js) + sounds.js run in one vm context (fixtures/chats/chats-ui.mjs, sounds.js added last by
// fixtures/sounds/sounds-ui.mjs with a fake Audio constructor and the window's focus), answered through the production
// dispatcher by either the REAL message path (fixtures/messages/harness.mjs: a peer's text decrypted by messages.ts, which
// records it in the history and adds one to its chat's unread count; messages.send; receipts) or, for the multi-chat
// columns, the same two production writers (search.ts recordMessageHistory + chats.ts recordConversationActivity) over the
// MSGR-13.10 transcript fixture. Time is controlled: one second() = every armed timer fired once (the polls and sounds.js's
// quiet window) and every answer landed; withinSecond() runs the polls again with the quiet window still open. Each wait is
// on the effect's own signal (#chat-rows data-state per poll answer, #transcript data-load / data-refreshed, #composer
// data-sends), bounded and named. The messages harness's peer is "Alice"; the story's "Mara" is any peer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { composeFolders } from './fixtures/folders/state.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { files, markRead, open, second, toggleSoundMute, unread, withSounds } from './fixtures/sounds/sounds-ui.mjs';
import { ids, loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell', MARA = 'Mara Okafor', PRIYA = 'Priya Lal';
const none = Object.freeze({ notification: 0, incoming: 0, outgoing: 0 });

/** The production UI over the real message path, with sounds.js last. */
async function ui(f, { focused = true, bridge = f, folders = false } = {}) {
  const folderState = folders ? composeFolders(f.h) : null;
  const routed = folderState ? { call: (channel, payload) => channel.startsWith('chats.folder')
    ? folderState.call(channel, payload) : bridge.call(channel, payload) } : bridge;
  const view = await loadSearchUi(routed, { composer: true, folders });
  assert.ok(view.composeLoaded, 'compose.js ran');
  await view.rendered(1);
  if (folders) await view.until(() => view.by('folder-tabs').dataset.state === 'linked', 'the production folder menu is ready');
  await withSounds(view, { focused });
  assert.ok(view.soundsLoaded, 'sounds.js ran');
  return view;
}
/** Alice's first device, with a session to this computer; receive(texts) delivers each as one decrypted text. */
async function peer(f) {
  const a1 = f.device(alice, 1);
  await f.pairWith(a1);
  let n = 0;
  // Sealed one after another (each moves the sender's ratchet), then pushed together.
  const receive = async (...texts) => { const frames = []; for (const text of texts) frames.push(await f.frame(a1, textDoc(f.h.clock.now - 10_000 + ++n, text))); await f.deliver(frames); };
  return { a1, receive };
}
/** A received text as messages.ts writes it: the history, then one more unread on its chat (the transcript fixture). */
const arrive = async (f, conversationId, text) => {
  await f.receive(text, conversationId);
  await bump(f, conversationId);
};
/** One more unread on the chat (chats.ts recordConversationActivity, as messages.ts adds it). */
const bump = async (f, conversationId) => {
  const was = f.chats.activity(conversationId);
  await f.chats.recordConversationActivity(conversationId, { at: f.clock.now, unreadCount: (was?.unreadCount ?? 0) + 1, mentioned: false });
};

test('MSGR-20.3 AC1 focused, chat list showing: a message from the peer plays message_incoming exactly once and notification never; launch plays nothing', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f);
    assert.deepEqual(view.audios.map((a) => [a.src, a.preload]).sort(), [[files.incoming, 'auto'], [files.outgoing, 'auto'], [files.notification, 'auto']],
      'the three bundled files preloaded once each, by relative URL');
    await second(view); await second(view);
    assert.deepEqual(view.played(), none, 'the first answer is the baseline: launch and idle polls play nothing');
    const p = await peer(f);
    await p.receive('are you there?');
    await second(view);
    assert.equal(unread(view, ALICE), '1', 'the row shows the arrival');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
    await second(view); await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'later polls replay nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC1 sounds subscribed before the first list answer silently baseline existing unread messages', async () => {
  const f = await messagesFixture();
  let view, releaseList;
  const firstList = new Promise((resolve) => { releaseList = resolve; });
  try {
    const p = await peer(f);
    await p.receive('already unread at launch', 'also unread at launch');
    // Hold the first real list request until sounds.js is observing it, as on a deferred-script startup.
    const bridge = { call: async (channel, payload) => {
      if (channel === 'chats.status') await firstList;
      return f.call(channel, payload);
    } };
    view = await loadSearchUi(bridge, { composer: true });
    await withSounds(view);
    assert.ok(view.soundsLoaded, 'sounds.js subscribed before the list answered');
    assert.equal(view.signals.rows.length, 0, 'the first list answer is still held');
    assert.deepEqual(view.played(), none);
    releaseList();
    await view.rendered(1); await view.idle();
    assert.equal(unread(view, ALICE), '2', 'the production list contains the existing unread messages');
    assert.deepEqual(view.played(), none, 'the first answer is a silent baseline even with unread messages');
    await second(view);
    assert.deepEqual(view.played(), none, 'unchanged unread counts stay silent');
    await p.receive('a new arrival after the first answer');
    await second(view);
    assert.equal(unread(view, ALICE), '3');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'the later arrival still plays once');
  } finally {
    releaseList();
    if (view) await view.idle();
    await f.cleanup();
  }
});

test('MSGR-20.3 AC1 a failed list poll preserves the unread baseline; its recovery announces only the new arrival', async () => {
  const f = await messagesFixture();
  let failPoll = false;
  const bridge = { call: (channel, payload) => channel === 'chats.status' && failPoll
    ? Promise.reject(new Error('status unavailable')) : f.call(channel, payload) };
  try {
    const p = await peer(f);
    await p.receive('already unread');
    const view = await ui(f, { bridge });
    assert.equal(unread(view, ALICE), '1');
    assert.deepEqual(view.played(), none);
    failPoll = true;
    await p.receive('arrived during the failed poll');
    await second(view);
    assert.equal(view.rows.dataset.state, 'unavailable');
    assert.equal(unread(view, ALICE), '1', 'the last successful snapshot remains');
    assert.deepEqual(view.played(), none, 'a failed poll is silent');
    failPoll = false;
    await second(view);
    assert.equal(unread(view, ALICE), '2');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'recovery compares with the last good baseline');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'unchanged recovered polls replay nothing');
  } finally { await f.cleanup(); }
});

for (const focused of [true, false]) {
  test(`MSGR-20.3 AC${focused ? '1' : '2'} Mark as read then a new text before the next poll plays once ${focused ? 'focused' : 'unfocused'}, even at the same unread total`, async () => {
    const f = await messagesFixture();
    try {
      const p = await peer(f);
      await p.receive('unread before the sound baseline');
      const view = await ui(f, { folders: true });
      await second(view);
      assert.equal(unread(view, ALICE), '1');
      assert.deepEqual(view.played(), none, 'the existing unread message was silently baselined');
      const polls = view.signals.rows.length;
      await markRead(view, ALICE);
      assert.equal(f.h.chats.activity('conv-alice').unreadCount, 0, 'the production read really cleared unread');
      assert.deepEqual(view.played(), none, 'Mark as read itself is silent');
      view.setFocus(focused);
      await p.receive('new text between the read and the next poll');
      assert.equal(f.h.chats.activity('conv-alice').unreadCount, 1, 'a distinct text restored the previous unread total');
      assert.equal(view.signals.rows.length, polls, 'no list poll exposed the intermediate zero');
      assert.equal(unread(view, ALICE), '1', 'the old unread badge still shows');
      await second(view);
      const expected = focused ? { notification: 0, incoming: 1, outgoing: 0 } : { notification: 1, incoming: 0, outgoing: 0 };
      assert.equal(unread(view, ALICE), '1', 'the next real list answer has the same unread total');
      assert.deepEqual(view.played(), expected, 'the new arrival still gets exactly its focus-routed sound');
      await second(view); await second(view);
      assert.deepEqual(view.played(), expected, 'unchanged polls never replay it');
      await markRead(view, ALICE);
      await second(view);
      assert.equal(unread(view, ALICE), null, 'a later successful read without a new arrival clears the badge');
      assert.deepEqual(view.played(), expected, 'a read and its zero-unread poll stay silent');
    } finally { await f.cleanup(); }
  });
}

test('MSGR-20.3 AC1 a rejected menu read keeps the unread baseline and announces only a later new text', async () => {
  const f = await messagesFixture();
  const bridge = { call: (channel, payload) => channel === 'messages.read'
    ? Promise.reject(new Error('read unavailable')) : f.call(channel, payload) };
  try {
    const p = await peer(f);
    await p.receive('still unread when the read is refused');
    const view = await ui(f, { folders: true, bridge });
    await markRead(view, ALICE, 'read-refused');
    await second(view);
    assert.equal(unread(view, ALICE), '1');
    assert.deepEqual(view.played(), none, 'refusing the read cannot turn an old unread message into a new arrival');
    await p.receive('a new text after the refused read');
    await second(view);
    assert.equal(unread(view, ALICE), '2');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC1 a completed read resets its original chat even if another chat menu opened during the round trip', async () => {
  const f = await messagesFixture();
  let view, releaseRead, readEntered;
  const heldRead = new Promise((resolve) => { releaseRead = resolve; });
  const entered = new Promise((resolve) => { readEntered = resolve; });
  const bridge = { call: async (channel, payload) => {
    const answer = await f.call(channel, payload);
    if (channel === 'messages.read') { readEntered(); await heldRead; }
    return answer;
  } };
  try {
    const p = await peer(f);
    await p.receive('unread in the original menu target');
    view = await ui(f, { folders: true, bridge });
    const row = view.row(ALICE), menu = view.by('row-menu'), before = menu.dataset.acted;
    row.dispatch('contextmenu', { isTrusted: true });
    view.by('row-menu-read').dispatch('click', { isTrusted: true });
    await within(entered, 'the original chat read completed in main');
    const other = view.row('Note to Self');
    other.dispatch('contextmenu', { isTrusted: true });
    await view.until(() => !menu.hidden && menu.dataset.ref === other.dataset.ref, 'a different chat menu opened before the read answer');
    releaseRead();
    await view.until(() => menu.dataset.acted !== before, 'the original read answer reached its menu signal');
    await view.idle();
    assert.equal(menu.dataset.action, 'read-done');
    assert.equal(menu.dataset.actionRef, row.dataset.ref, 'the completed action retains its target');
    assert.equal(menu.dataset.ref, other.dataset.ref, 'the currently open menu targets another chat');
    assert.deepEqual(view.played(), none);
    await p.receive('new text in the original chat before the next poll');
    await second(view);
    assert.equal(unread(view, ALICE), '1');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'only the original chat baseline was reset');
    await second(view); await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'later polls stay silent');
  } finally {
    releaseRead();
    if (view) await view.idle();
    await f.cleanup();
  }
});

test('MSGR-20.3 AC1 the peer\'s chat open (active, marked read as it shows): a message plays message_incoming exactly once', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), p = await peer(f);
    await open(view, ALICE);
    await second(view);
    await p.receive('in the open chat');
    await second(view);
    const t = view.by('transcript');
    assert.ok(t.children.some((n) => n.className === 'msg' && n.textContent.includes('in the open chat')), 'the transcript shows it');
    await second(view); await second(view);
    assert.equal(unread(view, ALICE), null, 'the open chat was marked read');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'one sound, though the transcript and the badge both saw it');
  } finally { await f.cleanup(); }
});

for (const transition of ['switch chats', 'hide the window']) {
  test(`MSGR-20.3 AC1 a message read before the badge poll cannot silence a distinct arrival after ${transition}`, async () => {
    const f = await messagesFixture();
    let view, readGate = null, releaseRead = null, readDone = false;
    // Control only the poll order: the list snapshot must be derived AFTER the production messages.read cleared A.
    // No row attributes or dispatcher answers are fabricated, and the gate opens on the read answer, never a sleep.
    const bridge = { call: async (channel, payload) => {
      if (channel === 'chats.status' && readGate !== null) await readGate;
      const answer = await f.call(channel, payload);
      if (channel === 'messages.read' && releaseRead !== null) {
        readDone = answer.done === true;
        releaseRead(); releaseRead = null; readGate = null;
      }
      return answer;
    } };
    try {
      view = await ui(f, { bridge });
      const p = await peer(f);
      await open(view, ALICE);
      await second(view);
      await p.receive('A: rendered and read before its badge is polled');
      readGate = new Promise((resolve) => { releaseRead = resolve; });
      await second(view);
      assert.equal(readDone, true, 'the real markRead completed before the held list poll');
      assert.equal(unread(view, ALICE), null, 'the list never saw A as unread');
      assert.ok(view.by('transcript').children.some((n) => n.className === 'msg' && n.textContent.includes('A: rendered')));
      assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
      assert.equal(view.elapseSoundWindow(), 1, 'A\'s one-second sound window expires before B arrives; list polls stay delayed');
      if (transition === 'switch chats') {
        const other = Array.from(view.rows.children).find((r) => r.dataset.title !== ALICE);
        assert.ok(other, 'another production chat is listed');
        await open(view, other.dataset.title);
      } else {
        view.setFocus(false); view.setHidden(true);
      }
      await p.receive('B: a distinct later arrival');
      // This list answer is still within the former badge-debt lifetime, but B arrived after A's quiet window expired.
      await second(view);
      assert.equal(unread(view, ALICE), '1', 'B is unread in the production list');
      assert.deepEqual(view.played(), transition === 'switch chats'
        ? { notification: 0, incoming: 2, outgoing: 0 }
        : { notification: 1, incoming: 1, outgoing: 0 }, 'B gets its own sound instead of consuming A\'s stale badge debt');
    } finally {
      releaseRead?.();
      if (view) await view.idle();
      await f.cleanup();
    }
  });
}

test('MSGR-20.3 AC1 five messages within one second play ONE sound; the next second plays again', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), p = await peer(f);
    await second(view);
    await p.receive('1', '2', '3', '4', '5');
    await second(view);
    assert.equal(unread(view, ALICE), '5');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'a drain of five: one sound');
    // Inside the same second (the polls ran again before the quiet window passed): another arrival is silent.
    await p.receive('6');
    await second(view, () => view.withinSecond());
    assert.equal(unread(view, ALICE), '6');
    assert.equal(view.played().incoming, 1, 'still one sound inside the window');
    // Positive control: once the second has passed, an arrival plays again.
    await second(view);
    await p.receive('7');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 2, outgoing: 0 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC1 the peer\'s chat open in a multi-chat column (a preview): message_incoming once; its hand-back replays nothing', async () => {
  const f = await multiTranscriptFixture();
  try {
    const view = await loadMultiTranscriptUi(f);
    await withSounds(view);
    await view.open(MARA);
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    assert.ok(view.column(MARA) !== view.conversation, 'Mara is a preview column');
    await second(view);
    assert.deepEqual(view.played(), none);
    await arrive(f, ids.mara, 'into the Mara column');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
    // Activating Mara hands its kept transcript back; the re-derive then shows the message the badge already announced.
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back');
    assert.equal(view.signals.transcript.at(-1).state, 'kept');
    for (let i = 0; i < 4; i++) await second(view);
    assert.ok(view.t.children.some((x) => x.className === 'msg' && x.textContent.includes('into the Mara column')), 'the re-derive shows it');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'the hand-back and its re-derive play nothing');
    // Positive control: a new message into the now active Mara column plays once.
    await arrive(f, ids.mara, 'into the active column');
    await second(view); await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 2, outgoing: 0 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC1 one arrival seen by the transcript first and by the badge a second later counts once', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await withSounds(view);
    await view.open(MARA);
    await second(view);
    // The open chat shows the message (its badge has not moved yet: no unread recorded).
    await f.receive('seen in the transcript first', ids.mara);
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
    // A second later (the quiet window passed) the badge catches up: the visible live transcript owns this arrival.
    await bump(f, ids.mara);
    await second(view);
    assert.equal(unread(view, MARA), '1');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'the badge catching up replays nothing');
    // Positive control: another chat's arrival still plays.
    await arrive(f, ids.priya, 'elsewhere');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 2, outgoing: 0 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC1 loading existing history and switching chats stay silent', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await withSounds(view);
    await second(view);
    for (const title of [MARA, PRIYA, MARA]) {
      await view.open(title);
      assert.ok(view.t.children.some((n) => n.className === 'msg'), 'the loaded history has incoming messages');
      await second(view);
      assert.deepEqual(view.played(), none, 'a full transcript load is a silent baseline');
    }
    await arrive(f, ids.mara, 'a new arrival after switching');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'the next live arrival still plays');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC2 restoring a hidden window does not replay the arrival already announced by its badge', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), p = await peer(f);
    await open(view, ALICE);
    await second(view);
    view.setFocus(false); view.setHidden(true);
    await p.receive('while minimized');
    await second(view);
    assert.deepEqual(view.played(), { notification: 1, incoming: 0, outgoing: 0 });
    assert.ok(!view.by('transcript').children.some((n) => n.textContent.includes('while minimized')), 'the hidden transcript has not re-derived');
    for (let i = 0; i < 4; i++) await second(view);
    view.setFocus(true); view.setHidden(false);
    await view.until(() => view.by('transcript').children.some((n) => n.className === 'msg' && n.textContent.includes('while minimized')), 'the restored transcript caught up');
    await view.idle();
    await second(view);
    assert.deepEqual(view.played(), { notification: 1, incoming: 0, outgoing: 0 }, 'catching up after several seconds plays nothing');
    await p.receive('after restoring');
    await second(view);
    assert.deepEqual(view.played(), { notification: 1, incoming: 1, outgoing: 0 }, 'a fresh arrival after restoring still plays');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC2 window not focused: notification exactly once and message_incoming never; focus changes pick the sound', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f, { focused: false }), p = await peer(f);
    await second(view);
    await p.receive('while away');
    await second(view);
    assert.deepEqual(view.played(), { notification: 1, incoming: 0, outgoing: 0 }, 'document.hasFocus() false at load');
    view.setFocus(true);
    await p.receive('while here');
    await second(view);
    assert.deepEqual(view.played(), { notification: 1, incoming: 1, outgoing: 0 }, 'the focus event: message_incoming');
    view.setFocus(false);
    await p.receive('away again');
    await second(view);
    assert.deepEqual(view.played(), { notification: 2, incoming: 1, outgoing: 0 }, 'the blur event: notification');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC2 a chat muted through its production menu stays silent focused, unfocused and open; Unmute restores the next arrival', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f, { folders: true }), p = await peer(f);
    await second(view);
    await toggleSoundMute(view, ALICE);
    assert.equal(view.row(ALICE).dataset.muted, 'true', 'the production menu set the sound policy');
    await p.receive('muted, focused');
    await second(view);
    view.setFocus(false);
    await p.receive('muted, away');
    await second(view);
    view.setFocus(true);
    await open(view, ALICE);
    await p.receive('muted, open');
    await second(view); await second(view);
    assert.ok(view.by('transcript').children.some((n) => n.className === 'msg' && n.textContent.includes('muted, open')));
    assert.deepEqual(view.played(), none, 'nothing for a muted chat');
    await toggleSoundMute(view, ALICE, { context: true });
    assert.equal(view.row(ALICE).dataset.muted, 'false', 'the production menu removed the mute');
    await second(view); await second(view); await second(view);
    await p.receive('unmuted');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'unmuted, the next message plays');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC2 mute requires a trusted action, targets the opened ref after reorder and leaves other chats audible', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f, { folders: true }), p = await peer(f);
    const row = view.row(ALICE), at = view.rows.children.indexOf(row), menu = view.by('row-menu'), item = view.by('row-menu-mute');
    row.dispatch('contextmenu', { isTrusted: true });
    await view.until(() => !menu.hidden && menu.dataset.ref === row.dataset.ref, 'the original chat menu opened');
    const before = menu.dataset.acted;
    item.click(); // A script-made click must never change this preference.
    await view.idle();
    assert.deepEqual([menu.hidden, menu.dataset.acted, row.dataset.muted], [false, before, 'false']);
    // New activity on the other pinned chat moves the original row while its menu remains open.
    await f.h.chats.recordConversationActivity('note-to-self', { at: f.h.clock.now, unreadCount: 0, mentioned: false });
    await second(view);
    assert.notEqual(view.rows.children.indexOf(row), at, 'the production list reordered under the menu');
    assert.equal(menu.hidden, false);
    item.dispatch('click', { isTrusted: true });
    await view.until(() => menu.dataset.acted !== before, 'the original chat mute action answered');
    assert.equal(menu.dataset.action, 'mute-done');
    assert.equal(row.dataset.muted, 'true');
    assert.equal(view.row('Note to Self').dataset.muted, 'false', 'the row now in its former position was not muted');
    await p.receive('muted after reorder');
    await second(view);
    assert.equal(view.row(ALICE), row, 'repainting the muted row kept its policy');
    assert.deepEqual(view.played(), none);
    // An unmuted group uses the same production history/activity writers as a received text, inside the same second.
    await f.h.search.recordMessageHistory([{ conversationId: 'conv-group', id: 'unmuted-group-arrival', at: f.h.clock.now,
      outgoing: false, text: 'the other chat remains audible', expiresAt: null }]);
    await bump({ chats: f.h.chats, clock: f.h.clock }, 'conv-group');
    await second(view, () => view.withinSecond());
    assert.equal(unread(view, 'Book club'), '1');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'muted arrivals neither silence other chats nor consume their sound window');
    assert.equal(view.row(ALICE).dataset.muted, 'true');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC2 sound mutes last for this window only and invoke no write capability', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f, { folders: true });
    await view.idle();
    const before = view.calls.length;
    await toggleSoundMute(view, ALICE);
    await view.idle();
    assert.deepEqual(view.calls.slice(before).map(({ channel }) => channel), ['chats.disbandAllowed'],
      'opening the menu only reads disband availability and muting stays renderer-local');
    // A new renderer over the same encrypted store starts without the old window's sound preference.
    const next = await ui(f, { folders: true }), p = await peer(f);
    assert.equal(next.row(ALICE).dataset.muted, 'false');
    await p.receive('arrived in the new window');
    await second(next);
    assert.deepEqual(next.played(), { notification: 0, incoming: 1, outgoing: 0 });
    assert.equal(view.row(ALICE).dataset.muted, 'true', 'the old window has its own mute state');
  } finally { await f.cleanup(); }
});

// MSGR-11.164-DESKTOP N1: a muted chat had no visible indicator in the chat list (data-muted was read only by sounds.js).
const MUTED = ', sounds muted';
test('MSGR-11.164 N1 workspace.css shows a muted row in its time column with existing vars only (structural CSS pin, no layout)', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const rule = css.match(/\.chat-row\[data-muted="true"\] \.chat-row-time::after \{([^}]*)\}/);
  assert.ok(rule, 'a rule keyed on the production data-muted="true" string');
  // The visible word matches the menu ("Mute sounds ...") and the accessible name's ", sounds muted": sounds only.
  assert.match(rule[1], /content: " · Sounds muted"/);
  const empty = css.match(/\.chat-row\[data-muted="true"\] \.chat-row-time:empty::after \{([^}]*)\}/);
  assert.ok(empty, 'a row without a time label still shows the word, without a leading separator');
  assert.match(empty[1], /content: "Sounds muted"/);
  // Inherits .chat-row-time's existing --ws-meta-size / --color-muted: no new token, colour or size value.
  assert.doesNotMatch(rule[1] + empty[1], /#|px|rgb|var\(/);
});

test('MSGR-11.164 N1 a muted row carries the indicator state and its accessible name says so; Unmute, repaint and a new window', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f, { folders: true }), p = await peer(f);
    await second(view);
    const label = () => view.row(ALICE).getAttribute('aria-label');
    assert.ok(!label().endsWith(MUTED), 'an unmuted row has no muted suffix');
    // A script-made click changes neither the state nor the name.
    const row = view.row(ALICE), menu = view.by('row-menu');
    row.dispatch('contextmenu', { isTrusted: true });
    await view.until(() => !menu.hidden && menu.dataset.ref === row.dataset.ref, 'the chat menu opened');
    view.by('row-menu-mute').click();
    await view.idle();
    assert.deepEqual([row.dataset.muted, label().endsWith(MUTED)], ['false', false]);
    view.focused().dispatch('keydown', { key: 'Escape' });
    assert.equal(menu.hidden, true, 'Escape closed the menu');
    await toggleSoundMute(view, ALICE);
    assert.equal(view.row(ALICE).dataset.muted, 'true');
    assert.ok(label().startsWith(ALICE) && label().endsWith(MUTED), `the accessible name says muted: ${label()}`);
    assert.equal(label().split(MUTED).length, 2, 'the suffix appears once');
    // The next completed answer repaints the row (chats.js rewrites its aria-label): the suffix is applied again, once.
    await p.receive('muted, repainted');
    await second(view);
    assert.equal(unread(view, ALICE), '1');
    assert.ok(label().includes('1 unread') && label().endsWith(MUTED), `repainted: ${label()}`);
    assert.equal(label().split(MUTED).length, 2);
    await second(view);
    assert.equal(label().split(MUTED).length, 2, 'an unchanged answer does not add it twice');
    await toggleSoundMute(view, ALICE, { context: true });
    assert.deepEqual([view.row(ALICE).dataset.muted, label().endsWith(MUTED)], ['false', false], 'Unmute removes both');
    await toggleSoundMute(view, ALICE);
    const next = await ui(f, { folders: true });
    assert.deepEqual([next.row(ALICE).dataset.muted, next.row(ALICE).getAttribute('aria-label').endsWith(MUTED)], ['false', false],
      'a new window starts unmuted, with no suffix');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC3 a taken send plays message_outgoing exactly once; the later delivery receipt plays nothing', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), field = view.by('composer-field'), composer = view.by('composer');
    await open(view, ALICE);
    field.value = 'on my way'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => composer.dataset.sends === '1', 'send 1 answered');
    await view.idle();
    assert.equal(composer.dataset.state, 'sent');
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 1 });
    await f.settled('sent');
    const sentAt = f.h.clock.now, a1 = f.device(alice, 1);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, { v: 1, kind: 'receipt', type: 'delivery', timestamps: [sentAt] })]);
    await second(view); await second(view);
    const mine = view.by('transcript').children.filter((n) => n.className === 'msg-own');
    assert.equal(mine.at(-1).dataset.state, 'delivered', 'the receipt landed and repainted the bubble');
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 1 }, 'nothing on the receipt');
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC3 a refused send (failed, unsupported, null or rejected answer) plays nothing; a held (taken) send plays once', async () => {
  const f = await messagesFixture();
  try {
    const answers = [{ sent: false, state: 'failed' }, { sent: false, state: 'unsupported' }, null,
      new Error('capability refused'), { sent: true, state: 'held' }];
    const attempts = answers.length;
    const bridge = { call: (channel, payload) => {
      if (channel !== 'messages.send') return f.call(channel, payload);
      const a = answers.shift();
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a === null ? null : { schemaVersion: 1, ...a, messageRef: '' });
    } };
    const view = await ui(f, { bridge }), field = view.by('composer-field'), composer = view.by('composer');
    await open(view, ALICE);
    const states = [];
    for (let i = 1; i <= attempts; i++) {
      field.value = `try ${i}`; field.dispatch('input');
      field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
      await view.until(() => composer.dataset.sends === String(i), `send ${i} answered`);
      await view.idle();
      states.push([composer.dataset.state, view.played().outgoing]);
    }
    assert.deepEqual(states, [['failed', 0], ['unsupported', 0], ['failed', 0], ['failed', 0], ['held', 1]], 'data-sends moved each time; only the taken one played');
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 1 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.3 AC3 saving an edit plays no outgoing sound', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), field = view.by('composer-field'), composer = view.by('composer');
    await open(view, ALICE);
    field.value = 'first wording'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => composer.dataset.sends === '1', 'the original send answered');
    await view.idle(); await f.settled('sent');
    await second(view);
    await view.until(() => view.by('transcript').children.some((n) => n.className === 'msg-own' && n.dataset.editable === 'true'), 'the sent text is editable');
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 1 });
    field.dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(composer.dataset.mode, 'edit');
    field.value = 'revised wording'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => composer.dataset.edits === '1', 'the edit save answered');
    await view.idle(); await f.settled('edited');
    assert.equal(composer.dataset.state, 'edited');
    await second(view);
    assert.ok(view.by('transcript').children.some((n) => n.className === 'msg-own' && n.textContent.includes('revised wording')), 'the saved edit repainted');
    assert.equal(composer.dataset.sends, '1', 'the edit did not count as a new send');
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 1 }, 'the save and repaint played nothing');
  } finally { await f.cleanup(); }
});

for (const [failure, options] of [['rejects', { reject: true }], ['throws', { throws: true }]]) test(`MSGR-20.3 a play() that ${failure} is dropped quietly`, async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await withSounds(view, options);
    await second(view);
    await arrive(f, ids.priya, 'refused playback');
    await second(view);
    // An unhandled rejection or exception would fail this run; the attempt itself is recorded.
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 });
  } finally { await f.cleanup(); }
});

test('MSGR-20.6 AC2 Message sounds unchecked: focused, unfocused and a taken send play nothing; checked again, a focused arrival plays message_incoming once', async () => {
  const f = await messagesFixture();
  try {
    const view = await ui(f), p = await peer(f), field = view.by('composer-field'), composer = view.by('composer');
    assert.ok(view.soundsSettingsLoaded, 'sounds-settings.js ran');
    await second(view);
    assert.equal(view.toggleSounds(false), false, 'the trusted uncheck held');
    assert.deepEqual(view.storage.entries(), { 'msgr-sounds': 'off' });
    await p.receive('quiet, focused');
    await second(view);
    assert.equal(unread(view, ALICE), '1', 'the focused arrival reached the list');
    view.setFocus(false);
    await p.receive('quiet, away');
    await second(view);
    assert.equal(unread(view, ALICE), '2', 'the unfocused arrival reached the list');
    view.setFocus(true);
    await open(view, ALICE);
    field.value = 'quiet send'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => composer.dataset.sends === '1', 'the send answered');
    await view.idle();
    assert.equal(composer.dataset.state, 'sent', 'messages.send took it');
    assert.deepEqual(view.played(), none, 'nothing played for either arrival or the send');
    // No reload: the same window. The quiet window the silent arrivals opened has expired, so only the toggle decides.
    await second(view); view.elapseSoundWindow();
    assert.equal(view.toggleSounds(true), true, 'the trusted re-check held');
    await p.receive('audible again');
    await second(view); await second(view);
    assert.ok(view.by('transcript').children.some((n) => n.className === 'msg' && n.textContent.includes('audible again')), 'the arrival is on screen');
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'message_incoming exactly once');
  } finally { await f.cleanup(); }
});
// MSGR-20.3 AC4 / AC5 (bundled assets, lint list, script authority): test/sounds-assets.test.mjs.
