// MSGR-23.4-DESKTOP (tests named MSGR-23.4): the story content kind as this computer reads it, pinned to the producer.
// The four vectors live in docs/content-schema.md (copied verbatim from msgr-android docs/content-schema.md, MSGR-23.2-ANDROID);
// each one is decoded here through the PRODUCTION codec (dist/main/messages-codec.js) after the production padding, and
// compared byte for byte with the retained MSGR-23.3-IOS candidate and, where present, the Android checkout. The iOS source
// is pinned by its Git blob ID, so its parity check also runs without a sibling checkout. The contract record's consumed fields,
// enums and vector names are pinned to the codec's exported constants and the delivery codec's envelope types.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { envelopeTypes } from '../dist/main/delivery-codec.js';
import { decodePeerDocument, storyBackgrounds, storyFonts, storyKind, storyOptional, storyWire } from '../dist/main/messages-codec.js';
import { canonicalJson, pad } from '../dist/main/sync-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** Every ```json vector=NAME ...``` block of a content-schema document: name -> {attrs, line}. */
const vectorsOf = (doc) => new Map([...doc.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const schema = vectorsOf(read('docs/content-schema.md'));
const storyNames = ['story-text', 'story-photo-group', 'story-text-and-attachment', 'story-http-link'];
const iosSource = Object.freeze({ repository: 'msgr-ios', revision: '7fcc168494953eebd2c161ab1f289753c650808b', path: 'docs/content-schema.md',
  blob: '9836bc9a9d16db9c823976d0de96b060cbb7b5d8', snapshot: 'test/fixtures/stories/ios-content-schema.md' });
const decode = (line) => decodePeerDocument(pad(Buffer.from(line, 'utf8')));
const vector = (name) => { const v = schema.get(name); assert.ok(v, `docs/content-schema.md carries vector ${name}`); return v; };

test('MSGR-23.4: docs/content-schema.md carries exactly the producer\'s four story vectors', () => {
  // MSGR-22.3-DESKTOP: the file also carries the typing-*-group vectors (message-contract.test.mjs pins those).
  assert.deepEqual([...schema.keys()].filter((name) => name.startsWith('story-')), storyNames);
  assert.equal(vector('story-text').attrs, 'bytes=189 padded=320');
  assert.equal(vector('story-photo-group').attrs, 'bytes=406 padded=480');
  for (const name of ['story-text-and-attachment', 'story-http-link']) assert.equal(vector(name).attrs, 'decode=unsupported kind=story');
});

test('MSGR-23.4: each vector is byte-identical to the producer\'s copy (msgr-android docs/content-schema.md)', (t) => {
  // The producer's checkout is a sibling of this repo in the workspace (the primary checkout or the lane's worktree); CI has none.
  const candidates = ['../msgr-android/docs/content-schema.md', '../../msgr-android/docs/content-schema.md'].map((p) => new URL(`../${p}`, import.meta.url));
  const found = candidates.find((u) => existsSync(u));
  if (!found) { t.skip('the msgr-android checkout is not beside this repo (named: byte parity checked where the workspace has it)'); return; }
  const producer = vectorsOf(readFileSync(found, 'utf8'));
  for (const name of storyNames) {
    assert.ok(producer.has(name), `the producer publishes ${name}`);
    assert.equal(Buffer.compare(Buffer.from(vector(name).line, 'utf8'), Buffer.from(producer.get(name).line, 'utf8')), 0, `${name} byte for byte`);
    assert.equal(vector(name).attrs, producer.get(name).attrs, `${name} attributes`);
  }
});

test('MSGR-23.4: each vector is byte-identical to the retained iOS candidate, without requiring a sibling checkout', () => {
  const bytes = readFileSync(new URL(`../${iosSource.snapshot}`, import.meta.url));
  const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(blob, iosSource.blob, 'the complete retained schema is the exact iOS Git blob, including its whitespace');
  const ios = vectorsOf(bytes.toString('utf8'));
  assert.deepEqual([...ios.keys()], storyNames);
  for (const name of storyNames) {
    assert.equal(Buffer.compare(Buffer.from(vector(name).line, 'utf8'), Buffer.from(ios.get(name).line, 'utf8')), 0, `${name} iOS byte for byte`);
    assert.equal(vector(name).attrs, ios.get(name).attrs, `${name} iOS attributes`);
  }
});

test('MSGR-23.4: story-text decodes to the expected record at its stated byte and padded lengths', () => {
  const { line } = vector('story-text'), bytes = Buffer.from(line, 'utf8');
  assert.equal(bytes.length, 189); assert.equal(pad(bytes).length, 320);
  assert.deepEqual(decode(line), { kind: 'story', timestamp: 1767225600000, text: { body: 'Rally at noon', background: '#3E6B14', font: 'display' },
    attachment: null, caption: 'See you there', link: 'https://example.org/rally', groupId: null });
  const canonical = Buffer.from(canonicalJson(JSON.parse(line)), 'utf8');
  assert.equal(canonical.length, 189); assert.equal(pad(canonical).length, 320);
  assert.deepEqual(decodePeerDocument(pad(canonical)), decode(line), 'canonical/padded round trip reads the same story');
});

test('MSGR-23.4: story-photo-group decodes with its one pointer, caption and groupId', () => {
  const { line } = vector('story-photo-group'), bytes = Buffer.from(line, 'utf8');
  assert.equal(bytes.length, 406); assert.equal(pad(bytes).length, 480);
  const doc = decode(line);
  assert.equal(doc.kind, 'story'); assert.equal(doc.timestamp, 1767225600000); assert.equal(doc.text, null);
  assert.equal(doc.caption, 'Tonight'); assert.equal(doc.link, null); assert.equal(doc.groupId, '5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e');
  const a = doc.attachment;
  assert.equal(a.attachmentId, '5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c'); assert.equal(a.contentType, 'image/jpeg'); assert.equal(a.size, 48213);
  assert.equal(a.viewOnce, false); assert.equal(a.width, 1080); assert.equal(a.height, 1920);
  assert.deepEqual([a.key.length, a.nonce.length, a.digest.length], [32, 12, 32]);
});

test('MSGR-23.4: story-text-and-attachment and story-http-link are rejected whole (decode to nothing)', () => {
  assert.equal(decode(vector('story-text-and-attachment').line), null);
  assert.equal(decode(vector('story-http-link').line), null);
  // The rejection is the story's, not the JSON's: the same document without the offending part decodes.
  const both = JSON.parse(vector('story-text-and-attachment').line), link = JSON.parse(vector('story-http-link').line);
  delete both.attachment; link.link.url = 'https://example.org';
  assert.equal(decode(JSON.stringify(both)).kind, 'story'); assert.equal(decode(JSON.stringify(link)).kind, 'story');
});

test('MSGR-23.4: every other producer rejection rule refuses the whole story (neither, off-set background / font, unsafe groupId, mistyped field)', () => {
  const base = JSON.parse(vector('story-text').line), with_ = (patch) => JSON.stringify({ ...base, ...patch });
  const neither = { ...base }; delete neither.text;
  for (const [name, doc] of [['neither', JSON.stringify(neither)], ['background', with_({ text: { ...base.text, background: '#3e6b14' } })],
    ['font', with_({ text: { ...base.text, font: 'serif' } })], ['groupId', with_({ groupId: '../group' })], ['groupId slash', with_({ groupId: 'group/child' })],
    ['caption', with_({ caption: 7 })], ['link', with_({ link: 'https://example.org' })], ['body', with_({ text: { ...base.text, body: 1 } })],
    ['timestamp', with_({ timestamp: '1767225600000' })], ['attachment', JSON.stringify({ ...neither, attachment: { attachmentId: 'x' } })]]) {
    assert.equal(decode(doc), null, name);
  }
  assert.deepEqual([...storyBackgrounds], ['#3E6B14', '#1F5F8B', '#6B3FA0', '#B4532A', '#1C2226', '#A8325E']);
  assert.deepEqual([...storyFonts], ['display', 'body', 'mono']);
});

test('MSGR-23.4: story groupId follows the producer groupKey path-segment rule, including case and length boundaries', () => {
  const base = JSON.parse(vector('story-text').line);
  for (const groupId of ['A', 'Tenants_Union-42', '5E1B8A3C-0D2F-4B6A-9C7E-1F2A3B4C5D6E', 'a'.repeat(128)]) {
    assert.equal(decode(JSON.stringify({ ...base, groupId })).groupId, groupId, 'safe group ids are read verbatim');
  }
  for (const groupId of ['', 'a'.repeat(129), 'group.name', 'group name', 'group\n', '%2F', 'é', null, 1]) {
    assert.equal(decode(JSON.stringify({ ...base, groupId })), null, 'an unsafe or mistyped group id refuses the whole story');
  }
});

test('MSGR-23.4: the contract record declares the story receive side with its vectors, as the codecs read it', () => {
  const text = read('contracts/msgr-23-4-desktop.yaml');
  const record = parseYamlSubset(text.replace(/^exposes: \[\]$/m, ''));
  assert.equal(record.key, 'MSGR-23.4-DESKTOP');
  assert.match(text, /^exposes: \[\]$/m);
  assert.deepEqual(record.exposedSurface.capabilities, ['stories.status', 'stories.list', 'stories.setEnabled']);
  const [envelope, story] = record.dependsOn;
  assert.equal(envelope.name, 'msgr-server-envelope-type-v1');
  assert.deepEqual(envelope.requires.wire.type.enum, [...envelopeTypes]);
  assert.equal(envelopeTypes.at(-1), 'story');
  assert.equal(story.name, 'content-document-story');
  assert.deepEqual(story.requires.fields, Object.keys(storyWire));
  assert.deepEqual(story.requires.vectors, storyNames);
  assert.deepEqual(record.vectors.ios, iosSource, 'the contract identifies the exact retained iOS source used by the parity check');
  for (const [field, name] of Object.entries(storyWire)) {
    const wire = story.requires.wire[field];
    assert.equal(wire.name, name, field); assert.equal(wire.nullable, false, field);
    assert.equal(wire.optional, storyOptional.includes(field), field);
  }
  assert.deepEqual(story.requires.wire.kind.enum, [storyKind]);
  assert.deepEqual(story.requires.wire['text.background'].enum, [...storyBackgrounds]);
  assert.deepEqual(story.requires.wire['text.font'].enum, [...storyFonts]);
  assert.match(record.receiveSide.storage, /PER STORY inbox\/story\/<authorAci>\.<timestamp> msgr-story\/1/);
  assert.match(record.receiveSide.expiry, /attachment-thumb.*BEFORE.*story record/);
});
