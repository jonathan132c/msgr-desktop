// MSGR-14.7-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js + quote.js +
// delete.js in one vm context (fixtures/chats/chats-ui.mjs `composer`, `quotes`, `deletes`, via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs). Each wait is on the
// effect's own signal: #message-delete-confirm data-state / data-answers, #composer data-sends, the transcript re-derive (polled
// by the fixture's controlled timers until what it shows changed, bounded and named).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const deleteOf = (n) => n.children.find((k) => k.className === 'msg-delete') ?? null;

/** Alice's chat open in the production UI with one own message and one of hers. */
async function setup(f, extra = {}) {
  const view = await loadSearchUi(f, { composer: true, quotes: true, deletes: true, ...extra });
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

// Review PRRT_kwDOVVY93c602Ucp: with pins.js loaded the quote menu shows THREE items (Reply, Pin, Delete for me). pins.js's menu
// listener is the one arrow-key owner; quote.js's document listener runs after it and must defer (defaultPrevented), or it
// re-focuses Reply / Delete for me and Pin is unreachable by keyboard (the items are tabindex=-1).
test('MSGR-14.7 with pins.js loaded the quote menu\'s arrows reach Pin: Reply -> Pin -> Delete for me -> Reply, Up from Delete is Pin, Home / End', async () => {
  const f = await messagesFixture();
  try {
    const u = await setup(f, { pins: true });
    assert.ok(u.view.pinsLoaded, 'pins.js ran');
    const reply = u.view.by('quote-menu-reply'), pin = u.view.by('quote-menu-pin');
    u.hers.children[0].dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 }); await u.view.idle();
    assert.deepEqual([u.view.by('quote-menu').hidden, pin.hidden, u.view.focused() === reply], [false, false, true], 'the menu shows Pin, focus on Reply');
    const key = (k) => { const e = u.view.focused().dispatch('keydown', { key: k }); assert.equal(e.defaultPrevented, true, `${k} taken`); return u.view.focused()?.id ?? ''; };
    assert.deepEqual(['ArrowDown', 'ArrowDown', 'ArrowDown'].map(key), ['quote-menu-pin', 'quote-menu-delete', 'quote-menu-reply'], 'ArrowDown walks every shown item and wraps');
    assert.deepEqual(['End', 'ArrowUp', 'ArrowUp', 'ArrowUp'].map(key), ['quote-menu-delete', 'quote-menu-pin', 'quote-menu-reply', 'quote-menu-delete'], 'ArrowUp from Delete for me is Pin, and wraps');
    assert.deepEqual(['Home'].map(key), ['quote-menu-reply'], 'Home: the first shown item');
    assert.deepEqual(u.calls('messages.delete'), [], 'nothing deleted');
  } finally { await f.cleanup(); }
});

// The row actions sit in one side column, so a third-slot Delete reaches down into the next row, where that row's own
// (invisible) Reply / React sit later in the DOM and paint above it. A hidden action must never take the pointer, and the
// hovered or focused row must stack above its neighbours, so the pointer on row N's Delete reaches row N's Delete.
test('MSGR-14.7 hidden row actions take no pointer events and the hovered row stacks above the next one', async () => {
  const css = (await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, s, b]) => ({ sel: s.split(',').map((x) => x.trim()), body: b }));
  const decl = (has, prop) => rules.filter((r) => has(r.sel))
    .map((r) => r.body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`))?.[1].trim()).filter(Boolean);
  for (const action of ['msg-reply', 'msg-react', 'msg-delete']) {
    // MSGR-11.112 nit 7: an action's button block may be shared with another action's (one selector list of bare action classes).
    const own = (s) => s.includes(`.${action}`) && s.every((x) => /^\.msg-(reply|react|delete)$/.test(x));
    assert.deepEqual(decl(own, 'pointer-events'), ['none'], `.${action} is inert while hidden`);
    const shown = [`.msg:hover .${action}`, `.msg-own:hover .${action}`, `.${action}:focus-visible`];
    assert.deepEqual(decl((s) => shown.every((x) => s.includes(x)), 'pointer-events'), ['auto'], `.${action} takes the pointer once shown`);
  }
  assert.deepEqual(decl((s) => s.includes('.msg-react[aria-expanded="true"]'), 'pointer-events'), ['auto'], 'an open React action stays live');
  const raised = ['.msg:hover', '.msg-own:hover', '.msg:focus-within', '.msg-own:focus-within'];
  assert.equal(decl((s) => raised.every((x) => s.includes(x)), 'z-index').length, 1, 'a hovered or focused row stacks above its neighbours');
  // The actions sit one --ws-gap outside the row's box, and the slots are --ws-gap-xs apart: a pointer crossing either would
  // leave the row, turning its actions off before it arrives. The hovered row's own ::before bridges the gap and the column of
  // its slots (only while hovered, so an idle row's bridge never takes a neighbour's pointer; MSGR-11.112 N5 pins its height
  // per action count), and paints BEFORE the positioned actions, so it never covers them.
  for (const [row, side] of [['.msg', 'left'], ['.msg-own', 'right']]) {
    const bridge = (s) => s.includes(`${row}:hover::before`);
    assert.deepEqual(decl(bridge, 'position'), ['absolute'], `${row}: the bridge is positioned`);
    assert.deepEqual(decl(bridge, 'top'), ['0'], `${row}: from the first slot's top`);
    assert.deepEqual(decl(bridge, side), ['100%'], `${row}: on the actions' side`);
    assert.deepEqual(decl(bridge, 'width'), ['calc(var(--ws-gap) + var(--size-control))'], `${row}: across the gap and the column`);
    assert.deepEqual(decl(bridge, 'height'), ['var(--size-control)'], `${row}: one slot by default (MSGR-11.112 N5)`);
    assert.equal(rules.some((r) => r.sel.some((x) => x.includes('::before') && !x.includes(':hover') && /^\.msg(-own)?(\s|::|$)/.test(x))), false,
      `${row}: no bridge on an idle row`);
  }
});

// MSGR-11.112-DESKTOP (review nits of MSGR-14.7-DESKTOP; tests named MSGR-11.112 N<k>). Pre-fix red run retained as
// fixtures/message-delete/retained/msgr-11-112-prefix-red.log (fixtures/message-delete/prefix-red-msgr-11-112.mjs <base>).

// Nit 5, at the shipped-CSS rule level (the node:test DOM does no layout and has no :hover; the MSGR-11.66 / 11.85 structural
// pin): the hovered row's bridge is as tall as the slots the row uses, never a fixed three. Slot 1 holds Reply / React (level)
// or a lone Delete (the :not(:has()) rule); slot 2 holds Delete only under a Reply or React action.
test('MSGR-11.112 N5 the hovered row\'s ::before bridge is one slot tall, two only when Delete sits under a Reply or React action', async () => {
  const css = (await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, s, b]) => ({ sel: s.trim(), body: b }));
  const heights = (selector) => rules.filter((r) => r.sel.split(/,\s*(?![^()]*\))/).map((x) => x.trim()).includes(selector))
    .map((r) => r.body.match(/(?:^|;)\s*height\s*:\s*([^;]+)/)?.[1].trim()).filter(Boolean);
  for (const row of ['.msg', '.msg-own']) {
    assert.deepEqual(heights(`${row}:hover::before`), ['var(--size-control)'], `${row}: one slot (a lone Delete, or Reply / React level)`);
    assert.deepEqual(heights(`${row}:has(> .msg-delete):has(> .msg-reply, > .msg-react):hover::before`), ['calc(2 * var(--size-control) + var(--ws-gap-xs))'],
      `${row}: two slots and their gap when Delete is under a Reply or React action`);
  }
  assert.equal(/3 \* var\(--size-control\)/.test(css), false, 'no three-slot height is left anywhere');
});

test('MSGR-11.112 N6 the Delete for me confirm in Note to Self does not say other people keep their copy; a direct chat\'s still does', async () => {
  const f = await messagesFixture();
  try {
    const u = await setup(f), copy = u.view.by('message-delete-copy'), self = u.view.by('message-delete-copy-self');
    const shown = () => [copy, self].filter((p) => p && !p.hidden).map((p) => p.textContent);
    const others = 'The other people in the chat keep their copy.';
    deleteOf(u.hers).click();
    assert.equal(shown().join(' ').includes(others), true, 'a direct chat: the other person keeps their copy');
    assert.equal(u.box.getAttribute('aria-describedby'), 'message-delete-copy');
    u.cancel.click();
    // Note to Self: one own message there, then its Delete for me action.
    const loads = u.view.signals.transcript.length, composer = u.view.by('composer');
    u.view.row('Note to Self').click(); await u.view.until(() => u.view.signals.transcript.length > loads, 'Note to Self opened');
    u.field.value = 'quartz-ui-note'; u.field.dispatch('input'); u.field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await u.view.until(() => composer.dataset.sends === '2', 'note send answered'); await f.settled('note sent');
    await u.rederive(() => u.t.children.length === 1 && deleteOf(u.t.children[0]) !== null && deleteOf(u.t.children[0]).disabled !== true, 'the note shows with its Delete for me');
    deleteOf(u.t.children[0]).click();
    assert.equal(u.box.hidden, false, 'the confirm opened');
    assert.ok(self, 'the markup carries a Note to Self copy');
    assert.deepEqual(shown(), ['It is removed from this computer and your other linked devices.'], 'Note to Self: no other people are named');
    assert.equal(u.box.getAttribute('aria-describedby'), 'message-delete-copy-self', 'the dialog is described by the copy it shows');
    u.cancel.click();
    assert.deepEqual(u.calls('messages.delete'), [], 'nothing deleted');
  } finally { await f.cleanup(); }
});
