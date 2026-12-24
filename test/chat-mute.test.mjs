// MSGR-16.7-DESKTOP AC1 (settings persist and sync) and the policy under it: chat-mute.ts's pure rule table; the desktop-PROPOSED
// msgr-linked-conversation-mute-v1 `muteSync` (strict codec, last-writer-wins with the UTF-8 tie-break, the never-evicted account-wide key);
// and, through the production dispatcher -> chat-mute-service.ts -> account-sync emit over the real encrypted store and a real libsignal phone,
// ONE sealed own-device document (never a request to the peer or the group), `unchanged` sending nothing, offline retention, persistence across a
// relaunch, and the fail-closed reads (an off-schema stored value, an unreadable account state: muted, so no alert). Pre-fix red run:
// fixtures/notifications/retained/msgr-16-7-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeAccountDocument, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { accountStateFormat, accountStateRecordId, accountNamespace, applyAccountEvent, maxVersions, readAccountState } from '../dist/main/account-sync-reducers.js';
import { decodeMute, effectiveNotify, muteKey, muteValue, mutePresets, mutedAt } from '../dist/main/chat-mute.js';
import { pad } from '../dist/main/sync-codec.js';
import { alice, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { ALICE, GROUP, aliceSays, setMute, shown } from './fixtures/notifications/peers.mjs';

const aci = '11111111-1111-4111-8111-111111111111';
const muteDoc = (extra = {}) => ({ v: 1, kind: 'muteSync', timestamp: 1000, scope: 'direct', target: aci, state: 'always', until: 0, mentionsOnly: false, ...extra });
const decode = (doc) => decodeAccountDocument(pad(Buffer.from(JSON.stringify(doc), 'utf8')));
const muteDocsOf = async (f) => (await f.h.phoneReads()).map((d) => JSON.parse(d)).filter((d) => d.kind === 'muteSync');

test('MSGR-16.7 policy: the rule table (mute wins over mentions-only, the end restores, a request is always all, a doubt is muted)', () => {
  const timed = { state: 'timed', until: 5000, mentionsOnly: false }, always = { state: 'always', until: 0, mentionsOnly: false }, off = { state: 'off', until: 0, mentionsOnly: true };
  assert.deepEqual([4999, 5000].map((now) => effectiveNotify(timed, 'direct', now)), ['muted', 'all'], 'muted while now < until; at until it is restored');
  assert.equal(effectiveNotify(always, 'group', 2 ** 52), 'muted');
  assert.equal(effectiveNotify(null, 'direct', 0), 'all', 'never set');
  assert.deepEqual([effectiveNotify(off, 'group', 0), effectiveNotify(off, 'direct', 0), effectiveNotify(off, 'noteToSelf', 0)], ['mentions', 'all', 'all'], 'mentions-only exists for a group only');
  assert.equal(effectiveNotify({ ...timed, mentionsOnly: true }, 'group', 4999), 'muted', 'mute wins over mentions-only');
  assert.equal(effectiveNotify({ ...timed, mentionsOnly: true }, 'group', 5000), 'mentions', 'after the end the stored mentions-only decides');
  assert.equal(effectiveNotify(always, 'request', 0), 'all', 'a request has no preference');
  assert.equal(effectiveNotify('unreadable', 'group', 0), 'muted');
  assert.deepEqual([mutedAt(timed, 4999), mutedAt(timed, 5000)], [true, false]);
  assert.deepEqual({ ...mutePresets }, { '1h': 3_600_000, '8h': 28_800_000, '1d': 86_400_000, '7d': 604_800_000 });
});

test('MSGR-16.7 policy: the stored value is strict (<state>:<until>:<0|1>); anything else reads as unreadable, never as a lookalike', () => {
  assert.equal(muteKey('group', groupId), `mute:group:${groupId}`);
  assert.equal(muteValue({ state: 'timed', until: 123, mentionsOnly: true }), 'timed:123:1');
  assert.deepEqual({ ...decodeMute('timed:123:1') }, { state: 'timed', until: 123, mentionsOnly: true });
  for (const bad of ['', 'timed:0:0', 'off:5:0', 'always:1:0', 'timed:-1:0', 'timed:01:0', 'on:0:0', 'off:0:2', 'off:0', 'off:0:0:0', 'OFF:0:0', 5, null, undefined, 'timed:99999999999999999:0'])
    assert.equal(decodeMute(bad), null, JSON.stringify(bad));
  assert.throws(() => muteValue({ state: 'off', until: 1, mentionsOnly: false }));
  assert.throws(() => muteValue({ state: 'timed', until: 0, mentionsOnly: false }));
});

test('MSGR-16.7 wire: the proposed muteSync is a closed, strict document (every field required, none nullable)', () => {
  assert.equal(decode(muteDoc())?.kind, 'muteSync');
  assert.equal(decode(muteDoc({ state: 'timed', until: 9 }))?.until, 9);
  assert.equal(decode(muteDoc({ scope: 'group', target: groupId, mentionsOnly: true, state: 'off' }))?.mentionsOnly, true);
  assert.equal(decode(muteDoc({ scope: 'noteToSelf' }))?.scope, 'noteToSelf');
  for (const bad of [muteDoc({ state: 'off', until: 5 }), muteDoc({ state: 'always', until: 5 }), muteDoc({ state: 'timed', until: 0 }), muteDoc({ mentionsOnly: true }),
    muteDoc({ scope: 'noteToSelf', mentionsOnly: true }), muteDoc({ target: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }), muteDoc({ target: 'not-a-uuid' }), muteDoc({ state: 'on' }), muteDoc({ scope: 'folder' }),
    muteDoc({ until: null }), muteDoc({ until: -1 }), muteDoc({ until: 1.5 }), muteDoc({ mentionsOnly: 'false' }), muteDoc({ extra: 1 }), muteDoc({ v: 2 }), muteDoc({ scope: 'group', target: '' }),
    (({ until, ...rest }) => rest)(muteDoc()), (({ mentionsOnly, ...rest }) => rest)(muteDoc())]) assert.equal(decode(bad), null, JSON.stringify(bad));
  const bytes = encodeAccountDocument(muteDoc({ state: 'timed', until: 42 }));
  assert.equal(bytes.length % 160, 0, 'padded');
  assert.deepEqual(decodeAccountDocument(bytes), muteDoc({ state: 'timed', until: 42 }));
  assert.throws(() => encodeAccountDocument(muteDoc({ state: 'off', until: 1 })));
});

/** An in-memory account-state store: only what applyAccountEvent reads and writes. */
const fakeStore = (versions = {}) => {
  const records = new Map([[`${accountNamespace}/${accountStateRecordId}`, { format: accountStateFormat, versions }]]);
  return { get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, value) => { records.set(`${ns}/${id}`, value); } };
};
const apply = (store, event) => applyAccountEvent({ store, ownAci: 'own', history: null, activity: null }, event);

test('MSGR-16.7 AC1 converge: last-writer-wins per chat with the UTF-8 tie-break; an older or equal change is a no-op', async () => {
  const store = fakeStore(), key = muteKey('direct', aci);
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 100 }))), 'applied');
  assert.deepEqual(readAccountState(store).versions[key], [100, 'always:0:0']);
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 99, state: 'off' }))), 'unchanged', 'older');
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 100, state: 'off' }))), 'applied', 'equal time: "off" sorts after "always" by UTF-8 bytes');
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 100 }))), 'unchanged', 'and the reverse order converges to the same value');
  assert.deepEqual(readAccountState(store).versions[key], [100, 'off:0:0']);
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 101, state: 'timed', until: 777 }))), 'applied');
  assert.deepEqual(readAccountState(store).versions[key], [101, 'timed:777:0']);
});

test('MSGR-16.7 AC1 persist: the mute key is account-wide and never evicted, even the oldest of a full account state', async () => {
  const versions = {};
  for (let i = 0; i < maxVersions; i++) versions[`pin:x:${i}`] = [1000 + i, '1'];
  const store = fakeStore(versions);
  assert.equal(await apply(store, decode(muteDoc({ timestamp: 1 }))), 'applied');
  const after = readAccountState(store).versions, key = muteKey('direct', aci);
  assert.deepEqual([Object.keys(after).length, after[key], 'pin:x:0' in after, `pin:x:${maxVersions - 1}` in after], [maxVersions, [1, 'always:0:0'], false, true],
    'the oldest message-scoped key went, the mute (older than all of them) stayed');
});

test('MSGR-16.7 AC1 persist + sync: Mute for 1 hour sends exactly ONE sealed muteSync to this account\'s own device (never to the peer or the group), survives a relaunch, and the same value again sends nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  let g = null;
  try {
    const ref = await f.ref(ALICE);
    await f.h.phoneReads();
    f.h.clock.now += 5000;
    const T = f.h.clock.now, sends = f.h.sends().length;
    assert.deepEqual(await setMute(f, ref, '1h'), { schemaVersion: 1, done: true, state: 'applied', announcement: 'Notification setting saved.' });
    await f.settled('muted');
    assert.deepEqual(await muteDocsOf(f), [muteDoc({ timestamp: T, state: 'timed', until: T + 3_600_000 })], 'the phone decrypts exactly one muteSync: until is main\'s clock + the preset');
    assert.equal(f.puts(alice).length, 0, 'nothing was sent to the peer');
    assert.equal(f.groupPuts().length, 0, 'nothing was sent to the group');
    const status = await f.call('chats.mute', { ref });
    assert.deepEqual([status.state, status.value.startsWith('Muted until '), status.label, status.settable], ['timed', true, 'Unmute notifications', true]);
    // The same effective value again: nothing applied, nothing sent.
    const [puts, total] = [f.h.accountPuts(), f.h.requests.length];
    assert.equal((await setMute(f, ref, 'keep')).state, 'unchanged');
    await f.settled('again');
    assert.deepEqual([f.h.accountPuts(), f.h.requests.length, (await muteDocsOf(f)).length], [puts, total, 0]);
    assert.equal(f.h.sends().length > sends, true, 'canary: the first change really did send');
    // A second change in the same millisecond is dated one after the stored one.
    await setMute(f, ref, 'always'); await f.settled('always');
    const [second] = await muteDocsOf(f);
    assert.equal(second.timestamp, T + 1, 'max(now, stored + 1)');
    // Persistence: the sealed account state decides after a relaunch over the same encrypted store.
    g = await f.relaunch();
    assert.deepEqual(await g.call('chats.mute', { ref }).then((a) => [a.state, a.value]), ['always', 'Muted']);
    await aliceSays(g, 'after the relaunch');
    assert.deepEqual([shown(g), (await g.h.phoneReads()).length], [[], 0], 'still muted, and a relaunch re-sends nothing');
  } finally { if (g) await g.cleanup(); else await f.cleanup(); }
});

test('MSGR-16.7 AC1 offline: the mute applies at once and its ONE send waits in the encrypted outbox until the relay is back', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE);
    await f.h.phoneReads();
    f.h.disconnect(); f.h.network.down = true;
    assert.equal((await setMute(f, ref, 'always')).state, 'applied');
    await f.settled('offline');
    assert.equal((await f.call('chats.mute', { ref })).state, 'always', 'applied locally though nothing could be sent');
    assert.deepEqual(await muteDocsOf(f), []);
    f.h.network.down = false; await f.h.reconnect();
    assert.deepEqual((await muteDocsOf(f)).map((d) => d.state), ['always'], 'sent once after the reconnect');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC1 scopes: a group names its groupId and may be mentions-only; Note to Self names this account\'s own aci and may not', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    await f.h.phoneReads();
    assert.equal((await setMute(f, await f.ref(GROUP), 'always', true)).state, 'applied');
    await f.settled('group');
    assert.deepEqual((await muteDocsOf(f)).map((d) => [d.scope, d.target, d.state, d.mentionsOnly]), [['group', groupId, 'always', true]]);
    const s = await f.call('chats.status');
    let noteRef = null;
    for (let index = 0; index < s.rows; index++) { const row = await f.call('chats.list', { index }); if (row.kind === 'noteToSelf') noteRef = row.ref; }
    assert.ok(noteRef, 'fixture: the vector lists Note to Self');
    assert.equal((await setMute(f, noteRef, 'off', true)).state, 'unsupported');
    assert.equal((await setMute(f, noteRef, '1d')).state, 'applied');
    await f.settled('note');
    assert.deepEqual((await muteDocsOf(f)).map((d) => [d.scope, d.target, d.state]), [['noteToSelf', f.h.ctx.aci, 'timed']]);
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC1 fail closed: an off-schema stored value and an unreadable account state read as muted (no alert), and the first is replaced by a newer valid setting', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE), store = f.h.store(), key = muteKey('direct', alice), before = readAccountState(store);
    await store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions: { ...before.versions, [key]: [10, 'garbage'] } });
    assert.equal(f.chatMute.notify(f.h.chats.members().find((m) => m.row.ref === ref)), 'muted');
    assert.deepEqual(await f.call('chats.mute', { ref }).then((a) => [a.state, a.value, a.settable]), ['always', 'Muted', true]);
    assert.equal((await rowOfAlice(f)).notify, 'muted');
    await aliceSays(f, 'under a garbage value');
    assert.deepEqual(shown(f), []);
    assert.equal((await setMute(f, ref, 'off')).state, 'applied', 'a newer valid setting replaces the unreadable one');
    await aliceSays(f, 'after the repair');
    assert.equal(shown(f).length, 1);
    await store.put(accountNamespace, accountStateRecordId, { format: 'nope', versions: {} });
    assert.equal(f.chatMute.notify(f.h.chats.members().find((m) => m.row.ref === ref)), 'muted', 'an unreadable account state alerts nobody');
  } finally { await f.cleanup(); }
});
test('MSGR-16.7 review nit 1: chats.mute and chats.setMute re-derive the ref through chats.listedMember (one row), never a whole members() rebuild', async () => {
  const f = await messagesFixture({ notifications: true, countChats: true });
  try {
    const ref = await f.ref(GROUP);
    f.muteReads.members = 0; f.muteReads.listedMember = 0;
    assert.equal((await f.call('chats.mute', { ref })).found, true);
    assert.equal((await setMute(f, ref, '1h')).state, 'applied');
    assert.equal((await f.call('chats.mute', { ref: 'f'.repeat(32) })).found, false, 'an unlisted ref still reads as not found');
    assert.deepEqual([f.muteReads.members, f.muteReads.listedMember], [0, 3]);
  } finally { await f.cleanup(); }
});
async function rowOfAlice(f) { const s = await f.call('chats.status'); for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.title === ALICE) return r; } throw new Error('no row'); }
