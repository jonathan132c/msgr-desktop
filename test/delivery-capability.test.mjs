// MSGR-12.12-DESKTOP AC1 "pending messages stay visible": the production registry entry, delivery boundary and
// dispatcher, and the production renderer script (src/renderer/delivery.js) over the REAL delivery session and mailbox
// (fixtures/delivery/harness.mjs). The UI assertions measure what the region SHOWS (status text, row count, row text)
// before the reconnect, while the flush is in flight, and after it, not merely that elements exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as deliveryBoundaryModule from '../dist/main/delivery-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { batch, deliveryHarness, recipient } from './fixtures/delivery/harness.mjs';
import { loadDeliveryUi, noPrompt } from './fixtures/delivery/delivery-ui.mjs';

const { deliveryBoundary } = deliveryBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, ...args) => dispatchCapability(handlers,
  { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
const offlineCopy = 'Offline. Messages you send wait on this computer and go out when it reconnects.';
const onlineCopy = 'Connected. Messages arrive while this app is running.';
const incompatibleCopy = 'This version of the app can no longer send or receive messages. Update it to continue.';
const staleCopy = 'Delivery status is unavailable right now. The queued messages below may be out of date.';
const checking = { state: 'checking', reason: '', offeredVersion: '', notes: '' };

test('the registry gains exactly delivery.status: no input; a state and two counts; no message, recipient, guid or key', () => {
  // Followed by MSGR-12.7-DESKTOP's read-only sync pair and MSGR-11.126-DESKTOP's sync.conversations (test/sync-capability.test.mjs
  // pins them), then MSGR-13.2-DESKTOP's chats.* channels (test/chats-capability.test.mjs pins them).
  const channels = Object.keys(capabilities), at = channels.indexOf('delivery.status');
  assert.deepEqual(channels.slice(at, at + 4), ['delivery.status', 'sync.status', 'sync.conversation', 'sync.conversations']);
  assert.deepEqual(channels.slice(at + 4), ['chats.status', 'chats.list', 'chats.contact', 'chats.start', 'search.run', 'search.result', 'messages.open', 'messages.list',
    'chats.layout', 'chats.setLayout',
    'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove', 'chats.folderUndo',
    'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
    'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image', 'attachments.animation',
    'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl', 'messages.read',
    'typing.set', 'typing.status', 'messages.edit', 'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete',
    'chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband', 'preview.generate', 'preview.cancel', 'preview.card', 'messages.react', 'messages.pin', 'messages.pins', 'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report', 'messages.delete', 'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink', 'chats.blockStatus', 'chats.block', 'chats.unblock', 'about.status', 'about.openLink', 'backups.status', 'appearance.status', 'appearance.set', 'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status',
    'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
    'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
    'stories.status', 'stories.list', 'stories.setEnabled', 'stories.post', 'stories.postMedia', 'stories.ownMedia', 'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience', 'privacy.status', 'privacy.set', 'notify.next', 'profiles.view',
    'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
    'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
    'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband', 'groups.addCandidates', 'groups.addMembers',
    'call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer',
    'calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.deepEqual(capabilities['delivery.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', pending: 'number', parked: 'number' } });
  assert.deepEqual(Object.keys(deliveryBoundaryModule), ['deliveryBoundary']);
  const handlers = deliveryBoundary(() => ({ status: () => ({ state: 'offline', pending: 0, parked: 0 }) }));
  assert.deepEqual(Object.keys(handlers), ['delivery.status']); assert.equal(Object.isFrozen(handlers), true);
});
test('delivery.status through the production dispatcher: read-only, refuses any payload or foreign sender, sends nothing', async () => {
  const h = await deliveryHarness();
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    const handlers = deliveryBoundary(() => h.session);
    assert.deepEqual(await call(handlers, 'delivery.status'), { schemaVersion: 1, state: 'offline', pending: 1, parked: 0 });
    for (const payload of [null, [], { flush: true }, { id: 'q1' }, 'x', undefined]) {
      await assert.rejects(call(handlers, 'delivery.status', payload), /^Error: capability refused$/);
    }
    await assert.rejects(call(handlers, 'delivery.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
    assert.equal(h.requests.items.length, 0, 'a status read sends nothing'); assert.equal(h.mailbox.counts().pending, 1);
  } finally { await h.cleanup(); }
});
test('AC1 pending stays visible: N Pending rows offline, the same N while the reconnect flush is in flight, 0 rows once flushed', async () => {
  let releaseFlush; const held = new Promise((r) => { releaseFlush = r; });
  const h = await deliveryHarness({ answer: async () => { await held; return { status: 200, body: {} }; } });
  try {
    for (const n of [1, 2, 3]) await h.session.enqueue({ id: `q${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    const handlers = deliveryBoundary(() => h.session);
    // structuredClone: IPC hands the main process a fresh plain object, not the renderer realm's.
    const ui = await loadDeliveryUi((channel, payload) => call(handlers, channel, structuredClone(payload)));
    const offline = await ui.rendered(1);
    assert.deepEqual(offline, { state: 'offline', hidden: false, text: offlineCopy, rows: ['Pending', 'Pending', 'Pending'], prompt: noPrompt });
    await ui.scheduled(1); assert.equal(ui.timers[0].ms, 1000, 'sends queued: polled every second');
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    ui.tick();
    const during = await ui.rendered(2);
    assert.deepEqual(during, { state: 'online', hidden: false, text: onlineCopy, rows: ['Pending', 'Pending', 'Pending'], prompt: noPrompt },
      'reconnected, flush in flight: still visible as Pending');
    releaseFlush();
    await h.requests.next(2, 'all three flushed'); await h.session.settled();
    await ui.scheduled(2); ui.tick();
    const after = await ui.rendered(3);
    assert.deepEqual(after, { state: 'online', hidden: false, text: onlineCopy, rows: [], prompt: noPrompt }, 'flushed: the rows are gone');
    assert.deepEqual([offline.rows.length, during.rows.length, after.rows.length], [3, 3, 0], 'a measured content change');
    await ui.scheduled(3); assert.equal(ui.timers[0].ms, 5000, 'nothing queued: polled every five seconds');
    assert.deepEqual([...new Set(ui.calls.map((c) => c.channel))], ['delivery.status']);
  } finally { releaseFlush(); await h.cleanup(); }
});
test('the UI names parked sends Not sent, shows the incompatible copy, and hides itself while unlinked or unavailable', async () => {
  const answers = [{ state: 'online', pending: 1, parked: 2 }, { state: 'incompatible', pending: 2, parked: 0 }, { state: 'unlinked', pending: 0, parked: 0 }];
  let n = 0;
  const ui = await loadDeliveryUi(async (channel) => (channel === 'update.status' ? { schemaVersion: 1, ...checking }
    : { schemaVersion: 1, ...answers[n++] }));
  assert.deepEqual((await ui.rendered(1)).rows, ['Pending', 'Not sent', 'Not sent']);
  await ui.scheduled(1); ui.tick();
  assert.deepEqual(await ui.rendered(2), { state: 'incompatible', hidden: false,
    text: incompatibleCopy, rows: ['Waiting for update', 'Waiting for update'], prompt: { ...noPrompt, hidden: false, text: 'Checking for an update.' } });
  await ui.scheduled(2); ui.tick();
  assert.deepEqual(await ui.rendered(3), { state: 'unlinked', hidden: true, text: '', rows: [], prompt: noPrompt });
  const down = await loadDeliveryUi(async () => { throw new Error('ipc down'); });
  assert.deepEqual(await down.rendered(1), { state: 'unavailable', hidden: true, text: '', rows: [], prompt: noPrompt });
});
test('AC1 pending stays visible after a transient status failure: polling continues at the slow interval and the rows come back (RED against a poll that stops for good)', async () => {
  const answers = [{ state: 'offline', pending: 2, parked: 0 }, null, { state: 'offline', pending: 2, parked: 0 }];
  const ui = await loadDeliveryUi(async (_c, _p, n) => { if (answers[n - 1] === null) throw new Error('ipc hiccup'); return { schemaVersion: 1, ...answers[n - 1] }; });
  assert.deepEqual((await ui.rendered(1)).rows, ['Pending', 'Pending']);
  await ui.scheduled(1); ui.tick();
  // MSGR-11.66-DESKTOP: the failed answer keeps the last-known rows (it hid them before); test N4 below pins the copy.
  assert.deepEqual(await ui.rendered(2), { state: 'stale', hidden: false, text: staleCopy, rows: ['Pending', 'Pending'], prompt: noPrompt });
  await ui.scheduled(2); assert.equal(ui.timers[0].ms, 5000, 'a failed answer re-arms the poll at the slow interval');
  ui.tick();
  assert.deepEqual(await ui.rendered(3), { state: 'offline', hidden: false, text: offlineCopy, rows: ['Pending', 'Pending'], prompt: noPrompt }, 'the queued sends are shown again');
});
test('the markup holds the delivery region in the BUILT entrypoint, and the script adds no global, network or HTML sink', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="\.\/delivery\.js" defer><\/script>/);
  assert.match(html, /<section id="delivery" class="devices" aria-labelledby="delivery-title" hidden>/);
  assert.match(html, /<p id="delivery-status" role="status" aria-live="polite"><\/p>/);
  assert.match(html, /<ul id="delivery-pending" class="devices-list" aria-label="Queued messages"><\/ul>/);
  assert.match(html, /connect-src 'none'/);
  const ui = await readFile(new URL('../src/renderer/delivery.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/);
  // MSGR-16.13-DESKTOP: the prompt reuses the reviewed MSGR-16.17 update channels; no new capability, no link to updateUrl.
  assert.deepEqual([...ui.matchAll(/invoke\('([^']+)', (\{\})\)/g)].map((m) => [m[1], m[2]]),
    [['delivery.status', '{}'], ['update.status', '{}'], ['update.install', '{}']]);
  assert.doesNotMatch(ui, /updateUrl|href|open\(|location/, 'the server\'s unauthenticated update destination is never used');
  assert.match(html, /<div id="delivery-update" role="alert" hidden><p id="delivery-update-text"><\/p><p id="delivery-update-version"><\/p><p id="delivery-update-notes"><\/p>/);
  assert.match(html, /<button id="delivery-update-install" class="devices-button" type="button" hidden>Install update<\/button><\/div><\/section>/);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});

// MSGR-16.13-DESKTOP AC1: the actionable update prompt. Measured content before/after the incompatibility, over stubbed
// answers shaped exactly as the production dispatcher returns them (the end-to-end path is test/delivery-update.test.mjs).
const ready = { state: 'ready', reason: '', offeredVersion: '1.1.0', notes: 'Version 1.1.0\nFaster linking and fixed notification badges.' };
const scripted = (deliveryAnswers, updateAnswers) => {
  let d = 0, u = 0; const installs = [];
  return { installs, answer: async (channel) => {
    if (channel === 'update.install') { installs.push(channel); return { schemaVersion: 1, state: 'installing' }; }
    if (channel === 'update.status') return { schemaVersion: 1, ...updateAnswers[Math.min(u++, updateAnswers.length - 1)] };
    return { schemaVersion: 1, ...deliveryAnswers[Math.min(d++, deliveryAnswers.length - 1)] };
  } };
};
test('MSGR-16.13 AC1 prompt: incompatibility shows the verified offered version, its signed notes and Install; Install hands off to update.install (measured before/after)', async () => {
  const s = scripted([{ state: 'online', pending: 1, parked: 0 }, { state: 'incompatible', pending: 1, parked: 0 }],
    [ready, { ...ready, state: 'installing' }]);
  const ui = await loadDeliveryUi(s.answer);
  const before = await ui.rendered(1);
  assert.deepEqual(before.prompt, noPrompt, 'compatible: no prompt');
  await ui.scheduled(1); ui.tick();
  const after = await ui.rendered(2);
  assert.deepEqual(after, { state: 'incompatible', hidden: false, text: incompatibleCopy, rows: ['Waiting for update'],
    prompt: { hidden: false, text: 'An update is ready. Install it to continue messaging.', version: 'Version 1.1.0', notes: ready.notes, installHidden: false } });
  assert.deepEqual([before.prompt.hidden, after.prompt.hidden, before.prompt.version, after.prompt.version], [true, false, '', 'Version 1.1.0'], 'a measured change');
  assert.deepEqual(ui.calls.map((c) => c.channel), ['delivery.status', 'delivery.status', 'update.status'], 'update.status is read only once incompatible');
  ui.click('delivery-update-install');
  assert.equal(ui.nodes['delivery-update-install'].disabled, true, 'no double install while the hand-off runs');
  const installing = await ui.rendered(3);
  assert.deepEqual(s.installs, ['update.install'], 'Install invoked update.install exactly once');
  assert.deepEqual(installing.prompt, { hidden: false, text: 'The installer has been opened. Messaging resumes after the update.', version: 'Version 1.1.0', notes: ready.notes, installHidden: true });
  // JSON: the payloads are renderer-realm objects (vm context), so compare their serialized form.
  assert.deepEqual(ui.calls.map((c) => JSON.stringify(c.payload)), ui.calls.map(() => '{}'), 'every request carries an empty payload');
});
test('MSGR-16.13 AC1 prompt boundaries: honest copy when the updater is unconfigured, checking, failed or unavailable; no version or notes without a verified offer', async () => {
  const cases = [
    [{ state: 'unconfigured', reason: '', offeredVersion: '', notes: '' }, 'Automatic updates are not configured for this build. Install the latest version of Messenger Desktop to continue messaging.'],
    [checking, 'Checking for an update.'],
    [{ state: 'downloading', reason: '', offeredVersion: '', notes: '' }, 'Downloading the update.'],
    [{ state: 'current', reason: '', offeredVersion: '', notes: '' }, 'No newer version has been released yet. Messaging stays paused until one is.'],
    [{ state: 'failed', reason: 'verification', offeredVersion: '', notes: '' }, 'The update did not complete. The current version is unchanged. The update failed signature verification.'],
    [{ state: 'failed', reason: 'download', offeredVersion: '', notes: '' }, 'The update did not complete. The current version is unchanged. The download failed.'],
    // Defense in depth: an offer outside ready/installing is never shown, whatever the answer carries.
    [{ state: 'checking', reason: '', offeredVersion: '9.9.9', notes: 'unverified notes' }, 'Checking for an update.'],
  ];
  for (const [answer, text] of cases) {
    const ui = await loadDeliveryUi(scripted([{ state: 'incompatible', pending: 0, parked: 0 }], [answer]).answer);
    assert.deepEqual((await ui.rendered(1)).prompt, { hidden: false, text, version: '', notes: '', installHidden: true }, answer.state);
  }
  const down = await loadDeliveryUi(async (channel) => { if (channel === 'update.status') throw new Error('ipc down'); return { schemaVersion: 1, state: 'incompatible', pending: 0, parked: 0 }; });
  assert.deepEqual((await down.rendered(1)).prompt, { hidden: false, text: 'Update status is unavailable.', version: '', notes: '', installHidden: true });
  const busy = await loadDeliveryUi(scripted([{ state: 'incompatible', pending: 0, parked: 0 }], [checking]).answer);
  await busy.rendered(1); await busy.scheduled(1);
  assert.equal(busy.timers[0].ms, 1000, 'a running update check is polled every second');
  const idle = await loadDeliveryUi(scripted([{ state: 'incompatible', pending: 0, parked: 0 }], [{ state: 'unconfigured', reason: '', offeredVersion: '', notes: '' }]).answer);
  await idle.rendered(1); await idle.scheduled(1);
  assert.equal(idle.timers[0].ms, 5000, 'otherwise every five seconds');
});

// MSGR-11.66-DESKTOP: the queued-send review nits, each through the verbatim delivery.js over answers shaped as the
// production dispatcher returns them (the real session/mailbox path is the AC1 test above). Named N1..N4; the pre-fix
// red run is retained as fixtures/delivery/retained/msgr-11-66-prefix-red.log (fixtures/delivery/prefix-red-msgr-11-66.mjs).
test('MSGR-11.66 N1 incompatible: queued rows say Waiting for update, not Pending, also when only the state flips (counts unchanged)', async () => {
  const ui = await loadDeliveryUi(scripted([{ state: 'online', pending: 2, parked: 1 }, { state: 'incompatible', pending: 2, parked: 1 },
    { state: 'online', pending: 2, parked: 1 }], [checking]).answer);
  assert.deepEqual((await ui.rendered(1)).rows, ['Pending', 'Pending', 'Not sent'], 'control: online rows keep Pending');
  await ui.scheduled(1); ui.tick();
  const incompatible = await ui.rendered(2);
  assert.equal(incompatible.text, incompatibleCopy);
  assert.deepEqual(incompatible.rows, ['Waiting for update', 'Waiting for update', 'Not sent'], 'the rows agree with the status line');
  await ui.scheduled(2); ui.tick();
  assert.deepEqual((await ui.rendered(3)).rows, ['Pending', 'Pending', 'Not sent'], 'compatible again: Pending again');
});
test('MSGR-11.66 N2 more than 500 queued: at most 500 rows per kind plus one row stating the exact totals delivery.status answered', async () => {
  const ui = await loadDeliveryUi(scripted([{ state: 'offline', pending: 600, parked: 50 }, { state: 'offline', pending: 700, parked: 50 },
    { state: 'offline', pending: 500, parked: 0 }, { state: 'offline', pending: 3, parked: 0 }], [checking]).answer);
  const first = (await ui.rendered(1)).rows;
  assert.equal(first.length, 551);
  assert.deepEqual([first.filter((r) => r === 'Pending').length, first.filter((r) => r === 'Not sent').length], [500, 50]);
  assert.equal(first.at(-1), 'Showing 550 of 650 queued messages: 600 pending, 50 not sent.');
  await ui.scheduled(1); ui.tick();
  assert.equal((await ui.rendered(2)).rows.at(-1), 'Showing 550 of 750 queued messages: 700 pending, 50 not sent.', 'a total change above the cap re-renders');
  await ui.scheduled(2); ui.tick();
  const atCap = (await ui.rendered(3)).rows;
  assert.deepEqual([atCap.length, atCap.some((r) => r.startsWith('Showing'))], [500, false], 'exactly 500: complete, no summary');
  await ui.scheduled(3); ui.tick();
  assert.deepEqual((await ui.rendered(4)).rows, ['Pending', 'Pending', 'Pending'], 'a short queue: no summary');
});
test('MSGR-11.66 N3 queued-send cards are separated by a token gap scoped to #delivery-pending; the shared device-list rules are unchanged', async () => {
  // A structural pin on the shipped CSS: the vm DOM has no layout engine, so rendered geometry is not measured here.
  const css = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  const rule = css.match(/^#delivery-pending \{([^}]*)\}$/m);
  assert.ok(rule, 'a rule scoped to #delivery-pending');
  const gap = rule[1].match(/\bgap: var\((--[a-z0-9-]+)\)/);
  assert.ok(gap && /display: (flex|grid)/.test(rule[1]), 'a gap between the stacked cards');
  assert.match(tokens, new RegExp(`${gap[1]}: [1-9]\\d*px;`), 'the gap is a non-zero tokens.css value');
  // The generic rules every other .devices-list (Linked devices) uses stay byte-identical, and none is added.
  for (const line of ['.devices-list { margin: 0; padding: 0; list-style: none; }',
    '.devices-item { display: flex; gap: var(--space-3); align-items: center; padding: var(--link-step-gap) var(--space-4);',
    '  border: 1px solid var(--color-line); border-radius: var(--radius-3); color: var(--color-text); }',
    '.devices-item[hidden] { display: none; }']) assert.ok(css.split('\n').includes(line), line);
  assert.deepEqual(css.match(/^[^\n{]*\.devices-(list|item)[^\n{]*\{/gm), ['.devices-list {', '.devices-item {', '.devices-item[hidden] {']);
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<ul id="delivery-pending" class="devices-list" aria-label="Queued messages"><\/ul>/);
});
test('MSGR-11.66 N4 one rejected poll after loaded rows keeps them visible as stale; the next successful poll (the timer expiry) restores normal copy', async () => {
  const answers = [{ state: 'online', pending: 2, parked: 1 }, null, null, { state: 'online', pending: 2, parked: 1 }];
  const ui = await loadDeliveryUi(async (_c, _p, n) => { if (answers[n - 1] === null) throw new Error('ipc hiccup'); return { schemaVersion: 1, ...answers[n - 1] }; });
  const loaded = await ui.rendered(1);
  const shown = ui.nodes['delivery-pending'].children;
  await ui.scheduled(1); ui.tick();
  assert.deepEqual(await ui.rendered(2), { ...loaded, state: 'stale', text: staleCopy }, 'still shown, the same rows, the status said stale');
  assert.equal(ui.nodes['delivery-pending'].children, shown, 'the rows were not cleared or rebuilt');
  await ui.scheduled(2); assert.equal(ui.timers[0].ms, 5000, 'the failed answer re-arms one poll');
  ui.tick();
  assert.deepEqual(await ui.rendered(3), { ...loaded, state: 'stale', text: staleCopy }, 'a second failure stays stale, still shown');
  await ui.scheduled(3); ui.tick();
  assert.deepEqual(await ui.rendered(4), { state: 'online', hidden: false, text: onlineCopy, rows: ['Pending', 'Pending', 'Not sent'], prompt: noPrompt }, 'recovered normally');
  assert.equal(ui.nodes['delivery-pending'].children, shown, 'unchanged counts: no rebuild, nothing re-announced');
  // Control: a failure after a HIDDEN answer (unlinked) keeps the region hidden.
  const hidden = await loadDeliveryUi(async (_c, _p, n) => { if (n > 1) throw new Error('ipc hiccup'); return { schemaVersion: 1, state: 'unlinked', pending: 0, parked: 0 }; });
  await hidden.rendered(1); await hidden.scheduled(1); hidden.tick();
  assert.deepEqual(await hidden.rendered(2), { state: 'unavailable', hidden: true, text: '', rows: [], prompt: noPrompt });
});
