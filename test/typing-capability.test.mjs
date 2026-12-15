// MSGR-14.3-DESKTOP: the typing.set / typing.status capability pair. The registry entries, the preload channel list and the
// renderer call sites are pinned to the reviewed shape; refusals go through the production dispatcher over the real message
// path (fixtures/messages/harness.mjs `typing: true`), and nothing refused reaches the network.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the registry gains exactly typing.set and typing.status: an opaque row ref + a flag in; a flag and one phrase out; no id, aci, text or key field', () => {
  // Followed only by MSGR-14.6-DESKTOP's messages.edit (test/message-edit-capability.test.mjs).
  assert.deepEqual(Object.keys(capabilities).slice(-86, -84), ['typing.set', 'typing.status']); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* after them
  assert.deepEqual(capabilities['typing.set'], { request: { ref: 'string', active: 'boolean' }, response: { schemaVersion: 'number', signalled: 'boolean' } });
  assert.deepEqual(capabilities['typing.status'], { request: { ref: 'string' }, response: { schemaVersion: 'number', active: 'boolean', phrase: 'string' } });
  for (const c of ['typing.set', 'typing.status']) {
    for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
      assert.doesNotMatch(field, /aci|id$|number|hash|key|text|body|conversation/i, `${c}.${field}`);
    }
  }
});

test('the preload bridges both channels; compose.js reports typing only over typing.set, typing.js reads only typing.status', async () => {
  const preload = await read('src/preload/preload.cjs'), compose = await read('src/renderer/compose.js'), typing = await read('src/renderer/typing.js');
  for (const channel of ['typing.set', 'typing.status']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  const invoked = (source) => [...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort();
  // MSGR-14.10-DESKTOP: plus the attachment channels (attachments-capability.test.mjs pins them); MSGR-14.6-DESKTOP messages.edit.
  assert.deepEqual(invoked(compose), ['attachments.append', 'attachments.begin', 'attachments.pick', 'attachments.pickVideo', 'attachments.retry', 'attachments.save', 'attachments.send',
    'drafts.get', 'drafts.set', 'messages.edit', 'messages.send', 'typing.set']);
  assert.deepEqual(invoked(typing), ['typing.status']);
  assert.doesNotMatch(typing, /\b(fetch|XMLHttpRequest|WebSocket|localStorage|indexedDB|console\.)/, 'no other authority, nothing logged');
});

test('the production composition root (main.ts) gates typing on the synced switch and delivery being online, over the real unref\'d timer', async () => {
  const main = await read('src/main/main.ts');
  // The harness composes its own createTyping, so only this pins what the app ships.
  assert.match(main, /import \{ createTyping, typingIndicatorsOn \} from '\.\/typing\.js';/);
  assert.match(main, /const typing = createTyping\(\{ now: Date\.now, timer: \(fn, ms\) => \{ const t = setTimeout\(fn, ms\); t\.unref\(\); return \(\) => clearTimeout\(t\); \},\n {2}enabled: \(\) => typingIndicatorsOn\(openStore\), online: \(\) => delivery\.status\(\)\.state === 'online',\n {2}send: \(ref, action\) => messages\.typing\(ref, action\), members: \(\) => chats\.members\(\), mayShow: \(acis\) => chats\.typingMayShow\(acis\),\n {2}mayShowGroups: \(groupIds\) => chats\.typingMayShowGroups\(groupIds\), names: \(acis\) => chats\.memberNames\(acis\) \}\);/,
    'the privacy gate, the online check, the real timer, (MSGR-22.5-DESKTOP) the chat list\'s eligibility (MSGR-11.213-DESKTOP: batched) and (MSGR-22.3-DESKTOP) the group rows\' eligibility and member names');
  // MSGR-22.5-DESKTOP: chats.list reads that same typing service.
  // MSGR-30.3-DESKTOP: the same call also passes the safety numbers as its verified reader.
  assert.match(main, /\.\.\.chatsBoundary\(\(\) => chats, Date\.now, \(\) => profiles\.revision\(\), \(\) => typing, \(\) => safety, \(\) => profiles, \(\) => screenshots\.lockedMember, \(\) => screenshots\.redactedMember\)/);
  assert.match(main, /typing: \(conversationId, aci, action, sentAt\) => typing\.received\(conversationId, aci, action, sentAt\)/, 'received typing reaches the service');
  assert.match(main, /sendNow: \(input\) => delivery\.sendNow\(input\)/, 'the ephemeral send port');
});

test('malformed, foreign-sender and unlisted requests are refused whole and send nothing; an unlisted ref reads inactive', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const ref = await f.ref('Alice Liddell'), before = f.h.requests.length;
    for (const payload of [{ ref }, { ref, active: 'true' }, { ref, active: true, extra: 1 }, { ref: 'not-a-ref', active: true },
      { ref: 'f'.repeat(32), active: true }, { ref: alice, active: true }]) {
      await assert.rejects(f.call('typing.set', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(f.call('typing.set', { ref, active: true }, 'https://example.com/'), /capability refused/, 'a foreign sender');
    await assert.rejects(f.call('typing.status', { ref, extra: true }), /capability refused/);
    assert.deepEqual(await f.call('typing.status', { ref: 'f'.repeat(32) }), { schemaVersion: 1, active: false, phrase: '' });
    await f.settled('refusals');
    assert.equal(f.h.requests.length, before, 'no request left the device');
    assert.deepEqual(f.puts(alice), []);
  } finally { await f.cleanup(); }
});
