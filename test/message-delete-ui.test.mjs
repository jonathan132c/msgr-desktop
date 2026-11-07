// MSGR-14.7-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js + quote.js +
// delete.js in one vm context (fixtures/chats/chats-ui.mjs `composer`, `quotes`, `deletes`, via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs). Each wait is on the
// effect's own signal: #message-delete-confirm data-state / data-answers, #composer data-sends, the transcript re-derive (polled
// by the fixture's controlled timers until what it shows changed, bounded and named).
import test from 'node:test';
import assert from 'node:assert/strict';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const deleteOf = (n) => n.children.find((k) => k.className === 'msg-delete') ?? null;

/** Alice's chat open in the production UI with one own message and one of hers. */
async function setup(f) {
  const view = await loadSearchUi(f, { composer: true, quotes: true, deletes: true });
  assert.ok(view.composeLoaded && view.quoteLoaded && view.deleteLoaded, 'compose.js, quote.js and delete.js ran');
  await view.rendered(1);
  const t = view.by('transcript'), box = view.by('message-delete-confirm'), field = view.by('composer-field'), composer = view.by('composer');
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const rederive = async (ok, name) => {
    for (let i = 0; i < 10 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: a timer armed`); view.tick(); await view.idle(); }
    assert.ok(ok(), `${name}: ${JSON.stringify(t.children.map(textOf))}`);
  };
  const loads = view.signals.transcript.length;
  view.row(ALICE).click(); await view.until(() => view.signals.transcript.length > loads, 'Alice opened');
  field.value = 'quartz-ui-mine'; field.dispatch('input'); field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  await view.until(() => composer.dataset.sends === '1', 'send answered'); await f.settled('sent');
  for (const n of [1, 2]) await f.reads(f.device(alice, n)); // her session to this computer comes from what she read
  await f.deliver([await f.frame(f.device(alice, 1), textDoc(f.h.clock.now + 1, 'quartz-ui-hers'))]);
  await rederive(() => t.children.length === 2 && t.children.some((n) => n.className === 'msg-own' && n.dataset.editable === 'true'), 'both messages show');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  await f.h.phoneReads();
  const mine = t.children.find((n) => n.className === 'msg-own'), hers = t.children.find((n) => n.className === 'msg');
  return { view, t, box, field, calls, rederive, mine, hers, ok: view.by('message-delete-ok'), cancel: view.by('message-delete-cancel') };
}

test('MSGR-14.7 AC1 every row has a named Delete for me action; a TRUSTED Delete in the confirm sends ONE messages.delete and the bubble leaves in place', async () => {
  const f = await messagesFixture();
  try {
    const u = await setup(f), action = deleteOf(u.hers);
    for (const row of [u.mine, u.hers]) {
      const b = deleteOf(row);
      assert.deepEqual([b?.tagName, b?.type, b?.tabIndex, b?.getAttribute('aria-label'), b?.getAttribute('aria-haspopup'), b?.dataset.action], ['BUTTON', 'button', 0, 'Delete for me', 'dialog', 'delete']);
    }
    assert.equal(u.mine.children.at(-1).className, 'msg-actions', 'the Edit trigger stays the own bubble\'s last child');
    action.click();
    assert.deepEqual([u.box.hidden, u.box.dataset.state, u.view.focused() === u.cancel, action.getAttribute('aria-expanded')], [false, 'open', true, 'true'], 'opened with focus on Cancel');
    u.ok.dispatch('click', { isTrusted: true });
    await u.view.until(() => u.box.dataset.answers === '1', 'delete answered');
    assert.deepEqual(u.calls('messages.delete'), [{ ref: await f.ref(ALICE), messageRef: u.hers.dataset.messageRef }], 'exactly one delete, by the opaque refs');
    assert.deepEqual([u.box.hidden, u.box.dataset.answer, u.view.focused() === u.field, u.view.by('composer-note').textContent], [true, 'deleted', true, 'Message deleted for you.']);
    await f.settled('deleted');
    await u.rederive(() => u.t.children.length === 1, 'the deleted bubble left');
    assert.deepEqual(u.t.children, [u.mine], 'only the deleted row went; the other node is kept');
    assert.equal(JSON.parse((await f.h.phoneReads())[0]).kind, 'deleteSync');
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 AC2 context-menu Cancel leaves it intact: Cancel, Escape and an untrusted Delete click from either menu send NOTHING, focus goes back to the row', async () => {
  const f = await messagesFixture();
  try {
    const u = await setup(f), puts = () => f.h.requests.filter((r) => r.method === 'PUT').length, before = puts();
    // The own bubble's message menu (trusted right-click), Delete for me, then Cancel.
    u.mine.children[0].dispatch('contextmenu', { isTrusted: true });
    assert.equal(u.view.by('message-menu').dataset.state, 'open-context');
    u.view.by('message-menu-delete').dispatch('click', { isTrusted: true });
    assert.deepEqual([u.view.by('message-menu').hidden, u.box.hidden, u.view.focused() === u.cancel], [true, false, true]);
    u.cancel.click();
    assert.deepEqual([u.box.hidden, u.box.dataset.answer, u.view.focused() === deleteOf(u.mine)], [true, 'cancelled', true], 'focus restored to the row');
    // A peer row's menu (quote.js, trusted right-click), Delete for me, then Escape.
    u.hers.children[0].dispatch('contextmenu', { isTrusted: true });
    assert.equal(u.view.by('quote-menu').hidden, false);
    u.view.by('quote-menu-delete').dispatch('click', { isTrusted: true });
    assert.deepEqual([u.view.by('quote-menu').hidden, u.box.hidden], [true, false]);
    const esc = u.box.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([esc.defaultPrevented, u.box.hidden, u.box.dataset.answer, u.view.focused() === deleteOf(u.hers)], [true, true, 'cancelled', true]);
    // A script-made (untrusted) Delete click, and an untrusted menu item, delete nothing.
    deleteOf(u.hers).click();
    u.ok.click();
    assert.equal(u.box.hidden, false, 'still asking');
    u.cancel.click();
    u.hers.children[0].dispatch('contextmenu', { isTrusted: true });
    u.view.by('quote-menu-delete').click();
    assert.equal(u.box.hidden, true, 'an untrusted menu item opens nothing');
    await u.view.idle(); await f.settled('nothing sent');
    assert.deepEqual(u.calls('messages.delete'), [], 'no delete invoked');
    assert.equal(puts(), before, 'nothing left for the relay');
    assert.deepEqual(await f.h.phoneReads(), [], 'no deleteSync');
    await u.rederive(() => u.t.children.length === 2, 'both rows still show');
    assert.deepEqual(u.t.children.map(textOf).sort(), ['quartz-ui-hers', 'quartz-ui-mine']);
  } finally { await f.cleanup(); }
});

test('MSGR-14.7 the quote menu\'s arrows / Home / End move between its two items only: with the menu left open, the composer keeps its keys', async () => {
  const f = await messagesFixture();
  try {
    const u = await setup(f), menu = u.view.by('quote-menu'), reply = u.view.by('quote-menu-reply'), del = u.view.by('quote-menu-delete');
    u.hers.children[0].dispatch('contextmenu', { isTrusted: true });
    assert.deepEqual([menu.hidden, u.view.focused() === reply], [false, true], 'the menu opened with focus on Reply');
    // Inside the menu the keys move between its items.
    assert.equal(reply.dispatch('keydown', { key: 'ArrowDown' }).defaultPrevented, true);
    assert.equal(u.view.focused(), del, 'ArrowDown: Delete for me');
    del.dispatch('keydown', { key: 'Home' });
    assert.equal(u.view.focused(), reply, 'Home: Reply');
    reply.dispatch('keydown', { key: 'End' });
    assert.equal(u.view.focused(), del, 'End: Delete for me');
    // The keyboard user moves on to the composer with the menu still open: its caret keys are its own.
    // (a non-empty field, so Up is caret movement, never compose.js's edit-the-last-message shortcut)
    u.field.focus(); u.field.value = 'a draft line'; u.field.dispatch('input');
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End']) {
      const e = u.field.dispatch('keydown', { key });
      assert.deepEqual([key, e.defaultPrevented, u.view.focused() === u.field], [key, false, true], `${key} in the composer is not taken by the open menu`);
    }
    assert.deepEqual(u.calls('messages.delete'), [], 'nothing deleted');
  } finally { await f.cleanup(); }
});
