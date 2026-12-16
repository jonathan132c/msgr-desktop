// MSGR-18.6-DESKTOP: msgr-nickname-sync-v1 through the production codec, reducer and account-sync transport.
//   AC1: the two ticket vectors encode byte-exact (fixed key order, NOT the sorted canonical form) and decode back; a document
//        missing any one field is refused whole; a client that predates the kind would have decoded it as unsupported.
//   AC4: saving a nickname (nicknames.ts over account-sync.ts emit, fixtures/account-sync/harness.mjs: real store, real
//        libsignal phone, the recording network edge) sends exactly ONE own-aci `sync` envelope the phone decrypts as the
//        document, and NOTHING to the peer's aci.
//   AC5: an own-aci document applies; the same document from any other aci is refused before decrypt; an equal or older
//        timestamp than the stored change is ignored (each asserted separately).
// Every wait is on a production settled() signal (bounded and named by the harness).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeAccountDocument, encodeAccountDocument, nicknameFieldOrder, refusalOf, validNickname } from '../dist/main/account-sync-codec.js';
import { accountStateRecordId, nicknameKey, storedNickname } from '../dist/main/account-sync-reducers.js';
import { createNicknames } from '../dist/main/nicknames.js';
import { canonicalJson, pad, unpad } from '../dist/main/sync-codec.js';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice } from './fixtures/account-sync/phone.mjs';

const vectors = JSON.parse(await readFile(new URL('./fixtures/nicknames/vectors.json', import.meta.url), 'utf8'));
const PEER = '0f8c2a4e-6b1d-4f3a-9c7e-2d5b8a1e4f60';
const doc = (timestamp, nickname, peerAci = PEER) => ({ v: 1, kind: 'nicknameSync', timestamp, peerAci, nickname });

test('MSGR-18.6 AC1 the set and remove vectors encode byte-exact and decode to the same peer, timestamp and nickname ("" = removed)', () => {
  for (const [name, text, expected] of [['set', vectors.set, doc(1767225600000, 'Mars')], ['remove', vectors.remove, doc(1767225660000, '')]]) {
    const bytes = Buffer.from(text, 'utf8'), encoded = encodeAccountDocument(expected);
    assert.equal(Buffer.compare(unpad(encoded), bytes), 0, `${name}: the encoder writes exactly the vector's bytes`);
    assert.equal(Buffer.compare(encoded, pad(bytes)), 0, `${name}: padded exactly as every own-device document`);
    assert.deepEqual(decodeAccountDocument(bytes), expected, `${name}: decoded from the unpadded vector`);
    assert.deepEqual(decodeAccountDocument(encoded), expected, `${name}: decoded from the padded document`);
  }
  assert.equal(decodeAccountDocument(Buffer.from(vectors.remove)).nickname, '', 'removal is the empty nickname');
  assert.deepEqual(Object.keys(JSON.parse(unpad(encodeAccountDocument(doc(1, 'Mars'))).toString())), [...nicknameFieldOrder]);
  assert.notEqual(canonicalJson(doc(1767225600000, 'Mars')), vectors.set, 'the sorted canonical form is NOT the vector (the fixed order is load-bearing)');
});

test('MSGR-18.6 AC1 a document missing any one field is refused whole (one assertion per field)', () => {
  for (const field of nicknameFieldOrder) {
    const value = JSON.parse(vectors.set);
    delete value[field];
    assert.equal(decodeAccountDocument(Buffer.from(JSON.stringify(value))), null, `missing ${field}: refused`);
    assert.throws(() => encodeAccountDocument(value), /refused/, `missing ${field}: never encoded`);
  }
});

test('MSGR-18.6 AC1 boundaries: nullable, extra, uppercase or non-uuid peer, untrimmed and 33-cluster nicknames are refused; 32 clusters and a ZWJ emoji pass', () => {
  const base = JSON.parse(vectors.set);
  const refused = [{ ...base, nickname: null }, { ...base, peerAci: null }, { ...base, timestamp: null }, { ...base, extra: 1 }, { ...base, v: 2 },
    { ...base, peerAci: PEER.toUpperCase() }, { ...base, peerAci: 'not-a-uuid' }, { ...base, nickname: ' Mars' }, { ...base, nickname: 'Mars ' },
    { ...base, nickname: 'a'.repeat(33) }, { ...base, timestamp: 1.5 }];
  for (const value of refused) assert.equal(decodeAccountDocument(Buffer.from(JSON.stringify(value))), null, JSON.stringify(value));
  const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
  assert.ok(validNickname('a'.repeat(32)) && validNickname(family.repeat(32)), '32 user-perceived characters, a ZWJ sequence counting once');
  assert.equal(validNickname(family.repeat(33)), false);
  // A client that predates the kind: its known-kind list lacks nicknameSync, so it answers `unsupported` (never a failure).
  assert.equal(refusalOf(Buffer.from(JSON.stringify({ ...base, kind: 'nicknameSyncV9' }))), 'unsupported');
});

/** The harness's direct chat with alice, composed with the production nickname service. */
async function nicknameHarness() {
  const h = await pairedHarness();
  try {
    const logs = [], lookups = { count: 0 };
    // The service gets ONE chat lookup port (chats.ts listedChat), never the whole chat list (members()).
    const service = createNicknames({ store: () => h.store(), linked: () => true, listedChat: (r) => { lookups.count += 1; return h.chats.listedChat(r); },
      profileName: () => undefined, emit: (change) => h.account.emit(change), now: () => h.clock.now, log: (event) => logs.push(event) });
    const ref = h.chats.members().find((m) => m.row.kind === 'direct' && m.aci === alice)?.row.ref;
    assert.ok(ref, 'alice is a listed direct chat');
    await h.phoneReads();
    return { h, service, ref, logs, lookups };
  } catch (error) { await h.cleanup(); throw error; }
}
const paths = (h) => h.requests.filter((r) => r.method === 'PUT').map((r) => r.path);

test('MSGR-18.6 AC4 saving a nickname sends exactly ONE sync envelope to the own aci (the phone decrypts the document) and ZERO to the peer', async () => {
  const { h, service, ref } = await nicknameHarness();
  try {
    const before = paths(h).length;
    assert.equal(await service.set(ref, '  Mars  '), 'saved');
    await service.settled(); await h.settled('nickname synced');
    const sent = paths(h).slice(before);
    const own = sent.filter((p) => p === `/v1/messages/${h.ctx.aci}`), peer = sent.filter((p) => p === `/v1/messages/${alice}`);
    assert.equal(own.length, 1, 'exactly one own-aci PUT');
    assert.equal(peer.length, 0, 'nothing addressed to the peer\'s aci');
    assert.deepEqual(h.sends().slice(-1)[0].messages.map((m) => m.type), ['sync'], 'one own-device message of envelope type sync');
    const got = (await h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(got, [doc(h.clock.now, 'Mars', alice)], 'the phone decrypts exactly the trimmed nicknameSync');
    assert.deepEqual(storedNickname(h.store(), alice), [h.clock.now, 'Mars'], 'applied here first, in the encrypted account state');
    assert.equal(h.account.stats().extensions.nicknameSync, 1);
    // The same value again is no change: nothing is sent or written.
    const puts = h.accountPuts();
    assert.equal(await service.set(ref, 'Mars'), 'unchanged');
    await h.settled('unchanged');
    assert.deepEqual([paths(h).length, h.accountPuts()], [before + 1, puts]);
    // Remove: one more own-aci document, the empty nickname, stamped after the stored change.
    assert.equal(await service.set(ref, ''), 'removed');
    await service.settled(); await h.settled('nickname removed');
    assert.deepEqual((await h.phoneReads()).map((d) => JSON.parse(d)), [doc(h.clock.now + 1, '', alice)], 'max(now, stored + 1)');
    assert.deepEqual(paths(h).slice(before).filter((p) => p === `/v1/messages/${alice}`), [], 'still nothing to the peer');
    const relay = JSON.stringify(h.requests);
    assert.ok(!relay.includes('Mars') && !relay.includes('nicknameSync'), 'only ciphertext reaches the relay');
  } finally { await h.cleanup(); }
});

test('MSGR-18.6 AC4 boundaries: a 33-character or whitespace-only nickname and a group ref are refused, nothing sent', async () => {
  const { h, service, ref } = await nicknameHarness();
  try {
    const before = paths(h).length;
    assert.equal(await service.set(ref, 'x'.repeat(33)), 'refused');
    assert.equal(await service.set(ref, '   '), 'unchanged', 'whitespace only trims to the removal ...');
    await h.settled('removal of nothing');
    assert.deepEqual(paths(h).slice(before), [], '... which is no change when none is set, so nothing leaves');
    const group = h.chats.members().find((m) => m.row.kind === 'group')?.row.ref;
    if (group) await assert.rejects(service.set(group, 'Club'), /refused/);
    await assert.rejects(service.set('not-a-ref', 'Mars'), /refused/);
  } finally { await h.cleanup(); }
});

test('MSGR-18.6 review: nicknames.status (the 3 s safety / profile poll) resolves its chat with ONE listedChat lookup, no chat-list build', async () => {
  const { h, service, ref, lookups } = await nicknameHarness();
  try {
    const before = lookups.count;
    const view = service.status(ref);
    assert.equal(view.found, true, 'the direct chat resolves through the one-lookup port alone');
    assert.equal(view.nickname, '');
    assert.equal(lookups.count, before + 1, 'exactly one lookup per status call');
    assert.equal(await service.set(ref, 'Mars'), 'saved');
    await service.settled(); await h.settled('nickname saved');
    assert.deepEqual([service.status(ref).nickname, service.status(ref).shown], ['Mars', 'Mars']);
    assert.notEqual(service.status(ref).original, 'Mars', 'the name it replaces is never the nickname itself');
    const group = h.chats.members().find((m) => m.row.kind === 'group')?.row.ref;
    if (group) assert.equal(service.status(group).found, false, 'a group is never a nickname target');
  } finally { await h.cleanup(); }
});

test('MSGR-18.6 AC5 inbound: an own-aci document applies; the same from another aci is refused before decrypt; equal and older timestamps are ignored', async () => {
  const h = await pairedHarness();
  try {
    // (1) own aci: applied.
    await h.phoneSends([vectors.set]);
    assert.deepEqual(storedNickname(h.store(), PEER), [1767225600000, 'Mars'], 'own-aci document applied');
    const puts = h.accountPuts(), opens = h.opens.length, sends = h.sends().length;
    // (2) the byte-identical NEWER document from another aci: refused before decrypt, nothing written.
    await h.phoneSends([vectors.remove], { sourceAci: alice });
    assert.equal(h.opens.length, opens, 'never decrypted');
    assert.equal(h.sync.refusals()['foreign-sender'], 1);
    assert.deepEqual([storedNickname(h.store(), PEER), h.accountPuts()], [[1767225600000, 'Mars'], puts], 'state unchanged, nothing written');
    // (3a) an EQUAL timestamp (another value): ignored.
    await h.phoneSends([JSON.stringify(doc(1767225600000, 'Zed'))]);
    assert.deepEqual(storedNickname(h.store(), PEER), [1767225600000, 'Mars'], 'equal timestamp ignored');
    // (3b) an OLDER timestamp: ignored.
    await h.phoneSends([JSON.stringify(doc(1767225599999, 'Old'))]);
    assert.deepEqual([storedNickname(h.store(), PEER), h.accountPuts()], [[1767225600000, 'Mars'], puts], 'older timestamp ignored, no write');
    // Positive control: the newer removal from the own aci applies, and nothing is echoed.
    await h.phoneSends([vectors.remove]);
    assert.deepEqual(storedNickname(h.store(), PEER), [1767225660000, ''], 'the newer removal applies');
    assert.equal(h.store().get('profile', accountStateRecordId).versions[nicknameKey(PEER)][1], '');
    assert.equal(h.sends().length, sends, 'an applied or ignored synced change is never echoed');
    assert.equal(h.account.stats().extensions.nicknameSync, 2);
  } finally { await h.cleanup(); }
});
