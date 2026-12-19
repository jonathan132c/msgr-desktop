// MSGR-23.21-DESKTOP (tests named MSGR-23.21): the photo / video story as this computer WRITES it, pinned to the producer's vector and to the
// contract records; plus the no-log guard over the whole pick -> post -> refusal -> retry flow. The vector lives in docs/content-schema.md
// (copied verbatim from msgr-android, MSGR-23.2-ANDROID, and byte-identical to the retained iOS candidate: test/story-contract.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as codec from '../dist/main/messages-codec.js';
import { capabilities } from '../dist/main/security.js';
import * as storiesSecurity from '../dist/main/stories-security.js';
import { pad, unpad } from '../dist/main/sync-codec.js';
import { gps, jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { marker, plaintextOf } from './fixtures/attachments/harness.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { erin, mediaPost } from './fixtures/stories/post-harness.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const vectorLine = (name) => { const m = read('docs/content-schema.md').match(new RegExp(`\`\`\`json vector=${name} ([^\\n]*)\\n([^\\n]*)\\n\`\`\``)); assert.ok(m, `${name} is in docs/content-schema.md`); return { attrs: m[1], line: m[2] }; };
const record = (file) => parseYamlSubset(read(file).replace(/^exposes: \[\]$/m, ''));
/** The vector's pointer as the AttachmentFile the codec takes. */
const fileOf = (pointer) => ({ attachmentId: pointer.attachmentId, contentType: pointer.contentType, digest: Buffer.from(pointer.digest, 'base64'), key: Buffer.from(pointer.key, 'base64'),
  nonce: Buffer.from(pointer.nonce, 'base64'), size: pointer.size, viewOnce: pointer.viewOnce, fileName: null, width: pointer.width ?? null, height: pointer.height ?? null, duration: null });
const vector = JSON.parse(vectorLine('story-photo-group').line);
const emit = (doc) => JSON.parse(unpad(doc).toString('utf8'));

test('MSGR-23.21 AC6: encodeMediaStory reproduces the story-photo-group vector byte for byte, and decodes through the producer\'s own reading rules', () => {
  const { attrs, line } = vectorLine('story-photo-group');
  assert.equal(attrs, 'bytes=406 padded=480');
  const encoded = codec.encodeMediaStory(vector.timestamp, fileOf(vector.attachment), { caption: vector.caption, groupId: vector.groupId });
  assert.equal(Buffer.compare(encoded, pad(Buffer.from(line, 'utf8'))), 0, 'byte for byte, padded');
  assert.equal(unpad(encoded).length, 406); assert.equal(encoded.length, 480);
  assert.equal(unpad(encoded).toString('utf8'), line, 'the producer\'s field order, not canonicalJson\'s sorted keys');
  assert.deepEqual(Object.keys(JSON.parse(line).attachment), ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'viewOnce', 'width', 'height']);
  const read_ = codec.decodePeerDocument(encoded);
  assert.equal(read_.kind, 'story'); assert.equal(read_.text, null); assert.equal(read_.caption, 'Tonight'); assert.equal(read_.groupId, vector.groupId);
  assert.equal(read_.attachment.attachmentId, vector.attachment.attachmentId); assert.equal(read_.attachment.fileName, null);
  assert.deepEqual([read_.attachment.width, read_.attachment.height], [1080, 1920]);
  // Variants of the same writer: no group / no caption drop their keys, a blank caption is omitted, a video pointer carries no duration.
  const plain = emit(codec.encodeMediaStory(5, fileOf(vector.attachment)));
  assert.deepEqual(Object.keys(plain), ['v', 'kind', 'timestamp', 'attachment']);
  assert.deepEqual(Object.keys(emit(codec.encodeMediaStory(5, fileOf(vector.attachment), { caption: ' \n ' }))), ['v', 'kind', 'timestamp', 'attachment'], 'a blank caption is omitted');
  assert.deepEqual(Object.keys(emit(codec.encodeMediaStory(5, fileOf(vector.attachment), { caption: 'c' }))), ['v', 'kind', 'timestamp', 'attachment', 'caption']);
  const video = emit(codec.encodeMediaStory(5, { ...fileOf(vector.attachment), contentType: 'video/mp4', width: null, height: null, duration: 9000 }));
  assert.deepEqual(Object.keys(video.attachment), ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'viewOnce'], 'no duration and no size hints for a video');
  assert.equal(JSON.stringify(emit(codec.encodeMediaStory(5, { ...fileOf(vector.attachment), fileName: 'IMG_1234.jpg' }))).includes('IMG_1234'), false, 'no fileName is ever written');
});

test('MSGR-23.21 AC6: encodeMediaStory throws on anything a receiver would drop whole', () => {
  const file = fileOf(vector.attachment);
  for (const [name, fn] of [['a non image / video type', () => codec.encodeMediaStory(5, { ...file, contentType: 'application/pdf' })], ['viewOnce', () => codec.encodeMediaStory(5, { ...file, viewOnce: true })],
    ['a 201-unit caption', () => codec.encodeMediaStory(5, file, { caption: 'a'.repeat(201) })], ['a non-string caption', () => codec.encodeMediaStory(5, file, { caption: 7 })],
    ['a group id that is no lowercase uuid', () => codec.encodeMediaStory(5, file, { groupId: '5E1B8A3C-0D2F-4B6A-9C7E-1F2A3B4C5D6E' })], ['a bad timestamp', () => codec.encodeMediaStory(-1, file)],
    ['a short key', () => codec.encodeMediaStory(5, { ...file, key: Buffer.alloc(5) })]]) assert.throws(fn, undefined, name);
  assert.doesNotThrow(() => codec.encodeMediaStory(5, file, { caption: 'a'.repeat(200) }), 'exactly 200 is fine');
  assert.equal(codec.maxStoryCaptionLength, 200); assert.equal(storiesSecurity.maxStoryCaptionLength, 200, 'one constant, re-exported');
});

test('MSGR-23.21 AC6: the contract records still declare the story send side and its media variant, and own the three pick channels', () => {
  const text = record('contracts/msgr-23-20-desktop.yaml');
  assert.equal(text.sendSide.vector, 'story-text', 'the text send side is still declared');
  assert.deepEqual(text.exposedSurface.capabilities, ['stories.post']);
  const emitted = emit(codec.encodeMediaStory(1, fileOf(vector.attachment), { caption: 'c' }));
  assert.deepEqual(text.sendSide.mediaFieldOrder, Object.keys(emitted), 'the record\'s document order is the codec\'s');
  assert.deepEqual(text.sendSide.attachmentFieldOrder, Object.keys(emitted.attachment));
  assert.equal(text.sendSide.mediaVector, 'story-photo-group');
  assert.match(text.sendSide.mediaEncoding, /NO fileName/); assert.match(text.sendSide.mediaEncoding, /ONE upload/); assert.match(text.sendSide.mediaEncoding, /409/); assert.match(text.sendSide.mediaEncoding, /200 characters/);
  const own = record('contracts/msgr-23-21-desktop.yaml');
  assert.equal(own.key, 'MSGR-23.21-DESKTOP');
  assert.deepEqual(own.exposedSurface.capabilities, ['stories.pickMedia', 'stories.mediaPreview', 'stories.dropMedia']);
  assert.deepEqual(own.sendSide.mediaFieldOrder, [...text.sendSide.mediaFieldOrder, 'groupId']); assert.deepEqual(own.sendSide.attachmentFieldOrder, text.sendSide.attachmentFieldOrder);
  assert.equal(own.sendSide.vector, 'story-photo-group');
  assert.ok(own.dependsOn.some((d) => d.name === 'content-document-story' && d.requires.vectors.includes('story-photo-group')));
  assert.match(own.pick.video, /exactly 30000 ms is accepted/); assert.match(own.pick.ownership, /media\.owns/);
  assert.match(read('contracts/story-media-capabilities.yaml'), /stories\.postMedia \{ref, audience, caption\}/, 'the widening is recorded where postMedia is owned');
  // The registry carries exactly those channels with their reviewed shapes.
  assert.deepEqual(Object.keys(capabilities['stories.postMedia'].request), ['ref', 'audience', 'caption']);
  assert.deepEqual(Object.keys(capabilities['stories.pickMedia'].response), ['schemaVersion', 'state', 'ref', 'kind', 'note']);
  assert.deepEqual(Object.keys(capabilities['stories.mediaPreview'].response), ['schemaVersion', 'state', 'width', 'height', 'rgba']);
  assert.deepEqual(Object.keys(capabilities['stories.dropMedia'].request), ['ref']);
  assert.match(read('src/preload/preload.cjs'), /'stories\.pickMedia', 'stories\.mediaPreview', 'stories\.dropMedia'/, 'R8: the preload allowlist gains exactly the three');
});

test('MSGR-23.21 AC6: no log line carries attachment data, captions, names or keys, across pick, post, refusal and retry', async () => {
  const m = await mediaPost();
  const lines = [], saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args) => { lines.push(args.map(String).join(' ')); return true; };
  const spy = async (work) => {
    Object.assign(console, { log: capture, info: capture, warn: capture, error: capture, debug: capture }); process.stdout.write = capture; process.stderr.write = capture;
    try { await work(); } finally { Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug }); process.stdout.write = saved.out; process.stderr.write = saved.err; }
  };
  try {
    const secrets = ['Moving boxes', gps.make, gps.comment, gps.xmp, marker, 'Alice', 'Erin Vale', 'holiday-secret.jpg', 'secret-clip.mp4'];
    let ref;
    await spy(async () => {
      ref = (await m.pick.pick('photo', jpegFixture({ metadata: true }), 'holiday-secret.jpg')).ref;
      m.refuse.set(erin, 503);
      assert.equal((await m.post({ ref, caption: 'Moving boxes' })).state, 'failed');
      m.refuse.delete(erin);
      assert.equal((await m.post({ ref, caption: 'Moving boxes' })).state, 'posted');
      assert.equal((await m.pick.pick('video', plaintextOf(1024), 'secret-clip.mp4')).state, 'picked');
      assert.equal((await m.post({ ref: 'c'.repeat(32) })).state, 'refused');
    });
    const [doc] = await m.stories(erin, 1);
    secrets.push(doc.attachment.key, doc.attachment.digest, doc.attachment.nonce, doc.attachment.attachmentId);
    for (const secret of secrets) assert.equal(lines.some((line) => line.includes(secret)), false, `no log line carries ${secret.slice(0, 12)}`);
    // Positive control: the spy is not vacuous.
    const probe = []; const control = (...args) => { probe.push(args.join(' ')); return true; };
    const was = console.log; console.log = control; console.log(`leak ${marker}`); console.log = was;
    assert.ok(probe.some((line) => line.includes(marker)), 'a deliberate console.log of the marker IS caught');
  } finally { await m.cleanup(); }
});
