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
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, heldBoundary } from './fixtures/attachments/harness.mjs';
import { entrypoint } from './fixtures/messages/harness.mjs';
import { dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { within } from './fixtures/unlink/harness.mjs';
import { pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { animatedGif, badGifs, framePixels, gifCanaries, gifDelays, gifMetadataIn, hasPostEoi, postEoiCanary, postEoiCases } from './fixtures/attachments/gif-fixtures.mjs';

const ALICE = 'Alice Liddell';
const noFrames = (state) => ({ schemaVersion: 1, state, width: 0, height: 0, frames: 0, plays: 0, delays: '', rgba: '' });
const dataDir = (a) => a.h.linked.s.dir;
let requestNumber = 0;
const request = (messageRef) => ({ messageRef, requestRef: messageRef === '' ? '' : (++requestNumber).toString(16).padStart(32, '0'), cancel: false });
const animation = (a, messageRef) => a.call('attachments.animation', request(messageRef));

for (const c of postEoiCases()) for (const via of ['relay', 'picker']) {
  test(`MSGR-11.129 post-EOI send: ${via} ${c.name} reaches the peer as exactly the sanitized GIF`, async () => {
    assert.equal(hasPostEoi(c.input), true, 'the input carries unchecked image-data payload');
    const a = await attachmentsFixture();
    try {
      const chatRef = await a.f.ref(ALICE), before = Buffer.from(c.input);
      let sent;
      if (via === 'picker') {
        const path = a.userFile('post-eoi.gif');
        await writeFile(path, c.input);
        a.dialogs.pickPath = path;
        sent = await a.call('attachments.pick', { chatRef, caption: '' });
        assert.deepEqual(await readFile(path), before, 'the picked source file stays unchanged');
      } else sent = await a.relay(chatRef, 'post-eoi.gif', 'image/gif', c.input);
      await a.settled(`post-EOI ${via} sent`);
      assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
      const got = await a.peerReceives(a.f.device(alice, 1));
      assert.equal(got.length, 1);
      assert.equal(hasPostEoi(got[0].plaintext), false, 'scan the independently decrypted peer plaintext');
      assert.deepEqual(got[0].plaintext, c.expected, 'every retained bit, block, frame and control byte is accounted for');
      assert.equal(got[0].doc.attachments[0].contentType, 'image/gif');
      assert.deepEqual(c.input, before);
      assert.equal(a.mediaWorker.requests.length, 1, 'the production worker sanitized before encryption/upload');
    } finally { await a.cleanup(); }
  });
}

for (const fault of ['exit', 'garble', 'deadline']) {
  test(`MSGR-11.129 post-EOI send failure: ${fault} leaves the file staged with no upload; retry sanitizes in a fresh worker`, async () => {
    let armed;
    const deadlineArmed = new Promise((resolve) => { armed = resolve; });
    const a = await attachmentsFixture({ mediaOptions: { timer: (fn) => { armed(fn); return () => {}; } } });
    const c = postEoiCases()[0];
    try {
      const ref = await a.f.ref(ALICE);
      a.mediaWorker.state.fault = fault === 'deadline' ? 'hang' : fault;
      const pending = a.relay(ref, 'post-eoi.gif', 'image/gif', c.input);
      const fire = await within(deadlineArmed, `${fault}: send deadline armed`);
      if (fault === 'deadline') fire();
      const failed = await within(pending, `${fault}: send failed`);
      assert.deepEqual([failed.sent, failed.state, a.routeCalls.length, a.store.calls.length], [false, 'failed', 0, 0]);
      const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
      await a.settled(`post-EOI ${fault} retry sent`);
      assert.deepEqual([retried.sent, retried.state, a.mediaWorker.state.spawned], [true, 'queued', 2]);
      const [got] = await a.peerReceives(a.f.device(alice, 1));
      assert.deepEqual(got.plaintext, c.expected);
      assert.equal(hasPostEoi(got.plaintext), false);
    } finally { await a.cleanup(); }
  });
}

test('the registry gains exactly attachments.animation, right after attachments.image: an opaque message ref in; a state, one frame size, counts, delays and RGBA out', () => {
  const keys = Object.keys(capabilities);
  assert.equal(keys.indexOf('attachments.animation'), keys.indexOf('attachments.image') + 1);
  assert.deepEqual(capabilities['attachments.animation'], { request: { messageRef: 'string', requestRef: 'string', cancel: 'boolean' },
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

test('MSGR-11.129 post-EOI animation: authenticated received payload yields only the expected frames, with no animation write', async () => {
  const c = postEoiCases().find((x) => x.name === 'multiple-frames');
  assert.equal(hasPostEoi(c.input), true);
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a, c.input);
    assert.equal(row.attachmentState, 'ready');
    const thumb = await a.call('attachments.thumbnail', { messageRef: row.messageRef });
    assert.deepEqual([thumb.state, thumb.width, thumb.height], ['ready', c.width, c.height]);
    assert.deepEqual(Buffer.from(thumb.rgba, 'base64'), framePixels(0));
    const writes = a.writes.length, asked = a.mediaWorker.requests.length;
    const anim = await animation(a, row.messageRef);
    assert.deepEqual([anim.state, anim.width, anim.height, anim.frames, anim.delays, anim.plays, 'bytes' in anim],
      ['ready', c.width, c.height, c.delays.length, c.delays.join(' '), c.plays, false]);
    assert.deepEqual(Buffer.from(anim.rgba, 'base64'), c.rgba);
    assert.equal(a.writes.length, writes, 'animation is derived in memory, never stored');
    assert.equal(a.mediaWorker.requests.length, asked + 1);
    assert.deepEqual(a.mediaWorker.requests.at(-1), c.input, 'the worker receives the authenticated original');
    const reply = a.mediaWorker.replies.at(-1);
    assert.deepEqual([reply.ok, 'bytes' in reply], [true, false], 'the worker returns frames only');
    const view = await a.call('attachments.image', { messageRef: row.messageRef });
    assert.deepEqual([view.state, view.width, view.height], ['ready', c.width, c.height]);
    assert.deepEqual(Buffer.from(view.rgba, 'base64'), framePixels(0));
  } finally { await a.cleanup(); }
});

test('AC1 received GIF: its thumbnail is the first frame of a sanitized copy; attachments.animation answers every frame, its delays and loop forever; nothing is stored for it', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    assert.equal(row.attachmentState, 'ready');
    const t = await a.call('attachments.thumbnail', { messageRef: row.messageRef });
    assert.deepEqual([t.state, t.width, t.height], ['ready', 4, 4]);
    assert.ok(Buffer.from(t.rgba, 'base64').equals(framePixels(0)));
    const writes = a.writes.length;
    const anim = await animation(a, row.messageRef);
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
    assert.equal((await animation(a, gif.messageRef)).frames, 3);
    const asked = a.mediaWorker.requests.length;
    assert.deepEqual(await animation(a, png.messageRef), noFrames('none'));
    assert.equal(a.mediaWorker.requests.length, asked, 'not a GIF: nothing decoded');
  } finally { await a.cleanup(); }
});

test('transport vs decrypt stay distinct for a received GIF, and neither decodes anything; a verified retry animates', async () => {
  const a = await attachmentsFixture();
  try {
    a.store.faults.get.push('drop');
    let row = await receivedGif(a);
    assert.deepEqual([row.attachmentState, a.mediaWorker.requests.length], ['transport', 0]);
    assert.deepEqual(await animation(a, row.messageRef), noFrames('transport'));
    a.store.faults.tamper = true;
    assert.equal((await a.call('attachments.retry', { messageRef: row.messageRef })).state, 'decrypt');
    assert.deepEqual(await animation(a, row.messageRef), noFrames('decrypt'));
    assert.equal(a.mediaWorker.requests.length, 0, 'a digest failure decodes nothing');
    a.store.faults.tamper = false;
    assert.equal((await a.call('attachments.retry', { messageRef: row.messageRef })).state, 'ready');
    [row] = (await a.transcript(ALICE)).filter((r) => r.fileLabel === 'in.gif');
    assert.equal((await animation(a, row.messageRef)).state, 'ready');
  } finally { await a.cleanup(); }
});

test('MSGR-11.129 an authenticated attachment document with the wrong AEAD key fails decrypt after a valid digest, without decoding', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    const doc = a.peerUpload(postEoiCases()[0].input, { fileName: 'wrong-key.gif', contentType: 'image/gif', timestamp: a.h.clock.now - 100 });
    const file = doc.attachments[0], key = Buffer.from(file.key, 'base64');
    key[0] ^= 1; file.key = key.toString('base64');
    assert.equal(createHash('sha256').update(a.store.objects.get(file.attachmentId)).digest('base64'), file.digest, 'ciphertext digest is valid');
    await a.f.deliver([await a.f.frame(a1, doc)]); // authenticate the wrong-key document through the real peer session
    await a.settled('authenticated wrong-key GIF received');
    const row = (await a.transcript(ALICE)).find((r) => r.fileLabel === 'wrong-key.gif');
    assert.equal(row.attachmentState, 'decrypt');
    assert.deepEqual(await animation(a, row.messageRef), noFrames('decrypt'));
    assert.equal((await a.call('attachments.retry', { messageRef: row.messageRef })).state, 'decrypt');
    assert.equal(a.mediaWorker.requests.length, 0, 'AEAD failure never reaches the decoder');
  } finally { await a.cleanup(); }
});

test('a worker failure while deriving frames is `failed` (never the original); asking again forks a fresh worker', async () => {
  const a = await attachmentsFixture();
  try {
    const row = await receivedGif(a);
    a.mediaWorker.state.fault = 'garble';
    assert.deepEqual(await animation(a, row.messageRef), noFrames('failed'));
    assert.equal((await animation(a, row.messageRef)).state, 'ready');
  } finally { await a.cleanup(); }
});

for (const [condition, apply] of [['the window is hidden', (a) => a.protection.windowHidden(true)], ['the screen is locked', (a) => a.protection.screenLocked(true)],
  ['the computer is unlinked', (a) => { a.links.closed = true; }]]) {
  test(`AC2 protection: when ${condition} ALONE, attachments.animation answers protected with no pixels, before opening anything`, async () => {
    const a = await attachmentsFixture();
    try {
      const row = await receivedGif(a), asked = a.mediaWorker.requests.length;
      apply(a);
      assert.deepEqual(await animation(a, row.messageRef), noFrames('protected'));
      assert.deepEqual(await animation(a, ''), noFrames('protected'), 'the protection-only form');
      assert.equal(a.mediaWorker.requests.length, asked, 'nothing decoded');
    } finally { await a.cleanup(); }
  });
}

test('AC2 protection is checked AGAIN after the decode: hidden while the worker ran, no frame crosses', async () => {
  const a = await attachmentsFixture(), worker = heldBoundary('protection during frame decode');
  try {
    const row = await receivedGif(a, postEoiCases().find((c) => c.name === 'multiple-frames').input);
    a.mediaWorker.state.beforeReply = (r) => r.purpose === 'frames' ? worker.enter(r) : undefined;
    const pending = animation(a, row.messageRef);
    await worker.reached();
    a.protection.windowHidden(true);
    worker.release();
    assert.deepEqual(await pending, noFrames('protected'));
    assert.ok(a.mediaWorker.delivered.at(-1).frames.rgba.every((v) => v === 0), 'protected returned pixels are erased');
    assert.ok(a.frameInputs.every((b) => b.every((v) => v === 0)), 'whole-file plaintext erased');
    a.protection.windowHidden(false);
    assert.deepEqual(await animation(a, ''), noFrames('none'), 'shown again: the protection-only form answers none');
  } finally { worker.release(); await a.cleanup(); }
});

test('whole-call refusals: a malformed ref or one that is not a live message of a listed chat is refused, nothing read or written', async () => {
  const a = await attachmentsFixture();
  try {
    await receivedGif(a);
    const writes = a.writes.length, asked = a.mediaWorker.requests.length;
    for (const payload of [request('nope'), request('f'.repeat(32)), request('A'.repeat(32)), { ...request(''), messageRef: 1 }, {}, { ...request(''), extra: 1 }]) {
      await assert.rejects(a.call('attachments.animation', payload), /capability refused/, JSON.stringify(payload));
    }
    assert.deepEqual([a.writes.length, a.mediaWorker.requests.length], [writes, asked]);
  } finally { await a.cleanup(); }
});

test('at rest and on the wire: after sending and receiving GIFs, the data directory and everything that left hold no GIF metadata canary and no frame pixels', async () => {
  const a = await attachmentsFixture();
  try {
    const input = postEoiCases().find((c) => c.name === 'multiple-frames').input;
    assert.equal(hasPostEoi(input), true);
    const row = await receivedGif(a, input);
    await a.relay(await a.f.ref(ALICE), 'out.gif', 'image/gif', input);
    await animation(a, row.messageRef);
    await a.settled('mixed');
    const frame = framePixels(1).subarray(0, 32);
    assert.deepEqual(await scanForSecrets(dataDir(a), [gifCanaries.comment, gifCanaries.xmp, gifCanaries.text, postEoiCanary, frame, frame.toString('base64')]), []);
    for (const canary of [gifCanaries.comment, gifCanaries.xmp, postEoiCanary]) assert.ok(!a.egress().includes(Buffer.from(canary)), canary);
  } finally { await a.cleanup(); }
});

test('MSGR-11.130 R1 concurrent-load admission: dispatcher flood opens at most two attachments and retains eight metadata waiters; overflow has no frames and capacity resumes', async () => {
  const a = await attachmentsFixture(), storage = heldBoundary('GIF storage admission');
  let work = [];
  try {
    const row = await receivedGif(a), before = a.reads.entries.length;
    a.reads.peak = 0; a.reads.beforeRead = (id) => storage.enter(id);
    work = Array.from({ length: 32 }, () => animation(a, row.messageRef));
    await storage.reached(2);
    assert.deepEqual(await Promise.all(work.slice(10)), Array.from({ length: 22 }, () => noFrames('busy')));
    assert.deepEqual([storage.entries.length, a.reads.active, a.reads.peak], [2, 2, 2]);
    storage.release();
    assert.ok((await within(Promise.all(work.slice(0, 10)), 'admitted GIF loads drain', 20000)).every((r) => r.state === 'ready'));
    await a.attachments.settled();
    assert.deepEqual([a.reads.entries.length - before, a.reads.peak], [10, 2], 'the eight queued loads open only after slots release');
    assert.equal((await animation(a, row.messageRef)).state, 'ready', 'capacity reused');
  } finally { storage.release(); await Promise.allSettled(work); await a.cleanup(); }
});

test('MSGR-11.130 R3 queued cancellation: fifty generations behind held storage never open cancelled files, even while protected', async () => {
  const a = await attachmentsFixture(), storage = heldBoundary('old generation storage');
  let active = [];
  try {
    const row = await receivedGif(a), before = a.mediaWorker.requests.length;
    a.reads.beforeRead = (id) => storage.enter(id);
    const first = [request(row.messageRef), request(row.messageRef)];
    active = first.map((p) => a.call('attachments.animation', p));
    await storage.reached(2);
    // Running reads keep both slots even after cancellation. Only bounded metadata is admitted behind them.
    a.protection.windowHidden(true);
    for (const p of first) assert.deepEqual(await a.call('attachments.animation', { messageRef: '', requestRef: p.requestRef, cancel: true }), noFrames('cancelled'));
    for (let generation = 0; generation < 50; generation++) {
      a.protection.windowHidden(false);
      const requests = Array.from({ length: 8 }, () => request(row.messageRef));
      const queued = requests.map((p) => a.call('attachments.animation', p));
      assert.deepEqual(await animation(a, row.messageRef), noFrames('busy'), `generation ${generation}: queue full`);
      a.protection.windowHidden(true);
      for (const p of requests) await a.call('attachments.animation', { messageRef: '', requestRef: p.requestRef, cancel: true });
      assert.deepEqual(await Promise.all(queued), requests.map(() => noFrames('cancelled')));
      assert.equal(storage.entries.length, 2, `generation ${generation}: no obsolete read`);
    }
    storage.release();
    assert.deepEqual(await Promise.all(active), first.map(() => noFrames('cancelled')), 'cancelled loads settle without pixels while protected');
    assert.equal(a.mediaWorker.requests.length, before, 'cancelled reads never submit plaintext to the worker');
    a.protection.windowHidden(false);
    assert.equal((await animation(a, row.messageRef)).state, 'ready');
  } finally { storage.release(); await Promise.allSettled(active); await a.cleanup(); }
});

test('MSGR-11.130 exact request forms, duplicate live refs and sender validation are refused by the production dispatcher', async () => {
  const a = await attachmentsFixture(), storage = heldBoundary('duplicate request held read');
  let pending;
  try {
    const row = await receivedGif(a), good = request(row.messageRef);
    const malformed = [
      { messageRef: row.messageRef }, { ...good, extra: false }, { ...good, requestRef: '' }, { ...good, requestRef: 'A'.repeat(32) },
      { ...good, cancel: true }, { ...good, cancel: 0 }, { messageRef: '', requestRef: good.requestRef, cancel: false },
      { messageRef: '', requestRef: '', cancel: true }, { messageRef: 'bad', requestRef: good.requestRef, cancel: false },
    ];
    for (const payload of malformed) {
      assert.equal(validateCapabilityRequest('attachments.animation', payload).ok, false);
      await assert.rejects(a.call('attachments.animation', payload), /capability refused/);
    }
    await assert.rejects(dispatchCapability(a.handlers, { senderUrl: `${entrypoint}?foreign`, entrypoint, channel: 'attachments.animation', payload: good }), /capability refused/);
    assert.deepEqual(await animation(a, ''), noFrames('none'));
    a.reads.beforeRead = (id) => storage.enter(id);
    pending = a.call('attachments.animation', good);
    await storage.reached();
    await assert.rejects(a.call('attachments.animation', good), /capability refused/);
    await a.call('attachments.animation', { messageRef: '', requestRef: good.requestRef, cancel: true });
    storage.release();
    assert.deepEqual(await pending, noFrames('cancelled'));
  } finally { storage.release(); await pending; await a.cleanup(); }
});

test('MSGR-11.130 R5 attachments.stop cancels queued jobs; settled waits for the running worker drain and every returned frame is zeroed', async () => {
  const a = await attachmentsFixture(), worker = heldBoundary('stop held worker');
  let work = [];
  try {
    const row = await receivedGif(a);
    a.mediaWorker.state.beforeReply = (r) => r.purpose === 'frames' ? worker.enter(r) : undefined;
    work = Array.from({ length: 10 }, () => animation(a, row.messageRef));
    await worker.reached();
    a.attachments.stop();
    let drained = false;
    const settled = a.attachments.settled().then(() => { drained = true; });
    assert.deepEqual(await Promise.all(work.slice(2)), work.slice(2).map(() => noFrames('cancelled')));
    assert.equal(drained, false, 'a running worker still owns its slot and plaintext');
    worker.release();
    assert.ok((await Promise.all(work)).every((r) => r.state === 'cancelled'));
    await within(settled, 'stopped animations settled', 20000);
    assert.equal(worker.entries.length, 1, 'queued decoder job never posted');
    assert.ok(a.mediaWorker.delivered.filter((r) => r.frames).every((r) => r.frames.rgba.every((v) => v === 0)));
    assert.ok(a.frameInputs.every((b) => b.every((v) => v === 0)), 'running and queued plaintext zeroed before settled returns');
  } finally { worker.release(); await Promise.allSettled(work); await a.cleanup(); }
});
