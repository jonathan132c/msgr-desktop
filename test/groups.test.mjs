// MSGR-15.3-DESKTOP: create a group and edit its information through the PRODUCTION service (groups.ts over groups-ports.ts,
// the real encrypted store, the production chat list, initial-sync lane and message path) with only the relay, the object store's
// signed PUT and the OS dialog faked (fixtures/groups/state.mjs + relay.mjs). AC1: one authenticated encrypted group (the relay
// never sees plaintext; the key reaches each member 1:1; the group sends over the existing sender-key lane), duplicate / offline /
// relaunch retries never create a second group. AC2: authorized edits converge for members over the shared record; a stale edit
// is never silently overwritten; the avatar is sanitized in the isolated worker before it is sealed. Every wait is bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { nonceBytes, openChunked } from '../dist/main/attachments-codec.js';
import { defaultPermissions, groupAvatarKey, openGroupAvatar, openGroupState, sealGroupState } from '../dist/main/groups-codec.js';
import { createRecordId, handOffDeadlineMs, infoRecordId, refreshEveryMs } from '../dist/main/groups.js';
import { bundleConcurrency, firstFetchWaitMs as FIRST_FETCH_WAIT } from '../dist/main/messages.js';
import { jpegFixture, metadataIn, pngFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { alice, bob, bookClub, bookClubKey, groupsFixture, within } from './fixtures/groups/state.mjs';

const NAME = 'Tenants Union';
const refsOf = (cs) => [cs.find((c) => c.name === 'Alice Liddell').ref, cs.find((c) => c.name === '').ref];
const stateOf = (x, id, key) => openGroupState(Buffer.from(x.relay.groups.get(id).stateCiphertext, 'base64'), key);
const groupIdOf = (x) => [...x.relay.groups.keys()].find((id) => id !== bookClub);

async function created(x, name = NAME) {
  const answer = await x.call('groups.create', { refs: refsOf(await x.contacts()).join(' '), name });
  await x.settled('created');
  return answer;
}

test('MSGR-15.3 AC1: Create with the selected members yields ONE authenticated encrypted group, listed and sendable over the existing lane', async () => {
  const x = await groupsFixture();
  try {
    const answer = await created(x);
    assert.equal(answer.state, 'created'); assert.equal(answer.created, true); assert.match(answer.ref, /^[0-9a-f]{32}$/);
    const posts = x.relay.used('POST', '/v1/groups');
    assert.equal(posts.length, 1, 'exactly ONE POST /v1/groups');
    assert.deepEqual(posts[0].body.members, [{ aci: alice, role: 'member' }, { aci: bob, role: 'member' }], 'the selected contacts re-derived in main, role member');
    assert.deepEqual(posts[0].body.permissions, defaultPermissions);
    assert.deepEqual(Object.keys(posts[0].body), ['members', 'stateCiphertext', 'permissions', 'inviteLinkApproval', 'blockScreenshotters']);
    for (const r of x.f.h.requests) assert.ok(!String(r.body ?? '').includes(NAME), `${r.method} ${r.path}: no plaintext name reaches the relay`);
    const id = groupIdOf(x), group = x.group(id), key = Buffer.from(group.key, 'base64');
    assert.equal(key.length, 32);
    assert.deepEqual(stateOf(x, id, key), { name: NAME, description: '', timerSeconds: 0, avatarAttachmentId: null }, 'the relay holds only the sealed state');
    assert.equal(openGroupState(Buffer.from(x.relay.groups.get(id).stateCiphertext, 'base64'), Buffer.alloc(32, 7)), null, 'no other key opens it');
    assert.deepEqual(group.members, [{ aci: x.own, role: 'admin' }, { aci: alice, role: 'member' }, { aci: bob, role: 'member' }]);
    assert.equal(await x.ref(NAME), answer.ref, 'the chat list lists it under the returned ref');
    assert.equal(x.f.h.store().get('inbox', createRecordId), null, 'the pending-create record ends');
    // The key went 1:1 to each member device, as the published groupKey document (MSGR-6.3-IOS content-schema.md).
    for (const device of [x.f.device(bob), x.f.device(alice, 1), x.f.device(alice, 2)]) {
      const docs = (await x.f.reads(device)).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
      assert.deepEqual(docs, [{ v: 1, kind: 'groupKey', groupId: id, key: group.key, revision: 1 }], `${device.aci}.${device.deviceId} got the key once`);
    }
    // The existing sender-key lane sends to it unchanged (messages-group.ts activeIn / sendableGroup over the applied group).
    const sent = await x.f.call('messages.send', { ref: answer.ref, text: 'quartz-lantern-to-group', quoteRef: '' });
    await x.settled('group send');
    assert.equal(sent.sent, true);
    assert.equal(x.f.groupPuts(id).filter((p) => p.status === 200).length, 1, 'ONE accepted group batch');
    const { texts } = await x.f.groupReads(x.f.device(bob), id);
    assert.deepEqual(texts.map((t) => JSON.parse(t).body), ['quartz-lantern-to-group'], 'Bob opens it under the sender key');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 duplicate: a second Create while the first is unanswered answers pending and sends no second POST', async () => {
  const x = await groupsFixture();
  try {
    const refs = refsOf(await x.contacts()).join(' ');
    x.relay.mode.create = 'hold';
    const first = x.call('groups.create', { refs, name: NAME });
    await within(x.relay.parked(), 'the first POST is unanswered');
    assert.deepEqual(await x.call('groups.create', { refs, name: NAME }), { schemaVersion: 1, created: false, state: 'pending', ref: '' });
    assert.equal((await x.groups.create(refs.split(' '), NAME)).state, 'pending', 'the service itself is single-flight');
    x.relay.release();
    assert.equal((await first).state, 'created');
    await x.settled('duplicate settled');
    assert.equal(x.relay.used('POST', '/v1/groups').length, 1, 'ONE POST');
    assert.equal(x.relay.groups.size, 2, 'the Book club and ONE new group');
    const s = await x.f.call('chats.status'), titles = [];
    for (let index = 0; index < s.rows; index++) titles.push((await x.f.call('chats.list', { index })).title);
    assert.equal(titles.filter((t) => t === NAME).length, 1, 'one row');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 offline-retry: the durable pending record is written BEFORE the POST and the retry re-POSTs the SAME record, never a second group', async () => {
  const x = await groupsFixture();
  try {
    const refs = refsOf(await x.contacts()).join(' ');
    x.relay.mode.create = 'down';
    assert.equal((await x.call('groups.create', { refs, name: NAME })).state, 'offline');
    const record = x.f.h.store().get('inbox', createRecordId);
    assert.equal(record.format, 'msgr-group-create/1'); assert.equal(record.phase, 'pending');
    assert.deepEqual(record.members, [alice, bob]);
    assert.equal((await x.call('groups.create', { refs, name: 'Something else' })).state, 'pending', 'another create waits for this one');
    assert.equal(x.relay.used('POST', '/v1/groups').length, 1, 'and sends nothing');
    x.relay.mode.create = 'ok';
    assert.equal((await x.call('groups.create', { refs, name: NAME })).state, 'created');
    await x.settled('retried');
    const posts = x.relay.used('POST', '/v1/groups');
    assert.equal(posts.length, 2);
    assert.equal(posts[1].body.stateCiphertext, posts[0].body.stateCiphertext, 'the SAME sealed record re-POSTed');
    assert.equal(x.relay.groups.size, 2, 'ONE new group');
    assert.equal(x.f.h.store().get('inbox', createRecordId), null);
    assert.equal(stateOf(x, groupIdOf(x), Buffer.from(record.key, 'base64')).name, NAME, 'under the recorded key');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 relaunch-retry: a retained create survives a relaunch and resume() finishes it with ONE more POST of the same record', async () => {
  const x = await groupsFixture();
  try {
    const refs = refsOf(await x.contacts()).join(' ');
    x.relay.mode.create = 'down';
    assert.equal((await x.call('groups.create', { refs, name: NAME })).state, 'offline');
    await x.relaunch();
    x.relay.mode.create = 'ok';
    assert.equal(await within(x.groups.resume(), 'resume'), 'created');
    assert.equal(await x.groups.resume(), null, 'nothing more to finish');
    await x.settled('relaunched');
    const posts = x.relay.used('POST', '/v1/groups');
    assert.equal(posts.length, 2); assert.equal(posts[1].body.stateCiphertext, posts[0].body.stateCiphertext);
    assert.equal(x.relay.groups.size, 2);
    assert.match(await x.ref(NAME), /^[0-9a-f]{32}$/, 'listed after the relaunch');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC1 committed-then-unclear: a lost answer, a 5xx after commit or a malformed 200 is unconfirmed and NEVER re-POSTed, by Create, resume() or a relaunch', async () => {
  const x = await groupsFixture();
  try {
    for (const [i, mode] of ['lost', 'error', 'garbled'].entries()) {
      const refs = refsOf(await x.contacts()).join(' '); // contact refs are per launch
      const name = `${NAME} ${i}`, before = x.relay.used('POST', '/v1/groups').length;
      x.relay.mode.create = mode;
      assert.equal((await x.call('groups.create', { refs, name })).state, 'unconfirmed', `${mode}: the server may hold it`);
      assert.equal(x.relay.groups.size, 2 + i, `${mode}: the relay committed ONE group`);
      assert.equal(x.f.h.store().get('inbox', createRecordId).phase, 'unconfirmed');
      x.relay.mode.create = 'ok';
      assert.equal((await x.call('groups.create', { refs, name })).state, 'unconfirmed', `${mode}: Create again sends nothing`);
      assert.equal(await within(x.groups.resume(), `${mode} resume`), 'unconfirmed', `${mode}: neither does a reconnect`);
      await x.relaunch();
      assert.equal(await within(x.groups.resume(), `${mode} relaunched resume`), 'unconfirmed', `${mode}: nor a relaunch`);
      await x.settled(`${mode} settled`);
      assert.equal(x.relay.used('POST', '/v1/groups').length, before + 1, `${mode}: exactly ONE POST`);
      assert.equal(x.relay.groups.size, 2 + i, `${mode}: never a second group`);
    }
    // Not stuck: a different group replaces the unconfirmed record and is created once.
    assert.equal((await x.call('groups.create', { refs: refsOf(await x.contacts()).join(' '), name: 'Another group' })).state, 'created');
    await x.settled('another');
    assert.equal(x.relay.groups.size, 5); assert.equal(x.f.h.store().get('inbox', createRecordId), null);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC1 key hand-off: created while the message lane is down, the groupKey stays owed and resume() hands it over once', async () => {
  const x = await groupsFixture();
  try {
    x.dialog.laneDown = true;
    assert.equal((await created(x)).state, 'created');
    const id = groupIdOf(x), group = x.group(id), keys = async () => (await x.f.reads(x.f.device(bob))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
    assert.deepEqual(await keys(), [], 'nothing handed over yet');
    assert.equal(x.f.h.store().get('inbox', createRecordId).phase, 'handoff', 'the hand-off is kept owed');
    assert.equal(await within(x.groups.resume(), 'resume while down'), 'pending', 'still down: still owed');
    x.dialog.laneDown = false;
    assert.equal(await within(x.groups.resume(), 'resume'), 'created');
    await x.settled('handed off');
    assert.equal(x.f.h.store().get('inbox', createRecordId), null, 'the record ends once the lane took it');
    assert.deepEqual(await keys(), [{ v: 1, kind: 'groupKey', groupId: id, key: group.key, revision: 1 }], 'Bob got the key once');
    assert.equal(x.relay.used('POST', '/v1/groups').length, 1, 'no second POST');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC1 key hand-off: stalled member bundle downloads hold Create at most firstFetchWaitMs per member; the key stays owed and leaves once they arrive', async () => {
  const x = await groupsFixture();
  let first = null, second = null;
  try {
    const refs = refsOf(await x.contacts()).join(' ');
    first = x.f.holdFetches();
    const creating = x.call('groups.create', { refs, name: NAME });
    await within(first.entered, 'the first member\'s bundle fetch reached the relay edge', 20_000);
    assert.equal(x.f.fetchWaits().length, 1, 'the first member\'s hand-off armed its bounded wait on the injected timer');
    second = x.f.holdFetches();
    x.f.advance(FIRST_FETCH_WAIT);
    await within(second.entered, 'the lane moved on to the second member while the first download still stalls', 20_000);
    assert.equal(x.f.fetchWaits().length, 1, 'the second member\'s hand-off is bounded too');
    x.f.advance(FIRST_FETCH_WAIT);
    const answer = await within(creating, 'groups.create answered while both downloads still stall', 20_000);
    assert.deepEqual([answer.created, answer.state], [true, 'created']);
    const id = groupIdOf(x), group = x.group(id), keys = async () => (await x.f.reads(x.f.device(bob))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'groupKey');
    const put = x.f.h.holdNextPut(`/v1/messages/${bob}`);
    first.release(); second.release();
    await within(put.entered, 'Bob\'s retained key reached the relay once its bundle arrived', 20_000);
    put.release(); await x.settled('late bundles arrived');
    assert.deepEqual(await keys(), [{ v: 1, kind: 'groupKey', groupId: id, key: group.key, revision: 1 }], 'the retained key left once its bundle arrived');
    assert.equal((await x.call('groups.create', { refs, name: 'Another group' })).state, 'created', 'the single-flight was released');
  } finally { first?.release(); second?.release(); await x.cleanup(); }
});

test('MSGR-15.3 AC1 key hand-off: a lane that never takes the keys holds a 20-member hand-off ONE handOffDeadlineMs, not members x firstFetchWaitMs; Create, resume() and stop() are free again', async () => {
  const x = await groupsFixture();
  try {
    const members = Array.from({ length: 20 }, () => randomUUID()), key = Buffer.alloc(32, 9), real = x.f.messages.pinLane(), queued = [];
    let window = null;
    const filled = new Promise((resolve) => { window = resolve; });
    // Every queue call stalls forever (a bundle download that never lands, the lane never settling): the worst case.
    x.dialog.lane = { ready: () => real.ready(), stamp: () => real.stamp(),
      queue: (_r, item, first) => { queued.push([item.peerAci, first]); if (queued.length === bundleConcurrency) window(); return new Promise(() => {}); } };
    await x.f.h.store().put('inbox', createRecordId, { format: 'msgr-group-create/1', createId: randomUUID(), key: key.toString('base64'), members, name: NAME,
      stateCiphertext: sealGroupState({ name: NAME, description: '', timerSeconds: 0, avatarAttachmentId: null }, key).toString('base64'), phase: 'handoff', groupId: randomUUID(), revision: 1 });
    const resumed = x.groups.resume();
    await within(filled, 'the hand-off queued one bundleConcurrency window at once', 20_000);
    assert.equal(x.groupTimers().length, 1, 'ONE deadline armed on the injected timer for the whole hand-off');
    x.advanceGroups(handOffDeadlineMs);
    assert.equal(await within(resumed, 'resume() answered once the one deadline passed', 20_000), 'created');
    assert.deepEqual([queued.length, queued.every(([, first]) => first === true)], [bundleConcurrency, true], 'a bounded window of first attempts, nothing double-queued');
    assert.equal(x.f.h.store().get('inbox', createRecordId), null, 'the queued keys are the lane\'s now: the record ends');
    x.dialog.lane = null;
    assert.equal((await x.call('groups.create', { refs: refsOf(await x.contacts()).join(' '), name: 'Another group' })).state, 'created', 'the single-flight was released');
    await x.settled('another');
    await within(x.groups.stop(), 'stop() is not held by the stalled hand-off', 20_000);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2 photo state: a phone-synced group with no info record answers unknown once; the relay read at the SAME revision then records none / set without re-applying the group', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), store = x.f.h.store(), revision = x.group(bookClub).revision, held = x.relay.groups.get(bookClub);
    assert.equal(store.get('inbox', infoRecordId(bookClub)) ?? null, null, 'synced from the phone: no info record');
    assert.equal((await x.call('groups.info', { ref })).picture, 'unknown');
    const applied = JSON.stringify(store.get('profile', 'linked-state'));
    await x.settled('refreshed at the same revision');
    assert.equal(x.relay.used('GET').length, 1);
    assert.deepEqual(store.get('inbox', infoRecordId(bookClub)), { format: 'msgr-group-info/1', revision, avatarAttachmentId: null });
    assert.equal(JSON.stringify(store.get('profile', 'linked-state')), applied, 'an equal revision writes no group (no applyGroup)');
    assert.equal((await x.call('groups.info', { ref })).picture, 'none');
    // The same revision carrying an avatar (set on another computer) reads `set` after the next refresh.
    const avatar = randomUUID();
    held.stateCiphertext = sealGroupState({ name: 'Book club', description: 'Tuesdays', timerSeconds: x.group(bookClub).timerSeconds, avatarAttachmentId: avatar }, bookClubKey).toString('base64');
    await store.put('inbox', infoRecordId(bookClub), null);
    x.f.h.clock.now += refreshEveryMs;
    assert.equal((await x.call('groups.info', { ref })).picture, 'unknown');
    await x.settled('refreshed again');
    assert.deepEqual(store.get('inbox', infoRecordId(bookClub)), { format: 'msgr-group-info/1', revision, avatarAttachmentId: avatar });
    assert.equal((await x.call('groups.info', { ref })).picture, 'set');
    assert.equal(x.group(bookClub).revision, revision, 'the group itself is unchanged');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2 member sync: an edit another member made reaches this computer when the details panel reads the group', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), held = x.relay.groups.get(bookClub);
    held.stateCiphertext = sealGroupState({ name: 'Book club (Thursdays)', description: 'Moved', timerSeconds: 0, avatarAttachmentId: null }, bookClubKey).toString('base64');
    held.revision = 4;
    assert.equal((await x.call('groups.info', { ref })).name, 'Book club', 'the stored copy shows at once');
    await x.settled('refreshed');
    assert.deepEqual([x.group(bookClub).revision, x.group(bookClub).name, x.group(bookClub).description], [4, 'Book club (Thursdays)', 'Moved'], 'applied under the key held');
    const info = await x.call('groups.info', { ref: await x.ref('Book club (Thursdays)') });
    assert.deepEqual([info.name, info.about], ['Book club (Thursdays)', 'Moved']);
    await x.settled('throttled');
    assert.equal(x.relay.used('GET').length, 1, 'read at most every refreshEveryMs');
    x.f.h.clock.now += refreshEveryMs;
    await x.call('groups.info', { ref: await x.ref('Book club (Thursdays)') });
    await x.settled('read again');
    assert.equal(x.relay.used('GET').length, 2);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 off-schema: an off-schema pending record fails closed, is never overwritten and sends nothing', async () => {
  const x = await groupsFixture();
  try {
    const bad = { format: 'msgr-group-create/1', createId: 'not-a-uuid', phase: 'pending' };
    await x.f.h.store().put('inbox', createRecordId, bad);
    assert.equal((await x.call('groups.create', { refs: refsOf(await x.contacts()).join(' '), name: NAME })).state, 'unavailable');
    assert.deepEqual(x.f.h.store().get('inbox', createRecordId), bad);
    assert.equal(x.relay.used('POST', '/v1/groups').length, 0);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2: an authorized name / about edit PATCHes the sealed state at the shown revision and members converge by reading the record', async () => {
  const x = await groupsFixture();
  try {
    const answer = await created(x), id = groupIdOf(x);
    const groupKey = (await x.f.reads(x.f.device(bob))).map((d) => JSON.parse(d.text)).find((d) => d.kind === 'groupKey').key;
    const edit = await x.call('groups.edit', { ref: answer.ref, name: 'Tenants Union HQ', about: 'Building updates', picture: 'keep' });
    await x.settled('edited');
    assert.equal(edit.state, 'saved');
    assert.deepEqual(x.relay.used('PATCH').map((c) => [c.body.revision, Object.keys(c.body)]), [[1, ['revision', 'stateCiphertext']]]);
    assert.equal(x.relay.used('GET').length, 0, 'Keep re-sent the avatar this computer knew for the shown revision');
    // A second reader holding only the key Bob was sent opens the relay's record: that is how members converge.
    assert.deepEqual(stateOf(x, id, Buffer.from(groupKey, 'base64')), { name: 'Tenants Union HQ', description: 'Building updates', timerSeconds: 0, avatarAttachmentId: null });
    assert.equal(x.relay.groups.get(id).revision, 2);
    assert.equal(x.group(id).revision, 2); assert.equal(x.group(id).name, 'Tenants Union HQ');
    const info = await x.call('groups.info', { ref: await x.ref('Tenants Union HQ') });
    assert.deepEqual([info.found, info.name, info.about, info.membersLabel, info.role, info.canEdit, info.picture], [true, 'Tenants Union HQ', 'Building updates', '3 members', 'admin', true, 'none']);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2 stale / offline: a 409 re-reads the record once and answers stale (nothing overwritten); an unreachable relay is offline', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), held = x.relay.groups.get(bookClub);
    x.relay.mode.patch = 'down';
    assert.equal((await x.call('groups.edit', { ref, name: 'Readers', about: '', picture: 'remove' })).state, 'offline');
    x.relay.mode.patch = 'ok';
    // Another admin renamed it meanwhile (the relay is at revision 4; this computer shows 3).
    held.stateCiphertext = sealGroupState({ name: 'Book club (Thursdays)', description: 'Moved', timerSeconds: 86400, avatarAttachmentId: null }, bookClubKey).toString('base64');
    held.revision = 4;
    assert.equal((await x.call('groups.edit', { ref, name: 'Readers', about: '', picture: 'remove' })).state, 'stale');
    await x.settled('stale');
    assert.deepEqual(stateOf(x, bookClub, bookClubKey).name, 'Book club (Thursdays)', 'the other admin\'s edit stands');
    assert.deepEqual([x.group(bookClub).revision, x.group(bookClub).name, x.group(bookClub).description], [4, 'Book club (Thursdays)', 'Moved'], 'the fresh record is shown');
    assert.equal(x.relay.used('PATCH').filter((c) => c.body.revision === 3).length, 2);
    assert.equal((await x.call('groups.edit', { ref: await x.ref('Book club (Thursdays)'), name: 'Readers', about: '', picture: 'remove' })).state, 'saved', 'made again, it lands');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2 avatar: a picked photo is sanitized in the isolated worker, sealed under the group avatar key and uploaded; Keep keeps it; AVIF stays unsupported', async () => {
  const x = await groupsFixture();
  try {
    const answer = await created(x), id = groupIdOf(x), key = Buffer.from(x.group(id).key, 'base64');
    // MSGR-6.15-DESKTOP: a PNG is accepted now (test/group-avatar.test.mjs); an AVIF or JPEG XL photo is still the generic `unsupported`.
    const ftyp = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`, 'latin1'), Buffer.alloc(12)]);
    await x.choose('photo.avif', ftyp('avif'));
    assert.equal((await x.call('groups.pickPicture')).state, 'unsupported', 'AVIF is not the HEIC answer: the worker names it unsupported');
    await x.choose('photo.jpg', jpegFixture({ metadata: true }));
    assert.equal((await x.call('groups.pickPicture')).state, 'picked');
    assert.equal((await x.call('groups.edit', { ref: answer.ref, name: NAME, about: '', picture: 'new' })).state, 'saved');
    await x.settled('photo saved');
    const [upload] = x.relay.uploads, ticket = x.relay.used('POST', '/v1/attachments/upload-url')[0];
    assert.equal(ticket.body.contentLength, upload.bytes.length, 'upload-url named the sealed length');
    assert.deepEqual(Object.keys(upload.headers), ['content-length'], 'exactly the signed header: no Authorization');
    const attachmentId = new URL(upload.url).pathname.split('/').pop(), state = stateOf(x, id, key);
    assert.equal(state.avatarAttachmentId, attachmentId);
    const jpeg = openGroupAvatar(key, attachmentId, upload.bytes);
    assert.throws(() => openChunked(groupAvatarKey(key, attachmentId), Buffer.alloc(nonceBytes), upload.bytes.subarray(nonceBytes)), /attachment refused/, 'never the zero nonce');
    assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8], 'a JPEG');
    assert.deepEqual(metadataIn(jpeg), [], 'stripped of Exif / GPS in the isolated worker before sealing');
    assert.equal((await x.call('groups.info', { ref: answer.ref })).picture, 'set');
    assert.equal((await x.call('groups.edit', { ref: answer.ref, name: NAME, about: 'Keep the photo', picture: 'keep' })).state, 'saved');
    assert.equal(stateOf(x, id, key).avatarAttachmentId, attachmentId, 'Keep re-sends it');
    assert.equal((await x.call('groups.edit', { ref: answer.ref, name: NAME, about: '', picture: 'new' })).state, 'picture', 'nothing staged any more');
    assert.equal(x.f.h.store().get('inbox', infoRecordId(id)).avatarAttachmentId, attachmentId);
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2 avatar: a relay that issues the SAME attachment id twice never gets two avatars under one key and nonce', async () => {
  const x = await groupsFixture();
  try {
    const answer = await created(x);
    x.relay.mode.attachmentId = '0b6c8f1e-3a52-4d7e-9c1b-2f4e6a8d0c13'; // a hostile relay repeats an id it already issued
    for (const about of ['first', 'second']) {
      await x.choose('photo.jpg', jpegFixture({ metadata: true }));
      assert.equal((await x.call('groups.pickPicture')).state, 'picked');
      assert.equal((await x.call('groups.edit', { ref: answer.ref, name: NAME, about, picture: 'new' })).state, 'saved');
      await x.settled(`photo ${about}`);
    }
    const [one, two] = x.relay.uploads;
    assert.equal(x.relay.uploads.length, 2);
    // The same sanitized JPEG sealed twice: identical bytes would mean the same key AND nonce (the keystream reused).
    assert.equal(one.bytes.equals(two.bytes), false, 'client randomness makes each seal unique even under a repeated id');
    assert.equal(one.bytes.subarray(0, nonceBytes).equals(two.bytes.subarray(0, nonceBytes)), false, 'two different leading nonces');
    const key = Buffer.from(x.group(groupIdOf(x)).key, 'base64');
    assert.ok(openGroupAvatar(key, x.relay.mode.attachmentId, one.bytes).equals(openGroupAvatar(key, x.relay.mode.attachmentId, two.bytes)), 'members still open both');
  } finally { await x.cleanup(); }
});
