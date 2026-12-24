// MSGR-16.7-DESKTOP AC2 (the valid-mention signal's SOURCE): the optional text `mentions` read with the PRODUCER's rule (msgr-android
// docs/content-schema.md, MSGR-6.2-ANDROID / iOS MSGR-6.3-IOS): the retained `text-mentions` vector bytes decode to the mentioned aci, a
// `mentions` that is not an array of strings is DROPPED and the text still reads (never refused), and only lowercase-uuid entries are kept,
// deduplicated and bounded. mentionsMe() is the pure rule that turns it into the valid-mention bit (the group-envelope check is messages.ts's,
// proven end to end in chat-mute-notify.test.mjs). Pre-fix red run: fixtures/notifications/retained/msgr-16-7-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument, maxMentions, mentionsOptional, mentionsWire } from '../dist/main/messages-codec.js';
import { mentionsMe } from '../dist/main/chat-mute.js';
import { pad } from '../dist/main/sync-codec.js';

const vector = JSON.parse(await readFile(new URL('./fixtures/notifications/mentions-vector.json', import.meta.url), 'utf8'));
const OWN = '7c9e2b4d-1a3f-4e5b-8c6d-0f1e2a3b4c5d', OTHER = '11111111-1111-4111-8111-111111111111';
const decode = (doc) => decodePeerDocument(pad(Buffer.from(JSON.stringify({ v: 1, kind: 'text', timestamp: 1700000000000, body: 'hello', ...doc }), 'utf8')));

test('MSGR-16.7 AC2 vector: the retained Android text-mentions bytes (141 bytes, padded 160) decode to the text and its one mentioned aci', () => {
  const bytes = Buffer.from(vector.json, 'utf8');
  assert.equal(bytes.length, vector.bytes, 'the vector is the producer\'s 141 bytes');
  assert.equal(pad(bytes).length, vector.padded);
  const doc = decodePeerDocument(pad(bytes));
  assert.equal(doc?.kind, 'text');
  assert.equal(doc.body, '@Ines can you bring the minutes?');
  assert.deepEqual([...doc.mentions], [vector.mentioned]);
  assert.equal(mentionsMe(doc, vector.mentioned), true);
  assert.equal(mentionsMe(doc, OTHER), false, 'another member\'s aci is not a mention of this account');
});

test('MSGR-16.7 AC2 drop-not-refuse: a mentions that is not an array of strings is DROPPED and the text still reads', () => {
  for (const bad of ['not-an-array', 5, null, { a: 1 }, [5], [OWN, 5], [OWN, null], [[OWN]]]) {
    const doc = decode({ mentions: bad });
    assert.equal(doc?.kind, 'text', `${JSON.stringify(bad)}: the text reads`);
    assert.equal(doc.body, 'hello');
    assert.equal(Object.hasOwn(doc, 'mentions'), false, `${JSON.stringify(bad)}: no mention`);
    assert.equal(mentionsMe(doc, OWN), false);
  }
});

test('MSGR-16.7 AC2 bounds: only lowercase-uuid entries are kept, deduplicated, at most maxMentions; an empty list is none', () => {
  assert.deepEqual([...decode({ mentions: [OWN, OWN, 'x', OWN.toUpperCase(), OTHER] }).mentions], [OWN, OTHER]);
  assert.equal(Object.hasOwn(decode({ mentions: [] }), 'mentions'), false);
  assert.equal(Object.hasOwn(decode({ mentions: ['nope', OWN.toUpperCase()] }), 'mentions'), false, 'nothing valid left reads as no mention');
  const many = Array.from({ length: maxMentions + 10 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  assert.equal(decode({ mentions: many }).mentions.length, maxMentions);
});

test('MSGR-16.7 AC2 rule: a mention needs a TEXT document naming this account; nothing else is one', () => {
  assert.equal(mentionsMe(decode({ mentions: [OWN] }), OWN), true);
  assert.equal(mentionsMe(decode({}), OWN), false, 'a text with no mentions');
  assert.equal(mentionsMe({ kind: 'reaction', mentions: [OWN] }, OWN), false, 'not a text');
  assert.equal(mentionsMe(null, OWN), false);
  assert.equal(mentionsMe(decode({ mentions: [OWN] }), ''), false, 'an unknown own aci matches nothing');
  assert.equal(mentionsMe(decode({ mentions: [OWN] }), null), false);
});

test('MSGR-16.7 AC2 contract: the consumed wire constants name the producer\'s field', () => {
  assert.deepEqual({ ...mentionsWire }, { 'text.mentions': 'mentions' });
  assert.deepEqual([...mentionsOptional], ['text.mentions']);
  assert.equal(maxMentions, 64);
});
