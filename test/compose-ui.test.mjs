// MSGR-14.1-DESKTOP AC2 (and AC1 "render once") through the production UI: the verbatim ui.js + chats.js + search.js +
// transcript.js + compose.js in one vm context (fixtures/chats/chats-ui.mjs `composer: true`, via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs: messages.ts over the
// encrypted store, real libsignal on Alice's devices). Each wait is on the effect's own signal: #composer data-sends per
// answered send, data-saves per answered draft save, data-draft per restored draft, #transcript data-refreshed per re-derive.
// MSGR-14.25-DESKTOP (tests named MSGR-14.25): the optimistic bubble at the keypress with messages.send answers held in the
// bridge, the field cleared at once, sending -> sent on one node, failures removing the bubble and restoring the text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountNamespace, accountStateFormat, accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { composer, holding, navigateTo, ownWith, pollWhileHeld, refreshAfterAck } from './fixtures/messages/compose-ui.mjs';
import { operationGate, within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self';

test('AC2 Enter sends exactly once and clears; Shift+Enter adds a line and sends nothing; Enter inside an IME composition commits only, keeping the text', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    await c.open(ALICE);
    assert.equal(c.field.getAttribute('placeholder'), `Message ${ALICE}`);
    assert.equal(c.send.disabled, true, 'nothing to send yet');
    // IME: composition open, the platform marks the Enter keydown as composing (keyCode 229): nothing is sent.
    c.field.dispatch('compositionstart'); c.type('こんにち');
    const committing = c.key({ isComposing: true, keyCode: 229 });
    c.field.dispatch('compositionend'); c.type('こんにちは');
    assert.equal(committing.defaultPrevented, false, 'the IME keeps its Enter');
    assert.deepEqual([c.sends().length, c.field.value], [0, 'こんにちは'], 'the composed text is intact and unsent');
    // Shift+Enter is the field's own new line: not prevented, nothing sent.
    const newline = c.key({ shiftKey: true });
    c.type('こんにちは\nsecond line');
    assert.deepEqual([newline.defaultPrevented, c.sends().length], [false, 0]);
    assert.equal(c.send.disabled, false);
    // Enter sends once and clears immediately, before the main process answers.
    const sending = c.key({});
    assert.equal(sending.defaultPrevented, true);
    assert.equal(c.field.value, '', 'cleared at Enter');
    c.key({});
    await c.answered(1);
    assert.deepEqual(c.sends().map((s) => JSON.parse(s.payload).text), ['こんにちは\nsecond line'], 'exactly one send');
    assert.deepEqual([c.field.value, c.node.dataset.state, c.send.disabled], ['', 'sent', true]);
    await f.settled('sent');
    const T = f.h.clock.now;
    assert.deepEqual((await f.reads(f.device(alice, 2))).map((d) => d.text), [canonical(textDoc(T, 'こんにちは\nsecond line', { expireTimerSeconds: 3600 }))]);
  } finally { await f.cleanup(); }
});

test('AC1 render once: the sent message and a received one each show as exactly ONE transcript node across re-derives', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f), t = c.view.by('transcript');
    await c.open(ALICE);
    c.type('one bubble please'); c.key({}); await c.answered(1); await f.settled('sent');
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    const frame = await f.frame(a1, textDoc(f.h.clock.now - 1000, 'a reply'));
    await f.deliver([frame, frame]);
    for (let i = 1; i <= 3; i++) {
      const before = Number(t.dataset.refreshed ?? 0);
      await c.view.until(() => c.view.timers.length > 0, `poll ${i} armed`); c.view.tick();
      if (i === 1) await c.view.until(() => Number(t.dataset.refreshed ?? 0) > before, 're-derive showed the new messages');
    }
    const texts = t.children.map((n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent);
    assert.deepEqual(texts.sort(), ['a reply', 'one bubble please']);
    const refs = t.children.map((n) => n.dataset.messageRef);
    assert.equal(new Set(refs).size, refs.length, 'one DOM node per message ref');
  } finally { await f.cleanup(); }
});

test('AC2 typing while a send is in flight keeps only the new text: the sent text is not left in the field, re-sent or saved back as the draft', async () => {
  const f = await messagesFixture();
  try {
    // The first messages.send is held until the scenario releases it (a slow first-contact send); the rest answer at once.
    let release = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.send' && release === null
      ? new Promise((resolve) => { release = () => resolve(f.call(channel, payload)); }) : f.call(channel, payload)) });
    const drafts = () => c.view.calls.filter((x) => x.channel === 'drafts.set').map((x) => JSON.parse(x.payload).text);
    await c.open(ALICE);
    c.type('first message'); c.key({});
    await c.view.until(() => release !== null, 'the send is in flight');
    // MSGR-14.25-DESKTOP: the field was cleared at Enter, so what the user types now is only the new text.
    assert.equal(c.field.value, '', 'cleared at Enter, before the answer');
    c.type(' more');
    release(); await c.answered(1);
    assert.deepEqual([c.field.value, c.node.dataset.state], [' more', 'sent'], 'only the text typed during the send stays');
    const saves = Number(c.node.dataset.saves ?? 0);
    await c.view.until(() => c.view.timers.length > 0, 'draft save armed'); c.view.tick();
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > saves, 'draft saved after the pause');
    assert.equal(drafts().at(-1), ' more', 'the draft saved is the remaining text');
    assert.ok(drafts().every((t) => !t.startsWith('first message')), 'the sent text is never written back as the draft');
    c.key({}); await c.answered(2);
    assert.deepEqual(c.sends().map((s) => JSON.parse(s.payload).text), ['first message', ' more'], 'the next Enter sends only the new text');
  } finally { await f.cleanup(); }
});

test('AC2 each chat keeps its own draft: saved after the pause or on a switch, restored on reopen and after a relaunch', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const c = await composer(f);
    await c.open(ALICE);
    c.type('half a thought');
    await c.view.until(() => c.view.timers.length > 0, 'draft save armed'); c.view.tick();
    await c.view.until(() => c.node.dataset.saves === '1', 'draft saved after the pause');
    await c.open(SELF);
    await c.view.until(() => c.node.dataset.draft !== undefined && c.node.dataset.draft !== '' && c.field.value === '', 'Note to Self has no draft');
    c.type('note draft');
    await c.open(ALICE);
    await c.view.until(() => c.node.dataset.saves === '2', 'switching saved Note to Self at once');
    await c.view.until(() => c.field.value === 'half a thought', 'Alice\'s draft restored');
    g = await f.relaunch();
    const d = await composer(g);
    await d.open(SELF);
    await d.view.until(() => d.field.value === 'note draft', 'restored after a relaunch');
  } finally { await g.cleanup(); }
});

test('MSGR-14.25 late sends preserve the next draft after switching chats, without saving either sent text again', async () => {
  const f = await messagesFixture();
  try {
    const { held, bridge } = holding(f), c = await composer(f, bridge), aliceRef = await f.ref(ALICE);
    await c.open(ALICE); await c.view.idle();
    c.type('first sent text'); c.key({});
    c.type('second sent text'); c.key({});
    c.type('the next thought');
    const saves = Number(c.node.dataset.saves ?? 0);
    await c.open(SELF);
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > saves, 'switch saved the next thought before either send answered');
    await f.settled('draft persisted before the held sends');
    assert.equal((await f.call('drafts.get', { ref: aliceRef })).text, 'the next thought');
    for (let i = 0; i < held.length; i++) {
      const before = Number(c.node.dataset.saves ?? 0);
      held[i](); await c.answered(i + 1);
      await c.view.until(() => Number(c.node.dataset.saves ?? 0) > before, `late send ${i + 1} restored the departed chat's latest draft`);
      await f.settled(`late send ${i + 1} and draft settled`);
      assert.equal((await f.call('drafts.get', { ref: aliceRef })).text, 'the next thought', 'main clearing a sent draft cannot erase later typing');
      assert.equal(c.field.value, '', 'the active chat is untouched');
    }
    await c.open(ALICE);
    await c.view.until(() => c.field.value === 'the next thought', 'next thought restored on reopen');
    const drafts = c.view.calls.filter((x) => x.channel === 'drafts.set').map((x) => JSON.parse(x.payload).text);
    assert.ok(drafts.every((text) => !text.includes('sent text')), 'neither sent text is written back as a draft');
    assert.deepEqual(c.sends().map((s) => JSON.parse(s.payload).text), ['first sent text', 'second sent text']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 reopening a chat during a send keeps its local draft across an older drafts.get answer', async () => {
  const f = await messagesFixture();
  const sendGate = operationGate();
  let c, releaseDraft, mainSends = 0;
  try {
    const aliceRef = await f.ref(ALICE);
    let holdDraft = false, entered;
    const reading = new Promise((resolve) => { entered = resolve; });
    c = await composer(f, { call: async (channel, payload) => {
      if (channel === 'messages.send') { await sendGate.hold(); mainSends++; }
      const answer = await f.call(channel, payload);
      if (channel === 'drafts.get' && payload.ref === aliceRef && holdDraft) return new Promise((resolve) => {
        releaseDraft = () => resolve(answer); entered();
      });
      return answer;
    } });
    await c.open(ALICE); await c.view.idle();
    c.type('send on reopen'); c.key({}); c.type('latest local draft');
    const saves = Number(c.node.dataset.saves ?? 0);
    await c.open(SELF);
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > saves, 'departed chat draft saved');
    // An older native snapshot must not beat the local draft kept for the still-unanswered send.
    await f.call('drafts.set', { ref: aliceRef, text: 'older snapshot' });
    holdDraft = true; await c.open(ALICE);
    await within(reading, 'older draft snapshot held on reopen', 20_000);
    assert.equal(c.field.value, 'latest local draft', 'reopen uses the latest local compose text');
    // Releasing during the scenario and again during cleanup must never invoke a second native send.
    sendGate.release(); sendGate.release();
    await c.answered(1); await f.settled('send answered before the held draft read');
    assert.equal(mainSends, 1, 'repeated release forwards the held send exactly once');
    releaseDraft(); await c.view.idle();
    assert.equal(c.field.value, 'latest local draft', 'late native read cannot overwrite a newer local draft');
    await c.view.until(() => c.view.timers.some((t) => t.ms === 400), 'local draft resave armed');
    const before = Number(c.node.dataset.saves ?? 0); c.view.tick();
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > before, 'latest local draft persisted after the send');
    await f.settled('reopened draft persisted');
    assert.equal((await f.call('drafts.get', { ref: aliceRef })).text, 'latest local draft');
  } finally {
    sendGate.release(); releaseDraft?.();
    try { await c?.view.idle(); } finally { await f.cleanup(); }
  }
});

test('a send that did not go is SAID in the composer\'s polite live region (refused chat, rejected or unavailable send), the text kept to try again; the next good send clears it', async () => {
  const f = await messagesFixture();
  try {
    // The bridge answers messages.send through the production path, except where the scenario names the answer it plays.
    let play = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.send' && play ? play() : f.call(channel, payload)) });
    const note = c.view.by('composer-note');
    assert.deepEqual([note.getAttribute('role'), note.getAttribute('aria-live'), note.hidden], ['status', 'polite', true]);
    await c.open(ALICE);
    // A refused chat (the production answer for a blocked chat or a group this account is no longer an active member of).
    play = async () => ({ schemaVersion: 1, sent: false, state: 'unsupported', messageRef: '' });
    c.type('to a closed chat'); c.key({}); await c.answered(1);
    assert.deepEqual([c.node.dataset.state, note.hidden, note.textContent, c.field.value, c.send.disabled],
      ['unsupported', false, "Can't send to this chat. Your message is still here.", 'to a closed chat', false], 'said, the text kept and Send enabled again');
    // The bridge call rejects (the main process refused it).
    play = () => Promise.reject(new Error('refused'));
    c.key({}); await c.answered(2);
    assert.deepEqual([c.node.dataset.state, note.hidden, note.textContent, c.field.value],
      ['failed', false, "Couldn't send. Your message is still here. Try again.", 'to a closed chat']);
    // Try again through the real path: it goes, and the note clears.
    play = null;
    c.key({}); await c.answered(3);
    assert.deepEqual([c.node.dataset.state, note.hidden, note.textContent, c.field.value], ['sent', true, '', ''], 'a good send clears the note');
    await f.settled('sent');
    play = async () => ({ schemaVersion: 1, sent: false, state: 'unsupported', messageRef: '' });
    c.type('again'); c.key({}); await c.answered(4);
    assert.equal(note.hidden, false);
    await c.open(SELF);
    assert.deepEqual([note.hidden, note.textContent], [true, ''], 'opening another chat clears it');
    // The real path once the message path stopped (quit in progress): `unavailable`, said as a failed send.
    play = null; f.messages.stop();
    c.type('after stop'); c.key({}); await c.answered(5);
    assert.deepEqual([c.node.dataset.state, note.hidden, note.textContent, c.field.value],
      ['failed', false, "Couldn't send. Your message is still here. Try again.", 'after stop']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 AC: Enter shows the own bubble within 200 ms of the keypress, with NO poll tick and BEFORE messages.send answers (so before the relay ack); the composer clears at once and takes more typing and a second send meanwhile', async () => {
  const f = await messagesFixture();
  try {
    const { held, bridge } = holding(f);
    const c = await composer(f, bridge), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    // The 1 s re-derive (search.js) and chat-list polls armed now (before typing arms the composer's own 1 s typing window):
    // still armed and unfired at the assertions below.
    const polls = c.view.timers.filter((x) => x.ms === 1000);
    assert.ok(polls.length > 0, 'the transcript re-derive is armed');
    c.type('hello right away');
    const t0 = performance.now();
    const pressed = c.key({});
    // The signal and insertion are synchronous: measure them on this keypress's stack, with ZERO timer ticks or awaits.
    const [bubble] = ownWith(t, 'hello right away'), latency = performance.now() - t0;
    assert.equal(pressed.defaultPrevented, true);
    assert.equal(held.length, 1, 'the one messages.send is in the bridge, unanswered');
    assert.equal(c.node.dataset.sends, undefined, 'no send answered yet');
    assert.equal(f.puts(alice).length, 0, 'no relay PUT or ack before the bubble');
    assert.ok(bubble, `the bubble shows before the send is answered (transcript: ${JSON.stringify(t.children.map((n) => n.dataset.messageRef))})`);
    assert.ok(latency < 200, `keypress-to-bubble ${latency.toFixed(2)} ms (< 200 ms)`);
    assert.ok(polls.every((x) => c.view.timers.includes(x)), 'no re-derive timer fired: the bubble is not the 1 s poll\'s');
    assert.deepEqual([bubble.dataset.state, bubble.dataset.pending, t.children.at(-1) === bubble], ['sending', '1', true], 'pending, last in the transcript');
    // The composer: cleared at Enter, open for typing, and a second Enter sends again while the first is still unanswered.
    assert.deepEqual([c.field.value, c.field.disabled], ['', false], 'cleared at once, never blocked');
    c.type('and a second one');
    assert.deepEqual([c.field.value, c.send.disabled], ['and a second one', false], 'typing lands while the first send is in flight');
    c.key({});
    assert.equal(held.length, 2, 'a second messages.send while the first is held');
    assert.deepEqual(c.sends().map((s) => JSON.parse(s.payload).text), ['hello right away', 'and a second one'], 'each text sent once');
    assert.equal(ownWith(t, 'and a second one').length, 1, 'its bubble shows at once too');
    assert.equal(c.field.value, '');
    // Both texts traverse the real encrypted send path, in order and once each, after their gates open.
    for (const release of held) release();
    await c.answered(2); await f.settled('both sends acked');
    assert.deepEqual((await f.reads(f.device(alice, 2))).map((d) => JSON.parse(d.text).body), ['hello right away', 'and a second one']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 AC: the SAME bubble reaches its sent state once the send is answered and the relay acked it (sending -> sent on one node, the real message ref, one node per ref)', async () => {
  const f = await messagesFixture();
  try {
    const { held, bridge } = holding(f);
    const c = await composer(f, bridge), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('settle in place'); c.key({});
    const [node] = ownWith(t, 'settle in place'), provisional = node.dataset.messageRef;
    assert.deepEqual([node.dataset.state, provisional], ['sending', 'pending-1'], 'pending before the answer');
    assert.equal(node.children.some((b) => b.className === 'msg-reply'), false, 'a pending bubble offers no Reply (nothing can quote a provisional ref)');
    held[0]();
    await c.answered(1); await f.settled('sent');
    await refreshAfterAck(c.view);
    assert.ok(f.puts(alice).some((p) => p.status === 200), 'the controlled relay acknowledged the encrypted send');
    await c.view.until(() => node.dataset.state === 'sent' && node.dataset.messageRef !== provisional, 'the bubble re-derived as sent');
    const [after] = ownWith(t, 'settle in place');
    assert.equal(after, node, 'the same DOM node (render once by node identity)');
    assert.match(node.dataset.messageRef, /^[0-9a-f]{32}$/, 'the answer\'s opaque message ref');
    assert.equal(node.dataset.pending, undefined);
    assert.equal(node.children.some((b) => b.className === 'msg-reply'), true, 'Reply once settled');
    // Further re-derives keep that one node.
    for (let i = 1; i <= 2; i++) { await c.view.until(() => c.view.timers.length > 0, `poll ${i} armed`); c.view.tick(); await c.view.idle(); }
    const refs = t.children.map((n) => n.dataset.messageRef);
    assert.deepEqual([ownWith(t, 'settle in place').length, ownWith(t, 'settle in place')[0] === node, new Set(refs).size], [1, true, refs.length]);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 readiness: an answered IPC send stays sending through re-derives while the actual relay acknowledgement is held', async () => {
  const f = await messagesFixture();
  let gate;
  try {
    // Learn both devices first, so the held response below is the text's 200, not first-contact device correction.
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'establish devices', quoteRef: '' });
    await f.settled('devices established');
    const c = await composer(f), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    gate = f.h.holdNextPut(`/v1/messages/${alice}`);
    const accepted = f.puts(alice).filter((p) => p.status === 200).length;
    c.type('wait for the relay'); c.key({});
    const node = ownWith(t, 'wait for the relay')[0];
    assert.equal(node.dataset.state, 'sending');
    await within(gate.entered, 'text reached the held relay response', 20_000);
    await c.answered(1); await c.view.idle();
    const realRef = node.dataset.messageRef;
    assert.match(realRef, /^[0-9a-f]{32}$/, 'IPC already answered with its authoritative ref');
    assert.equal(node.dataset.pending, undefined, 'authoritative history adopted the same node');
    assert.equal(node.dataset.state, 'sending', 'queued is not sent');
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, accepted, 'no relay 200 for this text yet');
    await refreshAfterAck(c.view);
    assert.deepEqual(ownWith(t, 'wait for the relay'), [node]);
    assert.equal(node.dataset.state, 'sending', 'polling cannot manufacture an acknowledgement');
    gate.release(); await f.settled('held relay 200 persisted');
    await refreshAfterAck(c.view);
    assert.deepEqual([ownWith(t, 'wait for the relay')[0] === node, node.dataset.messageRef, node.dataset.state], [true, realRef, 'sent']);
    assert.equal(f.puts(alice).filter((p) => p.status === 200).length, accepted + 1);
  } finally { gate?.release(); await f.cleanup(); }
});

test('MSGR-14.25 readiness: an offline queued text stays sending until reconnect acknowledges it', async () => {
  const f = await messagesFixture();
  try {
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'establish offline devices', quoteRef: '' });
    await f.settled('offline devices established');
    f.h.disconnect();
    const c = await composer(f), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('queued offline'); c.key({});
    const node = ownWith(t, 'queued offline')[0];
    await c.answered(1); await f.settled('queued without a socket'); await c.view.idle();
    await refreshAfterAck(c.view);
    assert.equal(node.dataset.state, 'sending');
    assert.equal((await f.transcript(ALICE)).find((r) => r.text === 'queued offline').state, 'sending');
    await f.h.reconnect(); await f.settled('offline text acknowledged');
    await refreshAfterAck(c.view);
    assert.deepEqual([ownWith(t, 'queued offline')[0] === node, node.dataset.state], [true, 'sent']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 readiness: a persisted offline text reaches sent after relaunch with a fresh correction cache', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'establish restart devices', quoteRef: '' });
    await f.settled('restart devices established');
    f.h.disconnect();
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'survive a restart', quoteRef: '' });
    await f.settled('offline text persisted');
    assert.equal((await f.transcript(ALICE)).find((r) => r.text === 'survive a restart').state, 'sending');
    const queued = f.h.mailbox.outbox().filter((e) => e.destinationAci === alice && e.state === 'pending');
    assert.equal(queued.length, 1, 'the offline text is durably queued before relaunch');
    g = await f.relaunch(); await g.settled('relaunched relay acknowledged backlog');
    assert.deepEqual(g.puts(alice).map((p) => p.status), [200], 'the composed peer relay acknowledges the backlog on the first connection');
    assert.ok(g.h.mailbox.history().sent.some((e) => e.id === queued[0].id), 'the original queued entry received the durable acknowledgement');
    assert.equal((await g.transcript(ALICE)).find((r) => r.text === 'survive a restart').state, 'sent', 'ack identity survives the bounded in-memory cache');
  } finally { await g.cleanup(); }
});

test('MSGR-14.25 readiness: sending after search and quote navigation inserts synchronously and returns to the newest window', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'navigationanchor'))]);
    const { held, bridge } = holding(f), c = await composer(f, bridge, { quotes: true }), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    await navigateTo(c.view, 'navigationanchor');
    assert.equal(t.dataset.live, 'false');
    c.type('from a search result');
    const start = performance.now(); c.key({});
    const searchNode = ownWith(t, 'from a search result')[0], latency = performance.now() - start;
    assert.ok(searchNode, 'bubble is synchronous even though live was false');
    assert.ok(latency < 200, `navigated keypress-to-bubble ${latency.toFixed(2)} ms`);
    assert.deepEqual([searchNode.dataset.state, c.field.value], ['sending', '']);
    held[0](); await c.answered(1); await f.settled('search-navigation send acked'); await refreshAfterAck(c.view);
    assert.deepEqual([t.dataset.live, ownWith(t, 'from a search result')[0] === searchNode, searchNode.dataset.state], ['true', true, 'sent']);
    // Pick a reply, send it, then activate its actual quote block to navigate back to the original.
    const original = t.children.find((n) => n.className === 'msg');
    original.children.find((n) => n.className === 'msg-reply').click();
    await c.view.until(() => c.view.by('composer-quote').hidden === false, 'navigation quote picked');
    c.type('quoted navigation'); c.key({}); held[1](); await c.answered(2);
    await f.settled('navigation quote acked'); await refreshAfterAck(c.view);
    const quote = ownWith(t, 'quoted navigation')[0].children.find((n) => n.className === 'msg-quote');
    const loads = c.view.signals.transcript.length;
    // Quote navigation requires a trusted activation; the fixture's click() is scripted.
    quote.dispatch('click', { isTrusted: true });
    await c.view.until(() => c.view.signals.transcript.length > loads && t.dataset.state === 'navigated', 'quote original opened');
    await c.view.idle();
    assert.equal(t.dataset.live, 'false');
    c.type('from a quote destination'); c.key({});
    const quoteNode = ownWith(t, 'from a quote destination')[0];
    assert.ok(quoteNode, 'quote navigation also gets its bubble before the answer');
    assert.equal(quoteNode.dataset.state, 'sending');
    held[2](); await c.answered(3); await f.settled('quote-navigation send acked'); await refreshAfterAck(c.view);
    assert.deepEqual([t.dataset.live, ownWith(t, 'from a quote destination')[0] === quoteNode, quoteNode.dataset.state], ['true', true, 'sent']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 readiness: switching chats before a send answer releases its plaintext node; expiry never reappends it on reopen', async () => {
  const f = await messagesFixture();
  let release;
  try {
    let processed;
    const recorded = new Promise((resolve) => { processed = resolve; });
    const c = await composer(f, { call: async (channel, payload) => {
      const answer = await f.call(channel, payload);
      if (channel !== 'messages.send') return answer;
      return new Promise((resolve) => { release = () => resolve(answer); processed(); });
    } }), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('never revive this text'); c.key({});
    const node = ownWith(t, 'never revive this text')[0];
    await within(recorded, 'disappearing text recorded before its IPC answer', 20_000);
    await c.open(SELF);
    assert.deepEqual([t.dataset.pendingSends, node.parentNode], ['0', null], 'chat switch releases the cache immediately');
    f.advance(3600 * 1000 + 1);
    release(); await c.answered(1); await f.settled('expired late answer'); await c.view.idle();
    for (let i = 0; i < 2; i++) {
      await c.open(ALICE); await c.view.idle();
      assert.deepEqual([ownWith(t, 'never revive this text').length, t.dataset.pendingSends], [0, '0']);
      assert.equal((await f.transcript(ALICE)).some((r) => r.text === 'never revive this text'), false, 'authoritative expiry applies between sweeps');
      await c.open(SELF); await c.view.idle();
    }
  } finally { release?.(); await f.cleanup(); }
});

test('MSGR-14.25 readiness: a confirmed absent row is released even when newer than a navigated window but older than the newest 200 rows', async () => {
  const f = await messagesFixture();
  let release;
  try {
    const member = f.h.chats.members().find((m) => m.row.title === ALICE), now = f.h.clock.now;
    await f.h.search.recordMessageHistory([{ conversationId: member.id, id: `${alice}:${now - 1000}`, at: now - 1000,
      outgoing: false, text: 'boundedanchor', expiresAt: null }]);
    let processed;
    const recorded = () => new Promise((resolve) => { processed = resolve; });
    const c = await composer(f, { call: async (channel, payload) => {
      const answer = await f.call(channel, payload);
      if (channel !== 'messages.send') return answer;
      return new Promise((resolve) => { release = () => resolve(answer); processed(); });
    } }), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    // Repeatedly send from an older window, and advance history beyond each send before releasing its answer.
    for (let round = 0; round < 3; round++) {
      await navigateTo(c.view, 'boundedanchor');
      const done = recorded(), text = `outside window ${round}`;
      c.type(text); c.key({});
      const node = ownWith(t, text)[0]; assert.ok(node, 'sending from navigation inserts at once');
      await within(done, `round ${round}: text persisted`, 20_000);
      await f.settled(`round ${round}: relay ack before bridge answer`);
      f.advance(1000);
      const at = f.h.clock.now;
      await f.h.search.recordMessageHistory(Array.from({ length: 201 }, (_, i) => ({ conversationId: member.id,
        id: `${alice}:${at - 201 + i}`, at: at - 201 + i, outgoing: false, text: `newer row ${round} ${i}`, expiresAt: null })));
      release(); await c.answered(round + 1); await c.view.idle();
      assert.deepEqual([t.dataset.pendingSends, node.parentNode, ownWith(t, text).length], ['0', null, 0], 'completion releases node and before-ref set without a matching history row');
      assert.equal(t.children.length, 200, 'the native transcript window remains bounded');
    }
  } finally { release?.(); await f.cleanup(); }
});

test('MSGR-14.25 AC: a send that did not go (refused chat, rejected call, stopped message path) removes its bubble and puts the text back AHEAD of what was typed since, said in the note', async () => {
  const f = await messagesFixture();
  try {
    let play = null, release = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.send' && play ? play() : f.call(channel, payload)) });
    const t = c.view.by('transcript'), note = c.view.by('composer-note');
    const pendingNodes = () => t.children.filter((n) => String(n.dataset.messageRef).startsWith('pending-'));
    await c.open(ALICE); await c.view.idle();
    // Refused (unsupported), answered only after more typing.
    play = () => new Promise((resolve) => { release = () => resolve({ schemaVersion: 1, sent: false, state: 'unsupported', messageRef: '' }); });
    c.type('to a closed chat'); c.key({});
    assert.deepEqual([ownWith(t, 'to a closed chat').length, c.field.value], [1, ''], 'optimistic bubble, field cleared');
    c.type(' and more');
    release(); await c.answered(1);
    assert.deepEqual([ownWith(t, 'to a closed chat').length, pendingNodes().length], [0, 0], 'the bubble is gone');
    assert.deepEqual([c.field.value, c.node.dataset.state, note.textContent], ['to a closed chat and more', 'unsupported', "Can't send to this chat. Your message is still here."]);
    // Rejected bridge call.
    play = () => Promise.reject(new Error('refused'));
    c.type('rejected'); c.key({}); await c.answered(2);
    assert.deepEqual([pendingNodes().length, c.field.value, note.textContent], [0, 'rejected', "Couldn't send. Your message is still here. Try again."]);
    // The real path once the message path stopped: `unavailable`, said as a failed send.
    play = null; f.messages.stop();
    c.type('after stop'); c.key({}); await c.answered(3);
    assert.deepEqual([pendingNodes().length, c.field.value, c.node.dataset.state], [0, 'after stop', 'failed']);
    assert.deepEqual([note.hidden, note.textContent], [false, "Couldn't send. Your message is still here. Try again."]);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 a late draft read on reopen cannot overwrite text restored by a failed send', async () => {
  const f = await messagesFixture();
  let releaseSend, releaseDraft;
  try {
    const aliceRef = await f.ref(ALICE);
    let holdDraft = false, draftEntered;
    const readingDraft = new Promise((resolve) => { draftEntered = resolve; });
    const c = await composer(f, { call: async (channel, payload) => {
      if (channel === 'messages.send') return new Promise((resolve) => {
        releaseSend = () => resolve({ schemaVersion: 1, sent: false, state: 'unsupported', messageRef: '' });
      });
      const answer = await f.call(channel, payload);
      if (channel === 'drafts.get' && payload.ref === aliceRef && holdDraft) return new Promise((resolve) => {
        releaseDraft = () => resolve(answer); draftEntered();
      });
      return answer;
    } });
    await c.open(ALICE); await c.view.idle();
    c.type('recover this message'); c.key({});
    assert.equal(c.field.value, '', 'the send clears the composer before its answer');
    await c.open(SELF);
    holdDraft = true;
    await c.open(ALICE);
    await within(readingDraft, 'reopened chat draft snapshot held before failure', 20_000);
    releaseSend(); await c.answered(1);
    assert.equal(c.field.value, 'recover this message', 'failure restores the text in the reopened chat');
    releaseDraft(); await c.view.idle();
    assert.equal(c.field.value, 'recover this message', 'the older empty draft cannot erase the restored text');
    assert.equal(c.view.by('composer-note').textContent, "Can't send to this chat. Your message is still here.");
    const saves = Number(c.node.dataset.saves ?? 0);
    await c.view.until(() => c.view.timers.some((t) => t.ms === 400), 'recovered draft save armed');
    c.view.tick();
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > saves, 'recovered text saved as the draft');
    await f.settled('recovered draft persisted');
    assert.equal((await f.call('drafts.get', { ref: aliceRef })).text, 'recover this message');
  } finally { releaseSend?.(); releaseDraft?.(); await f.cleanup(); }
});

test('MSGR-14.25 repeated text: out-of-order answers settle only their own bubble, keeping another unanswered send pending across polls', async () => {
  const f = await messagesFixture();
  try {
    const { held, bridge } = holding(f), c = await composer(f, bridge), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('same words'); c.key({});
    const first = ownWith(t, 'same words')[0], provisional = first.dataset.messageRef;
    c.type('same words'); c.key({});
    const second = ownWith(t, 'same words')[1];
    held[1](); await c.answered(1); await f.settled('second send acked first');
    await pollWhileHeld(c.view, 'second send acked while first waits');
    await c.view.until(() => second.dataset.state === 'sent', 'the second bubble settled by its own ref');
    assert.deepEqual([first.dataset.state, first.dataset.messageRef, second.dataset.pending], ['sending', provisional, undefined]);
    await pollWhileHeld(c.view, 'first send still held');
    assert.deepEqual(ownWith(t, 'same words'), [second, first], 'both original nodes survive, confirmed message before pending one');
    assert.equal(first.dataset.state, 'sending', 'identical text never confirms another send');
    held[0](); await c.answered(2); await f.settled('first send acked');
    await refreshAfterAck(c.view);
    await c.view.until(() => first.dataset.state === 'sent', 'the first bubble settled by its own ref');
    assert.deepEqual(ownWith(t, 'same words'), [second, first]);
    assert.notEqual(first.dataset.messageRef, second.dataset.messageRef, 'two distinct messages with identical text');
    assert.deepEqual((await f.reads(f.device(alice, 2))).map((d) => JSON.parse(d.text).body), ['same words', 'same words']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 a poll that sees history before the send answer keeps the original node sending until its authoritative ref arrives', async () => {
  const f = await messagesFixture();
  try {
    let processed, release;
    const recorded = new Promise((resolve) => { processed = resolve; });
    const c = await composer(f, { call: async (channel, payload) => {
      const answer = await f.call(channel, payload);
      if (channel !== 'messages.send') return answer;
      return new Promise((resolve) => { release = () => resolve(answer); processed(answer); });
    } }), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('history before answer'); c.key({});
    const node = ownWith(t, 'history before answer')[0], provisional = node.dataset.messageRef;
    const answer = await within(recorded, 'send persisted while its bridge answer waits', 20_000);
    await f.settled('relay ack while bridge answer waits');
    await pollWhileHeld(c.view, 'history before answer');
    assert.deepEqual(ownWith(t, 'history before answer'), [node], 'the poll does not add a duplicate');
    assert.deepEqual([node.dataset.messageRef, node.dataset.state], [provisional, 'sending'], 'no text-based adoption');
    release(); await c.answered(1);
    await c.view.until(() => node.dataset.state === 'sent', 'unchanged revision reconciles once the answer identifies the message');
    assert.deepEqual([ownWith(t, 'history before answer')[0] === node, node.dataset.messageRef], [true, answer.messageRef]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.161 N4 quick taken answers share the poll\'s re-derive: one immediate catch-up per poll period, not one messages.open + messages.list fan-out per send', async () => {
  const f = await messagesFixture();
  try {
    const { held, bridge } = holding(f), c = await composer(f, bridge), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    const count = (channel) => c.view.calls.filter((x) => x.channel === channel).length, texts = ['one', 'two', 'three', 'four'];
    for (const text of texts) { c.type(`burst ${text}`); c.key({}); }
    const opens = count('messages.open'), lists = count('messages.list');
    for (const release of held) release();
    await c.answered(texts.length); await c.view.idle();
    const nodes = texts.map((text) => ownWith(t, `burst ${text}`)[0]);
    assert.ok(nodes.every((n) => /^[0-9a-f]{32}$/.test(n.dataset.messageRef)), 'every bubble re-tagged with its answer\'s ref at once');
    assert.equal(nodes[0].dataset.pending, undefined, 'the first answer still re-derives at once (settled in place, no poll tick)');
    assert.equal(count('messages.open') - opens, 1, `${texts.length} taken answers in one poll period cost ONE immediate re-derive`);
    assert.ok(count('messages.list') - lists <= t.children.length, 'so at most one messages.list fan-out before the poll');
    await f.settled('burst acked'); await refreshAfterAck(c.view);
    assert.deepEqual(nodes.map((n) => [n.dataset.state, ownWith(t, n.children[0].textContent)[0] === n]), texts.map(() => ['sent', true]));
    const settled = count('messages.list');
    await refreshAfterAck(c.view);
    assert.equal(count('messages.list'), settled, 'an unchanged revision fetches nothing again');
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 a quoted send promotes its optimistic bubble in place, with the quote and actions re-derived by main', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'the question'))]);
    const { held, bridge } = holding(f), c = await composer(f, bridge, { quotes: true }), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    t.children[0].children.find((n) => n.className === 'msg-reply').click();
    await c.view.until(() => c.view.by('composer-quote').hidden === false, 'quote picked');
    c.type('the answer'); c.key({});
    const node = ownWith(t, 'the answer')[0];
    held[0](); await c.answered(1); await f.settled('quoted send acked');
    await refreshAfterAck(c.view);
    await c.view.until(() => node.dataset.state === 'sent', 'quoted send re-derived after relay ack');
    assert.equal(ownWith(t, 'the answer')[0], node, 'same node when a quote block is added');
    const quote = node.children.find((n) => n.className === 'msg-quote');
    assert.deepEqual([quote.dataset.state, quote.children[1].textContent, node.dataset.state], ['available', 'the question', 'sent']);
    assert.equal(node.children.filter((n) => n.className === 'msg-reply').length, 1);
    assert.equal(node.children.filter((n) => n.className === 'msg-react').length, 1);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 a late taken answer never saves an active edit as the draft', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f), t = c.view.by('transcript');
    await c.open(ALICE); await c.view.idle();
    c.type('earlier message'); c.key({}); await c.answered(1); await f.settled('earlier send acked');
    await c.view.until(() => ownWith(t, 'earlier message')[0]?.dataset.editable === 'true', 'earlier message editable');
    let release;
    // Hold just the next send at the bridge, leaving the existing editable message available.
    const original = f.call;
    f.call = (channel, payload) => channel === 'messages.send'
      ? new Promise((resolve) => { release = () => resolve(original(channel, payload)); }) : original(channel, payload);
    c.type('pending send'); c.key({});
    c.type('next compose draft');
    const saved = Number(c.node.dataset.saves ?? 0);
    ownWith(t, 'earlier message')[0].children[0].dispatch('contextmenu', { isTrusted: true });
    c.view.by('message-menu-edit').click();
    assert.equal(c.node.dataset.mode, 'edit');
    c.type('private edit wording');
    await c.view.until(() => Number(c.node.dataset.saves ?? 0) > saved, 'starting the edit saved the kept compose draft');
    assert.equal((await f.call('drafts.get', { ref: await f.ref(ALICE) })).text, 'next compose draft');
    release(); await c.answered(2); await f.settled('late send acked');
    await c.view.idle();
    const drafts = c.view.calls.filter((x) => x.channel === 'drafts.set').map((x) => JSON.parse(x.payload).text);
    assert.ok(!drafts.includes('private edit wording'), 'edit text is never saved as a compose draft');
    assert.equal((await f.call('drafts.get', { ref: await f.ref(ALICE) })).text, 'next compose draft', 'late send cannot erase the draft kept by an active edit');
    c.view.by('composer-cancel').click();
    assert.equal(c.field.value, 'next compose draft', 'Cancel restores the compose draft, not the sent text or edit');
  } finally { await f.cleanup(); }
});

test('index.html: the composer is the design\'s field and Send; compose.js is the only script that reaches messages.send', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<p id="composer-note" class="composer-note" role="status" aria-live="polite" hidden><\/p><div id="composer" class="composer" data-region="composer">/);
  assert.match(html, /<div id="composer" class="composer" data-region="composer">/);
  assert.match(html, /<textarea id="composer-field" class="composer-field" rows="1" maxlength="4096" placeholder="Message" aria-label="Message" autocomplete="off"><\/textarea><button id="composer-send" class="button-accent" type="button" disabled>Send<\/button>/);
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(css, /textarea\.composer-field \{[^}]*min-height: var\(--size-control-lg\);[^}]*max-height: var\(--ws-composer-max\);/);
  for (const script of ['ui.js', 'chats.js', 'search.js', 'multichat.js', 'folders.js', 'transcript.js', 'requests.js']) {
    assert.doesNotMatch(await readFile(new URL(`../src/renderer/${script}`, import.meta.url), 'utf8'), /messages\.send|drafts\.(get|set)/, script);
  }
});

test('MSGR-11.79 N5 the field re-measures its height when its WIDTH changes (the text rewraps); a height-only change re-runs nothing', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    await c.open(ALICE);
    c.type('a line long enough to wrap once the field gets narrower');
    assert.equal(c.field.style.height, '40px', 'grown to its one-line content');
    // The window narrows: the same text now needs three lines (the platform's scrollHeight 120), with no input event.
    c.field.clientWidth = 200; c.field.height = 120;
    c.view.relayout();
    assert.equal(c.field.style.height, '120px', 'the measured height follows the rewrap');
    // A height-only resize (the width unchanged, as grow()'s own write causes) re-measures nothing.
    c.field.height = 200; c.view.relayout();
    assert.equal(c.field.style.height, '120px', 'no re-measure without a width change');
  } finally { await f.cleanup(); }
});

test('MSGR-11.79 N6 a refused (unsupported) send says the text is still in the field, and it is', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f), note = c.view.by('composer-note');
    await c.open(ALICE);
    // Blocked since the chat opened (the block:<aci> account-state key, as a blockSync sets it): the production answer is `unsupported`.
    const store = f.h.store(), state = store.get(accountNamespace, accountStateRecordId) ?? { format: accountStateFormat, versions: {} };
    await store.put(accountNamespace, accountStateRecordId, { ...state, versions: { ...state.versions, [`block:${alice}`]: [1, '1'] } });
    c.type('kept for later'); c.key({}); await c.answered(1);
    assert.deepEqual([c.node.dataset.state, c.field.value], ['unsupported', 'kept for later'], 'the text is back in the field');
    assert.equal(note.textContent, "Can't send to this chat. Your message is still here.", 'the note names what happened and that the text was kept');
  } finally { await f.cleanup(); }
});
