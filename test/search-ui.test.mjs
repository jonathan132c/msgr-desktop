// MSGR-13.3-DESKTOP through the production UI: the verbatim renderer scripts (ui.js + chats.js + search.js,
// fixtures/search/search-ui.mjs) over the production dispatcher, search-boundary.ts, search.ts and chats.ts on history
// written only by the production writer. Navigation is MEASURED: the chat row ui.js selected, the open conversation header,
// the transcript the result loaded, which message element was scrolled into view (recorded scrollIntoView target) and which
// carries the highlight, never mere element presence. The keyboard drives the field, the results and the in-chat bar.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { messageRef } from '../dist/main/search.js';
import { searchFixture } from './fixtures/search/state.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

import { useTimeGaps } from './fixtures/chats/chats-ui.mjs';
useTimeGaps(); // MSGR-34.3-DESKTOP: the production time-gaps.js (a result opens its message by ref among the separators)
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
/** Exactly one transcript message is highlighted and it is the one scrolled to and recorded as the target. */
const navigatedTo = (view, shown, ref) => {
  assert.equal(shown.state, 'navigated'); assert.equal(shown.target, ref);
  assert.deepEqual(shown.messages.filter((m) => m.highlighted).map((m) => m.ref), [ref]);
  const scroll = view.scrolls.at(-1);
  assert.equal(scroll.node.dataset.messageRef, ref, 'the found message element is the one scrolled into view');
  assert.equal(scroll.node.parentNode, view.by('transcript')); assert.deepEqual({ ...scroll.options }, { block: 'center' });
};

test('AC1 Search on this device: typing shows results in place of the rows; picking one selects its chat and scrolls to + highlights the message', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const view = await loadSearchUi(f);
    await view.rendered(1);
    const requests = f.h.requests.length;
    view.search('lantern');
    const shown = await view.searched(1);
    assert.equal(shown.state, 'results'); assert.equal(shown.searching, true, 'the list is in search mode (rows hidden by workspace.css)');
    assert.deepEqual(shown.rows.map((r) => [r.title, r.snippet, r.time, r.active]), [['Priya Lal', 'Thursday works, bring the lantern', '07:15', true],
      ['Mara Okafor', 'Yes, the brass lantern is packed.', 'Tue', false], ['Mara Okafor', 'Can you bring the lantern to the cabin?', 'Tue', false]]);
    view.key(view.by('search-field'), 'ArrowDown'); view.key(view.by('search-field'), 'ArrowDown');
    assert.deepEqual(view.showResults().rows.map((r) => r.active), [false, false, true]);
    view.key(view.by('search-field'), 'Enter');
    const loaded = await view.loaded(1);
    navigatedTo(view, loaded, messageRef('conv-mara', 'm1'));
    assert.deepEqual(loaded.messages.map((m) => [m.text, m.own]), [['Can you bring the lantern to the cabin?', false], ['Yes, the brass lantern is packed.', true],
      ['Zephyr says hello from Montréal', false]]);
    assert.equal(view.row('Mara Okafor').getAttribute('aria-selected'), 'true', 'ui.js selected the chat by its ref');
    assert.equal(view.by('conversation-name').textContent, 'Mara Okafor'); assert.equal(view.workspace.dataset.pane, 'conversation');
    // A pointer pick of another result moves selection and navigation.
    view.by('search-results').children[0].click();
    navigatedTo(view, await view.loaded(2), messageRef('conv-priya', 'p2'));
    assert.equal(view.row('Priya Lal').getAttribute('aria-selected'), 'true'); assert.equal(view.row('Mara Okafor').getAttribute('aria-selected'), 'false');
    assert.equal(f.h.requests.length, requests, 'no network request at all');
    const used = new Set(view.calls.map((c) => c.channel));
    assert.ok(['search.run', 'search.result', 'messages.open', 'messages.list'].every((c) => used.has(c)));
  } finally { await f.cleanup(); }
});

test('AC1 Escape restores the list, a miss says so, Ctrl/Cmd+K focuses the field in the workspace', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const view = await loadSearchUi(f);
    await view.rendered(1);
    view.search('nonexistentword');
    assert.deepEqual([(await view.searched(1)).state, view.showResults().note, view.showResults().rows], ['empty', 'No results on this device', []]);
    view.key(view.by('search-field'), 'Escape');
    const cleared = await view.searched(2);
    assert.deepEqual([cleared.state, cleared.searching, cleared.open, view.by('search-field').value], ['cleared', false, false, '']);
    assert.equal(view.showRows().rows.length, 5, 'the chat rows are back');
    // Emptying the field also restores the list.
    view.search('zephyr'); assert.equal((await view.searched(3)).rows.length, 2);
    view.search(''); assert.equal((await view.searched(4)).state, 'cleared');
    // Ctrl+K (this harness's platform is Linux; the per-platform table is test/shortcuts-ui.test.mjs): only once the workspace shows,
    // only for a trusted key (MSGR-13.9-DESKTOP: K is shortcuts.js's now), and strictly this platform's modifier.
    view.by('chat-rows').children[0].focus();
    view.press('k', { ctrlKey: true, isTrusted: true }); assert.notEqual(view.focused(), view.by('search-field'), 'not on the link screen');
    view.by('sync').hidden = false; assert.equal(view.body.dataset.view, 'workspace');
    const ctrl = view.press('k', { ctrlKey: true, isTrusted: true });
    assert.deepEqual([view.focused(), ctrl.defaultPrevented], [view.by('search-field'), true]);
    view.by('chat-rows').children[0].focus();
    const meta = view.press('K', { metaKey: true, isTrusted: true });
    assert.deepEqual([view.focused(), meta.defaultPrevented], [view.by('chat-rows').children[0], false], 'Cmd+K is not the Windows / Linux chord');
    view.press('k', { ctrlKey: true });
    assert.equal(view.focused(), view.by('chat-rows').children[0], 'a script-made key does nothing');
    view.press('k', { isTrusted: true }); view.press('k', { ctrlKey: true, shiftKey: true, isTrusted: true });
    assert.equal(view.focused(), view.by('chat-rows').children[0], 'plain k or another chord does nothing');
  } finally { await f.cleanup(); }
});

test('AC1 Search in chat: the header button opens a bar scoped to the open chat; Next/Enter/Previous move between its matches', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const view = await loadSearchUi(f);
    await view.rendered(1);
    assert.equal(view.by('conversation-search').disabled, false, 'enabled once the bridge exists');
    view.row('Mara Okafor').click();
    const latest = await view.loaded(1);
    assert.deepEqual([latest.state, latest.target, latest.messages.length], ['loaded', null, 3], 'selecting a chat loads its newest messages');
    view.by('conversation-search').click();
    const opened = await view.inChat(1);
    assert.deepEqual([opened.state, opened.open, opened.expanded], ['open', true, 'true']); assert.equal(view.focused(), view.by('chat-search-field'));
    view.searchInChat('lantern');
    navigatedTo(view, await view.loaded(2), messageRef('conv-mara', 'm2'));
    assert.deepEqual([(await view.inChat(2)).state, view.showChatSearch().count], ['results', '1 of 2']);
    assert.ok(view.calls.filter((c) => c.channel === 'search.run').every((c) => JSON.parse(c.payload).chatRef !== ''), 'every in-chat query is scoped');
    view.by('chat-search-next').click();
    navigatedTo(view, await view.loaded(3), messageRef('conv-mara', 'm1'));
    assert.deepEqual([(await view.inChat(3)).state, view.showChatSearch().count], ['moved', '2 of 2']);
    view.key(view.by('chat-search-field'), 'Enter');
    navigatedTo(view, await view.loaded(4), messageRef('conv-mara', 'm2'));
    assert.equal((await view.inChat(4)).count, '1 of 2', 'wraps around');
    view.key(view.by('chat-search-field'), 'Escape');
    const closed = await view.inChat(5);
    assert.deepEqual([closed.state, closed.open, closed.expanded, view.focused()], ['closed', false, 'false', view.by('conversation-search')]);
    // Priya's chat has no "zephyr": the bar says so.
    view.row('Priya Lal').click(); await view.loaded(5);
    view.by('conversation-search').click(); await view.inChat(6);
    view.searchInChat('zephyr');
    assert.deepEqual([(await view.inChat(7)).state, view.showChatSearch().count], ['empty', 'No results']);
  } finally { await f.cleanup(); }
});

test('a failed bridge says search is unavailable and changes nothing else', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const { loadChatsUi } = await import('./fixtures/chats/chats-ui.mjs');
    const view = await loadChatsUi(async (channel, payload) => { if (channel.startsWith('search.')) throw new Error('ipc down'); return f.call(channel, payload); }, { search: true });
    await view.rendered(1);
    const field = view.by('search-field'); field.value = 'lantern'; field.dispatch('input'); view.tick();
    await view.until(() => view.signals.search.length >= 1, 'search answer');
    assert.deepEqual([view.signals.search[0].state, view.signals.search[0].note], ['unavailable', 'Search is unavailable right now.']);
    assert.equal(view.showRows().rows.length, 5);
  } finally { await f.cleanup(); }
});

test('the markup holds the design\'s search field, the results, the in-chat bar and search.js; the script adds no global, network or HTML sink', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<label class="list-search" role="search"><svg[^>]*>.*<\/svg><input id="search-field" class="list-search-field" type="search" placeholder="Search on this device" aria-label="Search on this device" autocomplete="off" spellcheck="false" aria-controls="search-results"><kbd>Ctrl K<\/kbd><\/label>/);
  assert.match(html, /<div id="search-results" class="search-results" role="listbox" aria-label="Search results" hidden><\/div>/);
  assert.match(html, /<div id="chat-search" class="chat-search" role="search" hidden>/);
  assert.match(html, /id="conversation-search" class="button-icon" type="button" aria-label="Search in chat" aria-controls="chat-search" aria-expanded="false" disabled/);
  assert.match(html, /<script src="\.\/ui\.js" defer><\/script><script src="\.\/search\.js" defer><\/script>/);
  assert.match(html, /connect-src 'none'/);
  const source = await read('src/renderer/search.js');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|style\./);
  // MSGR-14.15-DESKTOP adds the one messages.openUrl call site (test/links-ui.test.mjs pins it to user activation), and
  // MSGR-14.2-DESKTOP the one messages.read call site (test/receipts-ui.test.mjs pins it to the visible, active chat), and
  // MSGR-14.20-DESKTOP the two attachments.thumbnail call sites (a row's paint and the protection-only tick;
  // test/attachments-thumbs-ui.test.mjs pins the measured paint/clear).
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['attachments.thumbnail', 'messages.list', 'messages.open', 'messages.openUrl', 'messages.read', 'search.result', 'search.run']);
  assert.equal([...source.matchAll(/invoke\(/g)].length, 8, 'no other invoke call site');
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.chat-list\[data-searching\] \.chips, \.chat-list\[data-searching\] \.chat-rows, \.chat-list\[data-searching\] \.chat-requests \{ display: none; \}/);
  assert.match(css, /\.chat-search \{[^}]*min-height: var\(--size-control\);[^}]*background: var\(--color-surface\);/, 'the in-chat bar is a 44 px surface row');
  assert.match(css, /\.list-search \{[^}]*height: var\(--size-control\);[^}]*border-radius: var\(--radius-2\);[^}]*background: var\(--color-surface\);/, 'the design\'s 44 px, radius 14 field');
});
