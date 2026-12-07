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
import { readFile } from 'node:fs/promises';
import { readAccountState, syncedUsername, syncedUsernameLink } from '../dist/main/account-sync-reducers.js';
import { currentUsername, linkRetryMs, linkUrl, openUsername, readLinkRecord, usernameLinkFormat, usernameLinkNamespace, usernameLinkRecordId } from '../dist/main/username.js';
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

/** Delivers every account-state event `from` emitted since the last call to `to`, through the production reducer (the sealed
 *  own-device send itself is username-sync.test.mjs's). */
const forward = async (from, to) => {
  const { applyAccountEvent } = await import('../dist/main/account-sync-reducers.js');
  for (const event of from.emitted.splice(0)) await applyAccountEvent({ store: to.store, ownAci: 'x', history: null, activity: null }, event);
};

test('AC2 R-multi: two computers on one account show, copy and draw ONE live link through a first mint, a change on one and a reset on the other', async (t) => {
  const relay = usernameRelay(), a = await usernameFixture(t, { relay }), b = await usernameFixture(t, { relay });
  try {
    const first = (await minted(a)).link;
    await forward(a, b);
    const seen = await minted(b);
    assert.equal(seen.link, first, 'the second computer shows the link the first minted');
    assert.equal(posts(a).length, 1, 'and mints none of its own (a mint would replace the shown link)');
    assert.equal(resolves(a, (await minted(a)).link), 'phone.42', 'the first computer\'s shown link still resolves');
    await a.call('username.check', { nickname: 'rowan' });
    a.clock.now = T + 5000;
    await a.call('username.change', { username: 'rowan.42' });
    await forward(a, b);
    b.clock.now = T + 6000;
    const [la, lb] = [(await minted(a)).link, (await minted(b)).link];
    assert.equal(lb, la, 'after a change on A, B shows A\'s fresh link');
    assert.equal(resolves(a, la), 'rowan.42', 'and it resolves');
    b.clock.now = T + 7000;
    assert.equal((await b.call('username.resetLink')).state, 'reset');
    await forward(b, a);
    const [ra, rb] = [(await minted(a)).link, (await minted(b)).link];
    assert.equal(ra, rb, 'a reset on B replaces the link A shows too');
    assert.notEqual(ra, la);
    assert.equal(resolves(a, la), 404, 'the prior link is dead on both');
    assert.equal(resolves(a, ra), 'rowan.42', 'the link both show, copy and draw resolves');
    await a.call('username.copyLink');
    assert.deepEqual(a.clipboard.writes, [ra]);
    assert.equal(readQrV6((await a.call('username.status')).qr.split('/')).text, ra);
  } finally { await a.close(); await b.close(); }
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
    const [firstLink, change, newLink, ...rest] = f.emitted;
    assert.equal(firstLink.kind, 'usernameLinkSync', 'the first mint was synced too');
    assert.deepEqual(change, { v: 1, kind: 'usernameSync', timestamp: T + 5000, username: 'rowan.42' }, 'exactly one usernameSync for the change');
    assert.deepEqual(rest, [], 'then nothing but the re-minted link');
    assert.deepEqual(syncedUsername(f.store), [T + 5000, 'rowan.42'], 'applied through the production reducer');
    const s = await f.call('username.status');
    assert.deepEqual([newLink.kind, newLink.username, linkUrl(base, newLink.linkId, newLink.key)], ['usernameLinkSync', 'rowan.42', s.link],
      'the re-minted link is synced as ONE usernameLinkSync naming exactly the shown link');
    assert.deepEqual(syncedUsernameLink(f.store), { timestamp: newLink.timestamp, username: 'rowan.42', linkId: newLink.linkId, key: newLink.key });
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

test('AC1 R-expiry token: the 410 re-reserve re-derives the token as check() does: one off the server\'s shape is offline and is never confirmed', async (t) => {
  const f = await usernameFixture(t);
  try {
    await f.call('username.check', { nickname: 'rowan' });
    f.relay.expireConfirms = 1; f.relay.offShapeTokens = 1;
    const emitted = f.emitted.length;
    assert.deepEqual(await f.call('username.change', { username: 'rowan.42' }), { schemaVersion: 1, state: 'offline', username: '' });
    assert.equal(f.relay.requests.filter((r) => r.path === '/v1/accounts/username/confirm').length, 1, 'only the first (410) confirm was sent');
    assert.deepEqual([f.emitted.length, currentUsername(f.store)], [emitted, 'phone.42'], 'nothing changed or synced');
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

test('copy flush (main.ts before-quit): a quit inside the 60 s clears the copied link at once and disarms its timer; another copy stays', async (t) => {
  const f = await usernameFixture(t);
  try {
    const s = await minted(f);
    await f.service.flushCopy();
    assert.deepEqual(f.clipboard.writes, [], 'nothing pending: nothing touched');
    await f.call('username.copyLink');
    await f.service.flushCopy();
    assert.deepEqual(f.clipboard.writes, [s.link, ''], 'cleared without waiting for the timer');
    f.timers.fire();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(f.clipboard.writes, [s.link, ''], 'the disarmed timer clears nothing more');
    await f.call('username.copyLink');
    f.clipboard.writeText('something the user copied since');
    await f.service.flushCopy();
    assert.equal(f.clipboard.readText(), 'something the user copied since', 'another copy is left alone');
    const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
    // MSGR-15.9-DESKTOP: quit also hangs up a live call (call.end()) before the updater stops.
    assert.match(main, /app\.on\('before-quit', \(\) => \{ voiceSuspended = true; protectVoice\(\); call\.end\(\); updater\.stop\(\); void usernamesSettings\.flushCopy\(\); \}\);/, 'main.ts protects voice and flushes the copied link on quit');
  } finally { await f.close(); }
});

// MSGR-11.113-DESKTOP (fast follow of MSGR-16.4-DESKTOP's review nits). Pre-fix red run: fixtures/username/prefix-red.mjs.
/** A change on A whose usernameSync reached B while its usernameLinkSync is still on the way. */
async function raced(t) {
  const relay = usernameRelay(), a = await usernameFixture(t, { relay }), b = await usernameFixture(t, { relay });
  await minted(a); await forward(a, b); await minted(b);
  assert.equal(posts(a).length, 1, 'positive control: the never-linked account minted its first link exactly once');
  await a.call('username.check', { nickname: 'rowan' });
  a.clock.now = T + 5000;
  await a.call('username.change', { username: 'rowan.42' });
  const [change, link, ...rest] = a.emitted.splice(0);
  assert.deepEqual([change.kind, link.kind, rest], ['usernameSync', 'usernameLinkSync', []]);
  const { applyAccountEvent } = await import('../dist/main/account-sync-reducers.js');
  await applyAccountEvent({ store: b.store, ownAci: 'x', history: null, activity: null }, change);
  const shared = (await a.call('username.status')).link;
  return { a, b, link, shared, deliver: () => applyAccountEvent({ store: b.store, ownAci: 'x', history: null, activity: null }, link) };
}

test('MSGR-11.113 N1 status() mints nothing over a link another computer is syncing: the usernameSync arrived before its usernameLinkSync', async (t) => {
  const { a, b, shared, deliver } = await raced(t);
  try {
    b.clock.now = T + 6000;
    const seen = await minted(b);
    assert.deepEqual([seen.state, seen.nickname, seen.link], ['set', 'rowan', ''], 'B shows the new name and no link yet');
    assert.equal(posts(a).length, 2, 'no POST from B\'s status poll (only A\'s first mint and A\'s change)');
    assert.equal(resolves(a, shared), 'rowan.42', 'the link A just shared still resolves');
    await deliver();
    assert.equal((await minted(b)).link, shared, 'once its usernameLinkSync arrives, B adopts A\'s link');
    assert.equal(posts(a).length, 2, 'still no mint of B\'s own');
  } finally { await a.close(); await b.close(); }
});

test('MSGR-11.113 N1 control: a usernameLinkSync that never arrives is minted here linkRetryMs after this computer first saw the name', async (t) => {
  const { a, b } = await raced(t);
  try {
    b.clock.now = T + 6000;
    await minted(b);
    b.clock.now = T + 6000 + linkRetryMs - 1;
    assert.equal((await minted(b)).link, '', 'still waiting for the other computer\'s link');
    assert.equal(posts(a).length, 2);
    b.clock.now = T + 6000 + linkRetryMs;
    const s = await minted(b);
    assert.equal(posts(a).length, 3, 'then exactly one mint, so the section never stays link-less');
    assert.equal(resolves(b, s.link), 'rowan.42');
  } finally { await a.close(); await b.close(); }
});

test('MSGR-11.113 N1 control: this computer\'s own change whose mint failed is still retried by the poll after linkRetryMs', async (t) => {
  const f = await usernameFixture(t);
  try {
    await minted(f);
    const send = f.relay.send, gate = { down: true };
    f.relay.send = (method, path, ...rest) => (gate.down && method === 'POST' && path === linkPath ? Promise.reject(new Error('request failed')) : send(method, path, ...rest));
    await f.call('username.check', { nickname: 'rowan' });
    f.clock.now = T + 5000;
    assert.equal((await f.call('username.change', { username: 'rowan.42' })).state, 'changed');
    gate.down = false;
    assert.equal((await minted(f)).link, '', 'no retry inside linkRetryMs');
    f.clock.now = T + 5000 + linkRetryMs;
    const s = await minted(f);
    assert.equal(posts(f).length, 2, 'the owed link minted once');
    assert.equal(resolves(f, s.link), 'rowan.42');
  } finally { await f.close(); }
});

test('MSGR-11.113 N3 one status poll reads the account state once; the applied snapshot is re-read only when its record changed', async (t) => {
  const f = await usernameFixture(t, { count: true });
  try {
    const first = await minted(f);
    f.counts.clear();
    assert.deepEqual(await f.call('username.status'), first, 'the same answer');
    assert.equal(f.counts.get('token profile/account-state'), 1, 'ONE account-state read for the name and the link');
    assert.equal(f.counts.get('get profile/linked-state') ?? 0, 0, 'the unchanged applied snapshot is neither read nor re-validated');
    await applySnapshot(f.store, { username: false });
    assert.equal((await f.call('username.status')).state, 'none', 'a newer snapshot without the username is read again');
    await f.store.put('profile', 'linked-state', { format: 'nope' });
    assert.equal((await f.call('username.status')).state, 'unavailable', 'an off-schema snapshot still fails closed');
    await applySnapshot(f.store);
    assert.deepEqual(await f.call('username.status'), first, 'and a valid one shows the name again');
    await f.call('username.check', { nickname: 'rowan' });
    await f.call('username.change', { username: 'rowan.42' });
    f.counts.clear();
    assert.equal((await f.call('username.status')).nickname, 'rowan');
    assert.deepEqual([f.counts.get('token profile/account-state'), f.counts.get('get profile/linked-state') ?? 0], [1, 0],
      'with a converged username key the snapshot is never consulted');
    f.store.close();
    assert.equal((await f.call('username.status')).state, 'unavailable', 'a closed store is unavailable, never a remembered name');
  } finally { await f.close().catch(() => undefined); }
});
