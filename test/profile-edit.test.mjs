// MSGR-15.1-DESKTOP: editing and publishing this account's own encrypted profile, driven through the production boundary
// (security.ts dispatchCapability -> profile-edit-boundary.ts -> profile-edit.ts) over fixtures/profile-edit/harness.mjs: the
// shared codec, the production relay client and presigned PUT, the real picked-file reader, the ISOLATED media worker and the
// production own-profile resolve path, with only the OS dialog and the node:https exchange faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { profileCodec } from '../dist/main/profile-codec.js';
import { readEditRecord } from '../dist/main/profile-edit.js';
import { jpegFixture, metadataIn, pngFixture, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { sealFlags } from './fixtures/profile/flags.mjs';
import { profileEditFixture, within } from './fixtures/profile-edit/harness.mjs';
import { objectsOrigin } from './fixtures/profile-edit/relay.mjs';

const name = 'Rowan Ortiz', about = 'Floor 3 rep, coffee person';
const portrait = jpegFixture({ metadata: true });
/** A valid JPEG whose sanitized form seals past 1,048,576 bytes (the entropy-coded scan padded; no metadata to strip). */
const oversized = () => { const j = jpegFixture({ metadata: false }); return Buffer.concat([j.subarray(0, -2), Buffer.alloc(1_048_600), j.subarray(-2)]); };
const kinds = (x) => x.relay.writes().map((r) => `${r.method} ${r.url.startsWith(objectsOrigin) ? 'presigned' : r.path}`);
const lastPut = (x) => JSON.parse(x.relay.writes().filter((r) => r.path === '/v1/profile').at(-1).body.toString('utf8'));
const storeDir = (x) => x.h.linked?.s?.dir;

/** Every byte a relay or object store saw (method, url, headers and body), for plaintext scans. */
const wireBytes = (x) => Buffer.concat(x.relay.requests.map((r) => Buffer.concat([Buffer.from(`${r.method} ${r.url} ${JSON.stringify(r.headers)}`), r.body])));

async function publishBaseline(x) {
  await x.choose('baseline.jpg', portrait);
  assert.equal((await x.call('profiles.pickPicture')).state, 'picked');
  assert.equal((await x.call('profiles.editSave', { name: 'Baseline Name', about: 'Kept about', picture: 'new' })).state, 'saved');
  await within(x.refreshes.at(-1), 'baseline own refresh');
  return { profile: x.relay.current(), record: readEditRecord(x.h.store(), x.aci), shown: x.f.profiles.display(x.aci), writes: x.relay.writes().length };
}
function assertKept(x, before, label) {
  assert.equal(x.relay.writes().length, before.writes, `${label}: nothing was uploaded or PUT`);
  assert.deepEqual(x.relay.current(), before.profile, `${label}: the relay keeps the previous profile`);
  assert.deepEqual(readEditRecord(x.h.store(), x.aci), before.record, `${label}: the local record keeps the previous profile`);
  assert.equal(x.f.profiles.display(x.aci)?.name, before.shown.name, `${label}: the shown profile is unchanged`);
}

test('MSGR-15.1 AC1: name, about and picture publish exactly PUT /v1/profile and the presigned PUT of the sealed avatar, each opening with the shared codec', async () => {
  const x = await profileEditFixture();
  try {
    const key = x.h.ctx.profileKey();
    await x.choose('portrait.jpg', portrait);
    assert.equal((await x.call('profiles.pickPicture')).state, 'picked');
    assert.equal(x.dialog.opened, 1, 'the OS picker ran in the main process');
    assert.ok(x.forks.length >= 1, 'the picture was checked and stripped in a separate (isolated) worker process');
    assert.deepEqual(await x.call('profiles.editView'), { schemaVersion: 1, state: 'ready', name: '', about: '', picture: 'picked' });
    assert.deepEqual(await x.call('profiles.editSave', { name, about, picture: 'new' }), { schemaVersion: 1, state: 'saved' });
    assert.deepEqual(kinds(x), ['POST /v1/profile/avatar/upload-url', 'PUT presigned', 'PUT /v1/profile']);
    const [slot, presigned, put] = x.relay.writes();
    const sealed = presigned.body;
    assert.deepEqual(JSON.parse(slot.body.toString('utf8')), { contentLength: sealed.length }, 'upload-url names the SEALED length');
    assert.deepEqual(Object.keys(presigned.headers), ['content-length'], 'the presigned PUT sends exactly the signed headers (no credential)');
    assert.equal(presigned.headers['content-length'], String(sealed.length));
    const body = JSON.parse(put.body.toString('utf8'));
    assert.deepEqual(Object.keys(body).sort(), ['aboutCiphertext', 'avatarKey', 'nameCiphertext']);
    assert.equal(body.avatarKey, [...x.relay.issued.keys()][0], 'the server-issued avatarKey is carried opaque');
    assert.equal(profileCodec.openText(key, 'name', body.nameCiphertext), name);
    assert.equal(profileCodec.openText(key, 'about', body.aboutCiphertext), about);
    const opened = profileCodec.openAvatar(key, sealed);
    const expected = await x.media.prepare(portrait);
    assert.deepEqual(opened, Buffer.from(expected.bytes), 'the sealed avatar is the isolated worker\'s sanitized JPEG, sealed once');
    assert.ok(metadataIn(portrait).length > 0, 'the fixture carries metadata');
    assert.deepEqual(metadataIn(opened), [], 'opening the sealed avatar shows no metadata');
    assert.equal(sealed[0], 1, 'the sealed form starts 0x01 || nonce');
    // Private profile data never reaches the relay or the object store in plaintext.
    const wire = wireBytes(x);
    for (const secret of [name, about, 'Rowan', key.toString('base64')]) assert.equal(wire.includes(Buffer.from(secret)), false, `no "${secret}" on the wire`);
    for (const bytes of [portrait, opened, key]) assert.equal(wire.includes(bytes), false, 'no picture or key bytes on the wire');
    // Persisted encrypted: the record lives in the sealed device store, whose files hold no plaintext.
    assert.deepEqual({ ...readEditRecord(x.h.store(), x.aci), publishedAt: 0 }, { format: 'msgr-profile-edit/1', name, about, avatarKey: body.avatarKey, publishedAt: 0 });
    assert.equal(typeof storeDir(x), 'string');
    assert.deepEqual(await scanForSecrets(storeDir(x), [name, about, opened]), []);
    key.fill(0);
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC1: after the 204 the ONE own-profile resolve path refreshes, and the shown name, about and portrait change', async () => {
  const x = await profileEditFixture();
  try {
    const revision = x.f.profiles.revision();
    assert.equal(x.f.profiles.display(x.aci), null);
    await x.choose('portrait.jpg', portrait);
    await x.call('profiles.pickPicture');
    assert.equal((await x.call('profiles.editSave', { name, about, picture: 'new' })).state, 'saved');
    assert.equal(x.refreshes.length, 1, 'exactly one refresh, through profile.ts refreshOwn');
    assert.equal(await within(x.refreshes[0], 'own refresh'), 'updated');
    const put = x.relay.requests.findIndex((r) => r.method === 'PUT' && r.path === '/v1/profile');
    assert.ok(x.relay.requests.slice(put + 1).some((r) => r.method === 'GET' && r.path === `/v1/profile/${x.aci}`), 'the resolve path read the published profile back');
    const shown = x.f.profiles.display(x.aci);
    assert.equal(shown.name, name); assert.equal(shown.about, about);
    assert.ok(shown.avatar && shown.avatar.rgba.some((byte) => byte !== 0), 'the portrait the lists, header and details paint is the published one');
    assert.ok(x.f.profiles.revision() > revision, 'profiles.view\'s revision moves, so every painted surface re-reads');
    assert.deepEqual(await x.call('profiles.editView'), { schemaVersion: 1, state: 'ready', name, about, picture: 'set' });
    const source = await readFile(new URL('../src/main/profile-edit.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /GET|\/v1\/profile\//, 'no second refresh implementation');
    assert.doesNotMatch(source, /node:crypto|createCipheriv|randomBytes|hkdf/, 'no crypto of its own: sealing is the shared codec\'s');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC1: two seals of the same value use different nonces, and Keep re-sends the published avatarKey', async () => {
  const x = await profileEditFixture();
  try {
    const first = await publishBaseline(x);
    assert.equal((await x.call('profiles.editSave', { name: 'Baseline Name', about: 'Kept about', picture: 'keep' })).state, 'saved');
    const puts = x.relay.writes().filter((r) => r.path === '/v1/profile').map((r) => JSON.parse(r.body.toString('utf8')));
    assert.equal(puts.length, 2);
    const [a, b] = puts.map((p) => Buffer.from(p.nameCiphertext, 'base64'));
    assert.notDeepEqual(a.subarray(1, 13), b.subarray(1, 13), 'fresh 12-byte nonce per seal');
    assert.notEqual(puts[0].aboutCiphertext, puts[1].aboutCiphertext);
    assert.equal(puts[1].avatarKey, first.record.avatarKey, 'the published picture is kept, not removed');
    assert.equal(kinds(x).filter((k) => k === 'PUT presigned').length, 1, 'Keep uploads nothing');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC2: a non-image, a malformed image and a PNG are refused as one answer before any upload', async () => {
  const x = await profileEditFixture();
  try {
    const before = await publishBaseline(x);
    for (const [file, bytes, state] of [['notes.txt', Buffer.from('not a picture at all'), 'refused'], ['cut.jpg', truncatedJpeg(), 'refused'],
      ['empty.jpg', Buffer.alloc(0), 'refused'], ['picture.png', pngFixture(), 'unsupported']]) {
      await x.choose(file, bytes);
      assert.deepEqual(await x.call('profiles.pickPicture'), { schemaVersion: 1, state }, file);
      assert.equal((await x.call('profiles.editView')).picture, 'set', `${file}: no picture staged`);
      assertKept(x, before, file);
    }
    x.dialog.next = null;
    assert.equal((await x.call('profiles.pickPicture')).state, 'none', 'a cancelled picker changes nothing');
    assertKept(x, before, 'cancel');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC2: the codec alone refuses a name over 128 bytes, with NUL or empty, a long about and an avatar over 1,048,576 sealed bytes; nothing is published or truncated', async () => {
  const x = await profileEditFixture();
  try {
    const before = await publishBaseline(x);
    const long = 'a'.repeat(129);
    for (const [label, payload] of [['name over 128 bytes', { name: long, about: '', picture: 'keep' }], ['multi-byte name over 128 bytes', { name: 'é'.repeat(65), about: '', picture: 'keep' }],
      ['NUL name', { name: 'Ro\0wan', about: '', picture: 'keep' }], ['empty name', { name: '', about: 'x', picture: 'keep' }],
      ['about over 512 bytes', { name: 'Fine', about: 'b'.repeat(513), picture: 'keep' }]]) {
      assert.deepEqual(await x.call('profiles.editSave', payload), { schemaVersion: 1, state: 'refused' }, label);
      assertKept(x, before, label);
    }
    await x.choose('huge.jpg', oversized());
    assert.equal((await x.call('profiles.pickPicture')).state, 'picked', 'a valid JPEG is accepted by the worker');
    assert.deepEqual(await x.call('profiles.editSave', { name: 'Fine', about: '', picture: 'new' }), { schemaVersion: 1, state: 'refused' });
    assertKept(x, before, 'avatar over the sealed cap');
    assert.equal(x.relay.writes().some((r) => r.path === '/v1/profile/avatar/upload-url' && JSON.parse(r.body).contentLength > 1_048_576), false);
    // Nothing anywhere holds a 128-byte prefix of the refused name.
    assert.equal(wireBytes(x).includes(Buffer.from('a'.repeat(128))), false);
    assert.deepEqual(await scanForSecrets(storeDir(x), ['a'.repeat(128), 'Ro\0wan']), []);
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC2: an upload failure is a state distinct from a codec refusal; a refused or unanswered PUT keeps the previous profile', async () => {
  const x = await profileEditFixture();
  try {
    const before = await publishBaseline(x);
    await x.choose('next.jpg', portrait);
    assert.equal((await x.call('profiles.pickPicture')).state, 'picked');
    x.relay.fail.presigned = 'reject';
    assert.equal((await x.call('profiles.editSave', { name: 'Next', about: '', picture: 'new' })).state, 'upload');
    assert.equal(x.relay.writes().filter((r) => r.path === '/v1/profile').length, 1, 'no PUT /v1/profile after a failed presigned PUT');
    assert.deepEqual(x.relay.current(), before.profile);
    delete x.relay.fail.presigned; x.relay.fail.slot = 503;
    assert.equal((await x.call('profiles.editSave', { name: 'Next', about: '', picture: 'new' })).state, 'upload');
    delete x.relay.fail.slot; x.relay.fail.put = 400;
    assert.equal((await x.call('profiles.editSave', { name: 'Next', about: '', picture: 'keep' })).state, 'rejected');
    x.relay.fail.put = 503;
    assert.equal((await x.call('profiles.editSave', { name: 'Next', about: '', picture: 'keep' })).state, 'offline');
    assert.deepEqual(x.relay.current(), before.profile);
    assert.deepEqual(readEditRecord(x.h.store(), x.aci), before.record);
    assert.equal((await x.call('profiles.editView')).picture, 'picked', 'a failed publish keeps the chosen picture for Try again');
    delete x.relay.fail.put;
    assert.equal((await x.call('profiles.editSave', { name: 'Next', about: '', picture: 'new' })).state, 'saved', 'the retry publishes');
  } finally { await x.cleanup(); }
});

test('MSGR-15.1: a picture set on another device is never removed by Keep; Remove publishes no avatarKey', async () => {
  const x = await profileEditFixture();
  try {
    // The phone publishes a profile with a picture (the same codec and key), and this computer resolves it.
    const key = x.h.ctx.profileKey(), sealed = profileCodec.sealAvatar(key, jpegFixture({ metadata: false }));
    const slot = JSON.parse((await x.relay.route({ method: 'POST', url: 'https://relay.example.test/v1/profile/avatar/upload-url', path: '/v1/profile/avatar/upload-url', headers: {},
      body: JSON.stringify({ contentLength: sealed.length }) })).bytes);
    await x.relay.route({ method: 'PUT', url: slot.uploadUrl, path: '/upload', headers: { 'content-length': String(sealed.length) }, body: sealed });
    await x.relay.route({ method: 'PUT', url: 'https://relay.example.test/v1/profile', path: '/v1/profile', headers: {},
      body: JSON.stringify({ nameCiphertext: profileCodec.sealText(key, 'name', 'Phone Name'), aboutCiphertext: profileCodec.sealText(key, 'about', ''), avatarKey: slot.avatarKey }) });
    assert.equal(await x.f.profiles.refreshOwn(), 'updated');
    assert.deepEqual(await x.call('profiles.editView'), { schemaVersion: 1, state: 'ready', name: 'Phone Name', about: '', picture: 'unknown' });
    const writes = x.relay.writes().length, phone = x.relay.current();
    assert.equal((await x.call('profiles.editSave', { name: 'Desk Name', about: '', picture: 'keep' })).state, 'picture');
    assert.equal(x.relay.writes().length, writes); assert.deepEqual(x.relay.current(), phone);
    assert.equal((await x.call('profiles.editSave', { name: 'Desk Name', about: '', picture: 'remove' })).state, 'saved');
    assert.deepEqual(Object.keys(lastPut(x)).sort(), ['aboutCiphertext', 'nameCiphertext'], 'Remove omits avatarKey');
    key.fill(0);
  } finally { await x.cleanup(); }
});

// MSGR-33.8-DESKTOP AC2: desktop never writes the phone's "allow screenshots" flag. The fake relay is MSGR-33.2-SERVER's contract text: an
// optional flagsCiphertext on PUT / GET, kept when a PUT omits it. This holds before the change, so it is a GUARD: its red proof is
// test/fixtures/screenshot-dot/broken-candidate.mjs (a PUT body that carries the key), retained as msgr-33-8-broken-candidate.log.
test('MSGR-33.8 AC2: a profile edit saved on desktop sends a PUT /v1/profile body with no flagsCiphertext key, for every picture choice, and the phone\'s flag survives it', async () => {
  const x = await profileEditFixture();
  try {
    await publishBaseline(x);
    const key = Buffer.from(x.h.ctx.profileKey());
    const phone = sealFlags(key, true);
    x.relay.phoneFlags(phone);
    const bodies = () => x.relay.writes().filter((r) => r.path === '/v1/profile').map((r) => JSON.parse(r.body.toString('utf8')));
    for (const picture of ['keep', 'new', 'remove']) {
      if (picture === 'new') { await x.choose('again.jpg', portrait); assert.equal((await x.call('profiles.pickPicture')).state, 'picked'); }
      const before = bodies().length;
      assert.equal((await x.call('profiles.editSave', { name: `Name ${picture}`, about, picture })).state, 'saved', picture);
      await within(x.refreshes.at(-1), `${picture}: own refresh`);
      const sent = bodies();
      assert.equal(sent.length, before + 1, `${picture}: exactly one PUT`);
      const body = sent.at(-1);
      assert.equal(Object.hasOwn(body, 'flagsCiphertext'), false, `${picture}: no flagsCiphertext key`);
      assert.ok(Object.keys(body).every((k) => ['nameCiphertext', 'aboutCiphertext', 'avatarKey'].includes(k)), `${picture}: ${Object.keys(body)}`);
      assert.equal(x.relay.storedFlags(), phone, `${picture}: the relay still holds the phone's flag, byte for byte`);
      const got = JSON.parse(Buffer.from(x.relay.route({ method: 'GET', path: `/v1/profile/${x.aci}`, url: 'https://relay.example.test/v1/profile', headers: {} }).bytes).toString('utf8'));
      assert.equal(got.flagsCiphertext, phone, `${picture}: GET returns it unchanged`);
    }
    key.fill(0);
    for (const file of ['profile-edit.ts', 'profile-edit-ports.ts', 'profile-edit-boundary.ts']) {
      assert.doesNotMatch(await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8'), /flagsCiphertext|flags/i, `${file} never names the flag`);
    }
  } finally { await x.cleanup(); }
});

test('MSGR-33.8 AC2 (read side): after a desktop save the own profile still opens to the phone\'s flag', async () => {
  const x = await profileEditFixture();
  try {
    await publishBaseline(x);
    const key = Buffer.from(x.h.ctx.profileKey());
    x.relay.phoneFlags(sealFlags(key, true));
    assert.equal((await x.call('profiles.editSave', { name: 'Name again', about, picture: 'keep' })).state, 'saved');
    await within(x.refreshes.at(-1), 'own refresh after the save');
    assert.equal(x.f.profiles.display(x.aci).shots, true, 'the phone\'s value is kept, so the own profile still opens to it');
    key.fill(0);
  } finally { await x.cleanup(); }
});

test('MSGR-15.1 AC3: the driven runs write no secret, name or picture reference to the console', async (t) => {
  const seen = [];
  const capture = (...args) => { seen.push(args.map((a) => (typeof a === 'string' ? a : Buffer.isBuffer(a) ? a.toString('latin1') : JSON.stringify(a))).join(' ')); };
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, capture);
  const x = await profileEditFixture();
  let key;
  try {
    key = x.h.ctx.profileKey().toString('base64');
    await publishBaseline(x);
    await x.call('profiles.editSave', { name: 'a'.repeat(129), about: about, picture: 'keep' });
    x.relay.fail.put = 400;
    await x.call('profiles.editSave', { name, about, picture: 'keep' });
  } finally { await x.cleanup(); }
  const text = seen.join('\n');
  for (const secret of ['Baseline Name', 'Kept about', name, about, key, 'avatars/', 'synthetic-presign']) assert.equal(text.includes(secret), false, `nothing logs "${secret.slice(0, 12)}"`);
});
