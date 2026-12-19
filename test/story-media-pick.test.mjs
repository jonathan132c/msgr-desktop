// MSGR-23.21-DESKTOP (tests named MSGR-23.21): picking a story photo / video in the MAIN process, through the production dispatcher,
// story-media-pick.ts, the real file system (readPicked), the isolated media worker's own code, story-video.ts's controlled host channel
// (the duration probe) and attachments.ts over the encrypted store (fixtures/stories/pick-harness.mjs). FAKES only at the OS dialog (what the
// user chose, which filter was asked) and the playback host (the duration it reports). Every wait is a named, bounded signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { electronDialogs } from '../dist/main/attachment-ports.js';
import * as storiesSecurity from '../dist/main/stories-security.js';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { jpegFixture, metadataIn, pngFixture, tiffImage, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';
import { pickHarness } from './fixtures/stories/pick-harness.mjs';
import { fakeVideoHost } from './fixtures/stories/video-host.mjs';
import { within } from './fixtures/unlink/harness.mjs';

// Read through the namespace, so this suite loads on a pre-fix base (no such export) and fails by ASSERTION there (the retained red run).
const storyVideoTooLongNote = 'Videos can be up to 30 seconds', maxStoryVideoMs = 30_000;
const rig = async (options) => { const a = await attachmentsFixture(), p = pickHarness(a, options); return { a, p, done: () => a.cleanup() }; };
const sparse = async (path, size) => { const handle = await open(path, 'w'); try { await handle.truncate(size); } finally { await handle.close(); } };
const hex = /^[0-9a-f]{32}$/;

test('MSGR-23.21 AC1: stories.pickMedia opens the dialog in main and returns only an opaque ref', async () => {
  const { a, p, done } = await rig();
  try {
    const original = jpegFixture({ metadata: true });
    const answer = await p.pick('photo', original, 'holiday-secret-name.jpg');
    assert.equal(p.dialog.count, 1, 'ONE dialog, opened by the main process');
    assert.deepEqual(p.dialog.filters, ['photo'], 'the photo filter');
    assert.deepEqual(Object.keys(answer).sort(), ['kind', 'note', 'ref', 'schemaVersion', 'state']);
    assert.equal(answer.state, 'picked'); assert.equal(answer.kind, 'photo'); assert.equal(answer.note, ''); assert.match(answer.ref, hex);
    const wire = JSON.stringify(answer);
    for (const secret of ['holiday-secret-name', a.files, '.jpg', String(original.length)]) assert.equal(wire.includes(secret), false, `${secret} never crosses`);
    assert.equal(p.service.owns(answer.ref), true, 'the main process owns the pick it minted');
    const video = await p.pick('video', plaintextOf(4096), 'clip.mp4');
    assert.deepEqual(p.dialog.filters, ['photo', 'story-video'], 'the video picker has its own filter');
    assert.equal(video.state, 'picked'); assert.equal(video.kind, 'video');
  } finally { await done(); }
});

test('MSGR-23.21 AC1: the OS dialog filters are Images (jpg, jpeg, png) and Videos (mp4, m4v, mov); the chat\'s own pickers are unchanged', async () => {
  const asked = [];
  const dialogs = electronDialogs({ showOpenDialog: async (options) => { asked.push(options); return { canceled: false, filePaths: ['/tmp/x'] }; }, showSaveDialog: async () => ({ canceled: true }) });
  assert.equal(await dialogs.pick('photo'), '/tmp/x'); await dialogs.pick('story-video'); await dialogs.pick(true); await dialogs.pick();
  assert.deepEqual(asked.map((o) => o.filters ?? null), [[{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }], [{ name: 'Videos', extensions: ['mp4', 'm4v', 'mov'] }],
    [{ name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'm4v'] }], null]);
});

test('MSGR-23.21 AC1: a ref staged through the chat\'s attachments.begin / append is never the pick\'s: only the dialog path mints refs', async () => {
  const { a, p, done } = await rig();
  try {
    const opened = await a.call('attachments.begin', { name: 'long.mp4', type: 'video/mp4', size: 512 });
    await a.call('attachments.append', { ref: opened.ref, bytes: plaintextOf(512).toString('base64') });
    assert.equal(opened.state, 'open');
    assert.equal(p.service.owns(opened.ref), false, 'R11: a chat-staged ref is not owned');
    assert.equal(p.service.owns('0'.repeat(32)), false);
    await assert.rejects(p.call('stories.pickMedia', { kind: 'audio' }), /capability refused/, 'only photo and video');
    await assert.rejects(p.call('stories.pickMedia', {}), /capability refused/);
    assert.equal(p.dialog.count, 0, 'a refused request opens no dialog');
  } finally { await done(); }
});

test('MSGR-23.21 AC2: a picked GPS-EXIF JPEG is staged sanitized (no location bytes), and a refusal / worker failure keeps its own state', async () => {
  const { a, p, done } = await rig();
  try {
    const original = jpegFixture({ metadata: true });
    assert.ok(metadataIn(original).length > 0, 'positive control: the original carries EXIF / GPS / XMP bytes');
    const picked = await p.pick('photo', original);
    assert.equal(picked.state, 'picked');
    const staged = Buffer.concat(p.staged.appended);
    assert.ok(staged.length > 0 && staged.length < original.length, 'the sanitized bytes are what is staged');
    assert.deepEqual(metadataIn(staged), [], 'no location or camera metadata reaches the staging slot');
    assert.deepEqual([staged[0], staged[1]], [0xff, 0xd8], 'still a JPEG');
    // The failure boundary is the isolated worker: a worker failure is `failed`, an image it will not decode is `unsupported`; neither is picked.
    a.mediaWorker.state.fault = 'exit';
    assert.equal((await p.pick('photo', original)).state, 'failed');
    assert.equal((await p.pick('photo', tiffImage(), 'scan.png')).state, 'unsupported');
    assert.equal((await p.pick('photo', truncatedJpeg())).state, 'unsupported');
    assert.equal((await p.pick('photo', Buffer.from('not an image at all'), 'notes.jpg')).state, 'unsupported');
    assert.equal(p.service.owns(picked.ref), true, 'a refused pick leaves the earlier pick alone');
    assert.equal((await p.pick('photo', pngFixture({ metadata: true }), 'shot.png')).state, 'picked', 'a PNG is sanitized and picked too');
  } finally { await done(); }
});

test('MSGR-23.21 AC2: a 31 s video answers tooLong with the main-process note; nothing is staged, nothing uploaded; the 30 000 / 30 001 ms boundary', async () => {
  const host = fakeVideoHost({ length: 31_000 });
  const { a, p, done } = await rig({ host });
  try {
    const answer = await p.pick('video', plaintextOf(2048));
    assert.deepEqual(answer, { schemaVersion: 1, state: 'tooLong', ref: '', kind: 'video', note: storyVideoTooLongNote });
    assert.equal(storiesSecurity.storyVideoTooLongNote, storyVideoTooLongNote, 'the note is the main process\'s own constant');
    assert.equal(p.staged.begins, 0, 'nothing was staged');
    assert.equal(a.routeCalls.filter((c) => c.path === '/v1/attachments/upload-url').length, 0, 'zero upload-url requests');
    assert.equal(host.hosts.length, 1, 'the duration was probed in the playback host');
    assert.equal(host.last().stopped, true, 'and the probe host is stopped again');
    host.state.length = maxStoryVideoMs;
    assert.equal(storiesSecurity.maxStoryVideoMs, maxStoryVideoMs);
    assert.equal((await p.pick('video', plaintextOf(2048))).state, 'picked', '30 000 ms exactly is accepted');
    host.state.length = maxStoryVideoMs + 1;
    const over = await p.pick('video', plaintextOf(2048));
    assert.equal(over.state, 'tooLong', '30 001 ms is not'); assert.equal(over.ref, '');
    assert.equal(p.staged.begins, 1, 'only the accepted video was ever staged');
  } finally { await done(); }
});

test('MSGR-23.21 AC2: the probe\'s failure modes stay distinct: a host decode refusal is unsupported, a crash or a missed deadline is failed', async () => {
  const host = fakeVideoHost({ mode: 'decode' });
  const { p, done } = await rig({ host });
  try {
    assert.equal((await p.pick('video', plaintextOf(1024))).state, 'unsupported', 'the host cannot decode it');
    host.state.mode = 'crash';
    assert.equal((await p.pick('video', plaintextOf(1024))).state, 'failed', 'the host died');
    host.state.mode = 'hang';
    const hung = p.pick('video', plaintextOf(1024));
    await within((async () => { while (host.live().length === 0) await new Promise((resolve) => setImmediate(resolve)); })(), 'the probe\'s deadline armed', 20_000);
    host.expire();
    assert.equal((await hung).state, 'failed', 'the host missed its deadline');
    assert.equal(p.staged.begins, 0, 'none of the three staged anything');
    assert.equal((await p.pick('video', Buffer.alloc(0), 'empty.mp4')).state, 'unsupported', 'an empty file is no video');
    p.dialog.path = await p.file('not-a-video.png', plaintextOf(64));
    assert.equal((await p.call('stories.pickMedia', { kind: 'video' })).state, 'unsupported', 'a file the OS labels as an image is no video');
  } finally { await done(); }
});

test('MSGR-23.21 AC2: a photo past the image cap and a video past the 100 MiB cap are tooLarge before anything is read', async () => {
  const { p, done } = await rig();
  try {
    const photo = await p.file('big.jpg', Buffer.alloc(0));
    await sparse(photo, 33 * 1_048_576); p.dialog.path = photo;
    assert.equal((await p.call('stories.pickMedia', { kind: 'photo' })).state, 'tooLarge');
    const video = await p.file('big.mp4', Buffer.alloc(0));
    await sparse(video, 101 * 1_048_576); p.dialog.path = video;
    assert.equal((await p.call('stories.pickMedia', { kind: 'video' })).state, 'tooLarge');
    assert.equal(p.host.hosts.length, 0, 'no host was started for it');
    assert.equal(p.staged.begins, 0);
  } finally { await done(); }
});

test('MSGR-23.21: a cancelled dialog answers none and keeps the earlier pick; a pick asked while one is open is unavailable (single flight)', async () => {
  const { p, done } = await rig();
  try {
    const first = await p.pick('photo', jpegFixture());
    p.dialog.path = null;
    assert.deepEqual(await p.call('stories.pickMedia', { kind: 'photo' }), { schemaVersion: 1, state: 'none', ref: '', kind: 'photo', note: '' });
    assert.equal(p.service.owns(first.ref), true, 'cancelling the dialog keeps what was picked');
    let release;
    p.dialog.beforeReturn = () => new Promise((resolve) => { release = resolve; });
    const open = p.call('stories.pickMedia', { kind: 'photo' });
    await within((async () => { while (p.dialog.count < 3) await new Promise((resolve) => setImmediate(resolve)); })(), 'the second dialog opened', 20_000);
    assert.equal((await p.call('stories.pickMedia', { kind: 'photo' })).state, 'unavailable', 'single flight');
    assert.equal(p.dialog.count, 3, 'the refused ask opened no dialog');
    p.dialog.beforeReturn = null; release();
    assert.equal((await open).state, 'none');
  } finally { await done(); }
});

test('MSGR-23.21: a newer pick drops the earlier one; stories.dropMedia and clear() release the pinned slot', async () => {
  const { p, done } = await rig();
  try {
    const one = await p.pick('photo', jpegFixture());
    const two = await p.pick('photo', jpegFixture({ gray: true }), 'second.jpg');
    assert.notEqual(one.ref, two.ref);
    assert.equal(p.service.owns(one.ref), false, 'the newer pick replaced it'); assert.equal(p.service.owns(two.ref), true);
    assert.ok(p.staged.releases.includes(one.ref), 'its staging slot was released');
    assert.deepEqual(await p.drop(one.ref), { schemaVersion: 1, done: false }, 'a ref that is not the pick drops nothing');
    assert.deepEqual(await p.drop(two.ref), { schemaVersion: 1, done: true });
    assert.equal(p.service.owns(two.ref), false); assert.ok(p.staged.releases.includes(two.ref));
    assert.deepEqual(await p.drop(two.ref), { schemaVersion: 1, done: false }, 'once');
    const three = await p.pick('video', plaintextOf(1024));
    p.service.clear();
    assert.equal(p.service.owns(three.ref), false, 'an unlink or store change clears the pick'); assert.ok(p.staged.releases.includes(three.ref));
    assert.equal((await p.preview(three.ref)).state, 'none');
  } finally { await done(); }
});

test('MSGR-23.21 R5: chat attachments keep working while a story pick holds its slot; begin() never evicts the pinned stage', async () => {
  const { a, p, done } = await rig();
  try {
    const picked = await p.pick('video', plaintextOf(2048));
    const chatOne = await a.call('attachments.begin', { name: 'a.txt', type: 'text/plain', size: 4 });
    const chatTwo = await a.call('attachments.begin', { name: 'b.txt', type: 'text/plain', size: 4 });
    assert.deepEqual([chatOne.state, chatTwo.state], ['open', 'open'], 'two chat slots at once: the older chat slot is evicted, never the pinned one');
    assert.equal(a.attachments.pinStory(picked.ref), true, 'the pinned stage is still there');
    assert.equal((await p.drop(picked.ref)).done, true);
    assert.equal(a.attachments.pinStory(picked.ref), false, 'dropMedia released the slot');
    assert.equal((await a.call('attachments.begin', { name: 'c.txt', type: 'text/plain', size: 4 })).state, 'open', 'its capacity is back');
  } finally { await done(); }
});

test('MSGR-23.21 AC1: stories.mediaPreview asks protection FIRST and answers the thumbnail only while the window may reveal it', async () => {
  const { a, p, done } = await rig();
  try {
    const picked = await p.pick('photo', jpegFixture());
    const ready = await p.preview(picked.ref);
    assert.equal(ready.state, 'ready'); assert.deepEqual([ready.width, ready.height], [16, 16]);
    assert.equal(Buffer.from(ready.rgba, 'base64').length, 16 * 16 * 4, 'a size-consistent RGBA thumbnail');
    a.protection.screenLocked(true);
    assert.deepEqual(await p.preview(picked.ref), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' }, 'protected while the screen is locked');
    assert.deepEqual(await p.preview('f'.repeat(32)), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' }, 'protection is asked before the ref');
    a.protection.screenLocked(false);
    assert.equal((await p.preview(picked.ref)).state, 'ready');
    assert.equal((await p.preview('f'.repeat(32))).state, 'none', 'an unknown ref');
    await assert.rejects(p.call('stories.mediaPreview', { ref: 'nope' }), /capability refused/);
    const video = await p.pick('video', plaintextOf(1024));
    assert.deepEqual(await p.preview(video.ref), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }, 'a video has no poster (a named gap)');
  } finally { await done(); }
});
