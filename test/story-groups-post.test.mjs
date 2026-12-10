// MSGR-23.10-DESKTOP (tests named MSGR-23.10 AC1): posting a text story to a GROUP in the MAIN process, through the production
// dispatcher, stories-post.ts, story-groups.ts, messages.ts storyLane() sealGroup (deliverGroup over real libsignal peers and sender
// keys) and delivery.ts sendNow group:true, to a relay faked only at its HTTPS edge (fixtures/stories/post-harness.mjs groupPost).
// Relay refusal (HTTP 503), the send deadline (the injected timer, with a -1 ms control) and a 409 device mismatch are each their own
// case. Not applicable here, said rather than invented: this piece sends text only (no media download / decrypt path); a photo / video
// story to a group is refused before any upload (asserted).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { maxStoryCorrections, createStoryPoster, storySendDeadlineMs } from '../dist/main/stories-post.js';
import { extraMemberAcis } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { alice, bob, cara, groupId, groupPost, movingDay, pendingMember } from './fixtures/stories/post-harness.mjs';

const failedNote = "Couldn't post. Check your connection.";
const extras = extraMemberAcis(21);
const expectedDoc = (timestamp, body = movingDay.text) =>
  `{"v":1,"kind":"story","timestamp":${timestamp},"text":{"body":"${body}","background":"#3E6B14","font":"display"},"groupId":"${groupId}"}`;
const unknownRef = `group-${'0'.repeat(32)}`;

test('MSGR-23.10 AC1: Tenants Union selected posts ONE group send carrying its groupId and no 1:1 story envelope', async () => {
  const t = await groupPost();
  try {
    const rows = await t.groupRows();
    assert.deepEqual(rows.map((r) => [r.name, r.meta]), [['Tenants Union', 'Group story · 23 members']]);
    const at = t.f.h.clock.now;
    // (d) the dialog's outcome: posted, no note.
    assert.deepEqual(await t.postTo(rows[0].ref), { schemaVersion: 1, state: 'posted', note: '' });
    // (a) ONE group send, answered 200, every item an envelope `story`, naming the post's timestamp.
    const puts = t.groupPuts();
    assert.equal(puts.length, 1, 'exactly one PUT /v1/groups/<id>/messages');
    assert.equal(puts[0].status, 200); assert.equal(puts[0].body.timestamp, at);
    assert.ok(puts[0].body.messages.length >= 23 && puts[0].body.messages.every((m) => m.type === 'story'), 'every item is tagged story');
    const addressed = new Set(puts[0].body.messages.map((m) => m.destinationAci));
    assert.equal(addressed.has(bob), true); for (const aci of extras) assert.equal(addressed.has(aci), true);
    for (const aci of [alice, cara, pendingMember]) assert.equal(addressed.has(aci), false, `${aci} is not a member to reach`);
    // (b) Bob's real libsignal device decrypts the batch: the story document, groupId LAST, byte for byte.
    const { handoffs, texts } = await t.f.groupReads(t.f.device(bob));
    assert.equal(texts.length, 1);
    assert.equal(texts[0], expectedDoc(at), 'the producer\'s field order, groupId last');
    assert.deepEqual(Object.keys(JSON.parse(texts[0])), ['v', 'kind', 'timestamp', 'text', 'groupId']);
    assert.deepEqual(decodePeerDocument(pad(Buffer.from(texts[0], 'utf8'))), { kind: 'story', timestamp: at,
      text: { body: movingDay.text, background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null, groupId });
    // (c) no 1:1 story envelope anywhere; the 1:1 PUTs that exist are sender-key hand-offs, one per member device.
    const members = [bob, ...extras];
    assert.equal(t.oneToOneStoryItems([...members, alice, cara, pendingMember, t.f.h.ctx.aci]).length, 0, 'zero 1:1 story items');
    assert.equal(handoffs.length, 1, 'Bob received one hand-off');
    for (const aci of members) assert.equal(t.f.puts(aci).length, 1, `${aci}: exactly one 1:1 PUT (the hand-off)`);
    for (const aci of [alice, cara, pendingMember]) assert.deepEqual(t.f.puts(aci), [], `${aci}: nothing sent 1:1`);
    const first = await t.f.reads(t.f.device(extras[0]));
    assert.deepEqual(first.map((d) => JSON.parse(d.text).kind), ['senderKeyDistribution'], 'the 1:1 document is a hand-off, never a story');
    for (const r of t.f.h.requests) assert.equal(String(r.body ?? '').includes('Moving day'), false, 'end-to-end encrypted');
    // A second post makes no further hand-off (the members hold the key) and goes as ONE more group send.
    t.f.h.clock.now += 1000;
    assert.equal((await t.postTo(rows[0].ref, { ...movingDay, text: 'Second story' })).state, 'posted');
    assert.equal(t.groupPuts().length, 2);
    for (const aci of members) assert.equal(t.f.puts(aci).length, 1, `${aci}: no second hand-off`);
    assert.equal(t.oneToOneStoryItems(members).length, 0);
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC1: a relay refusal fails with the note and keeps no pending 1:1 story', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows(), at = t.f.h.clock.now;
    t.refuseGroup.status = 503;
    assert.deepEqual(await t.postTo(row.ref), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.deepEqual(t.groupPuts().map((p) => p.status), [503]);
    assert.equal(t.oneToOneStoryItems([bob, ...extraMemberAcis(2), alice]).length, 0, 'a failed group post never falls back to 1:1 stories');
    assert.deepEqual(t.f.h.mailbox.counts(), { pending: 0, parked: 0 }, 'nothing retained in the outbox');
    // (iv) the identical retry reuses the timestamp; the same content to My story is a NEW post with a new timestamp.
    t.f.h.clock.now += 5000; t.refuseGroup.status = null;
    assert.equal((await t.postTo(row.ref)).state, 'posted');
    assert.deepEqual(t.groupPuts().map((p) => [p.status, p.body.timestamp]), [[503, at], [200, at]]);
    assert.equal((await t.f.groupReads(t.f.device(bob))).texts[0], expectedDoc(at));
    t.refuseGroup.status = 503;
    assert.equal((await t.postTo(row.ref, { ...movingDay, text: 'Third story' })).state, 'failed');
    const failedAt = t.groupPuts().at(-1).body.timestamp;
    t.refuseGroup.status = null;
    assert.equal((await t.postTo('my-story', { ...movingDay, text: 'Third story' })).state, 'posted');
    const mine = t.f.puts(alice).filter((p) => p.body.messages.some((m) => m.type === 'story')).at(-1);
    assert.notEqual(mine.body.timestamp, failedAt, 'the same content to another audience is a new post');
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC1: the send deadline fails the group post', async () => {
  const sealed = { messages: [{ destinationAci: bob, destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }] };
  const calls = { sealGroup: 0, seal: 0, send: [] }, timers = [];
  let armed;
  const deadline = new Promise((resolve) => { armed = resolve; });
  const lane = { seal: async () => { calls.seal++; return null; }, correct: async () => false, correctGroup: async () => false,
    sealGroup: async () => { calls.sealGroup++; return sealed; },
    send: (input) => { calls.send.push(input); return new Promise(() => {}); } };
  const poster = createStoryPoster({ store: () => ({}), ownAci: () => alice, now: () => 1_000, lane: () => lane, members: () => [], lists: () => null,
    groups: () => ({ groups: () => ({ rows: [], revision: 0, current: () => true }), resolve: (ref) => (ref === `group-${'a'.repeat(32)}` ? { groupId } : null) }),
    timer: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); if (ms === storySendDeadlineMs) armed(); return () => { timer.cancelled = true; }; } });
  const outcome = poster.post({ ...movingDay, audience: `group-${'a'.repeat(32)}` });
  // The poster arms the deadline for its one send: the named signal, not a sleep (a poster that answers at once, as a base that does
  // not know the group audience does, settles first and fails here instead of hanging).
  assert.equal(await Promise.race([deadline.then(() => 'armed'), outcome.then((state) => `settled: ${state}`)]), 'armed');
  const still = await Promise.race([outcome, new Promise((resolve) => setImmediate(() => resolve('pending')))]);
  assert.equal(still, 'pending', '-1 ms: the timer has not fired, the post is still waiting');
  const timer = timers.find((x) => x.ms === storySendDeadlineMs && !x.cancelled);
  assert.ok(timer); timer.fn();
  assert.equal(await outcome, 'failed', 'the injected timer expiring fails the group post');
  assert.equal(calls.send.length, 1, 'ONE group send, never a per-aci loop'); assert.equal(calls.seal, 0, 'no 1:1 seal');
  assert.deepEqual([calls.send[0].group, calls.send[0].destinationAci, calls.send[0].id.startsWith('story-')], [true, groupId, true]);
});

test('MSGR-23.10 AC1: a 409 corrects the group devices and re-sends once', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows(), at = t.f.h.clock.now, b1 = t.f.device(bob);
    const b2 = peerDevice({ aci: bob, deviceId: 2, identity: b1.identity });
    t.f.accounts.set(bob, [b1, b2]); // Bob linked a second device the relay knows and this computer does not
    assert.deepEqual(await t.postTo(row.ref), { schemaVersion: 1, state: 'posted', note: '' });
    assert.deepEqual(t.groupPuts().map((p) => p.status), [409, 200], 'one correction, one re-send');
    assert.deepEqual(t.groupPuts()[1].body.messages.filter((m) => m.destinationAci === bob).map((m) => m.destinationDeviceId).sort(), [1, 2]);
    assert.ok(t.groupPuts()[1].body.messages.every((m) => m.type === 'story'));
    assert.equal((await t.f.groupReads(b2)).texts[0], expectedDoc(at), 'the new device reads the story');
    assert.equal(t.oneToOneStoryItems([bob, ...extraMemberAcis(2)]).length, 0);
    // A relay that never stops saying 409 costs at most maxStoryCorrections + 1 sends, then fails.
    const route = t.f.h.hooks.route;
    t.f.h.hooks.route = (method, path, body) => (method === 'PUT' && path === `/v1/groups/${groupId}/messages`
      ? { status: 409, body: new Uint8Array(Buffer.from(JSON.stringify({ error: { code: 'MISMATCHED_DEVICES', message: 'x', requestId: 'r' }, missingDevices: [{ aci: bob, deviceId: 2 }], extraDevices: [] }))) }
      : route(method, path, body));
    const before = t.groupPuts().length;
    assert.equal((await t.postTo(row.ref, { ...movingDay, text: 'Never settles' })).state, 'failed');
    assert.equal(t.groupPuts().length - before, maxStoryCorrections + 1);
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC1: a stale, unknown, left or blocked group is refused with no request', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows(), sent = () => t.f.h.requests.length;
    let before = sent();
    assert.equal((await t.postTo(unknownRef)).state, 'refused'); assert.equal(sent(), before, 'an unknown ref reaches no one');
    t.relaunchServices(); // a new per-launch key: the earlier ref no longer resolves
    assert.equal((await t.postTo(row.ref)).state, 'refused'); assert.equal(sent(), before, 'a ref of an earlier launch reaches no one');
    const [fresh] = await t.groupRows();
    assert.notEqual(fresh.ref, row.ref);
    await t.resync((s) => { for (const g of s.groups) if (g.groupId === groupId) g.members = g.members.filter((m) => m.aci !== t.f.h.ctx.aci); });
    before = sent();
    assert.equal((await t.postTo(fresh.ref)).state, 'refused', 'a group this account left is not offered'); assert.equal(sent(), before);
    await t.resync((s) => { for (const c of s.conversations) if (c.groupId === groupId) c.blocked = true; });
    before = sent();
    assert.equal((await t.postTo(fresh.ref)).state, 'refused', 'a blocked group conversation is not offered'); assert.equal(sent(), before);
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC1: a photo / video story to a group is refused before any upload', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows(), before = t.f.h.requests.length, ref = 'a'.repeat(32);
    await assert.rejects(t.call('stories.postMedia', { ref, audience: row.ref }), /capability refused/, 'the dispatcher\'s validator never widened');
    assert.equal(await t.poster.postMedia({ ref, audience: row.ref }), 'refused', 'and the poster refuses a group audience itself');
    assert.equal(t.f.h.requests.length, before, 'no request, no upload');
  } finally { await t.f.cleanup(); }
});
