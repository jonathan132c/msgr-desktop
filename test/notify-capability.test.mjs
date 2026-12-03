// MSGR-19.6-DESKTOP: the notify.next capability's reviewed shape, its one renderer caller, its composition in main.ts, and the
// whole-call refusals of the production dispatcher. The behaviour behind it is test/reaction-notify.test.mjs and
// test/reaction-toast-ui.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/notify-boundary.js';
import { createReactionNotifier, maxPendingNotes } from '../dist/main/reaction-notify.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/index.html';

test('the registry gains exactly notify.next, newest last: nothing in; a flag, an opaque row ref, a title and a body out', () => {
  assert.equal(Object.keys(capabilities).at(-16), 'notify.next'); // then MSGR-15.18-DESKTOP profiles.view, MSGR-15.1-DESKTOP's three editor channels, MSGR-15.3-DESKTOP's four groups.* and MSGR-15.9-DESKTOP's call.*
  assert.deepEqual(capabilities['notify.next'], { request: {}, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string', body: 'string' } });
  for (const field of Object.keys(capabilities['notify.next'].response)) {
    assert.doesNotMatch(field, /aci|hash|number|uuid|guid|key|^id$|conversation|author|reactor|emoji|timestamp/i, field);
  }
  assert.deepEqual(Object.keys(boundaryModule), ['notifyBoundary']);
});

test('the preload bridges notify.next and main.ts serves it over the one notifier, whose OS sender is the main-process Notification', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.peer', 'call\.mediaTask', 'call\.mediaReport'\]\);/);
  assert.match(main, /\.\.\.notifyBoundary\(\(\) => reactionNotes\)/);
  assert.match(main, /reactionNotify: \(conversationId, aci, own, doc, outcome\) => reactionNotes\.reacted\(conversationId, aci, own, doc, outcome\)/);
  assert.match(main, /new Notification\(\{ title, body \}\)\.show\(\)/);
  assert.match(main, /closeStore: async \(\) => \{[\s\S]*?typing\.reset\(\); reactionNotes\.reset\(\);/, 'a wipe drops pending items');
  // The renderer's permission handlers stay deny-all: the notification is shown by the main process, never asked for by the page.
  // MSGR-15.9-DESKTOP: its one exception is the call's microphone (security.ts callMediaPermission refuses 'notifications').
  assert.match(main, /setPermissionRequestHandler\(\(_contents, permission, callback, details\) =>\n\s+callback\(callMediaPermission\(permission, details, entrypoint, call\.micWanted\(\)\) \|\| permissionDecision\(\)\)\)/);
});

test('refused WHOLE: an extended payload, a foreign sender frame or a malformed answer never crosses; with nothing pending found is false', async () => {
  const notes = createReactionNotifier({ members: () => [], history: () => null, attachmentKind: () => null, focused: () => true, notify: () => assert.fail('no OS notification') });
  const handlers = boundaryModule.notifyBoundary(() => notes);
  const call = (payload, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel: 'notify.next', payload });
  assert.deepEqual(await call({}), { schemaVersion: 1, found: false, ref: '', title: '', body: '' });
  await assert.rejects(call({ all: true }), /capability refused/);
  await assert.rejects(call({}, 'https://example.test/'), /capability refused/);
  const broken = { 'notify.next': () => ({ schemaVersion: 1, found: true, ref: 'r', title: 't', body: 'b', aci: 'x' }) };
  await assert.rejects(dispatchCapability(broken, { senderUrl: entry, entrypoint: entry, channel: 'notify.next', payload: {} }), /capability refused/);
  assert.equal(maxPendingNotes, 8);
});

test('toasts.js is the only renderer script that invokes notify.next, and it reaches no storage, network or log', async () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    assert.equal(/notify\.next/.test(await readFile(new URL(file, dir), 'utf8')), file === 'toasts.js', file);
  }
  assert.doesNotMatch(await read('src/renderer/toasts.js'), /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|insertAdjacentHTML|Notification/);
});
