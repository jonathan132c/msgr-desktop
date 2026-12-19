// MSGR-23.21-DESKTOP (tests named MSGR-23.21): posting a story PHOTO / VIDEO in the MAIN process, through the production dispatcher,
// story-media-pick.ts (the OS dialog, the sanitize, the 30 s probe), stories-post.ts, attachments.ts (ONE upload) and messages.ts storyLane()
// over real libsignal peers, to a relay and an object store faked only at their HTTPS edges (fixtures/stories/post-harness.mjs mediaPost).
// The retained MSGR-23.19 own-copy behaviour (six media stories post and their own copies expire) is re-proved on the pick path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { storyMediaRef } from '../dist/main/stories.js';
import { pad } from '../dist/main/sync-codec.js';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { peerOpen, plaintextOf } from './fixtures/attachments/harness.mjs';
import { jpegFixture, metadataIn } from './fixtures/attachments/exif-fixtures.mjs';
import { alice, dora, erin, fay, gus, mediaPost } from './fixtures/stories/post-harness.mjs';

const failedNote = "Couldn't post. Check your connection.";
const uploadUrls = (m) => m.a.routeCalls.filter((c) => c.path === '/v1/attachments/upload-url').length;
const signedPuts = (m) => m.a.store.calls.filter((c) => c.method === 'PUT').length;
const photo = async (m, name) => { const picked = await m.pick.pick('photo', jpegFixture({ metadata: true }), name); assert.equal(picked.state, 'picked'); return picked.ref; };
const pointerOf = (doc) => { const { attachmentId, key, digest, nonce, size } = doc.attachment; return { attachmentId, key, digest, nonce, size }; };

test('MSGR-23.21 AC3: a picked image to My story with three accepted recipients uploads once and every device envelope carries the same pointer', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'one.jpg');
    assert.deepEqual(await m.post({ ref, caption: 'Tonight' }), { schemaVersion: 1, state: 'posted', note: '' });
    assert.equal(uploadUrls(m), 1, 'ONE POST /v1/attachments/upload-url'); assert.equal(signedPuts(m), 1, 'ONE signed PUT');
    for (const aci of [alice, erin, fay]) assert.ok(m.storyPuts(aci).some((p) => p.status === 200), `${aci} reached`);
    for (const aci of [gus, dora, m.f.h.ctx.aci]) assert.deepEqual(m.storyPuts(aci), [], `${aci} never addressed (blocked, pending, this account)`);
    const seen = [];
    for (const [aci, n] of [[alice, 1], [alice, 2], [erin, 1], [fay, 1]]) {
      const docs = await m.stories(aci, n);
      assert.equal(docs.length, 1, `${aci}.${n} decrypts exactly one story`); seen.push(docs[0]);
    }
    assert.equal(seen.length, 4, 'four recipient devices');
    for (const doc of seen) { assert.equal(doc.kind, 'story'); assert.equal(doc.caption, 'Tonight'); assert.deepEqual(pointerOf(doc), pointerOf(seen[0]), 'the SAME pointer to every device'); }
    assert.deepEqual(Object.keys(seen[0].attachment), ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'viewOnce', 'width', 'height'], 'the vector\'s pointer order, no fileName');
    assert.equal(seen[0].attachment.contentType, 'image/jpeg'); assert.deepEqual([seen[0].attachment.width, seen[0].attachment.height], [16, 16]);
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC2: a picked GPS-EXIF JPEG uploads with no location and the document carries an attachment and no text', async () => {
  const m = await mediaPost();
  try {
    const original = jpegFixture({ metadata: true });
    assert.ok(metadataIn(original).length > 0, 'positive control: the original carries location and camera bytes');
    const ref = await photo(m, 'IMG_secret_name.jpg');
    assert.equal((await m.post({ ref })).state, 'posted');
    const [doc] = await m.stories(alice, 1);
    assert.ok(doc.attachment && doc.text === undefined, 'an attachment story, never a text one');
    const raw = JSON.stringify(doc);
    for (const absent of ['"text"', '"fileName"', 'IMG_secret_name', 'caption']) assert.equal(raw.includes(absent), false, `${absent} is not in the document`);
    // The ciphertext that reached the object store opens, under the pointer's own key, to bytes with NO metadata.
    const put = m.a.store.calls.find((c) => c.method === 'PUT');
    const plain = peerOpen(Buffer.from(doc.attachment.key, 'base64'), Buffer.from(doc.attachment.nonce, 'base64'), put.body);
    assert.deepEqual(metadataIn(plain), [], 'the uploaded image holds no EXIF / GPS / XMP');
    assert.equal(plain.length, doc.attachment.size);
    for (const p of m.storyPuts(alice)) assert.ok(p.body.messages.every((item) => item.type === 'story'), 'envelope type story');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC4: a caption of 201 code units is refused by the dispatcher and by the poster, with no upload; a blank caption is omitted', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'cap.jpg');
    const long = 'a'.repeat(201);
    await assert.rejects(m.call('stories.postMedia', { ref, audience: 'my-story', caption: long }), /capability refused/, 'the dispatcher bounds the caption');
    assert.equal(await m.poster.postMedia({ ref, audience: 'my-story', caption: long }), 'refused', 'and the poster re-validates it');
    assert.equal(await m.poster.postMedia({ ref, audience: 'my-story', caption: undefined }), 'refused');
    assert.equal(uploadUrls(m), 0, 'no upload');
    assert.equal((await m.post({ ref, caption: '   ' })).state, 'posted');
    assert.equal(JSON.stringify((await m.stories(erin))[0]).includes('caption'), false, 'a blank caption is omitted');
    const ref2 = await photo(m, 'cap2.jpg');
    // The renderer sends its caption trimmed; the poster trims again, so padding never counts toward the 200.
    assert.equal(await m.poster.postMedia({ ref: ref2, audience: 'my-story', caption: `  ${'b'.repeat(198)}  ` }), 'posted', 'exactly 198 after trimming');
    await m.f.settled('direct poster call');
    assert.equal((await m.stories(fay)).at(-1).caption, 'b'.repeat(198));
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 R11: a ref staged through attachments.begin / append is refused by stories.postMedia with no upload (the dialog and the 30 s rule cannot be skipped)', async () => {
  const m = await mediaPost();
  try {
    const plain = plaintextOf(512);
    const opened = await m.a.call('attachments.begin', { name: 'long.mp4', type: 'video/mp4', size: plain.length });
    await m.a.call('attachments.append', { ref: opened.ref, bytes: plain.toString('base64') });
    assert.deepEqual(await m.post({ ref: opened.ref }), { schemaVersion: 1, state: 'refused', note: '' });
    assert.equal(uploadUrls(m), 0, 'nothing was uploaded'); assert.equal(m.f.puts(alice).filter((p) => p.body.messages.some((x) => x.type === 'story')).length, 0);
    assert.equal((await m.post({ ref: 'e'.repeat(32) })).state, 'refused', 'an unknown ref too');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC5: a relay refusal keeps the pending media and caption; the retry reuses the upload and the timestamp and posts to the unreached only', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'retry.jpg');
    m.refuse.set(erin, 503);
    assert.deepEqual(await m.post({ ref, caption: 'Moving boxes' }), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.equal(m.storyPuts(erin).at(-1).status, 503);
    const reached = Object.fromEntries([alice, fay].map((aci) => [aci, m.storyPuts(aci).length]));
    m.refuse.delete(erin);
    assert.deepEqual(await m.post({ ref, caption: 'Moving boxes' }), { schemaVersion: 1, state: 'posted', note: '' });
    assert.equal(uploadUrls(m), 1, 'the upload was reused'); assert.equal(signedPuts(m), 1);
    for (const aci of [alice, fay]) assert.equal(m.storyPuts(aci).length, reached[aci], `${aci} was reached: nothing sent twice`);
    const stamps = [];
    for (const [aci, n] of [[alice, 1], [erin, 1], [fay, 1]]) { const [doc] = await m.stories(aci, n); stamps.push(doc.timestamp); assert.equal(doc.caption, 'Moving boxes'); }
    assert.equal(new Set(stamps).size, 1, 'every recipient decrypts the SAME timestamp');
    assert.equal(m.f.stories.stored().filter((s) => s.attachment).at(-1).caption, 'Moving boxes', 'the own copy keeps the caption');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC5: the same pick with another caption is a NEW story (new timestamp, everyone again) over the SAME upload', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'edit.jpg');
    m.refuse.set(erin, 503);
    assert.equal((await m.post({ ref, caption: 'First words' })).state, 'failed');
    m.refuse.delete(erin);
    assert.equal((await m.post({ ref, caption: 'Second words' })).state, 'posted');
    assert.equal(uploadUrls(m), 1, 'no second upload');
    const docs = await m.stories(alice, 1);
    assert.deepEqual(docs.map((d) => d.caption), ['First words', 'Second words'], 'Alice got both stories');
    assert.ok(docs[1].timestamp > docs[0].timestamp, 'the changed caption is a new post with a later timestamp');
    assert.equal((await m.stories(erin)).length, 1, 'Erin only ever got the second');
    assert.deepEqual(pointerOf(docs[0]), pointerOf(docs[1]), 'both carry the one upload');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC5: an UPLOAD failure and an ENVELOPE failure are distinct: the retry re-uploads after the first and never after the second', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'upload.jpg');
    m.a.store.faults.put.push('refuse');
    assert.deepEqual(await m.post({ ref, caption: 'x' }), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.equal(uploadUrls(m), 1); assert.deepEqual(m.storyPuts(alice), [], 'nothing was sent: there was no pointer');
    assert.equal((await m.post({ ref, caption: 'x' })).state, 'posted', 'the staged pick survived its failed upload');
    assert.equal(uploadUrls(m), 2, 'the retry minted a fresh upload');
    assert.equal((await m.stories(alice, 1)).length, 1);
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC5: a send stalled past storySendDeadlineMs fails; poster.clear() drops the pending post, so a retry does not resume it', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'stall.jpg');
    m.stall.add(erin);
    const posting = m.post({ ref, caption: 'late' });
    await m.armed();
    m.expire();
    assert.equal((await posting).state, 'failed', 'a stalled recipient is failed at the deadline');
    assert.ok(m.storyPuts(alice).some((p) => p.status === 200) && m.storyPuts(fay).some((p) => p.status === 200), 'the others were reached');
    assert.deepEqual(m.storyPuts(erin), [], 'nothing reached Erin');
    m.stall.clear();
    await m.poster.clear();
    const reached = m.storyPuts(alice).length;
    assert.equal((await m.post({ ref, caption: 'late' })).state, 'failed', 'with the pending post dropped there is no upload left to resume');
    assert.equal(m.storyPuts(alice).length, reached, 'Alice was not sent a second copy');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC7: a 409 device mismatch refreshes Alice\'s devices, re-sends one envelope per current device with the same pointer and does not upload again', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'devices.jpg');
    assert.equal((await m.post({ ref })).state, 'posted');
    assert.deepEqual(m.storyPuts(alice).map((p) => p.status), [409, 200], 'this computer knew one of Alice\'s two devices: 409 (missing device 2), then the corrected re-send');
    assert.deepEqual(m.storyPuts(alice)[1].body.messages.map((x) => [x.destinationDeviceId, x.type]), [[1, 'story'], [2, 'story']], 'one story item per current device');
    assert.equal(uploadUrls(m), 1); assert.equal(signedPuts(m), 1, 'the correction never re-uploaded');
    const first = (await m.stories(alice, 1))[0], second = (await m.stories(alice, 2))[0];
    assert.deepEqual(pointerOf(first), pointerOf(second), 'both devices decrypt the one pointer');
    assert.equal(first.caption, undefined);
    // A THIRD device appears at the relay: the next post is corrected again, still ONE upload for its own pick.
    const third = peerDevice({ aci: alice, deviceId: 3, identity: m.f.device(alice, 1).identity, registrationId: 4242 });
    m.f.accounts.set(alice, [m.f.device(alice, 1), m.f.device(alice, 2), third]);
    const before = m.storyPuts(alice).length, next = await photo(m, 'devices-2.jpg');
    assert.equal((await m.post({ ref: next })).state, 'posted');
    const sent = m.storyPuts(alice).slice(before);
    assert.deepEqual(sent.map((p) => p.status), [409, 200]);
    assert.deepEqual(sent[1].body.messages.map((x) => x.destinationDeviceId), [1, 2, 3]);
    assert.equal(uploadUrls(m), 2, 'one upload per pick, however many corrections');
    const everyDevice = [];
    for (const n of [1, 2, 3]) { const docs = await m.stories(alice, n); assert.equal(docs.length, 1, `device ${n} decrypts the second story`); everyDevice.push(docs[0]); }
    for (const doc of everyDevice) assert.deepEqual(pointerOf(doc), pointerOf(everyDevice[0]), 'the same pointer on all three devices');
    assert.notEqual(pointerOf(everyDevice[0]).attachmentId, pointerOf(first).attachmentId, 'a new pick is a new upload');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 AC7: a 410 stale device is re-sealed under a fresh session and the pointer re-sent without a second upload', async () => {
  const m = await mediaPost();
  try {
    assert.equal((await m.post({ ref: await photo(m, 'one.jpg') })).state, 'posted');
    const reborn = peerDevice({ aci: fay, deviceId: 1, identity: m.f.device(fay).identity, registrationId: 9001 }), before = m.storyPuts(fay).length;
    m.f.accounts.set(fay, [reborn]);
    const uploads = uploadUrls(m);
    assert.equal((await m.post({ ref: await photo(m, 'two.jpg'), caption: 'Second' })).state, 'posted');
    assert.deepEqual(m.storyPuts(fay).slice(before).map((p) => p.status), [410, 200]);
    assert.equal(uploadUrls(m), uploads + 1, 'one upload for the second pick');
    const docs = await m.f.reads(reborn);
    assert.equal(docs.length, 1); assert.equal(JSON.parse(docs[0].text).caption, 'Second');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21 R6: six media stories post and their protected own copies expire', async () => {
  const m = await mediaPost();
  const { a, f } = m;
  try {
    for (let index = 0; index < 6; index++) {
      const picked = await m.pick.pick('video', plaintextOf(512), `clip-${index}.mp4`);
      assert.equal(picked.state, 'picked');
      assert.equal((await m.post({ ref: picked.ref, caption: index === 0 ? 'first' : '' })).state, 'posted');
    }
    const docs = (await f.reads(f.device(alice, 1))).filter((doc) => doc.type === 'story');
    assert.equal(docs.length, 6);
    const posted = f.stories.stored();
    assert.equal(posted.length, 6);
    assert.deepEqual(f.stories.list(), [], 'the composer owns My story; no own duplicate appears in the contacts list');
    const displayed = await m.call('stories.ownMedia', { index: 0, includeMedia: true });
    assert.equal(displayed.count, 6); assert.equal(displayed.state, 'ready'); assert.equal(displayed.mime, 'video/mp4'); assert.equal(displayed.kind, 'media');
    assert.deepEqual(Buffer.from(displayed.bytes), plaintextOf(512));
    a.protection.screenLocked(true);
    assert.equal((await m.call('stories.ownMedia', { index: 0, includeMedia: true })).state, 'protected');
    f.advance(86_400_006);
    await f.stories.sweep();
    assert.deepEqual(f.stories.stored(), []);
    assert.equal(await f.h.store().getAttachment(storyMediaRef(f.h.ctx.aci, posted[0].timestamp)), undefined);
  } finally { await m.cleanup(); }
});

test('MSGR-23.21: a posted pick is spent (its ref is no longer owned) and a group audience is still refused before any upload', async () => {
  const m = await mediaPost();
  try {
    const ref = await photo(m, 'spent.jpg');
    assert.equal(await m.poster.postMedia({ ref, audience: `group-${'ab'.repeat(16)}`, caption: '' }), 'refused', 'a group is not offered');
    assert.equal(uploadUrls(m), 0);
    assert.equal((await m.post({ ref })).state, 'posted');
    assert.equal(m.pick.service.owns(ref), false, 'the poster released it');
    assert.equal((await m.post({ ref })).state, 'refused', 'a replayed ref is refused');
    assert.equal(m.storyPuts(erin).filter((p) => p.status === 200).length, 1, 'no second story');
  } finally { await m.cleanup(); }
});

test('MSGR-23.21: encodeMediaStory\'s document is what a recipient\'s own codec reads as a story with an attachment and the caption', async () => {
  const m = await mediaPost();
  try {
    assert.equal((await m.post({ ref: await photo(m, 'codec.jpg'), caption: 'Tonight' })).state, 'posted');
    const [raw] = (await m.f.reads(m.f.device(erin))).filter((d) => d.type === 'story');
    const read = decodePeerDocument(pad(Buffer.from(raw.text, 'utf8')));
    assert.equal(read.kind, 'story'); assert.equal(read.text, null); assert.equal(read.caption, 'Tonight'); assert.equal(read.groupId, null);
    assert.equal(read.attachment.contentType, 'image/jpeg'); assert.equal(read.attachment.fileName, null);
    assert.equal((await readFile(new URL('../src/main/stories-post.ts', import.meta.url), 'utf8')).includes('fileName'), false);
  } finally { await m.cleanup(); }
});
