// MSGR-14.2-DESKTOP: the published `receipt` content kind (msgr-ios docs/content-schema.md, MSGR-4.6-IOS) against the
// production codec (messages-codec.ts), byte for byte, and the proposal's facts (contracts/msgr-14-2-desktop.yaml). The two
// vectors are the producer's own canonical strings, transcribed verbatim from its "Delivery receipt" / "Read receipt" sections
// (pinned on iOS by ContentDocumentVectorTests); this file and the proposal both carry them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument, encodeReceipt, maxReceiptTimestamps, receiptKind, receiptOptional, receiptTypes, receiptWire } from '../dist/main/messages-codec.js';
import { maxReadTimestamps } from '../dist/main/account-sync-codec.js';
import { pad160 } from './fixtures/sync/phone.mjs';

const proposal = await readFile(new URL('../contracts/msgr-14-2-desktop.yaml', import.meta.url), 'utf8');
const vectors = Object.freeze({
  delivery: { text: '{"kind":"receipt","timestamps":[1800000240000],"type":"delivery","v":1}', bytes: 71, padded: 160, timestamps: [1800000240000] },
  read: { text: '{"kind":"receipt","timestamps":[1800000000000,1800000060000,1800000240000],"type":"read","v":1}', bytes: 95, padded: 160,
    timestamps: [1800000000000, 1800000060000, 1800000240000] },
});

test('the codec writes each published receipt vector byte for byte, zero-padded to 160', () => {
  for (const [type, v] of Object.entries(vectors)) {
    assert.equal(Buffer.byteLength(v.text), v.bytes, `${type}: the vector's own length`);
    const written = encodeReceipt(type, v.timestamps);
    assert.equal(written.length, v.padded);
    assert.deepEqual(written, pad160(Buffer.from(v.text, 'utf8')), `${type}: identical padded bytes`);
  }
});

test('the codec reads each vector (and any key order, unknown fields ignored) as the receipt it names', () => {
  for (const [type, v] of Object.entries(vectors)) {
    assert.deepEqual(decodePeerDocument(pad160(Buffer.from(v.text))), { kind: 'receipt', type, timestamps: v.timestamps });
    const reordered = JSON.stringify({ v: 1, type, timestamps: v.timestamps, kind: 'receipt', extra: { ignored: true } });
    assert.deepEqual(decodePeerDocument(pad160(Buffer.from(reordered))), { kind: 'receipt', type, timestamps: v.timestamps });
  }
});

test('a mistyped receipt is malformed (null), never guessed; the bound matches the readSync codec', () => {
  const doc = (fields) => pad160(Buffer.from(JSON.stringify({ v: 1, kind: 'receipt', type: 'read', timestamps: [1], ...fields })));
  for (const bad of [{ type: 'Read' }, { type: 'seen' }, { type: null }, { timestamps: [] }, { timestamps: '1' }, { timestamps: [1.5] }, { timestamps: [-1] },
    { timestamps: [1, 'x'] }, { timestamps: Array.from({ length: maxReceiptTimestamps + 1 }, (_, i) => i) }]) {
    assert.equal(decodePeerDocument(doc(bad)), null, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(maxReceiptTimestamps, maxReadTimestamps);
  assert.throws(() => encodeReceipt('seen', [1]), /receipt refused/);
  assert.throws(() => encodeReceipt('read', []), /receipt refused/);
});

test('the wire constants are the published field names and enum, and the proposal states the same facts and vectors', () => {
  assert.equal(receiptKind, 'receipt');
  assert.deepEqual([...receiptTypes], ['delivery', 'read']);
  assert.deepEqual({ ...receiptWire }, { v: 'v', 'receipt.kind': 'kind', 'receipt.type': 'type', 'receipt.timestamps': 'timestamps' });
  assert.deepEqual([...receiptOptional], []);
  assert.match(proposal, /^key: MSGR-14\.2-DESKTOP$/m);
  assert.match(proposal, /producer: MSGR-4\.6-IOS/);
  for (const [field, name] of Object.entries(receiptWire)) assert.match(proposal, new RegExp(`\\n      ${field.replace('.', '\\.')}: \\{name: ${name}[,}]`), field);
  assert.match(proposal, /enum: \[delivery, read\]/);
  for (const v of Object.values(vectors)) assert.ok(proposal.includes(`'${v.text}'`), v.text);
  assert.match(proposal, /optional: \[\]/);
  for (const deferred of ['live phone convergence', 'real-network', 'Windows and Linux']) assert.match(proposal, new RegExp(`${deferred}[^\\n]*\\n\\s+status: incomplete`));
  assert.doesNotMatch(proposal, /status: (passed|complete)\b/);
});
