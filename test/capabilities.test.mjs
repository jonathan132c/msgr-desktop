import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, validateCapabilityRequest, dispatchCapability } from '../dist/main/security.js';
import { assertPreloadIsRegistry } from './capability-pin.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const status = { schemaVersion: 1, boundary: 'native-stub' };
const consent = { schemaVersion: 1, optIn: false, collectingThisSession: false };
function spyBoundary(response = status) {
  const calls = [];
  const record = (answer) => (request) => { calls.push(request); return answer; };
  return { calls, handlers: { 'boundary.status': record(response), 'diagnostics.consent': record(consent),
    'diagnostics.setConsent': record(consent) } };
}
const malformed = () => {
  const polluted = Object.create({ escalate: true });
  return [['wrong type', 'status'], ['array', []], ['extra key', { bad: 1 }], ['null', null],
    ['undefined', undefined], ['number', 1], ['foreign prototype', polluted],
    ['own __proto__ key', JSON.parse('{"__proto__":{"admin":true}}')]];
};

test('the diagnostics consent specs are exact, and the registry and every spec are frozen', () => {
  // MSGR-17.15-DESKTOP: no ordered list of every channel here. Each feature test pins its own run (capability-pin.mjs) and the preload-vs-registry boundary is pinned once, below, so adding a channel moves no other test.
  assert.deepEqual(capabilities['diagnostics.setConsent'].request, { optIn: 'boolean' });
  assert.deepEqual(capabilities['diagnostics.consent'].request, {});
  for (const channel of ['diagnostics.consent', 'diagnostics.setConsent']) {
    assert.deepEqual(capabilities[channel].response, { schemaVersion: 'number', optIn: 'boolean', collectingThisSession: 'boolean' });
  }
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
  assert.deepEqual(validateCapabilityRequest('diagnostics.consent', {}), { ok: true, channel: 'diagnostics.consent', request: {} });
});
test('the validated request is a fresh copy of exactly the spec\'d fields (the handler sees the payload, nothing more)', () => {
  const payload = { optIn: true };
  const verdict = validateCapabilityRequest('diagnostics.setConsent', payload);
  assert.deepEqual(verdict, { ok: true, channel: 'diagnostics.setConsent', request: { optIn: true } });
  assert.notEqual(verdict.request, payload);
  assert.equal(Object.getPrototypeOf(verdict.request), Object.prototype);
});
test('malformed diagnostics.setConsent payloads fail closed', () => {
  const accessor = Object.defineProperty({}, 'optIn', { enumerable: true, get: () => true });
  for (const [name, payload] of [...malformed(), ['string optIn', { optIn: 'yes' }], ['numeric optIn', { optIn: 1 }],
    ['missing optIn', {}], ['extra key', { optIn: true, upload: true }], ['accessor optIn', accessor],
    ['inherited optIn', Object.create({ optIn: true })], ['own __proto__ optIn', JSON.parse('{"__proto__":{"optIn":true}}')]]) {
    assert.deepEqual(validateCapabilityRequest('diagnostics.setConsent', payload), { ok: false, reason: 'malformed-request' }, name);
  }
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
test('recording requests accept opaque references and bounded device indices and revisions', () => {
  const ref = 'abcd'.repeat(8);
  for (const [channel, field, accepted, refused] of [
    ['voice.recordStart', 'chatRef', [ref], ['', 'chat-name', ref.toUpperCase()]],
    ['voice.recordChoose', 'ref', ['', ref], ['system-default', 'raw-device-id', ref + '0']],
    ['voice.recordDevice', 'index', [0, 31], [-1, 32, 0.5]],
    ['voice.recordStatus', 'revision', [-1, 0, 42], [-2, Infinity, 0.5]],
  ]) {
    for (const value of accepted) assert.ok(validateCapabilityRequest(channel, { [field]: value }).ok, channel);
    for (const value of refused) assert.equal(validateCapabilityRequest(channel, { [field]: value }).ok, false, channel);
  }
});
test('recording status and device replies reject private fields and out-of-contract values', async () => {
  const status = { schemaVersion: 1, state: 'idle', elapsed: 0, devices: 1, device: 0, limit: false, revision: 1 };
  const device = { schemaVersion: 1, found: true, ref: 'ab'.repeat(16), label: 'Microphone', selected: true };
  for (const [channel, payload, valid, changes] of [
    ['voice.recordStatus', { revision: -1 }, status, [{ rawDeviceId: 'private' }, { elapsed: 600001 },
      { device: 1 }, { device: -3 }, { devices: 33 }, { revision: 0.5 }, { state: 'unknown' }, { limit: 1 }]],
    ['voice.recordDevice', { index: 0 }, device, [{ bytes: new Uint8Array(1) }, { ref: 'raw-device-id' },
      { label: 'x'.repeat(97) }, { label: 'Mic\nname' }, { found: false }, { selected: 'yes' }]],
    ['voice.recordList', {}, { ...status, entries: [device], refreshed: true }, [{ entries: Array(33).fill(device) },
      { entries: [{ ...device, id: 'private' }] }, { entries: [{ ...device, label: 'Mic\nname' }] }, { refreshed: false }]],
  ]) {
    const read = (reply) => dispatchCapability({ [channel]: () => reply },
      { senderUrl: entry, entrypoint: entry, channel, payload });
    assert.deepEqual(await read(valid), valid);
    for (const change of changes) await assert.rejects(read({ ...valid, ...change }), /capability refused/);
  }
});
test('the sandboxed preload bridges exactly the registry channels', async () => {
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  // MSGR-17.15-DESKTOP: THE one full preload-vs-registry pin (capability-pin.test.mjs scans that no other test repeats it).
  assertPreloadIsRegistry(source, capabilities);
  assert.match(source, /exposeInMainWorld\('msgr', Object\.freeze\(\{ invoke:/);
  // The microphone-opening channels stay off the generic bridge (preload-owned trusted listeners only; MSGR-14.13 / MSGR-15.9).
  assert.match(source, /const trustedOnly = Object\.freeze\(\['voice\.recordStart', 'call\.place', 'call\.accept', 'call\.camera', 'call\.switchCamera', 'call\.shareList', 'call\.share'\]\)/); // a separate list, not the channels' closing bracket
  assert.match(source, /&& !trustedOnly\.includes\(channel\)/);
  assert.doesNotMatch(source, /ipcRenderer\.(send|on|once|sendSync|postMessage)\b/);
});
