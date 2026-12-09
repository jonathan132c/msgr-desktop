// MSGR-6.13-DESKTOP: the attachment document's optional `groupId` (msgr-ios MSGR-6.12-IOS, the contract owner) against the
// PRODUCTION codec (src/main/attachments-codec.ts, read through messages-codec.ts decodePeerDocument). The "Group photo
// attachment" vector is parsed from docs/content-schema.md (copied from msgr-ios), pinned to contracts/msgr-6-13-desktop.yaml,
// and, when the msgr-ios checkout is beside this repo, compared byte for byte to the producer's own copy. A skip names its
// reason: it is not a pass. Pre-fix red run: test/fixtures/attachments/retained/msgr-6-13-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { decodeAttachmentValue, documentWire, encodeAttachment } from '../dist/main/attachments-codec.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const padded = (text) => pad(Buffer.from(text, 'utf8'));
const schemaVectors = (doc) => new Map([...doc.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const vectors = schemaVectors(await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8'));
const vector = vectors.get('group-photo-attachment');
const record = parseYamlSubset(await readFile(new URL('../contracts/msgr-6-13-desktop.yaml', import.meta.url), 'utf8'));
const GROUP = '0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00';
/** msgr-ios docs/content-schema.md's two 1:1 attachment vectors (the photo and the voice message), transcribed verbatim: unchanged by the group field. */
const photo = '{"attachments":[{"attachmentId":"0f8e2a64-5b3c-4d1e-9a7f-2c6b8d4e1a35","contentType":"image/jpeg","digest":"IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=","height":1536,"key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"MzMzMzMzMzMzMzMz","size":412337,"viewOnce":true,"width":2048}],"kind":"attachment","timestamp":1800000420000,"v":1}';
const voice = '{"attachments":[{"attachmentId":"7d2c9b10-3e4f-4a5b-8c6d-9e0f1a2b3c4d","contentType":"audio/mp4","digest":"q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s=","duration":42000,"key":"ZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmY=","nonce":"d3d3d3d3d3d3d3d3","size":168902,"viewOnce":false}],"body":"Listen to this","kind":"attachment","timestamp":1800000480000,"v":1}';

/** The vector's fields as the codec's input: every file field as decoded Buffers, the group id, the caption, the timer none. */
function vectorInput(line = vector.line) {
  const doc = JSON.parse(line), f = doc.attachments[0];
  return { timestamp: doc.timestamp, body: doc.body ?? null, expireTimerSeconds: null, groupId: doc.groupId,
    attachments: [{ attachmentId: f.attachmentId, contentType: f.contentType, digest: Buffer.from(f.digest, 'base64'), key: Buffer.from(f.key, 'base64'), nonce: Buffer.from(f.nonce, 'base64'),
      size: f.size, viewOnce: f.viewOnce, fileName: null, width: f.width ?? null, height: f.height ?? null, duration: f.duration ?? null }] };
}

test('MSGR-6.13 the doc carries the group-photo-attachment vector, 418 bytes padded to 480, and the contract record holds the same line', () => {
  assert.ok(vector, 'docs/content-schema.md carries group-photo-attachment');
  assert.equal(vector.attrs, 'bytes=418 padded=480');
  assert.equal(Buffer.byteLength(vector.line), 418);
  assert.equal(record.key, 'MSGR-6.13-DESKTOP');
  assert.deepEqual([record.contentDocument.kind, record.contentDocument.addedField, record.contentDocument.optional], ['attachment', 'groupId', true]);
  assert.equal(record.contentDocument.vectors['group-photo-attachment'], vector.line);
  assert.deepEqual(record.exposedSurface, { capabilities: [], registrationApi: false, recoveryKeyApi: false });
  assert.equal(documentWire.groupId, 'groupId', 'the codec names the field the contract adds');
});

test('MSGR-6.13 encodeAttachment over the vector\'s fields writes the vector byte for byte (sorted keys: groupId between expireTimerSeconds and kind), padded 480', () => {
  const bytes = encodeAttachment(vectorInput());
  assert.equal(bytes.length, 480);
  assert.equal(Buffer.compare(bytes, padded(vector.line)), 0, 'pre-fix red anchor: the base codec dropped groupId on a re-encode');
});

test('MSGR-6.13 the vector decodes with a lowercase groupId, and the decoded document re-encodes to the same bytes', () => {
  const doc = decodePeerDocument(padded(vector.line));
  assert.equal(doc?.kind, 'attachment');
  assert.equal(doc.groupId, GROUP);
  assert.deepEqual([doc.body, doc.timestamp, doc.expireTimerSeconds, doc.attachments.length], ['Meeting notes', 1800000720000, null, 1]);
  assert.equal(Buffer.compare(encodeAttachment(doc), padded(vector.line)), 0);
});

test('MSGR-6.13 a present groupId that is not ONE UUID string makes the whole document unreadable (never re-read as a 1:1 attachment)', () => {
  for (const bad of ['', 'not-a-uuid', `${GROUP}0`, ` ${GROUP}`, `{${GROUP}}`, 42, null, true, [GROUP], { id: GROUP }]) {
    const line = JSON.stringify({ ...JSON.parse(vector.line), groupId: bad });
    assert.equal(decodePeerDocument(padded(line)), null, `pre-fix red anchor: groupId ${JSON.stringify(bad)} was ignored as an unknown field`);
    assert.equal(decodeAttachmentValue({ ...JSON.parse(vector.line), groupId: bad }), null);
  }
});

test('MSGR-6.13 an uppercase groupId is read lowercased; the writer refuses anything but a lowercase UUID', () => {
  const upper = decodePeerDocument(padded(JSON.stringify({ ...JSON.parse(vector.line), groupId: GROUP.toUpperCase() })));
  assert.equal(upper?.groupId, GROUP, 'read case-insensitively, kept lowercase');
  for (const bad of [GROUP.toUpperCase(), 'not-a-uuid', '', 42, null, true]) assert.throws(() => encodeAttachment({ ...vectorInput(), groupId: bad }), /attachment refused/, String(bad));
});

test('MSGR-6.13 regression: the two 1:1 attachment vectors still decode with NO groupId and re-encode unchanged (no groupId key is ever written for a 1:1 send)', () => {
  for (const [name, line, body] of [['photo', photo, null], ['voice message', voice, 'Listen to this']]) {
    const doc = decodePeerDocument(padded(line));
    assert.equal(doc?.kind, 'attachment', name);
    assert.equal(Object.hasOwn(doc, 'groupId'), false, `${name}: no groupId on a 1:1 document`);
    assert.equal(Buffer.compare(encodeAttachment(doc), padded(line)), 0, `${name}: byte for byte`);
    assert.equal(encodeAttachment({ ...vectorInput(line), groupId: undefined, body }).includes(Buffer.from('groupId')), false, `${name}: written without a groupId`);
  }
});

test('MSGR-6.13 the group vector is byte-identical to the producer\'s copy (msgr-ios docs/content-schema.md) when that checkout is beside this repo', async (t) => {
  const found = ['../../msgr-ios/docs/content-schema.md', '../../../msgr-ios/docs/content-schema.md'].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
  if (!found) { t.skip('the msgr-ios checkout is not beside this repo (named: byte parity is checked where the workspace has it; a skip is not a pass)'); return; }
  const text = await readFile(found, 'utf8'), under = text.match(/### Group photo attachment[^\n]*\n[\s\S]*?```json\n([^\n]*)\n```/);
  assert.ok(under, 'the producer publishes the "Group photo attachment" vector');
  assert.equal(Buffer.compare(Buffer.from(vector.line), Buffer.from(under[1])), 0, 'group-photo-attachment byte for byte');
});
