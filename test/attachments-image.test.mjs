// MSGR-14.11-DESKTOP AC1-AC3 (main side): attachments.image, the image viewer's capability, through the PRODUCTION dispatcher
// and attachments-boundary.ts over the real attachment path (fixtures/attachments/harness.mjs: real encrypted store, real
// libsignal peers, the production decoder client over the media worker's own code behind a structured-clone channel), guarded
// by the production media protection REUSED UNCHANGED: hidden ALONE, locked ALONE and unlinked ALONE each answer `protected`
// with no pixels, and a protection that starts while the decode runs still crosses no pixel. The pixels are checked against
// INDEPENDENT oracles (the fixtures' own pixel functions), never against the production decoder's output; the at-rest check is
// "nothing written at all" (every store write is recorded) and the egress check "nothing sent".
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { viewEdge as mainEdge } from '../dist/main/media-decoder.js';
import { viewEdge as workerEdge } from '../dist/main/image-decode.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, entrypoint } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, heldBoundary } from './fixtures/attachments/harness.mjs';
import { jpegFixture, jpegLevels, jpegRgb, pngFixture, pngPixel, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { interlacedPng, widePixel, widePng } from './fixtures/viewer/images.mjs';
import { evidenceDigest, retainedFile, viewerCases } from './fixtures/viewer/write-retained.mjs';
import { prepareMedia } from '../dist/main/media-worker.js';
import { checkViewReply } from '../dist/main/media-decoder.js';
import { readFile } from 'node:fs/promises';

// Re-encoded bytes depend on the platform's zlib (the retained evidence is produced on macOS; hosted CI is Linux):
// compare byte-exact on darwin, and everything but the encoder's bytes/sha256 elsewhere.
const encoderNeutral = (v) => (process.platform === 'darwin' ? v : JSON.parse(JSON.stringify(v, (k, x) => (k === 'bytes' || k === 'sha256' ? undefined : x))));

const protectedAnswer = { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' };
const empty = (state) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '' });
const rgbaOf = (t) => Buffer.from(t.rgba, 'base64');
const at = (t, x, y) => [...rgbaOf(t).subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4)];

/** `bytes` received from Alice as `fileName` and downloaded (or failed); its message ref. */
async function received(a, bytes, fileName = 'p.png', contentType = 'image/png') {
  const a1 = a.f.device(alice, 1);
  if (!a.paired) { await a.f.pairWith(a1); a.paired = true; }
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(bytes, { fileName, contentType, timestamp: a.h.clock.now - 100 + (a.n = (a.n ?? 0) + 1) }))]);
  await a.settled(`received ${fileName}`);
  return (await a.transcript('Alice Liddell')).find((r) => r.fileLabel === fileName).messageRef;
}
const image = (a, messageRef) => a.call('attachments.image', { messageRef });

test('the reviewed schema: the thumbnail\'s shape (an opaque message ref in; a state, a size and RGBA out), registered beside it; the two edges agree', () => {
  assert.deepEqual(capabilities['attachments.image'], { request: { messageRef: 'string' },
    response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' } });
  const keys = Object.keys(capabilities);
  assert.equal(keys.indexOf('attachments.image'), keys.indexOf('attachments.thumbnail') + 1);
  assert.deepEqual([mainEdge, workerEdge], [1600, 1600], 'the main process re-checks against the edge the worker decodes to');
});

test('a received PNG: ready, at its own size, every pixel exactly the fixture\'s (alpha included); the protection-only form answers none', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await received(a, pngFixture()), t = await image(a, ref);
    assert.deepEqual([t.schemaVersion, t.state, t.width, t.height, rgbaOf(t).length], [1, 'ready', pngSize.width, pngSize.height, pngSize.width * pngSize.height * 4]);
    for (let y = 0; y < pngSize.height; y++) for (let x = 0; x < pngSize.width; x++) assert.deepEqual(at(t, x, y), pngPixel(x, y), `pixel ${x},${y}`);
    assert.deepEqual(await image(a, ''), empty('none'));
  } finally { await a.cleanup(); }
});

test('a received JPEG: ready at 16 x 16, each 8 x 8 block the fixture\'s level through JFIF YCbCr (decoded only in the worker, from the sanitized bytes)', async () => {
  const a = await attachmentsFixture();
  try {
    const before = a.mediaWorker.requests.length, ref = await received(a, jpegFixture(), 'j.jpg', 'image/jpeg'), t = await image(a, ref);
    assert.deepEqual([t.state, t.width, t.height], ['ready', 16, 16]);
    for (const [i, [x, y]] of [[0, 0], [15, 0], [0, 15], [15, 15]].entries()) assert.deepEqual(at(t, x, y), [...jpegRgb(jpegLevels.y[i]), 255], `block ${i}`);
    assert.ok(a.mediaWorker.requests.length >= before + 2, 'the thumbnail and then the viewer each went to the worker');
    assert.equal(a.mediaWorker.replies.at(-1).bytes, undefined, 'a viewer reply carries the rendition only, never image bytes');
  } finally { await a.cleanup(); }
});

test('a picture wider than viewEdge is box-filtered in the worker to a long edge of exactly 1600 px: one answer is bounded', async () => {
  const a = await attachmentsFixture();
  try {
    const t = await image(a, await received(a, widePng(2000, 10), 'wide.png'));
    assert.deepEqual([t.state, t.width, t.height, rgbaOf(t).length], ['ready', 1600, 8, 1600 * 8 * 4]);
    assert.ok(rgbaOf(t).length <= mainEdge * mainEdge * 4);
    // Box filter (2000 -> 1600 columns, 10 -> 8 rows): output (0, 0) is source (0, 0) alone; output (3, 3) averages source
    // columns 3..4 of rows 3..4 (floor(3 * 2000 / 1600) = 3 up to floor(4 * 2000 / 1600) = 5, the same for rows). Recomputed here.
    const box = [3, 4].flatMap((y) => [3, 4].map((x) => widePixel(x, y))), mean = (k) => Math.round(box.reduce((s, p) => s + p[k], 0) / box.length);
    assert.deepEqual([at(t, 0, 0), at(t, 3, 3)], [[...widePixel(0, 0), 255], [mean(0), mean(1), mean(2), 255]]);
  } finally { await a.cleanup(); }
});

test('no picture this build decodes: a PDF and an interlaced PNG (the image-decode named gap) answer none with no pixels, never the original bytes', async () => {
  const a = await attachmentsFixture();
  try {
    assert.deepEqual(await image(a, await received(a, Buffer.from('%PDF-1.7 text'), 'n.pdf', 'application/pdf')), empty('none'));
    assert.deepEqual(await image(a, await received(a, interlacedPng(), 'i.png')), empty('none'));
  } finally { await a.cleanup(); }
});

test('an image this computer sent: the stored (sanitized, sealed) copy opens for the viewer too', async () => {
  const a = await attachmentsFixture();
  try {
    await a.f.pairWith(a.f.device(alice, 1));
    const sent = await a.relay(await a.f.ref('Alice Liddell'), 'mine.png', 'image/png', pngFixture());
    assert.equal(sent.sent, true);
    const t = await image(a, sent.messageRef);
    assert.deepEqual([t.state, t.width, t.height, at(t, 3, 2)], ['ready', pngSize.width, pngSize.height, pngPixel(3, 2)]);
  } finally { await a.cleanup(); }
});

for (const [condition, apply, lift] of [
  ['hidden (minimized)', (a) => a.protection.windowHidden(true), (a) => a.protection.windowHidden(false)],
  ['locked (lock-screen)', (a) => a.protection.screenLocked(true), (a) => a.protection.screenLocked(false)],
  ['unlinked (the store closed, as the one wipe closes it first)', (a) => { a.links.closed = true; }, (a) => { a.links.closed = false; }]]) {
  test(`${condition} ALONE: the viewer answer is protected with no pixels and nothing is decoded; lifting it answers the picture again`, async () => {
    const a = await attachmentsFixture();
    try {
      const ref = await received(a, pngFixture());
      apply(a);
      const asked = a.mediaWorker.requests.length;
      assert.deepEqual(await image(a, ref), protectedAnswer);
      assert.deepEqual(await image(a, ''), protectedAnswer, 'the protection-only form says so too');
      assert.equal(a.mediaWorker.requests.length, asked, 'protected before anything is opened or decoded');
      lift(a);
      assert.equal((await image(a, ref)).state, 'ready');
    } finally { await a.cleanup(); }
  });
}

test('the protection is consulted again once the decode returned: a window hidden while it ran still crosses no pixel', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await received(a, pngFixture()), asked = a.mediaWorker.requests.length;
    const pending = image(a, ref);
    a.protection.windowHidden(true); // after the first check (synchronous in the handler), before the worker answers
    assert.deepEqual(await pending, protectedAnswer);
    assert.equal(a.mediaWorker.requests.length, asked + 1, 'the decode did run: only the second check withheld it');
  } finally { await a.cleanup(); }
});

test('the injected protection is the guard: the viewer and the thumbnail answer from the SAME protection object', async () => {
  let linked = true;
  const a = await attachmentsFixture();
  try {
    const ref = await received(a, pngFixture());
    const handlers = { ...a.handlers, ...attachmentsBoundary(() => a.attachments, () => createMediaProtection({ linked: () => linked }, { hidden: false })) };
    const call = (channel) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload: { messageRef: ref } });
    assert.deepEqual([(await call('attachments.image')).state, (await call('attachments.thumbnail')).state], ['ready', 'ready']);
    linked = false;
    assert.deepEqual([await call('attachments.image'), await call('attachments.thumbnail')], [protectedAnswer, protectedAnswer]);
  } finally { await a.cleanup(); }
});

test('download vs decrypt stay distinct: a dropped download answers transport, a tampered one decrypt; neither is decoded', async () => {
  const a = await attachmentsFixture();
  try {
    const asked = a.mediaWorker.requests.length;
    a.store.faults.get.push('drop');
    const dropped = await received(a, pngFixture(), 'drop.png');
    assert.deepEqual(await image(a, dropped), empty('transport'));
    a.store.faults.tamper = true;
    const tampered = await received(a, pngFixture(), 'tamper.png');
    a.store.faults.tamper = false;
    assert.deepEqual(await image(a, tampered), empty('decrypt'));
    assert.equal(a.mediaWorker.requests.length, asked, 'nothing that failed transport or decryption reaches the decoder');
  } finally { await a.cleanup(); }
});

test('a worker failure answers failed (never the original bytes); the next ask forks a fresh worker and answers the picture', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await received(a, pngFixture()), spawned = a.mediaWorker.state.spawned;
    a.mediaWorker.state.fault = 'exit';
    assert.deepEqual(await image(a, ref), empty('failed'));
    a.mediaWorker.state.fault = 'garble';
    assert.deepEqual(await image(a, ref), empty('failed'), 'an off-shape reply is refused too');
    const t = await image(a, ref);
    assert.deepEqual([t.state, a.mediaWorker.state.spawned > spawned], ['ready', true]);
  } finally { await a.cleanup(); }
});

test('nothing at rest, nothing sent, nothing logged: a viewer open writes no store record or blob, makes no request and logs nothing', async () => {
  const a = await attachmentsFixture();
  const logged = [], saved = {};
  try {
    const ref = await received(a, pngFixture()), writes = a.writes.length, egress = a.egress().length;
    for (const k of ['log', 'info', 'warn', 'error', 'debug']) { saved[k] = console[k]; console[k] = (...args) => { logged.push(args); }; }
    try { assert.equal((await image(a, ref)).state, 'ready'); } finally { Object.assign(console, saved); }
    assert.deepEqual([a.writes.length, a.egress().length, logged.length], [writes, egress, 0]);
  } finally { await a.cleanup(); }
});

test('AC4 retained evidence: viewer-cases.json is stamped with the current sources and every named case re-derives identically', async () => {
  const retained = JSON.parse(await readFile(retainedFile, 'utf8'));
  assert.equal(retained.sourceDigest, await evidenceDigest(), 'a decoder/worker/check/fixture change needs a fresh `npm run viewer:evidence`');
  assert.deepEqual(encoderNeutral(retained.cases), encoderNeutral(viewerCases(prepareMedia, checkViewReply)));
  const by = Object.fromEntries(retained.cases.map((c) => [c.case, c]));
  assert.deepEqual([by['png-8x4'].view.width, by['jpeg-16x16'].view.width, by['png-2000x10-past-view-edge'].view.width], [8, 16, 1600]);
  assert.ok(retained.cases.every((c) => c.accepted && !c.carriesBytes), 'every reply passes the main process\'s check and carries no image bytes');
  assert.deepEqual(['jpeg-truncated', 'tiff-unsupported', 'not-an-image'].map((n) => by[n].reason), ['malformed', 'unsupported', 'not-image']);
});

test('the main process refuses an off-shape viewer reply: over the edge, a wrong RGBA length, image bytes riding along, a foreign id', () => {
  const good = prepareMedia({ v: 'msgr-media-decode/1', id: 4, bytes: pngFixture(), purpose: 'view' });
  assert.notEqual(checkViewReply(good, 4), null);
  assert.equal(checkViewReply({ ...good, view: { width: mainEdge + 1, height: 1, rgba: new Uint8Array((mainEdge + 1) * 4) } }, 4), null, 'over the edge');
  assert.equal(checkViewReply({ ...good, view: { ...good.view, rgba: good.view.rgba.subarray(4) } }, 4), null, 'RGBA length');
  assert.equal(checkViewReply({ ...good, bytes: pngFixture() }, 4), null, 'image bytes never ride along');
  assert.equal(checkViewReply(good, 5), null, 'another request\'s reply');
  assert.equal(checkViewReply({ ...good, view: undefined }, 4), null);
  assert.deepEqual(checkViewReply({ ...good, view: null }, 4), { ok: true, view: null });
  assert.deepEqual(prepareMedia({ v: 'msgr-media-decode/1', id: 4, bytes: pngFixture(), purpose: 'other' }), { v: 'msgr-media-decode/1', id: 4, ok: false, reason: 'malformed' });
});

test('MSGR-11.84 N1: single-flight in main: while one view is in the decoder, a second ask opens NO ciphertext (no record blob read, no whole-file decrypt) until the first settled; both then answer ready and every plaintext is zeroed', async () => {
  const hold = heldBoundary('first view held at the decoder'), handed = [];
  let views = 0;
  const a = await attachmentsFixture({ wrapMedia: (media) => ({ ...media, async view(bytes) {
    handed.push(bytes);
    if (views++ === 0) await hold.enter(bytes.length);
    return media.view(bytes);
  } }) });
  try {
    const first = await received(a, pngFixture(), 'first.png'), second = await received(a, pngFixture(), 'second.png');
    // The production boundary over the production service; the wrapper only records the ciphertext reads made by the time
    // attachments.image(second) has returned its promise (the pre-fix path reads the blob synchronously on that call).
    const entered = heldBoundary('second ask entered attachments.image');
    const service = { image: (ref) => { const p = a.attachments.image(ref); if (ref === second) void entered.enter(a.reads.entries.length); return p; } };
    const handlers = { ...a.handlers, ...attachmentsBoundary(() => service, () => a.protection) };
    const call = (messageRef) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'attachments.image', payload: { messageRef } });
    const before = a.reads.entries.length;
    const one = call(first);
    await hold.reached(1);
    assert.equal(a.reads.entries.length, before + 1, 'the first ask opened its ciphertext and is now in the decoder');
    const two = call(second);
    await entered.reached(1);
    assert.equal(entered.entries[0], before + 1, 'the second ask opened nothing while the first view was in flight');
    assert.equal(handed.length, 1, 'and handed nothing to the decoder');
    hold.release();
    const [t1, t2] = await Promise.all([one, two]);
    for (const t of [t1, t2]) {
      assert.deepEqual([t.state, t.width, t.height], ['ready', pngSize.width, pngSize.height]);
      assert.deepEqual(at(t, 3, 2), pngPixel(3, 2));
    }
    assert.equal(a.reads.entries.length, before + 2, 'one ciphertext read per ask, the second only after the first settled');
    assert.ok(handed.length === 2 && handed.every((b) => b.every((v) => v === 0)), 'each whole plaintext was zeroed once its view settled');
  } finally { await a.cleanup(); }
});

test('refused whole: a malformed ref, an unknown (not a live listed) message and an extra field never reach the store or the worker', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await received(a, pngFixture()), asked = a.mediaWorker.requests.length;
    for (const messageRef of ['../x', 'F'.repeat(32), 'a'.repeat(31), 'a'.repeat(33)]) await assert.rejects(image(a, messageRef), /capability refused/, messageRef);
    await assert.rejects(image(a, 'f'.repeat(32)), /capability refused/, 'unknown message');
    await assert.rejects(a.call('attachments.image', { messageRef: ref, path: '/tmp/x' }), /capability refused/);
    await assert.rejects(a.call('attachments.image', { messageRef: 1 }), /capability refused/);
    assert.equal(a.mediaWorker.requests.length, asked);
  } finally { await a.cleanup(); }
});
