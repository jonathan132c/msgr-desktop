// MSGR-14.12-DESKTOP AC1 through the PRODUCTION send / receive path (fixtures/attachments/harness.mjs: the real store, outbox,
// delivery session, message path to real-libsignal peers, attachments.ts, the dispatcher, and the media worker's production
// code behind an in-process structured-clone channel). What leaves is checked OUT OF BAND: the ciphertext the object store
// captured is opened by the harness's own peer-side AEAD and that plaintext is byte-scanned for every metadata canary the GIF
// fixture carries; each scan is first shown red on the input. R2 (named regression): before this ticket a GIF streamed as a
// plain file, so Alice opened the ORIGINAL bytes (comment / XMP / ICC / plain text / trailer included); the retained pre-fix
// run is fixtures/gif/retained/prefix-red-gif.log. Then attachments.animation (the inline player's frames) through the
// production dispatcher under the unchanged media protection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { animatedGif, badGifs, framePixels, gifCanaries, gifDelays, gifMetadataIn } from './fixtures/attachments/gif-fixtures.mjs';

const ALICE = 'Alice Liddell';
const noFrames = (state) => ({ schemaVersion: 1, state, width: 0, height: 0, frames: 0, plays: 0, delays: '', rgba: '' });
const dataDir = (a) => a.h.linked.s.dir;

test('the registry gains exactly attachments.animation, right after attachments.image: an opaque message ref in; a state, one frame size, counts, delays and RGBA out', () => {
  const keys = Object.keys(capabilities);
  assert.equal(keys.indexOf('attachments.animation'), keys.indexOf('attachments.image') + 1);
  assert.deepEqual(capabilities['attachments.animation'], { request: { messageRef: 'string' },
    response: { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', frames: 'number', plays: 'number', delays: 'string', rgba: 'string' } });
});

test('AC1 R2 drop/paste: a GIF carrying a comment, XMP, an ICC block, a plain-text block and trailing bytes is sanitized BEFORE sealing; Alice opens an animated GIF with none of it', async () => {
  const input = animatedGif();
  assert.deepEqual(gifMetadataIn(input), ['comment', 'xmp', 'icc', 'text', 'trailer'], 'canary: the input carries every metadata block');
  const a = await attachmentsFixture();
  try {
    const sent = await a.relay(await a.f.ref(ALICE), 'party.gif', 'image/gif', input);
    await a.settled('gif sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(gifMetadataIn(got.plaintext), [], 'the received file carries no metadata byte');
    assert.ok(got.plaintext.equals(animatedGif({ metadata: false })), 'still the whole animated GIF: every frame, delay and the loop');
    assert.equal(got.doc.attachments[0].contentType, 'image/gif');
    assert.deepEqual(gifMetadataIn(Buffer.concat(a.store.calls.map((c) => c.body ?? Buffer.alloc(0)))), [], 'nothing readable in what the object store got');
    assert.equal(a.mediaWorker.requests.length, 1, 'the isolated worker was handed it exactly once');
  } finally { await a.cleanup(); }
});

test('AC1 picker: the same GIF picked in the main-process dialog is sanitized before sealing; the user\'s file on disk is untouched', async () => {
  const a = await attachmentsFixture();
  try {
    const path = a.userFile('loop.gif');
    await writeFile(path, animatedGif());
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: await a.f.ref(ALICE), caption: '' });
    await a.settled('gif picked');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(gifMetadataIn(got.plaintext), []);
    assert.ok((await readFile(path)).equals(animatedGif()));
  } finally { await a.cleanup(); }
});

test('AC1 invalid / malicious media is decided in the isolated worker and refused whole BEFORE any request or write: malformed ones image-malformed, ones past the bounds image-unsupported', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    for (const [name, make] of Object.entries(badGifs)) {
      const { bytes, reason } = make(), before = a.mediaWorker.requests.length;
      const answer = await a.relay(ref, `${name}.gif`, 'image/gif', bytes);
      assert.deepEqual([answer.sent, answer.state, answer.messageRef], [false, reason === 'malformed' ? 'image-malformed' : 'image-unsupported', ''], name);
      assert.equal(a.mediaWorker.requests.length, before + 1, `${name}: the worker decided it`);
    }
    assert.deepEqual([a.routeCalls.length, a.store.calls.length, a.writes.length], [0, 0, 0], 'no slot asked, no PUT, no store write');
    assert.equal((await a.call('attachments.begin', { name: 'x.pdf', type: 'application/pdf', size: 10 })).state, 'open', 'nothing left staged');
  } finally { await a.cleanup(); }
});

test('a worker that exits mid-request fails the GIF send ("failed", staged) and never sends the original; Send again sanitizes in a re-forked worker', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    a.mediaWorker.state.fault = 'exit';
    const failed = await a.relay(ref, 'p.gif', 'image/gif', animatedGif());
    assert.deepEqual([failed.sent, failed.state, a.routeCalls.length, a.store.calls.length], [false, 'failed', 0, 0]);
    const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
    await a.settled('retried');
    assert.deepEqual([retried.sent, retried.state, a.mediaWorker.state.spawned], [true, 'queued', 2]);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(gifMetadataIn(got.plaintext), []);
  } finally { await a.cleanup(); }
});

/** A GIF received from Alice (her client did NOT strip it), downloaded and verified; its transcript row. */
async function receivedGif(a, bytes = animatedGif()) {
  const a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(bytes, { fileName: 'in.gif', contentType: 'image/gif', timestamp: a.h.clock.now - 100 }))]);
  await a.settled('received');
  return (await a.transcript(ALICE)).find((r) => r.fileLabel === 'in.gif');
}

test('AC1 received GIF: its thumbnail is the first frame of a sanitized copy; attachments.animation answers every frame, its delays and loop forever; nothing is stored for it', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    assert.equal(row.attachmentState, 'ready');
    const t = await a.call('attachments.thumbnail', { messageRef: row.messageRef });
    assert.deepEqual([t.state, t.width, t.height], ['ready', 4, 4]);
    assert.ok(Buffer.from(t.rgba, 'base64').equals(framePixels(0)));
    const writes = a.writes.length;
    const anim = await a.call('attachments.animation', { messageRef: row.messageRef });
    assert.deepEqual([anim.state, anim.width, anim.height, anim.frames, anim.plays, anim.delays], ['ready', 4, 4, 3, 0, gifDelays.join(' ')]);
    assert.ok(Buffer.from(anim.rgba, 'base64').equals(Buffer.concat([0, 1, 2].map(framePixels))), 'the measured frames, in order');
    assert.equal(a.writes.length, writes, 'derived on demand: nothing written');
    assert.deepEqual(gifMetadataIn(a.mediaWorker.requests.at(-1)), gifMetadataIn(animatedGif()), 'fixture: the worker was handed the peer\'s file as it came');
    // The viewer's picture of a GIF is its first frame (MSGR-14.11-DESKTOP's channel, unchanged shape).
    const view = await a.call('attachments.image', { messageRef: row.messageRef });
    assert.ok(Buffer.from(view.rgba, 'base64').equals(framePixels(0)));
  } finally { await a.cleanup(); }
});

test('the sender\'s own GIF animates from what was sealed; a PNG answers none WITHOUT being opened or handed to the worker', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE);
    const gif = await a.relay(ref, 'own.gif', 'image/gif', animatedGif()), png = await a.relay(ref, 'own.png', 'image/png', pngFixture());
    await a.settled('both sent');
    assert.equal((await a.call('attachments.animation', { messageRef: gif.messageRef })).frames, 3);
    const asked = a.mediaWorker.requests.length;
    assert.deepEqual(await a.call('attachments.animation', { messageRef: png.messageRef }), noFrames('none'));
    assert.equal(a.mediaWorker.requests.length, asked, 'not a GIF: nothing decoded');
  } finally { await a.cleanup(); }
});

test('transport vs decrypt stay distinct for a received GIF, and neither decodes anything; a verified retry animates', async () => {
  const a = await attachmentsFixture();
  try {
    a.store.faults.get.push('drop');
    let row = await receivedGif(a);
    assert.deepEqual([row.attachmentState, a.mediaWorker.requests.length], ['transport', 0]);
    assert.deepEqual(await a.call('attachments.animation', { messageRef: row.messageRef }), noFrames('transport'));
    a.store.faults.tamper = true;
    assert.equal((await a.call('attachments.retry', { messageRef: row.messageRef })).state, 'decrypt');
    assert.deepEqual(await a.call('attachments.animation', { messageRef: row.messageRef }), noFrames('decrypt'));
    assert.equal(a.mediaWorker.requests.length, 0, 'a digest failure decodes nothing');
    a.store.faults.tamper = false;
    assert.equal((await a.call('attachments.retry', { messageRef: row.messageRef })).state, 'ready');
    [row] = (await a.transcript(ALICE)).filter((r) => r.fileLabel === 'in.gif');
    assert.equal((await a.call('attachments.animation', { messageRef: row.messageRef })).state, 'ready');
  } finally { await a.cleanup(); }
});

test('a worker failure while deriving frames is `failed` (never the original); asking again forks a fresh worker', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    a.mediaWorker.state.fault = 'garble';
    assert.deepEqual(await a.call('attachments.animation', { messageRef: row.messageRef }), noFrames('failed'));
    assert.equal((await a.call('attachments.animation', { messageRef: row.messageRef })).state, 'ready');
  } finally { await a.cleanup(); }
});

for (const [condition, apply] of [['the window is hidden', (a) => a.protection.windowHidden(true)], ['the screen is locked', (a) => a.protection.screenLocked(true)],
  ['the computer is unlinked', (a) => { a.links.closed = true; }]]) {
  test(`AC2 protection: when ${condition} ALONE, attachments.animation answers protected with no pixels, before opening anything`, async () => {
    const a = await attachmentsFixture();
    try {
      const row = await receivedGif(a), asked = a.mediaWorker.requests.length;
      apply(a);
      assert.deepEqual(await a.call('attachments.animation', { messageRef: row.messageRef }), noFrames('protected'));
      assert.deepEqual(await a.call('attachments.animation', { messageRef: '' }), noFrames('protected'), 'the protection-only form');
      assert.equal(a.mediaWorker.requests.length, asked, 'nothing decoded');
    } finally { await a.cleanup(); }
  });
}

test('AC2 protection is checked AGAIN after the decode: hidden while the worker ran, no frame crosses', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    const pending = a.call('attachments.animation', { messageRef: row.messageRef });
    a.protection.windowHidden(true);
    assert.deepEqual(await pending, noFrames('protected'));
    a.protection.windowHidden(false);
    assert.deepEqual(await a.call('attachments.animation', { messageRef: '' }), noFrames('none'), 'shown again: the protection-only form answers none');
  } finally { await a.cleanup(); }
});

test('whole-call refusals: a malformed ref or one that is not a live message of a listed chat is refused, nothing read or written', async () => {
  const a = await attachmentsFixture();
  try {
    await receivedGif(a);
    const writes = a.writes.length, asked = a.mediaWorker.requests.length;
    for (const payload of [{ messageRef: 'nope' }, { messageRef: 'f'.repeat(32) }, { messageRef: 'A'.repeat(32) }, { messageRef: 1 }, {}, { messageRef: '', extra: 1 }]) {
      await assert.rejects(a.call('attachments.animation', payload), /capability refused/, JSON.stringify(payload));
    }
    assert.deepEqual([a.writes.length, a.mediaWorker.requests.length], [writes, asked]);
  } finally { await a.cleanup(); }
});

test('at rest and on the wire: after sending and receiving GIFs, the data directory and everything that left hold no GIF metadata canary and no frame pixels', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    await a.relay(await a.f.ref(ALICE), 'out.gif', 'image/gif', animatedGif());
    await a.call('attachments.animation', { messageRef: row.messageRef });
    await a.settled('mixed');
    const frame = framePixels(1).subarray(0, 32);
    assert.deepEqual(await scanForSecrets(dataDir(a), [gifCanaries.comment, gifCanaries.xmp, gifCanaries.text, frame, frame.toString('base64')]), []);
    for (const canary of [gifCanaries.comment, gifCanaries.xmp]) assert.ok(!a.egress().includes(Buffer.from(canary)), canary);
  } finally { await a.cleanup(); }
});
