// MSGR-15.2-DESKTOP: the three safety-number channels as a reviewed, typed boundary: the registry entries, the preload channel
// list, the handler table main.ts composes, whole-call refusals through the production dispatcher, and that nothing but the
// digits and the QR matrix crosses (no aci, identity key or conversation id in any answer), over the real message path
// (fixtures/messages/harness.mjs `safety: true`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const channels = Object.freeze(['safety.status', 'safety.verify', 'safety.accept']);

test('the registry gains exactly safety.status, safety.verify and safety.accept, after attachments.image: typed, flat, no aci, key or id field', () => {
  const keys = Object.keys(capabilities), at = keys.indexOf('safety.status');
  // MSGR-14.12-DESKTOP's attachments.animation sits between attachments.image and these.
  assert.deepEqual(keys.slice(at - 2, at + 4), ['attachments.image', 'attachments.animation', ...channels, 'messages.openUrl']);
  assert.deepEqual(Object.fromEntries(channels.map((c) => [c, capabilities[c]])), {
    'safety.status': { request: { ref: 'string' }, response: { schemaVersion: 'number', state: 'string', digits: 'string', qr: 'string' } },
    'safety.verify': { request: { ref: 'string', digits: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } },
    'safety.accept': { request: { ref: 'string', digits: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } } });
  for (const c of channels) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|key|identity|conversation|id$|number|fingerprint/i, `${c}.${field}`);
  }
});

test('the preload bridges the three channels; main.ts serves the safety table; safety.js invokes only them and never a camera', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), script = await read('src/renderer/safety.js');
  for (const c of channels) assert.match(preload, new RegExp(`'${c.replace('.', '\\.')}'`));
  assert.match(main, /\.\.\.safetyBoundary\(\(\) => safety\)/, 'main.ts serves the safety table');
  assert.match(main, /safety: \(\) => safety,/, 'the message path gets the safety gate');
  // Every registry channel the script names (invoke('safety.status', ...) and the two act('safety.*', ...) handlers): exactly the three.
  // MSGR-18.6-DESKTOP: plus the read-only nicknames.status, which names the contact in the copy by the displayed name.
  const named = [...new Set([...script.matchAll(/'([a-z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]).filter((c) => Object.hasOwn(capabilities, c)))].sort();
  assert.deepEqual(named, ['nicknames.status', ...channels].sort());
  assert.match(script, /bridge\.invoke\(channel, \{ ref: to, digits \}\)/, 'the actions send the shown digits');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|getUserMedia|mediaDevices|BarcodeDetector|localStorage/);
  assert.match(script, /^'use strict';\n/); assert.match(script, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.match(script, /event\.isTrusted !== true/, 'actions only on a trusted activation');
});

test('whole-call refusals: malformed payloads, extra fields, a foreign sender, an unknown or group ref', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const ref = await f.ref('Alice Liddell'), group = await f.ref('Book club');
    const bad = [['safety.status', {}], ['safety.status', { ref: 1 }], ['safety.status', { ref, aci: alice }], ['safety.status', { ref: [ref] }],
      ['safety.verify', { ref }], ['safety.verify', { ref, digits: 1 }], ['safety.accept', { ref, digits: '', extra: true }],
      ['safety.status', { ref: 'f'.repeat(32) }], ['safety.status', { ref: group }], ['safety.accept', { ref: group, digits: '' }]];
    for (const [channel, payload] of bad) await assert.rejects(f.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('safety.status', { ref }, 'https://example.com/'), /capability refused/, 'foreign sender');
  } finally { await f.cleanup(); }
});

test('no identifier crosses: the answers carry only a state word, digits and the 0/1 matrix, never an aci, key or conversation id', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const ref = await f.ref('Alice Liddell');
    assert.deepEqual(await f.call('safety.status', { ref }), { schemaVersion: 1, state: 'unavailable', digits: '', qr: '' }, 'no pinned identity yet');
    await f.call('messages.send', { ref, text: 'pin first', quoteRef: '' }); await f.settled('pinned');
    const s = await f.call('safety.status', { ref });
    assert.equal(s.state, 'unverified'); assert.match(s.digits, /^\d{60}$/); assert.match(s.qr, /^[01]+(\/[01]+)+$/);
    await f.call('safety.verify', { ref, digits: s.digits }); await f.settled('verified');
    const answers = f.responses.filter((r) => /"(state|done)"/.test(r)).join('\n');
    const key = Buffer.from(f.device(alice, 1).identityKey);
    for (const secret of [alice, f.h.ctx.aci, key.toString('base64'), key.toString('hex'), 'conv-', 'verify:']) {
      assert.equal(answers.includes(secret), false, `an answer carried ${secret}`);
    }
  } finally { await f.cleanup(); }
});
