// MSGR-6.15-DESKTOP: a group photo set on desktop is shown, and a PNG photo is accepted. The PRODUCTION group service (groups.ts +
// groups-avatar.ts over groups-ports.ts, the real encrypted store, the production chat list and message path) with only the relay,
// the object store's signed PUT / GET and the OS dialog faked (fixtures/groups/state.mjs + relay.mjs), and the REAL isolated media
// worker (the compiled dist/main/media-worker.js in a forked process). AC1: a member (editInfo members) sets a JPEG or a PNG and the
// photo is readable at once, from the relay's own blob; AC2: another desktop shows the same pixels after its next group refresh; AC3:
// a plain member under editInfo admins is `forbidden` with zero network calls; AC4: Remove photo clears it. Failure boundaries keep
// download (`transport`), decrypt (`decrypt`) and decode distinct. Every wait is on a production settled() signal, bounded and named.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { nonceBytes } from '../dist/main/attachments-codec.js';
import { openGroupAvatar, openGroupState, sealGroupAvatar, sealGroupState } from '../dist/main/groups-codec.js';
import { refreshEveryMs } from '../dist/main/groups.js';
import { decodeThumbnail } from '../dist/main/image-decode.js';
import { sanitizeImage } from '../dist/main/image-metadata.js';
import { crc32, jpegFixture, pngFixture, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { bookClub, bookClubKey, groupsFixture, within } from './fixtures/groups/state.mjs';

const pixels = (a) => Buffer.from(a.rgba, 'base64');
const jpegOf = (x, i = 0) => openGroupAvatar(bookClubKey, new URL(x.relay.uploads[i].url).pathname.split('/').pop(), x.relay.uploads[i].bytes);
const idOf = (x, i = 0) => new URL(x.relay.uploads[i].url).pathname.split('/').pop();
const gets = (x) => x.relay.used('GET', `/v1/groups/${bookClub}`).length;
/** The member scenario of AC1: this account a plain member while editInfo is `members`. */
async function member() { const x = await groupsFixture(); await x.bookClubRole('member', 2, 'members'); return x; }
async function setPhoto(x, bytes, name) {
  const ref = await x.ref('Book club');
  await x.choose(name, bytes);
  assert.equal((await x.call('groups.pickPicture')).state, 'picked');
  assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state, 'saved');
  await x.settled('photo saved');
  return ref;
}
/** A photo another member set: a NEWER relay record (revision + 1) naming a blob sealed under the group key; the attachment id. */
function seedPhoto(x, jpeg) {
  const id = randomUUID(), g = x.relay.groups.get(bookClub);
  x.relay.uploads.push({ url: `https://objects.example/attachments/${id}?X-Amz-Signature=1`, headers: {}, bytes: sealGroupAvatar(bookClubKey, id, jpeg) });
  g.revision += 1;
  g.stateCiphertext = sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: 0, avatarAttachmentId: id }, bookClubKey).toString('base64');
  return id;
}
const settleRefresh = (x) => x.settled('refresh settled');

test('MSGR-6.15 AC1: a member (editInfo members) sets a JPEG; the upload is a JPEG and groups.avatar shows the worker-decoded pixels at once', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x, jpegFixture({ metadata: true }), 'photo.jpg');
    assert.equal(x.relay.uploads.length, 1, 'exactly ONE blob uploaded');
    const jpeg = jpegOf(x);
    assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff], 'the blob opens to a JPEG');
    assert.equal(sanitizeImage(jpeg).ok, true);
    const state = openGroupState(Buffer.from(x.relay.groups.get(bookClub).stateCiphertext, 'base64'), bookClubKey);
    assert.equal(state.avatarAttachmentId, idOf(x), 'the PATCHed state names the blob');
    const a = await x.call('groups.avatar', { ref, stamp: '' });
    assert.equal(a.state, 'ready'); assert.equal(a.found, true);
    assert.ok(a.width >= 1 && a.width <= 160 && a.height >= 1 && a.height <= 160);
    const own = pixels(a), thumb = decodeThumbnail('jpeg', jpeg);
    assert.equal(own.length, a.width * a.height * 4, 'rgba is exactly w*h*4 bytes');
    assert.deepEqual([a.width, a.height], [thumb.width, thumb.height]);
    assert.ok(own.equals(Buffer.from(thumb.rgba)), 'the pixels are the worker\'s own decode of the uploaded JPEG');
    assert.ok(new Set(own.filter((_, i) => i % 4 === 0)).size > 1, 'not one flat colour');
    assert.match(a.stamp, /^[0-9a-f]{16}$/);
    const before = x.relay.downloads;
    const again = await x.call('groups.avatar', { ref, stamp: '' });
    assert.equal(again.stamp, a.stamp); assert.equal(x.relay.downloads, before, 'a poll answers from the pixel cache: no second download');
    assert.ok(!JSON.stringify(a).includes(idOf(x)) && !JSON.stringify(a).includes(bookClub), 'no attachment id or group id in the answer');
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 AC1: a PNG is accepted, re-encoded to a sanitized JPEG with alpha over white, and shown', async () => {
  const x = await member();
  try {
    const ref = await setPhoto(x, pngFixture({ metadata: true }), 'photo.png');
    const jpeg = jpegOf(x);
    assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff], 'a JPEG, no PNG bytes in the blob');
    assert.deepEqual([...jpeg.subarray(-2)], [0xff, 0xd9], 'EOI terminated');
    assert.equal(jpeg.includes(Buffer.from('IHDR')), false);
    const s = sanitizeImage(jpeg);
    assert.equal(s.ok, true); assert.deepEqual([s.width, s.height], [pngSize.width, pngSize.height]);
    const a = await x.call('groups.avatar', { ref, stamp: '' }), p = pixels(a);
    assert.equal(a.state, 'ready'); assert.deepEqual([a.width, a.height], [pngSize.width, pngSize.height]);
    const at = (px, py) => [...p.subarray((py * a.width + px) * 4, (py * a.width + px) * 4 + 3)];
    // (0,0) is opaque blue in the PNG; (7,3) is fully transparent (stored 210,180,45): over white it is white, not the stored colour.
    assert.ok(at(0, 0)[2] > 200 && at(0, 0)[0] < 60, `blue stays blue: ${at(0, 0)}`);
    assert.ok(at(7, 3)[2] > 170, `the transparent pixel is composited over white (blue channel ${at(7, 3)[2]}, not the stored 45)`);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 PNG boundary: an interlaced PNG (this build cannot decode it) is unsupported and uploads nothing', async () => {
  const x = await member();
  try {
    const png = Buffer.from(pngFixture({ metadata: false })), ihdr = png.subarray(16, 29);
    ihdr[12] = 1; // interlace method Adam7
    png.writeUInt32BE(crc32(Buffer.concat([Buffer.from('IHDR'), ihdr])), 29);
    await x.choose('adam7.png', png);
    const calls = x.f.h.requests.length;
    assert.equal((await x.call('groups.pickPicture')).state, 'unsupported');
    assert.equal(x.relay.uploads.length, 0); assert.equal(x.f.h.requests.length, calls, 'no network');
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 HEIC: a HEIC photo answers its own state with no network, never the generic refusal', async () => {
  const x = await member();
  try {
    const ftyp = (brand, compatible = '') => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}\0\0\0\0${compatible}`, 'latin1'), Buffer.alloc(16)]);
    const calls = x.f.h.requests.length;
    await x.choose('IMG_0001.heic', ftyp('heic'));
    assert.equal((await x.call('groups.pickPicture')).state, 'heic');
    await x.choose('IMG_0002.heic', ftyp('mif1', 'heic'));
    assert.equal((await x.call('groups.pickPicture')).state, 'heic', 'mif1 with a compatible heic brand');
    await x.choose('photo.avif', ftyp('avif'));
    assert.equal((await x.call('groups.pickPicture')).state, 'unsupported', 'AVIF keeps the generic answer');
    assert.equal(x.f.h.requests.length, calls, 'no network for any of them');
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 AC1 refresh: a phone-synced group answers none, causes ONE relay read, then shows the photo; no read before refreshEveryMs', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club');
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'none', 'no info record yet');
    await settleRefresh(x);
    assert.equal(gets(x), 1, 'exactly one GET');
    seedPhoto(x, jpegFixture({ metadata: false }));
    for (let i = 0; i < 3; i++) assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'none');
    await settleRefresh(x);
    assert.equal(gets(x), 1, 'negative control: no GET while the clock is under refreshEveryMs');
    x.advanceGroups(refreshEveryMs);
    await x.call('groups.avatar', { ref, stamp: '' }); await settleRefresh(x);
    assert.equal(gets(x), 2, 'one more GET once the gate expired');
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'ready');
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 AC2: another desktop member shows the same photo (byte-identical pixels) after its next group refresh', async () => {
  const a = await member(), b = await member();
  try {
    const refA = await setPhoto(a, jpegFixture({ metadata: true }), 'photo.jpg'), refB = await b.ref('Book club');
    // B has read the relay once before A's save landed (its refresh gate is open from that read).
    assert.equal((await b.call('groups.avatar', { ref: refB, stamp: '' })).state, 'none'); await settleRefresh(b);
    b.relay.groups.set(bookClub, structuredClone(a.relay.groups.get(bookClub))); b.relay.uploads.push(...a.relay.uploads);
    const before = gets(b);
    assert.equal((await b.call('groups.avatar', { ref: refB, stamp: '' })).state, 'none'); await settleRefresh(b);
    assert.equal(gets(b), before, 'negative control: not read again before the next group refresh');
    b.advanceGroups(refreshEveryMs);
    await b.call('groups.avatar', { ref: refB, stamp: '' }); await settleRefresh(b);
    const shown = await b.call('groups.avatar', { ref: refB, stamp: '' }), mine = await a.call('groups.avatar', { ref: refA, stamp: '' });
    assert.equal(shown.state, 'ready'); assert.equal(shown.rgba, mine.rgba, 'the same pixels as the setter shows');
    assert.equal(shown.stamp.length, 16);
  } finally { await a.cleanup(); await b.cleanup(); }
});

test('MSGR-6.15 AC3: a plain member under editInfo admins is forbidden with ZERO network calls (a green control: pre-existing)', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ref = await x.ref('Book club');
    assert.equal((await x.call('groups.info', { ref })).canEdit, false);
    await x.choose('photo.jpg', jpegFixture({ metadata: false })); // a JPEG, so this control reads the same on the pre-fix base
    assert.equal((await x.call('groups.pickPicture')).state, 'picked', 'picking itself is local');
    await x.settled('settled before counting');
    const requests = x.f.h.requests.length, uploads = x.relay.uploads.length, calls = x.relay.calls.length;
    for (const picture of ['new', 'keep', 'remove']) assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture })).state, 'forbidden');
    assert.equal(x.f.h.requests.length, requests, 'no request of any kind'); assert.equal(x.relay.uploads.length, uploads); assert.equal(x.relay.calls.length, calls);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 AC4: Remove photo clears it: none with no download, on the setter at once and on the other desktop after its refresh', async () => {
  const a = await member(), b = await member();
  try {
    const refA = await setPhoto(a, jpegFixture({ metadata: true }), 'photo.jpg'), refB = await b.ref('Book club');
    assert.equal((await a.call('groups.avatar', { ref: refA, stamp: '' })).state, 'ready');
    assert.equal((await a.call('groups.edit', { ref: refA, name: 'Book club', about: 'Tuesdays', picture: 'remove' })).state, 'saved'); await a.settled('removed');
    const downloads = a.relay.downloads, gone = await a.call('groups.avatar', { ref: refA, stamp: '' });
    assert.deepEqual([gone.state, gone.width, gone.height, gone.rgba, gone.stamp], ['none', 0, 0, '', '']);
    assert.equal(a.relay.downloads, downloads, 'no download, and no stale pixels (the cache is keyed by the attachment id)');
    assert.equal((await a.call('groups.info', { ref: refA })).picture, 'none');
    // B had converged to the photo, then Remove reaches it after its next refresh.
    b.relay.groups.set(bookClub, structuredClone(a.relay.groups.get(bookClub))); b.relay.uploads.push(...a.relay.uploads);
    const record = b.relay.groups.get(bookClub);
    record.stateCiphertext = sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: 0, avatarAttachmentId: idOf(a) }, bookClubKey).toString('base64'); record.revision -= 1;
    await b.call('groups.avatar', { ref: refB, stamp: '' }); await settleRefresh(b); b.advanceGroups(refreshEveryMs);
    await b.call('groups.avatar', { ref: refB, stamp: '' }); await settleRefresh(b);
    assert.equal((await b.call('groups.avatar', { ref: refB, stamp: '' })).state, 'ready', 'B shows the photo');
    b.relay.groups.set(bookClub, structuredClone(a.relay.groups.get(bookClub)));
    b.advanceGroups(refreshEveryMs); await b.call('groups.avatar', { ref: refB, stamp: '' }); await settleRefresh(b);
    assert.equal((await b.call('groups.avatar', { ref: refB, stamp: '' })).state, 'none', 'B clears it after its next refresh');
  } finally { await a.cleanup(); await b.cleanup(); }
});

/** A member who set a photo, then relaunched, so the service holds no pixels and the next ask must download. */
async function relaunched() {
  const x = await member();
  await setPhoto(x, jpegFixture({ metadata: true }), 'photo.jpg');
  await x.relaunch();
  return { x, ref: await x.ref('Book club') };
}

test('MSGR-6.15 failure boundaries: transport (no download URL, signed GET fails), decrypt and an undecodable blob stay distinct; a failed id is not asked again before refreshEveryMs', async () => {
  const { x, ref } = await relaunched();
  try {
    // The relay's download-url 404 (the suspected 45-day expiry of the blob) and a failing signed GET are both `transport`.
    x.relay.mode.download = '404';
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'transport'); assert.equal(x.relay.downloads, 0, 'no GET without a URL');
    x.relay.mode.download = 'ok'; x.relay.mode.fetch = 'throw';
    x.advanceGroups(refreshEveryMs);
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'transport'); assert.equal(x.relay.downloads, 1);
    for (let i = 0; i < 4; i++) assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'transport');
    assert.equal(x.relay.downloads, 1, 'the 3 s poll never hammers the relay: one download per refreshEveryMs');
    x.relay.mode.fetch = 'ok'; x.advanceGroups(refreshEveryMs);
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'ready'); assert.equal(x.relay.downloads, 2, 'retried once the clock passed refreshEveryMs');
  } finally { await x.cleanup(); }
  const t = await relaunched();
  try {
    t.x.relay.uploads[0].bytes[nonceBytes + 5] ^= 1; // one flipped ciphertext byte
    assert.equal((await t.x.call('groups.avatar', { ref: t.ref, stamp: '' })).state, 'decrypt'); assert.equal(t.x.relay.downloads, 1);
    // MSGR-11.280 nit 1: a decrypt (and an undecodable none) is final for the attachment id, so each case below starts from a fresh service
    // (an empty gate) instead of waiting out refreshEveryMs; the state words asserted are unchanged.
    await t.x.relaunch();
    t.x.relay.uploads[0].bytes = sealGroupAvatar(bookClubKey, randomUUID(), jpegFixture({ metadata: false })); // sealed under ANOTHER attachment id
    assert.equal((await t.x.call('groups.avatar', { ref: t.ref, stamp: '' })).state, 'decrypt', 'a blob bound to a different id never opens');
    await t.x.relaunch();
    t.x.relay.uploads[0].bytes = Buffer.alloc(8);
    assert.equal((await t.x.call('groups.avatar', { ref: t.ref, stamp: '' })).state, 'decrypt', 'too short to be a sealed blob');
    await t.x.relaunch();
    t.x.relay.uploads[0].bytes = sealGroupAvatar(bookClubKey, idOf(t.x), Buffer.from('this is not an image at all'));
    const none = await t.x.call('groups.avatar', { ref: t.ref, stamp: '' });
    assert.deepEqual([none.state, none.width, none.rgba], ['none', 0, ''], 'authentic but not decodable: the worker refuses it, initials stay');
  } finally { await t.x.cleanup(); }
});

test('MSGR-6.15 protection: hidden = protected with ZERO downloads; protection beginning during the decode answers protected and caches nothing', async () => {
  const { x, ref } = await relaunched();
  try {
    x.dialog.hidden = true;
    const p = await x.call('groups.avatar', { ref, stamp: '' });
    assert.deepEqual([p.state, p.width, p.rgba, p.stamp], ['protected', 0, '', '']); assert.equal(x.relay.downloads, 0);
    x.dialog.hidden = false;
    const get = x.relay.transfer.get;
    x.relay.transfer.get = async (...args) => { const blob = await get(...args); x.dialog.hidden = true; return blob; }; // protection begins after the download
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'protected'); assert.equal(x.relay.downloads, 1);
    x.relay.transfer.get = get; x.dialog.hidden = false;
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'ready', 'nothing was cached while protected: the next ask decodes again');
    assert.equal(x.relay.downloads, 2);
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 stop: stopping the service during a download yields no pixels', async () => {
  const { x, ref } = await relaunched();
  try {
    let release; const parked = new Promise((resolve) => { release = resolve; });
    const get = x.relay.transfer.get;
    x.relay.transfer.get = async (...args) => { const blob = await get(...args); await parked; return blob; };
    const pending = x.groups.avatar(ref);
    await within(x.groups.stop(), 'stop during the download'); release();
    const a = await within(pending, 'the stopped ask settles');
    assert.notEqual(a?.state, 'ready'); assert.equal(a?.rgba.length ?? 0, 0);
    x.relay.transfer.get = get;
  } finally { await x.cleanup(); }
});

test('MSGR-6.15 nothing logs: a full set, show and clear never writes to the console', async () => {
  const spies = ['log', 'info', 'warn', 'error', 'debug'].map((m) => mock.method(console, m, () => undefined));
  const x = await member();
  try {
    const ref = await setPhoto(x, jpegFixture({ metadata: true }), 'photo.jpg');
    await x.call('groups.avatar', { ref, stamp: '' });
    x.relay.mode.fetch = 'throw'; await x.relaunch(); await x.call('groups.avatar', { ref: await x.ref('Book club'), stamp: '' });
    assert.equal(spies.reduce((n, s) => n + s.mock.callCount(), 0), 0);
  } finally { mock.restoreAll(); await x.cleanup(); }
});
