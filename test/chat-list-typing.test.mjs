// MSGR-22.5-DESKTOP main process: a direct chat's typing in the chat list, through the production path. typing.ts composed as
// main.ts composes it (fixtures/messages/harness.mjs: messages.ts over the encrypted store, real libsignal peers, the chat
// list's eligibility port chats.ts typingMayLeave), and chats.list / chats.status answered by the production dispatcher over
// chats-boundary.ts with the typing reader. Time is ONLY the harness clock: advance() fires each due typing timer through its
// own callback (typing.ts's 15 s expiry, the production expiry path). Every wait is on a production settled() signal.
// The seeded peer is the retained snapshot's direct chat (Alice Liddell; the artboard's "Mara Okafor"); its normal preview is
// the chat's draft ("Draft: ..."), the only preview chats.list carries.
// Pre-fix red run (the revision, the row's `typing` and the groupId refusal do not exist on the base) retained as
// fixtures/typing/retained/msgr-22-5-desktop-prefix-red.log (node test/fixtures/typing/prefix-red.mjs <base> MSGR-22.5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import * as typingModule from '../dist/main/typing.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, bob, entrypoint, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
// MSGR-22.3-DESKTOP: read through the namespace, so this suite still loads on a pre-fix base (no group copy builder there).
const { createTyping, typingShowMs } = typingModule;
const groupPhrase = typingModule.groupPhrase ?? (() => { throw new Error('no group copy builder'); });
const firstName = typingModule.firstName ?? (() => { throw new Error('no group copy builder'); });

const ALICE = 'Alice Liddell', DRAFT = 'Call me when you’re free';
const typingDoc = (action, timestamp, extra = {}) => ({ v: 1, kind: 'typing', action, timestamp, ...extra });

/** Alice's first device paired; Alice's chat holds a draft (its normal preview). */
async function withAlice() {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  await f.call('drafts.set', { ref: await f.ref(ALICE), text: DRAFT });
  await f.settled('draft saved');
  return { f, a1 };
}
/** Every listed row as chats.list answers it (one chats.status snapshot). */
async function rows(f) {
  const s = await f.call('chats.status'), out = [];
  for (let index = 0; index < s.rows; index++) out.push(await f.call('chats.list', { index }));
  return { revision: s.revision, rows: out };
}
const row = async (f, title) => (await rows(f)).rows.find((r) => r.title === title);
/** What changes with a typing signal: the typing revision, the chat list's revision and Alice's row. */
async function seen(f) {
  const list = await rows(f), a = list.rows.find((r) => r.title === ALICE);
  return { typing: f.typing.revision(), list: list.revision, row: { composing: a.composing, draftPreview: a.draftPreview } };
}
/** Alice starts typing; the entry shows and every counter moved exactly once. */
async function started(f, a1) {
  const before = await seen(f);
  await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
  const after = await seen(f);
  assert.equal(after.typing, before.typing + 1, 'one effective change: the entry was added');
  assert.notEqual(after.list, before.list, 'chats.status revision moved, so the renderer refetches the rows');
  assert.deepEqual(after.row, { composing: true, draftPreview: DRAFT }, 'Alice\'s row says typing (the preview is the renderer\'s to swap)');
  return after;
}
/** After a clearing signal: exactly one more change, the row no longer typing, its draft preview intact. */
function clearedOnce(before, after) {
  assert.equal(after.typing, before.typing + 1, 'exactly one effective change');
  assert.notEqual(after.list, before.list, 'the chat list revision moved once for the clear');
  assert.deepEqual(after.row, { composing: false, draftPreview: DRAFT }, 'the normal "Draft: ..." preview is what the row shows again');
}

test('MSGR-22.5 AC2 a repeated started only re-arms its timer: no second change event, the list revision unchanged', async () => {
  const { f, a1 } = await withAlice();
  try {
    const first = await started(f, a1), shown = f.typing.stats().shown;
    f.advance(5_000);
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    assert.equal(f.typing.stats().shown, shown + 1, 'the repeated start was received and applied (re-armed)');
    assert.deepEqual(await seen(f), first, 'pre-fix red anchor: no revision moved for a start of an already shown pair');
    // Re-armed: the original 15 s passes without clearing it; the re-armed one does.
    f.advance(typingShowMs - 5_000);
    assert.equal((await row(f, ALICE)).composing, true, 'still typing 15 s after the FIRST start (the timer was re-armed)');
    f.advance(5_000);
    assert.equal((await row(f, ALICE)).composing, false);
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC2 the controlled clock advanced exactly 15 s with no further signal: the expiry timer\'s own callback clears the entry once', async () => {
  const { f, a1 } = await withAlice();
  try {
    const before = await started(f, a1), expired = f.typing.stats().expired;
    assert.equal(f.advance(typingShowMs - 1), 0, 'nothing fires before 15 s');
    assert.equal((await row(f, ALICE)).composing, true);
    assert.equal(f.advance(1), 1, 'the typing expiry timer fired through its own callback');
    assert.equal(f.typing.stats().expired, expired + 1, 'cleared BY EXPIRY (stats.expired moved)');
    clearedOnce(before, await seen(f));
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC2 an explicit stopped clears the entry at once and cancels its timer (not an expiry)', async () => {
  const { f, a1 } = await withAlice();
  try {
    const before = await started(f, a1), expired = f.typing.stats().expired, timers = f.typingTimers().length;
    f.advance(1);
    await f.deliver([await f.frame(a1, typingDoc('stopped', f.h.clock.now))]);
    assert.equal(f.typingTimers().length, timers - 1, 'the expiry timer was cancelled');
    assert.equal(f.typing.stats().expired, expired, 'cleared by the stop, not by the expiry path');
    clearedOnce(before, await seen(f));
    assert.equal(f.advance(typingShowMs), 0, 'no expiry fires later');
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC2 an incoming text from Alice in that chat clears the entry once', async () => {
  const { f, a1 } = await withAlice();
  try {
    const before = await started(f, a1), expired = f.typing.stats().expired;
    f.advance(1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now, 'on my way'))]);
    assert.equal(f.typing.stats().expired, expired, 'cleared by the message, not by the expiry path');
    clearedOnce(before, await seen(f));
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC6 no cap: 60 typing conversations each hold an entry at once (each one change; all expire together)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const n = 60, shown = f.typing.stats().shown, expired = f.typing.stats().expired;
    // The typing port messages.ts calls after authorize-before-decrypt, for 60 distinct conversations and senders.
    for (let i = 0; i < n; i++) f.typing.received(`conv-${i}`, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 'started', f.h.clock.now);
    assert.equal(f.typing.stats().shown, shown + n);
    assert.equal(f.advance(typingShowMs), n, 'every one of the 60 entries still had its own expiry timer');
    assert.equal(f.typing.stats().expired, expired + n, 'all 60 were present until their own expiry: none refused or evicted by a cap');
    // MSGR-22.5: each add and each expiry is its own effective change.
    assert.equal(f.typing.revision(), 2 * n);
  } finally { await f.cleanup(); }
});

// MSGR-22.3-DESKTOP replaced the interim refusal with routing (below); this kept half pins that a groupId document never
// reaches the sender's 1:1 entry: Alice is NOT a member of the synced group here, so it changes no entry at all.
test('MSGR-22.5 AC7 / MSGR-22.3 regression: a received typing document carrying a groupId never changes the 1:1 entry (a non-member: no entry anywhere)', async () => {
  const { f, a1 } = await withAlice();
  try {
    const list = await rows(f), shown = f.typing.stats().shown;
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now, { groupId: '44444444-4444-4444-8444-444444444444' }))]);
    assert.equal(f.typing.stats().shown, shown, 'pre-fix red anchor: the extra field was ignored and the start applied to Alice\'s 1:1 entry');
    const after = await rows(f);
    assert.equal(after.revision, list.revision, 'the chat list did not change');
    assert.ok(after.rows.every((r) => r.composing !== true), 'no 1:1 row says typing');
    // Control: the same start without a groupId is applied to the sender's 1:1 conversation.
    await started(f, a1);
  } finally { await f.cleanup(); }
});

test('MSGR-22.5 AC8 chats.list carries only the boolean composing: no name, aci or conversation id crosses for it', async () => {
  const { f, a1 } = await withAlice();
  try {
    await started(f, a1);
    for (const r of (await rows(f)).rows) {
      assert.equal(typeof r.composing, 'boolean');
      assert.ok(!JSON.stringify(r).includes(alice), 'no aci in a row');
    }
    assert.deepEqual((await rows(f)).rows.filter((r) => r.composing).map((r) => r.title), [ALICE], 'only Alice\'s direct row');
  } finally { await f.cleanup(); }
});

// ---- MSGR-22.3-DESKTOP: group typing in the chat list, through the production receive path and dispatcher. ----
// "Book club" is the synced group (this account + Bob; `aliceInGroup` adds Alice, who keeps her direct chat). A group typing
// document is written in the producer's field order (docs/content-schema.md typing-started-group), as Android / iOS send it.
// Pre-fix red run retained as fixtures/typing/retained/msgr-22-3-desktop-prefix-red.log (prefix-red.mjs <base> MSGR-22.3).
const GROUP = 'Book club', GROUP_DRAFT = 'see you at 7';
const groupTyping = (action, timestamp, gid = groupId) => `{"v":1,"kind":"typing","action":"${action}","timestamp":${timestamp},"groupId":"${gid}"}`;
/** Alice (a group member with her direct chat) paired; the group row holds a draft (its normal preview). */
async function withGroupAlice() {
  const f = await messagesFixture({ typing: true, aliceInGroup: true }), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  await f.call('drafts.set', { ref: await f.ref(GROUP), text: GROUP_DRAFT });
  await f.settled('group draft saved');
  return { f, a1 };
}
/** The group row and Alice's row as chats.list answers them, plus the revisions. */
async function groupSeen(f) {
  const list = await rows(f), g = list.rows.find((r) => r.title === GROUP), a = list.rows.find((r) => r.title === ALICE);
  return { typing: f.typing.revision(), list: list.revision, group: { composing: g.composing, composingPhrase: g.composingPhrase, draftPreview: g.draftPreview },
    alice: { composing: a.composing, composingPhrase: a.composingPhrase } };
}
const groupIdle = { composing: false, composingPhrase: '', draftPreview: GROUP_DRAFT };
const aliceIdle = { composing: false, composingPhrase: '' };
/** Alice starts typing in the group (a 1:1 envelope naming it); only the group row says so. */
async function groupStarted(f, a1) {
  const before = await groupSeen(f);
  await f.deliver([await f.frame(a1, groupTyping('started', f.h.clock.now))]);
  const after = await groupSeen(f);
  assert.equal(after.typing, before.typing + 1, 'one effective change');
  assert.notEqual(after.list, before.list);
  assert.deepEqual(after.group, { composing: true, composingPhrase: 'Alice is typing', draftPreview: GROUP_DRAFT }, 'pre-fix red anchor: the groupId typing was refused');
  assert.deepEqual(after.alice, aliceIdle, 'AC5: never Alice\'s 1:1 row');
  return after;
}
function groupClearedOnce(before, after) {
  assert.equal(after.typing, before.typing + 1, 'exactly one effective change');
  assert.notEqual(after.list, before.list, 'the chat list revision moved once for the clear');
  assert.deepEqual([after.group, after.alice], [groupIdle, aliceIdle], 'the group row\'s normal "Draft: ..." preview is what it shows again');
}

test('MSGR-22.3 AC5 a known group\'s groupId typing from Alice lights ONLY the group row ("Alice is typing"), never her 1:1 row; typing.status answers the same phrase', async () => {
  const { f, a1 } = await withGroupAlice();
  try {
    await groupStarted(f, a1);
    assert.deepEqual(await f.call('typing.status', { ref: await f.ref(GROUP) }), { schemaVersion: 1, active: true, phrase: 'Alice is typing' }, 'one builder, both surfaces');
    assert.deepEqual(await f.call('typing.status', { ref: await f.ref(ALICE) }), { schemaVersion: 1, active: false, phrase: '' });
    for (const r of (await rows(f)).rows) assert.ok(!JSON.stringify(r).includes(alice) && !JSON.stringify(r).includes(groupId), 'no aci or group id in a row');
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC1 a typing with an unknown groupId changes no entry: no revision moves, no row composes', async () => {
  const { f, a1 } = await withGroupAlice();
  try {
    const before = await groupSeen(f), shown = f.typing.stats().shown;
    await f.deliver([await f.frame(a1, groupTyping('started', f.h.clock.now, '99999999-9999-4999-8999-999999999999'))]);
    assert.equal(f.typing.stats().shown, shown, 'nothing applied');
    assert.deepEqual(await groupSeen(f), before);
    // Control: the same start naming the synced group is applied, so it was the unknown id that was ignored.
    await groupStarted(f, a1);
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 clear by an explicit stopped carrying the groupId: the entry clears once, its timer cancelled (not an expiry)', async () => {
  const { f, a1 } = await withGroupAlice();
  try {
    const before = await groupStarted(f, a1), expired = f.typing.stats().expired, timers = f.typingTimers().length;
    f.advance(1);
    await f.deliver([await f.frame(a1, groupTyping('stopped', f.h.clock.now))]);
    assert.equal(f.typingTimers().length, timers - 1, 'the expiry timer was cancelled');
    assert.equal(f.typing.stats().expired, expired);
    groupClearedOnce(before, await groupSeen(f));
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 clear by the controlled clock advanced 15 s: the expiry timer\'s own callback clears the group entry once', async () => {
  const { f, a1 } = await withGroupAlice();
  try {
    const before = await groupStarted(f, a1), expired = f.typing.stats().expired;
    assert.equal(f.advance(typingShowMs - 1), 0, 'nothing fires before 15 s');
    assert.equal((await groupSeen(f)).group.composing, true);
    assert.equal(f.advance(1), 1, 'the typing expiry timer fired through its own callback');
    assert.equal(f.typing.stats().expired, expired + 1, 'cleared BY EXPIRY');
    groupClearedOnce(before, await groupSeen(f));
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 clear by a message: Bob\'s group-enveloped typing shows, then his group text clears the entry once', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const b1 = f.device(bob, 1), T = f.h.clock.now;
    const groupFrame = async (doc) => messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: f.h.clock.now, content: await b1.groupSeal(groupId, doc), groupId });
    await f.pairWith(b1);
    await f.deliver([await f.frame(b1, await b1.distribution(groupId))]);
    await f.call('drafts.set', { ref: await f.ref(GROUP), text: GROUP_DRAFT }); await f.settled('draft');
    const idle = await groupSeen(f);
    // Inside the group's own envelope (sender key), naming the same group: Bob has no direct chat or name here.
    await f.deliver([await groupFrame(groupTyping('started', T))]);
    const typing = await groupSeen(f);
    assert.deepEqual(typing.group, { composing: true, composingPhrase: 'Someone is typing', draftPreview: GROUP_DRAFT }, 'pre-fix red anchor: refused unsupported');
    assert.equal(typing.typing, idle.typing + 1);
    const expired = f.typing.stats().expired;
    f.advance(1);
    await f.deliver([await groupFrame(textDoc(f.h.clock.now, 'group hello'))]);
    assert.equal(f.typing.stats().expired, expired, 'cleared by the message, not the expiry');
    const after = await groupSeen(f);
    assert.equal(after.typing, typing.typing + 1, 'exactly one effective change');
    assert.deepEqual([after.group.composing, after.group.composingPhrase], [false, '']);
  } finally { await f.cleanup(); }
});

/** MSGR-22.3: a typing service over the harness's chat list with the group ports, names from a fake `names` port. */
function namedTyping(f, names) {
  return createTyping({ now: () => f.h.clock.now, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
    members: () => f.h.chats.members(), mayShow: (acis) => f.h.chats.typingMayShow(acis), mayShowGroups: (ids) => f.h.chats.typingMayShowGroups(ids),
    names: (acis) => new Map(acis.filter((a) => names[a]).map((a) => [a, names[a]])) });
}

test('MSGR-22.3 AC1 the group copy builder through the production dispatcher: one, two, three typers read "Ines is typing", "Ines and Jonas are typing", "3 people are typing" in that order', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const [ines, jonas, mara] = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3'];
    const typing = namedTyping(f, { [ines]: 'Ines Ferreira', [jonas]: 'Jonas Weber', [mara]: 'Mara Okafor' });
    const handlers = chatsBoundary(() => f.h.chats, () => f.h.clock.now, () => 0, () => typing);
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const groupRow = async () => {
      const s = await call('chats.status');
      for (let index = 0; index < s.rows; index++) { const r = await call('chats.list', { index }); if (r.title === GROUP) return { revision: s.revision, r }; }
      throw new Error('no group row');
    };
    const conv = f.h.chats.members().find((m) => m.row.title === GROUP).id, seen = [];
    let last = (await groupRow()).revision;
    for (const [i, aci] of [ines, jonas, mara].entries()) {
      f.advance(1);
      typing.received(conv, aci, 'started', f.h.clock.now);
      const { revision, r } = await groupRow();
      assert.equal(r.composing, true);
      assert.notEqual(revision, last, `typer ${i + 1}: the phrase change moved the revision`);
      last = revision; seen.push(r.composingPhrase);
    }
    assert.deepEqual(seen, ['Ines is typing', 'Ines and Jonas are typing', '3 people are typing']);
    // A name the port does not know reads "Someone"; a repeated start of a shown typer only re-arms (arrival order kept by re-insert).
    assert.equal(groupPhrase([]), '');
    assert.deepEqual([firstName(undefined), firstName('  '), firstName('Ines Ferreira')], ['Someone', 'Someone', 'Ines']);
  } finally { await f.cleanup(); }
});

test('MSGR-22.3 AC4 the switch off (main-side eligibility): a non-empty group entry never composes; on again it does', async () => {
  const { f, a1 } = await withGroupAlice();
  try {
    await groupStarted(f, a1);
    await f.h.phoneSends([events.privacySync(f.h.clock.now + 1, { typingIndicators: false })]); await f.settled('typing off');
    assert.equal(f.typing.stats().shown - f.typing.stats().expired > 0, true, 'the entry is still non-empty');
    assert.deepEqual((await groupSeen(f)).group, groupIdle, 'pre-fix red anchor (control): no group row composes while the switch is off');
    await f.h.phoneSends([events.privacySync(f.h.clock.now + 2, { typingIndicators: true })]); await f.settled('typing on');
    assert.equal((await groupSeen(f)).group.composing, true);
  } finally { await f.cleanup(); }
});

/** MSGR-11.213: a typing service over fake ports whose `mayShow` is counted (no timers fire: the test never advances). */
function countedTyping(members, mayShow) {
  const calls = [];
  const typing = createTyping({ now: () => 1_000, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
    members: () => members, mayShow: (acis) => { calls.push([...acis]); return mayShow(acis); } });
  return { typing, calls };
}
const member = (i, kind = 'direct') => Object.freeze({ id: `conv-${i}`, aci: kind === 'direct' ? `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` : null,
  groupId: kind === 'group' ? `group-${i}` : null, timerSeconds: 0, row: Object.freeze({ ref: String(i).repeat(32).slice(0, 32), title: `P${i}`, kind,
    pinned: false, lastActivityAt: null, unreadCount: 0, mentioned: false, draft: '' }) });

test('MSGR-11.213 N1 rowRefs() asks the eligibility port ONCE for every typing peer, not once per peer; a refused or throwing check fails closed', () => {
  const listed = [member(1), member(2), member(3), member(4), member(5, 'group')];
  const { typing, calls } = countedTyping(listed, (acis) => new Set(acis.filter((a) => a !== listed[1].aci)));
  for (const m of [listed[0], listed[1], listed[2]]) typing.received(m.id, m.aci, 'started', 1_000);
  typing.received(listed[4].id, '00000000-0000-4000-8000-000000000099', 'started', 1_000);
  const refs = typing.rowRefs();
  assert.equal(calls.length, 1, 'pre-fix red anchor: one typingMayLeave per typing peer (3 calls)');
  assert.deepEqual(calls[0], [listed[0].aci, listed[1].aci, listed[2].aci], 'exactly the typing direct peers (no idle peer, no group)');
  assert.deepEqual([...refs], [listed[0].row.ref, listed[2].row.ref], 'only the admitted peers\' rows');
  // Fail closed: a throwing batched check shows nobody; nothing typing asks nothing.
  const failing = countedTyping(listed, () => { throw new Error('unreadable'); });
  failing.typing.received(listed[0].id, listed[0].aci, 'started', 1_000);
  assert.equal(failing.typing.rowRefs().size, 0);
  const idle = countedTyping(listed, () => new Set());
  assert.equal(idle.typing.rowRefs().size, 0);
  assert.equal(idle.calls.length, 0, 'nothing shown: no eligibility read');
});

test('MSGR-11.213 N1 chats.ts typingMayShow admits exactly the peers typingMayLeave admits, over one read', async () => {
  const { f } = await withAlice();
  try {
    const peers = [alice, '00000000-0000-4000-8000-000000000042', 'bad', ` ${alice}`];
    const shown = f.h.chats.typingMayShow(peers);
    assert.deepEqual([...shown], peers.filter((p) => f.h.chats.typingMayLeave(p)));
    assert.deepEqual([...shown], [alice], 'the listed, unblocked direct peer with the switch on; an unknown or malformed aci never');
  } finally { await f.cleanup(); }
});

test('MSGR-11.213 N2 a chats.status poll while someone types builds the chat list ONCE (no separate members() read); composing unchanged', async () => {
  const { f } = await withAlice();
  try {
    const base = f.h.chats, counts = { overview: 0, members: 0, mayShow: 0 };
    const counted = Object.freeze({ ...base, overview: () => { counts.overview++; return base.overview(); },
      members: () => { counts.members++; return base.members(); }, typingMayShow: (acis) => { counts.mayShow++; return base.typingMayShow(acis); } });
    const typing = createTyping({ now: () => f.h.clock.now, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
      members: () => counted.members(), mayShow: (acis) => counted.typingMayShow(acis) });
    const handlers = chatsBoundary(() => counted, () => f.h.clock.now, () => 0, () => typing);
    const a = base.members().find((m) => m.row.title === ALICE);
    const idle = handlers['chats.status']();
    typing.received(a.id, a.aci, 'started', f.h.clock.now);
    counts.overview = 0; counts.members = 0; counts.mayShow = 0;
    const status = handlers['chats.status']();
    assert.deepEqual(counts, { overview: 1, members: 0, mayShow: 1 }, 'pre-fix red anchor: rowRefs() built the list a second time (members() once)');
    assert.notEqual(status.revision, idle.revision, 'the typing change still moves the revision');
    const listed = Array.from({ length: status.rows }, (_, index) => handlers['chats.list']({ index }));
    assert.deepEqual(listed.filter((r) => r.composing).map((r) => r.title), [ALICE]);
    // The standalone path (typing.status / no list given) still reads the list itself.
    assert.equal(typing.rowRefs().size, 1);
    assert.equal(counts.members, 1);
  } finally { await f.cleanup(); }
});

/** MSGR-11.215: a typing service over fake ports whose `names` is counted (every row admitted; no timers fire). */
function namesCounted(members, names) {
  const calls = [];
  const typing = createTyping({ now: () => 1_000, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
    members: () => members, mayShow: (acis) => new Set(acis), mayShowGroups: (ids) => new Set(ids),
    ...(names === undefined ? {} : { names: (acis) => { calls.push([...acis]); return names(acis); } }) });
  return { typing, calls };
}
const typer = (i) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const byTyper = (acis) => new Map(acis.map((a) => [a, `T${a.slice(-2)} Surname`]));
/** Three typing groups (A: 2 typers, B: 1, C: 3) and one typing direct row; arrival order by `at` (the injected clock). */
function typingGroups(names) {
  const listed = [member(1, 'group'), member(2, 'group'), member(3, 'group'), member(4)];
  let now = 1_000;
  const typing = createTyping({ now: () => now, timer: () => () => {}, enabled: () => false, online: () => false, send: async () => false,
    members: () => listed, mayShow: (acis) => new Set(acis), mayShowGroups: (ids) => new Set(ids), names });
  const start = (m, aci) => { now += 1; typing.received(m.id, aci, 'started', now); };
  // A: typer 2 then typer 1 (arrival order is not aci order); B: typer 1 (also typing in A: deduped); C: typers 3..5.
  start(listed[0], typer(2)); start(listed[0], typer(1)); start(listed[1], typer(1));
  for (const i of [3, 4, 5]) start(listed[2], typer(i));
  start(listed[3], listed[3].aci);
  return { listed, typing };
}

test('MSGR-11.215 N1 rowViews() reads names ONCE per call for every admitted 1-2 typer group (the deduped union), not once per group', () => {
  const calls = [];
  const { listed, typing } = typingGroups((acis) => { calls.push([...acis]); return byTyper(acis); });
  const revision = typing.revision();
  const views = typing.rowViews();
  assert.equal(calls.length, 1, 'pre-fix red anchor: one names read (a chats.ts memberNames store read) per typing group (2 calls)');
  assert.deepEqual([...calls[0]].sort(), [typer(1), typer(2)], 'exactly A\'s and B\'s typers, deduped; never C\'s (3+ need no name) or the direct peer');
  assert.deepEqual(Object.fromEntries([...views].map(([ref, phrase]) => [listed.find((m) => m.row.ref === ref).row.title, phrase])),
    { P1: 'T02 and T01 are typing', P2: 'T01 is typing', P3: '3 people are typing', P4: '' }, 'phrases unchanged, arrival order kept');
  assert.equal(typing.revision(), revision, 'a read moves no revision');
  // Nothing needs a name (only a 3+ group): no names read at all.
  const none = namesCounted([member(3, 'group')], byTyper);
  for (const i of [3, 4, 5]) none.typing.received('conv-3', typer(i), 'started', 1_000);
  assert.deepEqual([...none.typing.rowViews().values()], ['3 people are typing']);
  assert.equal(none.calls.length, 0);
});

test('MSGR-11.215 N2 the batched names read keeps every fallback: a throwing port reads "Someone", an absent port the listed direct titles; status() unchanged', () => {
  const throwing = typingGroups(() => { throw new Error('unreadable'); });
  assert.deepEqual([...throwing.typing.rowViews().values()].sort(),
    ['', '3 people are typing', 'Someone and Someone are typing', 'Someone is typing'].sort());
  // Without the port: a typer's listed direct-chat title (P4's peer typing in a group reads "P4").
  const listed = [member(1, 'group'), member(4)];
  const absent = namesCounted(listed);
  absent.typing.received('conv-1', listed[1].aci, 'started', 1_000);
  absent.typing.received('conv-1', typer(9), 'started', 1_000);
  assert.deepEqual([...absent.typing.rowViews()], [[listed[0].row.ref, 'P4 and Someone are typing']]);
  // status() of one group row: one names read for that group's typers.
  const one = namesCounted(listed, byTyper);
  one.typing.received('conv-1', typer(1), 'started', 1_000);
  assert.deepEqual(one.typing.status(listed[0].row.ref), { active: true, phrase: 'T01 is typing' });
  assert.deepEqual(one.calls, [[typer(1)]]);
});
