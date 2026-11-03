// MSGR-14.4-DESKTOP: the quoted-reply wire against the PUBLISHED producer, msgr-ios docs/content-schema.md (MSGR-4.6-IOS
// "Text with a quote", transcribed verbatim below), and the proposal contracts/msgr-14-4-desktop.yaml against the production
// codec: the encoder writes the vector byte for byte (canonical, keys sorted inside `quote` too, padded by the 160-byte rule
// to 320), the decoder reads it back and refuses a mistyped quote whole (iOS decodes Quote as a required-field Codable).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument, encodeText, maxSendLength, quoteWire, textOptional, textWire } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const padded = (text) => pad(Buffer.from(text, 'utf8'));
// msgr-ios docs/content-schema.md "Text with a quote": padded length 320 bytes (234 bytes before padding).
const vector = '{"body":"Yes, reading it now. Sending notes tonight.","kind":"text","quote":{"authorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21","text":"Did the draft agreement come through?","timestamp":1800000000000},"timestamp":1800000240000,"v":1}';
const quote = { timestamp: 1800000000000, authorAci: '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21', text: 'Did the draft agreement come through?' };

test('the production encoder writes the published "Text with a quote" vector byte for byte (234 bytes, padded to 320)', () => {
  assert.equal(Buffer.byteLength(vector), 234);
  const bytes = encodeText(1800000240000, 'Yes, reading it now. Sending notes tonight.', 0, quote);
  assert.equal(bytes.length, 320);
  assert.deepEqual(bytes, padded(vector));
});

test('the decoder reads the vector\'s quote back, in any key order, ignoring unknown fields inside it', () => {
  assert.deepEqual(decodePeerDocument(padded(vector)), { kind: 'text', timestamp: 1800000240000, body: 'Yes, reading it now. Sending notes tonight.', expireTimerSeconds: null, quote });
  const shuffled = '{"v":1,"quote":{"text":"Q","extra":true,"timestamp":1,"authorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21"},"timestamp":2,"kind":"text","body":"Yes"}';
  assert.deepEqual(decodePeerDocument(padded(shuffled)).quote, { timestamp: 1, authorAci: '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21', text: 'Q' });
  // A text without a quote keeps its pre-quote shape (no `quote` key).
  assert.equal(Object.hasOwn(decodePeerDocument(padded('{"body":"hello","kind":"text","timestamp":1800000000000,"v":1}')), 'quote'), false);
});

test('a mistyped quote makes the whole document unreadable (null, counted malformed), never a guessed quote', () => {
  const doc = (q) => padded(JSON.stringify({ v: 1, kind: 'text', timestamp: 2, body: 'Yes', quote: q }));
  for (const bad of [null, 'Q', [], { timestamp: 1, authorAci: '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21' }, { timestamp: -1, authorAci: '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21', text: 'Q' },
    { timestamp: 1, authorAci: '5C1D7C4E-2B7A-4F1E-9A43-3C0B6A1D8E21', text: 'Q' }, { timestamp: 1, authorAci: 'not-an-aci', text: 'Q' }, { timestamp: '1', authorAci: '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21', text: 'Q' }]) {
    assert.equal(decodePeerDocument(doc(bad)), null, JSON.stringify(bad));
  }
});

test('the encoder refuses a malformed or oversized quote instead of writing it', () => {
  for (const bad of [{ ...quote, authorAci: 'nobody' }, { ...quote, timestamp: 1.5 }, { ...quote, text: 7 }, { ...quote, text: 'x'.repeat(maxSendLength + 1) }]) {
    assert.throws(() => encodeText(1, 'ok', 0, bad), /text refused/, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(Object.keys(textWire), ['v', 'text.kind', 'text.timestamp', 'text.body', 'text.expireTimerSeconds', 'text.quote']);
  assert.deepEqual([...textOptional], ['text.expireTimerSeconds', 'text.quote']);
  assert.deepEqual(quoteWire, { 'quote.timestamp': 'timestamp', 'quote.authorAci': 'authorAci', 'quote.text': 'text' });
});

test('the proposal records the two widened channels, the transcribed quote facts the codec exports, and its deferred observations', async () => {
  const record = parseYamlSubset(await readFile(new URL('../contracts/msgr-14-4-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(record.key, 'MSGR-14.4-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: [], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.widens, ['messages.send', 'messages.list']);
  const spec = record.consumesWire.spec;
  assert.deepEqual(spec.fields, Object.keys(quoteWire));
  for (const field of spec.fields) assert.deepEqual(spec.wire[field], { name: quoteWire[field], nullable: false, optional: false }, field);
  assert.equal(spec.vectorPaddedLength, 320);
  for (const gap of ['viewOnce', 'phoneConvergence', 'groupSentSync', 'artboard']) assert.ok(record.prerequisites[gap], gap);
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-linked-account-state-v1'], 'only the published sentSync record is consumed through the gate');
});
