// MSGR-16.7-DESKTOP AC1 (mute: every duration, forever, every alert surface, expiry vs explicit stop) and AC2 (mentions-only: only a valid mention
// of THIS account in THAT group alerts; combined safely with mute, the lock content levels, read state and without duplicate alerts) through the
// production path: chats.setMute over the dispatcher -> chat-mute-service.ts -> account-sync emit -> the reducer -> the alert-time gate in
// message-notify.ts / reaction-notify.ts, fed by REAL libsignal frames from Alice and Bob (fixtures/messages/harness.mjs composes the SAME
// composeNotifications + composeChatMute main.ts calls; fixtures/notifications/peers.mjs). Only the Notification constructor, the window focus,
// the injected timer and the controlled clock are seams; time moves by setting the harness clock (no sleep, no timer waits). Every negative runs
// beside a positive control in the same fixture, so a dormant hook cannot pass. Pre-fix red run: fixtures/notifications/retained/msgr-16-7-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readApplied, linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';
import { alice, bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
import { ALICE, GROUP, aliceSays, arriveAt, bobSaysInGroup, level, pair, rowOf, saysInGroup, setMute, shown } from './fixtures/notifications/peers.mjs';

const durations = { '1h': 3_600_000, '8h': 28_800_000, '1d': 86_400_000, '7d': 604_800_000 };
const GENERIC = { title: 'Messenger', body: 'New message' };
const settleMute = async (f, ref, preset, mentionsOnly = false) => {
  const answer = await setMute(f, ref, preset, mentionsOnly);
  await f.settled('mute set');
  return answer;
};
/** Moves the clock to `ahead` ms from now and returns that time (a mute set there ends at time + its duration). */
const at = (f, ahead = 5000) => { f.h.clock.now += ahead; return f.h.clock.now; };
const muteDoc = (timestamp, scope, target, state, until = 0, mentionsOnly = false) => ({ v: 1, kind: 'muteSync', timestamp, scope, target, state, until, mentionsOnly });

test('MSGR-16.7 AC1 durations: for each of 1 hour, 8 hours, 1 day and 7 days a message ONE ms before the end posts nothing and one AT the end posts exactly one notification', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE);
    await aliceSays(f, 'control: unmuted chats alert');
    assert.equal(shown(f).length, 1, 'positive control');
    for (const [preset, d] of Object.entries(durations)) {
      const T = at(f);
      const answer = await settleMute(f, ref, preset);
      assert.deepEqual([answer.done, answer.state], [true, 'applied'], preset);
      const [handles, reasons] = [f.handles.length, f.closeReasons.length];
      arriveAt(f, T + d - 1); await aliceSays(f, `inside ${preset}`);
      assert.deepEqual([shown(f), f.handles.length, f.closeReasons.length], [[], handles, reasons], `${preset}: one ms before the end nothing is shown, closed or replaced`);
      assert.equal(JSON.stringify(await f.transcript(ALICE)).includes(`inside ${preset}`), true, `${preset}: the message is still stored`);
      arriveAt(f, T + d); await aliceSays(f, `at the end ${preset}`);
      assert.deepEqual(shown(f), [{ title: ALICE, body: `at the end ${preset}` }], `${preset}: at the end it alerts once, nothing posted for what arrived while muted`);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC1 forever: Always still silences ten years later (past the 2^31-1 ms timer limit), with no timer of any kind armed for the mute', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE);
    assert.equal((await settleMute(f, ref, 'always')).state, 'applied');
    const tenYears = 315_576_000_000;
    assert.ok(tenYears > 2 ** 31 - 1);
    arriveAt(f, f.h.clock.now + tenYears); await aliceSays(f, 'a decade later');
    assert.deepEqual([shown(f), f.handles.length], [[], 0]);
    assert.deepEqual(f.notifyTimers(), [], 'the mute is evaluated at alert time: nothing was armed');
    assert.deepEqual([await f.call('chats.mute', { ref }).then((a) => [a.state, a.value, a.settable])], [['always', 'Muted', true]]);
    assert.equal((await rowOf(f, ALICE)).notify, 'muted');
    assert.equal((await settleMute(f, ref, 'off')).state, 'applied');
    await aliceSays(f, 'unmuted again');
    assert.deepEqual(shown(f), [{ title: ALICE, body: 'unmuted again' }], 'positive control: Unmute restores alerts at once');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC1 surfaces: a muted chat posts no OS message notification (direct and group), closes the one already shown with reason `cancelled`, and a muted chat\'s reaction raises neither an OS notification nor an in-window item', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const aliceRef = await f.ref(ALICE), groupRef = await f.ref(GROUP);
    await aliceSays(f, 'first');
    assert.equal(shown(f).length, 1, 'positive control: a notification is live');
    await settleMute(f, aliceRef, 'always');
    assert.deepEqual([f.handles[0].closes, f.closeReasons.at(-1)?.reason], [1, 'cancelled'], 'applying the mute here closes the live notification');
    await aliceSays(f, 'second');
    assert.deepEqual([shown(f), f.handles.length], [[], 1], 'no new notification');
    await settleMute(f, groupRef, 'always');
    await saysInGroup(f, alice, 'group second');
    assert.deepEqual([shown(f), f.handles.length], [[], 1], 'a muted group alerts nobody either');
    // The reaction surfaces: a direct chat's reaction to this account's own text.
    const store = f.h.store(), applied = readApplied(store);
    await store.put(syncNamespace, linkedStateRecordId, { ...applied, conversations: applied.conversations.map((c) => (c.kind === 'direct' && c.recipientAci === alice ? { ...c, timerSeconds: 0 } : c)) });
    f.h.clock.now += 1000;
    const T = f.h.clock.now, sent = await f.call('messages.send', { ref: aliceRef, text: 'my words to react to', quoteRef: '' });
    assert.equal(sent.sent, true, 'fixture: sent');
    await f.settled('sent');
    for (const n of [1, 2]) await f.reads(f.device(alice, n));
    await f.h.phoneReads();
    const react = async (emoji) => { f.h.clock.now += 1000; await f.deliver([await f.frame(f.device(alice, 1), { v: 1, kind: 'reaction', timestamp: f.h.clock.now, targetTimestamp: T, targetAuthorAci: f.h.ctx.aci, emoji, remove: false })]); };
    const pending = async () => { const out = []; for (let a = await f.call('notify.next', {}); a.found; a = await f.call('notify.next', {})) out.push(a.title); return out; };
    f.osNotifications.splice(0);
    f.notifyWindow.focused = false; await react('👍');
    assert.deepEqual([f.osNotifications.splice(0), await pending()], [[], []], 'muted + window unfocused: no OS reaction notification');
    f.notifyWindow.focused = true; await react('❤');
    assert.deepEqual([f.osNotifications.splice(0), await pending()], [[], []], 'muted + window focused on another chat: no in-window item');
    await settleMute(f, aliceRef, 'off');
    f.notifyWindow.focused = false; await react('😂');
    assert.equal(f.osNotifications.splice(0).length, 1, 'positive control: unmuted, the same reaction notifies');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC1 expiry restores the CURRENT content level, with no catch-up burst; an explicit stop is distinct and alerts at once', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE), d = durations['1h'];
    const expected = { nameAndMessage: (b) => ({ title: ALICE, body: b }), name: () => ({ title: ALICE, body: 'New message' }), nothing: () => GENERIC };
    for (const l of ['nameAndMessage', 'name', 'nothing']) {
      await level(f, l);
      const T = at(f);
      await settleMute(f, ref, '1h');
      f.h.clock.now = T + d - 1;
      assert.deepEqual([(await rowOf(f, ALICE)).notify, (await f.call('chats.mute', { ref })).state], ['muted', 'timed'], `${l}: muted one ms before the end`);
      arriveAt(f, T + d - 1); await aliceSays(f, `muted ${l}`);
      assert.deepEqual(shown(f), [], l);
      f.h.clock.now = T + d;
      assert.deepEqual([(await rowOf(f, ALICE)).notify, (await f.call('chats.mute', { ref })).state], ['all', 'off'], `${l}: restored at the end, with no write in between`);
      assert.deepEqual(shown(f), [], `${l}: nothing is posted for what arrived while muted, at expiry or later`);
      arriveAt(f, T + d); await aliceSays(f, `restored ${l}`);
      assert.deepEqual(shown(f), [expected[l](`restored ${l}`)], l);
    }
    // Explicit stop: Unmute before the end alerts at once.
    await level(f, 'nameAndMessage');
    const T = at(f);
    await settleMute(f, ref, '1h');
    arriveAt(f, T + 1000); await aliceSays(f, 'still muted');
    assert.deepEqual(shown(f), []);
    f.h.clock.now = T + 1000; await settleMute(f, ref, 'off');
    arriveAt(f, T + 2000); await aliceSays(f, 'after the explicit stop');
    assert.deepEqual(shown(f), [{ title: ALICE, body: 'after the explicit stop' }], 'before the timed end, an explicit Unmute restores alerts');
    assert.equal((await settleMute(f, ref, 'off')).state, 'unchanged', 'Unmute of an unmuted chat sends nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC2 mentions-only: only a valid mention of THIS account in THAT group alerts; each clause asserted on its own', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const groupRef = await f.ref(GROUP), own = f.h.ctx.aci;
    assert.equal((await settleMute(f, groupRef, 'off', true)).state, 'applied');
    assert.deepEqual(await f.call('chats.mute', { ref: groupRef }).then((a) => [a.kind, a.state, a.mentionsOnly, a.mentionsAllowed, a.value]), ['group', 'off', true, true, 'Mentions only']);
    assert.equal((await rowOf(f, GROUP)).notify, 'mentions');
    const quiet = async (why) => { assert.deepEqual([shown(f), (await rowOf(f, GROUP)).mentioned], [[], false], why); };
    await saysInGroup(f, alice, 'no mentions at all'); await quiet('(1) a text without `mentions`');
    await saysInGroup(f, alice, 'names bob only', { mentions: [bob] }); await quiet('(2) `mentions` naming another member only');
    await saysInGroup(f, alice, 'readable marker one', { mentions: 'not-an-array' }); await quiet('(4) `mentions` not an array');
    await saysInGroup(f, alice, 'readable marker two', { mentions: [5] }); await quiet('(4) `mentions` holding a non-string');
    await saysInGroup(f, alice, 'upper case', { mentions: [own.toUpperCase()] }); await quiet('(4) a non-lowercase aci is not a valid mention');
    const transcript = JSON.stringify(await f.transcript(GROUP));
    assert.equal(transcript.includes('readable marker one') && transcript.includes('readable marker two'), true, '(4) the malformed lists never refuse the text: it is stored');
    // (5) the same document inside a 1:1 envelope is not a mention of any group (and Alice's DIRECT chat is not mentions-only).
    await aliceSays(f, 'one to one', { mentions: [own] });
    assert.deepEqual([shown(f), (await rowOf(f, ALICE)).mentioned], [[{ title: ALICE, body: 'one to one' }], false], '(5) a 1:1 text alerts as any 1:1 text and never sets the group @');
    await saysInGroup(f, alice, '@you please read', { mentions: [bob, own] });
    assert.deepEqual(shown(f), [{ title: GROUP, body: `${ALICE}: @you please read` }], '(3) a valid mention alerts once, titled with the group');
    assert.equal((await rowOf(f, GROUP)).mentioned, true, '(7) the chat\'s @ turns true ONLY for the valid mention, derived from the decrypted document');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC2 mentions-only: a group that is NOT mentions-only alerts for every message (regression), and a direct chat cannot be set mentions-only', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const aliceRef = await f.ref(ALICE);
    await saysInGroup(f, alice, 'plain one');
    assert.deepEqual(shown(f).map((o) => o.body), [`${ALICE}: plain one`]);
    const sends = f.h.sends().length, refused = await setMute(f, aliceRef, 'off', true);
    assert.deepEqual([refused.done, refused.state, refused.announcement], [false, 'unsupported', '']);
    await f.settled('refused');
    assert.equal(f.h.sends().length, sends, 'nothing was sent');
    const status = await f.call('chats.mute', { ref: aliceRef });
    assert.deepEqual([status.kind, status.mentionsOnly, status.mentionsAllowed, status.state], ['direct', false, false, 'off']);
    assert.equal(Object.keys(f.h.store().get('profile', 'account-state')?.versions ?? {}).some((k) => k.startsWith('mute:')), false, 'nothing was written');
    await aliceSays(f, 'still alerts');
    assert.equal(shown(f).length, 1);
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC2 mute wins: a muted mentions-only group is silent even for a mention; at the end a mention alerts and a plain text does not; Unmute keeps mentions-only; turning it off while muted stays silent', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const ref = await f.ref(GROUP), own = f.h.ctx.aci, d = durations['1h'];
    const T = at(f);
    assert.equal((await settleMute(f, ref, '1h', true)).state, 'applied');
    arriveAt(f, T + d - 1); await saysInGroup(f, alice, 'a mention while muted', { mentions: [own] });
    assert.deepEqual(shown(f), [], 'mute wins over mentions-only');
    assert.equal((await rowOf(f, GROUP)).mentioned, true, 'the @ still shows: mute silences alerts, not state');
    arriveAt(f, T + d); await saysInGroup(f, alice, 'plain after the end');
    assert.deepEqual(shown(f), [], 'after the end mentions-only resumes: a plain text is silent');
    await saysInGroup(f, alice, 'mention after the end', { mentions: [own] });
    assert.deepEqual(shown(f).map((o) => o.body), [`${ALICE}: mention after the end`]);
    // Unmute (off) keeps mentionsOnly when it is passed; `keep` changes only mentionsOnly of a running mute.
    const U = at(f);
    await settleMute(f, ref, '8h', true);
    assert.deepEqual(await f.call('chats.mute', { ref }).then((a) => [a.state, a.mentionsOnly]), ['timed', true]);
    const kept = await settleMute(f, ref, 'keep', false);
    assert.deepEqual([kept.state, await f.call('chats.mute', { ref }).then((a) => [a.state, a.mentionsOnly])], ['applied', ['timed', false]], 'a running timed mute is kept, its mentions-only is off');
    arriveAt(f, U + 1000); await saysInGroup(f, alice, 'muted, mentions-only off');
    assert.deepEqual(shown(f), [], 'still muted: nothing alerts');
    assert.equal((await settleMute(f, ref, 'off', true)).state, 'applied');
    await saysInGroup(f, alice, 'unmuted, plain');
    assert.deepEqual(shown(f), [], 'Unmute with mentions-only kept: a plain text is silent');
    await saysInGroup(f, alice, 'unmuted, mention', { mentions: [own] });
    assert.equal(shown(f).length, 1);
    assert.equal((await settleMute(f, ref, 'keep', true)).state, 'unchanged', 'the same effective value again sends nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC2 lock levels: a valid mention follows the content level and the lock\'s generic copy; a lock replaces a live mention with ONE silent generic notification; a chat muted since gets none', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    f.setNotifyPlatform('darwin');
    const ref = await f.ref(GROUP), own = f.h.ctx.aci;
    await settleMute(f, ref, 'off', true);
    await level(f, 'nothing'); await saysInGroup(f, alice, 'secret one', { mentions: [own] });
    assert.deepEqual(shown(f), [GENERIC], 'level nothing');
    await level(f, 'name'); await saysInGroup(f, alice, 'secret two', { mentions: [own] });
    assert.deepEqual(shown(f).map(({ title, body }) => ({ title, body })), [{ title: GROUP, body: 'New message' }], 'level name: the title and "New message" (macOS adds its reply field and button)');
    await level(f, 'nameAndMessage'); await saysInGroup(f, alice, 'secret three', { mentions: [own] });
    const live = f.handles.length - 1;
    assert.equal(shown(f).length, 1);
    f.setScreenLocked(true);
    assert.deepEqual([f.handles[live].closes, f.closeReasons.at(-1)?.reason, f.handles.length], [1, 'locked', live + 2], 'the lock closes it and posts exactly ONE replacement');
    assert.deepEqual(f.handles.at(-1).options, { ...GENERIC, silent: true });
    await saysInGroup(f, alice, 'locked mention', { mentions: [own] });
    assert.deepEqual(shown(f).slice(-1), [GENERIC], 'a mention while locked is the generic copy with no reply or button');
    assert.equal(Object.hasOwn(f.handles.at(-1).options, 'hasReply') || Object.hasOwn(f.handles.at(-1).options, 'actions'), false);
    const before = f.handles.length;
    await saysInGroup(f, alice, 'locked plain');
    assert.equal(f.handles.length, before, 'a non-mention in a mentions-only group posts nothing, not even a generic one');
    f.setScreenLocked(false);
  } finally { await f.cleanup(); }
  const g = await messagesFixture({ notifications: true });
  try {
    await aliceSays(g, 'before the lock and the mute');
    const handles = g.handles.length;
    // Another own computer mutes the chat AFTER the notification was shown: nothing closes it here, but a lock must not re-post it.
    await g.h.phoneSends([muteDoc(g.h.clock.now + 10, 'direct', alice, 'always')]);
    await g.settled('inbound mute');
    assert.equal((await rowOf(g, ALICE)).notify, 'muted', 'canary: the synced mute applied');
    g.setScreenLocked(true);
    assert.equal(g.handles.length, handles, 'no replacement for a chat muted since it was shown');
    assert.equal(g.handles[handles - 1].closes, 1, 'the old one is closed');
  } finally { await g.cleanup(); }
});

test('MSGR-16.7 AC2 read state: reading the group closes the live mention notification (`read`) and clears the @; the next mention alerts once', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const ref = await f.ref(GROUP), own = f.h.ctx.aci;
    await settleMute(f, ref, 'off', true);
    await saysInGroup(f, alice, 'first mention', { mentions: [own] });
    assert.deepEqual([shown(f).length, (await rowOf(f, GROUP)).mentioned], [1, true]);
    assert.equal((await f.call('messages.read', { chatRef: ref })).done, true);
    await f.settled('read');
    assert.deepEqual([f.closeReasons.at(-1)?.reason, (await rowOf(f, GROUP)).mentioned], ['read', false]);
    await saysInGroup(f, alice, 'second mention', { mentions: [own] });
    assert.deepEqual(shown(f).map((o) => o.body), [`${ALICE}: second mention`]);
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 AC2 no duplicate alerts: a redelivered envelope and a relaunch replay alert once; a later mention supersedes; a non-mention never closes or replaces a live mention', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  let g = null;
  try {
    const ref = await f.ref(GROUP), own = f.h.ctx.aci;
    await settleMute(f, ref, 'off', true);
    f.h.clock.now += 1000;
    const d = f.device(alice), T = f.h.clock.now;
    await pair(f, d);
    await f.deliver([await f.frame(d, await d.distribution(groupId))]);
    const frame = messageFrame({ type: 'ciphertext', sourceAci: alice, sourceDeviceId: 1, timestamp: T, groupId, content: await d.groupSeal(groupId, textDoc(T, 'once only', { mentions: [own] })) });
    await f.deliver([frame]); await f.deliver([frame]);
    assert.deepEqual([shown(f).map((o) => o.body), f.handles.length], [[`${ALICE}: once only`], 1], 'the same envelope twice: one notification');
    await saysInGroup(f, alice, 'a plain follow-up');
    assert.deepEqual([shown(f), f.handles.length, f.handles[0].closes, f.closeReasons.length], [[], 1, 0, 0], 'a non-mention does not close or supersede the live mention');
    await saysInGroup(f, alice, 'a second mention', { mentions: [own] });
    assert.deepEqual([f.handles.length, f.handles[0].closes, f.closeReasons.at(-1)?.reason], [2, 1, 'superseded'], 'one live notification per chat: the first was superseded');
    f.osNotifications.splice(0);
    g = await f.relaunch();
    assert.deepEqual([g.osNotifications.length, g.handles.length], [0, 0], 'a relaunch replay posts nothing');
  } finally { if (g) await g.cleanup(); else await f.cleanup(); }
});

test('MSGR-16.7 AC1 synced: a mute set on ANOTHER own computer applies here (the next text does not alert); an older one is ignored; a foreign sender\'s muteSync changes nothing', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const ref = await f.ref(ALICE), T = at(f);
    await f.h.phoneSends([muteDoc(T, 'direct', alice, 'always')]);
    assert.equal(f.h.account.stats().extensions.muteSync, 1);
    await aliceSays(f, 'muted from afar');
    assert.deepEqual([shown(f), (await f.call('chats.mute', { ref })).state], [[], 'always']);
    await f.h.phoneSends([muteDoc(T - 5, 'direct', alice, 'off')]);
    assert.equal(f.h.account.stats().extensions.muteSync, 1, 'an older change applies nothing');
    await f.h.phoneSends([muteDoc(T + 5, 'direct', alice, 'off')]);
    assert.equal(f.h.account.stats().extensions.muteSync, 2, 'the newer one applies');
    await aliceSays(f, 'unmuted from afar');
    assert.equal(shown(f).length, 1);
    const a1 = f.device(alice, 1);
    await f.deliver([await f.frame(a1, muteDoc(T + 100, 'direct', alice, 'always'))]);
    assert.equal((await f.call('chats.mute', { ref })).state, 'off', 'a document from another account is never applied');
  } finally { await f.cleanup(); }
});
