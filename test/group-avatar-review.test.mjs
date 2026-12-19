// MSGR-6.15-DESKTOP review round: three findings on the group photo, each pinned on the production code.
//   R1: a JPEG the thumbnail decoder cannot read (progressive / arithmetic-coded, over 24 MP) was accepted at pick time and uploaded,
//       yet never shown; groups.pickPicture now refuses it (`unsupported`) in the isolated worker, with nothing uploaded.
//   R2: the pixel cache held 64 thumbnails FIFO, so above 64 listed group rows every poll re-downloaded every photo; it now holds as
//       many as the chat list can list (chats-boundary.ts maxListedChats) and a hit moves its entry to the newest end (LRU).
//   R3: groups.avatar built the whole chat list (chats.ts members()) per call; it now reads ONE listed chat (chats.ts listedChat).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { maxListedChats } from '../dist/main/chats-boundary.js';
import { createGroupAvatars, maxCachedAvatars } from '../dist/main/groups-avatar.js';
import { sealGroupAvatar } from '../dist/main/groups-codec.js';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';

/** jpegFixture with its baseline SOF0 marker rewritten to SOF2 (progressive): the sanitizer keeps it, the thumbnail decoder cannot read it. */
function progressiveJpeg() {
  const jpeg = Buffer.from(jpegFixture({ metadata: false }));
  for (let i = 2; i + 3 < jpeg.length;) {
    assert.equal(jpeg[i], 0xff, 'walking JPEG segments');
    const marker = jpeg[i + 1];
    if (marker === 0xc0) { jpeg[i + 1] = 0xc2; return jpeg; }
    i += 2 + jpeg.readUInt16BE(i + 2);
  }
  throw new Error('no SOF0 in the fixture');
}

test('MSGR-6.15 R1: a progressive JPEG (no thumbnail can be made) is refused at pick time and nothing is uploaded or published', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member', 2, 'members');
    const ref = await x.ref('Book club');
    await x.choose('progressive.jpg', progressiveJpeg());
    assert.equal((await x.call('groups.pickPicture')).state, 'unsupported', 'refused in the worker, never "New photo chosen"');
    assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state === 'saved', false, 'no picked photo to publish');
    await x.settled('after the refused pick');
    assert.equal(x.relay.uploads.length, 0, 'nothing uploaded');
    // Control: a baseline JPEG from the same fixture is still accepted.
    await x.choose('baseline.jpg', jpegFixture({ metadata: false }));
    assert.equal((await x.call('groups.pickPicture')).state, 'picked');
  } finally { await x.cleanup(); }
});

/** createGroupAvatars over fakes at the relay / worker edge: `n` groups each with one photo; counts downloads. */
function avatarsOver(n) {
  const key = randomBytes(32).toString('base64'), store = {};
  const groups = Array.from({ length: n }, () => ({ groupId: randomUUID(), id: randomUUID() }));
  const blobs = new Map(groups.map((g) => [g.id, sealGroupAvatar(Buffer.from(key, 'base64'), g.id, Buffer.from('jpeg bytes'))]));
  const counts = { downloads: 0 };
  const avatars = createGroupAvatars({
    allowed: () => true, routes: () => ({ downloadUrl: async (_auth, id) => `https://objects.example/${id}` }), auth: () => ({}),
    transfer: { get: async (url) => { counts.downloads++; return Buffer.from(blobs.get(url.split('/').pop())); } },
    media: { prepare: async () => ({ ok: true, format: 'jpeg', bytes: new Uint8Array(4), width: 1, height: 1, thumb: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } }) },
    now: () => 0, retryEveryMs: 1000 });
  const ask = (i) => avatars.avatar({ store, groupId: groups[i].groupId, groupKey: key, revision: 1, info: { revision: 1, avatarAttachmentId: groups[i].id }, live: () => true });
  return { ask, counts };
}

test('MSGR-6.15 R2: with as many group rows as the chat list can list, a second poll pass answers every photo from the cache', async () => {
  assert.ok(maxCachedAvatars >= maxListedChats, `the cache holds every listable row (${maxCachedAvatars} >= ${maxListedChats})`);
  const n = Math.max(maxListedChats, 65), { ask, counts } = avatarsOver(n);
  for (let i = 0; i < n; i++) assert.equal((await ask(i)).state, 'ready');
  assert.equal(counts.downloads, n, 'pass 1 downloads each photo once');
  for (let i = 0; i < n; i++) assert.equal((await ask(i)).state, 'ready');
  assert.equal(counts.downloads, n, 'pass 2 (the same list order, as group-avatar.js polls) downloads nothing');
});

test('MSGR-6.15 R2: the pixel cache is LRU: a hit moves its entry to the newest end, so the next eviction takes the least recently asked', async () => {
  const { ask, counts } = avatarsOver(maxCachedAvatars + 1);
  for (let i = 0; i < maxCachedAvatars; i++) await ask(i);
  await ask(0); // a hit: group 0 is now the most recently used
  await ask(maxCachedAvatars); // one more photo: evicts group 1 (FIFO would evict group 0)
  const before = counts.downloads;
  assert.equal((await ask(0)).state, 'ready');
  assert.equal(counts.downloads, before, 'group 0 is still cached');
  await ask(1);
  assert.equal(counts.downloads, before + 1, 'group 1 was the one evicted');
});

test('MSGR-6.15 R3: groups.avatar resolves its row through ONE listed-chat lookup and never builds the chat list', async () => {
  const x = await groupsFixture();
  const real = x.f.h.chats;
  try {
    const ref = await x.ref('Book club');
    // The first ask starts the group's relay refresh (at most once per refreshEveryMs, not per call); let it settle before counting.
    await x.groups.avatar(ref); await x.settled('refresh settled');
    let built = 0, looked = 0;
    x.f.h.chats = Object.freeze({ ...real, members: () => { built++; return real.members(); }, listedChat: (r) => { looked++; return real.listedChat(r); } });
    for (let i = 0; i < 3; i++) await x.groups.avatar(ref);
    assert.equal(built, 0, 'no chat-list build per avatar call');
    assert.equal(looked, 3, 'one listed-chat lookup per call');
    await assert.rejects(() => x.groups.avatar('f'.repeat(31)), /group refused/, 'a malformed ref is still refused whole');
  } finally { x.f.h.chats = real; await x.cleanup(); }
});
