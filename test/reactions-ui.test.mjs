// MSGR-14.5-DESKTOP AC2 (keyboard-accessible picker) through the production UI: the verbatim ui.js + chats.js + search.js +
// transcript.js + compose.js + quote.js + reactions.js in one vm context (fixtures/chats/chats-ui.mjs `composer, quotes,
// reactions`, via fixtures/search/search-ui.mjs), answered through the production dispatcher by the REAL message path
// (fixtures/messages/harness.mjs). Measured, not presence-only: which element HAS focus after each key, the roving tabindex,
// aria-expanded / aria-pressed, the exact messages.react calls (none for an untrusted click), the one live-region announcement
// per answer (the fixture's screen-reader model), the chips repainted on the SAME bubble node. Each wait is on the effect's own
// signal: #reaction-live data-answers per answer, #reaction-bar / #reaction-picker data-state, the transcript re-derive (polled
// by the fixture's controlled timers until what it shows changed, bounded and named).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { ids, loadMultiTranscriptUi, multiTranscriptFixture } from './fixtures/transcript/transcript-ui.mjs';

const ALICE = 'Alice Liddell', STALL_MS = 20_000;
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const reactOf = (n) => n.children.find((k) => k.className === 'msg-react') ?? null;
const chipsOf = (n) => ((n.className === 'msg-own' ? n : n.children[0]).children.find((k) => k.className === 'msg-reactions') ?? null);
/** Alice's text received, and one of this account's, before the UI loads. */
async function seeded() {
  const f = await messagesFixture(), a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
  await f.pairWith(a1);
  await f.deliver([await f.frame(a1, textDoc(T, 'alice asks'))]);
  await f.call('messages.send', { ref: await f.ref(ALICE), text: 'i answer', quoteRef: '' }); await f.settled('sent');
  return f;
}
async function reacting(f) {
  const view = await loadSearchUi(f, { composer: true, quotes: true, reactions: true });
  assert.ok(view.reactionsLoaded, 'reactions.js ran');
  await view.rendered(1);
  const t = view.by('transcript'), bar = view.by('reaction-bar'), picker = view.by('reaction-picker'), live = view.by('reaction-live');
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`, STALL_MS); };
  const row = (text) => t.children.find((n) => textOf(n) === text);
  const options = () => bar.children.filter((b) => b.className === 'reaction-option');
  const grid = () => view.by('reaction-grid').children;
  const calls = () => view.calls.filter((c) => c.channel === 'messages.react').map((c) => JSON.parse(c.payload));
  const answered = (n) => view.until(() => live.dataset.answers === String(n), `reaction ${n} answered`, STALL_MS);
  const rederive = async (ok, name) => {
    for (let i = 0; i < 10 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: a timer armed`, STALL_MS); view.tick(); await view.idle(); }
    assert.ok(ok(), name);
  };
  const key = (node, k, init = {}) => node.dispatch('keydown', { key: k, isTrusted: true, ...init });
  return { view, t, bar, picker, live, open, row, options, grid, calls, answered, rederive, key };
}

test('AC2 the hover React action opens the six-emoji row by a trusted click only; arrows rove, Escape closes with focus measured back on the action; aria-expanded follows', async () => {
  const f = await seeded();
  try {
    const c = await reacting(f);
    await c.open(ALICE);
    const bubble = c.row('alice asks'), action = reactOf(bubble);
    assert.ok(action, 'a reactable row carries the React action');
    assert.deepEqual([action.tagName, action.type, action.tabIndex, action.getAttribute('aria-label'), action.getAttribute('aria-haspopup'), action.getAttribute('aria-controls'), action.getAttribute('aria-expanded'), action.dataset.action],
      ['BUTTON', 'button', 0, 'React', null, 'reaction-bar', 'false', 'react'], 'a keyboard-reachable, named button controlling the toolbar (no menu popup claimed)');
    assert.deepEqual([bubble.getAttribute('role'), bubble.getAttribute('aria-label'), bubble.dataset.reactable], [null, null, 'true'], 'the bubble keeps its content semantics');
    action.click(); // a script-made click
    assert.deepEqual([c.bar.hidden, action.getAttribute('aria-expanded')], [true, 'false'], 'an untrusted click opens nothing');
    action.dispatch('click', { isTrusted: true });
    assert.deepEqual([c.bar.hidden, c.bar.dataset.state, action.getAttribute('aria-expanded')], [false, 'open-click', 'true']);
    assert.deepEqual(c.options().map((b) => b.textContent), ['❤️', '👍', '👎', '😂', '😮', '😢']);
    assert.deepEqual([c.view.focused(), c.options().map((b) => b.tabIndex)], [c.options()[0], [0, -1, -1, -1, -1, -1]], 'focus on the first, one tab stop');
    c.key(c.view.focused(), 'ArrowRight');
    assert.equal(c.view.focused(), c.options()[1]);
    assert.deepEqual(c.options().map((b) => b.tabIndex), [-1, 0, -1, -1, -1, -1], 'roving tabindex follows');
    c.key(c.view.focused(), 'End');
    assert.equal(c.view.focused(), c.view.by('reaction-more'), 'End reaches More reactions');
    c.key(c.view.focused(), 'Home');
    assert.equal(c.view.focused(), c.options()[0]);
    const esc = c.key(c.view.focused(), 'Escape');
    assert.deepEqual([esc.defaultPrevented, c.bar.hidden, c.bar.dataset.state, action.getAttribute('aria-expanded'), c.view.focused()], [true, true, 'closed', 'false', action],
      'closed, focus back on the trigger');
    // The keyboard openers on the focused action: Shift+F10 / ContextMenu, Enter / Space (never a held key's repeat).
    for (const init of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }, { key: 'Enter' }, { key: ' ' }]) {
      c.key(action, init.key, init);
      assert.deepEqual([c.bar.dataset.state, c.view.focused()], ['open-key', c.options()[0]], JSON.stringify(init));
      c.key(c.view.focused(), 'Escape');
    }
    c.key(action, 'Enter', { repeat: true });
    assert.equal(c.bar.hidden, true, 'a held Enter repeat opens nothing');
    assert.deepEqual(c.calls(), [], 'nothing was sent by opening and closing');
  } finally { await finish(f); }
});

test('AC1/AC2 choosing: an untrusted click sends NOTHING; a trusted one sends exactly one messages.react, is announced once, and the SAME bubble repaints its chip; the same emoji again removes it', async () => {
  const f = await seeded();
  try {
    const c = await reacting(f);
    await c.open(ALICE);
    const bubble = c.row('alice asks'), action = reactOf(bubble), ref = await f.ref(ALICE);
    action.dispatch('click', { isTrusted: true });
    c.options()[1].click(); // a script-made choice
    await c.view.idle();
    assert.deepEqual(c.calls(), [], 'an untrusted click sends nothing');
    c.options()[1].dispatch('click', { isTrusted: true });
    await c.answered(1);
    assert.deepEqual(c.calls(), [{ ref, messageRef: bubble.dataset.messageRef, emoji: '👍', remove: false }], 'exactly one call, by opaque refs');
    assert.deepEqual([c.bar.hidden, c.view.focused()], [true, action], 'the row closed, focus back on the action');
    assert.deepEqual(c.view.announced.filter((a) => a.region === 'reaction-live').map((a) => a.text), ['Reacted with 👍.'], 'announced once');
    await f.settled('reacted');
    await c.rederive(() => chipsOf(bubble) !== null, 'the chip shows after the re-derive');
    assert.equal(c.row('alice asks'), bubble, 'the same bubble node (render once)');
    const chip = chipsOf(bubble).children[0];
    assert.deepEqual([chip.textContent, chip.dataset.own, chip.getAttribute('aria-label'), bubble.dataset.ownReaction], ['👍', 'true', '👍, 1 reaction, including yours', '👍']);
    // The row reopens with this account's emoji pressed and focused; choosing it again removes it.
    action.dispatch('click', { isTrusted: true });
    assert.deepEqual([c.view.focused(), c.options()[1].getAttribute('aria-pressed'), c.options()[0].getAttribute('aria-pressed')], [c.options()[1], 'true', 'false']);
    c.options()[1].dispatch('click', { isTrusted: true });
    await c.answered(2);
    assert.deepEqual(c.calls().at(-1), { ref, messageRef: bubble.dataset.messageRef, emoji: '', remove: true });
    assert.equal(c.view.announced.filter((a) => a.region === 'reaction-live').at(-1).text, 'Reaction removed.');
    await f.settled('removed');
    await c.rederive(() => chipsOf(bubble) === null, 'the chip goes after the re-derive');
    assert.equal(c.row('alice asks'), bubble);
  } finally { await finish(f); }
});

test('AC2 the full picker: More reactions opens a modal grid of 24; arrows move by one and by a row of six, Tab stays inside, Escape returns focus to the React action', async () => {
  const f = await seeded();
  try {
    const c = await reacting(f);
    await c.open(ALICE);
    const bubble = c.row('i answer'), action = reactOf(bubble);
    c.key(action, 'F10', { shiftKey: true });
    c.view.by('reaction-more').click(); // a script-made click
    assert.equal(c.picker.hidden, true, 'an untrusted click opens nothing');
    c.view.by('reaction-more').dispatch('click', { isTrusted: true });
    assert.deepEqual([c.picker.hidden, c.picker.dataset.state, c.bar.hidden, c.picker.getAttribute('role'), c.picker.getAttribute('aria-modal')], [false, 'open', true, 'dialog', 'true']);
    assert.equal(c.grid().length, 24);
    assert.equal(c.view.focused(), c.grid()[0]);
    c.key(c.view.focused(), 'ArrowDown'); assert.equal(c.view.focused(), c.grid()[6], 'down one row of six');
    c.key(c.view.focused(), 'ArrowRight'); assert.equal(c.view.focused(), c.grid()[7]);
    c.key(c.view.focused(), 'ArrowUp'); assert.equal(c.view.focused(), c.grid()[1]);
    assert.deepEqual(c.grid().filter((b) => b.tabIndex === 0), [c.grid()[1]], 'one tab stop');
    c.key(c.view.focused(), 'Tab'); assert.equal(c.view.focused(), c.view.by('reaction-picker-close'), 'Tab to Close');
    c.key(c.view.focused(), 'Tab'); assert.equal(c.view.focused(), c.grid()[1], 'and back into the grid, never out');
    c.key(c.view.focused(), 'Escape');
    assert.deepEqual([c.picker.hidden, c.picker.dataset.state, action.getAttribute('aria-expanded'), c.view.focused()], [true, 'closed', 'false', action]);
    // A choice from the picker (🎉) is one call.
    c.key(action, 'Enter');
    c.view.by('reaction-more').dispatch('click', { isTrusted: true });
    c.grid()[7].dispatch('click', { isTrusted: true });
    await c.answered(1);
    assert.deepEqual(c.calls().map((x) => [x.emoji, x.remove]), [['🎉', false]]);
  } finally { await finish(f); }
});

for (const menu of ['message-menu', 'quote-menu']) for (const opener of ['right-click', 'hold']) {
  test(`MSGR-11.132-DESKTOP ${menu}/${opener}: one Escape from the focused menu item closes the reaction bar and restores React focus`, async () => {
    const f = await seeded();
    try {
      const c = await reacting(f);
      await c.open(ALICE);
      const mine = menu === 'message-menu', bubble = c.row(mine ? 'i answer' : 'alice asks'), action = reactOf(bubble);
      const text = mine ? bubble.children[0] : bubble.children[0].children[0], item = c.view.by(mine ? 'message-menu-edit' : 'quote-menu-reply');
      if (mine) await c.rederive(() => bubble.dataset.editable === 'true', 'own bubble editable');
      // quote.js has no hold opener: keep its real right-click menu open while the reaction hold fires beside it.
      if (opener === 'right-click' || !mine) text.dispatch('contextmenu', { clientX: 10, clientY: 10, isTrusted: true });
      if (opener === 'hold') {
        const previous = new Set(c.view.timers.map((t) => t.id));
        text.dispatch('pointerdown', { button: 0, clientX: 10, clientY: 10, isTrusted: true });
        const holds = c.view.timers.filter((t) => !previous.has(t.id) && t.ms === 500);
        assert.equal(holds.length, mine ? 2 : 1, 'the actual production hold callbacks are armed');
        for (const timer of holds) { c.view.timers.splice(c.view.timers.indexOf(timer), 1); timer.fn(); }
        await c.view.until(() => c.bar.dataset.state === 'open-hold', 'reaction hold callback opened the bar', STALL_MS);
        text.dispatch('pointerup', { button: 0, isTrusted: true });
      }
      // Node identity is compared as a boolean: a failing deepEqual over the fixture's cyclic DOM nodes never finishes its diff.
      assert.deepEqual([c.bar.hidden, c.bar.dataset.state, c.view.by(menu).hidden, c.view.focused() === item, action.getAttribute('aria-expanded')],
        [false, opener === 'hold' ? 'open-hold' : 'open-context', false, true, 'true'], 'the other menu retains actual focus');
      const escape = c.key(c.view.focused(), 'Escape');
      assert.deepEqual([escape.defaultPrevented, c.bar.hidden, c.bar.dataset.state, action.getAttribute('aria-expanded'), c.view.focused() === action],
        [true, true, 'closed', 'false', true], 'one Escape dismisses the bar even after the other menu handled it');
      assert.equal(c.view.by(menu).hidden, true, 'the same Escape also dismisses the other menu');
      assert.deepEqual(c.calls(), [], 'opening and dismissing sends no reaction');
    } finally { await finish(f); }
  });
}

test('MSGR-11.132-DESKTOP untrusted pointer openers and cancelled holds never open the reaction bar', async () => {
  const f = await seeded();
  try {
    const c = await reacting(f);
    await c.open(ALICE);
    const theirs = c.row('alice asks'), mine = c.row('i answer');
    theirs.children[0].children[0].dispatch('contextmenu', { clientX: 10, clientY: 10 });
    assert.equal(c.bar.hidden, true, 'an untrusted right-click opens no row');
    // quote.js accepts that contextmenu independently; dismiss its menu from its focused item.
    c.key(c.view.focused(), 'Escape');
    theirs.children[0].children[0].dispatch('pointerdown', { button: 0 });
    assert.equal(c.view.timers.some((t) => t.ms === 500), false, 'an untrusted hold arms no reaction timer');
    await c.rederive(() => mine.dataset.editable === 'true', 'own bubble editable');
    for (const bubble of [theirs, mine]) for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
      const text = bubble === mine ? bubble.children[0] : bubble.children[0].children[0], previous = new Set(c.view.timers.map((t) => t.id));
      text.dispatch('pointerdown', { button: 0, isTrusted: true });
      const holds = c.view.timers.filter((t) => !previous.has(t.id) && t.ms === 500);
      assert.equal(holds.length, bubble === mine ? 2 : 1, `${type}: production hold timers armed`);
      text.dispatch(type, { button: 0, isTrusted: true });
      assert.ok(holds.every((t) => !c.view.timers.includes(t)), `${type}: cancelled before expiry`);
      c.view.tick(); await c.view.idle();
      assert.equal(c.bar.hidden, true, `${type}: no bar after running the remaining timers`);
      assert.equal(c.view.by('message-menu').hidden, true, `${type}: no Edit menu`);
    }
    assert.deepEqual(c.calls(), [], 'cancelled or untrusted holds send nothing');
  } finally { await finish(f); }
});

test('AC2 the six-emoji row is placed at its target on EVERY open path: the React action\'s own rect for a click or a key, the pointer for a right-click or a hold, never the last right-click\'s spot', async () => {
  const f = await seeded();
  try {
    const c = await reacting(f);
    await c.open(ALICE);
    const theirs = c.row('alice asks'), mine = c.row('i answer'), at = (node) => { const r = reactOf(node).getBoundingClientRect(); return [`${r.left}px`, `${r.top}px`]; };
    const placed = () => [c.bar.style.left, c.bar.style.top];
    assert.notDeepEqual(at(theirs), at(mine), 'the two actions sit at different places');
    reactOf(theirs).dispatch('click', { isTrusted: true });
    assert.deepEqual([c.bar.dataset.state, ...placed()], ['open-click', ...at(theirs)], 'a click opens the row at the action, with nothing right-clicked before');
    c.key(c.view.focused(), 'Escape');
    mine.children[0].dispatch('contextmenu', { clientX: 300, clientY: 400, isTrusted: true });
    assert.deepEqual([c.bar.dataset.state, ...placed()], ['open-context', '300px', '400px'], 'a right-click opens it at the pointer');
    c.key(c.view.focused(), 'Escape');
    c.key(reactOf(theirs), 'Enter');
    assert.deepEqual([c.bar.dataset.state, ...placed()], ['open-key', ...at(theirs)], 'a key opens it at ITS action, not where the last right-click was');
    c.key(c.view.focused(), 'Escape');
    theirs.children[0].children[0].dispatch('pointerdown', { button: 0, clientX: 7, clientY: 33, isTrusted: true });
    const holds = c.view.timers.filter((t) => t.ms === 500);
    assert.equal(holds.length, 1, 'the reaction hold timer armed');
    for (const timer of holds) { c.view.timers.splice(c.view.timers.indexOf(timer), 1); timer.fn(); }
    await c.view.until(() => c.bar.dataset.state === 'open-hold', 'reaction hold timer opened the bar', STALL_MS);
    assert.deepEqual([c.bar.dataset.state, ...placed()], ['open-hold', '7px', '33px'], 'a hold opens it at the pressed point');
  } finally { await finish(f); }
});

test('AC2 in a multi-chat preview column the React action is inert (tabIndex -1, aria-disabled), live again once handed back', async () => {
  const f = await multiTranscriptFixture({ long: 0 });
  try {
    await f.write(ids.mara, 'mara words');
    const view = await loadMultiTranscriptUi(f);
    await view.open('Mara Okafor');
    const all = (node) => [node, ...node.children.flatMap(all)];
    const [action] = all(view.t).filter((n) => n.className === 'msg-react');
    assert.ok(action, 'the row is reactable (a direct chat)');
    assert.deepEqual([action.tabIndex, action.getAttribute('aria-disabled')], [0, null], 'live in the active transcript');
    view.toggle();
    const n = view.signals.transcript.length;
    view.add('Priya Lal');
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    assert.ok(all(view.column('Mara Okafor')).includes(action), 'the row now sits in the preview column');
    assert.deepEqual([action.tabIndex, action.getAttribute('aria-disabled')], [-1, 'true']);
    // (reactions.js listens on #transcript only, so nothing can open from a preview; this view pins multichat.js's inertness.)
    const m = view.signals.transcript.length;
    view.column('Mara Okafor').click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.deepEqual([action.tabIndex, action.getAttribute('aria-disabled')], [0, null], 'live again');
  } finally { await f.cleanup(); }
});

test('index.html: the row, the picker and the live region are in the markup, reactions.js loads after preview.js and before pins.js, delete.js and toasts.js; workspace.css styles them from tokens and named values only', async () => {
  const read = (p) => readFile(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
  const [html, css] = await Promise.all([read('index.html'), read('workspace.css')]);
  assert.match(html, /<div id="reaction-bar" class="folder-menu reaction-bar" role="toolbar" aria-label="React" hidden><button id="reaction-more" class="reaction-more" type="button" aria-label="More reactions" aria-haspopup="dialog" aria-controls="reaction-picker" tabindex="-1">/);
  assert.match(html, /<div id="reaction-picker" class="picker reaction-picker" role="dialog" aria-modal="true" aria-labelledby="reaction-picker-title" hidden>/);
  assert.match(html, /<p id="reaction-live" class="reaction-live" role="status" aria-live="polite" aria-atomic="true"><\/p>/);
  // MSGR-14.8-DESKTOP: pins.js follows it (its menu items extend quote.js's / compose.js's menus, not the reaction row).
  assert.match(html, /<script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
  assert.match(html, /Named gap: the design of record has no reaction artboard/);
  const block = css.slice(css.indexOf('/* MSGR-14.5-DESKTOP reactions'), css.indexOf('/* Below 900 px'));
  assert.ok(block.length > 0);
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|\d+px|rgb\(/i, 'no raw colour or pixel value: tokens and --ws- names only');
  assert.match(css, /--ws-reaction-columns: 6;/);
  // The React action takes the first slot; beside a Reply action (a view-once / caption-less row has none) it sits level with
  // it one control further out (MSGR-11.132-DESKTOP), never below it, and no row or bubble is given extra height for it.
  assert.match(block, /\.msg \.msg-react \{ position: absolute; top: 0; left: 100%;/);
  assert.match(block, /\.msg-own \.msg-react \{ position: absolute; top: 0; right: 100%;/);
  assert.match(block, /\.msg \.msg-reply \+ \.msg-react \{ margin-left: calc\(var\(--ws-gap\) \+ var\(--size-control\) \+ var\(--ws-gap-xs\)\); \}/);
  assert.match(block, /\.msg-own \.msg-reply \+ \.msg-react \{ margin-right: calc\(var\(--ws-gap\) \+ var\(--size-control\) \+ var\(--ws-gap-xs\)\); \}/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /\.msg-reply \+ \.msg-react[^{]*\{[^}]*\btop:/, 'React is never pushed below Reply');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /:has\(> \.msg-reply \+ \.msg-react\)[^{]*\{[^}]*min-height/, 'no row is stretched for the action pair');
  // This account's chip on an own (accent) bubble: an inset accent ring over the chip's own surface fill, never on-accent.
  assert.match(block, /\.msg-own \.msg-reaction\[data-own="true"\] \{ border-color: var\(--color-line\); box-shadow: inset 0 0 0 var\(--ws-line\) var\(--color-accent\); \}/);
});

test('the own-reaction cue on an own bubble is visible against the chip fill in every theme (>= 3:1 non-text contrast)', async () => {
  const read = (p) => readFile(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
  const [tokens, css] = await Promise.all([read('tokens.css'), read('workspace.css')]);
  const rule = /\.msg-own \.msg-reaction\[data-own="true"\] \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'the own-bubble own-chip rule exists');
  const cues = [...rule[1].matchAll(/var\((--color-[a-z-]+)\)/g)].map((m) => m[1]);
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const themes = { dark: tokens.slice(0, tokens.indexOf('@media (prefers-color-scheme: light)')), light: tokens.slice(tokens.indexOf(':root[data-theme="light"]')) };
  for (const [name, text] of Object.entries(themes)) {
    const value = (token) => new RegExp(`${token}: (#[0-9A-Fa-f]{6});`).exec(text)?.[1];
    const surface = value('--color-surface');
    assert.ok(surface, `${name}: --color-surface resolved`);
    const best = Math.max(...cues.map((t) => (value(t) ? ratio(value(t), surface) : 0)));
    assert.ok(best >= 3, `${name}: the own-reaction cue (${cues.join(', ')}) reaches only ${best.toFixed(2)}:1 against the chip fill ${surface}`);
  }
});
