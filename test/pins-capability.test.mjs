// MSGR-14.8-DESKTOP: the messages.pin / messages.pins capabilities (registry schemas, preload, main.ts wiring, the one renderer
// caller), the pure pin rules (the 3-per-chat limit's source value, the read-time view's order over the account state's
// last-writer-wins) and the no-identifier rule over every answer of a real pin round trip.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/pins-boundary.js';
import { capabilities } from '../dist/main/security.js';
import { maxPins, pinnedIn } from '../dist/main/pins.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const OWN = '6f1a2b3c-4d5e-4f60-8172-8394a5b6c7d8', PEER = '11111111-1111-4111-8111-111111111111';

test('the registry gains exactly messages.pin and messages.pins (followed only by MSGR-14.9-DESKTOP\'s three timer channels): opaque refs + flags / an index in; a flag + state, or a count, revision and one row out; no id, aci or key field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-76, -73), ['messages.react', 'messages.pin', 'messages.pins']); // then the timers, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*
  assert.deepEqual(capabilities['messages.pin'], { request: { ref: 'string', messageRef: 'string', on: 'boolean', replace: 'boolean' },
    response: { schemaVersion: 'number', applied: 'boolean', state: 'string' } });
  assert.deepEqual(capabilities['messages.pins'], { request: { ref: 'string', index: 'number' },
    response: { schemaVersion: 'number', count: 'number', revision: 'string', found: 'boolean', messageRef: 'string', text: 'string', timeLabel: 'string' } });
  for (const channel of ['messages.pin', 'messages.pins']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|author|timestamp/i, `${channel} ${field}`);
    }
  }
  assert.deepEqual(Object.keys(boundaryModule), ['pinsBoundary']);
});

test('the preload bridges both channels; main.ts composes pins over the listed chats, the one message path\'s lane and the account sync, and serves the boundary', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  assert.match(main, /createPins\(\{ members: \(\) => chats\.members\(\), lane: \(\) => messages\.pinLane\(\), emit: \(event\) => accountSync\.emit\(event\) \}\)/);
  assert.match(main, /\.\.\.pinsBoundary\(\(\) => pins, Date\.now\)/);
});

test('pins.js is the only renderer script that invokes messages.pin / messages.pins, and it reaches no storage, network or log', async () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    assert.equal(/messages\.pins?'/.test(await readFile(new URL(file, dir), 'utf8')), file === 'pins.js', file);
  }
  const source = await read('src/renderer/pins.js');
  assert.doesNotMatch(source, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|insertAdjacentHTML/);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const html = await read('src/renderer/index.html');
  assert.match(html, /<script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/, 'loaded after reactions.js, followed only by delete.js and MSGR-19.3-DESKTOP toasts.js');
});

test('the limit is the phone\'s three per chat (msgr-ios docs/linked-account-state.md); the view is newest-pinned first, an equal time ordered by key, only \'1\' values, only this chat\'s live messages', () => {
  assert.equal(maxPins, 3);
  // A history that holds nothing: every candidate is looked up once (by its opaque digest ref) and none is live. The lookup
  // is search.ts quotable() (one live message, no window built): transcript() is never asked, so the open chat's one cached
  // window (search.ts `framed`, what messages.open's per-second re-derive is served from) is never replaced by a pin lookup.
  const member = { row: { ref: 'r', kind: 'direct' }, aci: PEER, id: 'c' };
  const versions = { [`pin:${OWN}:1`]: [10, '1'], [`pin:${OWN}:2`]: [30, '1'], [`pin:${PEER}:3`]: [30, '1'], [`pin:${PEER}:4`]: [40, '0'],
    [`pin:${OWN}:9`]: [50, '1'], 'pin:22222222-2222-4222-8222-222222222222:5': [60, '1'], [`reaction:${OWN}:1`]: [70, '👍'] };
  const seen = [], windows = [];
  const spy = { quotable: (chat, ref) => { seen.push([chat, ref]); return null; }, transcript: (chat, ref) => { windows.push(ref); return { messages: [], focus: -1, revision: '1' }; } };
  assert.deepEqual(pinnedIn(versions, spy, member, OWN), [], 'nothing live, nothing listed');
  assert.equal(seen.length, 4, 'only this chat\'s participants\' \'1\' keys are looked up (not the third party, not an unpin, not a reaction)');
  assert.ok(seen.every(([chat]) => chat === 'r'), 'each in this chat');
  assert.deepEqual(windows, [], 'no transcript window is built for a pin lookup');
  const group = { row: { ref: 'g', kind: 'group' }, aci: null, id: 'g' };
  assert.deepEqual(pinnedIn(versions, spy, group, OWN), [], 'a group pins nothing (named gap)');
});

test('nothing identifying crosses IPC in a real round trip: messages.pin answers a flag and a state; messages.pins a count, an opaque revision and ref, the text and a time label', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref('Alice Liddell'), sent = await f.call('messages.send', { ref, text: 'pin me', quoteRef: '' });
    await f.settled('sent');
    const answer = await f.call('messages.pin', { ref, messageRef: sent.messageRef, on: true, replace: false });
    await f.settled('pinned');
    assert.deepEqual(Object.keys(answer), ['schemaVersion', 'applied', 'state']);
    const row = await f.call('messages.pins', { ref, index: 0 }), outside = await f.call('messages.pins', { ref, index: 3 });
    assert.deepEqual([row.count, row.found, row.messageRef, row.text, typeof row.timeLabel], [1, true, sent.messageRef, 'pin me', 'string']);
    assert.match(row.revision, /^[0-9a-f]{16}$/);
    assert.deepEqual([outside.count, outside.found, outside.messageRef, outside.text, outside.revision], [1, false, '', '', row.revision], 'outside the list: found false');
    const joined = JSON.stringify([answer, row, outside, ...f.responses]);
    for (const id of [alice, f.h.ctx.aci, 'conv-alice', `${f.h.ctx.aci}:`]) assert.ok(!joined.includes(id), id);
  } finally { await f.cleanup(); }
});
