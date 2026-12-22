// MSGR-15.15-DESKTOP: contracts/msgr-15-15-desktop.yaml against the PRODUCTION modules. The record's capability list, outcome words, record format and caps
// are re-derived from the compiled code, and no wire or account-sync kind was added (the published `call` document and the closed account-state inventory
// are byte-identical in what they name).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callOutcomes } from '../dist/main/call.js';
import { callWire } from '../dist/main/call-codec.js';
import { callHistoryFormat, callHistoryNamespace, callHistoryRecordId, maxCallHistory, maxSeenCalls } from '../dist/main/call-history.js';
import { callHistoryCapabilities } from '../dist/main/call-history-security.js';
import { capabilities } from '../dist/main/security.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-15-15-desktop.yaml'));

test('MSGR-15.15 the contract record names exactly the capabilities the registry carries, and nothing else is exposed', () => {
  assert.equal(record.key, 'MSGR-15.15-DESKTOP');
  assert.deepEqual(record.exposedSurface.capabilities, Object.keys(callHistoryCapabilities));
  for (const channel of record.exposedSurface.capabilities) assert.ok(Object.hasOwn(capabilities, channel), channel);
  assert.deepEqual([record.exposedSurface.registrationApi, record.exposedSurface.recoveryKeyApi, record.exposes, record.dependsOn], [false, false, [], []]);
});

test('MSGR-15.15 the record\'s words are the production ones: outcomes, record format, caps and the stored namespace', async () => {
  assert.deepEqual([...callOutcomes], ['completed', 'declined', 'missed', 'unanswered', 'busy', 'failed']);
  assert.deepEqual([callHistoryNamespace, callHistoryRecordId, callHistoryFormat, maxCallHistory, maxSeenCalls], ['inbox', 'call-history', 'msgr-call-history/1', 500, 1024]);
  const text = await read('contracts/msgr-15-15-desktop.yaml');
  for (const word of callOutcomes) assert.ok(text.includes(word), word);
  assert.ok(text.includes('msgr-call-history/1') && text.includes('<= 500') && text.includes('<= 1024'));
  assert.match(await read('src/main/call-history-security.ts'), /const maxCallHistory = 500;/, 'the dispatcher\'s copy of the cap equals call-history.ts');
});

test('MSGR-15.15 no wire kind and no account-sync kind was added: the published call document is unchanged and nothing syncs the history', async () => {
  assert.deepEqual([...callWire], ['v', 'kind', 'callId', 'type', 'video', 'sdp', 'candidates', 'reason']);
  const codec = await read('src/main/account-sync-codec.ts');
  assert.doesNotMatch(codec, /callHistory|call-history/i);
  for (const name of ['call-history.ts', 'call-history-boundary.ts', 'call-history-security.ts']) assert.doesNotMatch(await read(`src/main/${name}`), /console\.|import .* from '\.\/(account-sync|delivery|messages)(-[a-z]+)?\.js'/, name);
});
