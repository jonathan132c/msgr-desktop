// MSGR-14.14-DESKTOP AC1 through the PRODUCTION path (fixtures/view-once/harness.mjs: the real encrypted store, real libsignal peers,
// the production attachment path and dispatcher, the media worker's own code behind a structured-clone channel, view-once.ts composed
// as main.ts composes it). The decision runs over a CONTROLLED policy that allows the mac host (a fixture proving the rules, never
// certification: the production default refuses, see view-once-policy.test.mjs). Every wait is a named signal (heldBoundary, settled()).
// The retained pre-fix red run is fixtures/view-once/retained/msgr-14-14-prefix-red.log (fixtures/view-once/prefix-red-msgr-14-14.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { heldBoundary } from './fixtures/attachments/harness.mjs';
import { pngFixture, pngPixel, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { animatedGif } from './fixtures/attachments/gif-fixtures.mjs';
import { viewOnceFixture } from './fixtures/view-once/harness.mjs';

// Loaded dynamically so this suite loads on a pre-fix base too (the retained red run): there the assertions fail, not the import.
const { viewOnceNote = () => '' } = await import('../dist/main/view-once-security.js').catch(() => ({}));
const empty = (state, reason = '') => ({ schemaVersion: 1, state, note: viewOnceNote(state, reason), width: 0, height: 0, rgba: '' });
const rgbaOf = (t) => Buffer.from(t.rgba, 'base64');
const at = (t, x, y) => [...rgbaOf(t).subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4)];
const dataDir = (v) => v.h.linked.s.dir;
const noFrames = (state) => ({ schemaVersion: 1, state, width: 0, height: 0, frames: 0, plays: 0, delays: '', rgba: '' });
const ready = (t) => { assert.deepEqual([t.state, t.note, t.width, t.height, rgbaOf(t).length], ['ready', '', pngSize.width, pngSize.height, pngSize.width * pngSize.height * 4]); };
const pixelsAreTheImage = (t) => { for (let y = 0; y < pngSize.height; y++) for (let x = 0; x < pngSize.width; x++) assert.deepEqual(at(t, x, y), pngPixel(x, y), `pixel ${x},${y}`); };
const generic = '0123456789abcdef0123456789abcdef';

test('MSGR-14.14 AC1 consume-before-reveal: no pixel crosses until the consume record is durable; then the pixels are the image and the ciphertext is gone', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    assert.deepEqual(await v.status(ref), { schemaVersion: 1, state: 'unopened', note: '' });
    assert.equal(v.consumeRecord(ref), undefined);
    const held = heldBoundary('consume write');
    v.state.holdConsume = async () => { await held.enter('consume'); };
    let answered = false;
    const opening = v.open(ref).then((t) => { answered = true; return t; });
    await held.reached();
    assert.equal(answered, false, 'no answer (so no pixel) while the consume write is held');
    const kinds = v.log.map((e) => e.kind);
    assert.ok(kinds.indexOf('media-view') >= 0 && kinds.indexOf('media-view') < kinds.indexOf('consume-put'), 'decoded in memory first, then the consume write began');
    assert.equal(kinds.includes('consume-put-done'), false);
    assert.ok(await v.blob(ref), 'the ciphertext is still stored while the consume write is held');
    held.release();
    const t = await opening;
    ready(t); pixelsAreTheImage(t);
    assert.ok(v.log.findIndex((e) => e.kind === 'consume-put-done') >= 0, 'the consume record was durable before the answer resolved');
    await v.viewOnce.settled();
    assert.equal(await v.blob(ref), undefined, 'the ciphertext was deleted after the one view');
    assert.equal(v.record(ref).files[0].stored, false);
    assert.equal(v.thumbRecord(ref) ?? null, null);
    assert.deepEqual(Object.keys(v.consumeRecord(ref)), ['format', 'consumedAt', 'purged']);
    assert.deepEqual([v.consumeRecord(ref).format, v.consumeRecord(ref).purged], ['msgr-view-once/1', true]);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 cannot reopen after close: the second open is consumed, no new ciphertext read, no new decode; the tile reads opened', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const [row] = (await v.transcript('Alice Liddell')).slice(-1);
    assert.deepEqual([row.kind, row.attachmentState, row.fileLabel], ['viewOnce', 'unopened', 'Photo'], 'a generic tile: never the peer\'s file name');
    ready(await v.open(ref)); await v.viewOnce.settled();
    const reads = v.log.filter((e) => e.kind === 'read-blob').length, decodes = v.views.calls, workerRequests = v.mediaWorker.requests.length;
    assert.deepEqual(await v.open(ref), empty('consumed'));
    assert.deepEqual(await v.status(ref), { schemaVersion: 1, state: 'consumed', note: viewOnceNote('consumed') });
    assert.deepEqual([v.log.filter((e) => e.kind === 'read-blob').length, v.views.calls, v.mediaWorker.requests.length], [reads, decodes, workerRequests]);
    const [after] = (await v.transcript('Alice Liddell')).slice(-1);
    assert.deepEqual([after.kind, after.attachmentState, after.fileLabel], ['viewOnce', 'opened', 'Photo']);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 cannot reopen after restart: a relaunch over the same store answers consumed; a crash between the consume write and the delete is swept', async () => {
  const first = await viewOnceFixture();
  let v = first;
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    ready(await v.open(ref)); await v.viewOnce.settled();
    v = await v.restart();
    assert.deepEqual(await v.open(ref), empty('consumed'));
    assert.equal(v.views.calls, 0, 'nothing was decoded after the restart');
    // The crash window: the consume record is durable and the answer was given, but the ciphertext delete failed.
    const crashed = await v.receiveViewOnce(pngFixture(), { fileName: 'second.png' });
    v.writeHooks.delete = async () => { throw new Error('fixture: the process died here'); };
    ready(await v.open(crashed)); await v.viewOnce.settled();
    assert.equal(v.consumeRecord(crashed).purged, false, 'purge pending');
    assert.ok(await v.blob(crashed), 'the (encrypted) ciphertext is still on disk');
    delete v.writeHooks.delete;
    v = await v.restart();
    assert.deepEqual(await v.status(crashed), { schemaVersion: 1, state: 'consumed', note: viewOnceNote('consumed') });
    await v.viewOnce.settled();
    assert.equal(await v.blob(crashed), undefined, 'the sweep deleted it');
    assert.equal(v.consumeRecord(crashed).purged, true);
    assert.deepEqual(await v.open(crashed), empty('consumed'));
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 an off-schema consume record reads as consumed and is never overwritten', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const bogus = { format: 'msgr-view-once/9', consumedAt: 'yesterday', purged: 'no' };
    await v.h.store().put('inbox', `view-once/${ref}`, bogus);
    assert.deepEqual(await v.open(ref), empty('consumed'));
    assert.equal(v.views.calls, 0);
    await v.viewOnce.settled();
    assert.deepEqual(v.consumeRecord(ref), bogus, 'the record is exactly as it was');
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 cannot reopen through a race: two concurrent opens of one item answer exactly one ready and one consumed, decoded once; the generic viewer never decodes it', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture()), before = v.mediaWorker.requests.length;
    const [x, y, image] = await Promise.all([v.open(ref), v.open(ref), v.call('attachments.image', { messageRef: ref })]);
    assert.deepEqual([x.state, y.state].sort(), ['consumed', 'ready']);
    assert.deepEqual(image, { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }, 'the generic viewer answers none and decodes nothing');
    assert.equal(v.views.calls, 1);
    assert.equal(v.mediaWorker.requests.length, before + 1, 'exactly one decode request reached the worker');
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 a protect during the decode drops the pixels, zeroes the plaintext and consumes nothing; a later open still succeeds once', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const held = heldBoundary('decode');
    v.mediaWorker.state.beforeReply = async () => { await held.enter('decode'); };
    const opening = v.open(ref);
    await held.reached();
    v.viewOnce.protect();
    assert.ok(v.views.inputs[0].every((b) => b === 0), 'the owned plaintext buffer is zero the moment protect() returns');
    assert.deepEqual(v.signals, ['view-once:clear'], 'the renderer was told once, with no payload');
    v.mediaWorker.state.beforeReply = null; held.release();
    assert.deepEqual(await opening, empty('protected'));
    assert.equal(v.consumeRecord(ref), undefined, 'nothing was revealed, so nothing was consumed');
    ready(await v.open(ref));
    assert.deepEqual(await v.open(ref), empty('consumed'));
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 no unencrypted disk, cache or thumbnail copy: no thumbnail record, no save, no inline thumbnail / viewer / player, nothing on disk', async () => {
  const v = await viewOnceFixture();
  let cur = v;
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    assert.equal(v.writes.some((w) => w.kind === 'record' && w.id.startsWith('attachment-thumb/')), false, 'no thumbnail was written for the view-once download');
    assert.equal(v.thumbRecord(ref) ?? null, null);
    assert.deepEqual(await v.call('attachments.thumbnail', { messageRef: ref }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
    const reads = v.reads.entries.length, requests = v.mediaWorker.requests.length;
    assert.deepEqual(await v.call('attachments.image', { messageRef: ref }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
    assert.deepEqual([v.reads.entries.length, v.mediaWorker.requests.length], [reads, requests], 'the generic viewer opened and decoded nothing');
    v.dialogs.savePath = v.userFile('copy.png');
    assert.deepEqual(await v.call('attachments.save', { messageRef: ref }), { schemaVersion: 1, saved: false });
    assert.deepEqual(v.dialogs.saves, [], 'not even the save dialog opened');
    ready(await v.open(ref)); await v.viewOnce.settled();
    assert.equal(v.writes.some((w) => w.kind === 'record' && w.id.startsWith('attachment-thumb/')), false);
    cur = await v.restart();
    assert.deepEqual(await scanForSecrets(dataDir(cur), [pngFixture(), Buffer.from('IDAT')]), [], 'no plaintext image bytes anywhere under the data directory');
    assert.equal((await cur.transcript('Alice Liddell')).at(-1).attachmentState, 'opened');
  } finally { await cur.cleanup(); }
});

test('MSGR-14.14 AC1 a view-once GIF never plays inline and opens only as its protected first frame', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(animatedGif(), { fileName: 'loop.gif', contentType: 'image/gif' });
    const requestRef = 'a'.repeat(32), requests = v.mediaWorker.requests.length;
    assert.deepEqual(await v.call('attachments.animation', { messageRef: ref, requestRef, cancel: false }), noFrames('none'));
    assert.equal(v.mediaWorker.requests.length, requests, 'the player decoded nothing');
    const t = await v.open(ref);
    assert.equal(t.state, 'ready');
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 a download failure (transport) and a corrupt download (decrypt) are distinct, neither consumes, and Try again still re-fetches', async () => {
  const v = await viewOnceFixture();
  try {
    v.store.faults.get.push('drop');
    const ref = await v.receiveViewOnce(pngFixture());
    assert.deepEqual(await v.open(ref), empty('transport'));
    assert.equal(v.consumeRecord(ref), undefined);
    assert.deepEqual(await v.call('attachments.retry', { messageRef: ref }), { schemaVersion: 1, found: true, state: 'ready' });
    ready(await v.open(ref));
    await v.viewOnce.settled();
    v.store.faults.tamper = true;
    const bad = await v.receiveViewOnce(pngFixture(), { fileName: 'bad.png' });
    v.store.faults.tamper = false;
    assert.deepEqual(await v.open(bad), empty('decrypt'));
    assert.equal(v.consumeRecord(bad), undefined);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 stored ciphertext that no longer verifies answers decrypt and consumes nothing; a worker failure answers failed and consumes nothing', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    const file = v.record(ref).files[0], sealed = Buffer.from(await v.blob(ref));
    const flipped = Buffer.from(sealed); flipped[flipped.length - 1] ^= 1;
    await v.h.store().putAttachment(`msgr-attachment/${file.attachmentId}`, flipped);
    assert.deepEqual(await v.open(ref), empty('decrypt'));
    assert.equal(v.consumeRecord(ref), undefined);
    await v.h.store().putAttachment(`msgr-attachment/${file.attachmentId}`, sealed);
    v.mediaWorker.state.fault = 'exit';
    assert.deepEqual(await v.open(ref), empty('failed'));
    assert.equal(v.consumeRecord(ref), undefined, 'a decoder failure consumed nothing');
    ready(await v.open(ref));
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 a failed consume write reveals nothing and the item stays openable', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    v.state.failConsume = true;
    assert.deepEqual(await v.open(ref), empty('failed'));
    v.state.failConsume = false;
    ready(await v.open(ref));
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 only an incoming view-once photo opens: an ordinary attachment is none and keeps its thumbnail, viewer and Save; a file with no flag is never playable', async () => {
  const v = await viewOnceFixture();
  try {
    const plain = await v.receiveViewOnce(pngFixture(), { fileName: 'plain.png', viewOnce: false });
    assert.deepEqual(await v.open(plain), empty('none'));
    assert.equal(v.consumeRecord(plain), undefined);
    assert.equal((await v.call('attachments.thumbnail', { messageRef: plain })).state, 'ready', 'R: an ordinary image keeps its thumbnail');
    assert.equal((await v.call('attachments.image', { messageRef: plain })).state, 'ready', 'R: and its viewer');
    const row = (await v.transcript('Alice Liddell')).at(-1);
    assert.deepEqual([row.kind, row.fileLabel], ['attachment', 'plain.png']);
    // A legacy incoming record that does not carry the flag fails CLOSED: never a thumbnail, viewer picture or plaintext copy.
    const s = v.h.store(), record = v.record(plain), file = { ...record.files[0] }; delete file.viewOnce;
    await s.put('inbox', `attachment/${plain}`, { ...record, files: [file] });
    assert.equal((await v.call('attachments.thumbnail', { messageRef: plain })).state, 'none');
    assert.equal((await v.call('attachments.image', { messageRef: plain })).state, 'none');
    v.dialogs.savePath = v.userFile('legacy.png');
    assert.equal((await v.call('attachments.save', { messageRef: plain })).saved, false);
  } finally { await v.cleanup(); }
});

test('MSGR-14.14 AC1 a malformed ref or one that is not a live message refuses the whole call', async () => {
  const v = await viewOnceFixture();
  try {
    for (const messageRef of ['', 'xyz', generic.toUpperCase()]) await assert.rejects(v.open(messageRef), /capability refused/, messageRef);
    await assert.rejects(v.open(generic), /capability refused/, 'a well-formed ref no listed chat holds');
    await assert.rejects(v.status(generic), /capability refused/);
    assert.deepEqual(await v.status(''), { schemaVersion: 1, state: 'none', note: viewOnceNote('none') }, 'the protection-only form');
    assert.equal(v.views.calls, 0);
  } finally { await v.cleanup(); }
});
