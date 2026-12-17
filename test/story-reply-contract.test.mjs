// MSGR-23.7-DESKTOP (tests named MSGR-23.7 AC6): the story reply / reaction wire as this computer writes and reads it, pinned to the
// producers. The two vectors live in docs/content-schema.md, copied verbatim from msgr-ios (MSGR-23.6-IOS, the send-side owner) and equal to
// msgr-android's (MSGR-23.5-ANDROID); the PRODUCTION codec (dist/main/messages-codec.js) reproduces both byte for byte after the production
// padding, reads them back, and refuses what the producers refuse. The iOS source is pinned by its Git blob ID (a retained snapshot), so its
// parity check also runs without a sibling checkout; the Android one runs where the workspace has the checkout (CI skips it by name).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { capabilities } from '../dist/main/security.js';
import * as codec from '../dist/main/messages-codec.js';
import { canonicalJson, pad, unpad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** Every ```json vector=NAME ...``` block of a desktop / Android content-schema document: name -> {attrs, line}. */
const vectorsOf = (doc) => new Map([...doc.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const schema = vectorsOf(read('docs/content-schema.md'));
const names = ['story-reply', 'story-reaction'];
const mara = '00000000-0000-4000-8000-000000000011', upper = 'ABCDEF00-0000-4000-8000-000000000011', storyAt = 1767303000000, replyAt = 1767312000000, reactAt = 1767312001000, heart = '❤️';
const ios = Object.freeze({ blob: '12b87ea99cd6cefeaa95523df077270a322cfe3c', snapshot: 'test/fixtures/stories/ios-content-schema-23-6.md' });
const vector = (name) => { const v = schema.get(name); assert.ok(v, `docs/content-schema.md carries vector ${name}`); return v; };
const decode = (line) => codec.decodePeerDocument(pad(Buffer.from(line, 'utf8')));
const text = (extra = { authorAci: mara, timestamp: storyAt }) => codec.encodeText(replyAt, 'Count me in', 0, null, null, false, extra);
const reaction = (story = true) => codec.encodeReaction(reactAt, storyAt, mara, heart, false, story);
const plain = (bytes) => unpad(bytes).toString('utf8');
const withStoryContext = (sc) => `{"body":"Count me in","kind":"text","storyContext":${sc},"timestamp":${replyAt},"v":1}`;

test('MSGR-23.7 AC6: docs/content-schema.md carries both vectors with the producers\' lengths', () => {
  assert.equal(vector('story-reply').attrs, 'bytes=162 padded=320');
  assert.equal(vector('story-reaction').attrs, 'bytes=185 padded=320');
  for (const name of names) {
    const line = vector(name).line;
    assert.equal(Buffer.byteLength(line, 'utf8'), Number(/bytes=(\d+)/.exec(vector(name).attrs)?.[1]), `${name} has its stated byte length`);
    assert.equal(pad(Buffer.from(line, 'utf8')).length, 320, `${name} pads to 320 bytes`);
  }
});

test('MSGR-23.7 AC6: encodeText with a storyContext and encodeReaction with story reproduce the vectors byte for byte, padded to 320', () => {
  const sent = text(), reacted = reaction();
  assert.equal(sent.length, 320); assert.equal(reacted.length, 320);
  assert.equal(plain(sent), vector('story-reply').line, 'story-reply');
  assert.equal(plain(reacted), vector('story-reaction').line, 'story-reaction');
  assert.ok(sent.equals(pad(Buffer.from(vector('story-reply').line, 'utf8'))));
  assert.ok(reacted.equals(pad(Buffer.from(vector('story-reaction').line, 'utf8'))));
  assert.ok(Buffer.from(heart, 'utf8').equals(Buffer.from([0xe2, 0x9d, 0xa4, 0xef, 0xb8, 0x8f])), 'the heart is U+2764 U+FE0F, six UTF-8 bytes');
});

test('MSGR-23.7 AC6: decodePeerDocument reads both vectors and re-encodes them to the identical bytes', () => {
  const sent = decode(vector('story-reply').line), reacted = decode(vector('story-reaction').line);
  assert.deepEqual(sent, { kind: 'text', timestamp: replyAt, body: 'Count me in', expireTimerSeconds: null, storyContext: { authorAci: mara, timestamp: storyAt } });
  assert.deepEqual(reacted, { kind: 'reaction', timestamp: reactAt, targetTimestamp: storyAt, targetAuthorAci: mara, emoji: heart, remove: false, story: true });
  assert.ok(codec.encodeText(sent.timestamp, sent.body, 0, null, null, false, sent.storyContext).equals(text()));
  assert.ok(codec.encodeReaction(reacted.timestamp, reacted.targetTimestamp, reacted.targetAuthorAci, reacted.emoji, reacted.remove, reacted.story).equals(reaction()));
});

test('MSGR-23.7 AC6: the producers\' decode-only boundaries are Unsupported (null), exactly as iOS and Android read them', () => {
  for (const [name, sc] of [['an uppercase aci', `{"authorAci":"${upper}","timestamp":${storyAt}}`],
    ['a string timestamp', `{"authorAci":"${mara}","timestamp":"${storyAt}"}`], ['a fractional timestamp', `{"authorAci":"${mara}","timestamp":1.5}`],
    ['no timestamp', `{"authorAci":"${mara}"}`], ['no author', `{"timestamp":${storyAt}}`], ['a string', '"story"'], ['an array', '[]'], ['null', 'null']]) {
    assert.equal(decode(withStoryContext(sc)), null, `a storyContext with ${name} makes the text Unsupported WHOLE`);
  }
  const base = JSON.parse(vector('story-reaction').line);
  for (const bad of ['"true"', '1', 'null', '{}', '[]']) assert.equal(decode(JSON.stringify({ ...base }).replace('"story":true', `"story":${bad}`)), null, `story: ${bad}`);
  assert.equal(decode(JSON.stringify({ ...base, story: undefined })).story, undefined, 'an absent story reads false (no marker)');
  assert.equal(decode(JSON.stringify({ ...base, story: false })).story, undefined, 'story: false reads as no story');
});

test('MSGR-23.7 AC6: a text without storyContext and a reaction without story keep their bytes (no story key is ever written)', () => {
  const sent = text(null), reacted = reaction(false);
  assert.equal(plain(sent), canonicalJson({ v: 1, kind: 'text', timestamp: replyAt, body: 'Count me in' }));
  assert.equal(plain(reacted), canonicalJson({ v: 1, kind: 'reaction', timestamp: reactAt, targetTimestamp: storyAt, targetAuthorAci: mara, emoji: heart, remove: false }));
  assert.doesNotMatch(plain(sent), /storyContext/); assert.doesNotMatch(plain(reacted), /story"/);
  assert.equal(codec.encodeText(replyAt, 'Count me in').equals(sent), true, 'the default argument is no story');
  assert.equal(codec.encodeReaction(reactAt, storyAt, mara, heart, false).equals(reacted), true, 'the default argument is no story');
});

test('MSGR-23.7 AC6: encodeText / encodeReaction refuse what the producers would reject', () => {
  for (const sc of [{ authorAci: upper, timestamp: storyAt }, { authorAci: 'nope', timestamp: storyAt }, { authorAci: mara, timestamp: -1 }, { authorAci: mara, timestamp: 1.5 }, { authorAci: mara, timestamp: '1' }]) {
    assert.throws(() => text(sc), /text refused/, JSON.stringify(sc));
  }
  assert.throws(() => codec.encodeReaction(reactAt, storyAt, mara, heart, false, 'yes'), /reaction refused/);
  assert.throws(() => codec.encodeReaction(reactAt, storyAt, upper, heart, false, true), /reaction refused/);
});

test('MSGR-23.7 AC6: the text vector is byte-identical to the producer\'s copy (msgr-android docs/content-schema.md)', (t) => {
  const candidates = ['../msgr-android/docs/content-schema.md', '../../msgr-android/docs/content-schema.md'].map((p) => new URL(`../${p}`, import.meta.url));
  const found = candidates.find((u) => existsSync(u));
  if (!found) { t.skip('the msgr-android checkout is not beside this repo (named: byte parity checked where the workspace has it)'); return; }
  const android = vectorsOf(readFileSync(found, 'utf8'));
  for (const name of names) {
    assert.ok(android.has(name), `Android publishes ${name}`);
    assert.equal(Buffer.compare(Buffer.from(vector(name).line, 'utf8'), Buffer.from(android.get(name).line, 'utf8')), 0, `${name} byte for byte`);
    assert.equal(vector(name).attrs, android.get(name).attrs, `${name} attributes`);
  }
});

test('MSGR-23.7 AC6: each vector is byte-identical to the retained iOS source (msgr-ios MSGR-23.6-IOS), without requiring a sibling checkout', () => {
  const bytes = readFileSync(new URL(`../${ios.snapshot}`, import.meta.url));
  assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), ios.blob, 'the retained schema is the exact iOS Git blob (msgr-ios 2a1a5179)');
  // iOS writes each vector as "### <title> (<name>)", "Padded length: N bytes." and a plain ```json block.
  const found = new Map([...bytes.toString('utf8').matchAll(/### [^\n]*\((story-reply|story-reaction)\)\n\nPadded length: (\d+) bytes\.\n\n```json\n([^\n]*)\n```/g)].map((m) => [m[1], { padded: Number(m[2]), line: m[3] }]));
  assert.deepEqual([...found.keys()].sort(), [...names].sort());
  for (const name of names) {
    assert.equal(found.get(name).padded, 320, `${name} iOS padded length`);
    assert.equal(Buffer.compare(Buffer.from(vector(name).line, 'utf8'), Buffer.from(found.get(name).line, 'utf8')), 0, `${name} iOS byte for byte`);
  }
});

test('MSGR-23.7 AC6: the contract record declares text.storyContext and reaction.story with their vectors; its capabilities are the registry\'s', () => {
  const source = read('contracts/msgr-23-7-desktop.yaml'), record = parseYamlSubset(source.replace(/^exposes: \[\]$/m, ''));
  assert.equal(record.key, 'MSGR-23.7-DESKTOP'); assert.match(source, /^exposes: \[\]$/m);
  assert.deepEqual(record.exposedSurface.capabilities, ['stories.reply', 'stories.react']);
  for (const channel of record.exposedSurface.capabilities) assert.ok(Object.hasOwn(capabilities, channel), `${channel} is in the registry`);
  assert.equal(record.exposedSurface.registrationApi, false); assert.equal(record.exposedSurface.recoveryKeyApi, false);
  const [textDoc, reactionDoc] = record.dependsOn;
  assert.equal(textDoc.name, 'content-document-text-story-context'); assert.equal(reactionDoc.name, 'content-document-reaction-story');
  const strip = (prefix, wire) => Object.keys(wire).map((k) => k.replace(new RegExp(`^${prefix}\\.`), ''));
  for (const field of strip('text', codec.storyContextWire)) assert.ok(textDoc.requires.fields.includes(field), `text field ${field}`);
  for (const field of strip('reaction', codec.reactionStoryWire)) assert.ok(reactionDoc.requires.fields.includes(field), `reaction field ${field}`);
  assert.deepEqual(codec.storyContextOptional, ['text.storyContext']); assert.deepEqual(codec.reactionStoryOptional, ['reaction.story']);
  assert.deepEqual(textDoc.requires.vectors, ['story-reply']); assert.deepEqual(reactionDoc.requires.vectors, ['story-reaction']);
  for (const name of [...textDoc.requires.vectors, ...reactionDoc.requires.vectors]) assert.ok(schema.has(name), `${name} is checked in to docs/content-schema.md`);
  assert.match(record.sendSide.vectors, /story-reply \(bytes=162 padded=320\).*story-reaction \(bytes=185 padded=320\)/);
  assert.match(record.sendSide.envelope, /NEVER takes the group sender-key path/);
  assert.match(record.deferredObservations, /NOT established here: a live phone round trip/);
});
