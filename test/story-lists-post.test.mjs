// MSGR-23.22-DESKTOP (tests named MSGR-23.22): posting a text story to a CUSTOM LIST in the MAIN process, through the production
// dispatcher, story-lists.ts, stories-post.ts, stories.ts customListAudience, messages.ts storyLane() over real libsignal peers and
// delivery.ts sendNow, to a relay faked only at its HTTPS edge (fixtures/stories/list-harness.mjs over post-harness.mjs). Each failure
// is its own case: a relay refusal (HTTP 503), offline (sendNow answers null), a stale list ref, an unknown ref, an unavailable list
// service, and the send deadline (a fake lane's timer). Not applicable, said rather than invented: this piece sends text only (no media
// download / decrypt path), and a post has no explicit-stop path (its only timer is the send deadline).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import * as storiesModule from '../dist/main/stories.js';
import { pad } from '../dist/main/sync-codec.js';
import { alice, bob, cara, dora, erin, fay, gus, listFixture, movingDay } from './fixtures/stories/list-harness.mjs';

// Read through the namespace, so this suite loads on a pre-fix base (no customListAudience yet) and fails there on its assertions.
const customListAudience = (...args) => storiesModule.customListAudience(...args);
const postModule = await import('../dist/main/stories-post.js').catch(() => ({}));
const failedNote = "Couldn't post. Check your connection.";
const hex32 = /^[0-9a-f]{32}$/;
const expectedDoc = (timestamp, body = movingDay.text) =>
  `{"v":1,"kind":"story","timestamp":${timestamp},"text":{"body":"${body}","background":"#3E6B14","font":"display"}}`;

test('MSGR-23.22 AC1: Close friends / Custom list · 2 people is listed and a post to it reaches only those two', async () => {
  const h = await listFixture();
  try {
    const f = h.f, at = f.h.clock.now;
    const saved = await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    assert.deepEqual({ ...saved, ref: hex32.test(saved.ref) }, { schemaVersion: 1, state: 'saved', ref: true });
    // (a) the list as the main process reports it: ONE row, its own name and the main-process meta line, an opaque 32-hex ref.
    assert.deepEqual(await h.call('stories.customLists'), { schemaVersion: 1, count: 1, revision: 1 });
    assert.deepEqual(await h.call('stories.customList', { index: 0 }), { schemaVersion: 1, found: true, ref: saved.ref, name: 'Close friends', meta: 'Custom list · 2 people' });
    assert.deepEqual(await h.lists(), [{ ref: saved.ref, name: 'Close friends', meta: 'Custom list · 2 people' }]);
    // (b) the post: Alice (2 devices; the first PUT is a 409 for her missing second device, corrected as for messages) and Fay only.
    assert.deepEqual(await h.postTo(saved.ref), { schemaVersion: 1, state: 'posted', note: '' });
    assert.deepEqual(h.storyPuts(alice).map((p) => p.status), [409, 200]);
    assert.deepEqual(h.storyPuts(alice)[1].body.messages.map((m) => [m.destinationDeviceId, m.type]), [[1, 'story'], [2, 'story']]);
    assert.deepEqual(h.storyPuts(fay).map((p) => p.status), [200]);
    for (const aci of [erin, gus, dora, cara, bob, f.h.ctx.aci]) assert.deepEqual(h.storyPuts(aci), [], `${aci} is not on the list: never addressed`);
    for (const aci of [alice, fay]) for (const p of h.storyPuts(aci)) { assert.ok(p.body.messages.every((m) => m.type === 'story')); assert.equal(p.body.timestamp, at); }
    // (c) each registered device decrypts exactly ONE story document: the same bytes My story sends, no new field.
    for (const device of [f.device(alice, 1), f.device(alice, 2), f.device(fay)]) {
      const docs = await f.reads(device);
      assert.equal(docs.length, 1, `${device.aci}.${device.deviceId} reads one document`);
      assert.equal(docs[0].type, 'story');
      assert.equal(docs[0].text, expectedDoc(at), 'byte-identical to the producer\'s field order');
      assert.deepEqual(decodePeerDocument(pad(Buffer.from(docs[0].text, 'utf8'))), { kind: 'story', timestamp: at,
        text: { body: movingDay.text, background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null, groupId: null });
    }
    for (const device of [f.device(erin)]) assert.equal((await f.reads(device)).length, 0, 'Erin reads nothing');
    // (d) end-to-end encrypted: no relay body holds the story or the list's name.
    for (const r of f.h.requests) for (const secret of ['Moving day', 'Close friends']) assert.equal(String(r.body ?? '').includes(secret), false, `${secret} never reaches the relay`);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC1: the same content sent to another audience is a new post with a new timestamp; My story still reaches its three', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    assert.equal((await h.postTo('my-story')).state, 'posted');
    const mine = h.storyPuts(fay).at(-1).body.timestamp;
    assert.ok([alice, erin, fay].every((aci) => h.storyPuts(aci).some((p) => p.status === 200)), 'My story reaches Alice, Erin and Fay');
    h.f.h.clock.now += 5000;
    assert.equal((await h.postTo(ref)).state, 'posted');
    assert.ok(h.storyPuts(fay).at(-1).body.timestamp > mine, 'the same text to the list is a NEW post, not a retry of the My story one');
    assert.equal(h.storyPuts(erin).length, 1, 'Erin is on My story only: she got the first post and not the list\'s');
    assert.equal((await h.f.reads(h.f.device(fay))).length, 2, 'Fay reads both posts');
    assert.equal((await h.f.reads(h.f.device(erin))).length, 1, 'Erin reads only My story\'s');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC2: a member blocked after saving is not reached; the meta line is re-derived at read time', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'Erin Vale']);
    assert.equal((await h.lists())[0].meta, 'Custom list · 2 people');
    await h.block(erin);
    assert.equal((await h.lists())[0].meta, 'Custom list · 1 person', 'the count is the members still accepted and unblocked NOW');
    assert.deepEqual(await h.postTo(ref), { schemaVersion: 1, state: 'posted', note: '' });
    assert.ok(h.storyPuts(alice).some((p) => p.status === 200), 'Alice is reached');
    assert.deepEqual(h.storyPuts(erin), [], 'Erin, now blocked, gets no request');
    assert.equal((await h.f.reads(h.f.device(erin))).length, 0, 'Erin\'s device reads 0 documents');
    assert.equal((await h.f.reads(h.f.device(alice, 1))).length, 1);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC2: a member whose chat became pending after saving is not reached', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    assert.deepEqual(h.storyPuts(fay), []);
    await h.pendingFromPhone();
    assert.equal((await h.lists())[0].meta, 'Custom list · 1 person', 'a synced pending conversation supersedes the local start');
    assert.deepEqual(await h.postTo(ref), { schemaVersion: 1, state: 'posted', note: '' });
    assert.ok(h.storyPuts(alice).some((p) => p.status === 200), 'Alice is reached');
    assert.deepEqual(h.storyPuts(fay), [], 'Fay\'s story PUT count is unchanged: 0');
    assert.equal((await h.f.reads(h.f.device(fay))).length, 0);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC2: the list audience is exactly the set a received direct story is admitted from (one rule both ways)', async () => {
  const h = await listFixture();
  try {
    await h.save('Close friends', ['Alice Liddell', 'Erin Vale', 'fay.11']);
    await h.block(erin);
    await h.pendingFromPhone();
    const f = h.f, every = [alice, erin, fay, gus, dora, cara, bob, f.h.ctx.aci];
    const audience = customListAudience(f.h.store(), f.h.ctx.aci, () => f.h.chats.members(), every);
    const story = { kind: 'story', timestamp: f.h.clock.now, text: { body: 'x', background: '#3E6B14', font: 'body' }, attachment: null, caption: null, link: null, groupId: null };
    for (const aci of every) assert.equal((await f.stories.accept(aci, story, null)) === null && aci !== f.h.ctx.aci, audience.includes(aci), `${aci}: posted to ⇔ admitted from`);
    assert.deepEqual(audience, [alice], 'only Alice remains: Erin is blocked, Fay\'s synced conversation is pending, Gus is blocked, Dora and Cara pending, Bob unknown, the own aci never');
    assert.deepEqual(customListAudience(f.h.store(), f.h.ctx.aci, () => f.h.chats.members(), [alice, alice, alice]), [alice], 'deduplicated');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC1 failure boundary: a relay refusal answers failed with the note; the identical retry to the SAME list reuses the timestamp and reaches only the unreached', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'Erin Vale', 'fay.11']);
    h.refuse.set(erin, 503);
    assert.deepEqual(await h.postTo(ref), { schemaVersion: 1, state: 'failed', note: failedNote });
    const first = h.storyPuts(erin).at(-1);
    assert.equal(first.status, 503);
    const counts = Object.fromEntries([alice, fay].map((aci) => [aci, h.storyPuts(aci).length]));
    h.f.h.clock.now += 5000;
    h.refuse.delete(erin);
    assert.deepEqual(await h.postTo(ref), { schemaVersion: 1, state: 'posted', note: '' });
    for (const aci of [alice, fay]) assert.equal(h.storyPuts(aci).length, counts[aci], `${aci} was already reached: nothing sent twice`);
    const retry = h.storyPuts(erin).at(-1);
    assert.equal(retry.status, 200); assert.equal(retry.body.timestamp, first.body.timestamp, 'the retry reuses the post\'s timestamp');
    assert.equal((await h.f.reads(h.f.device(erin))).length, 1);
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC1 failure boundary: a failed list post is not a retry of the same content sent to My story (the audience is part of the pending key)', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'Erin Vale']);
    h.refuse.set(erin, 503);
    assert.equal((await h.postTo(ref)).state, 'failed');
    const listPost = h.storyPuts(erin).at(-1).body.timestamp;
    h.f.h.clock.now += 5000;
    h.refuse.delete(erin);
    assert.equal((await h.postTo('my-story')).state, 'posted');
    assert.ok(h.storyPuts(erin).at(-1).body.timestamp > listPost, 'My story carried a NEW timestamp, not the failed list post\'s');
    assert.ok(h.storyPuts(alice).length >= 2, 'Alice (already reached by the list post) gets the My story post too: a different post');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC1 failure boundary: offline (no socket, sendNow answers null) is failed with no request at the relay; reconnected, the retry posts', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    const requests = h.f.h.requests.length;
    h.f.h.disconnect();
    assert.deepEqual(await h.postTo(ref), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.equal(h.f.h.requests.filter((r, i) => i >= requests && r.method === 'PUT' && r.path.startsWith('/v1/messages/')).length, 0, 'no PUT left this computer');
    await h.f.h.reconnect();
    assert.equal((await h.postTo(ref)).state, 'posted');
    for (const aci of [alice, fay]) assert.ok(h.storyPuts(aci).some((p) => p.status === 200));
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC3 failure boundary: a stale list ref (an earlier launch\'s) and an unknown 32-hex ref are refused with no request; a forged audience never reaches the poster', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Alice Liddell', 'fay.11']);
    await h.relaunch();
    const requests = h.f.h.requests.length;
    for (const audience of [ref, 'a'.repeat(32)]) assert.deepEqual(await h.postTo(audience), { schemaVersion: 1, state: 'refused', note: '' }, audience);
    assert.equal(h.f.h.requests.length, requests, 'nothing was requested for a ref the main process does not know');
    for (const audience of ['everyone', 'my-story ', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), '']) {
      await assert.rejects(h.call('stories.post', { ...movingDay, audience }), /capability refused/, JSON.stringify(audience));
    }
    const [fresh] = await h.lists();
    assert.notEqual(fresh.ref, ref, 'the relaunch gave the list a NEW per-launch ref');
    assert.equal((await h.postTo(fresh.ref)).state, 'posted');
    assert.deepEqual(h.storyPuts(erin), [], 'only the list\'s members');
  } finally { await h.cleanup(); }
});

test('MSGR-23.22 AC1: a list whose members are all now ineligible posts as posted with no request, as My story does for an empty audience', async () => {
  const h = await listFixture();
  try {
    const { ref } = await h.save('Close friends', ['Erin Vale']);
    await h.block(erin);
    assert.equal((await h.lists())[0].meta, 'Custom list · 0 people');
    const requests = h.f.h.requests.length;
    assert.equal((await h.postTo(ref)).state, 'posted');
    assert.equal(h.f.h.requests.filter((r, i) => i >= requests && r.method === 'PUT').length, 0, 'nobody to reach: nothing sent');
  } finally { await h.cleanup(); }
});

// The poster's own list rules over a recording lane (no relay): each a separate guarantee.
const aci1 = '11111111-1111-4111-8111-111111111111', aci2 = '22222222-2222-4222-8222-222222222222';
const emptyStore = { get: () => undefined, ids: () => [], put: async () => {} };
const members = [aci1, aci2].map((aci) => ({ aci, row: { kind: 'direct', ref: aci }, id: `c-${aci}` }));
const fakeLane = (send = async () => ({ kind: 'sent' })) => {
  const seals = [], sends = [];
  return { seals, sends, lane: Object.freeze({ seal: async (aci, doc) => { seals.push(aci); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async () => false, send: (input) => { sends.push(input); return send(input); } }) };
};
const ports = (lane, lists, timer = () => () => {}) => ({ store: () => emptyStore, ownAci: () => 'own', now: () => 1000, lane: () => lane, members: () => members, timer, lists });
const listRef = 'b'.repeat(32), listInput = { ...movingDay, audience: listRef };

test('MSGR-23.22 AC1 failure boundary: the poster answers refused for an unknown ref and unavailable for an absent lists port, a null service or an unreadable record: nothing sealed, never a silent posted', async () => {
  assert.equal(typeof postModule.createStoryPoster, 'function');
  const rec = fakeLane();
  const unknown = { resolve: () => null }, unreadable = { resolve: () => { throw new Error('story lists unreadable'); } };
  assert.equal(await postModule.createStoryPoster(ports(rec.lane, () => unknown)).post(listInput), 'refused');
  assert.equal(await postModule.createStoryPoster(ports(rec.lane, () => unreadable)).post(listInput), 'unavailable');
  assert.equal(await postModule.createStoryPoster(ports(rec.lane, () => null)).post(listInput), 'unavailable');
  const bare = ports(rec.lane, undefined); delete bare.lists;
  assert.equal(await postModule.createStoryPoster(bare).post(listInput), 'unavailable', 'a poster composed without the lists port');
  assert.deepEqual([rec.seals.length, rec.sends.length], [0, 0]);
  assert.equal(await postModule.createStoryPoster(ports(rec.lane, () => ({ resolve: () => ({ id: 'c'.repeat(32), members: [aci1] }) }))).post(listInput), 'posted');
  assert.deepEqual(rec.seals, [aci1], 'the list\'s one member is sealed for');
});

test('MSGR-23.22 AC1 failure boundary: a list post whose send never answers fails on its own deadline (the injected timer), apart from a refusal or offline', async () => {
  const timers = [];
  const rec = fakeLane(() => new Promise(() => {})); // a socket that never answers
  const lists = { resolve: () => ({ id: 'c'.repeat(32), members: [aci1, aci2] }) };
  let bothArmed;
  const armedTwice = new Promise((resolve) => { bothArmed = resolve; });
  const timer = (fn, ms) => { const t = { fn, ms }; timers.push(t); if (timers.length === 2) bothArmed(); return () => {}; };
  const posting = postModule.createStoryPoster(ports(rec.lane, () => lists, timer)).post(listInput);
  const bounded = (p, name) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out: ${name}`)), 5000).unref())]);
  await bounded(armedTwice, 'both deadlines armed');
  assert.ok(timers.every((t) => t.ms === postModule.storySendDeadlineMs));
  for (const t of timers) t.fn();
  assert.equal(await bounded(posting, 'post settles after the deadlines'), 'failed');
});

test('MSGR-23.22 AC1: the poster accepts a 32-hex audience and only that, and returns it with the input', () => {
  for (const audience of ['my-story', listRef]) assert.equal(postModule.storyInput({ ...movingDay, audience })?.audience, audience);
  for (const audience of ['everyone', '', 'B'.repeat(32), 'b'.repeat(31), `${listRef} `, 7, null, undefined]) assert.equal(postModule.storyInput({ ...movingDay, audience }), null, String(audience));
});
