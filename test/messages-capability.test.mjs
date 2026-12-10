// MSGR-14.1-DESKTOP: the composer capabilities through the PRODUCTION dispatcher (security.ts dispatchCapability) and
// messages-boundary.ts over the real message path (fixtures/messages/harness.mjs): the reviewed schemas, whole-call refusals
// of forged, malformed or oversized requests (nothing written or sent), and opaque-ref-only answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { maxSendLength } from '../dist/main/messages-codec.js';
import { alice, bob, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';

test('the three reviewed schemas: an opaque row ref and the user\'s text in; a state, a flag and opaque refs out', () => {
  // MSGR-14.4-DESKTOP widened the request by `quoteRef` ('' = no quote; test/quotes.test.mjs pins its refusals).
  assert.deepEqual(capabilities['messages.send'], { request: { ref: 'string', text: 'string', quoteRef: 'string' },
    response: { schemaVersion: 'number', sent: 'boolean', state: 'string', messageRef: 'string' } });
  assert.deepEqual(capabilities['drafts.get'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', text: 'string' } });
  assert.deepEqual(capabilities['drafts.set'], { request: { ref: 'string', text: 'string' }, response: { schemaVersion: 'number', saved: 'boolean' } });
});

test('messages.send refuses the whole call on a forged, malformed, extended or foreign-sender request, an empty or oversized text; nothing is written or sent', async () => {
  const f = await messagesFixture();
  try {
    const a = await f.ref('Alice Liddell'), requests = f.h.requests.length, writes = f.h.puts.length;
    const q = { quoteRef: '' };
    const refused = [[{ ref: 'f'.repeat(32), text: 'hi', ...q }], [{ ref: alice, text: 'hi', ...q }], [{ ref: a, text: '', ...q }], [{ ref: a, text: '   \n ', ...q }],
      [{ ref: a, text: 'x'.repeat(maxSendLength + 1), ...q }], [{ ref: a, text: 'hi', to: alice, ...q }], [{ ref: a, ...q }], [{ ref: a, text: 'hi' }],
      [{ ref: a, text: 'hi', ...q }, 'https://evil.example/']];
    for (const [payload, sender = entrypoint] of refused) await assert.rejects(f.call('messages.send', payload, sender), /capability refused/, JSON.stringify(payload));
    await f.settled('refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length], [requests, writes]);
    assert.deepEqual(await f.transcript('Alice Liddell'), []);
  } finally { await f.cleanup(); }
});

test('answers carry only opaque refs and states: no aci, conversation id, message id or key in any response', async () => {
  const f = await messagesFixture();
  try {
    const a = await f.ref('Alice Liddell');
    const sent = await f.call('messages.send', { ref: a, text: 'hello there', quoteRef: '' });
    assert.match(sent.messageRef, /^[0-9a-f]{32}$/);
    await f.call('drafts.set', { ref: a, text: 'a draft' }); await f.call('drafts.get', { ref: a });
    await f.settled('answered');
    const all = f.responses.join('\n');
    for (const needle of [alice, bob, f.h.ctx.aci, 'conv-alice', `${f.h.ctx.aci}:`]) assert.equal(all.includes(needle), false, needle);
  } finally { await f.cleanup(); }
});

test('the preload bridges the three channels and the composer script reaches nothing else', async () => {
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const channel of ['messages.send', 'drafts.get', 'drafts.set']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  const compose = await readFile(new URL('../src/renderer/compose.js', import.meta.url), 'utf8');
  // MSGR-14.3-DESKTOP adds the composer's typing report (test/typing-capability.test.mjs); MSGR-14.10-DESKTOP the attachment
  // channels (attachments-capability.test.mjs pins them); MSGR-14.6-DESKTOP messages.edit (message-edit-capability.test.mjs); nothing else.
  assert.deepEqual([...new Set([...compose.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['attachments.append', 'attachments.begin', 'attachments.pick', 'attachments.pickVideo',
    'attachments.retry', 'attachments.save', 'attachments.send', 'drafts.get', 'drafts.set', 'messages.edit', 'messages.send', 'typing.set']);
  assert.doesNotMatch(compose, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
});
