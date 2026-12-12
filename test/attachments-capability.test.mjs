// MSGR-14.10-DESKTOP: the attachment capabilities through the PRODUCTION dispatcher and attachments-boundary.ts over the real
// attachment + message path (fixtures/attachments/harness.mjs): the reviewed schemas, whole-call refusals of malformed,
// unknown or oversized requests (nothing staged, stored or sent), opaque-ref-only answers, and the signed-URL port's header
// discipline (production signedTransfer over a recording requester).
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { signedHeaders, signedTransfer } from '../dist/main/attachment-ports.js';
import { maxAppendChars } from '../dist/main/attachments-boundary.js';
import { capabilities } from '../dist/main/security.js';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';

// MSGR-14.20-DESKTOP added attachments.thumbnail (its schema and protection: test/attachments-thumbs.test.mjs); MSGR-14.11-DESKTOP
// attachments.image (test/attachments-image.test.mjs); MSGR-14.12-DESKTOP attachments.animation (test/attachments-gif.test.mjs).
const channels = ['attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail',
  'attachments.image', 'attachments.animation'];
const sent = { schemaVersion: 'number', sent: 'boolean', state: 'string', messageRef: 'string' };

test('the reviewed attachment schemas: opaque refs, a declared name/type/size and bounded base64 bytes in; states, flags, thumbnail/viewer/player pixels and opaque refs out', () => {
  // Followed by MSGR-15.2-DESKTOP's three safety.* channels, MSGR-14.15-DESKTOP's messages.openUrl, MSGR-14.2-DESKTOP's
  // messages.read, the MSGR-14.3-DESKTOP typing pair and MSGR-14.6-DESKTOP's messages.edit.
  assert.deepEqual(Object.keys(capabilities).filter((key) => key.startsWith("attachments.")), channels); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*, MSGR-15.7-DESKTOP's block trio, MSGR-16.12-DESKTOP's about pair, MSGR-16.9-DESKTOP backups.status, MSGR-16.5-DESKTOP's appearance pair, MSGR-14.24-DESKTOP's voice.*, MSGR-23.4-DESKTOP's stories trio and MSGR-16.1-DESKTOP's privacy pair after them
  assert.deepEqual(capabilities['attachments.begin'], { request: { name: 'string', type: 'string', size: 'number' }, response: { schemaVersion: 'number', state: 'string', ref: 'string' } });
  assert.deepEqual(capabilities['attachments.append'], { request: { ref: 'string', bytes: 'string' }, response: { schemaVersion: 'number', ok: 'boolean' } });
  assert.deepEqual(capabilities['attachments.send'], { request: { ref: 'string', chatRef: 'string', caption: 'string' }, response: sent });
  assert.deepEqual(capabilities['attachments.pick'], { request: { chatRef: 'string', caption: 'string' }, response: sent });
  assert.deepEqual(capabilities['attachments.pickVideo'], { request: { chatRef: 'string' }, response: sent });
  assert.deepEqual(capabilities['attachments.video'], { request: { messageRef: 'string' }, response: { schemaVersion: 'number', state: 'string', mime: 'string', bytes: 'mediaBytes' } });
  assert.deepEqual(capabilities['attachments.save'], { request: { messageRef: 'string' }, response: { schemaVersion: 'number', saved: 'boolean' } });
  assert.deepEqual(capabilities['attachments.retry'], { request: { messageRef: 'string' }, response: { schemaVersion: 'number', found: 'boolean', state: 'string' } });
  for (const channel of channels) for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
    assert.doesNotMatch(field, /aci|path|url|uuid|key|nonce|digest|^id$|attachmentId|conversation/i, `${channel}.${field}`);
  }
});

test('the preload bridges exactly the attachment channels (with the registry), and compose.js holds no storage, network or logging call', async () => {
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assert.match(preload, /'drafts\.set',\n {2}'attachments\.begin', 'attachments\.append', 'attachments\.send', 'attachments\.pick', 'attachments\.pickVideo', 'attachments\.video', 'attachments\.save', 'attachments\.retry', 'attachments\.thumbnail', 'attachments\.image',\n {2}'attachments\.animation',\n {2}'safety\.status', 'safety\.verify', 'safety\.accept', 'messages\.openUrl', 'messages\.read', 'typing\.set', 'typing\.status', 'messages\.edit',\n {2}'onboarding\.status', 'onboarding\.username', 'onboarding\.claim', 'onboarding\.complete', 'chats\.pin', 'chats\.delete', 'chats\.disbandAllowed', 'chats\.disband',\n {2}'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  const compose = await readFile(new URL('../src/renderer/compose.js', import.meta.url), 'utf8');
  assert.doesNotMatch(compose, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|createObjectURL|require\(/);
});

test('malformed, unknown, oversized or extended requests are refused whole: nothing staged, stored, uploaded or sent', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref('Alice Liddell'), open = await a.call('attachments.begin', { name: 'x.pdf', type: 'application/pdf', size: 8 });
    assert.equal(open.state, 'open'); assert.match(open.ref, /^[0-9a-f]{32}$/);
    const refused = [['attachments.begin', { name: 'x', type: 'y', size: -1 }], ['attachments.begin', { name: 'x', type: 'y', size: 1.5 }], ['attachments.begin', { name: 'x', type: 'y' }],
      ['attachments.begin', { name: 'x', type: 'y', size: 1, path: '/etc/passwd' }], ['attachments.append', { ref: open.ref, bytes: 'not base64!' }],
      ['attachments.append', { ref: open.ref, bytes: 'AAA' }], ['attachments.append', { ref: open.ref, bytes: Buffer.alloc(9).toString('base64') }],
      ['attachments.append', { ref: 'f'.repeat(32), bytes: 'AAAA' }], ['attachments.append', { ref: open.ref, bytes: 'A'.repeat(maxAppendChars + 4) }],
      ['attachments.send', { ref: 'f'.repeat(32), chatRef: ref, caption: '' }], ['attachments.send', { ref: open.ref, chatRef: alice, caption: '' }],
      ['attachments.pick', { chatRef: 'f'.repeat(32), caption: '' }], ['attachments.save', { messageRef: '../../etc' }], ['attachments.retry', { messageRef: 1 }]];
    for (const [channel, payload] of refused) await assert.rejects(a.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload).slice(0, 70)}`);
    assert.deepEqual([a.routeCalls.length, a.store.calls.length, a.writes.length, a.dialogs.picks], [0, 0, 0, 0]);
  } finally { await a.cleanup(); }
});

test('answers carry only opaque refs, states and labels: no aci, path, URL, attachment id or key in any response', async () => {
  const a = await attachmentsFixture();
  try {
    const answers = [], call = async (c, p) => { const r = await a.call(c, p); answers.push(JSON.stringify(r)); return r; };
    const ref = await a.f.ref('Alice Liddell'), begun = await call('attachments.begin', { name: 'q.pdf', type: 'application/pdf', size: 32 });
    await call('attachments.append', { ref: begun.ref, bytes: plaintextOf(32).toString('base64') });
    const out = await call('attachments.send', { ref: begun.ref, chatRef: ref, caption: '' });
    await a.settled('sent');
    for (const row of await a.transcript('Alice Liddell')) answers.push(JSON.stringify(row));
    await call('attachments.retry', { messageRef: out.messageRef });
    const all = answers.join('\n'), [id] = [...a.store.objects.keys()];
    for (const needle of [alice, a.h.ctx.aci, id, 'objects.test', a.files, '/']) assert.equal(all.includes(needle), false, needle);
  } finally { await a.cleanup(); }
});

test('the signed-URL port sends exactly the signed headers, never a credential, https only, and refuses an over-limit body', async () => {
  const seen = [];
  const requester = (url, options, callback) => {
    seen.push({ href: url.href, method: options.method, headers: options.headers });
    const req = new EventEmitter();
    req.destroy = (e) => { req.destroyed = true; queueMicrotask(() => req.emit('error', e)); };
    req.end = () => queueMicrotask(() => { const res = new EventEmitter(); res.statusCode = 200; callback(res); res.emit('data', Buffer.alloc(64)); res.complete = !req.destroyed; res.emit('end'); });
    return req;
  };
  const t = signedTransfer(requester);
  await t.put('https://objects.example/a?sig=1', { 'content-length': '3' }, Buffer.from('abc'));
  assert.deepEqual(seen.map((s) => [s.method, s.headers]), [['PUT', { 'content-length': '3' }]]);
  for (const bad of [{ authorization: 'Basic x', 'content-length': '3' }, { Cookie: 'a', 'content-length': '3' }]) assert.throws(() => signedHeaders(bad), /transport failed/);
  await assert.rejects(t.put('https://objects.example/a', { 'content-length': '4' }, Buffer.from('abc')), /transport failed/, 'the signed length must be the body');
  await assert.rejects(t.put('http://objects.example/a', { 'content-length': '3' }, Buffer.from('abc')), /transport failed/);
  await assert.rejects(t.get('https://user:pw@objects.example/a', 100), /transport failed/);
  assert.equal(seen.length, 1, 'refused URLs never reached the network');
  assert.equal((await t.get('https://objects.example/b', 64)).length, 64);
  await assert.rejects(t.get('https://objects.example/b', 63), /transport failed/, 'a body over its sealed length is refused');
  assert.deepEqual(seen.at(-1).headers, {}, 'a GET carries no header of its own');
});

test('the signed-URL port destroys a request whose signal aborts (stop()), rejecting at once instead of waiting on the store', async () => {
  let destroyed = 0, timer;
  const requester = () => { const req = new EventEmitter(); req.destroy = (e) => { destroyed++; queueMicrotask(() => req.emit('error', e)); }; req.end = () => undefined; return req; };
  const controller = new AbortController(), t = signedTransfer(requester);
  const pending = t.get('https://objects.example/held', 100, controller.signal);
  controller.abort();
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('aborted GET: not settled within 5000 ms')), 5000); });
  await assert.rejects(Promise.race([pending, late]).finally(() => clearTimeout(timer)), /attachment transport failed/);
  assert.equal(destroyed, 1, 'the request was destroyed');
  await assert.rejects(t.get('https://objects.example/b', 100, controller.signal), /transport failed/, 'an already-aborted signal never reaches the network');
  assert.equal(destroyed, 1);
});
