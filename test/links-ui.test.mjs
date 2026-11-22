// MSGR-14.15-DESKTOP AC1 + AC2 through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js
// (fixtures/transcript/transcript-ui.mjs over fixtures/chats/chats-ui.mjs) answered by the production dispatcher,
// links-boundary.ts, search-boundary.ts and search.ts, with every message written only by the production writer
// recordMessageHistory(). The only fake past the dispatcher is the opener port main.ts binds to shell.openExternal; it
// resolves a named, bounded waiter per open, so no assertion follows a fixed sleep. A link activation calls the bridge
// SYNCHRONOUSLY inside the event handler, so "nothing was asked" is final the moment dispatch() returns. The shared corpus
// (fixtures/links/corpus.mjs) is the one test/links.test.mjs runs through the main process.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { linksBoundary, minOpenIntervalMs } from '../dist/main/links-boundary.js';
import { allowed, hostile } from './fixtures/links/corpus.mjs';
import { loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const MARA = 'Mara Okafor';

/** The transcript fixture (no filler lines) with messages.openUrl over a spy opener; `texts` are received into Mara's chat. */
async function linksUi(texts, { outgoing = () => false } = {}) {
  const f = await transcriptFixture({ long: 0 });
  const opened = [], waiting = [], mono = { now: 10_000 };
  const open = async (url) => { opened.push(url); waiting.shift()?.(url); };
  f.handlers = { ...f.handlers, ...linksBoundary(() => f.search, () => f.chats, open, () => mono.now) };
  const refs = [];
  for (const [i, text] of texts.entries()) refs.push(await f.write('conv-mara', text, outgoing(i)));
  const view = await loadTranscriptUi(f);
  await view.open(MARA);
  /** The next open the main process hands to the OS, bounded and named. */
  const nextOpen = (name) => { mono.now += minOpenIntervalMs; return within(new Promise((r) => waiting.push(r)), `opener called: ${name}`); };
  const asks = () => view.calls.filter((c) => c.channel === 'messages.openUrl').map((c) => JSON.parse(c.payload));
  const bubbleOf = (ref) => view.t.children.find((n) => n.dataset.messageRef === ref) ?? null;
  const textOf = (ref) => { const n = bubbleOf(ref); return (n.className === 'msg-own' ? n : n.children[0]).children[0]; };
  const all = (node) => [node, ...node.children.flatMap(all)];
  const linksOf = (ref) => all(textOf(ref)).filter((n) => n.className === 'msg-link');
  return Object.assign(f, { view, opened, refs, nextOpen, asks, bubbleOf, textOf, linksOf, all });
}

test('AC1/AC2: allowed links render as focusable, href-less links whose text is the message, in corpus order', async () => {
  const u = await linksUi(allowed.map((c) => c.text), { outgoing: (i) => i % 2 === 1 });
  try {
    for (const [i, c] of allowed.entries()) {
      const links = u.linksOf(u.refs[i]);
      assert.deepEqual(links.map((a) => a.textContent), c.links, c.name);
      assert.equal(u.textOf(u.refs[i]).textContent, c.text, `${c.name}: the text is unchanged byte for byte`);
      for (const [n, a] of links.entries()) {
        assert.deepEqual([a.tagName, a.tabIndex, a.getAttribute('role'), a.dataset.link, a.getAttribute('href'), 'href' in a], ['A', 0, 'link', String(n), null, false],
          `${c.name} #${n}: keyboard-focusable, announced as a link, nothing for the window to navigate to`);
      }
    }
    assert.deepEqual(u.asks(), [], 'rendering opened nothing');
  } finally { await u.cleanup(); }
});

test('AC2: hostile and malformed URLs stay harmless plain text: no link node, the exact text shown', async () => {
  const u = await linksUi(hostile.map((c) => c.text));
  try {
    for (const [i, c] of hostile.entries()) {
      assert.deepEqual(u.linksOf(u.refs[i]), [], c.name);
      assert.equal(u.textOf(u.refs[i]).textContent, c.text, c.name);
      // Clicking anywhere in a hostile message asks for nothing.
      for (const n of u.all(u.bubbleOf(u.refs[i]))) n.dispatch('click', { isTrusted: true });
    }
    assert.deepEqual(u.asks(), []);
    assert.deepEqual(u.opened, []);
  } finally { await u.cleanup(); }
});

test('AC1: a user\'s click on a link asks messages.openUrl once by refs + index, and the main process opens exactly that link', async () => {
  const u = await linksUi(['first https://one.example/a then https://two.example/b']);
  try {
    const [, second] = u.linksOf(u.refs[0]);
    const chatRef = u.view.rows.children.find((r) => r.dataset.title === MARA).dataset.ref;
    const opening = u.nextOpen('click on the second link');
    const event = second.dispatch('click', { isTrusted: true });
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(u.asks(), [{ chatRef, messageRef: u.refs[0], index: 1 }], 'one ask, no URL in it');
    assert.equal(await opening, 'https://two.example/b');
    assert.deepEqual(u.opened, ['https://two.example/b']);
  } finally { await u.cleanup(); }
});

test('AC1: script-dispatched (untrusted) clicks and key presses, and clicks beside a link, open nothing', async () => {
  const u = await linksUi(['go https://example.com/x now']);
  try {
    const [link] = u.linksOf(u.refs[0]);
    link.dispatch('click'); link.dispatch('click', { isTrusted: false }); link.click();
    link.dispatch('keydown', { key: 'Enter' }); link.dispatch('keydown', { key: ' ', isTrusted: false });
    for (const n of u.all(u.bubbleOf(u.refs[0])).filter((n) => n !== link)) n.dispatch('click', { isTrusted: true });
    u.view.t.dispatch('click', { isTrusted: true });
    assert.deepEqual(u.asks(), [], 'nothing asked');
    // Canary: the same link DOES open on a trusted click, so the refusals above were not a dead path.
    const opening = u.nextOpen('canary click');
    link.dispatch('click', { isTrusted: true });
    assert.equal(await opening, 'https://example.com/x');
  } finally { await u.cleanup(); }
});

test('AC2: keyboard activation: Enter and Space on the focused link open it; repeats, other keys and other nodes do not', async () => {
  const u = await linksUi(['https://key.example/enter and https://key.example/space']);
  try {
    const [enter, space] = u.linksOf(u.refs[0]);
    enter.focus();
    assert.equal(u.view.focused(), enter, 'the link takes keyboard focus');
    for (const key of ['Escape', 'a', 'Tab', 'ArrowDown']) enter.dispatch('keydown', { key, isTrusted: true });
    enter.dispatch('keydown', { key: 'Enter', isTrusted: true, repeat: true });
    u.textOf(u.refs[0]).children[1].dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.deepEqual(u.asks(), [], 'no open for other keys, a held-key repeat or a plain text run');
    const first = u.nextOpen('Enter');
    assert.equal(enter.dispatch('keydown', { key: 'Enter', isTrusted: true }).defaultPrevented, true);
    assert.equal(await first, 'https://key.example/enter');
    const second = u.nextOpen('Space');
    assert.equal(space.dispatch('keydown', { key: ' ', isTrusted: true }).defaultPrevented, true, 'Space does not scroll the transcript');
    assert.equal(await second, 'https://key.example/space');
    assert.deepEqual(u.asks().map((a) => a.index), [0, 1]);
  } finally { await u.cleanup(); }
});

test('AC2: no automatic open on receive: a link arriving by load, by the once-a-second re-derive or in an own send asks nothing', async () => {
  const u = await linksUi(['loaded https://load.example/']);
  try {
    assert.equal(u.linksOf(u.refs[0]).length, 1);
    const received = await u.receive('just arrived https://arrive.example/now');
    const sent = await u.send('sent https://sent.example/');
    await u.view.poll();
    assert.deepEqual(u.linksOf(received).map((a) => a.textContent), ['https://arrive.example/now'], 'the received link is shown');
    assert.deepEqual(u.linksOf(sent).map((a) => a.textContent), ['https://sent.example/']);
    await u.view.pollUnchanged();
    const opens = () => u.view.calls.filter((c) => c.channel === 'messages.open').length, before = opens();
    u.view.setHidden(true); u.view.setHidden(false);
    await u.view.until(() => opens() > before, 'the re-derive on becoming visible ran');
    assert.deepEqual(u.asks(), [], 'no messages.openUrl without a user activation');
    assert.deepEqual(u.opened, []);
  } finally { await u.cleanup(); }
});

test('AC2: a re-derive that changes a message\'s text rebuilds its links in place (never flattened), in the same bubble', async () => {
  const u = await linksUi(['before https://old.example/']);
  try {
    const node = u.bubbleOf(u.refs[0]);
    // The controlled state: the stored message now reads differently (as an edit would), under a new derive revision.
    const search = u.search, edited = 'after https://new.example/one and https://new.example/two.';
    u.search = Object.freeze({ ...search, transcript: (...args) => {
      const t = search.transcript(...args);
      return t && { ...t, revision: `${t.revision}e`, messages: t.messages.map((m) => (m.messageRef === u.refs[0] ? { ...m, text: edited } : m)) };
    } });
    await u.view.poll();
    assert.equal(u.bubbleOf(u.refs[0]), node, 'the same bubble, reconciled in place');
    assert.equal(u.textOf(u.refs[0]).textContent, edited);
    assert.deepEqual(u.linksOf(u.refs[0]).map((a) => [a.textContent, a.dataset.link]), [['https://new.example/one', '0'], ['https://new.example/two', '1']]);
    const opening = u.nextOpen('edited link');
    u.linksOf(u.refs[0])[1].dispatch('click', { isTrusted: true });
    assert.equal(await opening, 'https://new.example/two', 'the main process opens the link of the text it holds now');
  } finally { await u.cleanup(); }
});

test('AC2: a link moved into a multi-chat preview column is inert (out of the Tab order, aria-disabled), and live again once handed back', async () => {
  const f = await multiTranscriptFixture({ long: 0 });
  try {
    const opened = [], waiting = [], mono = { now: 10_000 };
    f.handlers = { ...f.handlers, ...linksBoundary(() => f.search, () => f.chats, async (url) => { opened.push(url); waiting.shift()?.(url); }, () => mono.now) };
    const ref = await f.write('conv-mara', 'see https://preview.example/x');
    const view = await loadMultiTranscriptUi(f);
    await view.open(MARA);
    const all = (node) => [node, ...node.children.flatMap(all)];
    const linksIn = (node) => all(node).filter((n) => n.className === 'msg-link');
    const [link] = linksIn(view.t);
    assert.deepEqual([link.tabIndex, link.getAttribute('aria-disabled')], [0, null], 'live in the active transcript');
    view.toggle();
    const n = view.signals.transcript.length;
    view.add('Priya Lal');
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    const previewLog = view.column(MARA).children[1];
    assert.deepEqual(linksIn(previewLog), [link], 'the Mara link now sits in the preview column');
    assert.deepEqual([link.tabIndex, link.getAttribute('aria-disabled')], [-1, 'true'], 'out of the Tab order and announced as unavailable while in a preview');
    link.dispatch('keydown', { key: 'Enter', isTrusted: true }); link.dispatch('keydown', { key: ' ', isTrusted: true });
    const asks = () => view.calls.filter((c) => c.channel === 'messages.openUrl');
    assert.deepEqual(asks(), [], 'a preview link asks nothing');
    // Activating the Mara column hands the transcript back: the same link node is live again and opens on Enter.
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.deepEqual(linksIn(view.t), [link]);
    assert.deepEqual([link.tabIndex, link.getAttribute('aria-disabled')], [0, null], 'live again in the active transcript');
    mono.now += minOpenIntervalMs;
    const opening = within(new Promise((r) => waiting.push(r)), 'opener called: handed-back link');
    link.dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.equal(await opening, 'https://preview.example/x');
    assert.equal(asks().length, 1);
    assert.equal(JSON.parse(asks()[0].payload).messageRef, ref);
  } finally { await f.cleanup(); }
});

test('AC1: the renderer has no navigation sink for a link: no href, location, window.open or opener; one isTrusted-gated call site', async () => {
  const source = await readFile(new URL('../src/renderer/search.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\.href\b|['"]href['"]|location\.|window\.open|openExternal|['"]_blank['"]/);
  assert.equal([...source.matchAll(/'messages\.openUrl'/g)].length, 1, 'one call site');
  assert.match(source, /const openLink = \(event\) => \{\n {4}if \(event\.isTrusted !== true\) return;/, 'gated on a trusted event before anything else');
});

test('AC2: visible focus: the link focus ring and hover live in the workspace theme file, on its named values only', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.match(css, /\.msg \.msg-link:focus-visible, \.msg-own \.msg-link:focus-visible \{ outline: var\(--ws-focus-ring\) solid var\(--color-accent\); outline-offset: var\(--ws-focus-ring\); \}/);
  assert.match(css, /\.msg-own \.msg-link:focus-visible \{ outline-color: var\(--color-on-accent\); \}/, 'the ring stays visible on the accent own bubble');
  assert.match(css, /\.msg-link:hover \{ color: var\(--color-accent\); \}/, 'Desktop.dc.html a:hover');
  assert.match(css, /^\.column-preview \.msg-link \{ cursor: inherit; \}$/m, 'an inert preview-column link shows the column\'s cursor, not a link pointer');
  assert.match(css, /^\.column-preview \.msg-link:hover \{ color: inherit; text-decoration-thickness: auto; \}$/m, 'and no link hover');
  const rules = css.match(/^\.(?:msg|msg-own) ?\.?msg-link[^\n]*$|^\.msg-link[^\n]*$/gm) ?? [];
  assert.ok(rules.length >= 4, String(rules.length));
  for (const rule of rules) assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|\d+px/i, `no literal color or size: ${rule}`);
});

// MSGR-11.80-DESKTOP (review nits of MSGR-14.15-DESKTOP). Pre-fix red run retained as
// fixtures/links/retained/msgr-11-80-prefix-red.log (fixtures/links/prefix-red-msgr-11-80.mjs <base>).
test('MSGR-11.80 N1: an own-bubble link kept in a preview column shows no hover: the preview rule also resets the own-bubble underline', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  // `.msg-own .msg-link:hover` (0,3,0) thickens the underline; the later `.column-preview .msg-link:hover` (0,3,0) wins per
  // property only for what it names, so it must name the thickness too ('auto' = the base .msg-link underline).
  const lines = css.split('\n'), at = (selector) => lines.findIndex((l) => l.startsWith(`${selector} {`));
  const own = at('.msg-own .msg-link:hover'), preview = at('.column-preview .msg-link:hover');
  assert.equal(lines[own], '.msg-own .msg-link:hover { color: inherit; text-decoration-thickness: var(--ws-focus-ring); }', 'the own-bubble hover it must neutralize');
  assert.ok(own >= 0 && preview > own, 'the preview rule comes later, so it wins at equal specificity');
  assert.equal(lines[preview], '.column-preview .msg-link:hover { color: inherit; text-decoration-thickness: auto; }', 'the preview hover resets both properties the hover rules set');
});

test('MSGR-11.80 N2: a re-derive that rebuilds a focused link keeps keyboard focus on the new same-index link of the same bubble', async () => {
  const u = await linksUi(['before https://old.example/a and https://old.example/b']);
  try {
    const node = u.bubbleOf(u.refs[0]), [, old] = u.linksOf(u.refs[0]);
    // Node identity is compared with assert.ok: a failing assert.equal would inspect the whole fake DOM graph.
    old.focus();
    assert.ok(u.view.focused() === old, 'the second link has keyboard focus before the re-derive');
    const search = u.search, edited = 'after https://new.example/one and https://new.example/two.';
    u.search = Object.freeze({ ...search, transcript: (...args) => {
      const t = search.transcript(...args);
      return t && { ...t, revision: `${t.revision}e`, messages: t.messages.map((m) => (m.messageRef === u.refs[0] ? { ...m, text: edited } : m)) };
    } });
    await u.view.poll();
    assert.ok(u.bubbleOf(u.refs[0]) === node, 'the same bubble, reconciled in place');
    const rebuilt = u.linksOf(u.refs[0]);
    assert.deepEqual(rebuilt.map((a) => a.textContent), ['https://new.example/one', 'https://new.example/two']);
    assert.ok(rebuilt[1] !== old, 'the link node was rebuilt (the condition under which focus used to drop)');
    assert.ok(u.view.focused() === rebuilt[1], 'focus is on the NEW link with the same data-link index, not the detached one');
    assert.ok(node.contains(u.view.focused()), 'inside the same bubble');
    // The re-derive is a background tick, not a user action: the refocus must not scroll the transcript (as toasts.js / stories.js).
    const refocus = u.view.focusCalls.filter((c) => c.node === rebuilt[1]);
    assert.equal(refocus.length, 1, 'one refocus of the rebuilt link');
    // The options object comes from the script's vm realm, so its field is compared, not its prototype.
    assert.equal(refocus[0].options?.preventScroll, true, 'the background refocus passes preventScroll');
    const opening = u.nextOpen('Enter on the re-focused link');
    u.view.focused().dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.equal(await opening, 'https://new.example/two', 'Enter opens the link the rebuilt text holds now');
  } finally { await u.cleanup(); }
});

test('MSGR-11.80 N2 control: a re-derive rebuilding links of a message that did NOT hold focus leaves focus where it was', async () => {
  const u = await linksUi(['plain https://one.example/', 'other https://two.example/']);
  try {
    const [held] = u.linksOf(u.refs[1]);
    held.focus();
    const search = u.search;
    u.search = Object.freeze({ ...search, transcript: (...args) => {
      const t = search.transcript(...args);
      return t && { ...t, revision: `${t.revision}e`, messages: t.messages.map((m) => (m.messageRef === u.refs[0] ? { ...m, text: 'changed https://three.example/' } : m)) };
    } });
    await u.view.poll();
    assert.deepEqual(u.linksOf(u.refs[0]).map((a) => a.textContent), ['https://three.example/'], 'the other message was rebuilt');
    assert.ok(u.view.focused() === held, 'focus stays on the untouched message\'s link (no focus stolen by a rebuild elsewhere)');
  } finally { await u.cleanup(); }
});
