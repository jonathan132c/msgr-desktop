// MSGR-13.9-DESKTOP AC1 through the production UI: the verbatim renderer scripts (ui.js, chats.js, search.js, multichat.js, compose.js,
// quote.js and the new shortcuts.js, in index.html's order) in one vm context over the production dispatcher and a real encrypted store
// (fixtures/multichat/multichat-ui.mjs, fixtures/search/search-ui.mjs). The table is run once per platform (mac: Cmd, Cmd+Option;
// windows and linux: Ctrl, Ctrl+Alt): every chord acts with its own platform's modifier and does nothing, and is not defaultPrevented,
// with the other platform's (on macOS Ctrl+K / Ctrl+F stay the text field's Emacs keys). Every key is a TRUSTED one (isTrusted: true, as a
// real keystroke is). Waits are on each effect's own signal: a transcript load per column change, #picker data-state, #columns data-saved.
// What a REAL keyboard and the real application menu do (Cmd/Ctrl+W, Cmd/Ctrl+R) is measured in Electron by test/layout/shortcuts.mjs
// (test/shortcuts-layout.test.mjs) and attended in docs/manual-tests.md (MSGR-13.9, PENDING).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { loadMultichatUi, multichatFixture } from './fixtures/multichat/multichat-ui.mjs';

const MARA = 'Mara Okafor', SELF = 'Note to Self', JONAS = 'Jonas Reyes', PRIYA = 'Priya Lal', QUIET = 'Unknown', ALICE = 'Alice Liddell';
const platforms = ['mac', 'windows', 'linux'];
/** The platform's own modifier / the other platform's, with extra event fields. */
const own = (p, over = {}) => (p === 'mac' ? { metaKey: true, ...over } : { ctrlKey: true, ...over });
const foreign = (p, over = {}) => (p === 'mac' ? { ctrlKey: true, ...over } : { metaKey: true, ...over });
const press = (view, init, target) => view.root.dispatch('keydown', { isTrusted: true, ...init, ...(target ? { target } : {}) });
const titles = (s) => s.columns.map((c) => c.title);
const activeTitle = (view) => view.show().columns.filter((c) => c.real).map((c) => c.title)[0];

async function ready(f, platform) {
  const view = await loadMultichatUi(f, { platform });
  await view.rendered(1); await view.restored();
  view.by('sync').hidden = false;
  assert.equal(view.body.dataset.view, 'workspace');
  return view;
}
/** The layout the main process holds (what a reload would restore), as column titles. */
async function stored(view, f) {
  await view.idle();
  const l = await f.call('chats.layout', {}), title = (ref) => view.rows.children.find((r) => r.dataset.ref === ref)?.dataset.title;
  return { multi: l.multi, titles: l.refs.split(' ').map(title), active: l.activeIndex };
}
/** Runs `act` and waits for the transcript load it starts (a column change selects a row, whose transcript loads). */
async function loading(view, act) { const n = view.signals.transcript.length; const out = act(); await view.loaded(n + 1); return out; }

for (const platform of platforms) {
  const mod = platform === 'mac' ? 'Cmd' : 'Ctrl', alt = platform === 'mac' ? 'Cmd+Option' : 'Ctrl+Alt';

  test(`MSGR-13.9 AC1 ${platform}: ${mod}+K / N / F / comma and ${alt}+Down / Up act; the other platform's modifier does not (not even defaultPrevented)`, async () => {
    const f = await multichatFixture();
    try {
      await f.seed();
      const view = await ready(f, platform);
      const sc = view.context.window.msgrShortcuts;
      assert.equal(sc.platform(), platform === 'mac' ? 'mac' : 'other');
      // The visible hints: aria-keyshortcuts per platform and the search field's kbd text.
      assert.equal(view.by('search-field').getAttribute('aria-keyshortcuts'), `${platform === 'mac' ? 'Meta' : 'Control'}+K`);
      assert.equal(sc.label('search').replace('+', ' '), `${mod} K`);
      const row = (t) => view.rowOf(t);
      await loading(view, () => row(MARA).click());

      // K: focus the search field from a chat row; the other platform's chord leaves it alone.
      row(MARA).focus();
      const wrongK = press(view, { key: 'k', ...foreign(platform) });
      assert.deepEqual([view.focused(), wrongK.defaultPrevented], [row(MARA), false], 'the other platform\'s K does nothing');
      const k = press(view, { key: 'k', ...own(platform) });
      assert.deepEqual([view.focused(), k.defaultPrevented, view.workspace.dataset.shortcut], [view.by('search-field'), true, 'search:focused']);
      // L is Lock now: the main process's, so the renderer neither acts on it nor takes the key.
      const l = press(view, { key: 'l', ...own(platform) });
      assert.deepEqual([l.defaultPrevented, view.workspace.dataset.shortcut], [false, 'search:focused']);

      // Alt+Down / Alt+Up: the next / previous CHAT in the list (not a column); no wrap.
      const order = view.rows.children.map((r) => r.dataset.title);
      assert.equal(order[0], MARA, 'the seeded list starts with Mara');
      for (const [t, expected] of [[order[1], 'next'], [order[0], 'prev']]) {
        const wrong = press(view, { key: expected === 'next' ? 'ArrowDown' : 'ArrowUp', altKey: true, ...foreign(platform) });
        assert.equal(wrong.defaultPrevented, false, `${expected}: the other platform's modifier`);
        const e = await loading(view, () => press(view, { key: expected === 'next' ? 'ArrowDown' : 'ArrowUp', altKey: true, ...own(platform) }));
        assert.equal(e.defaultPrevented, true); assert.deepEqual(view.show().selected, [t], expected);
        assert.equal(view.show().header, t);
      }
      const edge = press(view, { key: 'ArrowUp', altKey: true, ...own(platform) });
      assert.deepEqual([edge.defaultPrevented, view.show().selected], [false, [order[0]]], 'no wrap past the first chat');
      // Focus stays in the composer when it was there.
      view.by('composer-field').focus();
      await loading(view, () => press(view, { key: 'ArrowDown', altKey: true, ...own(platform) }, view.by('composer-field')));
      assert.deepEqual([view.focused(), view.show().selected], [view.by('composer-field'), [order[1]]]);
      await loading(view, () => row(MARA).click());

      // F: Search in chat. First press opens the bar, the second focuses its field.
      const wrongF = press(view, { key: 'f', ...foreign(platform) }, view.by('composer-field'));
      assert.deepEqual([wrongF.defaultPrevented, view.by('chat-search').hidden], [false, true], 'on macOS Ctrl+F in the composer is the field\'s');
      const f1 = press(view, { key: 'f', ...own(platform) });
      assert.deepEqual([f1.defaultPrevented, view.by('chat-search').hidden, view.focused(), view.workspace.dataset.shortcut],
        [true, false, view.by('chat-search-field'), 'find:opened']);
      view.by('composer-field').focus();
      press(view, { key: 'f', ...own(platform) }, view.by('composer-field'));
      assert.deepEqual([view.focused(), view.workspace.dataset.shortcut], [view.by('chat-search-field'), 'find:focused']);
      view.by('chat-search-close').click();

      // N: the New message picker (and while it is open no other chord acts).
      const wrongN = press(view, { key: 'n', ...foreign(platform) });
      assert.deepEqual([wrongN.defaultPrevented, view.picker.hidden], [false, true]);
      const n = press(view, { key: 'n', ...own(platform) });
      assert.deepEqual([n.defaultPrevented, view.picker.hidden], [true, false], 'the picker opened');
      await view.until(() => view.picker.dataset.state !== undefined, 'the picker settled');
      assert.equal(press(view, { key: 'k', ...own(platform) }).defaultPrevented, false, 'K does not move focus behind an open picker');
      view.by('picker-close').click();
      assert.equal(view.picker.hidden, true);

      // Comma: Settings, once; the chord does nothing outside the workspace view.
      const wrongC = press(view, { key: ',', ...foreign(platform) });
      assert.deepEqual([wrongC.defaultPrevented, view.body.dataset.view], [false, 'workspace']);
      const c = press(view, { key: ',', ...own(platform) });
      assert.deepEqual([c.defaultPrevented, view.body.dataset.view, view.workspace.dataset.shortcut], [true, 'settings', 'settings:opened']);
      assert.equal(press(view, { key: 'k', ...own(platform) }).defaultPrevented, false, 'nothing acts on the Settings view');
    } finally { await f.cleanup(); }
  });

  test(`MSGR-13.9 AC1 ${platform}: ${mod}+1..4 focus a column, ${mod}+Enter opens the chat row as a new column, ${mod}+W closes the active one; the limits and a held key are respected`, async () => {
    const f = await multichatFixture();
    try {
      await f.seed();
      const view = await ready(f, platform);
      const row = (t) => view.rowOf(t);
      await loading(view, () => row(MARA).click());
      view.toggle();
      await loading(view, () => view.add(JONAS)); await loading(view, () => view.add(PRIYA));
      assert.deepEqual(titles(view.show()), [MARA, JONAS, PRIYA]); assert.equal(activeTitle(view), PRIYA);
      await view.idle(); const saved = Number(view.columns.dataset.saved ?? 0); // every save of the two +N opens has answered

      // 1..4: the Nth column becomes active; the composer takes focus; ONE layout save lands per change.
      const wrong1 = press(view, { key: '1', code: 'Digit1', ...foreign(platform) });
      assert.deepEqual([wrong1.defaultPrevented, activeTitle(view)], [false, PRIYA]);
      const one = await loading(view, () => press(view, { key: '1', code: 'Digit1', ...own(platform) }));
      assert.deepEqual([one.defaultPrevented, activeTitle(view), view.focused(), view.workspace.dataset.shortcut], [true, MARA, view.by('composer-field'), 'focus1:focused']);
      await view.saved(saved + 1);
      assert.deepEqual(await stored(view, f), { multi: true, titles: [MARA, JONAS, PRIYA], active: 0 }, 'ONE encrypted layout save, restored from the store');
      // AZERTY: the digit row is found by its physical key, whatever character it types.
      await loading(view, () => press(view, { key: '&', code: 'Digit2', ...own(platform) }));
      assert.equal(activeTitle(view), JONAS);
      const four = press(view, { key: '4', code: 'Digit4', ...own(platform) });
      assert.deepEqual([four.defaultPrevented, activeTitle(view), titles(view.show()).length], [false, JONAS, 3], '4 with three columns open does nothing');

      // W: closes ONLY the active column (the left neighbour takes over); a held key closes no second one.
      const wrongW = press(view, { key: 'w', ...foreign(platform) });
      assert.deepEqual([wrongW.defaultPrevented, titles(view.show()).length], [false, 3]);
      const w = await loading(view, () => press(view, { key: 'w', ...own(platform) }));
      assert.deepEqual([w.defaultPrevented, titles(view.show()), activeTitle(view), view.workspace.dataset.shortcut], [true, [MARA, PRIYA], MARA, 'close:closed']);
      assert.ok(view.row(JONAS), 'the closed chat\'s row stays in the list');
      const held = press(view, { key: 'w', repeat: true, ...own(platform) });
      assert.deepEqual([held.defaultPrevented, titles(view.show()).length], [false, 2], 'a held W closes nothing more');

      // Enter: the chat row with keyboard focus opens as the next column (focus the row first).
      row(SELF).focus();
      const wrongE = press(view, { key: 'Enter', ...foreign(platform) });
      assert.deepEqual([wrongE.defaultPrevented, titles(view.show()).length], [false, 2]);
      const heldE = press(view, { key: 'Enter', repeat: true, ...own(platform) });
      assert.deepEqual([heldE.defaultPrevented, titles(view.show()).length], [false, 2], 'a held Enter opens nothing');
      const opened = await loading(view, () => press(view, { key: 'Enter', ...own(platform) }));
      assert.deepEqual([opened.defaultPrevented, titles(view.show()), activeTitle(view), view.workspace.dataset.shortcut], [true, [MARA, PRIYA, SELF], SELF, 'open:opened']);
      // An open chat is only focused, never opened twice.
      row(MARA).focus();
      await loading(view, () => press(view, { key: 'Enter', ...own(platform) }));
      assert.deepEqual([titles(view.show()), activeTitle(view), view.workspace.dataset.shortcut], [[MARA, PRIYA, SELF], MARA, 'open:focused']);
      // At the limit (3 below 1600 px) it says so and opens nothing.
      row(QUIET).focus();
      const full = press(view, { key: 'Enter', ...own(platform) });
      assert.deepEqual([full.defaultPrevented, titles(view.show()).length, view.by('multi-hint').dataset.full, view.workspace.dataset.shortcut], [true, 3, 'true', 'open:full']);

      // Multi off: Enter turns it on and opens the chat beside the one already shown.
      await loading(view, () => press(view, { key: 'w', ...own(platform) })); await loading(view, () => press(view, { key: 'w', ...own(platform) }));
      assert.equal(titles(view.show()).length, 1);
      const last = press(view, { key: 'w', ...own(platform) });
      assert.deepEqual([last.defaultPrevented, titles(view.show()).length], [false, 1], 'the last column never closes');
      view.toggle(); assert.equal(view.show().multi, false);
      row(JONAS).focus();
      await loading(view, () => press(view, { key: 'Enter', ...own(platform) }));
      assert.deepEqual([view.show().multi, titles(view.show()).length, activeTitle(view)], [true, 2, JONAS]);
      await view.until(() => Number(view.columns.dataset.saved ?? 0) > saved, 'a later layout save answered');
      await view.idle();
      assert.deepEqual(await stored(view, f), { multi: true, titles: [SELF, JONAS], active: 1 });
    } finally { await f.cleanup(); }
  });

  test(`MSGR-13.9 AC1 ${platform}: Enter sends exactly one message, Shift+Enter sends nothing and is left to the field, Up in the empty composer edits, ${mod}+R quotes the newest message`, async () => {
    const f = await messagesFixture(), a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    try {
      await f.pairWith(a1);
      for (const [i, text] of ['first from Alice', 'second from Alice'].entries()) await f.deliver([await f.frame(a1, textDoc(T + i, text))]);
      const view = await loadSearchUi(f, { composer: true, quotes: true, platform });
      await view.rendered(1);
      view.by('sync').hidden = false;
      const field = view.by('composer-field'), node = view.by('composer'), chip = view.by('composer-quote'), t = view.by('transcript');
      const sends = () => view.calls.filter((c) => c.channel === 'messages.send').length;
      const type = (text) => { field.value = text; field.dispatch('input'); };
      const loads = view.signals.transcript.length; view.row(ALICE).click();
      await view.until(() => view.signals.transcript.length > loads, 'Alice opened', 20_000);

      // R: the newest quotable row, with this platform's modifier only.
      field.focus();
      press(view, { key: 'r', ...foreign(platform) }, field);
      assert.equal(chip.dataset.quotes, undefined, 'the other platform\'s R does nothing');
      const r = press(view, { key: 'R', ...own(platform) }, field);
      await view.until(() => chip.dataset.quotes === '1', 'quote 1 picked', 20_000);
      assert.deepEqual([r.defaultPrevented, view.by('composer-quote-text').textContent, chip.dataset.via], [true, 'second from Alice', 'keyboard']);

      // Enter sends once (the field clears at once); with Shift (a newline) or any command modifier nothing is sent.
      type('hello');
      const shift = field.dispatch('keydown', { key: 'Enter', shiftKey: true, isTrusted: true });
      assert.deepEqual([sends(), shift.defaultPrevented, field.value], [0, false, 'hello'], 'Shift+Enter is left to the field');
      for (const mods of [own(platform), foreign(platform), { altKey: true }]) assert.equal(field.dispatch('keydown', { key: 'Enter', isTrusted: true, ...mods }).defaultPrevented, false);
      assert.equal(sends(), 0);
      const enter = field.dispatch('keydown', { key: 'Enter', isTrusted: true, keyCode: 13 });
      await view.until(() => node.dataset.sends === '1', 'send 1 answered', 20_000);
      assert.deepEqual([enter.defaultPrevented, sends(), field.value], [true, 1, '']);
      await f.settled('sent');

      // Up in an EMPTY composer edits the newest own message; not with text, not with a modifier.
      for (let i = 0; i < 10 && !t.children.some((n) => n.className === 'msg-own' && n.dataset.editable === 'true'); i++) {
        await view.until(() => view.timers.length > 0, 'a timer armed'); view.tick(); await view.idle();
      }
      assert.ok(t.children.some((n) => n.className === 'msg-own' && n.dataset.editable === 'true'), 'the sent message shows as editable');
      type('draft');
      assert.equal(field.dispatch('keydown', { key: 'ArrowUp', isTrusted: true }).defaultPrevented, false, 'not with text in the field');
      type('');
      for (const mods of [own(platform), foreign(platform), { altKey: true }, { shiftKey: true }]) assert.equal(field.dispatch('keydown', { key: 'ArrowUp', isTrusted: true, ...mods }).defaultPrevented, false);
      assert.notEqual(node.dataset.mode, 'edit');
      const up = field.dispatch('keydown', { key: 'ArrowUp', isTrusted: true });
      assert.deepEqual([up.defaultPrevented, node.dataset.mode, field.value], [true, 'edit', 'hello']);
    } finally { await f.settled('drained').catch(() => {}); await f.cleanup(); }
  });
}

test('MSGR-13.9 the table is the spec\'s: one frozen row per mapping, its owner and its chords per platform', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f, 'mac');
    const sc = view.context.window.msgrShortcuts;
    assert.ok(Object.isFrozen(sc) && Object.isFrozen(sc.table) && sc.table.every((r) => Object.isFrozen(r)), 'frozen');
    const rows = Object.fromEntries(Array.from(sc.table, (r) => [r.id, [r.mac, r.other, r.owner]]));
    assert.deepEqual(rows, {
      search: ['Cmd+K', 'Ctrl+K', 'shortcuts.js'], new: ['Cmd+N', 'Ctrl+N', 'shortcuts.js'], next: ['Cmd+Option+Down', 'Ctrl+Alt+Down', 'shortcuts.js'], prev: ['Cmd+Option+Up', 'Ctrl+Alt+Up', 'shortcuts.js'],
      focus1: ['Cmd+1', 'Ctrl+1', 'shortcuts.js'], focus2: ['Cmd+2', 'Ctrl+2', 'shortcuts.js'], focus3: ['Cmd+3', 'Ctrl+3', 'shortcuts.js'], focus4: ['Cmd+4', 'Ctrl+4', 'shortcuts.js'],
      open: ['Cmd+Enter', 'Ctrl+Enter', 'shortcuts.js'], close: ['Cmd+W', 'Ctrl+W', 'shortcuts.js'], reply: ['Cmd+R', 'Ctrl+R', 'quote.js'], find: ['Cmd+F', 'Ctrl+F', 'shortcuts.js'],
      settings: ['Cmd+,', 'Ctrl+,', 'shortcuts.js'], lock: ['Cmd+L', 'Ctrl+L', 'main'], send: ['Enter', 'Enter', 'compose.js'], newline: ['Shift+Enter', 'Shift+Enter', 'compose.js'], edit: ['Up', 'Up', 'compose.js'] });
    // The documentation of the aria-keyshortcuts names, per platform.
    assert.equal(view.by('rail-settings').getAttribute('aria-keyshortcuts'), 'Meta+,');
    assert.equal(view.by('column-close').getAttribute('aria-keyshortcuts'), 'Meta+W');
    const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    assert.match(html, /<script src="\.\/shots-dot\.js" defer><\/script><script src="\.\/shortcuts\.js" defer><\/script>/, 'shortcuts.js loads right after shots-dot.js');
    assert.match(html, /<button id="quote-menu-pin"[^>]*hidden>Pin<\/button><button id="quote-menu-save" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Save<\/button><button id="quote-menu-delete"/);
    const source = await readFile(new URL('../src/renderer/shortcuts.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /invoke\(|console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|ipcRenderer/, 'no authority: no bridge, storage, network or HTML sink');
    assert.ok(source.split('\n').length < 300, 'under 300 lines');
  } finally { await f.cleanup(); }
});
