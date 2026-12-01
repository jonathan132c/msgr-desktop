// MSGR-11.204-DESKTOP (MSGR-15.18-DESKTOP review nits, main process: 1, 2, 5, 6, 7). Through the production profile.ts
// resolver over the real encrypted store and the account-sync harness (fixtures/account-sync/harness.mjs: real phone
// documents through sync.ts / account-sync.ts), with the network edge and the monotonic clock controlled by
// fixtures/profile/harness.mjs. Every wait is on a production promise, bounded and named (within()).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { conversationTitle } from '../dist/main/profile.js';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { deferred, peerKey, profileFixture, profilePath, relayOrigin, wire, within } from './fixtures/profile/harness.mjs';

const keyText = peerKey.toString('base64');
const gets = (f, path) => f.requests.filter((call) => call.url.startsWith(relayOrigin) && (!path || call.path === path)).length;
const text = (timestamp) => ({ v: 1, kind: 'text', timestamp, body: 'synthetic text', profileKey: keyText });
const sent = (timestamp) => ({ v: 1, kind: 'sentSync', timestamp, destinationAci: alice, content: text(timestamp) });
/** The applied snapshot with every non-own contact keyed (the phone's profileKey), each answered by the relay. */
async function keyedContacts(h, f, key = () => keyText) {
  const state = readApplied(h.store());
  const peers = state.contacts.filter((c) => c.aci !== h.ctx.aci).map((c) => c.aci);
  assert.ok(peers.length >= 2, 'fixture snapshot holds at least two peer contacts');
  await h.store().put(syncNamespace, linkedStateRecordId, { ...state,
    contacts: state.contacts.map((c) => c.aci === h.ctx.aci ? c : { ...c, profileKey: key(c.aci) }) });
  for (const aci of peers) f.responses.set(profilePath(aci), wire(`Peer ${aci.slice(0, 4)}`, { avatar: false }));
  return peers;
}

test('MSGR-11.204 nit 1: own-device texts refresh the own profile at most once per interval on the monotonic clock; launch / link refreshes are never throttled', async () => {
  const h = await pairedHarness(), f = profileFixture(h);
  try {
    const own = profilePath(h.ctx.aci);
    f.responses.set(own, wire('Own name', { key: h.ctx.profileKey(), avatar: false }));
    await h.phoneSends([sent(++h.clock.now)]);
    assert.equal(await within(f.ownRefreshes[0], 'first own-device text refresh'), 'updated');
    assert.equal(gets(f, own), 1, 'control: the first own-device text asks the relay');
    for (let i = 0; i < 3; i++) await h.phoneSends([sent(++h.clock.now)]);
    await within(Promise.all(f.ownRefreshes), 'throttled own-device text refreshes settled');
    assert.equal(f.ownRefreshes.length, 4, 'every own-device text still reaches the port');
    assert.equal(gets(f, own), 1, 'texts inside the interval issue no GET /v1/profile');
    f.clock.now = 59_999;
    await h.phoneSends([sent(++h.clock.now)]);
    await within(f.ownRefreshes.at(-1), 'refresh just inside the interval');
    assert.equal(gets(f, own), 1);
    f.clock.now = 60_000;
    await h.phoneSends([sent(++h.clock.now)]);
    await within(f.ownRefreshes.at(-1), 'refresh once the interval passed');
    assert.equal(gets(f, own), 2, 'timer expiry: the first text after the interval asks again');
    assert.equal(await f.profiles.refreshOwn(), 'unchanged');
    assert.equal(gets(f, own), 3, 'an explicit (link / launch) refresh is never throttled');
    const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
    assert.match(main, /refreshOwnProfile: \(\) => \{ void profiles\.refreshOwn\('sentSync'\); \}/, 'main.ts wires the throttled reason');
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('MSGR-11.204 nit 2: a sweep reads and validates the applied snapshot at most once, however many contacts it resolves', async () => {
  const h = await pairedHarness();
  let reads = 0;
  const views = new WeakMap();
  const counting = () => {
    const real = h.store();
    if (!real) return null;
    if (!views.has(real)) views.set(real, Object.create(real, { get: { value(namespace, id) {
      if (namespace === syncNamespace && id === linkedStateRecordId) reads++;
      return real.get(namespace, id);
    } } }));
    return views.get(real);
  };
  const f = profileFixture({ ...h, store: counting });
  try {
    const peers = await keyedContacts(h, f);
    reads = 0;
    await within(f.profiles.refreshKnown('launch'), 'launch sweep resolved every keyed contact');
    assert.equal(gets(f), peers.length, 'control: every keyed contact was resolved (200, written)');
    assert.equal(reads, 1, `one snapshot read for ${peers.length} resolves (each re-checks its key after the GET)`);
    for (const aci of peers) assert.equal(f.profiles.name(aci), `Peer ${aci.slice(0, 4)}`);
    // A new snapshot record (its token moved) is read afresh: the cache never serves a replaced snapshot's keys.
    const replacement = Buffer.alloc(32, 0x5a);
    await h.store().put(syncNamespace, linkedStateRecordId, { ...readApplied(h.store()), contacts: readApplied(h.store()).contacts
      .map((c) => c.aci === peers[0] ? { ...c, profileKey: replacement.toString('base64') } : c) });
    f.responses.set(profilePath(peers[0]), wire('Replaced key', { key: replacement, avatar: false, version: 'replaced' }));
    reads = 0;
    await within(f.profiles.refreshKnown('launch'), 'sweep after the snapshot moved');
    assert.equal(reads, 1);
    assert.equal(f.profiles.name(peers[0]), 'Replaced key');
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('MSGR-11.204 nit 5: conversationTitle builds one aci -> username map per applied state, never a contacts scan per conversation', () => {
  const contacts = Array.from({ length: 40 }, (_, i) => ({ aci: `aci-${i}`, username: i % 2 ? `user.${i}` : undefined }));
  let finds = 0, iterations = 0;
  const watched = new Proxy(contacts, { get(target, key, receiver) {
    if (key === 'find') finds++;
    if (key === Symbol.iterator || key === 'map' || key === 'forEach') iterations++;
    return Reflect.get(target, key, receiver);
  } });
  const state = { contacts: watched };
  const names = new Map([['aci-3', 'Profile three']]);
  const title = conversationTitle((aci) => names.get(aci));
  const direct = (i, extra = {}) => ({ id: `c${i}`, kind: 'direct', recipientAci: `aci-${i}`, ...extra });
  const rows = [direct(3), direct(5), direct(4, { title: 'Phone label' }), direct(6), { id: 'g', kind: 'group', title: 'Group' },
    { id: 'n', kind: 'noteToSelf' }, ...Array.from({ length: 30 }, (_, i) => direct(i + 8))];
  const titles = rows.map((row) => title(row, state));
  assert.deepEqual(titles.slice(0, 6), ['Profile three', 'user.5', 'Phone label', 'Unknown', 'Group', 'Note to Self']);
  assert.equal(finds, 0, 'no contacts.find per conversation');
  assert.equal(iterations, 1, `contacts walked once for ${rows.length} conversations`);
  // The next poll's state (a fresh read) gets its own map: names follow the snapshot they were read from.
  contacts[5] = { aci: 'aci-5', username: 'renamed.5' };
  assert.equal(title(direct(5), { contacts: [...contacts] }), 'renamed.5');
});

test('MSGR-11.204 nit 6: an urgent job queued during a long sweep still runs next, ahead of the queued contacts', async () => {
  const h = await pairedHarness(), f = profileFixture(h);
  try {
    const peers = await keyedContacts(h, f);
    const first = deferred(), release = deferred(), order = [];
    const own = profilePath(h.ctx.aci);
    f.responses.set(own, wire('Own name', { key: h.ctx.profileKey(), avatar: false }));
    for (const aci of peers) {
      const answer = wire(`Peer ${aci.slice(0, 4)}`, { avatar: false });
      f.responses.set(profilePath(aci), async (call) => {
        order.push(call.path);
        if (order.length === 1) { first.resolve(); await release.promise; }
        return { status: 200, bytes: Buffer.from(JSON.stringify(answer)) };
      });
    }
    const sweep = f.profiles.refreshKnown('launch');
    await within(first.promise, 'first sweep GET in flight');
    const urgent = f.profiles.refreshOwn();
    release.resolve();
    assert.equal(await within(urgent, 'urgent own refresh'), 'updated');
    await within(sweep, 'sweep drained');
    const ownAt = f.requests.findIndex((call) => call.path === own);
    assert.equal(ownAt, 1, 'the urgent job is the next GET after the one in flight');
    assert.equal(gets(f), peers.length + 1, 'every queued contact still resolved once');
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('MSGR-11.204 nit 7: a snapshot sweep skips contacts resolved within the interval under the same key; expiry, a new key and launch still ask', async () => {
  const h = await pairedHarness(), f = profileFixture(h);
  try {
    const peers = await keyedContacts(h, f);
    await within(f.profiles.refreshKnown('snapshot'), 'first snapshot sweep');
    assert.equal(gets(f), peers.length, 'control: the first snapshot sweep resolves every keyed contact');
    await within(f.profiles.refreshKnown('snapshot'), 'second snapshot sweep inside the interval');
    assert.equal(gets(f), peers.length, 'a repeated snapshot sweep inside the interval issues no GET');
    // A contact whose key changed in the new snapshot is owed a resolve at once.
    const replacement = Buffer.alloc(32, 0x6b);
    await h.store().put(syncNamespace, linkedStateRecordId, { ...readApplied(h.store()), contacts: readApplied(h.store()).contacts
      .map((c) => c.aci === peers[0] ? { ...c, profileKey: replacement.toString('base64') } : c) });
    f.responses.set(profilePath(peers[0]), wire('New key', { key: replacement, avatar: false, version: 'new' }));
    await within(f.profiles.refreshKnown('snapshot'), 'sweep after a key change');
    assert.equal(gets(f), peers.length + 1, 'only the re-keyed contact is asked');
    assert.equal(f.profiles.name(peers[0]), 'New key');
    f.clock.now = 60_000;
    await within(f.profiles.refreshKnown('snapshot'), 'sweep after the interval');
    assert.equal(gets(f), 2 * peers.length + 1, 'timer expiry: every keyed contact is asked again');
    await within(f.profiles.refreshKnown('launch'), 'launch sweep');
    assert.equal(gets(f), 3 * peers.length + 1, 'the launch sweep is not throttled (declined: it runs once per resolver)');
    // Explicit stop() is distinct from expiry: nothing more is asked at all.
    await f.profiles.stop();
    f.clock.now = 600_000;
    await f.profiles.refreshKnown('snapshot');
    assert.equal(gets(f), 3 * peers.length + 1, 'a stopped resolver asks nothing');
  } finally { await f.cleanup(); await h.cleanup(); }
});
