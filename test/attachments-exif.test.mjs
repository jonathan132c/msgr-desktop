// MSGR-14.20-DESKTOP AC1 through the PRODUCTION send path (fixtures/attachments/harness.mjs: the real store, outbox, delivery
// session, message path to real-libsignal peers, attachments.ts, the dispatcher, and the media worker's production code
// behind an in-process channel). What leaves is checked OUT OF BAND: the ciphertext the object store captured is opened by
// the harness's own peer-side AEAD (written independently of attachments-codec.ts) and that plaintext is byte-scanned for
// every metadata canary the fixture carries. Each scan is first shown to go red on the fixture's input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
// A namespace import, so this suite also LOADS against the pre-fix build (its red run is retained, see
// fixtures/attachments/retained/README.md); there maxImageBytes is undefined and only that test errors.
import * as attachmentsModule from '../dist/main/attachments.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { badCrcPng, gps, jpegFixture, metadataIn, pngFixture, tiffImage, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';

const ALICE = 'Alice Liddell', { maxImageBytes } = attachmentsModule;

test('AC1 drop/paste: a JPEG carrying Exif GPS, XMP, IPTC, ICC, a comment and a trailer is sanitized BEFORE sealing; Alice opens a JPEG with none of it', async () => {
  const jpeg = jpegFixture();
  assert.ok(metadataIn(jpeg).length >= 8, `fixture: the input carries the metadata (${metadataIn(jpeg).join(', ')})`);
  const a = await attachmentsFixture();
  try {
    const sent = await a.relay(await a.f.ref(ALICE), 'IMG_0001.JPG', 'image/jpeg', jpeg);
    await a.settled('jpeg sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(metadataIn(got.plaintext), [], 'the received file carries no Exif/GPS/XMP/IPTC/ICC/comment/trailer byte');
    assert.deepEqual([got.plaintext[0], got.plaintext[1], got.plaintext.at(-2), got.plaintext.at(-1)], [0xff, 0xd8, 0xff, 0xd9], 'still a whole JPEG');
    assert.deepEqual(metadataIn(Buffer.concat(a.store.calls.map((c) => c.body ?? Buffer.alloc(0)))), [], 'nothing readable in what the object store got');
  } finally { await a.cleanup(); }
});

test('AC1 picker: a PNG carrying eXIf, tEXt, zTXt, iTXt and tIME is sanitized BEFORE sealing; Alice opens a PNG with none of them', async () => {
  const png = pngFixture();
  assert.ok(metadataIn(png).length >= 6, 'fixture: the input carries the metadata');
  const a = await attachmentsFixture();
  try {
    const path = a.userFile('screenshot.png');
    await writeFile(path, png);
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: await a.f.ref(ALICE), caption: '' });
    await a.settled('png sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(metadataIn(got.plaintext), []);
    assert.ok((await readFile(path)).equals(png), 'the user\'s own file on disk is left as it was');
    assert.equal(got.doc.attachments[0].contentType, 'image/png');
  } finally { await a.cleanup(); }
});

/** What attachments.thumbnail answers for `messageRef`, its RGBA decoded. */
async function thumbOf(a, messageRef) {
  const t = await a.call('attachments.thumbnail', { messageRef });
  return { ...t, pixels: Buffer.from(t.rgba, 'base64') };
}
const dataDir = (a) => a.h.linked.s.dir;

test('AC1 received file + thumbnail: the file this computer sent comes back (as Alice re-sends it) with no metadata; Save writes exactly it; the thumbnail and dimensions come from the sanitized bytes after digest + decrypt', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    await a.relay(await a.f.ref(ALICE), 'IMG_0002.JPG', 'image/jpeg', jpegFixture());
    await a.settled('sent');
    const [sent] = await a.peerReceives(a1);
    // Alice sends the very file she received back to this computer (her client sends it as a file, unchanged).
    const doc = a.peerUpload(sent.plaintext, { fileName: 'back.jpg', contentType: 'image/jpeg', timestamp: a.h.clock.now - 100 });
    const decodesBefore = a.mediaWorker.requests.length;
    await a.f.deliver([await a.f.frame(a1, doc)]);
    await a.settled('received');
    const rows = await a.transcript(ALICE), row = rows.find((r) => r.fileLabel === 'back.jpg');
    assert.equal(row.attachmentState, 'ready');
    assert.equal(a.mediaWorker.requests.length, decodesBefore + 1, 'one worker request, after the download verified and opened');
    const t = await thumbOf(a, row.messageRef);
    assert.deepEqual([t.state, t.width, t.height, t.pixels.length], ['ready', 16, 16, 16 * 16 * 4]);
    assert.deepEqual(metadataIn(t.pixels), []);
    a.dialogs.savePath = a.userFile('saved.jpg');
    assert.deepEqual(await a.call('attachments.save', { messageRef: row.messageRef }), { schemaVersion: 1, saved: true });
    const saved = await readFile(a.dialogs.savePath);
    assert.ok(saved.equals(sent.plaintext), 'Save writes the received file byte for byte');
    assert.deepEqual(metadataIn(saved), [], 'and it carries no Exif/GPS');
    // The sender's own row has its thumbnail too (derived before sealing, from the same sanitized bytes).
    const own = rows.find((r) => r.fileLabel === 'IMG_0002.JPG');
    assert.deepEqual((await thumbOf(a, own.messageRef)).pixels, t.pixels);
  } finally { await a.cleanup(); }
});

test('a received image from a peer that did NOT strip its metadata: the thumbnail and dimensions still come only from a sanitized copy; the stored file is the peer\'s, untouched', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), jpeg = jpegFixture();
    await a.f.pairWith(a1);
    const doc = a.peerUpload(jpeg, { fileName: 'raw.jpg', contentType: 'image/jpeg', timestamp: a.h.clock.now - 100 });
    await a.f.deliver([await a.f.frame(a1, doc)]);
    await a.settled('received');
    const [row] = await a.transcript(ALICE), t = await thumbOf(a, row.messageRef);
    assert.equal(t.state, 'ready');
    assert.deepEqual(metadataIn(t.pixels), []);
    assert.deepEqual(metadataIn(a.mediaWorker.requests.at(-1)), metadataIn(jpeg), 'fixture: the worker was handed the peer\'s file as it came');
    assert.deepEqual(metadataIn(a.mediaWorker.replies.at(-1).bytes), [], 'and decoded only its sanitized copy');
  } finally { await a.cleanup(); }
});

test('download vs decrypt stay distinct: a transport failure and a tampered object each derive NO thumbnail (the worker is never asked)', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    a.store.faults.get.push('drop');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(pngFixture(), { fileName: 't.png', contentType: 'image/png', timestamp: a.h.clock.now - 300 }))]);
    await a.settled('transport failed');
    let [row] = await a.transcript(ALICE);
    assert.deepEqual([row.attachmentState, a.mediaWorker.requests.length, (await thumbOf(a, row.messageRef)).state], ['transport', 0, 'none']);
    a.store.faults.tamper = true;
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'decrypt' });
    assert.deepEqual([a.mediaWorker.requests.length, (await thumbOf(a, row.messageRef)).state], [0, 'none'], 'a digest failure decodes nothing');
    a.store.faults.tamper = false;
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'ready' });
    [row] = await a.transcript(ALICE);
    assert.deepEqual([a.mediaWorker.requests.length, (await thumbOf(a, row.messageRef)).state], [1, 'ready'], 'only a verified, opened file is decoded');
  } finally { await a.cleanup(); }
});

test('refused whole, nothing uploaded and nothing stored: a truncated JPEG and a bad-CRC PNG (image-malformed), a TIFF (image-unsupported)', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    for (const [name, bytes, state] of [['cut.jpg', truncatedJpeg(), 'image-malformed'], ['crc.png', badCrcPng(), 'image-malformed'], ['scan.tiff', tiffImage(), 'image-unsupported']]) {
      const answer = await a.relay(ref, name, 'image/jpeg', bytes);
      assert.deepEqual([answer.sent, answer.state, answer.messageRef], [false, state, ''], name);
    }
    assert.deepEqual([a.routeCalls.length, a.store.calls.length, a.writes.length], [0, 0, 0], 'no slot asked, no PUT, no store write');
    // The staging area was not left holding them.
    assert.equal((await a.call('attachments.begin', { name: 'x.pdf', type: 'application/pdf', size: 10 })).state, 'open');
  } finally { await a.cleanup(); }
});

test('an image past maxImageBytes is refused ("image-too-large") before any request or write, and its bytes are never buffered', async () => {
  const a = await attachmentsFixture();
  try {
    const big = Buffer.alloc(maxImageBytes + 1); jpegFixture().copy(big);
    const answer = await a.relay(await a.f.ref(ALICE), 'huge.jpg', 'image/jpeg', big);
    assert.deepEqual([answer.sent, answer.state], [false, 'image-too-large']);
    assert.deepEqual([a.routeCalls.length, a.store.calls.length, a.writes.length, a.mediaWorker.requests.length], [0, 0, 0, 0]);
  } finally { await a.cleanup(); }
});

test('a worker that exits mid-request fails the send ("failed", staged for Send) and never sends the original; the retry sanitizes in a fresh worker', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    a.mediaWorker.state.fault = 'exit';
    const failed = await a.relay(ref, 'p.jpg', 'image/jpeg', jpegFixture());
    assert.deepEqual([failed.sent, failed.state, a.routeCalls.length, a.store.calls.length], [false, 'failed', 0, 0], 'nothing left this computer');
    const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
    await a.settled('retried');
    assert.deepEqual([retried.sent, retried.state, a.mediaWorker.state.spawned], [true, 'queued', 2]);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(metadataIn(got.plaintext), []);
  } finally { await a.cleanup(); }
});

test('at rest: after sending and receiving images (incl. an interrupted image ingest and an interrupted download), the data directory holds no metadata canary and no thumbnail pixels', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), ref = await a.f.ref(ALICE);
    await a.f.pairWith(a1);
    await a.relay(ref, 'p.png', 'image/png', pngFixture());
    const half = await a.call('attachments.begin', { name: 'half.jpg', type: 'image/jpeg', size: jpegFixture().length });
    await a.call('attachments.append', { ref: half.ref, bytes: jpegFixture().subarray(0, 100).toString('base64') });
    a.store.faults.get.push('truncate');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(jpegFixture(), { fileName: 'in.jpg', contentType: 'image/jpeg', timestamp: a.h.clock.now - 50 }))]);
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(pngFixture(), { fileName: 'in.png', contentType: 'image/png', timestamp: a.h.clock.now - 40 }))]);
    await a.settled('mixed');
    const pixels = Buffer.from(prepareMedia({ v: 'msgr-media-decode/1', id: 1, bytes: pngFixture() }).thumb.rgba).subarray(0, 32);
    const needles = [gps.make, gps.comment, gps.xmp, pixels, pixels.toString('base64')];
    assert.deepEqual(await scanForSecrets(dataDir(a), needles), [], 'nothing readable at rest');
    assert.ok(!a.egress().includes(Buffer.from(gps.comment)), 'and nothing readable left this computer');
  } finally { await a.cleanup(); }
});
