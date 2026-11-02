// MSGR-14.1-DESKTOP AC2 (and AC1 "render once") through the production UI: the verbatim ui.js + chats.js + search.js +
// transcript.js + compose.js in one vm context (fixtures/chats/chats-ui.mjs `composer: true`, via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs: messages.ts over the
// encrypted store, real libsignal on Alice's devices). Each wait is on the effect's own signal: #composer data-sends per
// answered send, data-saves per answered draft save, data-draft per restored draft, #transcript data-refreshed per re-derive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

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
    c.type('first message more');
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
