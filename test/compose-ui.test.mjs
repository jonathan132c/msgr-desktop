// MSGR-14.1-DESKTOP AC2 (and AC1 "render once") through the production UI: the verbatim ui.js + chats.js + search.js +
// transcript.js + compose.js in one vm context (fixtures/chats/chats-ui.mjs `composer: true`, via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs: messages.ts over the
// encrypted store, real libsignal on Alice's devices). Each wait is on the effect's own signal: #composer data-sends per
// answered send, data-saves per answered draft save, data-draft per restored draft, #transcript data-refreshed per re-derive.
// MSGR-14.25-DESKTOP (optimistic send): the bubble is in #transcript when the keypress returns, measured, while messages.send
// AND the relay's answer are still held; its data-state moves from pending to sent only once the relay acknowledged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { createUnacked, unackedTimestamps } from '../dist/main/send-state.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { entrypoint, within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self';
async function composer(f, bridge = f) {
  const view = await loadSearchUi(bridge, { composer: true });
  assert.ok(view.composeLoaded, 'compose.js ran');
  await view.rendered(1);
  const field = view.by('composer-field'), node = view.by('composer'), send = view.by('composer-send');
  const sends = () => view.calls.filter((c) => c.channel === 'messages.send');
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const key = (init) => field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, ...init });
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`); };
  const answered = (n) => view.until(() => node.dataset.sends === String(n), `send ${n} answered`);
  return { view, field, node, send, sends, type, key, open, answered };
}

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
    // Enter sends once, then the field clears once the main process took the text.
    const sending = c.key({});
    assert.equal(sending.defaultPrevented, true);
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
    // MSGR-14.25-DESKTOP: the field cleared at the keypress, so what is typed now is only the new text.
    assert.equal(c.field.value, '', 'cleared at once');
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
      ['unsupported', false, "Can't send to this chat.", 'to a closed chat', false], 'said, the text kept and Send enabled again');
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

// MSGR-14.25-DESKTOP. The transcript pair composed exactly as main.ts composes it (search-boundary.ts with send-state.ts
// createUnacked over the mailbox and the store), every other channel the fixture's production dispatcher; `hold(true)` keeps
// each messages.send in `held` until the scenario calls it. Test-local, so fixtures/messages/harness.mjs (a source of the
// digest-gated latency evidence) is unchanged.
function pendingBridge(f) {
  const handlers = Object.freeze({ ...f.handlers, ...searchBoundary(() => f.h.search, () => f.h.chats, () => f.h.clock.now, () => f.receipts, () => null, () => f.quotes,
    () => f.h.ctx.aci, createUnacked({ own: () => f.h.ctx.aci, mailbox: () => f.h.mailbox, store: () => f.h.store() })) });
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  let holding = false;
  const held = [];
  return { held, hold: (on) => { holding = on; },
    call: (channel, payload) => (channel === 'messages.send' && holding ? new Promise((resolve) => { held.push(() => resolve(call(channel, payload))); }) : call(channel, payload)) };
}
/** The local relay fake's answer to this computer's PUT /v1/messages/<alice> is held (computed as before, delivered only after
 * release()): `entered` resolves when the first one reached the relay. */
function holdRelay(f) {
  const inner = f.h.hooks.route;
  let enter, open, on = true;
  const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { open = resolve; });
  f.h.hooks.route = (method, path, body) => {
    const answer = inner(method, path, body);
    if (!on || !answer || method !== 'PUT' || path !== `/v1/messages/${alice}`) return answer;
    enter();
    // A thenable: the relay fake's async http adopts it, so the delivery session sees the answer only once released.
    return { status: answer.status, then: (ok) => { void released.then(() => ok(answer)); } };
  };
  return { entered, release: () => { on = false; open(); } };
}
/** One re-derive of the open chat that changed what shows (the poll's timer fired as often as it takes). */
async function rederive(c, name) {
  const t = c.view.by('transcript'), before = Number(t.dataset.refreshed ?? 0);
  await c.view.until(() => { if (Number(t.dataset.refreshed ?? 0) > before) return true; if (c.view.timers.length > 0) c.view.tick(); return false; }, name);
}

test('MSGR-14.25 AC: Enter shows the bubble within 200 ms of the keypress (measured; messages.send and the relay ack both still held), clears the field for more typing, keeps the bubble across a re-derive, and its state reaches sent only once the relay acked', async () => {
  const f = await messagesFixture();
  try {
    const b = pendingBridge(f), c = await composer(f, b), t = c.view.by('transcript');
    const own = (text) => t.children.filter((n) => n.className === 'msg-own' && n.children[0].textContent === text);
    await c.open(ALICE);
    b.hold(true);
    c.type('fast bubble');
    const pressedAt = performance.now(), press = c.key({}), returnedAt = performance.now();
    const [bubble] = own('fast bubble');
    assert.ok(bubble, 'the bubble is in #transcript when the keypress returns');
    assert.ok(returnedAt - pressedAt < 200, `keypress -> bubble ${returnedAt - pressedAt} ms (AC: within 200 ms)`);
    assert.equal(press.defaultPrevented, true);
    // Before relay acknowledgment by construction: messages.send itself has not been answered, and nothing reached the relay.
    assert.deepEqual([b.held.length, c.node.dataset.sends, f.puts(alice).length, t.children.at(-1)], [1, undefined, 0, bubble]);
    assert.deepEqual([bubble.dataset.optimistic, bubble.dataset.state, bubble.dataset.quotable, /^pending:\d+$/.test(bubble.dataset.messageRef)], ['true', 'pending', 'false', true]);
    assert.ok(!bubble.children.some((n) => n.tagName === 'BUTTON'), 'no action on the optimistic bubble');
    // The composer cleared and takes more typing while the send is in flight.
    assert.equal(c.field.value, '');
    c.type('typed meanwhile');
    assert.equal(c.field.value, 'typed meanwhile');
    // A re-derive that changed what shows (a reply arrives) while the send is in flight keeps the optimistic bubble.
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'a reply'))]);
    await rederive(c, 'the re-derive showed the reply');
    assert.deepEqual([own('fast bubble').length, own('fast bubble')[0], t.children.at(-1)], [1, bubble, bubble], 'kept, last');
    // (messages.send is still held, so the bridge is never idle here: settle the main process's receipt work instead.)
    await f.settled('the reply handled');
    // The send is taken; its relay PUT stays unanswered (every PUT to Alice is held from here on, so the text's is too).
    const relay = holdRelay(f);
    b.hold(false); b.held.shift()();
    await c.answered(1);
    await within(relay.entered, 'the text reached the relay, unanswered', 20000);
    assert.match(bubble.dataset.messageRef, /^[0-9a-f]{32}$/, 'the bubble is named by the answer\'s opaque ref');
    assert.equal(c.field.value, 'typed meanwhile', 'what was typed meanwhile stays');
    await rederive(c, 'the re-derive listed the sent message');
    const [shown] = own('fast bubble');
    assert.deepEqual([own('fast bubble').length, shown.dataset.messageRef, shown.dataset.optimistic, shown.dataset.state], [1, bubble.dataset.messageRef, undefined, 'pending'],
      'one node for the message, pending while the relay has not acked');
    assert.ok(f.h.mailbox.outbox().some((e) => e.state === 'pending'), 'the relay has not acknowledged it');
    const refs = t.children.map((n) => n.dataset.messageRef);
    assert.equal(new Set(refs).size, refs.length, 'one DOM node per message ref');
    // The relay acks: the same node reaches sent.
    relay.release(); await f.settled('the relay acknowledged');
    await rederive(c, 'the re-derive after the ack');
    assert.deepEqual([own('fast bubble').length, own('fast bubble')[0], shown.dataset.state], [1, shown, 'sent']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 a send that did not go takes its optimistic bubble back and puts the text in front of what was typed meanwhile, said as before', async () => {
  const f = await messagesFixture();
  try {
    let answer = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.send' ? new Promise((resolve) => { answer = resolve; }) : f.call(channel, payload)) });
    const t = c.view.by('transcript'), note = c.view.by('composer-note');
    await c.open(ALICE);
    c.type('to a closed chat'); c.key({});
    assert.deepEqual([t.children.filter((n) => n.dataset.optimistic === 'true').length, c.field.value], [1, '']);
    c.type(' and more');
    answer({ schemaVersion: 1, sent: false, state: 'unsupported', messageRef: '' }); await c.answered(1);
    assert.deepEqual([t.children.filter((n) => n.className === 'msg-own').length, c.field.value, note.textContent, c.node.dataset.state],
      [0, 'to a closed chat and more', "Can't send to this chat.", 'unsupported']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 an Enter pressed while a send is in flight sends the new text once that one answered: one send at a time, the first never twice', async () => {
  const f = await messagesFixture();
  try {
    let release = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.send' && release === null
      ? new Promise((resolve) => { release = () => resolve(f.call(channel, payload)); }) : f.call(channel, payload)) });
    await c.open(ALICE);
    c.type('first'); c.key({}); c.type('second'); c.key({});
    assert.equal(c.sends().length, 1, 'one in flight');
    release(); await c.answered(2);
    assert.deepEqual([c.sends().map((s) => JSON.parse(s.payload).text), c.field.value], [['first', 'second'], '']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 send-state: an own message is unacknowledged while retained or while a text entry of it is pending, or parked with none sent', () => {
  const entry = (id, timestamp, state) => ({ id, destinationAci: alice, timestamp, messages: [], state, reason: state === 'parked' ? 'stale-devices' : null });
  const entries = [entry('message-100-1', 100, 'pending'), entry('message-200-1', 200, 'parked'), entry('message-200-2', 200, 'sent'), entry('message-300-1', 300, 'parked'),
    entry('message-group-400-3', 400, 'pending'), entry('message-450-1', 450, 'sent'), entry('account-sync-500-1', 500, 'pending'), entry('message-typing-600', 600, 'pending'),
    entry('message-700-1', 701, 'pending')];
  assert.deepEqual([...unackedTimestamps(entries, [{ timestamp: 800 }])].sort((a, b) => a - b), [100, 300, 400, 800]);
  const own = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', store = { get: () => undefined };
  const unacked = createUnacked({ own: () => own, mailbox: () => ({ outbox: () => entries }), store: () => store })();
  assert.deepEqual([unacked(`${own}:100`), unacked(`${own}:450`), unacked(`${alice}:100`)], [true, false, false]);
  assert.equal(createUnacked({ own: () => null, mailbox: () => ({ outbox: () => entries }), store: () => store })(), null, 'unlinked: no claim');
  assert.equal(createUnacked({ own: () => own, mailbox: () => ({ outbox: () => { throw new Error('unreadable'); } }), store: () => store })(), null, 'unreadable: no claim');
});
