// MSGR-22.5-DESKTOP through the production UI: the verbatim chats.js (+ folders.js and sounds.js for the sound mute) in one vm
// context (fixtures/chats/chats-ui.mjs), answered through the production dispatcher by the REAL message path
// (fixtures/messages/harness.mjs: real libsignal peers, typing.ts and chats-boundary.ts composed as main.ts composes them).
// Design of record: the board's ChatListTyping.dc.html (values in workspace.css). Each wait is on the effect's own signal: the
// chat list's data-state per answered poll (second()), data-typing-changes per applied typing change, the folder strip /
// menu signals. The renderer's timers run only on tick(); the main-process clock only on f.advance().
// Pre-fix red run retained as fixtures/typing/retained/msgr-22-5-desktop-prefix-red.log (fixtures/typing/prefix-red.mjs <base> MSGR-22.5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { createTyping, typingShowMs } from '../dist/main/typing.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { composeFolders } from './fixtures/folders/state.mjs';
import { alice, entrypoint, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { second, toggleSoundMute, withSounds } from './fixtures/sounds/sounds-ui.mjs';

const ALICE = 'Alice Liddell', DRAFT = 'Call me when you’re free';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const typingDoc = (action, timestamp) => ({ v: 1, kind: 'typing', action, timestamp });
const classes = (n) => n.className.split(' ');

/** The production chat list over `f` (folders: + folders.js and sounds.js, so the row menu's sound mute exists). */
async function ui(f, { folders = false, intersection = false } = {}) {
  const folderState = folders ? composeFolders(f.h) : null;
  const bridge = (channel, payload) => (folderState && channel.startsWith('chats.folder') ? folderState.call(channel, payload) : f.call(channel, payload));
  const view = await loadChatsUi((channel, payload) => bridge(channel, JSON.parse(JSON.stringify(payload))), { folders, intersection });
  await view.rendered(1);
  if (folders) {
    await view.until(() => view.by('folder-tabs').dataset.state === 'linked', 'the production folder menu is ready');
    await withSounds(view);
  }
  return view;
}
/** Alice paired, a draft in her chat, the chat list shown. */
async function setup(options) {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  await f.call('drafts.set', { ref: await f.ref(ALICE), text: DRAFT });
  await f.settled('draft saved');
  const view = await ui(f, options);
  await second(view);
  const start = async () => { await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]); await second(view); };
  return { f, a1, view, start };
}
/** What a row's typing state SHOWS: its .row-typing (text, dots), the preview and the accessible name. */
function shows(view, title) {
  const r = view.row(title), bottom = r.children[1].children[1];
  const node = bottom.children.find((n) => classes(n).includes('row-typing')) ?? null, preview = bottom.children.find((n) => classes(n).includes('chat-row-preview'));
  const dots = node ? node.children[1].children : [];
  return { typing: node === null ? null : { text: node.textContent, swap: classes(node).includes('swap-in'), wrapperHidden: node.children[1].getAttribute('aria-hidden'),
    dots: dots.map((d) => [d.className, d.getAttribute('aria-hidden')]) },
  preview: preview.hidden ? null : preview.textContent, label: r.getAttribute('aria-label') };
}
const typingRows = (view) => view.rows.children.filter((r) => r.children[1].children[1].children.some((n) => classes(n).includes('row-typing'))).map((r) => r.dataset.title);
const changes = (view) => Number(view.rows.dataset.typingChanges ?? 0);
const shownTyping = { text: 'typing', swap: true, wrapperHidden: 'true', dots: [['typing-dot', 'true'], ['typing-dot', 'true'], ['typing-dot', 'true']] };
/** The production account-state apply of `event`, as sync.ts hands a decrypted own-device document to it (on the lane). */
const phoneApplies = (f, event) => f.h.sync.exclusive(() => f.h.account.apply({}, encodeAccountDocument(event)));

test('MSGR-22.5 AC1 Alice\'s typing replaces her preview with .row-typing "typing" + three aria-hidden dots; time and badge unchanged; no other row', async () => {
  const { f, view, start } = await setup();
  try {
    const before = view.showRows().rows, aliceBefore = shows(view, ALICE);
    assert.deepEqual(aliceBefore, { typing: null, preview: `Draft: ${DRAFT}`, label: aliceBefore.label }, 'pre-fix red anchor: the draft preview, nothing typing');
    const n = changes(view);
    await start();
    assert.deepEqual(shows(view, ALICE).typing, shownTyping);
    assert.equal(shows(view, ALICE).preview, null, 'the preview is replaced while typing');
    assert.deepEqual(typingRows(view), [ALICE], 'no other row has .row-typing');
    const after = view.showRows().rows;
    assert.deepEqual(after.map((r) => [r.title, r.time, r.unread, r.mention]), before.map((r) => [r.title, r.time, r.unread, r.mention]), 'time, unread badge and @ unchanged');
    assert.equal(changes(view), n + 1, 'the renderer applied ONE typing change');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC2 the 15 s expiry on the controlled clock: ONE change event, .row-typing leaves and the "Draft: ..." preview returns with swap-in', async () => {
  const { f, view, start } = await setup();
  try {
    await start();
    const n = changes(view);
    assert.equal(f.advance(typingShowMs), 1, 'the main process expiry timer fired through its own callback');
    await second(view);
    assert.equal(changes(view), n + 1, 'one change event for the clear');
    const s = shows(view, ALICE), row = view.row(ALICE).children[1].children[1].children[0];
    assert.deepEqual([s.typing, s.preview], [null, `Draft: ${DRAFT}`]);
    assert.ok(classes(row).includes('swap-in'), 'the returning preview plays swap-in');
    assert.ok(!s.label.includes('typing'), 'the accessible name lost the typing phrase');
    await second(view);
    assert.equal(changes(view), n + 1, 'an unchanged poll is no change event');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC5 the accessible name gains "typing" as ONE phrase; the dots are aria-hidden; the list holds no live region', async () => {
  const { f, view, start } = await setup();
  try {
    const base = shows(view, ALICE).label;
    await start();
    const s = shows(view, ALICE);
    assert.equal(s.label, `${base}, typing`, 'one appended phrase');
    assert.equal(s.label.split('typing').length, 2, 'said once');
    assert.ok(s.typing.dots.every(([, hidden]) => hidden === 'true') && s.typing.wrapperHidden === 'true');
    const live = [];
    const walk = (node) => { if (node.attrs?.['aria-live'] || ['status', 'alert', 'log'].includes(node.attrs?.role)) live.push(node.id ?? node.className); node.children.forEach(walk); };
    walk(view.by('chat-list'));
    assert.deepEqual(live, [], 'no aria-live / status region in the conversation list');
    assert.ok(!view.announced.some((a) => a.text.includes('typing')), 'nothing announced the list\'s typing');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC4 the typing-indicators switch off: no .row-typing while the entry stays non-empty (switched on again it shows)', async () => {
  const { f, view, start } = await setup();
  try {
    await start();
    assert.deepEqual(typingRows(view), [ALICE], 'positive control: the entry shows');
    await phoneApplies(f, events.privacySync(f.h.clock.now + 1, { typingIndicators: false })); await f.settled('switch off applied');
    await second(view);
    assert.deepEqual(typingRows(view), [], 'switch off: no row shows typing');
    await phoneApplies(f, events.privacySync(f.h.clock.now + 2, { typingIndicators: true })); await f.settled('switch on applied');
    await second(view);
    assert.deepEqual(typingRows(view), [ALICE], 'the entry was non-empty all along (no clock moved)');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC4 a blocked conversation: no .row-typing while the entry stays non-empty (unblocked it shows)', async () => {
  const { f, view, start } = await setup();
  try {
    await start();
    assert.deepEqual(typingRows(view), [ALICE], 'positive control');
    await phoneApplies(f, events.blockSync(f.h.clock.now + 1, alice, true)); await f.settled('block applied');
    await second(view);
    assert.ok(view.row(ALICE), 'the blocked direct chat is still listed');
    assert.deepEqual(typingRows(view), [], 'blocked (the block:<aci> key): no typing');
    await phoneApplies(f, events.blockSync(f.h.clock.now + 2, alice, false)); await f.settled('unblock applied');
    await second(view);
    assert.deepEqual(typingRows(view), [ALICE]);
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC4 a pending request: never a row showing typing while the entry stays non-empty (accepted again it shows)', async () => {
  const { f, view, start } = await setup();
  try {
    await start();
    assert.deepEqual(typingRows(view), [ALICE], 'positive control');
    const applied = readApplied(f.h.store()), original = applied.conversations.find((c) => c.kind === 'direct' && c.recipientAci === alice);
    const put = (patch) => f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      conversations: applied.conversations.map((c) => (c === original ? { ...c, ...patch } : c)) });
    await put({ requestState: 'pending' });
    await second(view);
    assert.equal(view.row(ALICE), null, 'a request is never a chat row');
    assert.deepEqual(typingRows(view), []);
    assert.ok((await f.call('chats.status')).requests >= 1, 'it is a pending request now');
    await put({});
    await second(view);
    assert.deepEqual(typingRows(view), [ALICE], 'the entry was non-empty all along');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC4 a sound-muted conversation (the production row menu): no .row-typing while the entry stays non-empty', async () => {
  const { f, view, start } = await setup({ folders: true });
  try {
    await start();
    assert.deepEqual(typingRows(view), [ALICE], 'positive control');
    await toggleSoundMute(view, ALICE);
    assert.deepEqual(typingRows(view), [], 'muted: the typing node left at once');
    assert.equal(shows(view, ALICE).preview, `Draft: ${DRAFT}`);
    assert.ok(shows(view, ALICE).label.endsWith(', sounds muted') && !shows(view, ALICE).label.includes('typing'), 'folders.js keeps its suffix');
    await second(view);
    assert.deepEqual(typingRows(view), [], 'still muted after the next poll (the main process still says typing)');
    await toggleSoundMute(view, ALICE);
    assert.deepEqual(typingRows(view), [ALICE], 'unmuted: typing shows again');
    assert.ok(shows(view, ALICE).label.endsWith(', typing') && !shows(view, ALICE).label.includes('sounds muted'));
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC6 only an on-screen row holds .row-typing; an off-screen one gains it once scrolled into view (IntersectionObserver)', async () => {
  const { f, view, start } = await setup({ intersection: true });
  try {
    await start();
    assert.equal((await f.call('chats.list', { index: view.rows.children.indexOf(view.row(ALICE)) })).composing, true, 'the main process says typing');
    assert.deepEqual(typingRows(view), [], 'off screen: no .row-typing element in the DOM');
    assert.equal(shows(view, ALICE).preview, `Draft: ${DRAFT}`);
    view.intersect([ALICE], true);
    assert.deepEqual(shows(view, ALICE).typing, shownTyping, 'scrolled into view: it shows');
    assert.ok(shows(view, ALICE).label.endsWith(', typing'));
    view.intersect([ALICE], false);
    assert.deepEqual(typingRows(view), [], 'scrolled away: removed again (nothing animates off screen)');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC3 the stylesheet: typing-bounce 1.2s ease-in-out infinite, delays 0 / .15s / .3s; reduced motion stops the dots (.9) and .swap-in', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, ''), tokens = await read('src/renderer/tokens.css');
  const rule = (source, selector) => source.match(new RegExp(`(?:^|\\n|\\})\\s*${selector.replace(/[.()-]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  const block = /@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/.exec(css), reduced = block?.[1] ?? '';
  const outside = css.slice(0, block.index) + css.slice(block.index + block[0].length);
  const value = (name) => new RegExp(`${name}: ([^;]+);`).exec(css)?.[1];
  // The dots (shared with the transcript row): 1.2s ease-in-out infinite; the 2nd / 3rd delayed .15s / .3s, the 1st not.
  assert.match(rule(outside, '.typing-dot'), /animation: typing-bounce var\(--ws-typing-bounce-time\) ease-in-out infinite;/);
  assert.deepEqual([value('--ws-typing-bounce-time'), value('--ws-typing-delay')], ['1.2s', '0.15s']);
  assert.match(rule(outside, '.typing-dot:nth-child(2)'), /animation-delay: var\(--ws-typing-delay\);/);
  assert.match(rule(outside, '.typing-dot:nth-child(3)'), /animation-delay: calc\(2 \* var\(--ws-typing-delay\)\);/);
  assert.doesNotMatch(rule(outside, '.typing-dot'), /delay/);
  assert.match(css, /@keyframes typing-bounce \{ 0%, 60%, 100% \{ transform: translateY\(0\); opacity: var\(--ws-typing-dim\); \} 30% \{ transform: translateY\(var\(--ws-typing-bounce\)\); opacity: 1; \} \}/);
  // The list's dots: -3px lift, .5 rest, accent; scoped custom properties only (no second animation over the reduce rule).
  assert.match(rule(outside, '.row-typing'), /--ws-typing-bounce: var\(--ws-row-typing-bounce\); --ws-typing-still: var\(--ws-row-typing-still\);/);
  assert.match(rule(outside, '.row-typing'), /display: inline-flex; align-items: baseline; gap: var\(--ws-typing-gap\); color: var\(--color-accent\); font-size: var\(--ws-row-typing-size\);/);
  assert.match(rule(outside, '.row-typing'), /font-weight: var\(--ws-row-typing-weight\);/);
  assert.deepEqual(['--ws-row-typing-bounce', '--ws-row-typing-still', '--ws-typing-dim', '--ws-typing-gap', '--ws-row-typing-size', '--ws-row-typing-weight', '--ws-typing-dot', '--ws-typing-dot-radius',
    '--ws-row-typing-dots-pad'].map(value), ['-3px', '0.9', '0.5', '3px', '0.9375rem', '500', '4px', '2px', '0 0 4px 0'],
  '15 px is 0.9375rem at the 16 px base (type scales with the OS text size); MSGR-11.213: the row dots pad has no left padding');
  assert.equal(rule(outside, '.row-typing .typing-dot').trim(), 'background: var(--color-accent);');
  assert.ok(![...outside.matchAll(/(?:^|\n|\})\s*([^{}@]+?) \{([^}]*)\}/g)].some((m) => /row-typing/.test(m[1]) && /animation/.test(m[2])), 'no row-typing rule animates');
  // swap-in: 180ms ease-out from opacity 0 / translateY(3px).
  assert.match(rule(outside, '.swap-in'), /animation: swap-in var\(--ws-swap-in-time\) ease-out both;/);
  assert.deepEqual([value('--ws-swap-in-time'), value('--ws-swap-in-lift')], ['180ms', '3px']);
  assert.match(css, /@keyframes swap-in \{ from \{ opacity: 0; transform: translateY\(var\(--ws-swap-in-lift\)\); \} to \{ opacity: 1; transform: none; \} \}/);
  // Reduced motion: both resolve to animation: none, the dots at --ws-typing-still (.9 inside .row-typing).
  assert.match(rule(reduced, '.typing-dot'), /^ animation: none; opacity: var\(--ws-typing-still\); $/);
  assert.match(rule(reduced, '.swap-in'), /^ animation: none; $/);
  // The accent is the design's (MSGR-27.16-DESKTOP monochrome): #F2F4F1 dark, #141A16 light (tokens.css; the measured colour:
  // workspace-layout.test.mjs).
  assert.match(/:root \{[^}]*\}/.exec(tokens)[0], /--color-accent: #F2F4F1;/);
  assert.match(/:root\[data-theme="light"\] \{[^}]*\}/.exec(tokens)[0], /--color-accent: #141A16;/);
  // The design of record's values (the board artboard, read in planning): -3px, .5 / 1, .9, 180ms, 3px.
});

test('MSGR-11.213 N3 the row\'s dots wrapper drops the transcript\'s 1 px left padding through a scoped pad; the shared rule and transcript pad unchanged', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector) => css.match(new RegExp(`(?:^|\\n|\\})\\s*${selector.replace(/[.()-]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  const value = (name) => new RegExp(`(?:^|[\\s;{])${name}: ([^;]+);`).exec(css)?.[1];
  // ChatListTyping.dc.html line 43: the row's dots wrapper is gap 3px; padding-bottom 4px (no left padding).
  assert.match(rule('.row-typing'), /--ws-typing-dots-pad: var\(--ws-row-typing-dots-pad\);/, 'pre-fix red anchor: the row inherited the transcript pad');
  assert.equal(value('--ws-row-typing-dots-pad'), '0 0 4px 0');
  // The transcript row (Desktop.dc.html) keeps its own artboard pad over the shared rule, byte-unchanged.
  assert.equal(value('--ws-typing-dots-pad'), '0 0 4px 1px');
  assert.equal(rule('.typing-dots').trim(), 'display: flex; align-items: flex-end; gap: var(--ws-typing-gap); padding: var(--ws-typing-dots-pad);');
});

// ---- MSGR-22.3-DESKTOP: a GROUP row's typing through the same production renderer. "Book club" is the synced group (this
// account + Bob; `aliceInGroup` adds Alice, who keeps her direct chat). The group document is the producer's field order.
const GROUP = 'Book club', GROUP_DRAFT = 'see you at 7';
const groupTyping = (action, timestamp) => `{"v":1,"kind":"typing","action":"${action}","timestamp":${timestamp},"groupId":"${groupId}"}`;
/** Alice a group member, paired; a draft in the group row; the chat list shown. */
async function groupSetup(options) {
  const f = await messagesFixture({ typing: true, aliceInGroup: true }), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  await f.call('drafts.set', { ref: await f.ref(GROUP), text: GROUP_DRAFT });
  await f.settled('group draft saved');
  const view = await ui(f, options);
  await second(view);
  const send = async (action) => { await f.deliver([await f.frame(a1, groupTyping(action, f.h.clock.now))]); await second(view); };
  return { f, view, start: () => send('started'), stop: () => send('stopped') };
}

test('MSGR-22.3 AC5 a known group\'s typing from Alice: ONLY the group row holds .row-typing "Alice is typing", its accessible name gains it as ONE phrase; Alice\'s 1:1 row none', async () => {
  const { f, view, start } = await groupSetup();
  try {
    const base = shows(view, GROUP).label, n = changes(view);
    await start();
    assert.deepEqual(shows(view, GROUP).typing, { ...shownTyping, text: 'Alice is typing' }, 'pre-fix red anchor: a group row never showed typing');
    assert.deepEqual(typingRows(view), [GROUP], 'Alice\'s 1:1 row holds no .row-typing');
    assert.equal(shows(view, ALICE).typing, null);
    assert.equal(shows(view, GROUP).label, `${base}, Alice is typing`, 'one appended phrase');
    assert.equal(changes(view), n + 1);
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC1 the renderer reads "Ines is typing", "Ines and Jonas are typing", "3 people are typing" in that order, updated in place (no swap replayed)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const [ines, jonas, mara] = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3'];
    const names = new Map([[ines, 'Ines Ferreira'], [jonas, 'Jonas Weber'], [mara, 'Mara Okafor']]);
    // typing.ts as main.ts composes it over the harness chat list; only the names port is the scenario's (no synced names here).
    const typing = createTyping({ now: () => f.h.clock.now, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
      members: () => f.h.chats.members(), mayShow: (acis) => f.h.chats.typingMayShow(acis), mayShowGroups: (ids) => f.h.chats.typingMayShowGroups(ids),
      names: (acis) => new Map(acis.filter((a) => names.has(a)).map((a) => [a, names.get(a)])) });
    const handlers = chatsBoundary(() => f.h.chats, () => f.h.clock.now, () => 0, () => typing);
    const answer = async (channel, payload) => (channel.startsWith('chats.') && handlers[channel]
      ? dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload }) : f.call(channel, payload));
    const view = await loadChatsUi((channel, payload) => answer(channel, JSON.parse(JSON.stringify(payload))), {});
    await view.rendered(1); await second(view);
    const conv = f.h.chats.members().find((m) => m.row.title === GROUP).id, texts = [];
    let node = null;
    for (const aci of [ines, jonas, mara]) {
      f.advance(1); typing.received(conv, aci, 'started', f.h.clock.now);
      const n = changes(view);
      await second(view);
      assert.equal(changes(view), n + 1, 'one applied typing change per phrase change');
      const bottom = view.row(GROUP).children[1].children[1], shown = bottom.children.find((c) => classes(c).includes('row-typing'));
      if (node) assert.equal(shown, node, 'the same .row-typing node: the phrase is updated in place');
      node = shown; texts.push(shown.children[0].textContent);
      assert.ok(view.row(GROUP).getAttribute('aria-label').endsWith(`, ${shown.children[0].textContent}`));
    }
    assert.deepEqual(texts, ['Ines is typing', 'Ines and Jonas are typing', '3 people are typing']);
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 clear: her stopped (or the 15 s expiry) removes the group row\'s .row-typing and its normal "Draft: ..." preview returns', async () => {
  for (const clear of ['stopped', 'expiry']) {
    const { f, view, start, stop } = await groupSetup();
    try {
      await start();
      assert.deepEqual(typingRows(view), [GROUP], `${clear}: positive control`);
      const n = changes(view);
      if (clear === 'stopped') { f.advance(1); await stop(); } else { assert.equal(f.advance(typingShowMs), 1); await second(view); }
      const s = shows(view, GROUP);
      assert.deepEqual([s.typing, s.preview, typingRows(view)], [null, `Draft: ${GROUP_DRAFT}`, []], `${clear}: the normal preview is back`);
      assert.ok(!s.label.includes('typing'));
      assert.equal(changes(view), n + 1, `${clear}: one change event`);
    } finally { await f.cleanup(); }
  }
});

test('MSGR-22.3 AC4 switch off, group blocked, a pending group request: no .row-typing while the group entry stays non-empty', async () => {
  const { f, view, start } = await groupSetup();
  try {
    await start();
    assert.deepEqual(typingRows(view), [GROUP], 'positive control');
    await phoneApplies(f, events.privacySync(f.h.clock.now + 1, { typingIndicators: false })); await f.settled('switch off applied');
    await second(view);
    assert.deepEqual(typingRows(view), [], 'switch off');
    await phoneApplies(f, events.privacySync(f.h.clock.now + 2, { typingIndicators: true })); await f.settled('switch on applied');
    await second(view);
    assert.deepEqual(typingRows(view), [GROUP], 'on again: the entry was non-empty all along');
    const applied = readApplied(f.h.store()), original = applied.conversations.find((c) => c.kind === 'group' && c.groupId === groupId);
    const put = (patch) => f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      conversations: applied.conversations.map((c) => (c === original ? { ...c, ...patch } : c)) });
    await put({ blocked: true }); await second(view);
    assert.deepEqual(typingRows(view), [], 'group blocked');
    await put({ requestState: 'pending' }); await second(view);
    assert.equal(view.row(GROUP), null, 'a pending group request is never a chat row');
    assert.deepEqual(typingRows(view), [], 'so no row anywhere lights');
    await put({}); await second(view);
    assert.deepEqual(typingRows(view), [GROUP], 'restored: it shows again (no clock moved)');
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 a sound-muted group row (the production row menu): no .row-typing while the entry stays non-empty', async () => {
  const { f, view, start } = await groupSetup({ folders: true });
  try {
    await start();
    assert.deepEqual(typingRows(view), [GROUP], 'positive control');
    await toggleSoundMute(view, GROUP);
    assert.deepEqual(typingRows(view), [], 'muted: the typing node left at once');
    assert.equal(shows(view, GROUP).preview, `Draft: ${GROUP_DRAFT}`);
    await second(view);
    assert.deepEqual(typingRows(view), [], 'still muted after the next poll');
    await toggleSoundMute(view, GROUP);
    assert.deepEqual(typingRows(view), [GROUP]);
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC8 the renderer gains no authority and no typing code logs', async () => {
  const chats = await read('src/renderer/chats.js'), typing = await read('src/main/typing.ts'), boundary = await read('src/main/chats-boundary.ts');
  // MSGR-22.3-DESKTOP AC4: the group typing paths (routing, names, eligibility, send) log nothing either.
  const group = await Promise.all(['src/main/messages-group.ts', 'src/main/chats.ts', 'src/main/messages.ts'].map(read));
  for (const [name, source] of [['chats.js', chats], ['typing.ts', typing], ['chats-boundary.ts', boundary], ['messages-group.ts', group[0]], ['chats.ts', group[1]], ['messages.ts', group[2]]]) {
    assert.doesNotMatch(source, /console\.|\blog\(/, `${name} logs nothing`);
  }
  assert.doesNotMatch(chats, /fetch\(|XMLHttpRequest|WebSocket|require\(|localStorage|indexedDB/, 'chats.js: no network or storage');
  assert.doesNotMatch(chats, /aria-live|role', 'status'/, 'chats.js adds no live region');
});
