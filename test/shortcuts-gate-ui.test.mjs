// MSGR-13.9-DESKTOP AC2 through the production UI: the ONE gate every shortcut passes (window.msgrShortcuts.allowed in
// src/renderer/shortcuts.js, over the verbatim renderer scripts in a vm: fixtures/multichat/multichat-ui.mjs on a real encrypted store).
// Each concern is asserted twice: the gate's own answer for every table row, and an END-TO-END key through the document listener (nothing
// moved: same focus, same columns, same view, and the key is NOT defaultPrevented, so the page keeps it). Concerns: focused fields, an IME
// composition (three distinct signals), every dialog / menu / toolbar of index.html (an inventory scan makes a new one fail here), a locked
// app, the link / settings views, an untrusted key, a held key, and the column limits (3 below 1600 px, 4 at or above).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadMultichatUi, multichatFixture } from './fixtures/multichat/multichat-ui.mjs';

const MARA = 'Mara Okafor', JONAS = 'Jonas Reyes', PRIYA = 'Priya Lal', SELF = 'Note to Self', QUIET = 'Unknown';
const ctrl = (key, over = {}) => ({ key, ctrlKey: true, isTrusted: true, ...over });
/** Every table chord the document listener or quote.js acts on, as a trusted Windows / Linux event (this harness is Linux). */
const chords = [['search', ctrl('k')], ['new', ctrl('n')], ['find', ctrl('f')], ['settings', ctrl(',')], ['focus1', ctrl('1', { code: 'Digit1' })], ['focus4', ctrl('4', { code: 'Digit4' })],
  ['open', ctrl('Enter')], ['close', ctrl('w')], ['next', ctrl('ArrowDown', { altKey: true })], ['prev', ctrl('ArrowUp', { altKey: true })], ['reply', ctrl('r')]];
const press = (view, init, target) => view.root.dispatch('keydown', { ...init, ...(target ? { target } : {}) });
async function ready(f, options) {
  const view = await loadMultichatUi(f, options);
  await view.rendered(1); await view.restored();
  view.by('sync').hidden = false;
  assert.equal(view.body.dataset.view, 'workspace');
  return view;
}
/** What the page shows that a chord could change. */
const snapshot = (view) => JSON.stringify({ focus: view.focused()?.id ?? null, shown: view.show(), picker: view.picker.hidden, bar: view.by('chat-search').hidden, view: view.body.dataset.view,
  acted: view.workspace.dataset.shortcuts ?? null, calls: view.calls.length });
/** Every chord does nothing now: not allowed by the gate, no change, no defaultPrevented. */
function inert(view, why, rows = chords) {
  const sc = view.context.window.msgrShortcuts, before = snapshot(view);
  for (const [id, init] of rows) {
    assert.equal(sc.allowed(init, id), false, `${why}: the gate refuses ${id}`);
    const e = press(view, init);
    assert.equal(e.defaultPrevented, false, `${why}: ${id} is not taken`);
  }
  assert.equal(snapshot(view), before, `${why}: nothing changed`);
}

test('MSGR-13.9 AC2 fields: in the search field and any other input only K, N, F and comma act; in the composer every chord acts except Cmd/Ctrl+Enter', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f), sc = view.context.window.msgrShortcuts;
    const input = view.document.createElement('input'); input.id = 'rename-field';
    const answers = (target) => Object.fromEntries(chords.map(([id, init]) => [id, sc.allowed({ ...init, target }, id)]));
    const acts = { search: true, new: true, find: true, settings: true, focus1: false, focus4: false, open: false, close: false, next: false, prev: false, reply: false };
    assert.deepEqual(answers(view.by('search-field')), acts, 'the list search input');
    assert.deepEqual(answers(view.by('chat-search-field')), acts, 'the in-chat search input');
    assert.deepEqual(answers(input), acts, 'any other input');
    assert.deepEqual(answers(view.by('picker-filter')), acts, 'a picker filter input (the picker itself is a dialog: see the dialogs test)');
    const editable = { tagName: 'DIV', isContentEditable: true, id: 'x' };
    assert.deepEqual(answers(editable), acts, 'a contenteditable');
    assert.deepEqual(answers(view.by('composer-field')), { ...acts, focus1: true, focus4: true, close: true, next: true, prev: true, reply: true }, 'the composer: every chord but Enter');
    assert.deepEqual(answers(view.body), Object.fromEntries(chords.map(([id]) => [id, true])), 'no field: every chord');
    // End to end: W, R, Enter, 1 and the arrows in the search field do nothing; K there acts.
    await view.until(() => !view.rowOf(MARA).hidden, 'rows');
    view.by('search-field').focus();
    const before = snapshot(view);
    for (const [id, init] of chords.filter(([id]) => ['close', 'reply', 'open', 'focus1', 'next', 'prev'].includes(id))) {
      assert.equal(press(view, init, view.by('search-field')).defaultPrevented, false, `${id} in a field`);
    }
    assert.equal(snapshot(view), before);
    assert.equal(press(view, ctrl('k'), view.by('search-field')).defaultPrevented, true, 'K acts even in a field');
    // The composer keeps Ctrl+Enter for itself (it is the field's own key), and no chord of the table changes that.
    assert.equal(press(view, ctrl('Enter'), view.by('composer-field')).defaultPrevented, false);
  } finally { await f.cleanup(); }
});

test('MSGR-13.9 AC2 IME: isComposing, keyCode 229 and an open compositionstart each stop every chord; after compositionend the same chord acts', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f), sc = view.context.window.msgrShortcuts;
    const composing = [['isComposing', { isComposing: true }], ['keyCode 229', { keyCode: 229 }]];
    for (const [name, extra] of composing) inert(view, name, chords.map(([id, init]) => [id, { ...init, ...extra }]));
    // The script's own flag: compositionstart with no compositionend yet (the platform fires them around the key events).
    view.root.dispatch('compositionstart');
    inert(view, 'compositionstart');
    view.root.dispatch('compositionend');
    assert.equal(sc.allowed(ctrl('k'), 'search'), true, 'after compositionend the gate is open');
    view.rowOf(MARA).focus();
    assert.deepEqual([press(view, ctrl('k')).defaultPrevented, view.focused()], [true, view.by('search-field')], 'and the same chord acts');
    // The main process side of the same rule: isComposing is never a chord (test/shortcut-keys.test.mjs).
  } finally { await f.cleanup(); }
});

test('MSGR-13.9 AC2 dialogs: with any dialog, menu or toolbar of index.html visible no chord acts (K does not move focus behind the picker), and each acts again once it closes', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f), sc = view.context.window.msgrShortcuts;
    // The regression named by the ticket: on base, Ctrl+K moved focus to the list search BEHIND an open picker. Opened through its production opener (N).
    view.rowOf(MARA).focus();
    assert.equal(press(view, ctrl('n')).defaultPrevented, true); assert.equal(view.picker.hidden, false);
    const behind = press(view, ctrl('k'));
    assert.deepEqual([behind.defaultPrevented, view.focused() === view.by('search-field')], [false, false], 'K does nothing behind an open picker');
    inert(view, 'picker');
    view.by('picker-close').click(); assert.equal(view.picker.hidden, true);
    // Every other id: the real node where the harness has it, else a node made with that id; shown by `hidden = false`.
    for (const id of sc.covers) {
      if (id === 'picker') continue;
      const node = view.by(id) ?? Object.assign(view.document.createElement('div'), { id, hidden: true });
      const was = node.hidden; node.hidden = false;
      inert(view, id);
      node.hidden = was;
    }
    // A shown dialog inside a hidden parent is not visible (the ancestor chain is read).
    const wrap = view.document.createElement('div'), inner = view.document.createElement('div'); inner.id = 'viewer'; wrap.append(inner); wrap.hidden = true;
    if (view.by('viewer') === inner) { inner.hidden = false; assert.equal(sc.allowed(ctrl('k'), 'search'), true, 'hidden ancestor = not visible'); }
    assert.equal(sc.allowed(ctrl('k'), 'search'), true, 'everything closed: the gate is open again');
    // Locked app, the link screen and the settings view.
    view.document.documentElement.dataset.appLock = 'locked'; inert(view, 'locked app'); view.document.documentElement.dataset.appLock = 'unlocked';
    for (const v of ['link', 'settings', 'stories', 'onboarding']) { view.body.dataset.view = v; inert(view, `the ${v} view`); }
    view.body.dataset.view = 'workspace';
    assert.equal(sc.allowed(ctrl('k'), 'search'), true);
  } finally { await f.cleanup(); }
});

test('MSGR-13.9 AC2 an inventory of index.html: every role=dialog / alertdialog / menu / toolbar id is in the gate\'s list, so a future one cannot escape it', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f), sc = view.context.window.msgrShortcuts;
    const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    const found = new Set();
    for (const tag of html.matchAll(/<[a-z0-9]+\s[^>]*>/g)) {
      const role = /\srole="(dialog|alertdialog|menu|toolbar)"/.exec(tag[0]), id = /\sid="([^"]+)"/.exec(tag[0]);
      if (role && id) found.add(id[1]);
    }
    assert.ok(found.size >= 25, `the scan found the markup's overlays (${found.size})`);
    const listed = new Set(sc.covers);
    assert.deepEqual([...found].filter((id) => !listed.has(id)), [], 'every overlay of index.html is gated');
    // The script-built member menu (groups-members.js) and the story composer (a section, not a role) are listed by hand.
    for (const id of ['member-menu', 'story-compose']) assert.ok(listed.has(id), id);
    const members = await readFile(new URL('../src/renderer/groups-members.js', import.meta.url), 'utf8');
    assert.match(members, /menu\.setAttribute\('id', 'member-menu'\)/);
  } finally { await f.cleanup(); }
});

test('MSGR-13.9 AC2 a script-made key and a held key: nothing acts untrusted; a held one-shot chord does nothing; the held arrows keep stepping', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f), sc = view.context.window.msgrShortcuts;
    inert(view, 'untrusted', chords.map(([id, init]) => [id, { ...init, isTrusted: false }]));
    inert(view, 'a held key', chords.filter(([id]) => !['next', 'prev', 'reply'].includes(id)).map(([id, init]) => [id, { ...init, repeat: true }]));
    assert.equal(sc.allowed(ctrl('ArrowDown', { altKey: true, repeat: true }), 'next'), true, 'a held Alt+Down keeps stepping through the chats');
    assert.equal(sc.allowed(ctrl('ArrowUp', { altKey: true, repeat: true }), 'prev'), true);
    assert.equal(sc.allowed(ctrl('k', { repeat: true }), 'search'), false, 'a held K is not repeated');
  } finally { await f.cleanup(); }
});

test('MSGR-13.9 AC2 column limits: Cmd/Ctrl+Enter at 3 open below 1600 px and at 4 open at or above it says full and opens nothing; Cmd/Ctrl+4 does nothing below 1600 px and after a 4-to-3 crossing', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f, { max4: true });
    const row = (t) => view.rowOf(t), count = () => view.show().columns.length;
    const loading = async (act) => { const n = view.signals.transcript.length; const out = act(); await view.loaded(n + 1); return out; };
    await loading(() => row(MARA).click()); view.toggle();
    for (const t of [JONAS, PRIYA, SELF]) await loading(() => view.add(t));
    assert.equal(count(), 4, 'four columns at or above 1600 px');
    row(QUIET).focus();
    const full = press(view, ctrl('Enter'));
    assert.deepEqual([full.defaultPrevented, count(), view.by('multi-hint').dataset.full, view.workspace.dataset.shortcut], [true, 4, 'true', 'open:full']);
    await loading(() => press(view, ctrl('1', { code: 'Digit1' })));
    const four = await loading(() => press(view, ctrl('4', { code: 'Digit4' })));
    assert.deepEqual([four.defaultPrevented, view.show().columns.find((c) => c.real).title, count()], [true, SELF, 4], 'Cmd/Ctrl+4 reaches the fourth column at 4');
    // Crossing below 1600 px closes only the rightmost non-active column (its chat, row and draft are untouched).
    view.resize(false);
    assert.equal(count(), 3);
    assert.ok(view.rowOf(SELF) && view.rowOf(QUIET), 'the closed chat is still listed');
    const gone = press(view, ctrl('4', { code: 'Digit4' }));
    assert.deepEqual([gone.defaultPrevented, count()], [false, 3], 'a fourth column no longer exists: nothing');
    row(QUIET).focus();
    const full3 = press(view, ctrl('Enter'));
    assert.deepEqual([full3.defaultPrevented, count(), view.by('multi-hint').dataset.full], [true, 3, 'true'], 'at 3 below 1600 px it says full');
    // Multi off: Cmd/Ctrl+1..4 and W do nothing (there are no columns to choose between).
    view.toggle();
    for (const init of [ctrl('1', { code: 'Digit1' }), ctrl('2', { code: 'Digit2' }), ctrl('w')]) assert.equal(press(view, init).defaultPrevented, false);
    assert.equal(count(), 1);
  } finally { await f.cleanup(); }
});
