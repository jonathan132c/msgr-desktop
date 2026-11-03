// MSGR-14.6-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js in one
// vm context (fixtures/chats/chats-ui.mjs `composer: true`, via fixtures/search/search-ui.mjs), answered through the
// production dispatcher by the REAL message path (fixtures/messages/harness.mjs). Each wait is on the effect's own signal:
// #composer data-sends / data-edits per answered send / edit, #message-menu data-state, the transcript re-derive (polled by
// the fixture's controlled timers until what it shows changed, bounded and named).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
async function composer(f, bridge = f) {
  const view = await loadSearchUi(bridge, { composer: true });
  assert.ok(view.composeLoaded, 'compose.js ran');
  await view.rendered(1);
  const field = view.by('composer-field'), node = view.by('composer'), send = view.by('composer-send'), cancel = view.by('composer-cancel');
  const menu = view.by('message-menu'), t = view.by('transcript');
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const enter = () => field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`); };
  const sent = (n) => view.until(() => node.dataset.sends === String(n), `send ${n} answered`);
  const edited = (n) => view.until(() => node.dataset.edits === String(n), `edit ${n} answered`);
  /** Fires the controlled timers (the transcript's re-derive among them) until `ok` holds: bounded, named. */
  const rederive = async (ok, name) => {
    for (let i = 0; i < 10 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: a timer armed`); view.tick(); await view.idle(); }
    assert.ok(ok(), `${name}: ${JSON.stringify(t.children.map((n) => [n.className, n.dataset.editable ?? null, textOf(n)]))} ${node.dataset.state}`);
  };
  const own = () => t.children.filter((n) => n.className === 'msg-own');
  return { view, field, node, send, cancel, menu, t, calls, type, enter, open, sent, edited, rederive, own };
}
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const metaOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[1].textContent;

test('AC1/AC2 Up in the empty composer edits the newest own message; Save sends ONE edit; the SAME bubble is re-texted "Edited" with no scroll and no second row', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    await c.open(ALICE);
    c.type('the first wording'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'the sent message shows as editable');
    const bubble = c.own()[0];
    assert.deepEqual([bubble.tabIndex, bubble.getAttribute('role'), bubble.getAttribute('aria-haspopup'), bubble.getAttribute('aria-label')],
      [0, 'button', 'menu', 'Your message: the first wording'], 'keyboard-reachable, a named menu button (a role that supports aria-expanded)');
    // A transcript taller than its viewport, kept at the newest by transcript.js: the edit must not move it.
    c.t.clientHeight = 30; c.view.relayout(); await c.view.idle();
    const top = c.t.scrollTop;
    assert.ok(top > 0, 'the transcript scrolls (measured)');
    const up = c.field.dispatch('keydown', { key: 'ArrowUp' });
    assert.deepEqual([up.defaultPrevented, c.field.value, c.node.dataset.mode, c.send.textContent, c.cancel.hidden], [true, 'the first wording', 'edit', 'Save', false]);
    c.type('the second wording'); c.enter(); c.enter(); await c.edited(1);
    assert.deepEqual(c.calls('messages.edit'), [{ ref: await f.ref(ALICE), messageRef: bubble.dataset.messageRef, text: 'the second wording' }], 'exactly one edit');
    assert.deepEqual([c.field.value, c.node.dataset.mode, c.node.dataset.state, c.send.textContent, c.cancel.hidden], ['', 'compose', 'edited', 'Send', true]);
    await f.settled('edited');
    await c.rederive(() => textOf(bubble) === 'the second wording', 'the re-derive re-texted the kept bubble');
    assert.deepEqual(c.own(), [bubble], 'the same node, never a second row');
    assert.match(metaOf(bubble), / · Edited/);
    assert.equal(bubble.getAttribute('aria-label'), 'Your message: the second wording', 'the name follows the edited text');
    assert.equal(c.t.scrollTop, top, 'the position is unchanged');
    assert.equal(c.calls('messages.send').length, 1, 'the edit was never sent as a new message');
  } finally { await f.cleanup(); }
});

test('AC2 Cancel sends nothing: Escape or Cancel leaves edit mode with zero messages.edit calls and the prior draft back in the field', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    await c.open(ALICE);
    c.type('a message to fix'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'editable');
    const bubble = c.own()[0], puts = () => f.h.requests.filter((r) => r.method === 'PUT').length, before = puts();
    c.type('half typed');
    // The menu by a trusted right-click, then Edit: the draft waits while the message's text is edited.
    const opened = bubble.children[0].dispatch('contextmenu', { isTrusted: true });
    assert.deepEqual([opened.defaultPrevented, c.menu.hidden, c.menu.dataset.state], [true, false, 'open-context']);
    c.view.by('message-menu-edit').click();
    assert.deepEqual([c.menu.hidden, c.field.value, c.node.dataset.mode], [true, 'a message to fix', 'edit']);
    c.type('a changed mind');
    const esc = c.field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([esc.defaultPrevented, c.field.value, c.node.dataset.mode, c.send.textContent], [true, 'half typed', 'compose', 'Send']);
    // The keyboard menu (Shift+F10 on the focused bubble), Edit, then the Cancel button.
    bubble.dispatch('keydown', { key: 'F10', shiftKey: true, isTrusted: true });
    assert.equal(c.menu.dataset.state, 'open-key');
    c.view.by('message-menu-edit').click(); c.type('another change');
    c.cancel.click();
    assert.deepEqual([c.field.value, c.node.dataset.mode, c.cancel.hidden], ['half typed', 'compose', true]);
    await c.view.idle(); await f.settled('nothing to send');
    assert.deepEqual(c.calls('messages.edit'), [], 'no edit invoked');
    assert.equal(puts(), before, 'nothing left for the relay');
    assert.equal(textOf(bubble), 'a message to fix');
  } finally { await f.cleanup(); }
});

test('AC1 someone else\'s message cannot be edited through the UI: no Edit flag, no menu on it (nor on an untrusted event), and Up never picks it', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1);
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 1000, 'alice wrote this'))]);
    const c = await composer(f);
    await c.open(ALICE);
    await c.view.until(() => c.t.children.length === 1, 'the received message shows');
    const theirs = c.t.children[0];
    assert.equal(theirs.className, 'msg');
    assert.equal(theirs.dataset.editable, undefined);
    theirs.children[0].dispatch('contextmenu', { isTrusted: true });
    assert.equal(c.menu.hidden, true, 'no menu on a peer\'s message');
    const up = c.field.dispatch('keydown', { key: 'ArrowUp' });
    assert.deepEqual([up.defaultPrevented, c.node.dataset.mode ?? 'compose', c.field.value], [false, 'compose', ''], 'Up finds no message of this account');
    c.type('mine'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'own editable');
    c.own()[0].dispatch('contextmenu', {});
    assert.equal(c.menu.hidden, true, 'a synthetic (untrusted) contextmenu opens nothing');
    assert.deepEqual(c.calls('messages.edit'), []);
  } finally { await f.cleanup(); }
});

test('a refused edit is SAID in the composer note (too old / can\'t edit here / couldn\'t save), the text kept in edit mode; Cancel restores the draft', async () => {
  const f = await messagesFixture();
  try {
    let play = null;
    const c = await composer(f, { call: (channel, payload) => (channel === 'messages.edit' && play ? play() : f.call(channel, payload)) });
    const note = c.view.by('composer-note');
    await c.open(ALICE);
    c.type('to be refused'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'editable');
    c.field.dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(note.textContent, 'Editing your message. Press Escape to cancel.');
    c.type('refused wording');
    const said = { expired: "This message can't be edited any more. Messages can be edited for 24 hours.", unsupported: "Can't edit messages in this chat." };
    let n = 0;
    for (const state of ['expired', 'unsupported']) {
      play = async () => ({ schemaVersion: 1, edited: false, state });
      c.enter(); await c.edited(++n);
      assert.deepEqual([c.node.dataset.state, note.hidden, note.textContent, c.field.value, c.node.dataset.mode], [state, false, said[state], 'refused wording', 'edit']);
    }
    play = () => Promise.reject(new Error('refused'));
    c.enter(); await c.edited(++n);
    assert.equal(note.textContent, "Couldn't save the edit. Your text is still here. Try again.");
    c.cancel.click();
    assert.deepEqual([c.field.value, note.hidden, c.node.dataset.mode], ['', true, 'compose']);
  } finally { await f.cleanup(); }
});

test('index.html: the message menu (Edit) and the composer\'s hidden Cancel; workspace.css styles them with existing vars only', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="message-menu" class="folder-menu message-menu" role="menu" aria-label="Message" hidden><button id="message-menu-edit" class="folder-menu-item" type="button" role="menuitem" tabindex="-1">Edit<\/button><\/div>/);
  assert.match(html, /<button id="composer-send" class="button-accent" type="button" disabled>Send<\/button><button id="composer-cancel" class="composer-cancel" type="button" hidden>Cancel<\/button><\/div>/);
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const rules = css.split('\n').filter((l) => /message-menu|composer-cancel|data-editable/.test(l)).join('\n');
  assert.ok(rules.length > 0);
  // The editable bubble's ring is offset OUTSIDE the accent bubble, onto the page background: it must be the accent there
  // (on-accent nearly matches --color-bg in both themes), as the highlighted own bubble's offset ring is.
  assert.match(css, /\.msg-own\[data-editable="true"\]:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--color-accent\); outline-offset: var\(--ws-focus-ring\); \}/);
  assert.doesNotMatch(css.slice(css.indexOf('.message-menu {'), css.indexOf('.composer-cancel:focus-visible')), /#[0-9a-f]{3,8}\b|\d+px/i, 'no literal value');
});
