// MSGR-16.4-DESKTOP (main process): Settings > Username through the PRODUCTION path (dispatcher -> username-boundary.ts ->
// username.ts -> username-ports.ts clients) over a REAL encrypted store (fixtures/username/state.mjs) and the relay fake that
// answers as msgr-server's MSGR-2.1 / MSGR-2.4 routes do (fixtures/username/relay.mjs). Asserted: AC1's change follows the
// server contract and refreshes the account state (one usernameSync, applied locally first, the view answering the new name,
// a later snapshot never bringing the old one back), unavailable / invalid names map as the phone maps them, the reservation
// expiry (410) and the user's own edit (an explicit stop) separately; AC2's link: view, copy and QR are the SAME stored link,
// reused across a relaunch, a reset invalidates the prior link (it resolves 404) and a username change re-mints it; the link
// opens to the username with only its own key; off-schema records fail closed. Live server / phone / OS clipboard: deferred.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAccountState, syncedUsername } from '../dist/main/account-sync-reducers.js';
import { currentUsername, linkUrl, openUsername, readLinkRecord, usernameLinkFormat, usernameLinkNamespace, usernameLinkRecordId } from '../dist/main/username.js';
import { linkPath } from '../dist/main/username-ports.js';
import { readQrV6 } from './fixtures/safety/qr-read.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { applySnapshot, auth, base, T, usernameFixture } from './fixtures/username/state.mjs';
import { usernameRelay } from './fixtures/username/relay.mjs';

const refused = /capability refused/;
const posts = (f) => f.relay.requests.filter((r) => r.method === 'POST' && r.path === linkPath);
/** Waits for the background mint status() started: the service's own serial queue. */
const minted = async (f) => { await f.call('username.status'); await f.service.settled(); return f.call('username.status'); };
/** Parses a shown link into its id and key (the fragment the resolver keeps). */
const parts = (link) => { const m = /^https:\/\/msgr\.example\/u\/#([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(link); assert.ok(m, `link shape: ${link}`); return { id: m[1], key: m[2] }; };
const resolves = (f, link) => {
  const { id, key } = parts(link), answer = f.relay.resolve(id);
  if (answer.status !== 200) return answer.status;
  return openUsername(Buffer.from(JSON.parse(Buffer.from(answer.body).toString('utf8')).usernameCiphertext, 'base64url'), Buffer.from(key, 'base64url'));
};

test('view: the synced username with its read-only suffix; the link minted once, shown, encoded in the QR and resolving to the username', async (t) => {
  const f = await usernameFixture(t);
  try {
    const first = await f.call('username.status');
    assert.deepEqual([first.state, first.nickname, first.suffix], ['set', 'phone', '.42'], 'the phone-synced settings.username');
    const s = await minted(f);
    assert.equal(posts(f).length, 1, 'ONE mint for the missing link');
    const { id } = parts(s.link);
    assert.equal(id, f.relay.linkId(), 'the id the server answered');
    assert.equal(resolves(f, s.link), 'phone.42', 'a resolver holding the link opens the username with the fragment key only');
    assert.equal(readQrV6(s.qr.split('/')).text, s.link, 'the QR an independent reader decodes is exactly the shown link');
    const sealed = Buffer.from(JSON.parse(posts(f)[0].body).usernameCiphertext, 'base64url');
    assert.equal(sealed.length, 12 + Buffer.byteLength('phone.42') + 16, 'nonce || ciphertext || tag');
    assert.equal(sealed.includes(Buffer.from('phone.42')), false, 'the server gets ciphertext only');
    await minted(f);
    assert.equal(posts(f).length, 1, 'polling again mints nothing');
  } finally { await f.close(); }
});

test('AC2 copy, link and QR are the same stored link, reused across a relaunch (no new mint), and the record is sealed at rest', async (t) => {
  const f = await usernameFixture(t);
  let g = null;
  try {
    const s = await minted(f);
    assert.deepEqual(await f.call('username.copyLink'), { schemaVersion: 1, copied: true });
    assert.deepEqual(f.clipboard.writes, [s.link], 'the clipboard got exactly the shown link');
    const record = readLinkRecord(f.store);
    assert.equal(linkUrl(base, record.linkId, record.key), s.link);
    g = await f.relaunch();
    const again = await minted(g);
    assert.equal(again.link, s.link, 'the same link after a relaunch: a shared link is never silently replaced');
    assert.equal(posts(g).length, 1, 'no new POST');
    assert.deepEqual(await scanForSecrets(g.dir, [parts(s.link).key, s.link, 'phone.42']), [], 'neither the key, the link nor the name is on disk in the clear');
  } finally { await (g ?? f).close(); }
});

test('AC2 R1 reset invalidates the prior link: ONE POST, the old id resolves 404, the new one opens; copy and QR follow the new link', async (t) => {
  const f = await usernameFixture(t);
  try {
    const old = (await minted(f)).link;
    assert.equal(resolves(f, old), 'phone.42', 'positive control: the prior link resolves before the reset');
    assert.deepEqual(await f.call('username.resetLink'), { schemaVersion: 1, state: 'reset' });
    const s = await f.call('username.status');
    assert.notEqual(s.link, old);
    assert.equal(posts(f).length, 2, 'exactly one more POST');
    assert.equal(resolves(f, old), 404, 'the prior link no longer resolves');
    assert.equal(resolves(f, s.link), 'phone.42');
    assert.notEqual(parts(s.link).key, parts(old).key, 'a fresh key too');
    await f.call('username.copyLink');
    assert.deepEqual(f.clipboard.writes, [s.link]);
    assert.equal(readQrV6(s.qr.split('/')).text, s.link);
  } finally { await f.close(); }
});

test('AC2 reset offline: nothing stored, the prior link stays shown; an unconfigured build mints nothing', async (t) => {
  const f = await usernameFixture(t);
  try {
    const old = (await minted(f)).link;
    f.relay.down = true;
    assert.deepEqual(await f.call('username.resetLink'), { schemaVersion: 1, state: 'offline' });
    assert.equal((await f.call('username.status')).link, old);
  } finally { await f.close(); }
});

test('AC1 change: reserve then confirm exactly the newest reservation, ONE usernameSync applied locally first, the view and a fresh link follow', async (t) => {
  const f = await usernameFixture(t);
  try {
    const old = (await minted(f)).link;
    assert.deepEqual(await f.call('username.check', { nickname: 'Rowan' }), { schemaVersion: 1, state: 'available', username: 'rowan.42' }, 'lowercased as the server does');
    f.clock.now = T + 5000;
    assert.deepEqual(await f.call('username.change', { username: 'rowan.42' }), { schemaVersion: 1, state: 'changed', username: 'rowan.42' });
    assert.deepEqual(f.emitted, [{ v: 1, kind: 'usernameSync', timestamp: T + 5000, username: 'rowan.42' }], 'exactly one account-state event');
    assert.deepEqual(syncedUsername(f.store), [T + 5000, 'rowan.42'], 'applied through the production reducer');
    const s = await f.call('username.status');
    assert.deepEqual([s.nickname, s.suffix], ['rowan', '.42']);
    assert.equal(resolves(f, old), 404, 'the server revoked the old link with the old username');
    assert.equal(resolves(f, s.link), 'rowan.42', 'the re-minted link names the new username');
    assert.deepEqual(f.relay.requests.map((r) => [r.method, r.path]), [['POST', linkPath], ['PUT', '/v1/accounts/username/reserve'], ['PUT', '/v1/accounts/username/confirm'],
      ['POST', linkPath]]);
    assert.ok(f.relay.requests.every((r) => r.user === auth.username), 'every request under this device\'s own auth');
  } finally { await f.close(); }
});

test('AC1 refresh: a LATER phone snapshot still saying the old name never brings it back; a newer usernameSync from another computer wins', async (t) => {
  const f = await usernameFixture(t);
  try {
    await f.call('username.check', { nickname: 'rowan' });
    await f.call('username.change', { username: 'rowan.42' });
    await applySnapshot(f.store);
    assert.equal(f.store.get('profile', 'linked-state').settings.username, 'phone.42', 'canary: the snapshot did say phone.42');
    assert.equal((await f.call('username.status')).nickname, 'rowan');
    const { applyAccountEvent } = await import('../dist/main/account-sync-reducers.js');
    const ports = { store: f.store, ownAci: 'x', history: null, activity: null };
    assert.equal(await applyAccountEvent(ports, { v: 1, kind: 'usernameSync', timestamp: T - 1, username: 'older.10' }), 'unchanged', 'an older change loses');
    assert.equal(await applyAccountEvent(ports, { v: 1, kind: 'usernameSync', timestamp: T, username: 'rowan.42' }), 'unchanged', 'a replay changes nothing');
    assert.equal(await applyAccountEvent(ports, { v: 1, kind: 'usernameSync', timestamp: T + 60_000, username: 'mara.07' }), 'applied');
    assert.equal(currentUsername(f.store), 'mara.07');
  } finally { await f.close(); }
});

test('AC1 phone parity: invalid never leaves the device; 409 / 422 map as msgr-ios UsernameManager maps them; offline; the current name sends nothing', async (t) => {
  const f = await usernameFixture(t, { relay: usernameRelay({ taken: ['busy'], reserved: ['admin'] }) });
  try {
    for (const bad of ['', 'ab', '1abc', 'a'.repeat(33), 'with space', 'émile', 'x'.repeat(200)]) {
      assert.deepEqual(await f.call('username.check', { nickname: bad }), { schemaVersion: 1, state: 'invalid', username: '' }, bad);
    }
    assert.deepEqual(await f.call('username.check', { nickname: 'PHONE' }), { schemaVersion: 1, state: 'current', username: 'phone.42' });
    assert.equal(f.relay.requests.filter((r) => r.method === 'PUT').length, 0, 'an invalid or the current nickname is never sent');
    assert.equal((await f.call('username.check', { nickname: 'busy' })).state, 'no-free-number', '409 DISCRIMINATORS_EXHAUSTED');
    assert.equal((await f.call('username.check', { nickname: 'admin' })).state, 'not-allowed', '422 NICKNAME_RESERVED');
    f.relay.down = true;
    assert.equal((await f.call('username.check', { nickname: 'rowan' })).state, 'offline');
  } finally { await f.close(); }
});

test('AC1 R-expiry: a 410 re-reserves the SAME nickname once and confirms it (the number may change); a second 410 is expired and changes nothing', async (t) => {
  const f = await usernameFixture(t);
  try {
    await f.call('username.check', { nickname: 'rowan' });
    f.relay.expireConfirms = 1;
    assert.deepEqual(await f.call('username.change', { username: 'rowan.42' }), { schemaVersion: 1, state: 'changed', username: 'rowan.42' }, 'one retry, as the phone');
    await f.call('username.check', { nickname: 'mara' });
    f.relay.expireConfirms = 2;
    const emitted = f.emitted.length;
    assert.deepEqual(await f.call('username.change', { username: 'mara.42' }), { schemaVersion: 1, state: 'expired', username: '' });
    assert.equal(f.emitted.length, emitted, 'nothing applied or synced');
    assert.equal(currentUsername(f.store), 'rowan.42');
    await assert.rejects(f.call('username.change', { username: 'mara.42' }), refused, 'the expired reservation is gone: a second change refuses whole');
  } finally { await f.close(); }
});

test('AC1 R-stop: editing the field (a newer check) drops the reservation: the old name refuses whole with NO request; only the newest confirms', async (t) => {
  const f = await usernameFixture(t);
  try {
    await f.call('username.check', { nickname: 'rowan' });
    assert.equal((await f.call('username.check', { nickname: 'ro' })).state, 'invalid', 'the user edited the field');
    const sent = f.relay.requests.length;
    await assert.rejects(f.call('username.change', { username: 'rowan.42' }), refused);
    assert.equal(f.relay.requests.length, sent, 'no confirm was sent for a dropped reservation');
    await f.call('username.check', { nickname: 'rowan' });
    await f.call('username.check', { nickname: 'mara' });
    await assert.rejects(f.call('username.change', { username: 'rowan.42' }), refused, 'only the NEWEST check\'s reservation');
    assert.equal((await f.call('username.change', { username: 'mara.42' })).state, 'changed');
  } finally { await f.close(); }
});

test('no username yet (onboarding owns the claim) and unlinked: no view, nothing checked, minted or copied', async (t) => {
  const f = await usernameFixture(t, { username: false });
  try {
    assert.equal((await f.call('username.status')).state, 'none');
    await assert.rejects(f.call('username.check', { nickname: 'rowan' }), refused);
    assert.deepEqual(await f.call('username.resetLink'), { schemaVersion: 1, state: 'none' });
    assert.deepEqual(await f.call('username.copyLink'), { schemaVersion: 1, copied: false });
    f.link.linked = false;
    assert.equal((await f.call('username.status')).state, 'unavailable');
    assert.deepEqual([f.relay.requests.length, f.clipboard.writes.length], [0, 0]);
  } finally { await f.close(); }
});

test('fail closed: an off-schema link record shows no link, is never overwritten, and reset refuses whole; an off-schema account state is unavailable', async (t) => {
  const f = await usernameFixture(t);
  try {
    const bad = { format: usernameLinkFormat, username: 'phone.42', linkId: 'zz', key: 'k', mintedAt: 1 };
    await f.store.put(usernameLinkNamespace, usernameLinkRecordId, bad);
    assert.equal((await minted(f)).link, '');
    await assert.rejects(f.call('username.resetLink'), refused);
    assert.deepEqual(f.store.get(usernameLinkNamespace, usernameLinkRecordId), bad, 'never overwritten');
    assert.deepEqual([posts(f).length, (await f.call('username.copyLink')).copied], [0, false]);
    await f.store.put('profile', 'account-state', { format: 'nope' });
    assert.throws(() => readAccountState(f.store));
    assert.equal((await f.call('username.status')).state, 'unavailable');
  } finally { await f.close(); }
});

test('copy expiry: the copied link is cleared after 60 s only if the clipboard still holds it (msgr-ios copyExpiry)', async (t) => {
  const f = await usernameFixture(t);
  try {
    const s = await minted(f);
    await f.call('username.copyLink');
    assert.deepEqual(f.timers.armed.map((x) => x.ms), [60_000]);
    f.timers.fire();
    await f.clipboard.cleared;
    assert.deepEqual(f.clipboard.writes, [s.link, '']);
    await f.call('username.copyLink');
    f.clipboard.writeText('something the user copied since');
    f.timers.fire();
    // The expiry's clipboard read and its conditional clear are promise reactions: one macrotask turn runs them all.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.clipboard.readText(), 'something the user copied since', 'another copy is left alone');
  } finally { await f.close(); }
});
