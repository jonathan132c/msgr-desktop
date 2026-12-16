// MSGR-6.20-DESKTOP AC1 / AC2 (receive), through the production path: the phone (a real libsignal own device) seals the retained
// msgr-ios MSGR-6.19-IOS vector to this computer as an own-aci `sync` envelope; sync.ts authorizes and decrypts it, account-sync.ts
// decodes and gates it, the production reducer registry writes the real search.ts / chats.ts stores (fixtures/account-sync/
// group-sent-harness.mjs over fixtures/messages/harness.mjs). Fakes only at the relay and clock edges; every wait is a production
// settled() signal. Pre-fix red run: fixtures/account-sync/retained/msgr-6-20-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { events } from './fixtures/account-sync/phone.mjs';
import { iosGroupId, iosGroupVector, groupSentFixture, READING, writtenBytes } from './fixtures/account-sync/group-sent-harness.mjs';

const TEXT = 'see you at 7', T = 1800000780000;
const vectorDoc = JSON.parse(iosGroupVector.json);
/** The vector re-stamped (a different message of the same group) so it is a new copy, not a replay. */
const copy = (ts, over = {}) => ({ ...vectorDoc, timestamp: ts, content: { ...vectorDoc.content, timestamp: ts }, ...over });
const rows = async (f, title) => (await f.transcript(title)).map((r) => [r.text, r.outgoing, r.state]);
const keys = (f) => Object.keys(f.h.store().get('profile', 'account-state')?.versions ?? {}).sort();

test('MSGR-6.20 AC1: the pinned iOS vector from the own aci lands as ONE outgoing sent row in that group chat', async () => {
  const f = await groupSentFixture();
  try {
    assert.equal(iosGroupVector.sha256Actual, iosGroupVector.sha256, 'the vector under test is the retained producer line');
    await f.h.phoneSends([iosGroupVector.json]);
    await f.settled('group copy applied');
    assert.deepEqual(await rows(f, READING), [[TEXT, true, 'sent']]);
    const status = await f.call('chats.status');
    let unread = null;
    for (let index = 0; index < status.rows; index++) { const row = await f.call('chats.list', { index }); if (row.title === READING) unread = row.unreadCount; }
    assert.equal(unread, 0, 'never unread');
    const own = f.h.ctx.aci, versions = f.h.store().get('profile', 'account-state').versions;
    assert.deepEqual(versions[`groupsent:${own}:${T}`], [T, iosGroupId], 'ONE key per copy, valued [timestamp, groupId]');
    assert.deepEqual(keys(f).filter((k) => k.startsWith('sent:')), [], 'never a 1:1 `sent:` key, which receipts and delete candidates read');
    assert.equal(f.h.account.stats().extensions.groupSentSync, 1);
    assert.equal(f.h.account.refusals()['unknown-group'], 0);
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 AC1: a redelivered guid, the same copy under a new guid, a relaunch and this computer\'s own send give one row', async () => {
  const f = await groupSentFixture();
  let g = f;
  try {
    const [frame] = await f.h.phoneFrames([iosGroupVector.json]), opens = f.h.opens.length;
    await f.h.deliver([frame, frame]);
    assert.equal(f.h.opens.length, opens + 1, 'a redelivered guid is never decrypted twice');
    assert.deepEqual(await rows(f, READING), [[TEXT, true, 'sent']]);
    // The same document under a NEW guid is decrypted, and the reducer finds its groupsent key: no write at all.
    const puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged;
    await f.h.phoneSends([iosGroupVector.json]);
    assert.equal(f.h.opens.length, opens + 2);
    assert.deepEqual([f.h.accountPuts(), f.h.account.stats().unchanged], [puts, unchanged + 1]);
    assert.deepEqual(await rows(f, READING), [[TEXT, true, 'sent']]);
    // A relaunch replays nothing.
    g = await f.relaunch();
    assert.deepEqual(await rows(g, READING), [[TEXT, true, 'sent']]);
    assert.equal(g.h.account.stats().extensions.groupSentSync, 0, 'nothing applied again');
  } finally { await g.cleanup(); }
});

test('MSGR-6.20 AC1: this computer\'s own group send, then the same copy from another own device, is one row', async () => {
  const f = await groupSentFixture();
  try {
    const sent = await f.call('messages.send', { ref: await f.ref('Book club'), text: 'quartz-lantern-to-group', quoteRef: '' });
    await f.settled('own group send');
    assert.equal(sent.state, 'queued');
    const [own] = await f.h.phoneReads(), puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged;
    await f.h.phoneSends([own]);
    assert.deepEqual([f.h.accountPuts(), f.h.account.stats().unchanged], [puts, unchanged + 1], 'the own send already holds the key');
    assert.deepEqual((await rows(f, 'Book club')).map((r) => r[0]), ['quartz-lantern-to-group']);
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 AC2: a group sentSync from another aci (or this device) is refused undecrypted, writing nothing', async () => {
  const f = await groupSentFixture();
  try {
    const before = { written: writtenBytes(f), opens: f.h.opens.length, foreign: f.h.sync.refusals()['foreign-sender'] };
    await f.h.deliver(await f.h.frames([iosGroupVector.json], { sourceAci: randomUUID() }));
    assert.equal(f.h.opens.length, before.opens, 'never decrypted');
    assert.equal(f.h.sync.refusals()['foreign-sender'], before.foreign + 1);
    await f.h.deliver(await f.h.frames([iosGroupVector.json], { sourceDeviceId: f.h.ctx.deviceId }));
    assert.equal(f.h.sync.refusals()['foreign-sender'], before.foreign + 2, 'from this device itself: refused too');
    assert.equal(writtenBytes(f), before.written, 'account state, history, activity and linked state are untouched');
    assert.deepEqual(await rows(f, READING), []);
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 AC2: the same copy naming an unknown or disbanded group writes nothing while the held group\'s lands', async () => {
  const f = await groupSentFixture();
  try {
    const titles = async () => { const s = await f.call('chats.status'), out = []; for (let i = 0; i < s.rows; i++) out.push((await f.call('chats.list', { index: i })).title); return out.sort(); };
    const listed = await titles(), before = writtenBytes(f);
    // A group this computer never synced: decrypted (the groupId lives only inside the ciphertext), refused before any write.
    const opens = f.h.opens.length;
    await f.h.phoneSends([copy(T + 1, { groupId: randomUUID(), content: { ...vectorDoc.content, timestamp: T + 1 } })]);
    assert.equal(f.h.opens.length, opens + 1);
    assert.equal(f.h.account.refusals()['unknown-group'], 1);
    assert.equal(writtenBytes(f), before, 'no account-state, history, activity or linked-state write');
    assert.deepEqual(await titles(), listed, 'no placeholder group or conversation');
    // The held group's own copy lands (the paired positive: the gate is the group, not the harness).
    await f.h.phoneSends([iosGroupVector.json]);
    assert.deepEqual(await rows(f, READING), [[TEXT, true, 'sent']]);
    // A group this computer wiped (the production wipe): its tombstone refuses the next copy and nothing comes back.
    assert.equal(await f.groupWipe.wipe(iosGroupId), 'wiped');
    await f.settled('group wiped');
    const wiped = { titles: await titles(), written: writtenBytes(f) };
    assert.equal(wiped.titles.includes(READING), false);
    await f.h.phoneSends([copy(T + 2)]);
    assert.equal(f.h.account.refusals()['unknown-group'], 2);
    assert.deepEqual([await titles(), writtenBytes(f)], [wiped.titles, wiped.written], 'a wiped group is not resurrected: no conversation, activity or history');
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 R3: the phone\'s deleteSync for a group copy purges that row, and no later copy brings it back', async () => {
  const f = await groupSentFixture();
  try {
    await f.h.phoneSends([iosGroupVector.json]);
    assert.deepEqual(await rows(f, READING), [[TEXT, true, 'sent']]);
    await f.h.phoneSends([events.deleteSync(T + 5, f.h.ctx.aci, T)]);
    assert.deepEqual(await rows(f, READING), [], 'purged from the group chat');
    await f.h.phoneSends([iosGroupVector.json]);
    assert.deepEqual(await rows(f, READING), [], 'the delete: key refuses a later copy of the same message');
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 R2: a non-UUID groupId beside a valid destinationAci is refused whole and files no 1:1 row', async () => {
  const f = await groupSentFixture();
  try {
    const before = writtenBytes(f);
    await f.h.phoneSends([{ ...vectorDoc, groupId: 'g', destinationAci: '11111111-1111-4111-8111-111111111111' }]);
    assert.equal(f.h.account.refusals().malformed, 1);
    assert.equal(writtenBytes(f), before);
    assert.deepEqual(await rows(f, 'Alice Liddell'), []);
  } finally { await f.cleanup(); }
});
