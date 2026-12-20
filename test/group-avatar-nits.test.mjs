// MSGR-11.280-DESKTOP (review nits of MSGR-6.15-DESKTOP), main side. Each addressed nit has a test that is RED on the pre-fix base
// (fixtures/groups/prefix-red-msgr-11-280.mjs <base> retains the run); each DECLINED nit pins the behavior kept as a GREEN control plus
// its source comment, which is red on the base.
//   N1  a decrypt failure and an undecodable photo are final for (group, attachment id); transport and the worker still retry.
//   N2  the request carries the painted stamp and a matching one answers `unchanged` (no pixels), through the production dispatcher.
//   N3  (declined) the per-poll listed-chat lookup is not memoised or batched: one lookup per call, never fail-open.
//   N4  (in part, cadence declined) an unchanged-revision refresh decodes the linked state once; the per-row GET cadence is kept.
// Every wait is on a production settled() signal or an injected clock; no sleep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { nonceBytes } from '../dist/main/attachments-codec.js';
import { createGroupAvatars } from '../dist/main/groups-avatar.js';
import { sealGroupAvatar, sealGroupState } from '../dist/main/groups-codec.js';
import { refreshEveryMs } from '../dist/main/groups.js';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { bookClub, bookClubKey, groupsFixture } from './fixtures/groups/state.mjs';
import { entrypoint } from './fixtures/messages/harness.mjs';

const src = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const retryEveryMs = 1000, refused = /capability refused/, REF = 'ab'.repeat(16), S = '0123456789abcdef';

// ---- N1: the failed gate -------------------------------------------------------------------------------------------------------------
/** createGroupAvatars over fakes at the relay / worker edge only: one group, an injected clock, counted downloads and worker calls. */
function avatarsOver(options = {}) {
  const key = randomBytes(32), groupId = randomUUID(), id = randomUUID(), clock = { now: 0 }, counts = { downloads: 0, prepares: 0 };
  const blobs = new Map([[id, options.blob ?? sealGroupAvatar(key, id, Buffer.from('jpeg bytes'))]]);
  const mode = { download: 'ok', get: 'ok', prepare: options.prepare ?? 'ok' };
  const good = { ok: true, format: 'jpeg', bytes: new Uint8Array(4), width: 1, height: 1, thumb: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } };
  const outcomes = { ok: () => good, refused: () => ({ ok: false, reason: 'malformed' }), png: () => ({ ...good, format: 'png' }), nothumb: () => ({ ...good, thumb: null }) };
  const avatars = createGroupAvatars({
    allowed: () => true, auth: () => ({}),
    routes: () => ({ downloadUrl: async (_auth, asked) => { if (mode.download === '404') throw new Error('404'); return `https://objects.example/${asked}`; } }),
    transfer: { get: async (url) => { counts.downloads++; if (mode.get === 'throw') throw new Error('network'); return Buffer.from(blobs.get(url.split('/').pop())); } },
    media: { prepare: async () => { counts.prepares++; if (mode.prepare === 'reject') throw new Error('worker'); return outcomes[mode.prepare](); } },
    now: () => clock.now, retryEveryMs });
  const store = {}, target = (over = {}) => ({ store, groupId, groupKey: key.toString('base64'), revision: 1,
    info: { revision: 1, avatarAttachmentId: id }, live: () => true, ...over });
  return { avatars, clock, counts, mode, blobs, id, key, store, ask: (over) => avatars.avatar(target(over)) };
}
const later = (x) => { x.clock.now += 10 * retryEveryMs; };

test('MSGR-11.280 N1: a decrypt failure (a blob bound to another id) is final: it is not downloaded again however long the clock runs', async () => {
  const x = avatarsOver();
  x.blobs.set(x.id, sealGroupAvatar(x.key, randomUUID(), Buffer.from('jpeg bytes'))); // sealed under ANOTHER attachment id
  assert.equal((await x.ask()).state, 'decrypt'); assert.equal(x.counts.downloads, 1);
  later(x);
  assert.equal((await x.ask()).state, 'decrypt');
  assert.equal(x.counts.downloads, 1, 'the same bytes can never open: no second download');
});

test('MSGR-11.280 N1: a blob too short to be sealed is final the same way', async () => {
  const x = avatarsOver({ blob: Buffer.alloc(8) });
  assert.equal((await x.ask()).state, 'decrypt'); later(x);
  assert.equal((await x.ask()).state, 'decrypt'); assert.equal(x.counts.downloads, 1);
});

for (const [name, prepare] of [['a sanitizer refusal', 'refused'], ['a non-JPEG answer', 'png'], ['a photo with no thumbnail', 'nothumb']]) {
  test(`MSGR-11.280 N1: an undecodable photo (${name}) is final: neither downloaded nor handed to the worker again`, async () => {
    const x = avatarsOver({ prepare });
    assert.equal((await x.ask()).state, 'none'); assert.deepEqual([x.counts.downloads, x.counts.prepares], [1, 1]);
    later(x);
    assert.equal((await x.ask()).state, 'none');
    assert.deepEqual([x.counts.downloads, x.counts.prepares], [1, 1], 'no second download, no second worker call');
  });
}

test('MSGR-11.280 N1: a final gate ends on a new attachment id, clear(), a store change; it never ends by the clock alone', async () => {
  const x = avatarsOver();
  x.blobs.set(x.id, Buffer.alloc(8));
  assert.equal((await x.ask()).state, 'decrypt'); later(x); later(x);
  assert.equal((await x.ask()).state, 'decrypt'); assert.equal(x.counts.downloads, 1, 'timer expiry is not an explicit stop');
  // A replaced photo is a new key: it loads at once.
  const fresh = randomUUID(); x.blobs.set(fresh, sealGroupAvatar(x.key, fresh, Buffer.from('jpeg bytes')));
  assert.equal((await x.ask({ info: { revision: 1, avatarAttachmentId: fresh } })).state, 'ready'); assert.equal(x.counts.downloads, 2);
  // clear() (stop() / a wipe) and a store change drop the gate: the next ask downloads again.
  x.avatars.clear();
  assert.equal((await x.ask()).state, 'decrypt'); assert.equal(x.counts.downloads, 3, 'clear() let the next ask download again');
  assert.equal((await x.ask()).state, 'decrypt'); assert.equal(x.counts.downloads, 3, 'and the gate is final again');
  assert.equal((await x.ask({ store: {} })).state, 'decrypt'); assert.equal(x.counts.downloads, 4, 'a store change let the next ask download again');
});

test('MSGR-11.280 N1: transport (no download URL, a failing signed GET) is still retried once refreshEveryMs passed, and stays distinct from decrypt', async () => {
  const x = avatarsOver();
  x.mode.get = 'throw';
  assert.equal((await x.ask()).state, 'transport'); assert.equal(x.counts.downloads, 1);
  x.clock.now += retryEveryMs - 1;
  assert.equal((await x.ask()).state, 'transport'); assert.equal(x.counts.downloads, 1, 'not before retryEveryMs');
  x.clock.now += 1; x.mode.get = 'ok';
  assert.equal((await x.ask()).state, 'ready'); assert.equal(x.counts.downloads, 2, 'retried once the clock passed');
  const y = avatarsOver();
  y.mode.download = '404';
  assert.equal((await y.ask()).state, 'transport'); later(y); y.mode.download = 'ok';
  assert.equal((await y.ask()).state, 'ready', 'the relay answering again ends the transport gate');
});

test('MSGR-11.280 N1: a worker failure (`failed`) is still retried once the clock passed', async () => {
  const x = avatarsOver({ prepare: 'reject' });
  assert.equal((await x.ask()).state, 'failed'); assert.equal(x.counts.prepares, 1);
  assert.equal((await x.ask()).state, 'failed'); assert.equal(x.counts.prepares, 1, 'not before retryEveryMs');
  later(x); x.mode.prepare = 'ok';
  assert.equal((await x.ask()).state, 'ready'); assert.equal(x.counts.prepares, 2);
});

/** A member (editInfo members) who set a photo, then relaunched, so the service holds no pixels and the next ask must download. */
async function relaunched() {
  const x = await groupsFixture(); await x.bookClubRole('member', 2, 'members');
  const ref = await x.ref('Book club');
  await x.choose('photo.jpg', jpegFixture({ metadata: true }));
  assert.equal((await x.call('groups.pickPicture')).state, 'picked');
  assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state, 'saved');
  await x.settled('photo saved');
  await x.relaunch();
  return { x, ref: await x.ref('Book club') };
}

test('MSGR-11.280 N1: through the production service a flipped ciphertext byte is downloaded ONCE however long refresh time passes', async () => {
  const { x, ref } = await relaunched();
  try {
    x.relay.uploads[0].bytes[nonceBytes + 5] ^= 1; // one flipped ciphertext byte
    assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'decrypt'); assert.equal(x.relay.downloads, 1);
    for (let i = 0; i < 3; i++) { x.advanceGroups(refreshEveryMs); assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'decrypt'); await x.settled('refresh'); }
    assert.equal(x.relay.downloads, 1, 'a poll every 3 s for a day would not re-download a blob that can never open');
    await x.relaunch();
    assert.equal((await x.call('groups.avatar', { ref: await x.ref('Book club'), stamp: '' })).state, 'decrypt');
    assert.equal(x.relay.downloads, 2, 'a relaunch (stop() and a new service) is an explicit end of the gate');
  } finally { await x.cleanup(); }
});

// ---- N2: the stamp -------------------------------------------------------------------------------------------------------------------
const ask = (answer, payload) => dispatchCapability({ 'groups.avatar': async () => answer }, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload });
const unchanged = (extra = {}) => ({ schemaVersion: 1, found: true, state: 'unchanged', width: 0, height: 0, rgba: '', stamp: S, ...extra });

test('MSGR-11.280 N2: the registry holds groups.avatar with the stamp in its request; \'\' and 16 lowercase hex pass, everything else is refused before the handler', async () => {
  assert.deepEqual(capabilities['groups.avatar'].request, { ref: 'string', stamp: 'string' });
  let ran = 0;
  const run = (payload) => dispatchCapability({ 'groups.avatar': async () => { ran++; return unchanged(); } }, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload });
  for (const stamp of ['', S]) assert.deepEqual(await run({ ref: REF, stamp }), unchanged());
  assert.equal(ran, 2);
  for (const payload of [{ ref: REF }, { ref: REF, stamp: 'ABCDEF0123456789' }, { ref: REF, stamp: '0123456789abcde' }, { ref: REF, stamp: `${S}0` }, { ref: REF, stamp: 7 },
    { ref: REF, stamp: S, extra: 1 }]) await assert.rejects(run(payload), refused, JSON.stringify(payload));
  assert.equal(ran, 2, 'refused before the handler ran');
});

test('MSGR-11.280 N2: `unchanged` is accepted only as found:true, 0 x 0, no pixels and a 16-hex stamp; anything else is refused whole', async () => {
  assert.deepEqual(await ask(unchanged(), { ref: REF, stamp: S }), unchanged());
  const bad = [unchanged({ stamp: '' }), unchanged({ stamp: 'ABCDEF0123456789' }), unchanged({ rgba: Buffer.alloc(4).toString('base64'), width: 1, height: 1 }), unchanged({ width: 1 }),
    unchanged({ height: 1 }), unchanged({ rgba: 'AAAA' }), unchanged({ found: false }), unchanged({ extra: 1 })];
  for (const answer of bad) await assert.rejects(ask(answer, { ref: REF, stamp: S }), refused, JSON.stringify(answer));
});

/** A member who set a photo through the production service; the ref. */
async function withPhoto() {
  const x = await groupsFixture(); await x.bookClubRole('member', 2, 'members');
  const ref = await x.ref('Book club');
  const set = async (bytes) => {
    await x.choose('photo.jpg', bytes);
    assert.equal((await x.call('groups.pickPicture')).state, 'picked');
    assert.equal((await x.call('groups.edit', { ref, name: 'Book club', about: 'Tuesdays', picture: 'new' })).state, 'saved');
    await x.settled('photo saved');
  };
  await set(jpegFixture({ metadata: true }));
  return { x, ref, set };
}

test('MSGR-11.280 N2: the boundary answers `unchanged` for the stamp it last gave, with no pixels and no download; a ready answer still carries them', async () => {
  const { x, ref } = await withPhoto();
  try {
    const first = await x.call('groups.avatar', { ref, stamp: '' });
    assert.equal(first.state, 'ready'); assert.match(first.stamp, /^[0-9a-f]{16}$/); assert.ok(first.rgba.length > 0);
    const downloads = x.relay.downloads;
    const same = await x.call('groups.avatar', { ref, stamp: first.stamp });
    assert.deepEqual(same, { schemaVersion: 1, found: true, state: 'unchanged', width: 0, height: 0, rgba: '', stamp: first.stamp });
    assert.equal(x.relay.downloads, downloads, 'no download');
    // R2-a (green control after the fix): a valid but different stamp is not the current photo's: the full answer.
    const other = await x.call('groups.avatar', { ref, stamp: first.stamp === S ? 'fedcba9876543210' : S });
    assert.deepEqual([other.state, other.rgba, other.stamp], ['ready', first.rgba, first.stamp]);
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N2: R2-b a replaced photo answers the OLD stamp with the full new photo, never `unchanged`', async () => {
  const { x, ref, set } = await withPhoto();
  try {
    const old = await x.call('groups.avatar', { ref, stamp: '' });
    await set(jpegFixture({ metadata: false }));
    const now = await x.call('groups.avatar', { ref, stamp: old.stamp });
    assert.equal(now.state, 'ready'); assert.notEqual(now.stamp, old.stamp); assert.ok(now.rgba.length > 0);
    assert.equal((await x.call('groups.avatar', { ref, stamp: now.stamp })).state, 'unchanged');
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N2: R2-c while media protection holds a matching stamp is `protected`, never `unchanged`; R2-d an unlisted ref is found:false none', async () => {
  const { x, ref } = await withPhoto();
  try {
    const first = await x.call('groups.avatar', { ref, stamp: '' });
    x.dialog.hidden = true;
    const p = await x.call('groups.avatar', { ref, stamp: first.stamp });
    assert.deepEqual([p.state, p.width, p.rgba, p.stamp], ['protected', 0, '', '']);
    x.dialog.hidden = false;
    const gone = await x.call('groups.avatar', { ref: REF, stamp: first.stamp });
    assert.deepEqual(gone, { schemaVersion: 1, found: false, state: 'none', width: 0, height: 0, rgba: '', stamp: '' });
  } finally { await x.cleanup(); }
});

// ---- N3 (declined) -------------------------------------------------------------------------------------------------------------------
test('MSGR-11.280 N3 (declined): the reason is a source comment on listedGroup, where the nit applies', async () => {
  const text = await src('src/main/groups.ts'), at = text.indexOf('const listedGroup = '), note = text.indexOf('MSGR-11.280-DESKTOP nit 3 DECLINED');
  assert.ok(at > 0 && note > 0, 'listedGroup and the declined note exist');
  assert.ok(at - note > 0 && at - note < 2500, 'the note sits in listedGroup\'s own doc block');
  assert.match(text.slice(note, at), /fails OPEN/);
});

test('MSGR-11.280 N3 (declined): one listed-chat lookup per call (a stamped ask too), no chat list built, and a group that left the list answers found:false at once', async () => {
  const { x, ref } = await withPhoto();
  const real = x.f.h.chats;
  try {
    const first = await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('refresh settled');
    let built = 0, looked = 0;
    x.f.h.chats = Object.freeze({ ...real, members: () => { built++; return real.members(); }, listedChat: (r) => { looked++; return real.listedChat(r); } });
    await x.call('groups.avatar', { ref, stamp: '' }); await x.call('groups.avatar', { ref, stamp: first.stamp }); await x.call('groups.avatar', { ref, stamp: first.stamp });
    assert.equal(built, 0, 'no chat-list build per avatar call'); assert.equal(looked, 3, 'one lookup per call, whichever the answer');
    x.f.h.chats = real;
    const id = real.members().find((m) => m.row.ref === ref).id;
    await real.removeLocal(id); // Delete (this device only): the group is no longer listed
    const after = await x.call('groups.avatar', { ref, stamp: first.stamp });
    assert.deepEqual([after.found, after.state, after.rgba, after.stamp], [false, 'none', '', ''], 'nothing is memoised: the very next ask sees the de-listing');
  } finally { x.f.h.chats = real; await x.cleanup(); }
});

// ---- N4 (in part) --------------------------------------------------------------------------------------------------------------------
test('MSGR-11.280 N4 (cadence declined): the reason is a source comment at the avatar() refreshSoon call, where the nit applies', async () => {
  const text = await src('src/main/groups.ts'), call = text.indexOf('if (ports.allowed()) refreshSoon('), note = text.indexOf('MSGR-11.280-DESKTOP nit 4 (the cadence DECLINED)');
  assert.ok(call > 0 && note > 0, 'the call and the declined note exist');
  assert.ok(call - note > 0 && call - note < 2500, 'the note sits right above the refreshSoon call');
  assert.match(text.slice(note, call), /one GET per group per refreshEveryMs/);
});

test('MSGR-11.280 N4 (cadence declined): one GET per group per refreshEveryMs however many polls, and none while protected', async () => {
  const { x, ref } = await withPhoto();
  const gets = () => x.relay.used('GET', `/v1/groups/${bookClub}`).length;
  try {
    await x.settled('after the set');
    const base = gets();
    await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('first refresh');
    const afterFirst = gets();
    for (let i = 0; i < 5; i++) await x.call('groups.avatar', { ref, stamp: '' });
    await x.settled('polls');
    assert.equal(gets(), afterFirst, `K = 5 polls under refreshEveryMs add no GET (the first read made ${afterFirst - base})`);
    x.advanceGroups(refreshEveryMs);
    for (let i = 0; i < 5; i++) await x.call('groups.avatar', { ref, stamp: '' });
    await x.settled('after the gate');
    assert.equal(gets(), afterFirst + 1, 'exactly one more GET after refreshEveryMs');
    x.dialog.hidden = true; x.advanceGroups(refreshEveryMs);
    for (let i = 0; i < 5; i++) assert.equal((await x.call('groups.avatar', { ref, stamp: '' })).state, 'protected');
    await x.settled('protected');
    assert.equal(gets(), afterFirst + 1, 'protected: no read, no network');
  } finally { await x.cleanup(); }
});

test('MSGR-11.280 N4: an unchanged-revision refresh decodes the linked state ONCE; a newer relay revision still applies', async () => {
  const { x, ref } = await withPhoto();
  const real = x.f.h.store, store = real(), counts = { linked: 0 };
  // The store is a frozen record of closures: a view with the same methods and a counting get (one instance, so identity checks hold).
  const counted = Object.freeze({ ...store, get: (ns, id) => { if (ns === 'profile' && id === 'linked-state') counts.linked++; return store.get(ns, id); } });
  x.f.h.store = () => (real() === store ? counted : real());
  try {
    await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('gate opened');
    counts.linked = 0;
    await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('no refresh: the gate is closed');
    const baseline = counts.linked;
    x.advanceGroups(refreshEveryMs); counts.linked = 0;
    await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('refresh of an unchanged revision');
    assert.equal(counts.linked - baseline, 1, 'the refresh itself reads the applied linked state once (base: twice, once before and once inside serial())');
    // R4-a: a newer relay revision still applies through serial(): another member's photo shows after the next refresh.
    const id = randomUUID(), g = x.relay.groups.get(bookClub);
    x.relay.uploads.push({ url: `https://objects.example/attachments/${id}?X-Amz-Signature=1`, headers: {}, bytes: sealGroupAvatar(bookClubKey, id, jpegFixture({ metadata: false })) });
    g.revision += 1;
    g.stateCiphertext = sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: 0, avatarAttachmentId: id }, bookClubKey).toString('base64');
    const before = (await x.call('groups.avatar', { ref, stamp: '' })).stamp;
    x.advanceGroups(refreshEveryMs); await x.call('groups.avatar', { ref, stamp: '' }); await x.settled('newer revision applied');
    const after = await x.call('groups.avatar', { ref, stamp: '' });
    assert.equal(after.state, 'ready'); assert.notEqual(after.stamp, before, 'the newer revision\'s photo is shown');
  } finally { x.f.h.store = real; await x.cleanup(); }
});
