// MSGR-23.21-DESKTOP (tests named MSGR-23.21): posting a PHOTO or VIDEO story in the MAIN process, through the production dispatcher,
// story-media.ts, stories-post.ts postMedia, attachments.ts uploadStory (the MSGR-14.10 path over the fake object store), messages.ts
// storyLane() over real libsignal peers and delivery.ts sendNow, to a relay faked only at its HTTPS edge (fixtures/stories/media-harness.mjs).
// The same audience as the text-story suite: Alice (2 devices), Erin and Fay are the accepted recipients; Gus (blocked) and Dora (pending)
// are controls. Relay refusal, a refused upload, a stalled socket (the deadline on the injected timer), a 409 device mismatch and the wipe
// (reset()) are each their own case. The poster's own rules over a recording lane (no relay) close the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decodeFile } from '../dist/main/attachments-codec.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { gps, jpegFixture, metadataIn } from './fixtures/attachments/exif-fixtures.mjs';
import { peerOpen } from './fixtures/attachments/harness.mjs';
import { alice, dora, erin, fay, gus, mediaFixture } from './fixtures/stories/media-harness.mjs';
import { video } from './fixtures/stories/video-fixtures.mjs';

const postModule = await import('../dist/main/stories-post.js').catch(() => ({}));
const failedNote = "Couldn't post. Check your connection.";
const sha = (bytes) => createHash('sha256').update(bytes).digest('base64');
const using = async (options, body) => { const m = await mediaFixture(options); try { return await body(m); } finally { await m.cleanup(); } };
const photo = async (m, name = 'moving.jpg', bytes = jpegFixture()) => { const picked = await m.pick('photo', await m.file(name, bytes)); assert.equal(picked.state, 'picked'); return picked; };
const pointerOrder = ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'viewOnce', 'width', 'height'];
/** The object a story pointer names, opened as a receiver does: fetched by id, digest checked, then opened with the pointer's key. */
const opened = (m, pointer) => {
  const object = m.a.store.objects.get(pointer.attachmentId);
  assert.ok(object, 'the object exists at the pointer\'s id'); assert.equal(sha(object), pointer.digest, 'its digest verifies');
  return peerOpen(Buffer.from(pointer.key, 'base64'), Buffer.from(pointer.nonce, 'base64'), object);
};

test('MSGR-23.21 AC2: a picked JPEG with Exif GPS is uploaded with no location: the object at the pointer verifies, opens with the pointer key, and carries no Exif/GPS/XMP/IPTC/ICC/comment', async () => {
  await using({}, async (m) => {
    const original = jpegFixture();
    assert.ok(metadataIn(original).length > 0, 'the picked file DOES carry location');
    const picked = await photo(m, 'moving.jpg', original), sanitized = Buffer.from(m.storyMedia.take(picked.ref).bytes);
    assert.deepEqual(await m.post(picked.ref), { schemaVersion: 1, state: 'posted', note: '' });
    const [doc] = await m.storyDocs(m.f.device(alice, 1)), pointer = doc.attachment;
    // DOWNLOAD (the object exists and verifies), DECRYPT (the key opens it; a flipped key byte does not, with the object still present), CONTENT (no metadata).
    const plaintext = opened(m, pointer);
    const wrong = Buffer.from(pointer.key, 'base64'); wrong[0] ^= 1;
    assert.throws(() => peerOpen(wrong, Buffer.from(pointer.nonce, 'base64'), m.a.store.objects.get(pointer.attachmentId)), 'a wrong key throws while the object is present: a decrypt failure is not a missing upload');
    assert.deepEqual(metadataIn(plaintext), [], 'no Exif, GPS, XMP, IPTC, ICC or comment in the uploaded plaintext');
    for (const needle of [gps.make, gps.comment, 'Exif\0\0', 'http://ns.adobe.com/xap']) assert.equal(plaintext.includes(Buffer.from(needle, 'latin1')), false, needle);
    assert.deepEqual(plaintext, sanitized, 'the uploaded plaintext is exactly the picked, sanitized bytes (the second sanitize is idempotent)');
    assert.equal(pointer.size, plaintext.length); assert.equal(pointer.contentType, 'image/jpeg'); assert.equal(pointer.viewOnce, false);
    assert.deepEqual([pointer.width, pointer.height], [16, 16], 'dimensions recorded from the sanitized image');
    // (b) the document carries an attachment and no text: the producer's keys and pointer key order.
    assert.deepEqual(Object.keys(JSON.parse(doc.raw)), ['v', 'kind', 'timestamp', 'attachment']);
    assert.deepEqual(Object.keys(pointer), pointerOrder, 'no fileName (null), no duration (a photo), the producer\'s order');
    const read = decodePeerDocument(pad(Buffer.from(doc.raw, 'utf8')));
    assert.equal(read.kind, 'story'); assert.equal(read.text, null); assert.notEqual(read.attachment, null); assert.equal(read.caption, null);
    assert.equal(m.uploadUrlCalls()[0] && JSON.parse(m.uploadUrlCalls()[0].body).contentLength, m.a.store.objects.get(pointer.attachmentId).length, 'the upload slot was asked for the SEALED length');
    assert.equal(m.storyMedia.take(picked.ref), null, 'everyone reached: the held media is discarded');
  });
});

test('MSGR-23.21 AC3: a photo to My story with three accepted recipients is uploaded exactly once and every recipient device\'s story envelope carries the same pointer', async () => {
  await using({}, async (m) => {
    const picked = await photo(m), at = m.f.h.clock.now;
    assert.equal((await m.post(picked.ref)).state, 'posted');
    assert.equal(m.uploadUrlCalls().length, 1, 'ONE POST /v1/attachments/upload-url'); assert.equal(m.objectPuts().length, 1, 'ONE signed PUT'); assert.equal(m.objectGets().length, 0);
    assert.equal(m.uploadRefusal.attempts, 1);
    // Alice (two devices: this computer knows one, so the first PUT is a 409), Erin and Fay once; Gus (blocked), Dora (pending) never.
    assert.deepEqual(m.storyPuts(alice).map((p) => p.status), [409, 200]); assert.equal(m.storyPuts(erin).length, 1); assert.equal(m.storyPuts(fay).length, 1);
    for (const aci of [gus, dora]) assert.deepEqual(m.storyPuts(aci), [], `${aci} never addressed`);
    for (const aci of [alice, erin, fay]) for (const p of m.storyPuts(aci)) { assert.ok(p.body.messages.every((x) => x.type === 'story'), 'envelope type story, never message'); assert.equal(p.body.timestamp, at); }
    const docs = [];
    for (const device of [m.f.device(alice, 1), m.f.device(alice, 2), m.f.device(erin), m.f.device(fay)]) { const list = await m.storyDocs(device); assert.equal(list.length, 1, `${device.aci}.${device.deviceId} decrypts one story`); docs.push(list[0]); }
    for (const doc of docs) { assert.deepEqual(doc.attachment, docs[0].attachment, 'the SAME pointer for every recipient device'); assert.equal(doc.timestamp, at); }
    assert.equal(docs[0].attachment.attachmentId, [...m.a.store.objects.keys()][0], 'the pointer names the one stored object');
    // Uploaded, not stored here: no inbox/attachment record, no attachment blob in the encrypted store.
    assert.deepEqual(m.a.writes.filter((w) => w.kind === 'blob' || /^attachment\//.test(w.id ?? '')), []);
    for (const r of m.f.h.requests) assert.equal(String(r.body ?? '').includes(docs[0].attachment.key), false, 'the key is inside the sealed envelopes only');
  });
});

test('MSGR-23.21 AC3: a 409 device mismatch is corrected as for messages: Alice\'s second device receives the SAME pointer and the upload count stays one', async () => {
  await using({}, async (m) => {
    const picked = await photo(m);
    assert.equal((await m.post(picked.ref)).state, 'posted');
    assert.deepEqual(m.storyPuts(alice).map((p) => p.status), [409, 200]);
    assert.deepEqual(m.storyPuts(alice)[1].body.messages.map((x) => [x.destinationDeviceId, x.type]), [[1, 'story'], [2, 'story']], 're-sealed to ALL of Alice\'s devices');
    const [one] = await m.storyDocs(m.f.device(alice, 1)), [two] = await m.storyDocs(m.f.device(alice, 2));
    assert.deepEqual(one.attachment, two.attachment); assert.equal(m.uploadUrlCalls().length, 1); assert.equal(m.objectPuts().length, 1);
  });
});

test('MSGR-23.21 AC3: a 12 s video fans out as video/mp4 with its duration and size, uploaded once, byte-identical after the receiver opens it', async () => {
  await using({}, async (m) => {
    const bytes = video.s12(), picked = await m.pick('video', await m.file('clip.mp4', bytes));
    assert.equal(picked.state, 'picked');
    assert.equal((await m.post(picked.ref, { caption: 'Moving boxes' })).state, 'posted');
    assert.equal(m.uploadUrlCalls().length, 1); assert.equal(m.objectPuts().length, 1);
    for (const device of [m.f.device(alice, 1), m.f.device(alice, 2), m.f.device(erin), m.f.device(fay)]) {
      const [doc] = await m.storyDocs(device), p = doc.attachment;
      assert.deepEqual([p.contentType, p.duration, p.width, p.height, p.viewOnce, p.size, doc.caption], ['video/mp4', 12000, 1280, 720, false, bytes.length, 'Moving boxes']);
      assert.deepEqual(Object.keys(p), ['attachmentId', 'key', 'nonce', 'digest', 'size', 'contentType', 'duration', 'viewOnce', 'width', 'height']);
      assert.deepEqual(opened(m, p), bytes, 'a video is sealed as the file it is (a stream), never re-encoded');
      assert.deepEqual(Object.keys(JSON.parse(doc.raw)), ['v', 'kind', 'timestamp', 'attachment', 'caption']);
    }
  });
});

test('MSGR-23.21 AC3: a custom-list audience still resolves for media: only the list\'s members receive the story, the media is uploaded once', async () => {
  await using({}, async (m) => {
    const rows = [], count = (await m.call('stories.listCandidates', {})).count;
    for (let index = 0; index < count; index++) rows.push(await m.call('stories.listCandidate', { index }));
    const refs = rows.filter((r) => ['Alice Liddell', 'fay.11'].includes(r.name)).map((r) => r.ref);
    assert.equal(refs.length, 2, 'Alice and Fay are offered');
    const saved = await m.call('stories.createList', { name: 'Close friends', refs: refs.join(' ') });
    assert.equal(saved.state, 'saved');
    const picked = await photo(m);
    assert.equal((await m.post(picked.ref, { audience: saved.ref })).state, 'posted');
    for (const aci of [alice, fay]) assert.ok(m.storyPuts(aci).some((p) => p.status === 200), `${aci} reached`);
    for (const aci of [erin, gus, dora]) assert.deepEqual(m.storyPuts(aci), [], `${aci} is not on the list`);
    assert.equal(m.uploadUrlCalls().length, 1);
    const next = await photo(m, 'second.jpg');
    assert.equal((await m.post(next.ref, { audience: 'e'.repeat(32) })).state, 'refused', 'a list ref the main process does not know');
    assert.ok(m.storyMedia.take(next.ref), 'and the media is still held'); assert.equal(m.uploadUrlCalls().length, 1, 'nothing was uploaded for it');
  });
});

test('MSGR-23.21 AC5: the refused post answers failed with the note and keeps the uploaded pointer; the accepted retry reaches ONLY the unreached recipient with the same timestamp and no second upload', async () => {
  await using({}, async (m) => {
    const picked = await photo(m);
    m.refuse.set(alice, 503);
    assert.deepEqual(await m.post(picked.ref, { caption: 'Moving boxes' }), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.equal(m.storyPuts(alice).at(-1).status, 503); assert.equal(m.uploadUrlCalls().length, 1);
    const stage = m.storyMedia.take(picked.ref);
    assert.ok(stage && stage.file !== null, 'the media and its uploaded pointer are kept for the retry');
    const first = m.storyPuts(alice).at(-1).body.timestamp, counts = Object.fromEntries([erin, fay].map((aci) => [aci, m.storyPuts(aci).length]));
    m.f.h.clock.now += 5000; m.refuse.delete(alice);
    assert.deepEqual(await m.post(picked.ref, { caption: 'Moving boxes' }), { schemaVersion: 1, state: 'posted', note: '' });
    for (const aci of [erin, fay]) assert.equal(m.storyPuts(aci).length, counts[aci], `${aci} was reached the first time: nothing sent twice`);
    assert.equal(m.storyPuts(alice).at(-1).status, 200); assert.equal(m.storyPuts(alice).at(-1).body.timestamp, first, 'the retry reuses the post\'s timestamp');
    assert.equal(m.uploadUrlCalls().length, 1, 'no second upload'); assert.equal(m.objectPuts().length, 1);
    const [doc] = await m.storyDocs(m.f.device(erin));
    assert.equal(doc.caption, 'Moving boxes'); assert.equal(doc.timestamp, first);
    assert.equal(m.storyMedia.take(picked.ref), null, 'discarded once everyone was reached');
    // A changed caption is a new post (a new timestamp) to everyone, with nothing held to upload.
  });
});

test('MSGR-23.21 AC5: a refused UPLOAD answers failed with ZERO story sends and keeps the media; the retry uploads once and posts', async () => {
  await using({}, async (m) => {
    const picked = await photo(m);
    m.uploadRefusal.status = 503;
    assert.deepEqual(await m.post(picked.ref), { schemaVersion: 1, state: 'failed', note: failedNote });
    for (const aci of [alice, erin, fay]) assert.deepEqual(m.storyPuts(aci), [], 'nothing was sent');
    assert.equal(m.uploadRefusal.attempts, 1); assert.equal(m.objectPuts().length, 0);
    const stage = m.storyMedia.take(picked.ref);
    assert.ok(stage && stage.file === null, 'the media is held, with no pointer (nothing uploaded)');
    m.uploadRefusal.status = null;
    assert.equal((await m.post(picked.ref)).state, 'posted');
    assert.equal(m.uploadRefusal.attempts, 2); assert.equal(m.objectPuts().length, 1, 'the retry uploaded once');
    for (const aci of [alice, erin, fay]) assert.ok(m.storyPuts(aci).some((p) => p.status === 200), aci);
  });
});

test('MSGR-23.21 AC5: a stalled socket expires the send deadline on the injected timer: failed with the pointer kept; the retry does not re-upload and reaches only that recipient', async () => {
  await using({}, async (m) => {
    const picked = await photo(m);
    m.stall.add(erin);
    const pending = m.call('stories.postMedia', { media: picked.ref, caption: '', audience: 'my-story' });
    await m.untilTimer(erin);
    m.expire(erin);
    assert.deepEqual(await pending, { schemaVersion: 1, state: 'failed', note: failedNote });
    await m.f.settled('stalled post');
    assert.deepEqual(m.stalled, [erin]); assert.deepEqual(m.storyPuts(erin), [], 'the stalled send never reached the relay');
    for (const aci of [alice, fay]) assert.ok(m.storyPuts(aci).some((p) => p.status === 200), `${aci} was reached`);
    assert.ok(m.storyMedia.take(picked.ref)?.file, 'the pointer is kept'); const uploads = m.uploadUrlCalls().length;
    m.stall.delete(erin);
    const counts = [alice, fay].map((aci) => m.storyPuts(aci).length);
    assert.equal((await m.post(picked.ref)).state, 'posted');
    assert.equal(m.uploadUrlCalls().length, uploads, 'no re-upload'); assert.deepEqual([alice, fay].map((aci) => m.storyPuts(aci).length), counts, 'the reached recipients got nothing more');
    assert.equal(m.storyPuts(erin).at(-1).status, 200);
  });
});

test('MSGR-23.21 AC5: an explicit stop (the wipe\'s reset()) zeroes the held media and pointer; a post with the old ref is refused with nothing uploaded or sent', async () => {
  await using({}, async (m) => {
    const picked = await photo(m), stage = m.storyMedia.take(picked.ref);
    m.refuse.set(alice, 503); await m.post(picked.ref);
    const file = stage.file, key = file.key;
    m.storyMedia.reset();
    assert.ok(stage.bytes.every((b) => b === 0) && key.every((b) => b === 0), 'the bytes and the pointer\'s key are zeroed');
    const attempts = m.uploadRefusal.attempts, puts = m.f.puts(alice).length;
    assert.deepEqual(await m.post(picked.ref), { schemaVersion: 1, state: 'refused', note: '' });
    assert.equal(m.uploadRefusal.attempts, attempts); assert.equal(m.f.puts(alice).length, puts, 'nothing was requested or sent');
  });
});

test('MSGR-23.21 AC4: stories.postMedia refuses a 201-character caption whole, uploads nothing and sends nothing; a 200-character one posts', async () => {
  await using({}, async (m) => {
    const picked = await photo(m);
    await assert.rejects(m.post(picked.ref, { caption: 'x'.repeat(201) }), /capability refused/);
    assert.equal(m.uploadRefusal.attempts, 0); assert.ok(m.storyMedia.take(picked.ref), 'the media is still held');
    const poster = await m.poster.postMedia({ media: picked.ref, caption: 'x'.repeat(201), audience: 'my-story' });
    assert.equal(poster, 'refused', 'the poster itself re-validates (no request, no upload)');
    assert.equal(m.uploadRefusal.attempts, 0);
    assert.equal((await m.post(picked.ref, { caption: 'x'.repeat(200) })).state, 'posted');
    assert.equal((await m.storyDocs(m.f.device(fay)))[0].caption.length, 200);
  });
});

test('MSGR-23.21 AC6: no log line carries attachment bytes, the caption, a name, an aci, a key or the pointer', async () => {
  const lines = [], saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args) => { lines.push(args.map(String).join(' ')); return true; };
  const needles = ['Moving boxes', gps.make, gps.comment, 'Alice Liddell', 'Erin Vale', 'fay.11', alice, erin, fay, gus, dora, 'moving-garnet', 'clip-garnet'];
  await using({}, async (m) => {
    let pointer;
    try {
      Object.assign(console, { log: capture, info: capture, warn: capture, error: capture, debug: capture }); process.stdout.write = capture; process.stderr.write = capture;
      const a = await m.pick('photo', await m.file('moving-garnet.jpg', jpegFixture()));
      await m.pick('video', await m.file('long-garnet.mp4', video.s31()));
      m.refuse.set(erin, 503); await m.post(a.ref, { caption: 'Moving boxes' });                 // relay refused (and Alice's 409)
      m.refuse.delete(erin); await m.post(a.ref, { caption: 'Moving boxes' });                    // posted
      const b = await m.pick('video', await m.file('clip-garnet.mp4', video.s12()));
      m.uploadRefusal.status = 503; await m.post(b.ref, { caption: 'Moving boxes' });             // upload refused
      m.uploadRefusal.status = null; await m.post(b.ref, { caption: 'Moving boxes' });
      pointer = (await m.storyDocs(m.f.device(fay))).at(-1).attachment;
    } finally {
      Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug }); process.stdout.write = saved.out; process.stderr.write = saved.err;
    }
    needles.push(pointer.attachmentId, pointer.key, pointer.nonce, pointer.digest, Buffer.from(pointer.key, 'base64').toString('hex'), Buffer.from(pointer.digest, 'base64').toString('hex'), m.a.files);
  });
  for (const needle of needles) assert.deepEqual(lines.filter((line) => line.includes(needle)), [], `no log line carries ${needle.slice(0, 24)}`);
});

// The poster's own rules over a recording lane and stage (no relay, no libsignal): each a separate guarantee.
const pointerFile = () => decodeFile(JSON.parse(`{"attachmentId":"5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c","key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"IiIiIiIiIiIiIiIi","digest":"MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM=","size":48213,"contentType":"image/jpeg","viewOnce":false,"width":1080,"height":1920}`));
const rig = ({ members = [{ aci: alice, id: 'c1', row: { kind: 'direct', ref: 'a'.repeat(32) } }, { aci: erin, id: 'c2', row: { kind: 'direct', ref: 'b'.repeat(32) } }], answers = () => ({ kind: 'sent' }), uploads = () => ({ state: 'uploaded', file: pointerFile() }), media = true } = {}) => {
  const seals = [], sends = [], discarded = [], uploaded = [], store = { get: () => undefined, ids: () => [], put: async () => {} };
  const stage = { ref: 'c'.repeat(32), kind: 'photo', bytes: Buffer.alloc(8, 5), contentType: 'image/jpeg', width: 4, height: 4, durationMs: null, digest: 'd'.repeat(64), file: null };
  let held = true;
  const lane = Object.freeze({ seal: async (aci, doc) => { seals.push({ aci, doc: Buffer.from(doc), held: doc }); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async () => false, send: async (input) => { sends.push(input); return answers(input); } });
  let now = 1_800_000_000_000;
  const poster = postModule.createStoryPoster?.({ store: () => store, ownAci: () => '00000000-0000-4000-8000-0000000000ff', now: () => now, lane: () => lane, members: () => members, timer: () => () => {}, lists: () => null,
    media: () => (media ? { take: (ref) => (held && ref === stage.ref ? stage : null), remember: (ref, file) => { if (!held || ref !== stage.ref) return false; stage.file = file; return true; },
      discard: (ref) => { held = false; discarded.push(ref); return true; } } : null),
    upload: async (input) => { uploaded.push({ ...input, bytes: Buffer.from(input.bytes) }); return uploads(input); } }) ?? null;
  return { poster, seals, sends, discarded, uploaded, stage, tick: (ms) => { now += ms; } };
};
const input = (over = {}) => ({ media: 'c'.repeat(32), caption: '', audience: 'my-story', ...over });

test('MSGR-23.21 AC4: the poster re-validates the whole input: a 201-character caption, a bad ref or a bad audience is refused with no upload and no send; a blank caption is omitted', async () => {
  const r = rig();
  assert.equal(typeof r.poster?.postMedia, 'function', 'the poster exposes postMedia');
  for (const bad of [input({ caption: 'x'.repeat(201) }), input({ media: 'nope' }), input({ audience: 'friends' }), input({ caption: 7 }), null, 'c'.repeat(32)]) assert.equal(await r.poster.postMedia(bad), 'refused', JSON.stringify(bad)?.slice(0, 60));
  assert.deepEqual([r.uploaded.length, r.seals.length, r.sends.length], [0, 0, 0]);
  assert.equal(await r.poster.postMedia(input({ caption: '  \n ' })), 'posted');
  assert.equal(JSON.parse(r.seals[0].doc.toString('utf8').replace(/\0+$/, '')).caption, undefined, 'a blank caption is omitted from the document');
  assert.equal(await r.poster.postMedia(input()), 'refused', 'the media was discarded once posted: its ref is stale');
});

test('MSGR-23.21 AC3: the poster uploads ONCE however many recipients and retries, sends one document at the pending timestamp, and a changed caption is a new post that reuses the pointer', async () => {
  const r = rig({ answers: (send) => (send.destinationAci === erin ? { kind: 'unavailable' } : { kind: 'sent' }) });
  assert.equal(await r.poster.postMedia(input({ caption: 'Moving boxes' })), 'failed');
  assert.equal(r.uploaded.length, 1); assert.deepEqual(r.uploaded[0], { bytes: Buffer.alloc(8, 5), contentType: 'image/jpeg', durationMs: null, width: 4, height: 4 });
  const first = r.sends.find((s) => s.destinationAci === erin).timestamp;
  assert.deepEqual(r.discarded, [], 'a failed post keeps the media');
  r.tick(5000);
  assert.equal(await r.poster.postMedia(input({ caption: 'Moving boxes' })), 'failed');
  assert.equal(r.uploaded.length, 1, 'the retry did not upload again'); assert.equal(r.sends.filter((s) => s.destinationAci === alice).length, 1, 'Alice was reached once and not again');
  assert.equal(r.sends.filter((s) => s.destinationAci === erin).at(-1).timestamp, first, 'the identical retry reuses the timestamp');
  assert.equal(await r.poster.postMedia(input({ caption: 'A different caption' })), 'failed');
  assert.equal(r.uploaded.length, 1, 'the cached pointer serves the changed caption'); assert.notEqual(r.sends.filter((s) => s.destinationAci === erin).at(-1).timestamp, first, 'new content is a new post');
  const docs = r.seals.map((s) => JSON.parse(s.doc.toString('utf8').replace(/\0+$/, '')));
  assert.ok(docs.every((d) => d.attachment.attachmentId === '5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c' && d.attachment.fileName === undefined), 'the one pointer, no file name');
  assert.ok(r.seals.every((s) => s.held.every((b) => b === 0)), 'every document buffer is zeroed after use');
});

test('MSGR-23.21 AC3: no recipient is `posted` with nothing uploaded; an absent media or upload port, or no media of that ref, is never a silent posted', async () => {
  const none = rig({ members: [] });
  assert.equal(await none.poster.postMedia(input()), 'posted'); assert.deepEqual([none.uploaded.length, none.sends.length], [0, 0]); assert.deepEqual(none.discarded, ['c'.repeat(32)]);
  const absent = rig({ media: false });
  assert.equal(await absent.poster.postMedia(input()), 'unavailable', 'no media service');
  assert.equal(await rig().poster.postMedia(input({ media: 'e'.repeat(32) })), 'refused', 'a ref nothing holds');
  const noUpload = postModule.createStoryPoster?.({ store: () => ({ get: () => undefined, ids: () => [], put: async () => {} }), ownAci: () => 'x', now: () => 1, lane: () => ({}), members: () => [], timer: () => () => {}, lists: () => null,
    media: () => ({ take: () => ({}), remember: () => true, discard: () => true }) });
  assert.equal(await noUpload.postMedia(input()), 'unavailable', 'no upload port');
});

test('MSGR-23.21 AC5: every upload outcome is its own answer: refused, unavailable, failed, cancelled, a throw; a media discarded while it uploaded is refused and its pointer zeroed', async () => {
  for (const [state, want] of [['refused', 'refused'], ['unavailable', 'unavailable'], ['failed', 'failed'], ['cancelled', 'failed']]) {
    const r = rig({ uploads: () => ({ state }) });
    assert.equal(await r.poster.postMedia(input()), want, state); assert.equal(r.sends.length, 0, `${state}: nothing sent`); assert.deepEqual(r.discarded, []);
  }
  const threw = rig({ uploads: () => { throw new Error('/tmp/secret.jpg'); } });
  assert.equal(await threw.poster.postMedia(input()), 'failed'); assert.equal(threw.sends.length, 0);
  const file = pointerFile();
  const rigged = postModule.createStoryPoster?.({ store: () => ({ get: () => undefined, ids: () => [], put: async () => {} }), ownAci: () => 'z', now: () => 1,
    lane: () => ({ seal: async () => null, correct: async () => false, send: async () => ({ kind: 'sent' }) }),
    members: () => [{ aci: alice, id: 'c1', row: { kind: 'direct', ref: 'a'.repeat(32) } }], timer: () => () => {}, lists: () => null,
    media: () => ({ take: () => ({ ref: 'c'.repeat(32), bytes: Buffer.alloc(1), contentType: 'image/jpeg', width: 1, height: 1, durationMs: null, digest: 'd'.repeat(64), file: null }), remember: () => false, discard: () => true }),
    upload: async () => ({ state: 'uploaded', file }) });
  assert.equal(await rigged.postMedia(input()), 'refused'); assert.ok(file.key.every((b) => b === 0) && file.nonce.every((b) => b === 0), 'the unreferenced pointer was zeroed');
});

test('MSGR-23.21 AC6: stories-post.ts posts media through the SAME audience resolution and fan-out as text, and the media story never logs', async () => {
  const source = await readFile(new URL('../src/main/stories-post.ts', import.meta.url), 'utf8');
  assert.equal([...source.matchAll(/function resolveAudience\(/g)].length, 1); assert.equal([...source.matchAll(/function fanOut\(|async function fanOut\(/g)].length, 1);
  assert.equal([...source.matchAll(/resolveAudience\(store, own,/g)].length, 2, 'text and media both resolve through it');
  assert.doesNotMatch(source, /console\.|process\.std(?:out|err)/);
});
