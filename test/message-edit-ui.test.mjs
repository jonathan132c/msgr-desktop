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
import { loadMultiTranscriptUi, multiTranscriptFixture } from './fixtures/transcript/transcript-ui.mjs';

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
const actionsOf = (n) => n.children.find((k) => k.className === 'msg-actions') ?? null;
/** True when `node` sits inside an element exposed as a button (its children are presentational there). */
const inButton = (node) => { for (let e = node.parentNode; e; e = e.parentNode) if (e.getAttribute?.('role') === 'button' || e.tagName === 'BUTTON') return true; return false; };
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const metaOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[1].textContent;

test('AC1/AC2 Up in the empty composer edits the newest own message; Save sends ONE edit; the SAME bubble is re-texted "Edited" with no scroll and no second row', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    await c.open(ALICE);
    c.type('the first wording'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'the sent message shows as editable');
    const bubble = c.own()[0], actions = actionsOf(bubble);
    assert.deepEqual([bubble.getAttribute('role'), bubble.getAttribute('aria-haspopup'), bubble.getAttribute('aria-expanded'), bubble.getAttribute('aria-label')],
      [null, null, null, null], 'the bubble keeps its content semantics: no role, popup state or name of its own');
    assert.ok(actions !== null, 'a separate menu trigger');
    assert.deepEqual([actions.tagName, actions.type, actions.tabIndex, actions.getAttribute('aria-label'), actions.getAttribute('aria-haspopup'), actions.getAttribute('aria-expanded'), bubble.children.at(-1) === actions],
      ['BUTTON', 'button', 0, 'Message actions', 'menu', 'false', true], 'keyboard-reachable, a named menu button, after the text and meta');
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
    assert.deepEqual([bubble.children.filter((n) => n.className === 'msg-actions').length, bubble.getAttribute('aria-label')], [1, null], 'one trigger, kept in place; the bubble still has no name of its own');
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
    // The keyboard menu (Shift+F10 on the focused actions button), Edit, then the Cancel button.
    actionsOf(bubble).dispatch('keydown', { key: 'F10', shiftKey: true, isTrusted: true });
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

test('an editable own bubble keeps its links, time and receipt for assistive tech: the menu trigger is a separate button whose aria-expanded follows the menu, with focus back on it', async () => {
  const f = await messagesFixture();
  try {
    const c = await composer(f);
    const menuKey = (key) => c.menu.dispatch('keydown', { key });
    await c.open(ALICE);
    c.type('see https://example.com/a now'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'editable');
    const bubble = c.own()[0], link = bubble.children[0].children.find((n) => n.className === 'msg-link'), actions = actionsOf(bubble);
    assert.ok(link, 'the message link renders');
    assert.notEqual(bubble.children[1].textContent, '', 'the meta line (time) is there');
    // Nothing that carries the message's content is inside a button, and no name replaces its text.
    assert.deepEqual([bubble.getAttribute('role'), bubble.getAttribute('aria-label'), inButton(link), inButton(bubble.children[0]), inButton(bubble.children[1])],
      [null, null, false, false, false], 'links keep link semantics; text and meta are read');
    assert.deepEqual([link.getAttribute('role'), link.tabIndex], ['link', 0]);
    // Shift+F10 on the bubble itself opens nothing (it is not a control); on the actions button it opens the menu.
    bubble.dispatch('keydown', { key: 'F10', shiftKey: true, isTrusted: true });
    assert.equal(c.menu.hidden, true, 'the bubble is not the trigger');
    actions.focus();
    actions.dispatch('keydown', { key: 'F10', shiftKey: true, isTrusted: true });
    assert.deepEqual([c.menu.hidden, c.menu.dataset.state, actions.getAttribute('aria-expanded')], [false, 'open-key', 'true']);
    menuKey('Escape');
    assert.deepEqual([c.menu.hidden, actions.getAttribute('aria-expanded'), c.view.focused() === actions], [true, 'false', true], 'Escape closes it, focus back on the trigger');
    // Enter or Space on the button opens it; so does a trusted click, whose own bubbling does not close it again.
    const enter = actions.dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.deepEqual([enter.defaultPrevented, c.menu.hidden, actions.getAttribute('aria-expanded')], [true, false, 'true']);
    menuKey('Escape');
    actions.dispatch('keydown', { key: ' ', isTrusted: true });
    assert.equal(c.menu.hidden, false, 'Space opens it');
    menuKey('Escape');
    actions.dispatch('click', { isTrusted: true });
    assert.deepEqual([c.menu.hidden, c.menu.dataset.state, actions.getAttribute('aria-expanded')], [false, 'open-click', 'true']);
    menuKey('Escape');
    actions.dispatch('click', {});
    assert.equal(c.menu.hidden, true, 'a synthetic (untrusted) click opens nothing');
    assert.deepEqual(c.calls('messages.edit'), []);
  } finally { await f.cleanup(); }
});

test('an own bubble\'s menu trigger is inert in a multi-chat preview column and live again once handed back; at 24 h it is removed and the content stays', async () => {
  // Priya's seeded own message (fixtures/search/state.mjs) is an hour old at the fixture's clock T, so still editable.
  const f = await multiTranscriptFixture({ long: 0 });
  try {
    const view = await loadMultiTranscriptUi(f);
    await view.open('Priya Lal');
    const bubble = view.t.children.find((n) => n.className === 'msg-own'), actions = actionsOf(bubble);
    assert.ok(actions !== null, 'the own message shows as editable');
    assert.deepEqual([actions.tabIndex, actions.getAttribute('aria-disabled'), bubble.getAttribute('role')], [0, null, null], 'live in the active transcript');
    view.toggle();
    const n = view.signals.transcript.length;
    view.add('Mara Okafor');
    await view.until(() => view.signals.transcript.length > n, 'Mara loaded'); await view.settled('Mara load');
    assert.equal(bubble.parentNode, view.column('Priya Lal').children[1], 'the bubble now sits in the preview column');
    assert.deepEqual([actions.tabIndex, actions.getAttribute('aria-disabled')], [-1, 'true'], 'out of the Tab order and announced as unavailable');
    const m = view.signals.transcript.length;
    view.column('Priya Lal').click();
    await view.until(() => view.signals.transcript.length > m, 'Priya handed back'); await view.settled('kept hand-back');
    assert.deepEqual([actionsOf(bubble), actions.tabIndex, actions.getAttribute('aria-disabled')], [actions, 0, null], 'live again in the active transcript');
    // 24 h after it was sent the main process stops calling it editable: the re-derive removes the trigger from the kept bubble.
    f.clock.now += 23 * 60 * 60 * 1000;
    await view.poll();
    // MSGR-14.4-DESKTOP: the bubble also keeps its Reply action (button.msg-reply), and MSGR-14.5-DESKTOP its React action
    // (button.msg-react, a direct chat), and MSGR-14.7-DESKTOP its Delete for me action (button.msg-delete), none an edit affordance.
    assert.deepEqual([bubble.parentNode === view.t, bubble.dataset.editable, actionsOf(bubble), Array.from(bubble.children).map((c) => c.className)],
      [true, undefined, null, ['', 'msg-meta', 'msg-reply', 'msg-react', 'msg-delete']], 'the same bubble, text and meta (and its Reply, React and Delete actions) only');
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

test('MSGR-11.85 N2 the 44 px message actions trigger sits out of the own bubble\'s column flow, so an editable bubble gains no extra row; target, ring and DOM order kept', async () => {
  // Rule level: the node:test DOM does no CSS layout (and the repo does not pixel-diff); DOM order is pinned by the tests above.
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const rule = css.match(/\n\.msg-actions \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /position: absolute;/, 'out of the flex column flow');
  assert.doesNotMatch(rule, /align-self/, 'no longer a flex item of the bubble');
  assert.match(rule, /min-width: var\(--size-control\); height: var\(--size-control\);/, 'the 44 px target kept');
  assert.match(css, /\n\.msg-own \{ position: relative; \}/, 'the own bubble is its containing block');
  // The button spans its inset plus its width from the bubble's right edge; the whole content column (text, links, meta line,
  // reaction chips, whichever row is last) ends there, so nothing in flow lies under its hit area.
  assert.match(rule, /right: calc\(2 \* var\(--ws-focus-ring\)\);/, 'inset by two focus rings');
  assert.match(css, /\n\.msg-own:has\(> \.msg-actions\) \{ padding-right: calc\(var\(--size-control\) \+ 2 \* var\(--ws-focus-ring\)\); \}/,
    'the bubble\'s content column clears the button\'s inset and width');
  assert.doesNotMatch(css, /> \.msg-meta \{ margin-right/, 'room is not reserved on one row only');
  assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|\d+px/i, 'no literal value');
});

test('MSGR-11.85 N3 the message menu closes once its row stops being editable while open (24 h passed): focus moves to the composer field and Edit sends nothing', async () => {
  const f = await messagesFixture();
  try {
    // The chat's disappearing timer off, so the message outlives its 24 h edit window (else both end at the same instant).
    const c = await composer(f);
    const note = c.view.by('composer-note'), edit = c.view.by('message-menu-edit');
    await c.open('Note to Self');
    c.type('about to lapse'); c.enter(); await c.sent(1); await f.settled('sent');
    await c.rederive(() => c.own().some((n) => n.dataset.editable === 'true'), 'editable');
    const bubble = c.own()[0], actions = actionsOf(bubble);
    // Control: Edit from the open menu still enters edit mode while the row is editable.
    actions.focus(); actions.dispatch('keydown', { key: 'Enter', isTrusted: true });
    edit.click();
    assert.deepEqual([c.node.dataset.mode, c.field.value], ['edit', 'about to lapse'], 'a normal Edit still edits');
    c.cancel.click();
    actions.focus(); actions.dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.deepEqual([c.menu.hidden, c.view.focused() === edit], [false, true], 'the menu is open with focus on Edit');
    f.h.clock.now += 24 * 60 * 60 * 1000;
    await c.rederive(() => bubble.dataset.editable === undefined && actionsOf(bubble) === null, 'the re-derive ended editability at 24 h');
    assert.equal(bubble.parentNode, c.t, 'the message itself stays (Note to Self has no disappearing timer): only its editability lapsed');
    await c.view.idle();
    assert.deepEqual([c.menu.hidden, c.menu.dataset.state, c.view.focused() === c.field], [true, 'closed', true], 'closed, focus on the field, never left in the hidden menu');
    edit.click();
    assert.deepEqual([c.node.dataset.mode, c.calls('messages.edit')], ['compose', []], 'Edit then does nothing it could not do');
    assert.notEqual(note.textContent, 'Editing your message. Press Escape to cancel.');
  } finally { await f.cleanup(); }
});

test('index.html: the message menu (Edit) and the composer\'s hidden Cancel; workspace.css styles them with existing vars only', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="message-menu" class="folder-menu message-menu" role="menu" aria-label="Message" hidden><button id="message-menu-edit" class="folder-menu-item" type="button" role="menuitem" tabindex="-1">Edit<\/button><button id="message-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button><button id="message-menu-delete" class="folder-menu-item" type="button" role="menuitem" tabindex="-1">Delete for me<\/button><\/div>/);
  assert.match(html, /<button id="composer-send" class="button-accent" type="button" disabled>Send<\/button><button id="composer-cancel" class="composer-cancel" type="button" hidden>Cancel<\/button><\/div>/);
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const rules = css.split('\n').filter((l) => /message-menu|composer-cancel|msg-actions/.test(l)).join('\n');
  assert.ok(rules.length > 0);
  // The bubble is no longer a focus target (its content stays plain); the trigger is a 44 px control whose ring is drawn
  // inside the accent bubble, so in on-accent, as the file block's buttons are.
  assert.doesNotMatch(css, /msg-own\[data-editable/);
  assert.match(css, /\.msg-actions \{[^}]*min-width: var\(--size-control\); height: var\(--size-control\);/);
  assert.match(css, /\.msg-actions:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--color-on-accent\); outline-offset: var\(--ws-focus-ring\); \}/);
  assert.doesNotMatch(css.slice(css.indexOf('.message-menu {'), css.indexOf('.composer-cancel:focus-visible')), /#[0-9a-f]{3,8}\b|\d+px/i, 'no literal value');
});
