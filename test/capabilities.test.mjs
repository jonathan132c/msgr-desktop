import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, validateCapabilityRequest, dispatchCapability } from '../dist/main/security.js';

const entry = 'file:///app/dist/renderer/index.html';
const status = { schemaVersion: 1, boundary: 'native-stub' };
function spyBoundary(response = status) {
  const calls = [];
  return { calls, handlers: { 'boundary.status': (request) => { calls.push(request); return response; } } };
}
const malformed = () => {
  const polluted = Object.create({ escalate: true });
  return [['wrong type', 'status'], ['array', []], ['extra key', { bad: 1 }], ['null', null],
    ['undefined', undefined], ['number', 1], ['foreign prototype', polluted],
    ['own __proto__ key', JSON.parse('{"__proto__":{"admin":true}}')]];
};

test('the registry holds exactly the reviewed capabilities and is frozen', () => {
  // boundary.status (MSGR-12.1-DESKTOP); update.status and update.install (MSGR-16.17-DESKTOP); link.status and
  // link.newCode (MSGR-12.6-DESKTOP).
  assert.deepEqual(Object.keys(capabilities), ['boundary.status', 'update.status', 'update.install', 'link.status', 'link.newCode']);
  assert.equal(Object.isFrozen(capabilities), true);
  for (const spec of Object.values(capabilities)) {
    assert.equal(Object.isFrozen(spec), true);
    assert.equal(Object.isFrozen(spec.request), true); assert.equal(Object.isFrozen(spec.response), true);
  }
});
test('no capability carries key material or a registration/recovery surface', () => {
  for (const [channel, spec] of Object.entries(capabilities)) {
    assert.doesNotMatch(channel, /regist|recover|key|secret|seed|identity|private/i);
    for (const field of [...Object.keys(spec.request), ...Object.keys(spec.response)]) {
      assert.doesNotMatch(field, /key|secret|seed|prekey|identity|private|password|pin/i, `${channel}.${field}`);
    }
  }
});
test('a well-formed reviewed request validates to its typed request', () => {
  assert.deepEqual(validateCapabilityRequest('boundary.status', {}), { ok: true, channel: 'boundary.status', request: {} });
  assert.deepEqual(validateCapabilityRequest('boundary.status', Object.create(null)).ok, true);
});
test('unknown capabilities fail closed', () => {
  for (const channel of ['unknown.cap', 'register', 'recoveryKey.restore', '', 'toString', '__proto__', 'constructor', 1, null, undefined]) {
    assert.deepEqual(validateCapabilityRequest(channel, {}), { ok: false, reason: 'unknown-capability' }, String(channel));
  }
});
test('malformed payloads for a known capability fail closed', () => {
  for (const [name, payload] of malformed()) {
    assert.deepEqual(validateCapabilityRequest('boundary.status', payload), { ok: false, reason: 'malformed-request' }, name);
  }
});
test('the dispatcher reaches the boundary only for a validated request and returns its exact schema', async () => {
  const spy = spyBoundary();
  assert.deepEqual(await dispatchCapability(spy.handlers, { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} }), status);
  assert.equal(spy.calls.length, 1);
});
test('the boundary is never called for a refused request', async () => {
  const spy = spyBoundary();
  const refused = [...malformed().map(([name, payload]) => [name, entry, 'boundary.status', payload]),
    ['unknown channel', entry, 'unknown.cap', {}], ['foreign sender', 'https://example.com/', 'boundary.status', {}],
    ['other local file', 'file:///etc/passwd', 'boundary.status', {}], ['entrypoint with query', entry + '?x=1', 'boundary.status', {}]];
  for (const [name, senderUrl, channel, payload] of refused) {
    await assert.rejects(dispatchCapability(spy.handlers, { senderUrl, entrypoint: entry, channel, payload }), /capability refused/, name);
  }
  assert.equal(spy.calls.length, 0);
});
test('a boundary response outside the reviewed schema never reaches the renderer', async () => {
  for (const response of [{ ...status, identityKey: 'AAAA' }, { schemaVersion: '1', boundary: 'native-stub' }, { schemaVersion: 1 }, null]) {
    await assert.rejects(dispatchCapability(spyBoundary(response).handlers,
      { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} }), /capability refused/);
  }
});
test('the sandboxed preload bridges exactly the registry channels', async () => {
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  const list = source.match(/const channels = Object\.freeze\((\[[^\]]*\])\);/);
  assert.ok(list, 'preload declares its frozen channel list');
  assert.deepEqual(JSON.parse(list[1].replaceAll("'", '"')), Object.keys(capabilities));
  assert.match(source, /exposeInMainWorld\('msgr', Object\.freeze\(\{ invoke:/);
  assert.doesNotMatch(source, /ipcRenderer\.(send|on|once|sendSync|postMessage)\b/);
});
