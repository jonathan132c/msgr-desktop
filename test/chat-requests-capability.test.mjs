// MSGR-13.6-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over
// chat-requests-boundary.ts, chat-requests.ts and chats.ts on state written only by production writers
// (fixtures/requests/state.mjs): the registry entries and their exact flat schemas, the preload / main.ts wiring, malformed
// and foreign-sender refusals before the boundary runs, and the rule that no aci, conversation id or own identity ever
// crosses (byte scan over every answer, and over everything the relay saw).
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { cara, dora, groupId, refs, requestsFixture } from './fixtures/requests/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const requestChannels = Object.freeze(['chats.requests', 'chats.request', 'chats.accept']);

test('the registry gains exactly chats.requests, chats.request and chats.accept: typed, flat, no id, aci, hash, number or key field', async () => {
  // MSGR-14.1-DESKTOP's three composer channels follow them, then MSGR-14.10-DESKTOP's six attachments, MSGR-14.20-DESKTOP's
  // attachments.thumbnail, MSGR-14.11-DESKTOP's attachments.image, MSGR-14.12-DESKTOP's attachments.animation, MSGR-15.2-DESKTOP's
  // three safety.* channels, MSGR-14.15-DESKTOP's messages.openUrl, MSGR-14.2-DESKTOP's messages.read, the MSGR-14.3-DESKTOP typing
  // pair and MSGR-14.6-DESKTOP's messages.edit.
  assert.deepEqual(Object.keys(capabilities).slice(-112, -109), requestChannels); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* after them
  assert.deepEqual(Object.fromEntries(requestChannels.map((c) => [c, capabilities[c]])), {
    'chats.requests': { request: {}, response: { schemaVersion: 'number', linked: 'boolean', count: 'number', revision: 'number' } },
    'chats.request': { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string', kind: 'string', acceptable: 'boolean' } },
    'chats.accept': { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } } });
  for (const channel of requestChannels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|receipt|typing/i, `${channel}.${field}`);
    }
  }
  // (MSGR-13.5-DESKTOP's chats.folderUndo sits just before them, after the MSGR-13.4-DESKTOP folder channels.)
  assert.match(await read('src/preload/preload.cjs'), /'chats\.folderMove', 'chats\.folderUndo',\n {2}'chats\.requests', 'chats\.request', 'chats\.accept', 'messages\.send', 'drafts\.get', 'drafts\.set',\n {2}'attachments\.begin', 'attachments\.append', 'attachments\.send', 'attachments\.pick', 'attachments\.pickVideo', 'attachments\.video', 'attachments\.save', 'attachments\.retry', 'attachments\.thumbnail', 'attachments\.image',\n {2}'attachments\.animation',\n {2}'safety\.status', 'safety\.verify', 'safety\.accept', 'messages\.openUrl', 'messages\.read', 'typing\.set', 'typing\.status', 'messages\.edit',\n {2}'onboarding\.status', 'onboarding\.username', 'onboarding\.claim', 'onboarding\.complete', 'chats\.pin', 'chats\.delete', 'chats\.disbandAllowed', 'chats\.disband',\n {2}'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  assert.match(await read('src/main/main.ts'), /\.\.\.chatRequestsBoundary\(\(\) => chatRequests\),/, 'main.ts serves the request table');
  assert.match(await read('src/main/main.ts'), /createChatRequests\(\{ store: \(\) => openStore, linked: [^\n]*pending: \(\) => chats\.pending\(\),\n {2}emit: \(event\) => accountSync\.emit\(event\)/,
    'composed over the chat list and the account sync emit, as the tests compose it');
});

test('malformed payloads and a foreign sender are refused before the boundary runs: nothing is written or sent', async () => {
  const f = await requestsFixture();
  try {
    await f.settled('fixture');
    const net = f.h.requests.length, puts = f.h.puts.length;
    const bad = [['chats.accept', {}], ['chats.accept', { ref: 1 }], ['chats.accept', { ref: refs.cara, aci: cara }], ['chats.accept', { ref: [refs.cara] }],
      ['chats.request', { index: '0' }], ['chats.request', {}], ['chats.requests', { all: true }], ['chats.requests', null]];
    for (const [channel, payload] of bad) await assert.rejects(f.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('chats.accept', { ref: refs.cara }, 'https://example.com/'), /capability refused/, 'foreign sender');
    await assert.rejects(f.call('chats.requests', {}, 'file:///app/dist/renderer/index.html?x=1'), /capability refused/, 'entrypoint with a query');
    await f.settled('refusals');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [net, puts]);
    assert.deepEqual(await f.call('chats.request', { index: 99 }), { schemaVersion: 1, found: false, ref: '', title: '', kind: '', acceptable: false });
    assert.equal((await f.list()).length, 3, 'still three requests');
  } finally { await f.cleanup(); }
});

test('no boundary answer and nothing the relay saw carries an aci, groupId, conversation id or this account\'s aci (byte scan)', async () => {
  const f = await requestsFixture();
  try {
    const net = f.h.requests.length;
    await f.list(); await f.rows();
    await f.call('chats.accept', { ref: refs.cara }); await f.settled();
    await f.list(); await f.rows(); await f.call('chats.accept', { ref: refs.cara });
    const text = f.responses.join('\n');
    for (const secret of [cara, dora, groupId, f.h.ctx.aci, 'conv-cara', 'conv-dora', 'conv-club', 'cara.07']) assert.equal(text.includes(secret), false, `answer leaked ${secret}`);
    assert.ok(text.includes(refs.cara) && text.includes('Dora Quinn'), 'canary: the scan read real answers');
    const relay = JSON.stringify(f.h.requests.slice(net));
    for (const secret of [cara, 'acceptSync', 'peerAci']) assert.equal(relay.includes(secret), false, `the relay saw ${secret} in the clear`);
    assert.ok(relay.includes(f.h.ctx.aci), 'canary: the relay body was scanned (own-aci routing only)');
  } finally { await f.cleanup(); }
});

test('the request boundary is its own table: three handlers, frozen, revision moves only when what the list shows changes', async () => {
  const f = await requestsFixture();
  try {
    assert.deepEqual(Object.keys(f.handlers).filter((c) => requestChannels.includes(c)), requestChannels);
    const a = await f.call('chats.requests'), b = await f.call('chats.requests');
    assert.equal(a.revision, b.revision, 'an unchanged list keeps its revision');
    await f.call('chats.accept', { ref: refs.dora }); await f.settled();
    assert.notEqual((await f.call('chats.requests')).revision, a.revision, 'an accept moves it');
  } finally { await f.cleanup(); }
});
