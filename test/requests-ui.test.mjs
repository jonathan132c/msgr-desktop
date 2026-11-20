// MSGR-13.6-DESKTOP (and, tests named MSGR-15.8, the Report of MSGR-15.8-DESKTOP) through the production UI: the production renderer scripts (src/renderer/ui.js + chats.js + requests.js,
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
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { blockDoc, reportFixture } from './fixtures/report/state.mjs';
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
  assert.match(html, /<script src="\.\/transcript\.js" defer><\/script><script src="\.\/requests\.js" defer><\/script><script src="\.\/compose\.js" defer><\/script><script src="\.\/typing\.js" defer><\/script><script src="\.\/quote\.js" defer><\/script><script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
  const source = await read('src/renderer/requests.js');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|style\.|console\./);
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['chats.accept', 'chats.report', 'chats.request', 'chats.requests']);
  assert.equal([...source.matchAll(/invoke\(/g)].length, 4, 'MSGR-15.8-DESKTOP added the one chats.report call');
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.request-row \{[^}]*min-height: var\(--ws-row-min\);/, 'a request row is a chat row\'s height');
  assert.match(css, /\.chat-list\[data-searching\] \.requests \{ display: none; \}/);
});

// MSGR-15.8-DESKTOP: Report through the same production UI (requests.js verbatim over fixtures/report/state.mjs, whose bridge
// also serves chats.report through the production dispatcher). The confirm's copy is read from the shipped markup.
const report = parseYamlSubset(await read('contracts/msgr-15-8-desktop.yaml'));
const reportUi = (f, intercept = null) => loadChatsUi((channel, payload) => (intercept?.(channel) ?? f.call(channel, JSON.parse(JSON.stringify(payload)))), { requests: true });
const reports = (view) => view.calls.filter((c) => c.channel === 'chats.report');
const trusted = (node) => node.dispatch('click', { isTrusted: true });
/** Opens the requests list; Dora's row (the third: no activity, by id) and its Report button. */
const openList = async (view) => {
  await view.rendered(1);
  view.by('chat-requests').click();
  const opened = await view.requestStep(1);
  const doraRow = view.by('request-rows').children[2];
  return { opened, doraRow, reportButton: doraRow.children[3] };
};

test('MSGR-15.8 AC1 production UI: a direct request offers Report beside Accept (a group request neither); the confirm shows the iOS disclosure and focuses Cancel', async () => {
  const f = await reportFixture();
  try {
    const view = await reportUi(f), { opened, reportButton } = await openList(view);
    assert.deepEqual(opened.requests.map((r) => [r.name, r.accept, r.report]), [['Unknown', 'Accept Unknown', 'Report Unknown'], ['Hiking crew', null, null],
      ['Dora Quinn', 'Accept Dora Quinn', 'Report Dora Quinn']]);
    assert.equal(reportButton.textContent, report.copy.reportTitle, 'the iOS button title');
    assert.equal(reportButton.getAttribute('aria-haspopup'), 'dialog');
    const box = view.by('report-confirm');
    assert.equal(box.hidden, true);
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'the confirm opened');
    assert.equal(box.hidden, false);
    assert.equal(view.by('report-name').textContent, 'Dora Quinn', 'the dialog names the sender (textContent)');
    assert.equal(view.by('report-copy').textContent, report.copy.confirmCopy, 'the disclosed payload: blocked, removed here, report stays on this device');
    assert.equal(view.by('report-ok').textContent, report.copy.reportTitle);
    assert.equal(view.focused(), view.by('report-cancel'), 'focus on Cancel');
    view.key(view.by('report-cancel'), 'Tab');
    assert.equal(view.focused(), view.by('report-ok'), 'Tab stays inside');
    view.key(view.by('report-ok'), 'Tab');
    assert.equal(view.focused(), view.by('report-cancel'));
    assert.deepEqual(reports(view), [], 'opening the confirm sends nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-15.8 AC1 production UI: Cancel, Escape and script-made clicks send nothing (no chats.report, no request at the edge, no write)', async () => {
  const f = await reportFixture();
  try {
    const view = await reportUi(f), { reportButton } = await openList(view), box = view.by('report-confirm');
    await f.settled('fixture');
    const net = f.h.requests.length, puts = f.h.puts.length;
    reportButton.click();
    await view.idle();
    assert.equal(box.hidden, true, 'an untrusted Report click opens nothing');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'opened');
    view.by('report-cancel').click();
    await view.until(() => box.dataset.answer === 'cancelled', 'cancelled');
    assert.deepEqual([box.hidden, view.focused()], [true, reportButton], 'closed; focus back on that Report');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'reopened');
    box.dataset.answer = '';
    view.key(view.by('report-cancel'), 'Escape');
    await view.until(() => box.dataset.answer === 'cancelled', 'escaped');
    assert.deepEqual([box.hidden, view.focused()], [true, reportButton]);
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'reopened again');
    view.by('report-ok').click();
    await view.idle();
    assert.equal(box.hidden, false, 'a script-made click on Report reports nothing (the dialog stays)');
    view.key(view.by('report-ok'), 'Escape');
    await view.idle(); await f.settled('nothing sent');
    assert.deepEqual(reports(view), [], 'no chats.report was ever invoked');
    assert.deepEqual([f.h.requests.length - net, f.h.puts.length - puts], [0, 0], 'nothing at the network edge, nothing written');
    assert.equal(f.reports(), undefined, 'no report record');
    assert.deepEqual([...new Set(view.calls.map((c) => c.channel))].sort(), ['chats.list', 'chats.request', 'chats.requests', 'chats.status'], 'only the read-only loads');
  } finally { await f.cleanup(); }
});

test('MSGR-15.8 AC1/AC2 production UI: a trusted Report sends ONE chats.report, says the iOS reportedText, drops the request; the phone gets one blockSync', async () => {
  const f = await reportFixture();
  try {
    const view = await reportUi(f), { reportButton } = await openList(view), box = view.by('report-confirm');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'opened');
    trusted(view.by('report-ok'));
    trusted(view.by('report-ok'));
    const reported = await view.requestStep(2);
    assert.equal(reported.state, 'reported');
    assert.equal(reported.note, report.copy.reportedText, 'the iOS disclosure after Report');
    assert.deepEqual(reported.requests.map((r) => r.name), ['Unknown', 'Hiking crew'], 'it left the list');
    await view.until(() => box.dataset.answer === 'done', 'answered');
    assert.equal(box.hidden, true);
    assert.equal(view.focused(), view.by('request-rows').children[0].children[2], 'the keyboard stays in the list');
    assert.deepEqual(reports(view).map((c) => JSON.parse(c.payload)), [{ ref: refs.dora }],
      'exactly once (the second click hit a closed dialog), by the ref the dialog was opened on');
    await f.settled();
    assert.deepEqual(await f.phoneGets(), [blockDoc(f.h.clock.now, dora)]);
    view.tick();
    const repainted = await view.rendered(2);
    assert.equal(repainted.requests, '2 message requests');
    assert.equal(repainted.rows.some((r) => r.title === 'Dora Quinn'), false, 'never a chat row');
  } finally { await f.cleanup(); }
});

test('MSGR-15.8 production UI: a Report that could not complete says the iOS failure line and keeps the request', async () => {
  const f = await reportFixture();
  try {
    const view = await reportUi(f, (channel) => (channel === 'chats.report' ? Promise.reject(new Error('capability refused')) : null));
    const { reportButton } = await openList(view), box = view.by('report-confirm');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'opened');
    trusted(view.by('report-ok'));
    const failed = await view.requestStep(2);
    assert.deepEqual([failed.state, failed.note], ['failed', report.copy.requestActionFailedText]);
    assert.ok(failed.requests.some((r) => r.name === 'Dora Quinn'), 'still listed, so the user can retry');
    await f.settled('failed');
    assert.deepEqual(await f.phoneGets(), [], 'nothing sent');
  } finally { await f.cleanup(); }
});

// MSGR-11.111-DESKTOP: the failed Report's focus. The confirm hides before the invoke, so its focused Report button must hand the
// keyboard back: to the opening row's Report (node identity, measured), or, when that row is gone, into the list (refocus()).
const failing = (channel) => (channel === 'chats.report' ? Promise.reject(new Error('capability refused')) : null);
/** Node identity, failing with a short name: an assertion diff of two fake DOM nodes would inspect the whole cyclic tree. */
const focusedIs = (view, node, message) => {
  const at = view.focused(), name = (n) => (n ? `${n.tagName}#${n.id ?? ''}.${n.className}` : 'nothing');
  assert.ok(at === node, `${message} (focused: ${name(at)}; expected: ${name(node)})`);
};
test('MSGR-11.111 production UI: a Report that could not complete returns focus to the opening row\'s Report button', async () => {
  const f = await reportFixture();
  try {
    const view = await reportUi(f, failing), { reportButton } = await openList(view), box = view.by('report-confirm');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'opened');
    trusted(view.by('report-ok'));
    await view.until(() => box.dataset.answer === 'failed', 'the failure answered');
    assert.deepEqual([box.hidden, view.by('requests').dataset.state], [true, 'failed']);
    assert.ok(view.by('request-rows').contains(reportButton), 'canary: the opening row is still listed');
    focusedIs(view, reportButton, 'focus back on that Report, never left in the hidden dialog');
  } finally { await f.cleanup(); }
});

test('MSGR-11.111 production UI: a failed Report whose row was rebuilt meanwhile keeps the keyboard in the list', async () => {
  const f = await reportFixture();
  try {
    let view = null;
    // The row leaves while chats.report is in flight (as a concurrent list reload would rebuild it), then the call fails.
    const intercept = (channel) => {
      if (channel !== 'chats.report') return null;
      const list = view.by('request-rows');
      list.replaceChildren(...list.children.filter((n) => n.dataset.ref !== refs.dora));
      return failing(channel);
    };
    view = await reportUi(f, intercept);
    const { reportButton } = await openList(view), box = view.by('report-confirm');
    trusted(reportButton);
    await view.until(() => box.dataset.state === 'open', 'opened');
    trusted(view.by('report-ok'));
    await view.until(() => box.dataset.answer === 'failed', 'the failure answered');
    assert.equal(view.by('request-rows').contains(reportButton), false, 'canary: the opening row is gone');
    focusedIs(view, view.by('request-rows').children[0].children[2], 'the first remaining request\'s Accept');
  } finally { await f.cleanup(); }
});

test('MSGR-15.8 the markup: the Report confirm is the folder confirm vocabulary, named-gap documented, Cancel first', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<div id="report-confirm" class="folder-confirm" role="alertdialog" aria-modal="true" aria-labelledby="report-title" aria-describedby="report-copy" hidden><div class="folder-confirm-panel">\n<h2 id="report-title" class="folder-confirm-title">Report <span id="report-name"><\/span>\?<\/h2>/);
  assert.match(html, /<div class="unlink-actions"><button id="report-cancel" class="devices-button" type="button">Cancel<\/button><button id="report-ok" class="devices-button unlink-confirm" type="button">Report<\/button><\/div>/);
  assert.match(html, /MSGR-15\.8-DESKTOP: Report on a direct message request[^>]*Named gap: the design of record has no report or confirm artboard/);
  const css = await read('src/renderer/workspace.css');
  // MSGR-11.135-DESKTOP: the same rules may list further row buttons (the MSGR-15.7 .request-block; block-ui.test.mjs pins it).
  assert.match(css, /\.request-accept, \.request-report(?:, \.[a-z-]+)* \{ flex-shrink: 0; \}/);
  assert.match(css, /\.request-report:focus-visible(?:, \.[a-z-]+:focus-visible)* \{ outline:/);
});
