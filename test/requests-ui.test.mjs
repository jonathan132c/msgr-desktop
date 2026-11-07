// MSGR-13.6-DESKTOP through the production UI: the production renderer scripts (src/renderer/ui.js + chats.js + requests.js,
// verbatim, fixtures/chats/chats-ui.mjs `requests: true`) over the production dispatcher, chat-requests-boundary.ts,
// chat-requests.ts and chats.ts on state written only by production writers (fixtures/requests/state.mjs). The assertions
// read what the list SHOWS (the summary row, each request's name and Accept, the chat rows) and drive it with clicks and keys;
// "moves to the chats" is element membership (a request row leaves #request-rows, its chat row joins #chat-rows). The measured
// pixel layout of the workspace is test/layout/probe.mjs, gated by workspace-layout.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { acceptDoc, cara, dora, refs, requestsFixture } from './fixtures/requests/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
/** The UI over the fixture: the bridge answers through the production dispatcher (payloads JSON-cloned as IPC does). */
const ui = (f) => loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { requests: true });
const titles = (shown) => shown.rows.map((r) => r.title);

test('AC1 production UI: the summary row opens the separate requests list; requests are never chat rows; opening and closing sends nothing', async () => {
  const f = await requestsFixture();
  try {
    await f.settled('fixture');
    const view = await ui(f);
    assert.ok(view.requestsLoaded, 'requests.js ran');
    const shown = await view.rendered(1);
    assert.equal(shown.requests, '3 message requests');
    assert.deepEqual(titles(shown).sort(), ['Alice Liddell', 'Book club', 'Note to Self'], 'only the accepted chats are rows');
    const net = f.h.requests.length, puts = f.h.puts.length;
    view.by('chat-requests').click();
    const opened = await view.requestStep(1);
    assert.deepEqual([opened.state, opened.open, opened.expanded], ['ready', true, 'true']);
    assert.deepEqual(opened.requests.map((r) => [r.name, r.initials, r.accept]), [['Unknown', 'U', 'Accept Unknown'], ['Hiking crew', 'HC', null],
      ['Dora Quinn', 'DQ', 'Accept Dora Quinn']], 'an untitled sender is "Unknown"; a group request has no Accept here');
    for (const name of ['Unknown', 'Hiking crew', 'Dora Quinn']) assert.equal(view.row(name), null, `${name} is not in #chat-rows`);
    assert.equal(view.focused(), view.by('requests-close'), 'focus moves into the list');
    view.key(view.by('request-rows'), 'Escape');
    const closed = await view.requestStep(2);
    assert.deepEqual([closed.state, closed.open, closed.expanded, view.focused()], ['closed', false, 'false', view.by('chat-requests')]);
    await f.settled('reads');
    assert.deepEqual([f.h.requests.length - net, f.h.puts.length - puts], [0, 0], 'reading requests sends and writes nothing');
    assert.deepEqual([...new Set(view.calls.map((c) => c.channel))].sort(), ['chats.list', 'chats.request', 'chats.requests', 'chats.status']);
  } finally { await f.cleanup(); }
});

test('AC2 production UI: Accept moves the request to the chats once; the list keeps the keyboard on the next Accept', async () => {
  const f = await requestsFixture();
  try {
    const view = await ui(f);
    await view.rendered(1);
    view.by('chat-requests').click();
    const opened = await view.requestStep(1);
    assert.equal(opened.requests[0].ref, refs.cara);
    view.by('request-rows').children[0].children[2].click();
    const accepted = await view.requestStep(2);
    assert.equal(accepted.state, 'accepted');
    assert.deepEqual(accepted.requests.map((r) => r.name), ['Hiking crew', 'Dora Quinn']);
    assert.equal(accepted.note, 'Unknown moved to your chats.');
    assert.equal(view.focused(), view.by('request-rows').children[1].children[2], 'focus on the next request\'s Accept');
    await f.settled();
    // chats.js repaints on its next poll: the request row became a chat row.
    view.tick();
    const repainted = await view.rendered(2);
    assert.ok(titles(repainted).includes('Unknown'), 'joined #chat-rows');
    assert.equal(repainted.requests, '2 message requests');
    assert.deepEqual((await f.phoneGets()).map((d) => [d.kind, d.peerAci]), [['acceptSync', cara]], 'one acceptance synced');
    assert.equal(view.calls.filter((c) => c.channel === 'chats.accept').length, 1);
  } finally { await f.cleanup(); }
});

test('AC2 production UI: a request accepted on another device meanwhile is dropped with a note and nothing is sent', async () => {
  const f = await requestsFixture();
  try {
    const view = await ui(f);
    await view.rendered(1);
    view.by('chat-requests').click();
    await view.requestStep(1);
    await f.h.phoneSends([acceptDoc(f.h.clock.now - 1, dora)]);
    const sends = f.h.sends().length;
    view.by('request-rows').children[2].children[2].click();
    const stale = await view.requestStep(2);
    assert.deepEqual([stale.state, stale.note, stale.requests.map((r) => r.name)], ['stale', 'Dora Quinn is no longer a request.', ['Unknown', 'Hiking crew']]);
    await f.settled('stale accept');
    assert.equal(f.h.sends().length, sends, 'nothing was sent for it');
  } finally { await f.cleanup(); }
});

test('the markup and script: the summary row is the entry button, the panel reuses the picker vocabulary, the script adds no global or network', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<button id="chat-requests" class="chat-requests" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="requests" hidden><\/button>/);
  assert.match(html, /<div id="requests" class="picker requests" role="dialog" aria-labelledby="requests-title" hidden>/);
  assert.match(html, /<div id="request-rows" class="request-rows" role="list" aria-label="Message requests"><\/div><p id="requests-note" class="picker-empty" role="status" aria-live="polite" hidden><\/p>/);
  assert.match(html, /Named gap: the design of record has no requests artboard/);
  assert.match(html, /<script src="\.\/transcript\.js" defer><\/script><script src="\.\/requests\.js" defer><\/script><script src="\.\/compose\.js" defer><\/script><script src="\.\/typing\.js" defer><\/script><script src="\.\/quote\.js" defer><\/script><script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script>(<script src="\.\/pins\.js" defer><\/script>)?<\/head>/);
  const source = await read('src/renderer/requests.js');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|style\.|console\./);
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['chats.accept', 'chats.request', 'chats.requests']);
  assert.equal([...source.matchAll(/invoke\(/g)].length, 3);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.request-row \{[^}]*min-height: var\(--ws-row-min\);/, 'a request row is a chat row\'s height');
  assert.match(css, /\.chat-list\[data-searching\] \.requests \{ display: none; \}/);
});
