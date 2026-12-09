// MSGR-23.21-DESKTOP (tests named MSGR-23.21): picking a story's photo or video in the MAIN process, through the production dispatcher,
// story-media-boundary.ts, story-media.ts, attachment-ports.ts readPicked and media-decoder.ts over the media worker's own prepareMedia
// (fixtures/stories/media-harness.mjs; the OS dialog is the only fake: a scripted path or a cancel). Nothing here posts: the post path is
// test/story-media-post.test.mjs. Files are real temp files; videos are laid out by fixtures/stories/video-fixtures.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { electronDialogs } from '../dist/main/attachment-ports.js';
import { imageKind } from '../dist/main/media-decoder.js';
import { jpegFixture, metadataIn, pngFixture, tiffImage, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';
import { mediaFixture } from './fixtures/stories/media-harness.mjs';
import { mp4, video } from './fixtures/stories/video-fixtures.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const videoNote = 'Videos can be up to 30 seconds';
const none = (kind, state, note = '') => ({ schemaVersion: 1, state, kind, ref: '', note, width: 0, height: 0, rgba: '', seconds: 0 });
const using = async (options, body) => { const m = await mediaFixture(options); try { return await body(m); } finally { await m.cleanup(); } };

test('MSGR-23.21 AC1: stories.pickMedia runs the OS dialog in the main process and reads the file there; no path, name or byte crosses', async () => {
  await using({}, async (m) => {
    const bytes = jpegFixture(), path = await m.file('holiday-photo-garnet.jpg', bytes);
    const photo = await m.pick('photo', path);
    assert.equal(photo.state, 'picked'); assert.match(photo.ref, /^[0-9a-f]{32}$/);
    const vid = await m.pick('video', await m.file('clip-garnet.mp4', video.s12()));
    assert.equal(vid.state, 'picked');
    assert.deepEqual(m.dialog.filters, ['image', 'video'], 'exactly one dialog call per pick, with the kind\'s filter');
    for (const answer of [photo, vid]) {
      const text = JSON.stringify(answer);
      assert.equal(text.includes(path), false, 'no path'); assert.equal(text.includes(basename(path)), false, 'no file name'); assert.equal(text.includes('garnet'), false);
      for (const at of [0, 40, 100]) assert.equal(text.includes(bytes.subarray(at, at + 16).toString('base64')), false, 'no byte window of the file');
      assert.deepEqual(Object.keys(answer), ['schemaVersion', 'state', 'kind', 'ref', 'note', 'width', 'height', 'rgba', 'seconds']);
    }
  });
});

test('MSGR-23.21 AC1: a cancelled dialog answers cancelled and reads nothing; the media held before stays held', async () => {
  const reads = { opens: 0 }, deps = { stat: async () => ({ isFile: () => true, size: 10 }), open: async () => { reads.opens++; throw new Error('fixture: nothing may be read'); } };
  await using({ pickedDeps: deps }, async (m) => {
    assert.deepEqual(await m.pick('photo', null), none('photo', 'cancelled')); assert.deepEqual(await m.pick('video', null), none('video', 'cancelled'));
    assert.equal(reads.opens, 0, 'a cancelled dialog opens no file');
  });
  await using({}, async (m) => {
    const first = await m.pick('photo', await m.file('a.jpg', jpegFixture()));
    assert.deepEqual(await m.pick('photo', null), none('photo', 'cancelled'));
    assert.ok(m.storyMedia.take(first.ref), 'a cancelled pick keeps the held photo');
  });
});

test('MSGR-23.21 AC1: electronDialogs narrows the open dialog by kind (Images jpg / jpeg / png, Videos mp4 / mov / m4v); no argument is byte-for-byte the old options', async () => {
  const seen = [];
  const dialog = { showOpenDialog: async (options) => { seen.push(structuredClone(options)); return { canceled: false, filePaths: ['/tmp/x'] }; }, showSaveDialog: async () => ({ canceled: true }) };
  const dialogs = electronDialogs(dialog);
  assert.equal(await dialogs.pick(), '/tmp/x'); assert.equal(await dialogs.pick('image'), '/tmp/x'); assert.equal(await dialogs.pick('video'), '/tmp/x');
  assert.deepEqual(seen, [{ properties: ['openFile'] }, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] },
    { properties: ['openFile'], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'm4v'] }] }]);
  assert.deepEqual(Object.keys(seen[0]), ['properties'], 'the unfiltered call carries no filters key at all');
  assert.equal(await electronDialogs({ ...dialog, showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }).pick('image'), null);
  const main = await read('src/main/main.ts');
  assert.match(main, /createStoryMedia\(\{ pick: \(filter\) => electronDialogs\(dialog\)\.pick\(filter\), read: readPicked, media \}\)/, 'main.ts composes the picker over the main-process Electron dialog');
  assert.match(main, /\.\.\.storyMediaBoundary\(/); assert.match(main, /storyMedia\.reset\(\);/, 'the wipe resets the held media');
});

test('MSGR-23.21 AC2: a picked JPEG is stripped in the worker; only the sanitized bytes are held and the original is zeroed', async () => {
  let handed = null;
  await using({ wrapStoryMedia: (media) => ({ prepare: (bytes) => { handed = bytes; return media.prepare(bytes); }, video: (bytes) => media.video(bytes) }) }, async (m) => {
    const original = jpegFixture();
    assert.ok(metadataIn(original).length > 0, 'the fixture does carry location and camera metadata');
    const answer = await m.pick('photo', await m.file('gps.jpg', original));
    assert.equal(answer.state, 'picked'); assert.deepEqual([answer.kind, answer.note, answer.seconds], ['photo', '', 0]);
    const held = m.storyMedia.take(answer.ref);
    assert.equal(held.contentType, 'image/jpeg'); assert.deepEqual([held.width, held.height], [16, 16]);
    assert.deepEqual(metadataIn(held.bytes), [], 'the held bytes carry no Exif, GPS, XMP, comment or trailer');
    assert.equal(imageKind(held.bytes), 'jpeg');
    assert.ok(handed && handed.every((b) => b === 0), 'the original read buffer was zeroed once the worker returned the sanitized copy');
    assert.equal(m.a.mediaWorker.requests.length, 1, 'ONE worker request: the file went to the isolated worker');
    // The thumbnail is the worker's: 1..160 px, exactly w x h x 4 bytes of canonical base64.
    assert.ok(answer.width >= 1 && answer.width <= 160 && answer.height >= 1 && answer.height <= 160);
    assert.equal(Buffer.from(answer.rgba, 'base64').length, answer.width * answer.height * 4);
    assert.match(held.digest, /^[0-9a-f]{64}$/);
  });
});

test('MSGR-23.21 AC2: a PNG is picked as image/png; GIF, TIFF, a non-image and a missing file are refused, a damaged JPEG is malformed, nothing staged', async () => {
  await using({}, async (m) => {
    const png = await m.pick('photo', await m.file('a.png', pngFixture()));
    assert.equal(png.state, 'picked'); assert.equal(m.storyMedia.take(png.ref).contentType, 'image/png');
    const unsupported = "This image type can't be sent yet: its hidden details (like location) can't be removed. Send a JPEG or PNG instead.";
    const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(40)]);
    for (const [name, bytes] of [['gif', gif], ['tiff', tiffImage()], ['text', Buffer.from('not an image at all')]]) {
      assert.deepEqual(await m.pick('photo', await m.file(`${name}.bin`, bytes)), none('photo', 'unsupported', unsupported), name);
    }
    assert.deepEqual(await m.pick('photo', await m.file('cut.jpg', truncatedJpeg())), none('photo', 'malformed', "This image couldn't be checked for hidden details (like location), so it wasn't sent."));
    assert.equal((await m.pick('photo', `${m.a.files}/missing.jpg`)).state, 'failed', 'a path that is not a file');
    assert.ok(m.storyMedia.take(png.ref), 'every refused pick kept the PNG');
  });
});

test('MSGR-23.21 AC2: a 31 s video is refused with "Videos can be up to 30 seconds"; nothing is staged, uploaded or requested', async () => {
  await using({}, async (m) => {
    const answer = await m.pick('video', await m.file('long.mp4', video.s31()));
    assert.deepEqual(answer, none('video', 'too-long', videoNote));
    assert.equal(m.uploadRefusal.attempts, 0, 'no upload-url call'); assert.equal(m.objectPuts().length, 0);
    assert.equal(m.storyMedia.take('0'.repeat(32)), null);
    assert.equal((await m.call('stories.postMedia', { media: 'a'.repeat(32), caption: '', audience: 'my-story' })).state, 'refused', 'a later post with any ref is refused');
    assert.equal(m.uploadRefusal.attempts, 0, 'and the refused post requested nothing either');
  });
});

test('MSGR-23.21 AC2: exactly 30.000 s is picked, 30.001 s is too long, and a header that lies low (mvhd 10 s, track 31 s) is too long', async () => {
  await using({}, async (m) => {
    const ok = await m.pick('video', await m.file('exact.mp4', video.exactly30()));
    assert.equal(ok.state, 'picked'); assert.equal(ok.seconds, 30); assert.equal(ok.note, '');
    assert.equal((await m.pick('video', await m.file('over.mp4', video.over30()))).state, 'too-long');
    assert.equal((await m.pick('video', await m.file('lying.mp4', video.lying()))).state, 'too-long');
    assert.ok(m.storyMedia.take(ok.ref), 'the refused picks kept the 30 s video');
  });
});

test('MSGR-23.21 AC2: a fragmented video and a HEIF-brand file are unsupported, a truncated moov is malformed; a QuickTime file is picked as video/quicktime', async () => {
  await using({}, async (m) => {
    assert.deepEqual(await m.pick('video', await m.file('frag.mp4', video.fragmented())), none('video', 'unsupported', "This video type isn't supported yet. Choose an MP4 or MOV video."));
    assert.equal((await m.pick('video', await m.file('heif.mp4', video.heif()))).state, 'unsupported');
    assert.deepEqual(await m.pick('video', await m.file('cut.mp4', video.truncated())), none('video', 'malformed', "This video couldn't be read, so it wasn't added."));
    const qt = await m.pick('video', await m.file('clip.mov', video.quicktime()));
    assert.equal(qt.state, 'picked'); assert.equal(m.storyMedia.take(qt.ref).contentType, 'video/quicktime');
    const mp = await m.pick('video', await m.file('clip.mp4', video.s12()));
    assert.deepEqual([mp.seconds, mp.width, mp.height, mp.rgba], [12, 0, 0, ''], 'a video shows its seconds and no preview pixels');
    const stage = m.storyMedia.take(mp.ref);
    assert.deepEqual([stage.contentType, stage.durationMs, stage.width, stage.height], ['video/mp4', 12000, 1280, 720]);
    assert.equal((await m.pick('video', await m.file('odd.mp4', mp4({ durationMs: 12001 })))).seconds, 13, 'whole seconds, rounded up');
  });
});

test('MSGR-23.21 AC2: a photo past 32 MiB and a video past the attachment cap are too large BEFORE the file is read', async () => {
  const opened = [];
  const deps = { stat: async () => ({ isFile: () => true, size: sizes.shift() }), open: async () => { opened.push(1); throw new Error('fixture: nothing may be read'); } };
  const sizes = [32 * 1_048_576 + 1, 104_857_600 + 1, 0];
  await using({ pickedDeps: deps }, async (m) => {
    assert.deepEqual(await m.pick('photo', '/x/huge.jpg'), none('photo', 'too-large', 'This image is too large to remove its hidden details (like location). Images can be up to 32 MB.'));
    assert.deepEqual(await m.pick('video', '/x/huge.mp4'), none('video', 'too-large', 'This video is too large. Videos can be up to 100 MB.'));
    assert.equal((await m.pick('video', '/x/empty.mp4')).state, 'malformed', 'an empty file');
    assert.deepEqual(opened, [], 'the size decided it: no open, no read');
  });
});

test('MSGR-23.21 AC2: a worker failure is `failed` (never "send the original"), keeps the held media, and the next pick works on a fresh worker', async () => {
  await using({}, async (m) => {
    const first = await m.pick('photo', await m.file('a.jpg', jpegFixture()));
    m.a.mediaWorker.state.fault = 'exit';
    assert.deepEqual(await m.pick('photo', await m.file('b.jpg', jpegFixture())), none('photo', 'failed', "Couldn't open that file. Try again."));
    assert.ok(m.storyMedia.take(first.ref), 'the failed pick kept the held photo');
    m.a.mediaWorker.state.fault = 'garble';
    assert.equal((await m.pick('photo', await m.file('c.jpg', jpegFixture()))).state, 'failed', 'an off-shape reply is a failure too');
    const ok = await m.pick('photo', await m.file('d.jpg', jpegFixture()));
    assert.equal(ok.state, 'picked'); assert.ok(m.a.mediaWorker.state.spawned >= 2, 'the worker was re-forked lazily');
  });
});

test('MSGR-23.21 AC2: ONE media is held at a time: a successful pick zeroes the one before; discard and reset() zero the bytes and the cached pointer', async () => {
  await using({}, async (m) => {
    const a = await m.pick('photo', await m.file('a.jpg', jpegFixture())), heldA = m.storyMedia.take(a.ref);
    const aBytes = heldA.bytes;
    const b = await m.pick('video', await m.file('b.mp4', video.s12()));
    assert.notEqual(a.ref, b.ref);
    assert.equal(m.storyMedia.take(a.ref), null, 'the first ref is gone'); assert.ok(aBytes.every((x) => x === 0), 'its bytes were zeroed');
    const heldB = m.storyMedia.take(b.ref), key = Buffer.alloc(32, 7), nonce = Buffer.alloc(12, 9);
    assert.equal(m.storyMedia.remember(b.ref, { attachmentId: '5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c', contentType: 'video/mp4', digest: Buffer.alloc(32, 1), key, nonce, size: 1, viewOnce: false, fileName: null, width: null, height: null, duration: null }), true);
    assert.equal(m.storyMedia.remember('0'.repeat(32), heldB.file), false, 'a ref it does not hold caches nothing');
    assert.deepEqual(await m.call('stories.discardMedia', { ref: b.ref }), { schemaVersion: 1, done: true });
    assert.ok(heldB.bytes.every((x) => x === 0) && key.every((x) => x === 0) && nonce.every((x) => x === 0), 'discard zeroed the bytes and the pointer\'s key and nonce');
    assert.deepEqual(await m.call('stories.discardMedia', { ref: b.ref }), { schemaVersion: 1, done: false }, 'a ref it no longer holds is not done');
    const c = await m.pick('photo', await m.file('c.jpg', jpegFixture())), heldC = m.storyMedia.take(c.ref);
    m.storyMedia.reset();
    assert.ok(heldC.bytes.every((x) => x === 0)); assert.equal(m.storyMedia.take(c.ref), null);
  });
});

test('MSGR-23.21 AC2: pick is single-flight; a pick answered after reset() (the wipe) is dropped and zeroed, never staged', async () => {
  await using({}, async (m) => {
    const path = await m.file('a.jpg', jpegFixture());
    let release; m.dialog.path = new Promise((resolve) => { release = resolve; });
    const first = m.call('stories.pickMedia', { kind: 'photo' });
    assert.equal(m.dialog.filters.length, 1, 'the dialog is open');
    assert.deepEqual(await m.call('stories.pickMedia', { kind: 'video' }), none('video', 'unavailable', "Couldn't open that file. Try again."), 'a second pick while one is open');
    m.storyMedia.reset();
    release(path);
    assert.deepEqual(await first, none('photo', 'cancelled'), 'the wipe cancelled the pick');
    assert.equal(m.storyMedia.take('0'.repeat(32)), null);
    assert.equal((await m.pick('photo', path)).state, 'picked', 'the lane is free again');
  });
});

test('MSGR-23.21 AC2: the request is {kind} exactly; an unknown kind, a path or a name refuses the whole call; with no service every call is unavailable', async () => {
  await using({}, async (m) => {
    for (const payload of [{ kind: 'gif' }, { kind: 'photo', path: '/etc/passwd' }, { kind: 'photo', name: 'x.jpg' }, {}, { kind: 7 }]) {
      await assert.rejects(m.call('stories.pickMedia', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(m.call('stories.discardMedia', { ref: 'nope' }), /capability refused/);
  });
  const { storyMediaBoundary } = await import('../dist/main/story-media-boundary.js');
  const { dispatchCapability } = await import('../dist/main/security.js');
  const entry = 'file:///app/dist/renderer/index.html';
  const handlers = storyMediaBoundary(() => null, () => null), call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('stories.pickMedia', { kind: 'photo' }), none('photo', 'unavailable', "Couldn't open that file. Try again."));
  assert.deepEqual(await call('stories.discardMedia', { ref: 'a'.repeat(32) }), { schemaVersion: 1, done: false });
  assert.deepEqual(await call('stories.postMedia', { media: 'a'.repeat(32), caption: '', audience: 'my-story' }), { schemaVersion: 1, state: 'unavailable', note: '' });
});

test('MSGR-23.21 AC2: the main-process picker never parses a file, logs nothing and imports no parser', async () => {
  const source = await read('src/main/story-media.ts');
  assert.doesNotMatch(source, /console\.|process\.std(?:out|err)|from '\.\/(?:video-meta|image-metadata|image-decode|image-gif)\.js'|node:zlib/);
  assert.match(source, /ports\.media\.prepare\(/); assert.match(source, /ports\.media\.video\(/);
});
