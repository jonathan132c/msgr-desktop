// MSGR-33.14-DESKTOP AC3: docs/content-schema.md lists the groupDisband kind and its vector, and the production codec decodes that vector to
// exactly its fields and encodes it back byte for byte. The vector is copied from msgr-android (MSGR-33.13-ANDROID, the producer) and is
// present in msgr-ios (MSGR-33.15-IOS); parity with each checkout is checked when it sits beside this repo and is skipped as
// "unproven, not passed" when absent. This file runs inside `npm run check` (test/*.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import * as codec from '../dist/main/messages-codec.js';
import { pad, unpad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const doc = await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8');
const schemaVectors = (text) => new Map([...text.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const vectors = schemaVectors(doc);
const ticketVector = '{"groupId":"00000000-0000-4000-8000-0000000000aa","kind":"groupDisband","timestamp":1800000000000,"v":1}';
const GID = '00000000-0000-4000-8000-0000000000aa', T = 1_800_000_000_000;
const padded = (text) => pad(Buffer.from(text, 'utf8'));
const sibling = (name) => ['../../' + name, '../../../' + name].map((p) => new URL(`${p}/docs/content-schema.md`, import.meta.url)).find((u) => existsSync(u));

test('MSGR-33.14 AC3 docs/content-schema.md lists the groupDisband kind (table row and section) and the group-disband vector, exactly', () => {
  assert.match(doc, /\| `groupDisband` \| `groupId`[^\n]*`timestamp`[^\n]*sorted-key document/, 'the kind\'s table row');
  assert.match(doc, /^## `groupDisband` \(MSGR-33\.14-DESKTOP\)$/m, 'its section');
  const v = vectors.get('group-disband');
  assert.ok(v, 'the group-disband vector');
  assert.equal(v.attrs, 'bytes=104 padded=160');
  assert.equal(v.line, ticketVector, 'the ticket\'s vector, byte for byte');
  assert.equal(Buffer.byteLength(v.line), 104);
});

test('MSGR-33.14 AC3 the codec decodes the vector to exactly the three fields', () => {
  const decoded = codec.decodePeerDocument?.(padded(vectors.get('group-disband').line));
  assert.deepEqual(decoded, { kind: 'groupDisband', groupId: GID, timestamp: T });
  assert.deepEqual(Object.keys(decoded), ['kind', 'groupId', 'timestamp']);
  // Unknown fields are ignored (the producer's reading rule): the same three fields come back.
  assert.deepEqual(codec.decodePeerDocument?.(padded('{"extra":"quartz","groupId":"' + GID + '","kind":"groupDisband","timestamp":' + T + ',"v":1}')), { kind: 'groupDisband', groupId: GID, timestamp: T });
});

test('MSGR-33.14 AC3 the codec encodes it back byte-for-byte: the unpadded bytes are the vector line, padded to 160, and they round-trip', () => {
  const bytes = codec.encodeGroupDisband?.(GID, T);
  assert.ok(bytes, 'encodeGroupDisband exists');
  assert.equal(unpad(bytes).toString('utf8'), vectors.get('group-disband').line);
  assert.equal(bytes.length, 160);
  assert.equal(Buffer.compare(bytes, padded(ticketVector)), 0);
  assert.deepEqual(codec.decodePeerDocument(bytes), { kind: 'groupDisband', groupId: GID, timestamp: T });
});

test('MSGR-33.14 AC3 refusals: a non-lowercase or non-uuid groupId, a missing or non-integer timestamp decode to null (malformed) and the encoder throws', () => {
  const read = (groupId, timestamp) => codec.decodePeerDocument?.(padded(JSON.stringify({ v: 1, kind: 'groupDisband', ...(groupId === undefined ? {} : { groupId }), ...(timestamp === undefined ? {} : { timestamp }) })));
  for (const bad of ['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', 'not-a-uuid', '', 7, null]) assert.equal(read(bad, T), null, `groupId ${String(bad)}`);
  assert.equal(read(undefined, T), null, 'missing groupId');
  for (const bad of [undefined, 1.5, -1, '1800000000000', null]) assert.equal(read(GID, bad), null, `timestamp ${String(bad)}`);
  for (const [id, at] of [['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', T], ['not-a-uuid', T], [GID, 1.5], [GID, -1], [GID, '1']]) assert.throws(() => codec.encodeGroupDisband(id, at), /groupDisband refused/);
});

test('MSGR-33.14 AC3 the vector line is byte-identical to the producer\'s (msgr-android) and present in msgr-ios, when those checkouts are beside this repo', async (t) => {
  const android = sibling('msgr-android'), ios = sibling('msgr-ios');
  if (!android && !ios) { t.skip('neither sibling checkout is present (unproven here, not passed)'); return; }
  if (android) {
    const producer = schemaVectors(await readFile(android, 'utf8')).get('group-disband');
    assert.ok(producer, 'msgr-android publishes group-disband');
    assert.equal(producer.line, vectors.get('group-disband').line, 'msgr-android, byte for byte');
    assert.equal(producer.attrs, vectors.get('group-disband').attrs);
  }
  if (ios) assert.ok((await readFile(ios, 'utf8')).split('\n').includes(vectors.get('group-disband').line), 'msgr-ios carries the same line');
});

test('MSGR-33.14 AC3 the contract record pins the same vector and consumes the relay\'s handler 404, not the router\'s', async () => {
  const r = parseYamlSubset(await readFile(new URL('../contracts/msgr-33-14-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(r.key, 'MSGR-33.14-DESKTOP');
  assert.equal(r.contentDocument.vectors['group-disband'], vectors.get('group-disband').line);
  assert.match(r.consumes.noSuchGroup, /NOT_FOUND[^\n]*no such group/);
  assert.deepEqual(r.exposedSurface, { capabilities: [], registrationApi: false, recoveryKeyApi: false });
});
