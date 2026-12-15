// MSGR-33.11-DESKTOP AC (docs): docs/content-schema.md lists screenshotPolicy, the text field, the sentSync form and screenshotLock with their
// vectors, and the production codecs decode each to exactly its fields and encode it back byte for byte at the padded length the doc states.
// The three iOS vectors are copied from msgr-ios (MSGR-33.10-IOS) and compared to it when that checkout sits beside this repo (skipped as
// "unproven, not passed" when absent); screenshotLock's vector is the ticket's own (no iOS vector yet: parity is a deferred observation).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { decodeAccountDocument, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import * as codec from '../dist/main/messages-codec.js';
import { pad, unpad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const doc = await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8');
const schemaVectors = (text) => new Map([...text.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const vectors = schemaVectors(doc);
const T = 1_800_000_000_000, ACI = '7c9e2b4d-1a3f-4e5b-8c6d-0f1e2a3b4c5d';
const padded = (text) => pad(Buffer.from(text, 'utf8'));
const sibling = (name) => ['../../' + name, '../../../' + name].map((p) => new URL(`${p}/docs/content-schema.md`, import.meta.url)).find((u) => existsSync(u));
const lines = { policy: '{"blockScreenshotters":true,"kind":"screenshotPolicy","timestamp":1800000000000,"v":1}',
  text: '{"blockScreenshotters":true,"body":"hello","kind":"text","timestamp":1800000000000,"v":1}',
  sent: `{"content":{"blockScreenshotters":true,"kind":"screenshotPolicy","timestamp":1800000900000,"v":1},"destinationAci":"${ACI}","kind":"sentSync","timestamp":1800000900000,"v":1}`,
  lock: '{"kind":"screenshotLock","locked":true,"timestamp":1800000000000,"v":1}' };

test('MSGR-33.11 docs/content-schema.md lists the kinds (table rows and section) and the four vectors, exactly, with their byte and padded lengths', () => {
  assert.match(doc, /^## Screenshot requirement: `screenshotPolicy`, the text field and `screenshotLock` \(MSGR-33\.11-DESKTOP\)$/m);
  assert.match(doc, /\| `screenshotPolicy` \| `v`, `kind`, `timestamp`[^\n]*`blockScreenshotters`/);
  assert.match(doc, /\| `screenshotLock` \| `v`, `kind`, `timestamp`[^\n]*`locked`/);
  const expected = [['screenshot-policy', lines.policy, 86, 160], ['screenshot-text', lines.text, 89, 160], ['screenshot-policy-sent-sync', lines.sent, 204, 320], ['screenshot-lock', lines.lock, 71, 160]];
  for (const [name, line, bytes, size] of expected) {
    const v = vectors.get(name);
    assert.ok(v, name);
    assert.equal(v.line, line, `${name}: the ticket's / iOS's vector, byte for byte`);
    assert.equal(v.attrs, `bytes=${bytes} padded=${size}`);
    assert.equal(Buffer.byteLength(v.line), bytes);
    assert.equal(padded(v.line).length, size);
  }
});

test('MSGR-33.11 the codec decodes each peer vector to exactly its fields and encodes it back byte-for-byte at the stated padded length', () => {
  const policy = codec.decodePeerDocument(padded(vectors.get('screenshot-policy').line));
  assert.deepEqual(policy, { kind: 'screenshotPolicy', blockScreenshotters: true, timestamp: T });
  const encoded = codec.encodeScreenshotPolicy(true, T);
  assert.equal(unpad(encoded).toString('utf8'), lines.policy); assert.equal(encoded.length, 160);
  assert.deepEqual(codec.decodePeerDocument(padded(vectors.get('screenshot-lock').line)), { kind: 'screenshotLock', locked: true, timestamp: T });
  const lock = codec.encodeScreenshotLock(true, T);
  assert.equal(unpad(lock).toString('utf8'), lines.lock); assert.equal(lock.length, 160);
  // The text vector: the field reads as true; the encoder writes it only when asked, and a requirement-free text keeps its bytes.
  assert.deepEqual(codec.decodePeerDocument(padded(lines.text)), { kind: 'text', timestamp: T, body: 'hello', expireTimerSeconds: null, blockScreenshotters: true });
  const withField = codec.encodeText(T, 'hello', 0, null, null, true);
  assert.equal(unpad(withField).toString('utf8'), lines.text); assert.equal(withField.length, 160);
  const without = codec.encodeText(T, 'hello');
  assert.equal(unpad(without).toString('utf8'), '{"body":"hello","kind":"text","timestamp":1800000000000,"v":1}', 'MSGR-33.11 R8: a requirement-free text keeps the pre-ticket bytes');
});

test('MSGR-33.11 the sentSync vector decodes to the nested screenshotPolicy and encodes back byte-for-byte at 320', () => {
  const event = decodeAccountDocument(padded(vectors.get('screenshot-policy-sent-sync').line));
  assert.deepEqual(event, { v: 1, kind: 'sentSync', destinationAci: ACI, timestamp: 1_800_000_900_000,
    content: { v: 1, kind: 'screenshotPolicy', timestamp: 1_800_000_900_000, blockScreenshotters: true } });
  const bytes = encodeAccountDocument(event);
  assert.equal(unpad(bytes).toString('utf8'), lines.sent); assert.equal(bytes.length, 320);
  const bad = (content) => decodeAccountDocument(padded(JSON.stringify({ v: 1, kind: 'sentSync', destinationAci: ACI, timestamp: T, content })));
  assert.equal(bad({ v: 1, kind: 'screenshotPolicy', timestamp: T, blockScreenshotters: 'yes' }), null);
  assert.equal(bad({ v: 1, kind: 'screenshotPolicy', timestamp: T }), null);
});

test('MSGR-33.11 refusals: a non-boolean flag or a non-integer / missing timestamp is malformed (null); a non-true text field is ignored and never costs the text', () => {
  const missing = Symbol('missing');
  const read = (kind, field, value, at = T) => codec.decodePeerDocument(padded(JSON.stringify({ v: 1, kind, ...(value === undefined ? {} : { [field]: value }), ...(at === missing ? {} : { timestamp: at }) })));
  for (const bad of ['true', 1, null, undefined]) { assert.equal(read('screenshotPolicy', 'blockScreenshotters', bad), null, `policy flag ${String(bad)}`); assert.equal(read('screenshotLock', 'locked', bad), null, `lock flag ${String(bad)}`); }
  for (const bad of [missing, 1.5, -1, '1800000000000']) { assert.equal(read('screenshotPolicy', 'blockScreenshotters', true, bad), null); assert.equal(read('screenshotLock', 'locked', true, bad), null); }
  for (const odd of [false, 'true', 1, null]) {
    const text = codec.decodePeerDocument(padded(JSON.stringify({ v: 1, kind: 'text', timestamp: T, body: 'x', blockScreenshotters: odd })));
    assert.equal(text.kind, 'text'); assert.equal(Object.hasOwn(text, 'blockScreenshotters'), false, `a ${String(odd)} field is ignored`);
  }
  assert.throws(() => codec.encodeScreenshotPolicy('yes', T), /refused/); assert.throws(() => codec.encodeScreenshotLock(true, 1.5), /refused/);
});

test('MSGR-33.11 the three iOS vector lines are byte-identical to msgr-ios\' (MSGR-33.10-IOS), when that checkout is beside this repo', async (t) => {
  const ios = sibling('msgr-ios');
  if (!ios) { t.skip('msgr-ios is not beside this repo (unproven here, not passed)'); return; }
  const text = await readFile(ios, 'utf8');
  for (const line of [lines.policy, lines.text, lines.sent]) assert.ok(text.split('\n').includes(line), line.slice(0, 40));
});

test('MSGR-33.11 the contract record pins the same vectors, the new channels and names the group-record fields', async () => {
  const r = parseYamlSubset(await readFile(new URL('../contracts/msgr-33-11-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(r.key, 'MSGR-33.11-DESKTOP');
  for (const [name, line] of [['screenshot-policy', lines.policy], ['screenshot-text', lines.text], ['screenshot-policy-sent-sync', lines.sent]]) assert.equal(r.contentDocuments.screenshotPolicy.vectors[name], line);
  assert.equal(r.contentDocuments.screenshotLock.vectors['screenshot-lock'], lines.lock);
  assert.deepEqual(r.exposedSurface, { capabilities: ['screenshots.status', 'screenshots.set'], registrationApi: false, recoveryKeyApi: false });
  assert.match(r.consumes.groupRecord, /MSGR-33\.18-SERVER[^\n]*blockScreenshotters/);
});
