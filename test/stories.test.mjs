// MSGR-23.4-DESKTOP (tests named MSGR-23.4): receiving stories through the PRODUCTION path. fixtures/messages/harness.mjs
// composes main.ts's message path over a real encrypted store linked by the production link flow (the retained MSGR-7.4-IOS
// snapshot applied: Alice an accepted direct chat, Cara a blocked request, Bob an active member of "Book club"); the other
// accounts are real-libsignal devices (fixtures/messages/peers.mjs) whose envelopes are tagged `story` as MSGR-23.2-ANDROID
// tags them; stories.ts / stories-boundary.ts are composed as main.ts composes them, the dispatcher is the production one.
// FAKES: the network edge, the clock and the story timer port (fired only by advance() once due). Every wait is on a
// production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readMessagesProgress } from '../dist/main/messages.js';
import { createStories, storiesNamespace, storiesPrefix, storyRecordId, storyMediaRef, storyLifetimeMs } from '../dist/main/stories.js';
import { attachmentNamespace, attachmentRecordId } from '../dist/main/attachments.js';
import { thumbNamespace, thumbRecordId } from '../dist/main/attachment-thumbs.js';
import { readAccountState } from '../dist/main/account-sync-reducers.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { alice, bob, cara, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, peerDevice } from './fixtures/messages/peers.mjs';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { storyState } from './fixtures/stories/state.mjs';

const hour = 3_600_000;
const dora = '55555555-5555-4555-8555-555555555555';
/** A text story as the producer writes it (docs/content-schema.md `story`), plain data. */
const textStory = (timestamp, extra = {}) => ({ v: 1, kind: 'story', timestamp, text: { body: 'quartz-story-canary', background: '#3E6B14', font: 'display' }, ...extra });
const guidOf = (frame) => JSON.parse(frame).guid;
const assertPrivate = async (f) => {
  const canaries = ['quartz-story-canary', 'quartz-caption-canary', 'https://example.org/quartz-link-canary'];
  assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, canaries), []);
  for (const bytes of [...f.h.acks, ...f.h.requests.map((r) => r.body ?? '')]) {
    for (const canary of canaries) assert.equal(String(bytes).includes(canary), false, 'no story plaintext leaves on delivery/diagnostic paths');
  }
};

/**
 * `bob`: Bob pairs from this computer's published prekeys too. Only ONE peer may install from them (the fixture hands each
 * the same first one-time prekey), so then Alice's session is started by THIS computer (a text to her she reads), and her
 * stories arrive as SignalMessages: the story tag over the other libsignal byte form.
 */
async function fixture({ bob: withBob = false } = {}) {
  const f = await messagesFixture();
  const a = f.device(alice, 1), b = f.device(bob, 1);
  if (withBob) {
    await f.pairWith(b);
    await f.call('messages.send', { ref: await f.ref('Alice Liddell'), text: 'hello Alice', quoteRef: '' });
    await f.settled('sent to Alice'); await f.reads(a);
  } else await f.pairWith(a);
  /** Sends `doc` from `device` tagged `type` (default story); the frame's guid. */
  const post = async (device, doc, type = 'story') => { const frame = await f.frame(device, doc, { type }); await f.deliver([frame]); return guidOf(frame); };
  const stored = () => f.stories.stored();
  const acked = (guid) => f.h.acks.some((text) => JSON.parse(text).ack === guid);
  return { f, a, b, post, stored, acked };
}

test('MSGR-23.4 AC3 positive control: a story from an accepted, unblocked direct chat is stored with its expiry', async () => {
  const { f, a, post, stored, acked } = await fixture();
  try {
    const now = f.h.clock.now, guid = await post(a, textStory(now - 2 * hour, { caption: 'See you', link: { url: 'https://example.org/rally' } }));
    assert.equal(acked(guid), true, 'persisted, then acknowledged');
    const list = stored();
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], { authorAci: alice, timestamp: now - 2 * hour, groupId: null, text: { body: 'quartz-story-canary', background: '#3E6B14', font: 'display' },
      attachment: null, caption: 'See you', link: 'https://example.org/rally', receivedAt: now, expiresAt: now - 2 * hour + storyLifetimeMs, viewed: false });
    const persisted = f.h.store().get(storiesNamespace, storyRecordId(alice, now - 2 * hour));
    assert.deepEqual(persisted, { format: 'msgr-story/1', ...list[0] }, 'one sealed record keyed by author and timestamp');
    // Never a message row: the chat's transcript holds nothing from it.
    assert.equal((await f.transcript('Alice Liddell')).some((row) => row.text.includes('quartz-story-canary')), false);
    // A story dated after its arrival expires from its arrival: min(timestamp, receivedAt) + 24 h.
    await post(a, textStory(now + hour));
    assert.equal(stored().find((e) => e.timestamp === now + hour).expiresAt, now + storyLifetimeMs);
    assert.deepEqual(f.h.store().get(storiesNamespace, storyRecordId(alice, now - 2 * hour)), persisted, 'receiving another story never rewrites this record');
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC3: a story from a BLOCKED aci is acknowledged and nothing is stored', async () => {
  const { f, post, stored, acked } = await fixture();
  try {
    // Alice's accepted conversation is unblocked in the snapshot; the authoritative account-state Block must still decide.
    const state = readAccountState(f.h.store());
    await f.h.store().put('profile', 'account-state', { ...state, versions: { ...state.versions, [`block:${alice}`]: [f.h.clock.now, '1'] } });
    const before = f.messages.refusals().blocked;
    const c = f.device(alice, 1), frame = await f.frame(c, textStory(f.h.clock.now), { type: 'story' }), guid = guidOf(frame);
    await f.deliver([frame]);
    assert.equal(acked(guid), true);
    assert.deepEqual(stored(), []);
    assert.deepEqual(f.h.store().ids(storiesNamespace).filter((id) => id.startsWith(storiesPrefix)), [], 'no stories record was ever written');
    assert.equal(f.messages.refusals().blocked, before + 1, 'refused before decryption as blocked');
    assert.equal(readMessagesProgress(f.h.store()).cursor, guid);
    assert.equal(readMessagesProgress(f.h.store()).processed.includes(guid), true);
    await f.deliver([frame]);
    assert.equal(f.messages.refusals().blocked, before + 1, 'a repeated guid is not processed twice');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, ['quartz-story-canary']), [], 'no story bytes in plaintext on disk');
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC3: a story from a PENDING request is acknowledged and nothing is stored', async () => {
  const { f, post, stored, acked } = await fixture();
  try {
    // A newer phone snapshot (the production initial-sync path) adds Dora's unblocked, pending direct request.
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    state.conversations.push({ id: 'conv-dora', kind: 'direct', recipientAci: dora, title: 'Dora Quinn', timerSeconds: 0, pinned: false, blocked: false, requestState: 'pending' });
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
    const d = peerDevice({ aci: dora }); f.accounts.set(dora, [d]); await f.pairWith(d);
    const frame = await f.frame(d, textStory(f.h.clock.now, { caption: 'quartz-caption-canary', link: { url: 'https://example.org/quartz-link-canary' } }), { type: 'story' });
    await f.deliver([frame]);
    const guid = guidOf(frame), before = f.messages.refusals()['unknown-sender'];
    assert.equal(acked(guid), true);
    assert.equal(readMessagesProgress(f.h.store()).processed.includes(guid), true, 'decrypted and handled once: a replay does not re-process it');
    assert.deepEqual(stored(), []);
    const progress = readMessagesProgress(f.h.store());
    assert.equal(progress.cursor, guid);
    await f.deliver([frame]);
    assert.deepEqual(readMessagesProgress(f.h.store()), progress, 'replaying the same guid does not process it again');
    assert.equal(f.messages.refusals()['unknown-sender'], before);
    await assertPrivate(f);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC3: a contact becomes eligible through New message; a later pending direct supersedes that local start', async () => {
  const f = await messagesFixture();
  try {
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    state.contacts.push({ aci: dora, numberHashes: [], username: 'dora.42' });
    const apply = async (timestamp) => f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp })));
    await apply(vector.timestamp + 2);
    const d = peerDevice({ aci: dora }); f.accounts.set(dora, [d]); await f.pairWith(d);
    const post = async (timestamp) => {
      const frame = await f.frame(d, textStory(timestamp), { type: 'story' });
      await f.deliver([frame]);
      const guid = guidOf(frame);
      assert.equal(f.h.acks.some((text) => JSON.parse(text).ack === guid), true);
      assert.equal(readMessagesProgress(f.h.store()).processed.includes(guid), true);
    };
    const now = f.h.clock.now;
    await post(now);
    assert.deepEqual(f.stories.stored(), [], 'a synced contact alone is not an accepted conversation');
    const contact = f.h.chats.contacts().find((c) => c.name === 'dora.42');
    assert.ok(contact);
    assert.equal((await f.call('chats.start', { ref: contact.ref })).started, true);
    await post(now - 1);
    assert.deepEqual(f.stories.stored().map((s) => [s.authorAci, s.timestamp]), [[dora, now - 1]], 'the existing accepted local chat qualifies');
    assert.equal((await f.call('stories.status')).rows, 1);
    assert.equal((await f.call('stories.list', { index: 0 })).name, 'dora.42');
    // The chat service gives a synced direct conversation precedence over a prior local start. A pending one cannot be bypassed.
    state.conversations.push({ id: 'conv-dora', kind: 'direct', recipientAci: dora, title: 'Dora Quinn', timerSeconds: 0,
      pinned: false, blocked: false, requestState: 'pending' });
    await apply(vector.timestamp + 3);
    const before = f.messages.refusals()['unknown-sender'];
    await post(now - 2);
    assert.equal(f.stories.stored().length, 1);
    assert.equal(f.messages.refusals()['unknown-sender'], before + 1, 'a local start never overrides a pending synced conversation');
    await assertPrivate(f);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC3: a story naming a group the sender is not in is acknowledged and nothing is stored; an active member\'s is', async () => {
  const { f, a, b, post, stored, acked } = await fixture({ bob: true });
  try {
    // Alice is an accepted direct chat but NOT a member of Book club.
    const guid = await post(a, textStory(f.h.clock.now, { groupId }));
    assert.equal(acked(guid), true);
    assert.deepEqual(stored(), []);
    assert.equal(readMessagesProgress(f.h.store()).processed.includes(guid), true);
    await assertPrivate(f);
    // Positive control: Bob, an active member (no direct chat), posts to the same group.
    await post(b, textStory(f.h.clock.now, { groupId }));
    assert.deepEqual(stored().map((e) => [e.authorAci, e.groupId]), [[bob, groupId]], JSON.stringify(f.messages.refusals()));
    // ...but Bob's story with no group needs an accepted direct chat he does not have.
    await post(b, textStory(f.h.clock.now - 1));
    assert.equal(stored().length, 1);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC3: a rejected group story stays handled across restart even after its sender becomes a member', async () => {
  const { f, a, acked } = await fixture();
  let relaunched = null;
  try {
    const now = f.h.clock.now;
    const frame = await f.frame(a, textStory(now, { groupId }), { type: 'story' }), guid = guidOf(frame);
    await f.deliver([frame]);
    assert.equal(acked(guid), true);
    assert.deepEqual(f.stories.stored(), []);
    const progress = readMessagesProgress(f.h.store());
    assert.equal(progress.cursor, guid, 'the refused story advances the durable replay cursor');
    assert.equal(progress.processed.includes(guid), true);
    assert.equal(f.decrypts.length, 1, 'the group policy refused the decrypted document');

    // A later phone snapshot admits the author to the group. It must not revive the refused inbox envelope on launch.
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
    state.groups.find((g) => g.groupId === groupId).members.push({ aci: alice, role: 'member' });
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
    relaunched = await f.relaunch();
    assert.equal(relaunched.h.mailbox.history().received.some((e) => e.guid === guid), true, 'the original ciphertext remains a replay source');
    assert.deepEqual(readMessagesProgress(relaunched.h.store()), progress, 'the handled progress survives reopening the encrypted store');
    assert.deepEqual(relaunched.decrypts, [], 'startup never decrypts the refused story again');
    assert.deepEqual(relaunched.stories.stored(), []);

    // Positive control: membership really applied, so a NEW story from the same sender is eligible after restart.
    await relaunched.deliver([await relaunched.frame(a, textStory(now - 1, { groupId }), { type: 'story' })]);
    assert.deepEqual(relaunched.stories.stored().map((e) => [e.authorAci, e.timestamp, e.groupId]), [[alice, now - 1, groupId]]);
    await assertPrivate(relaunched);
  } finally { await (relaunched ?? f).cleanup(); }
});

test('MSGR-23.4 AC3: a duplicate (authorAci, timestamp) under a new guid is acknowledged and not stored twice', async () => {
  const { f, a, post, stored } = await fixture();
  try {
    const ts = f.h.clock.now - hour;
    await post(a, textStory(ts));
    const revision = f.stories.revision();
    const guid = await post(a, textStory(ts, { caption: 'changed' }));
    assert.equal(readMessagesProgress(f.h.store()).processed.includes(guid), true);
    assert.equal(stored().length, 1); assert.equal(stored()[0].caption, null);
    assert.equal(f.stories.revision(), revision, 'nothing changed, no change event');
  } finally { await f.cleanup(); }
});

test('MSGR-23.4: a sender-key story is bound to its envelope group, never stored as a direct or another group story', async () => {
  const { f, b, post, stored, acked } = await fixture({ bob: true });
  try {
    // The actual group receive path: an authorized 1:1 hand-off, then a SenderKeyMessage under a story envelope tag.
    await post(b, await b.distribution(groupId), 'prekey');
    const now = f.h.clock.now;
    const deliver = async (doc) => {
      const frame = messageFrame({ type: 'story', sourceAci: bob, sourceDeviceId: b.deviceId, timestamp: now, groupId,
        content: await b.groupSeal(groupId, doc) });
      await f.deliver([frame]);
      assert.equal(acked(guidOf(frame)), true);
      assert.equal(readMessagesProgress(f.h.store()).processed.includes(guidOf(frame)), true);
    };
    await deliver(textStory(now - hour, { groupId }));
    assert.deepEqual(stored().map((e) => [e.authorAci, e.groupId, e.timestamp]), [[bob, groupId, now - hour]]);
    const revision = f.stories.revision(), refused = f.messages.refusals().unsupported;
    await deliver(textStory(now - 2 * hour));
    await deliver(textStory(now - 3 * hour, { groupId: dora }));
    assert.equal(stored().length, 1, 'a group envelope cannot smuggle a direct story or one for another group');
    assert.equal(f.stories.revision(), revision);
    assert.equal(f.messages.refusals().unsupported, refused + 2);
    assert.deepEqual(await f.transcript('Book club'), []);
    await assertPrivate(f);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC4: a group photo story persists only its sealed pointer, with no attachment download or transcript row', async () => {
  const { f, b, post, stored, acked } = await fixture({ bob: true });
  try {
    const schema = await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8');
    const vector = JSON.parse(schema.match(/```json vector=story-photo-group[^\n]*\n([^\n]*)\n/)[1]);
    const doc = { ...vector, timestamp: f.h.clock.now, groupId };
    const before = f.h.requests.length;
    assert.equal(acked(await post(b, doc)), true);
    assert.equal(stored().length, 1);
    assert.equal(stored()[0].text, null); assert.deepEqual(stored()[0].attachment, doc.attachment);
    assert.equal(stored()[0].caption, 'Tonight'); assert.equal(stored()[0].groupId, groupId);
    assert.deepEqual(await f.transcript('Book club'), [], 'a story never becomes a chat message');
    assert.equal(f.h.requests.slice(before).some((r) => r.path.includes('/attachments/')), false);
    await assertPrivate(f);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC4: a story carrying both text and attachment (the vector) is acknowledged and nothing is stored', async () => {
  const { f, a, post, stored, acked } = await fixture();
  try {
    const schema = await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8');
    const both = schema.match(/```json vector=story-text-and-attachment[^\n]*\n([^\n]*)\n/)[1], http = schema.match(/```json vector=story-http-link[^\n]*\n([^\n]*)\n/)[1];
    const before = f.messages.refusals().malformed;
    assert.equal(acked(await post(a, both)), true); assert.equal(acked(await post(a, http)), true);
    assert.deepEqual(stored(), []);
    assert.equal(f.messages.refusals().malformed, before + 2, 'each refused whole');
    // Positive control: the story-text vector from the same sender, re-dated to this clock (the vector's own date may lie
    // more than 24 h in this harness's past, which would correctly store nothing), is stored.
    const text = JSON.parse(schema.match(/```json vector=story-text bytes[^\n]*\n([^\n]*)\n/)[1]);
    await post(a, { ...text, timestamp: f.h.clock.now - hour });
    assert.deepEqual(stored().map((e) => [e.text.body, e.caption, e.link]), [['Rally at noon', 'See you there', 'https://example.org/rally']]);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4: prekey and ciphertext stories are read by bytes; a story tag carries only a story', async () => {
  const { f, a, post, stored } = await fixture();
  try {
    const before = f.messages.refusals().unsupported;
    const forms = [];
    for (const timestamp of [f.h.clock.now, f.h.clock.now + 1]) {
      const frame = await f.frame(a, textStory(timestamp), { form: (type) => forms.push(type) });
      await f.deliver([frame]);
      assert.equal(readMessagesProgress(f.h.store()).processed.includes(guidOf(frame)), true);
      if (forms.length === 1) {
        await f.call('messages.send', { ref: await f.ref('Alice Liddell'), text: 'session response', quoteRef: '' });
        await f.settled('session response sent'); await f.reads(a);
      }
    }
    assert.deepEqual(forms, ['prekey', 'ciphertext']);
    assert.equal(stored().length, 2);
    await post(a, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: 'quartz-story-as-text' }, 'story');
    assert.equal(f.messages.refusals().unsupported, before + 1);
    assert.equal(stored().length, 2);
    assert.equal((await f.transcript('Alice Liddell')).some((row) => row.text === 'quartz-story-as-text'), false, 'a text under the story tag never lands as a message');
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC2: the controlled clock past 24 h after one story deletes it through the armed timer, with ONE change event', async () => {
  const { f, a, post, stored } = await fixture();
  try {
    const now = f.h.clock.now;
    for (const age of [2, 5, 8]) await post(a, textStory(now - age * hour));
    const expiredId = storyRecordId(alice, now - 8 * hour), media = storyMediaRef(alice, now - 8 * hour);
    await f.h.store().put(attachmentNamespace, attachmentRecordId(media), { plaintext: 'story-plaintext-canary' });
    await f.h.store().put(thumbNamespace, thumbRecordId(media), { pixels: 'story-thumbnail-canary' });
    assert.equal(f.storyTimers().length, 1, 'ONE timer, for the soonest expiresAt');
    const status = () => f.call('stories.status');
    const r0 = (await status()).revision;
    // One millisecond short: nothing goes.
    f.advance(16 * hour - 1); await f.settled('before expiry');
    assert.equal(stored().length, 3); assert.equal((await status()).revision, r0);
    // Exactly at the oldest story's expiresAt (now - 8 h + 24 h) the armed timer fires: that story is deleted, the others kept.
    f.advance(1); await f.settled('expired');
    assert.deepEqual(stored().map((e) => e.timestamp).sort(), [now - 5 * hour, now - 2 * hour].sort());
    assert.equal(f.h.store().get(storiesNamespace, expiredId), null, 'the expired record itself is deleted');
    assert.equal(f.h.store().get(attachmentNamespace, attachmentRecordId(media)), null);
    assert.equal(f.h.store().get(thumbNamespace, thumbRecordId(media)), null);
    assert.equal((await status()).revision, r0 + 1, 'the renderer\'s change signal moved by exactly one');
    assert.equal(f.storyTimers().length, 1, 're-armed for the next expiresAt');
    assert.equal(f.storyTimers()[0].at, now - 5 * hour + storyLifetimeMs);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC2: an explicit stop() deletes nothing and moves no revision; start() at launch sweeps what expired meanwhile', async () => {
  const { f, a, post, stored } = await fixture();
  try {
    const now = f.h.clock.now;
    await post(a, textStory(now - 20 * hour)); await post(a, textStory(now - hour));
    const r0 = f.stories.revision();
    f.stories.stop();
    assert.equal(f.storyTimers().length, 0, 'stop cancels the armed timer');
    assert.equal(stored().length, 2); assert.equal(f.stories.revision(), r0, 'stop is not expiry');
    // Closed for 5 h: the clock passes the older story's expiresAt with no timer to fire.
    f.advance(5 * hour); await f.settled('closed');
    assert.equal(stored().length, 2, 'nothing fires while stopped');
    // Launch: start() sweeps before anything lists, then arms for the survivor.
    await f.stories.start();
    assert.deepEqual(stored().map((e) => e.timestamp), [now - hour]);
    assert.equal(f.stories.revision(), r0 + 1);
    assert.equal(f.storyTimers().at(-1).at, now - hour + storyLifetimeMs);
    // An expired story never renders, swept or not: the list excludes it at read time.
    f.stories.stop(); f.advance(23 * hour);
    assert.deepEqual(f.stories.list(), []);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4 AC5: Stories off deletes every story and stores no new one (acknowledged); on stores again', async () => {
  const { f, a, post, stored, acked } = await fixture();
  let g = null;
  try {
    await post(a, textStory(f.h.clock.now - hour)); await post(a, textStory(f.h.clock.now - 2 * hour));
    assert.equal((await f.call('stories.status')).enabled, true, 'default on');
    assert.deepEqual(await f.call('stories.setEnabled', { on: false }), { schemaVersion: 1, done: true });
    assert.deepEqual(stored(), [], 'the store holds no stories');
    assert.deepEqual(await f.call('stories.status'), { schemaVersion: 1, enabled: false, rows: 0, revision: f.stories.revision() });
    const guid = await post(a, textStory(f.h.clock.now - 3 * hour));
    assert.equal(acked(guid), true); assert.deepEqual(stored(), [], 'a new story envelope is not stored');
    assert.deepEqual(await f.call('stories.setEnabled', { on: true }), { schemaVersion: 1, done: true });
    await post(a, textStory(f.h.clock.now - 4 * hour));
    assert.equal(stored().length, 1);
    // The switch is local: it survives a relaunch over the same store, and an off-schema record reads OFF (fail closed).
    await f.call('stories.setEnabled', { on: false });
    g = await f.relaunch();
    assert.equal(g.stories.enabled(), false);
    await g.h.store().put(storiesNamespace, 'stories-settings', { format: 'msgr-stories-settings/1', enabled: 'yes' });
    assert.equal(g.stories.enabled(), false);
  } finally { await (g ?? f).cleanup(); }
});

test('MSGR-23.4: list rows carry names, meta lines and opaque refs only (no aci, group id or content)', async () => {
  const { f, a, b, post } = await fixture({ bob: true });
  try {
    const now = f.h.clock.now;
    await post(a, textStory(now - 2 * hour)); await post(a, textStory(now - 30 * 60_000)); await post(b, textStory(now - 4 * hour, { groupId }));
    const s = await f.call('stories.status');
    assert.equal(s.rows, 2);
    const rows = [await f.call('stories.list', { index: 0 }), await f.call('stories.list', { index: 1 })];
    assert.deepEqual(rows.map((r) => [r.name, r.meta, r.section, r.group]), [['Alice Liddell', '2 updates · 30 min ago', 'new', false], ['Book club', 'Group story · 4 h ago', 'new', true]]);
    for (const r of rows) assert.match(r.ref, /^[0-9a-f]{32}$/);
    assert.equal((await f.call('stories.list', { index: 2 })).found, false);
    await assert.rejects(f.call('stories.list', { index: 1.5 }), /capability refused/);
    const answers = f.responses.join('\n');
    for (const secret of [alice, bob, groupId, 'quartz-story-canary']) assert.equal(answers.includes(secret), false, secret);
  } finally { await f.cleanup(); }
});

test('MSGR-23.4: nothing in the stories path logs', async () => {
  for (const file of ['src/main/stories.ts', 'src/main/stories-boundary.ts']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /console\.|diagnostic|\.log\(/, file);
  }
});

test('MSGR-23.4 AC2: cold startup sweeps pre-existing expired records before listing; a fresh start re-arms only the next deadline', async () => {
  const now = 1_800_000_000_000, old = storedStory({ authorAci: alice, timestamp: now - storyLifetimeMs }),
    live = storedStory({ authorAci: alice, timestamp: now - hour });
  const s = storyState({ now, seed: [old, live] });
  assert.equal(s.store.get(storiesNamespace, storyRecordId(alice, old.timestamp)).text.body, 'quartz-story-canary');
  await s.stories.start();
  assert.equal(s.store.get(storiesNamespace, storyRecordId(alice, old.timestamp)), null);
  assert.equal(s.stories.stored().length, 1); assert.equal(s.stories.revision(), 1);
  assert.deepEqual(s.armed().map((t) => t.at), [live.expiresAt]);
  s.stories.stop();
  assert.equal(s.stories.revision(), 1);
  await s.stories.start();
  assert.deepEqual(s.armed().map((t) => t.at), [live.expiresAt]);
  assert.equal(s.stories.revision(), 1, 're-arming is not a change event');
  s.stories.stop();
});

test('MSGR-23.4 AC2: a failed thumbnail cleanup retains the story for retry and signals expiry once before deletion', async () => {
  const now = 1_800_000_000_000, e = storedStory({ authorAci: alice, timestamp: now - storyLifetimeMs + 1 });
  const s = storyState({ now, seed: [e] }), media = storyMediaRef(alice, e.timestamp), thumb = thumbRecordId(media);
  await s.store.put(attachmentNamespace, attachmentRecordId(media), { plaintext: 'quartz-private-media' });
  await s.store.put(thumbNamespace, thumb, { pixels: 'quartz-private-thumb' });
  s.failPut((_ns, id) => id === thumb);
  await s.stories.start();
  await s.advance(1);
  assert.equal(s.stories.stored().length, 1, 'cleanup reference survives the failure');
  assert.deepEqual(s.stories.list(), [], 'an expired record is never rendered while cleanup retries');
  assert.equal(s.stories.revision(), 1, 'expiry is a visible change even when the cleanup write fails');
  assert.equal(s.armed().length, 1, 'retry is bounded by one timer');
  await s.advance(1000);
  assert.equal(s.stories.stored().length, 1, 'a repeated cleanup failure is still retryable');
  assert.equal(s.stories.revision(), 1, 'another failure never repeats the expiry signal');
  assert.equal(s.armed().length, 1);
  s.failPut(() => false);
  await s.advance(1000);
  assert.equal(s.store.get(attachmentNamespace, attachmentRecordId(media)), null);
  assert.equal(s.store.get(thumbNamespace, thumb), null);
  assert.equal(s.store.get(storiesNamespace, storyRecordId(alice, e.timestamp)), null);
  assert.equal(s.stories.revision(), 1, 'cleanup retry does not signal the same expiry twice'); assert.deepEqual(s.armed(), []);
  s.stories.stop();
});

test('MSGR-23.4 AC5: off deletes secondary media too; off-schema and unreadable settings fail closed without replacement', async () => {
  const now = 1_800_000_000_000, e = storedStory({ authorAci: alice, timestamp: now });
  const s = storyState({ now, seed: [e] }), media = storyMediaRef(alice, now);
  await s.store.put(attachmentNamespace, attachmentRecordId(media), { plaintext: 'quartz-private-media' });
  await s.store.put(thumbNamespace, thumbRecordId(media), { pixels: 'quartz-private-thumb' });
  assert.equal(await s.stories.setEnabled(false), true);
  assert.equal(s.stories.revision(), 1, 'setting plus deletions are ONE effective change');
  for (const id of [storyRecordId(alice, now), attachmentRecordId(media), thumbRecordId(media)]) assert.equal(s.store.get('inbox', id), null);
  const bad = { format: 'msgr-stories-settings/1', enabled: 'yes' };
  await s.store.put('inbox', 'stories-settings', bad);
  assert.equal(s.stories.enabled(), false);
  assert.equal(await s.stories.setEnabled(true), false);
  assert.deepEqual(s.store.get('inbox', 'stories-settings'), bad);
  s.stories.stop();
});

test('MSGR-23.4: an unreadable Stories preference never enables receiving, listing or replacement of that preference', async () => {
  const s = storyState(), writes = s.writes.length;
  const store = { ...s.store, get: (ns, id) => { if (id === 'stories-settings') throw new Error('controlled read failure'); return s.store.get(ns, id); } };
  const stories = createStories({ store: () => store, now: () => s.clock.now, timer: () => () => {} });
  try {
    assert.equal(stories.enabled(), false); assert.deepEqual(stories.list(), []);
    assert.equal(await stories.accept(alice, { kind: 'story', timestamp: s.clock.now, text: { body: 'private', background: '#3E6B14', font: 'body' },
      attachment: null, caption: null, link: null, groupId: null }, null), 'unsupported');
    await assert.rejects(stories.setEnabled(true), /controlled read failure/);
    assert.equal(s.writes.length, writes);
  } finally { stories.stop(); }
});

test('MSGR-23.4 AC5: a failed Off remains off and On cannot resurrect stories whose cleanup is still failing', async () => {
  const now = 1_800_000_000_000, e = storedStory({ authorAci: alice, timestamp: now }), s = storyState({ now, seed: [e] });
  const thumb = thumbRecordId(storyMediaRef(alice, now));
  await s.store.put(thumbNamespace, thumb, { pixels: 'private-thumb-canary' });
  s.failPut((_ns, id) => id === thumb);
  try {
    await assert.rejects(s.stories.setEnabled(false), /controlled story write failure/);
    assert.equal(s.stories.enabled(), false); assert.deepEqual(s.stories.list(), []);
    await assert.rejects(s.stories.setEnabled(true), /controlled story write failure/);
    assert.equal(s.stories.enabled(), false, 'enable is refused until pending cleanup can finish');
    s.failPut(() => false);
    assert.equal(await s.stories.setEnabled(true), true);
    assert.equal(s.stories.enabled(), true); assert.deepEqual(s.stories.stored(), []);
    assert.equal(s.store.get(thumbNamespace, thumb), null);
  } finally { s.stories.stop(); }
});

test('MSGR-23.4 AC2: stop invalidates a timer callback already queued before it can sweep', async () => {
  const now = 1_800_000_000_000, e = storedStory({ authorAci: alice, timestamp: now - storyLifetimeMs + 1 });
  const s = storyState({ now, seed: [e] });
  await s.stories.start();
  const timer = s.armed()[0];
  s.clock.now++;
  timer.cancelled = true; timer.fn(); // callback queues the service's serialized work; stop happens before that work starts
  s.stories.stop();
  await s.stories.settled();
  assert.equal(s.stories.stored().length, 1); assert.equal(s.stories.revision(), 0);
  await s.stories.start();
  assert.deepEqual(s.stories.stored(), []); assert.equal(s.stories.revision(), 1);
  s.stories.stop();
});
