// MSGR-11.283-DESKTOP (review nits of MSGR-15.13-DESKTOP's incoming-call ring), over the PRODUCTION ring (call-ring.ts withRinging(createCall))
// through fixtures/calls/ring.mjs (a fake Notification, fake windows, the call's hand-fired timers: rig.advance(ms) fires the ring's re-check):
//  N1 a NAMED notification the screen or chat lock overtakes while it shows is, within ringRecheckMs, closed and replaced by ONE generic
//     one (never two on screen, never named again); a chat no longer listed closes it and shows nothing; the re-check never outlives
//     the ring (end, decline, answer, hangup, timeout, quit) and a generic-at-show or card ring never arms one.
//  N2 the ring looks up ONE chat through chats.ts listedMember (the MSGR-11.235 listedChat precedent), not the whole list built and sorted:
//     the same ChatMember members() holds for that ref, at a fraction of the cost.
// The guards (N1f, N1g, N1i, N2e) are green before and after the fix. Pre-fix red run retained as fixtures/calls/retained/msgr-11-283-prefix-red.log
// (fixtures/calls/prefix-red-msgr-11-283.mjs <base>). Real OS rendering of the replacement is attended: docs/manual-tests.md MSGR-15.13 step 7b.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { offerTimeoutMs } from '../dist/main/call.js';
import { activityFormat, activityRecordId, chatsNamespace, createChats } from '../dist/main/chats.js';
import { chatsFixture } from './fixtures/chats/state.mjs';
import { hangupDoc, member, offer, peerAci, ringRig, rowRef } from './fixtures/calls/ring.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const types = (rig) => rig.sent.map((s) => s.doc.type);
const ring = (rig, extra) => rig.call.received(peerAci, offer(extra), rig.clock.now);
const recheck = 1000;
/** `n` re-check periods, one advance each (the rig fires only the timers due at the moment of an advance). */
const advanceBy = (rig, n) => { for (let i = 0; i < n; i++) rig.advance(recheck); };

test('MSGR-11.283 N1a a screen lock arriving while the named notification shows replaces it within ringRecheckMs with ONE generic one', async () => {
  const rig = await ringRig({ window: 'hidden' });
  assert.equal(rig.ring.ringRecheckMs, recheck, 'the re-check period is exported');
  ring(rig);
  const [named] = rig.notes.made;
  assert.deepEqual([named.options.title, named.options.body], ['Mara Okafor', 'Incoming voice call']);
  rig.sw.locked = true;
  assert.equal(rig.notes.made.length, 1, 'the lock alone changes nothing before the re-check');
  rig.advance(rig.ring.ringRecheckMs);
  assert.deepEqual([named.closed, rig.notes.made.length], [1, 2], 'the named one is closed and ONE replacement made');
  const [, generic] = rig.notes.made;
  assert.deepEqual([generic.options.title, generic.options.body, generic.shown], ['Incoming voice call', '', 1]);
  assert.deepEqual(generic.options.actions, named.options.actions, 'the same Answer / Decline');
  assert.ok(!JSON.stringify(generic.options).includes('Mara'), 'no name in the replacement');
  assert.equal(generic.closed, 0);
});

test('MSGR-11.283 N1b a chat lock or protection arriving mid-ring does the same, and a video call says so', async () => {
  const rig = await ringRig({ window: 'hidden' });
  assert.equal(rig.ring.ringRecheckMs, recheck);
  ring(rig, { video: true });
  assert.deepEqual([rig.notes.made[0].options.title, rig.notes.made[0].options.body], ['Mara Okafor', 'Incoming video call']);
  rig.sw.redacted = true;
  rig.advance(rig.ring.ringRecheckMs);
  assert.deepEqual([rig.notes.made[0].closed, rig.notes.made.length], [1, 2]);
  assert.deepEqual([rig.notes.made[1].options.title, rig.notes.made[1].options.body], ['Incoming video call', '']);
});

test('MSGR-11.283 N1c doubt replaces the named notification with the generic one; a chat no longer listed closes it and shows nothing', async () => {
  const doubt = await ringRig({ window: 'hidden' });
  assert.equal(doubt.ring.ringRecheckMs, recheck);
  ring(doubt);
  doubt.sw.membersThrows = true;
  doubt.advance(recheck);
  assert.deepEqual([doubt.notes.made[0].closed, doubt.notes.made.length, doubt.notes.made[1].options.title, doubt.notes.made[1].options.body],
    [1, 2, 'Incoming voice call', '']);
  const lockThrows = await ringRig({ window: 'hidden' });
  ring(lockThrows);
  lockThrows.sw.redactedThrows = true;
  lockThrows.advance(recheck);
  assert.deepEqual([lockThrows.notes.made[0].closed, lockThrows.notes.made.length, lockThrows.notes.made[1].options.body], [1, 2, '']);
  const gone = await ringRig({ window: 'hidden' });
  ring(gone);
  gone.sw.members = [];
  gone.advance(recheck);
  assert.deepEqual([gone.notes.made[0].closed, gone.notes.made.length], [1, 1], 'unlisted: closed, nothing shown (as at show time)');
  advanceBy(gone, 5);
  assert.equal(gone.notes.made.length, 1);
  assert.equal(gone.call.view().state, 'ringing', 'the call itself keeps ringing');
});

test('MSGR-11.283 N1d the replacement answers and declines through the same seams; the closed named notification\'s buttons do nothing', async () => {
  const rig = await ringRig({ window: 'hidden' });
  assert.equal(rig.ring.ringRecheckMs, recheck);
  ring(rig);
  rig.sw.locked = true;
  rig.advance(recheck);
  const [named, generic] = rig.notes.made;
  assert.ok(generic, 'a replacement exists');
  named.action(0); named.action(1); named.legacyAction(1); named.emit('click');
  await rig.settle();
  assert.deepEqual([types(rig), rig.windows.ops], [[], []], 'a closed notification cannot answer, decline or surface');
  generic.action(1);
  await rig.settle();
  assert.deepEqual(types(rig), ['hangup'], 'the replacement\'s Decline sends ONE hangup');
  const answering = await ringRig({ window: 'hidden' });
  ring(answering);
  answering.sw.locked = true;
  answering.advance(recheck);
  answering.notes.made[1].action(0);
  await answering.settle();
  assert.deepEqual(answering.windows.ops, ['show', 'focus'], 'Answer surfaces the window first');
  assert.equal(answering.call.view().state, 'connecting');
  assert.deepEqual(types(answering), ['answer']);
});

test('MSGR-11.283 N1e the downgrade is one way: after the generic replacement a lifted lock never names it again and the re-check is gone', async () => {
  const rig = await ringRig({ window: 'hidden' });
  assert.equal(rig.ring.ringRecheckMs, recheck);
  ring(rig);
  rig.sw.locked = true;
  rig.advance(recheck);
  assert.equal(rig.notes.made.length, 2);
  const reads = rig.sw.reads;
  rig.sw.locked = false; rig.sw.redacted = false;
  advanceBy(rig, 10);
  assert.deepEqual([rig.notes.made.length, rig.notes.made[1].closed, rig.sw.reads], [2, 0, reads], 'no third notification, the replacement stays, nothing is read again');
  rig.windows.set('none');
  rig.call.windowClosed();
  assert.equal(rig.notes.made.length, 2, 'a closed window hands over to the replacement already shown');
  assert.equal(rig.call.view().state, 'ringing');
});

test('MSGR-11.283 N1f guard: with no lock the named notification stays the ONE notification across many re-checks', async () => {
  const rig = await ringRig({ window: 'hidden' });
  ring(rig);
  advanceBy(rig, 10);
  assert.deepEqual([rig.notes.made.length, rig.notes.made[0].closed, rig.notes.made[0].options.title], [1, 0, 'Mara Okafor']);
  rig.notes.made[0].action(0);
  await rig.settle();
  assert.deepEqual(types(rig), ['answer'], 'still the live notification');
});

test('MSGR-11.283 N1g guard: a generic-at-show notification and a card ring arm no re-check', async () => {
  const generic = await ringRig({ window: 'hidden' });
  generic.sw.locked = true;
  ring(generic);
  const reads = generic.sw.reads;
  advanceBy(generic, 10);
  assert.deepEqual([generic.notes.made.length, generic.sw.reads], [1, reads], 'nothing looked up after the show, and no second notification');
  const card = await ringRig({ window: 'focused' });
  ring(card);
  advanceBy(card, 10);
  assert.deepEqual([card.notes.made.length, card.sw.reads], [0, 0], 'the card is the ring: nothing looked up, nothing made');
});

test('MSGR-11.283 N1h wiring: call-compose.ts gives the ring a real, unref\'d timer port and the one-chat lookup', async () => {
  const compose = await read('src/main/call-compose.ts');
  const ringPorts = compose.slice(compose.indexOf('{ focused,'));
  assert.match(ringPorts, /timer: \(fn, ms\) => \{ const t = setTimeout\(fn, ms\); t\.unref\(\); return \(\) => clearTimeout\(t\); \}/, 'the ring\'s own timer port');
  const source = await read('src/main/call-ring.ts');
  assert.match(source, /export const ringRecheckMs = 1000;/);
  assert.match(source, /timer\(fn: \(\) => void, ms: number\): \(\) => void;/, 'a REQUIRED port: the re-check cannot sit dormant');
});

test('MSGR-11.283 N1i guard: the re-check timer never outlives the ring (quit, expiry, decline, answer, peer hangup)', async () => {
  const cases = [
    ['quit', async (rig) => { rig.call.stop(); }, (rig) => assert.equal(rig.call.view().state, 'ringing', 'stop() latches the ringer, it does not end the call')],
    ['expiry', async (rig) => { rig.advance(offerTimeoutMs); }, (rig) => assert.deepEqual([rig.call.view().state, rig.call.view().reason], ['ended', 'timeout'])],
    ['decline', async (rig) => { rig.notes.made[0].action(1); await rig.settle(); }, (rig) => assert.equal(rig.call.view().reason, 'hangup')],
    ['answer', async (rig) => { rig.notes.made[0].action(0); await rig.settle(); }, (rig) => assert.equal(rig.call.view().state, 'connecting')],
    ['peer hangup', async (rig) => { rig.call.received(peerAci, hangupDoc(), rig.clock.now); }, (rig) => assert.equal(rig.call.view().reason, 'peer-hangup')]];
  for (const [name, end, check] of cases) {
    const rig = await ringRig({ window: 'hidden' });
    ring(rig);
    await end(rig);
    check(rig);
    assert.equal(rig.notes.made[0].closed, 1, `${name}: the notification is closed`);
    const reads = rig.sw.reads;
    rig.sw.locked = true;
    advanceBy(rig, 10);
    assert.deepEqual([rig.notes.made.length, rig.sw.reads], [1, reads], `${name}: no re-check, no replacement`);
  }
});

test('MSGR-11.283 N2a the ring names its chat through the ONE-chat lookup, once, and never builds the whole list', async () => {
  const rig = await ringRig({ window: 'hidden' });
  assert.deepEqual(rig.sw.lookups, [], 'nothing before the ring');
  ring(rig);
  assert.deepEqual(rig.sw.lookups, [rowRef], 'one lookup, of the ringing chat\'s own ref');
  assert.equal(rig.sw.listBuilds, 0, 'the whole chat list is never built');
  assert.equal(rig.notes.made[0].options.title, 'Mara Okafor');
});

test('MSGR-11.283 N2b listedMember answers exactly what members() holds for that ref, and null for everything else', async () => {
  const f = await chatsFixture();
  try {
    assert.equal(typeof f.chats.listedMember, 'function', 'chats.ts exports listedMember');
    await f.seed();
    const lena = f.chats.contacts().find((c) => c.name === 'lena.06');
    const started = await f.chats.start(lena.ref);
    assert.ok(started, 'a local start (never in the synced snapshot)');
    const members = f.chats.members();
    assert.ok(members.length >= 6 && members.some((m) => m.row.ref === started) && members.some((m) => m.row.pinned && m.row.unreadCount > 0) && members.some((m) => m.row.draft !== '')
      && members.some((m) => m.row.mentioned) && members.some((m) => m.row.kind === 'noteToSelf'), 'the listing covers pinned, unread, mention, draft, Note to Self and the start');
    for (const m of members) {
      const one = f.chats.listedMember(m.row.ref);
      assert.deepEqual(one, m, `${m.row.title || 'untitled'}: the same member`);
      assert.ok(Object.isFrozen(one) && Object.isFrozen(one.row), 'frozen as members() freezes it');
    }
    const request = f.chats.pending()[0].ref, jonas = members.find((m) => m.id === 'conv-jonas');
    for (const ref of [request, 'f'.repeat(32), 'not-a-ref', '', 'F'.repeat(32)]) assert.equal(f.chats.listedMember(ref), null, `${ref}: not listed`);
    await f.chats.removeLocal('conv-jonas');
    assert.equal(f.chats.listedMember(jonas.row.ref), null, 'a chat removed on this device is not listed');
    assert.deepEqual(f.chats.listedMember(members[0].row.ref), f.chats.members().find((m) => m.row.ref === members[0].row.ref));
    f.link.linked = false;
    assert.equal(f.chats.listedMember(members[0].row.ref), null, 'unlinked');
  } finally { await f.cleanup(); }
  const broken = await chatsFixture();
  try {
    assert.equal(typeof broken.chats.listedMember, 'function');
    const ref = broken.chats.members()[0].row.ref;
    await broken.h.store().put(chatsNamespace, activityRecordId, { format: activityFormat, activity: [{ conversationId: 'conv-mara', lastActivityAt: 'soon' }] });
    assert.equal(broken.chats.listedMember(ref), null, 'an unreadable chat state fails closed');
  } finally { await broken.cleanup(); }
});

test('MSGR-11.283 N2c measured cost: one chat titles ONE row and reads the drafts once, where members() titles every row', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const count = { names: 0, drafts: 0 };
    const chats = createChats({ store: () => f.h.store(), linked: () => true, now: () => f.clock.now,
      drafts: () => { count.drafts++; return f.h.mailbox.drafts(); }, profileName: () => { count.names++; return undefined; } });
    assert.equal(typeof chats.listedMember, 'function', 'chats.ts exports listedMember');
    const all = chats.members(), mara = all.find((m) => m.id === 'conv-mara');
    assert.ok(count.names >= 4, `members() titles every direct row (${count.names})`);
    assert.equal(count.drafts, 1);
    count.names = 0; count.drafts = 0;
    assert.deepEqual(chats.listedMember(mara.row.ref), mara);
    assert.ok(count.names <= 1, `one chat names ONE person (${count.names})`);
    assert.ok(count.drafts <= 1, `drafts read at most once (${count.drafts})`);
    count.names = 0; count.drafts = 0;
    assert.equal(chats.listedMember('f'.repeat(32)), null);
    assert.deepEqual([count.names, count.drafts], [0, 0], 'an unlisted ref builds no row and reads no drafts');
  } finally { await f.cleanup(); }
});

test('MSGR-11.283 N2d wiring: call-compose.ts hands the ring `member`, main.ts passes chats.listedMember in place, and the peer list for the offer is unchanged', async () => {
  const compose = await read('src/main/call-compose.ts'), main = await read('src/main/main.ts');
  assert.match(compose, /member: \(ref\) => ports\.member\(ref\), redacted: \(m\) => ports\.redacted\(m\)/);
  assert.doesNotMatch(compose, /members: \(\) => ports\.members\(\), redacted:/, 'the ring no longer builds the whole list');
  assert.match(compose, /callPeers\(\(\) => ports\.members\(\), /, 'call.ts peer resolution is not this nit');
  assert.match(main, /member: \(r\) => chats\.listedMember\(r\)/);
  assert.ok(main.split('\n').length <= 700, 'main.ts stays within the size gate');
});

test('MSGR-11.283 N2e guard: the lock rules and doubt still read through the new port (generic), an unlisted chat shows nothing, the redaction rule is asked once', async () => {
  for (const [name, setup] of [['redacted', (s) => { s.redacted = true; }], ['screen locked', (s) => { s.locked = true; }], ['redacted throws', (s) => { s.redactedThrows = true; }],
    ['lookup throws', (s) => { s.membersThrows = true; }]]) {
    const rig = await ringRig({ window: 'hidden' });
    setup(rig.sw);
    ring(rig);
    assert.deepEqual([rig.notes.made[0].options.title, rig.notes.made[0].options.body], ['Incoming voice call', ''], name);
  }
  const unlisted = await ringRig({ window: 'hidden', members: [member('Someone Else', 'd'.repeat(32))] });
  ring(unlisted);
  assert.equal(unlisted.notes.made.length, 0);
  const open = await ringRig({ window: 'hidden' });
  ring(open);
  assert.equal(open.sw.spy.length, 1);
  assert.equal(open.sw.spy[0].row.ref, rowRef);
});
