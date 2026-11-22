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
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import * as attachmentsModule from '../dist/main/attachments.js';
import { chunkPlaintextBytes, createChunkSealer } from '../dist/main/attachments-codec.js';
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

// MSGR-11.83-DESKTOP (review nits of MSGR-14.20-DESKTOP), over the same production path.
const ftypHead = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}\0\0\0\0mif1heic`, 'latin1'), Buffer.alloc(64, 7)]);
test('MSGR-11.83 N3 HEIF (heif / mif2 / avio) and JPEG XL files are refused image-unsupported before any request or write, never sent unchanged', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    const files = [['a.heif', ftypHead('heif')], ['b.heif', ftypHead('mif2')], ['c.avif', ftypHead('avio')], ['d.jxl', Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.alloc(64, 9)])],
      ['e.jxl', Buffer.concat([Buffer.from([0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]), Buffer.alloc(64, 9)])]];
    for (const [name, bytes] of files) {
      const answer = await a.relay(ref, name, 'application/octet-stream', bytes);
      assert.deepEqual([answer.sent, answer.state, answer.messageRef], [false, 'image-unsupported', ''], name);
    }
    assert.deepEqual([a.routeCalls.length, a.store.calls.length, a.writes.length, a.mediaWorker.requests.length], [0, 0, 0, 0], 'no slot asked, no PUT, no store write, no worker');
  } finally { await a.cleanup(); }
});

/** Counts AES-GCM chunk opens under `key` (the codec's createDecipheriv, one per chunk) while `body` runs. */
async function countingOpens(key, body) {
  const original = crypto.createDecipheriv, counted = { opens: 0 };
  crypto.createDecipheriv = function (algorithm, k, ...rest) { if (Buffer.from(k).equals(key)) counted.opens++; return original.call(this, algorithm, k, ...rest); };
  syncBuiltinESMExports();
  try { await body(); } finally { crypto.createDecipheriv = original; syncBuiltinESMExports(); }
  return counted.opens;
}
test('MSGR-11.83 N4 a received NON-image is never decrypted whole for the thumbnail check: only its first chunk is opened after the download verified', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), chunks = 4, size = 3 * chunkPlaintextBytes + 4096;
    await a.f.pairWith(a1);
    const doc = a.peerUpload(Buffer.alloc(size, 0x25), { fileName: 'notes.pdf', contentType: 'application/pdf', timestamp: a.h.clock.now - 100 });
    const opens = await countingOpens(Buffer.from(doc.attachments[0].key, 'base64'), async () => { await a.f.deliver([await a.f.frame(a1, doc)]); await a.settled('received'); });
    const [row] = await a.transcript(ALICE);
    assert.equal(row.attachmentState, 'ready', 'the download itself is unchanged: verified, opened, stored');
    assert.equal(a.reads.entries.length, 1, 'the stored ciphertext was read once for the signature check');
    // The download's verify opens every chunk once; the thumbnail check then opens ONE (pre-fix: every chunk again).
    assert.equal(opens, chunks + 1, `chunk opens: ${opens}`);
    assert.deepEqual([a.mediaWorker.requests.length, (await thumbOf(a, row.messageRef)).state], [0, 'none'], 'no worker, no thumbnail');
    // Control: a received JPEG still derives its thumbnail through the whole-file open and the worker.
    const jpeg = a.peerUpload(jpegFixture(), { fileName: 'in.jpg', contentType: 'image/jpeg', timestamp: a.h.clock.now - 50 });
    const jpegOpens = await countingOpens(Buffer.from(jpeg.attachments[0].key, 'base64'), async () => { await a.f.deliver([await a.f.frame(a1, jpeg)]); await a.settled('jpeg'); });
    const image = (await a.transcript(ALICE)).find((r) => r.fileLabel === 'in.jpg');
    // Review round 1 nit 2: the signature is read from the whole-file open's own first chunk, so a JPEG's one chunk opens
    // once for the download's verify and once for the thumbnail (pre-fix: 3, the first chunk opened twice).
    assert.deepEqual([jpegOpens, a.mediaWorker.requests.length, (await thumbOf(a, image.messageRef)).state], [2, 1, 'ready'], 'verify, whole (its first chunk the signature): then the worker');
  } finally { await a.cleanup(); }
});

test('MSGR-11.83 N5 a large sanitized image is sealed in bounded slices with event-loop turns between them; the ciphertext is byte-identical to one push', async () => {
  const sealers = [];
  let turns = 0, ticking = true;
  const tick = () => { turns++; if (ticking) setImmediate(tick); };
  const a = await attachmentsFixture({ wrapSealer: (base) => (key, nonce, size) => {
    const inner = base(key, nonce, size), rec = { key: Buffer.from(key), nonce: Buffer.from(nonce), size, pushes: [], plain: [], out: [] };
    sealers.push(rec);
    const kept = (chunks) => { rec.out.push(...chunks.map((c) => Buffer.from(c))); return chunks; };
    return { push(bytes) { rec.pushes.push({ size: bytes.length, turn: turns }); rec.plain.push(Buffer.from(bytes)); return kept(inner.push(bytes)); },
      finish: () => kept(inner.finish()), dispose: () => inner.dispose(), get received() { return inner.received; } };
  } });
  try {
    // A baseline JPEG whose entropy-coded segment carries 8 MiB more scan bytes (no 0xFF: the sanitizer keeps them all).
    const clean = jpegFixture({ metadata: false }), big = Buffer.concat([clean.subarray(0, -2), Buffer.alloc(8 * 1_048_576, 0x11), Buffer.from([0xff, 0xd9])]);
    setImmediate(tick);
    const answer = await a.relay(await a.f.ref(ALICE), 'big.jpg', 'image/jpeg', big);
    await a.settled('big sent');
    ticking = false;
    assert.deepEqual([answer.sent, answer.state], [true, 'queued']);
    assert.equal(sealers.length, 1, 'one sealer: the image is sealed once, after the worker');
    const [rec] = sealers, slice = 3 * 1_048_576;
    assert.ok(rec.size > 8 * 1_048_576, 'fixture: the sanitized image is past 8 MiB');
    assert.ok(rec.pushes.length >= 3 && rec.pushes.every((p) => p.size <= slice), `bounded slices: ${rec.pushes.map((p) => p.size).join(', ')}`);
    assert.ok(rec.pushes.slice(1).every((p, i) => p.turn > rec.pushes[i].turn), 'an event-loop turn ran between every two slices');
    // No behavior change beyond scheduling: the same plaintext under the same key seals to the same bytes in one push.
    const plain = Buffer.concat(rec.plain), single = createChunkSealer(rec.key, rec.nonce, rec.size);
    assert.ok(Buffer.concat([...single.push(plain), ...single.finish()]).equals(Buffer.concat(rec.out)), 'ciphertext byte-identical to a single-push seal');
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.ok(got.plaintext.equals(plain), 'Alice opens exactly the sanitized bytes');
  } finally { ticking = false; await a.cleanup(); }
});
