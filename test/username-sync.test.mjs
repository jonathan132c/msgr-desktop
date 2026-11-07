// MSGR-16.4-DESKTOP AC1 "refreshes account-synced state": a confirmed username change leaves as ONE own-device usernameSync that
// the harness phone (real libsignal, fixtures/account-sync/harness.mjs) decrypts, applied locally first through the production
// account-sync.ts emit; duplicate / replay / older / newer documents from another own device converge last-writer-wins and are
// never echoed; offline it waits in the encrypted outbox and reaches the phone once on reconnect; a relaunch keeps the
// converged name and re-sends nothing. FAKES: the harness's network edge, the username relay (fixtures/username/relay.mjs) and
// the clock. A live phone APPLYING usernameSync is a deferred observation (the published inventory has no such kind yet).
// Every mint also leaves as ONE usernameLinkSync (the server keeps one link per account), asserted beside the change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsernames } from '../dist/main/username.js';
import { httpsUsernameChange, httpsUsernameLink } from '../dist/main/username-ports.js';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { fakeClipboard, fakeTimers, usernameRelay } from './fixtures/username/relay.mjs';

const doc = (timestamp, username) => ({ v: 1, kind: 'usernameSync', timestamp, username });
function compose(h, relay) {
  const auth = () => ({ username: `${h.ctx.aci}.2`, password: 'x' });
  const service = createUsernames({ store: () => h.store(), linked: () => true, change: () => httpsUsernameChange((...a) => relay.send(...a), auth),
    links: () => httpsUsernameLink((...a) => relay.send(...a), auth), base: () => 'https://msgr.example', emit: (event) => h.account.emit(event),
    clipboard: fakeClipboard(), timer: fakeTimers().timer, now: () => h.clock.now });
  const settled = async (name) => { await service.settled(); await h.settled(name); };
  const change = async (nickname) => { const c = await service.check(nickname); return service.change(c.username); };
  const phoneGets = async () => (await h.phoneReads()).map((d) => JSON.parse(d));
  return { service, settled, change, phoneGets };
}
async function fixture() {
  const h = await pairedHarness();
  try {
    const relay = usernameRelay();
    const u = compose(h, relay);
    await u.settled('fixture settled');
    await h.phoneReads();
    return { h, relay, ...u, cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}

test('AC1 sync: a change is applied here first and synced as exactly ONE usernameSync the phone decrypts', async () => {
  const f = await fixture();
  try {
    assert.equal(f.service.status().nickname, 'phone', 'the vector\'s settings.username');
    assert.deepEqual(await f.change('rowan'), { state: 'changed', username: 'rowan.42' });
    await f.settled('change synced');
    assert.deepEqual(f.service.status().nickname, 'rowan', 'the view answers the new name');
    const got = await f.phoneGets();
    assert.deepEqual(got.filter((d) => d.kind === 'usernameSync'), [doc(f.h.clock.now, 'rowan.42')], 'the phone decrypts exactly one schema-valid usernameSync');
    // Each mint (the view's first one, then the change's) reaches this account's other devices too, so none of them mints over it
    // (the server keeps one link per account); the last names exactly the link shown here.
    const links = got.filter((d) => d.kind === 'usernameLinkSync'), last = links.at(-1);
    assert.deepEqual(got.map((d) => d.kind), ['usernameLinkSync', 'usernameSync', 'usernameLinkSync'], 'nothing else');
    assert.deepEqual([last.username, `https://msgr.example/u/#${last.linkId}.${last.key}`], ['rowan.42', f.service.status().link]);
    assert.deepEqual([f.h.account.stats().extensions.usernameSync, f.h.account.stats().extensions.usernameLinkSync], [1, 2]);
  } finally { await f.cleanup(); }
});

test('AC1 convergence: duplicate, replayed and older documents apply nothing; a newer one from another computer wins once; nothing is echoed', async () => {
  const f = await fixture();
  try {
    await f.change('rowan'); await f.settled('change synced');
    const [mine] = await f.phoneGets();
    const sends = f.h.sends().length, applied = f.h.account.stats().extensions.usernameSync;
    await f.h.phoneSends([mine, mine, doc(mine.timestamp - 5, 'older.11')]);
    assert.equal(f.h.account.stats().extensions.usernameSync, applied, 'a replay and an older change apply nothing');
    assert.equal(f.service.status().nickname, 'rowan');
    await f.h.phoneSends([doc(mine.timestamp + 5, 'mara.07')]);
    assert.equal(f.h.account.stats().extensions.usernameSync, applied + 1, 'the newer one applies once');
    assert.deepEqual([f.service.status().nickname, f.service.status().suffix], ['mara', '.07']);
    assert.equal(f.h.sends().length, sends, 'an applied or ignored synced change is never echoed');
  } finally { await f.cleanup(); }
});

test('AC1 offline: the change applies at once, its ONE send waits in the encrypted outbox and reaches the phone once on reconnect; a relaunch re-sends nothing', async () => {
  const f = await fixture();
  let h2 = null;
  try {
    f.h.disconnect(); f.h.network.down = true;
    const sends = f.h.sends().length;
    assert.equal((await f.change('rowan')).state, 'changed');
    await f.settled('offline change');
    assert.equal(f.service.status().nickname, 'rowan', 'applied locally though nothing could be sent');
    assert.equal(f.h.sends().length, sends, 'nothing reached the relay');
    f.h.network.down = false; await f.h.reconnect();
    assert.deepEqual((await f.phoneGets()).map((d) => [d.kind, d.username]), [['usernameSync', 'rowan.42'], ['usernameLinkSync', 'rowan.42']], 'each sent once after the reconnect');
    h2 = await f.h.relaunch();
    const again = compose(h2, f.relay);
    await again.settled('relaunch settled');
    assert.equal(again.service.status().nickname, 'rowan', 'read back from the reopened encrypted store');
    assert.deepEqual([h2.sends().length, (await again.phoneGets()).length], [0, 0], 'a relaunch re-sends nothing');
  } finally { if (h2) await h2.cleanup(); else await f.cleanup(); }
});
