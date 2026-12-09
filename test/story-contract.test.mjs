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
import { decodeFile } from '../dist/main/attachments-codec.js';
import { envelopeTypes } from '../dist/main/delivery-codec.js';
import * as codec from '../dist/main/messages-codec.js';
import { decodePeerDocument, storyBackgrounds, storyFonts, storyKind, storyOptional, storyWire } from '../dist/main/messages-codec.js';
import { canonicalJson, pad, unpad } from '../dist/main/sync-codec.js';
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

// MSGR-23.20-DESKTOP (tests named MSGR-23.20): the SEND side of the same kind. encodeStory is read through the module namespace so
// a pre-fix build (no such export) fails these assertions one by one instead of failing the whole file's import.
const story = { body: 'Rally at noon', background: '#3E6B14', font: 'display' };
test('MSGR-23.20: encodeStory reproduces the shared story-text vector byte for byte, in the producer\'s field order (not sorted keys)', () => {
  assert.equal(typeof codec.encodeStory, 'function', 'messages-codec.ts exports encodeStory');
  const { line } = vector('story-text'), expected = Buffer.from(line, 'utf8');
  const padded = codec.encodeStory(1767225600000, story, { caption: 'See you there', link: 'https://example.org/rally' });
  assert.equal(padded.length, 320); assert.deepEqual(padded, pad(expected));
  assert.equal(Buffer.compare(padded.subarray(0, 189), expected), 0, '189 bytes, the vector exactly');
  assert.notDeepEqual(padded, pad(Buffer.from(canonicalJson(JSON.parse(line)), 'utf8')), 'canonicalJson would sort the keys: the producer\'s order is kept');
  assert.deepEqual(decodePeerDocument(padded), decode(line), 'and reads back as the receive side reads the vector');
});

test('MSGR-23.20: the AC1 document (Moss, display, no caption or link) is the vector\'s shape without its optional fields', () => {
  assert.equal(typeof codec.encodeStory, 'function', 'messages-codec.ts exports encodeStory');
  const body = 'Moving day is Sunday. Pizza for anyone with a dolly.', padded = codec.encodeStory(1767225600123, { body, background: '#3E6B14', font: 'display' });
  const expected = Buffer.from(`{"v":1,"kind":"story","timestamp":1767225600123,"text":{"body":"${body}","background":"#3E6B14","font":"display"}}`, 'utf8');
  assert.deepEqual(padded, pad(expected));
  assert.deepEqual(decodePeerDocument(padded), { kind: 'story', timestamp: 1767225600123, text: { body, background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null, groupId: null });
});

test('MSGR-23.20: encodeStory refuses whatever a receiver would reject or the composer cannot send (blank / 701 characters, off-set background / font, non-https link, bad timestamp)', () => {
  assert.equal(codec.maxStoryBodyLength, 700);
  assert.ok(codec.encodeStory(1, { ...story, body: 'x'.repeat(700) }).length > 0, '700 characters is the bound, inclusive');
  for (const [name, args] of [['blank', [1, { ...story, body: '  \n ' }]], ['701', [1, { ...story, body: 'x'.repeat(701) }]], ['background', [1, { ...story, background: '#3e6b14' }]],
    ['font', [1, { ...story, font: 'serif' }]], ['http link', [1, story, { link: 'http://example.org' }]], ['not a url', [1, story, { link: 'example.org' }]],
    ['long link', [1, story, { link: `https://example.org/${'a'.repeat(2048)}` }]], ['timestamp', [-1, story]], ['caption', [1, story, { caption: 7 }]]]) {
    assert.throws(() => codec.encodeStory(...args), /story refused/, name);
  }
});

test('MSGR-23.20: the contract record declares the story send side against the docs/content-schema.md vector shared with MSGR-23.4, Android and iOS', () => {
  const text = read('contracts/msgr-23-20-desktop.yaml'), record = parseYamlSubset(text.replace(/^exposes: \[\]$/m, ''));
  assert.equal(record.key, 'MSGR-23.20-DESKTOP'); assert.match(text, /^exposes: \[\]$/m);
  assert.deepEqual(record.exposedSurface.capabilities, ['stories.post']);
  assert.equal(record.exposedSurface.registrationApi, false); assert.equal(record.exposedSurface.recoveryKeyApi, false);
  const [envelope, kind] = record.dependsOn;
  assert.deepEqual(envelope.requires.wire.type.enum, [...envelopeTypes]); assert.equal(kind.name, 'content-document-story');
  assert.deepEqual(kind.requires.fields, Object.keys(storyWire));
  assert.deepEqual(kind.requires.vectors, storyNames, 'the same four vectors: no fifth story vector is added');
  assert.deepEqual([...schema.keys()].filter((name) => name.startsWith('story-')), storyNames);
  // The declared order is the order encodeStory emits (read back from its bytes, every optional field present).
  const emitted = JSON.parse(unpad(codec.encodeStory(1, story, { caption: 'c', link: 'https://example.org' })).toString('utf8'));
  assert.deepEqual(record.sendSide.fieldOrder, Object.keys(emitted)); assert.deepEqual(record.sendSide.textFieldOrder, Object.keys(emitted.text));
  assert.equal(record.sendSide.vector, 'story-text');
  assert.match(record.sendSide.envelope, /envelope type story via delivery\.ts sendNow/);
  assert.match(record.sendSide.correction, /messages-policy\.ts correctDirectDevices/);
  assert.match(record.sendSide.audience, /stories\.ts myStoryAudience.*acceptedDirect/);
  assert.match(record.prerequisites.deferredObservations, /NOT established here: a live phone receiving a desktop-posted story/);
});

// MSGR-23.21-DESKTOP (tests named MSGR-23.21): the attachment variant of the same send side (a photo or video story). encodeStoryMedia is
// read through the module namespace so a pre-fix build (no such export) fails these assertions one by one instead of the whole file.
const photoGroup = () => JSON.parse(vector('story-photo-group').line);
const photoFile = () => decodeFile(photoGroup().attachment);
const groupId = '5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e';
test('MSGR-23.21 AC6: encodeStoryMedia reproduces the shared story-photo-group vector byte for byte (406 bytes, padded 480) in the producer\'s field order', () => {
  assert.equal(typeof codec.encodeStoryMedia, 'function', 'messages-codec.ts exports encodeStoryMedia');
  const { line } = vector('story-photo-group'), expected = Buffer.from(line, 'utf8');
  const file = photoFile();
  assert.ok(file, 'the vector\'s pointer decodes through the production decodeFile');
  const padded = codec.encodeStoryMedia(1767225600000, file, { caption: 'Tonight', groupId });
  assert.equal(padded.length, 480); assert.deepEqual(padded, pad(expected));
  assert.equal(Buffer.compare(padded.subarray(0, 406), expected), 0, '406 bytes, the vector exactly');
  assert.equal(padded.subarray(406).every((b) => b === 0), true, 'then 74 zero bytes');
  assert.notDeepEqual(padded, pad(Buffer.from(canonicalJson(JSON.parse(line)), 'utf8')), 'canonicalJson would sort the keys: the producer\'s order is kept');
  assert.deepEqual(decodePeerDocument(padded), decode(line), 'and reads back as the receive side reads the vector');
});

test('MSGR-23.21 AC6: a desktop photo story (no groupId, no caption) is the vector\'s shape and round-trips through decodePeerDocument', () => {
  assert.equal(typeof codec.encodeStoryMedia, 'function', 'messages-codec.ts exports encodeStoryMedia');
  const file = photoFile(), padded = codec.encodeStoryMedia(1767225600123, file);
  const keys = Object.keys(JSON.parse(unpad(padded).toString('utf8')));
  assert.deepEqual(keys, ['v', 'kind', 'timestamp', 'attachment'], 'an attachment and no text, caption or group');
  const doc = decodePeerDocument(padded);
  assert.equal(doc.kind, 'story'); assert.equal(doc.text, null); assert.equal(doc.caption, null); assert.equal(doc.groupId, null);
  assert.deepEqual(doc.attachment, file);
  // A pointer with the optional fields the desktop sets: no fileName, a video's duration, viewOnce false.
  const video = { ...file, contentType: 'video/mp4', fileName: null, duration: 12000, width: 1280, height: 720 };
  const pointer = JSON.parse(unpad(codec.encodeStoryMedia(5, video, { caption: 'Moving boxes' })).toString('utf8')).attachment;
  assert.deepEqual(Object.keys(pointer), ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'duration', 'viewOnce', 'width', 'height']);
  assert.equal(pointer.fileName, undefined);
});

test('MSGR-23.21 AC6: encodeStoryMedia refuses what a receiver would reject (a 201-character caption, a bad pointer, an unsafe groupId, a bad timestamp)', () => {
  assert.equal(typeof codec.encodeStoryMedia, 'function', 'messages-codec.ts exports encodeStoryMedia');
  assert.equal(codec.maxStoryCaptionLength, 200);
  const file = photoFile();
  assert.ok(codec.encodeStoryMedia(1, file, { caption: 'x'.repeat(200) }).length > 0, '200 characters is the bound, inclusive');
  const bad = { ...file };
  for (const [name, args] of [['201', [1, file, { caption: 'x'.repeat(201) }]], ['caption type', [1, file, { caption: 7 }]], ['groupId', [1, file, { groupId: 'a/b' }]],
    ['timestamp', [-1, file]], ['key', [1, { ...bad, key: Buffer.alloc(31) }]], ['nonce', [1, { ...bad, nonce: Buffer.alloc(11) }]], ['digest', [1, { ...bad, digest: Buffer.alloc(31) }]],
    ['attachmentId', [1, { ...bad, attachmentId: 'not-a-uuid' }]], ['size', [1, { ...bad, size: -1 }]], ['viewOnce', [1, { ...bad, viewOnce: 'no' }]]]) {
    assert.throws(() => codec.encodeStoryMedia(...args), /story refused|attachment refused/, name);
  }
});

test('MSGR-23.21 AC6: msgr-23-20-desktop.yaml still declares the story send side and now its attachment variant', () => {
  assert.equal(typeof codec.encodeStoryMedia, 'function', 'messages-codec.ts exports encodeStoryMedia');
  const text = read('contracts/msgr-23-20-desktop.yaml'), record = parseYamlSubset(text.replace(/^exposes: \[\]$/m, ''));
  // The existing MSGR-23.20 send-side declarations are unchanged.
  assert.equal(record.key, 'MSGR-23.20-DESKTOP'); assert.deepEqual(record.exposedSurface.capabilities, ['stories.post']);
  assert.deepEqual(record.sendSide.fieldOrder, ['v', 'kind', 'timestamp', 'text', 'caption', 'link']); assert.equal(record.sendSide.vector, 'story-text');
  // The attachment variant is exactly what encodeStoryMedia emits (every optional field present).
  const full = { ...photoFile(), fileName: 'a.jpg', duration: 1, width: 2, height: 3 };
  const emitted = JSON.parse(unpad(codec.encodeStoryMedia(1, full, { caption: 'c' })).toString('utf8'));
  assert.deepEqual(record.sendSide.attachmentFieldOrder, Object.keys(emitted)); assert.deepEqual(record.sendSide.pointerFieldOrder, Object.keys(emitted.attachment));
  assert.deepEqual(record.sendSide.pointerFieldOrder, [...codec.storyPointerOrder]);
  assert.equal(record.sendSide.attachmentVector, 'story-photo-group');
  assert.match(record.sendSide.attachmentEncoding, /encodeStoryMedia.*uploadStory.*the same pointer goes to every recipient device.*story-photo-group vector byte for byte \(406 bytes, padded 480\)/);
});

test('MSGR-23.21 AC6: msgr-23-21-desktop.yaml owns the three media channels and depends on the story document and envelope type exactly as the codecs read them', () => {
  const text = read('contracts/msgr-23-21-desktop.yaml'), record = parseYamlSubset(text.replace(/^exposes: \[\]$/m, ''));
  assert.equal(record.key, 'MSGR-23.21-DESKTOP'); assert.match(text, /^exposes: \[\]$/m);
  assert.deepEqual(record.exposedSurface.capabilities, ['stories.pickMedia', 'stories.discardMedia', 'stories.postMedia']);
  assert.equal(record.exposedSurface.registrationApi, false); assert.equal(record.exposedSurface.recoveryKeyApi, false);
  const [envelope, kind] = record.dependsOn;
  assert.deepEqual(envelope.requires.wire.type.enum, [...envelopeTypes]); assert.equal(kind.name, 'content-document-story');
  const top = kind.requires.fields.filter((f) => !f.startsWith('attachment.')), pointer = kind.requires.fields.filter((f) => f.startsWith('attachment.')).map((f) => f.slice('attachment.'.length));
  assert.deepEqual(top.filter((f) => !Object.keys(storyWire).includes(f)), [], 'every top-level field is a story field the codec reads');
  assert.deepEqual(pointer, [...codec.storyPointerOrder], 'the pointer fields are encodeStoryMedia\'s, in its order');
  assert.deepEqual(kind.requires.vectors, storyNames, 'no fifth story vector is added');
  assert.match(record.sendSide.document, /encodeStoryMedia.*the SAME pointer for every recipient device/);
  assert.match(record.sendSide.upload, /ONE upload per held media.*uploadStory/);
  assert.match(record.privacy.renderer, /no path, file name, byte, pointer or key crosses/);
  assert.match(record.prerequisites.deferredObservations, /NOT established here: a live phone receiving, downloading and playing a desktop-posted photo or video story/);
});
