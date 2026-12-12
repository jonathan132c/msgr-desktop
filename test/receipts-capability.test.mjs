// MSGR-14.2-DESKTOP capability through the production dispatcher (security.ts dispatchCapability) over messages-boundary.ts and
// receipts.ts on the messages harness (fixtures/messages/harness.mjs: real store, real libsignal peers, controlled relay):
// the registry entry and preload sync, whole-call refusals that touch nothing, and that no identifier crosses IPC.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatRef } from '../dist/main/chats.js';
import { capabilities } from '../dist/main/security.js';
import { alice, bob, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const ALICE = 'Alice Liddell';

test('the registry gains exactly messages.read {chatRef} -> {done}, after messages.openUrl, typed, no id, aci, hash or key field; the preload lists it', async () => {
  // Followed only by the MSGR-14.3-DESKTOP typing pair (test/typing-capability.test.mjs) and MSGR-14.6-DESKTOP's messages.edit.
  assert.deepEqual(Object.keys(capabilities).slice(-92, -90), ['messages.openUrl', 'messages.read']); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* after them
  assert.deepEqual(capabilities['messages.read'], { request: { chatRef: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.equal(capabilities['messages.list'].response.state, 'string', 'messages.list rows carry an outgoing row\'s receipt state');
  for (const field of [...Object.keys(capabilities['messages.read'].request), ...Object.keys(capabilities['messages.read'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|timestamp/i, field);
  }
  assert.match(await read('src/preload/preload.cjs'), /'messages\.openUrl', 'messages\.read', 'typing\.set', 'typing\.status', 'messages\.edit',\n {2}'onboarding\.status', 'onboarding\.username', 'onboarding\.claim', 'onboarding\.complete', 'chats\.pin', 'chats\.delete', 'chats\.disbandAllowed', 'chats\.disband',\n {2}'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
});

test('messages.read refuses malformed, foreign, unlisted and request refs whole: nothing marked, written or sent', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'unread words'))]);
    const before = { requests: f.h.requests.length, puts: f.h.puts.length };
    const refused = [{}, { chatRef: 1 }, { chatRef: '' }, { chatRef: 'conv-alice' }, { chatRef: 'A'.repeat(32) }, { chatRef: chatRef('conv-cara') },
      { chatRef: chatRef('conv-unknown') }, { chatRef: await f.ref(ALICE), extra: true }];
    for (const payload of refused) await assert.rejects(f.call('messages.read', payload), /capability refused/, JSON.stringify(payload));
    await assert.rejects(f.call('messages.read', { chatRef: await f.ref(ALICE) }, 'https://example.com/'), /capability refused/, 'foreign sender');
    await f.settled('refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [before.requests, before.puts], 'no request and no store write');
  } finally { await f.cleanup(); }
});

test('nothing identifying crosses IPC: messages.read answers a done flag only; messages.list rows a state word', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'outgoing words', quoteRef: '' });
    await f.deliver([await f.frame(a1, textDoc(T, 'incoming words'))]);
    const answers = [await f.call('messages.read', { chatRef: await f.ref(ALICE) }), ...await f.transcript(ALICE)];
    assert.deepEqual(answers[0], { schemaVersion: 1, done: true });
    assert.deepEqual(answers.slice(1).map((r) => [r.outgoing, r.state]), [[false, ''], [true, 'sent']]);
    // MSGR-19.3-DESKTOP: rows carry only the opaque per-chat append position, never the stored timestamp. Append positions
    // differ from chronological order because the outgoing message was stored first.
    assert.deepEqual(answers.slice(1).map((r) => r.sequence), [2, 1]);
    assert.ok(answers.slice(1).every((r) => !('at' in r)), 'no timestamp field in messages.list');
    const joined = JSON.stringify([...answers, ...f.responses]);
    for (const id of [alice, bob, f.h.ctx.aci, 'conv-alice', `${alice}:${T}`, String(T)]) assert.ok(!joined.includes(id), id);
  } finally { await f.cleanup(); }
});
