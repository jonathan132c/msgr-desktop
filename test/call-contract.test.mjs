// MSGR-15.9-DESKTOP: the proposed contract record contracts/msgr-15-9-desktop.yaml agrees with the code it describes: the
// dependsOn wire fields are the production codec's (call-codec.ts callWire / callOptional / turnWire), the states, reasons and
// timeouts are call.ts's, the exposed capabilities are the registry's call channels, and the relay policy is stated as built.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callOptional, callWire, turnWire } from '../dist/main/call-codec.js';
import { callEndReasons, callStates, connectTimeoutMs, offerTimeoutMs, reconnectWindowMs, staleOfferMs } from '../dist/main/call.js';
import { capabilities } from '../dist/main/security.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const text = await readFile(new URL('../contracts/msgr-15-9-desktop.yaml', import.meta.url), 'utf8');
const record = parseYamlSubset(text);
const dep = (name) => record.dependsOn.find((d) => d.name === name);
const list = (value) => String(value).split(',').map((s) => s.trim());

test('MSGR-15.9 contract: dependsOn content-document-call is the codec\'s wire, optional exactly where the codec reads it optional', () => {
  const call = dep('content-document-call');
  assert.deepEqual(call.requires.fields, [...callWire]);
  for (const field of callWire) {
    assert.deepEqual(call.requires.wire[field], { name: field, nullable: false, optional: callOptional.includes(field) }, field);
  }
  const turn = dep('turn-credentials-response');
  assert.deepEqual(turn.requires.fields, [...turnWire]);
  for (const field of turnWire) assert.deepEqual(turn.requires.wire[field], { name: field, nullable: false, optional: false }, field);
});

test('MSGR-15.9 contract: states, end reasons and timeouts are call.ts\'s; the exposed capabilities are the registry\'s call channels', () => {
  assert.equal(record.key, 'MSGR-15.9-DESKTOP');
  assert.deepEqual(list(record.calls.states), callStates.filter((s) => s !== 'mic-off'), 'MSGR-15.10-DESKTOP adds mic-off (its record, msgr-15-10-desktop.yaml, names it)');
  assert.deepEqual(list(record.calls.endedReasons), [...callEndReasons]);
  assert.deepEqual([record.calls.offerTimeoutMs, record.calls.connectTimeoutMs, record.calls.reconnectWindowMs, record.calls.staleOfferMs].map(Number),
    [offerTimeoutMs, connectTimeoutMs, reconnectWindowMs, staleOfferMs]);
  assert.equal(record.calls.iceTransportPolicy, 'relay');
  // MSGR-15.10-DESKTOP owns call.camera / call.switchCamera / call.videoArea (msgr-15-10-desktop.yaml), MSGR-15.11-DESKTOP call.window (msgr-15-11-desktop.yaml); this record keeps its six.
  assert.deepEqual(record.exposedSurface.capabilities, Object.keys(capabilities).filter((c) => c.startsWith('call.') && !['call.camera', 'call.switchCamera', 'call.videoArea', 'call.window', 'call.shareList', 'call.shareSource', 'call.share', 'call.shareStop'].includes(c))); // MSGR-15.12-DESKTOP owns the four share channels (msgr-15-12-desktop.yaml)
  assert.equal(String(record.exposedSurface.registrationApi), 'false');
  assert.equal(String(record.exposedSurface.recoveryKeyApi), 'false');
  assert.deepEqual(record.exposes, []);
});
