// MSGR-15.6-DESKTOP: Add members through the PRODUCTION services (groups-add.ts composed inside groups-members.ts over groups-ports.ts,
// the real encrypted store, the production chat list, search history, initial-sync lane and message path), every call through
// security.ts dispatchCapability, with only msgr-server's group routes faked (fixtures/groups/relay.mjs, transcribed from group-store.ts
// patch: adding an aci needs permissions.addMembers and a known account). AC1: the dialog's people (one ref per person across both
// tabs, existing members disabled), Confirm adds each new person once as a member at the stored revision, the groupKey goes only to
// them, and ONE "You added ..." system row is written (never indexed, quoted, edited, reacted to or counted unread). AC2: the stored
// roster decides (admin, or a member while addMembers is `members`); a forged Confirm is refused in main with ZERO requests; a
// revocation stored locally, answered 403 or answered 409 adds nobody. Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountNamespace, accountStateFormat, accountStateRecordId, readAccountState } from '../dist/main/account-sync-reducers.js';
import { blockDecides } from '../dist/main/messages-policy.js';
import { readApplied } from '../dist/main/sync.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { GROUP, add, addDora, addPeople, candidates, chatOf, countConversationReads, countLinkedReads, dora, keysFor, laneLog, local, noticeRows, pick, setStored, word } from './fixtures/groups/add-helpers.mjs';

// Loaded dynamically so the pre-fix base (no groups-add module) still loads this file and each test goes red on its own (fixtures/groups/prefix-red-msgr-15-6.mjs).
const { addRecordId, addedRowText, maxAddRows, mayAdd, readAddRecord, recency } = await import('../dist/main/groups-add.js').catch(() => ({}));
const refused = /capability refused|group refused/;

test('MSGR-15.6 text rules: first names joined as the phone says them; recency on the injected local clock, weeks Monday to Sunday', () => {
  assert.equal(addedRowText(['Mara Okafor']), 'You added Mara');
  assert.equal(addedRowText(['Mara Okafor', 'Jonas Reyes']), 'You added Mara and Jonas');
  assert.equal(addedRowText(['Mara', 'Jonas', 'Dad']), 'You added Mara, Jonas and Dad');
  assert.equal(addedRowText(['', undefined, '  ']), 'You added Unknown, Unknown and Unknown', 'a blank or missing name reads Unknown');
  // Review round 1 (PRRT_kwDOVVY93c7CtGeS): bounded whatever the count or the length of a first word.
  assert.equal(addedRowText(['Mara', 'Jonas', 'Dad', 'Ines']), 'You added Mara, Jonas and 2 others');
  assert.equal(addedRowText(['x'.repeat(5000)]), `You added ${'x'.repeat(64)}`, 'a first name is clamped');
  assert.ok(addedRowText(Array.from({ length: 999 }, () => 'y'.repeat(1024))).length <= 200, 'never near the history notice bound');
  const now = new Date(2027, 0, 15, 8, 15).getTime(); // a Friday
  const at = (d, h = 12) => new Date(2027, 0, d, h).getTime();
  assert.deepEqual([recency(at(15, 1), now), recency(at(14, 23), now), recency(at(11), now), recency(at(10, 23), now), recency(at(4), now), recency(at(3), now), recency(null, now)],
    ['Messaged today', 'Messaged yesterday', 'Messaged this week', 'Messaged last week', 'Messaged last week', 'Messaged a while ago', 'Messaged a while ago']);
  assert.equal(recency(at(15, 23), now), 'Messaged today', 'later today is still today');
  const perms = (addMembers) => ({ addMembers });
  const group = (role, level) => ({ members: [{ aci: 'a', role }], permissions: perms(level) });
  assert.deepEqual([mayAdd(group('admin', 'admins'), 'a'), mayAdd(group('admin', 'members'), 'a'), mayAdd(group('member', 'members'), 'a'), mayAdd(group('member', 'admins'), 'a'),
    mayAdd(group('pending', 'members'), 'a'), mayAdd(group('admin', 'members'), 'someone-else')], [true, true, true, false, false, false]);
});

test('MSGR-15.6 AC1: the dialog\'s people: recent chats newest first, contacts, an existing member disabled, ONE opaque ref per person across both tabs, no aci', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x, local(1));
    await x.f.h.chats.recordConversationActivity('conv-alice', { at: local(0), unreadCount: 0, mentioned: false });
    const ref = await x.ref(GROUP), answer = await candidates(x, ref);
    assert.deepEqual([answer.found, answer.allowed, answer.count], [true, true, answer.rows.length]);
    assert.deepEqual(answer.rows.filter((r) => r.tab === 'recent').map((r) => [r.name, r.line, r.member]),
      [['Alice Liddell', 'Messaged today', false], ['Dora Vance', 'Messaged yesterday', false]], 'direct chats only, newest activity first; never the group, Note to Self or a blocked request');
    const contacts = answer.rows.filter((r) => r.tab === 'contacts');
    assert.deepEqual(contacts.map((r) => [r.line, r.member]).sort(), [['Already in this group', true], ['In your contacts', false], ['In your contacts', false]].sort(),
      'Bob (on the roster) is shown disabled, Alice and Dora are contacts');
    const recentRefs = answer.rows.filter((r) => r.tab === 'recent').map((r) => r.ref);
    for (const r of recentRefs) assert.ok(contacts.some((c) => c.ref === r), 'the SAME ref names a person on both tabs');
    assert.equal(new Set(answer.rows.map((r) => r.ref)).size, 3, 'three people, one ref each');
    for (const r of answer.rows) assert.match(r.ref, /^[0-9a-f]{32}$/);
    for (const secret of [alice, bob, dora, x.own, bookClub]) assert.ok(!JSON.stringify(answer).includes(secret), 'no aci or group id crosses');
    const second = await candidates(x, ref);
    assert.deepEqual(second.rows.map((r) => r.ref), answer.rows.map((r) => r.ref), 'a ref is stable within one launch');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1: Confirm PATCHes the roster plus each new member once, as member, at the stored revision; the key goes only to them; the journal ends', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    const items = laneLog(x), ref = await x.ref(GROUP), before = x.group(bookClub), answer = await candidates(x, ref);
    // Alice picked on Recent chats, Dora on Contacts (one selection across the tabs).
    const done = await add(x, ref, pick(answer, 'recent', 'Alice Liddell'), answer.rows.find((r) => r.tab === 'contacts' && !r.member && r.name !== 'Alice Liddell'));
    await x.settled('added');
    assert.deepEqual(done, word('added', 'You added Alice and Dora'));
    const [patch] = x.relay.used('PATCH');
    assert.equal(x.relay.used('PATCH').length, 1, 'exactly ONE PATCH');
    assert.deepEqual(Object.keys(patch.body), ['revision', 'members']);
    assert.equal(patch.body.revision, before.revision, 'at the stored revision');
    assert.deepEqual(patch.body.members, [...before.members, { aci: alice, role: 'member' }, { aci: dora, role: 'member' }], 'the whole roster plus each new person once, as member');
    const after = x.group(bookClub);
    assert.equal(after.revision, x.relay.groups.get(bookClub).revision, 'applied at the answered revision');
    assert.deepEqual(after.members, patch.body.members);
    assert.deepEqual(items.map((i) => i.peerAci), [alice, dora], 'the key is handed to ONLY the added people (never Bob or this account)');
    for (const i of items) assert.deepEqual(i.doc, { v: 1, kind: 'groupKey', groupId: bookClub, key: after.key, revision: after.revision });
    for (const device of [1, 2]) assert.deepEqual((await keysFor(x, alice, device)).map((d) => d.revision), [after.revision], `Alice's device ${device} got it once`);
    assert.deepEqual(await keysFor(x, bob), [], 'an existing member gets no key');
    assert.equal(readAddRecord(x.f.h.store()), null, 'the journal ended');
    // Already on the roster now: the same people are disabled and a repeated Confirm is stale with no second PATCH.
    const again = await candidates(x, ref);
    assert.ok(again.rows.filter((r) => r.name === 'Alice Liddell').every((r) => r.member && r.line === 'Already in this group'));
    assert.deepEqual(await add(x, ref, pick(answer, 'recent', 'Alice Liddell')), word('stale'));
    assert.equal(x.relay.used('PATCH').length, 1, 'no second PATCH');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1: ONE "You added ..." system row, never indexed, quoted, edited, reacted to or unread; a resume or replay writes no second', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    laneLog(x);
    const ref = await x.ref(GROUP), before = x.group(bookClub), answer = await candidates(x, ref);
    await add(x, ref, pick(answer, 'recent', 'Alice Liddell'), pick(answer, 'recent', 'Dora Vance'));
    await x.settled('added');
    const rows = await x.f.transcript(GROUP);
    assert.deepEqual(rows.filter((r) => r.kind === 'system').map((r) => r.text), ['You added Alice and Dora'], 'exactly one system row on the production messages.list');
    const system = rows.find((r) => r.kind === 'system');
    assert.deepEqual([system.quotable, system.editable, system.outgoing], [false, false, false]);
    const [notice] = noticeRows(x), chat = chatOf(x);
    assert.equal(notice.id, `system-added:${bookClub}:${before.revision + 1}`, 'a deterministic id');
    assert.equal(notice.text, '', 'the sentence is no message text');
    assert.equal(x.f.h.search.quotable(chat.row.ref, notice.messageRef), null, 'not quotable');
    assert.equal(await x.f.h.search.editMessage(chat.id, notice.id, 'You added Mallory', x.f.h.clock.now + 1, false), false, 'not editable');
    assert.equal(await x.f.h.search.reactToMessage(chat.id, notice.id, x.own, '👍', x.f.h.clock.now), 'refused', 'not reactable');
    for (const term of ['added', 'you', 'alice', 'dora']) assert.deepEqual(x.f.h.search.query(term), [], `"${term}" finds nothing: never indexed`);
    const listed = await x.f.call('chats.status'); let unread = null;
    for (let index = 0; index < listed.rows; index++) { const r = await x.f.call('chats.list', { index }); if (r.title === GROUP) unread = r.unreadCount; }
    assert.equal(unread, 0, 'no unread');
    assert.equal(await x.members.resume(), null, 'nothing journalled: nothing to settle');
    await x.settled('resumed');
    assert.equal(noticeRows(x).length, 1, 'still one');
    for (const r of x.f.h.requests) assert.ok(!String(r.body ?? '').includes('You added'), `${r.method} ${r.path}: the row never leaves this computer`);
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1: existing members are disabled and never re-added; an unknown, duplicate, own or now-blocked ref refuses the call whole before any request', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    const ref = await x.ref(GROUP), answer = await candidates(x, ref), net = x.f.h.requests.length;
    const bobRow = answer.rows.find((r) => r.member), aliceRow = pick(answer, 'recent', 'Alice Liddell');
    assert.deepEqual(await add(x, ref, bobRow), word('stale'), 'a person already on the roster is stale, never PATCHed');
    assert.deepEqual(await add(x, ref, aliceRow, bobRow), word('stale'), 'with a new person beside them too: nobody is added');
    assert.equal(x.relay.used('PATCH').length, 0);
    const fake = { ref: 'f'.repeat(32) };
    await assert.rejects(add(x, ref, aliceRow, fake), refused, 'an unknown ref refuses the whole call');
    await assert.rejects(x.call('groups.addMembers', { ref, refs: `${aliceRow.ref} ${aliceRow.ref}` }), refused, 'a duplicate ref');
    await assert.rejects(x.call('groups.addMembers', { ref, refs: alice }), refused, 'an aci is not a ref');
    // A person this account has since blocked is no longer offered: the ref the dialog held refuses.
    const store = x.f.h.store(), applied = readApplied(store);
    await store.put('profile', 'linked-state', { ...applied, conversations: applied.conversations.map((c) => (c.id === 'conv-alice' ? { ...c, blocked: true } : c)) });
    await assert.rejects(add(x, ref, aliceRow), refused, 'now blocked');
    const after = await candidates(x, ref);
    assert.ok(!after.rows.some((r) => r.name === 'Alice Liddell' && r.tab === 'recent'), 'a blocked person is not offered under Recent chats');
    assert.equal(x.relay.used('PATCH').length, 0, 'nothing ever reached the relay');
    assert.equal(x.f.h.requests.length, net, 'zero requests');
    assert.equal(readAddRecord(store), null, 'nothing journalled');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 failures are distinct: 403 forbidden, 400 invalid, 409 stale (one authenticated re-GET) apply nothing, write no row and send no key', async () => {
  for (const [mode, state] of [['forbidden', 'forbidden'], ['invalid', 'invalid']]) {
    const x = await groupsFixture();
    try {
      const items = laneLog(x), ref = await x.ref(GROUP), before = x.group(bookClub), answer = await candidates(x, ref);
      x.relay.mode.patch = mode;
      assert.deepEqual(await add(x, ref, pick(answer, 'recent', 'Alice Liddell')), word(state), mode);
      await x.settled(mode);
      assert.deepEqual(x.group(bookClub), before, `${mode}: nothing applied`);
      assert.deepEqual([noticeRows(x).length, items.length, readAddRecord(x.f.h.store())], [0, 0, null], `${mode}: no row, no key, journal cleared`);
    } finally { await x.cleanup(); }
  }
  const x = await groupsFixture();
  try {
    const items = laneLog(x), ref = await x.ref(GROUP), stored = x.group(bookClub).revision, answer = await candidates(x, ref);
    x.relay.groups.get(bookClub).revision = stored + 1; // another admin changed the group meanwhile
    assert.deepEqual(await add(x, ref, pick(answer, 'recent', 'Alice Liddell')), word('stale'));
    await x.settled('stale');
    assert.equal(x.relay.used('GET').length, 1, 'exactly one re-read');
    assert.deepEqual([x.group(bookClub).revision, x.group(bookClub).members.some((m) => m.aci === alice)], [stored + 1, false], 'the server\'s record, never the attempted add');
    assert.deepEqual([noticeRows(x).length, items.length, readAddRecord(x.f.h.store())], [0, 0, null]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1 offline: a lost answer keeps the journal; resume() applies a committed add once (one row, one key) and a refused one adds nothing', async () => {
  const x = await groupsFixture();
  try {
    const items = laneLog(x), ref = await x.ref(GROUP), before = x.group(bookClub), answer = await candidates(x, ref), aliceRow = pick(answer, 'recent', 'Alice Liddell');
    x.relay.mode.patch = 'lost';
    assert.deepEqual(await add(x, ref, aliceRow), word('offline'));
    assert.deepEqual(readAddRecord(x.f.h.store()), { format: 'msgr-group-add/1', groupId: bookClub, revision: before.revision, added: [alice] }, 'journalled before the PATCH, kept on no answer');
    assert.deepEqual([x.group(bookClub).revision, noticeRows(x).length, items.length], [before.revision, 0, 0], 'nothing applied, written or sent yet');
    // The server committed it after all (a lost ANSWER): the next authenticated connect settles it from ONE GET.
    x.relay.mode.patch = 'ok';
    const g = x.relay.groups.get(bookClub);
    g.members = [...g.members, { aci: alice, role: 'member' }]; g.revision += 1;
    assert.equal(await x.members.resume(), null, 'no leave journalled; the add is settled beside it');
    await x.settled('resumed');
    assert.equal(x.relay.used('GET').length, 1);
    assert.deepEqual(x.group(bookClub).members.filter((m) => m.aci === alice), [{ aci: alice, role: 'member' }], 'applied once');
    assert.deepEqual([noticeRows(x).map((n) => n.id), items.map((i) => i.peerAci), readAddRecord(x.f.h.store())], [[`system-added:${bookClub}:${before.revision + 1}`], [alice], null]);
    await x.members.resume(); await x.settled('resumed again');
    assert.deepEqual([noticeRows(x).length, items.length], [1, 1], 'a second resume changes nothing');
  } finally { await x.cleanup(); }
  const y = await groupsFixture();
  try {
    const items = laneLog(y), ref = await y.ref(GROUP), before = y.group(bookClub), answer = await candidates(y, ref);
    y.relay.mode.patch = 'lost';
    await add(y, ref, pick(answer, 'recent', 'Alice Liddell'));
    y.relay.mode.patch = 'ok';
    await y.members.resume(); await y.settled('refused resume');
    assert.deepEqual([y.group(bookClub), noticeRows(y).length, items.length, readAddRecord(y.f.h.store())], [before, 0, 0, null], 'the record never listed her: the journal ends, nothing is added');
  } finally { await y.cleanup(); }
});

test('MSGR-15.6 review (PRRT_kwDOVVY93c7CtGeS): long names keep the "You added ..." row within the history bound; the key reaches every added person and the journal ends', async () => {
  const x = await groupsFixture();
  try {
    const titles = ['A', 'B', 'C', 'D', 'E'].map((c) => c.repeat(1000)), acis = await addPeople(x, titles);
    const items = laneLog(x), ref = await x.ref(GROUP), answer = await candidates(x, ref);
    const expected = `You added ${'A'.repeat(64)}, ${'B'.repeat(64)} and 3 others`;
    assert.deepEqual(await add(x, ref, ...titles.map((t) => pick(answer, 'recent', t))), word('added', expected));
    await x.settled('long names');
    assert.deepEqual(noticeRows(x).map((n) => n.notice), [expected], 'ONE bounded row');
    assert.deepEqual(items.map((i) => i.peerAci), acis, 'the key is handed to every added person');
    assert.equal(readAddRecord(x.f.h.store()), null, 'the journal ended');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 review (PRRT_kwDOVVY93c7CtGeS): a history write that fails never blocks the key hand-off or the journal; the next add goes through', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    const items = laneLog(x), ref = await x.ref(GROUP), answer = await candidates(x, ref);
    x.dialog.history = { recordMessageHistory: async () => { throw new Error('history refused'); } };
    assert.deepEqual(await add(x, ref, pick(answer, 'recent', 'Alice Liddell')), word('added', 'You added Alice'));
    await x.settled('history refused');
    assert.deepEqual([items.map((i) => i.peerAci), readAddRecord(x.f.h.store()), noticeRows(x).length], [[alice], null, 0], 'key handed over, journal ended, no row');
    x.dialog.history = null;
    assert.deepEqual(await add(x, ref, pick(answer, 'recent', 'Dora Vance')), word('added', 'You added Dora'), 'not held by a stuck journal');
    await x.settled('next add');
    assert.deepEqual(items.map((i) => i.peerAci), [alice, dora]);
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 review (PRRT_kwDOVVY93c7CtGeV): the dialog\'s people cost a constant number of linked-state reads however many people there are', async () => {
  const reads = async (n) => {
    const x = await groupsFixture();
    try {
      await addPeople(x, Array.from({ length: n }, (_, i) => `Person ${i}`));
      const ref = await x.ref(GROUP), counter = countLinkedReads(x);
      const answer = await candidates(x, ref);
      assert.equal(answer.rows.filter((r) => r.tab === 'recent' && r.name.startsWith('Person ')).length, n, `${n}: every person offered`);
      return counter.n;
    } finally { await x.cleanup(); }
  };
  const few = await reads(2), many = await reads(40);
  assert.ok(few > 0, 'the counter sees the reads');
  assert.equal(many, few, `40 people read the linked state as often as 2 (${many} vs ${few})`);
});

test('MSGR-15.6: a journal that cannot be settled holds a new add (`unavailable`, no second PATCH); an off-schema journal fails closed and is never overwritten', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), answer = await candidates(x, ref), aliceRow = pick(answer, 'recent', 'Alice Liddell');
    x.relay.mode.patch = 'lost';
    assert.equal((await add(x, ref, aliceRow)).state, 'offline');
    x.relay.mode.get = 'down';
    assert.deepEqual(await add(x, ref, aliceRow), word('unavailable'), 'the pending add cannot be read back');
    assert.equal(x.relay.used('PATCH').length, 1, 'no second PATCH');
    assert.notEqual(readAddRecord(x.f.h.store()), null, 'still journalled');
    x.relay.mode.get = 'ok'; x.relay.mode.patch = 'ok';
    assert.equal((await add(x, ref, aliceRow)).state, 'added', 'once the GET answers (the add never landed) the journal ends and the retry goes through');
    await x.settled('retried');
    assert.equal(x.relay.used('PATCH').length, 2);
    const store = x.f.h.store(), garbage = { format: 'msgr-group-add/9', groupId: 'nope' };
    await store.put('inbox', addRecordId, garbage);
    assert.throws(() => readAddRecord(store), /unreadable/);
    assert.deepEqual(await add(x, ref, aliceRow), word('unavailable'), 'fails closed');
    assert.deepEqual(store.get('inbox', addRecordId), garbage, 'never overwritten');
    assert.equal(await x.members.resume(), null, 'resume leaves it alone');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC1: a message lane that is down answers unavailable before any request; a roster past the cap is invalid with no request', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), answer = await candidates(x, ref), aliceRow = pick(answer, 'recent', 'Alice Liddell'), net = x.f.h.requests.length;
    x.dialog.laneDown = true;
    assert.deepEqual(await add(x, ref, aliceRow), word('unavailable'));
    x.dialog.laneDown = false;
    const filler = Array.from({ length: 998 }, (_, i) => ({ aci: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'member' }));
    await setStored(x, (g) => ({ members: [...g.members, ...filler] })); // 1000 members: one more fits no more
    assert.equal(x.group(bookClub).members.length, 1000);
    assert.deepEqual(await add(x, ref, aliceRow), word('invalid'));
    assert.equal(x.f.h.requests.length, net, 'neither reached the network');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2: `add` follows role x addMembers level (admin, member at `members`, member at `admins`, pending); an unlisted chat is not found', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref(GROUP), read = async () => (await x.call('groups.members', { ref, stamp: '' }));
    let first = await read();
    assert.deepEqual([first.manage, first.add], [true, true], 'admin at members');
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    first = await read();
    assert.deepEqual([first.manage, first.add], [true, true], 'an admin may always add');
    await x.bookClubRole('member');
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'members' } }));
    first = await read();
    assert.deepEqual([first.manage, first.add], [false, true], 'a member while addMembers is members');
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    first = await read();
    assert.deepEqual([first.manage, first.add], [false, false], 'a member under admins-only');
    await setStored(x, (g) => ({ members: g.members.map((m) => (m.aci === x.own ? { ...m, role: 'pending' } : m)), permissions: { ...g.permissions, addMembers: 'members' } }));
    first = await read();
    assert.deepEqual([first.found, first.add], [true, false], 'a pending member never');
    assert.deepEqual(await x.call('groups.members', { ref: 'f'.repeat(32), stamp: '' }), { schemaVersion: 1, found: false, count: 0, manage: false, add: false, levels: '', stamp: '', rows: [] });
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2: a forged groups.addMembers by a member under admins-only (and a pending member) answers forbidden with ZERO network calls; candidates answer allowed false with no names', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    await addDora(x);
    const items = laneLog(x), ref = await x.ref(GROUP), answer = await candidates(x, ref), before = x.group(bookClub);
    assert.equal(answer.allowed, true, 'allowed while addMembers is members');
    const people = [pick(answer, 'recent', 'Alice Liddell'), pick(answer, 'recent', 'Dora Vance')];
    for (const [name, change] of [['admins-only', (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } })],
      ['pending', (g) => ({ members: g.members.map((m) => (m.aci === x.own ? { ...m, role: 'pending' } : m)) })]]) {
      await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'members' }, ...change(g) }));
      const net = x.f.h.requests.length;
      assert.deepEqual(await add(x, ref, ...people), word('forbidden'), name);
      assert.deepEqual(await add(x, ref, { ref: 'f'.repeat(32) }), word('forbidden'), `${name}: a forged ref from a caller who may not add is forbidden first`);
      assert.deepEqual(await candidates(x, ref), { schemaVersion: 1, found: true, allowed: false, count: 0, rows: [] }, `${name}: no contact names leave`);
      await x.settled(name);
      assert.equal(x.f.h.requests.length - net, 0, `${name}: ZERO network calls (no GET, no PATCH)`);
      assert.deepEqual([x.relay.used('PATCH'), items, noticeRows(x), readAddRecord(x.f.h.store())], [[], [], [], null], `${name}: nothing sent, queued, written or journalled`);
    }
    assert.equal(x.relay.groups.get(bookClub).revision, before.revision, 'the server\'s group never moved');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2: a revocation stored after the dialog opened refuses Confirm with zero requests; a server-side one answers 403 / 409 and adds nobody', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const items = laneLog(x), ref = await x.ref(GROUP), answer = await candidates(x, ref), aliceRow = pick(answer, 'recent', 'Alice Liddell');
    assert.equal(answer.allowed, true);
    // (1) stored here between candidates and Confirm: the Confirm-time re-read of the STORED roster decides, not the dialog's snapshot.
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } }));
    const net = x.f.h.requests.length;
    assert.deepEqual(await add(x, ref, aliceRow), word('forbidden'));
    assert.equal(x.f.h.requests.length, net, 'zero requests');
    // (2) the server revoked it, this computer has not seen it: the relay's 403.
    await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'members' } }));
    x.relay.groups.get(bookClub).permissions = { ...x.relay.groups.get(bookClub).permissions, addMembers: 'admins' };
    const before = x.group(bookClub);
    assert.deepEqual(await add(x, ref, aliceRow), word('forbidden'));
    await x.settled('403');
    assert.deepEqual([x.group(bookClub), noticeRows(x).length, items.length, readAddRecord(x.f.h.store())], [before, 0, 0, null], '403: nothing applied, no row, no key, journal cleared');
    // (3) the revocation came with a revision bump (the permission PATCH): the 409's ONE authenticated re-GET learns it; still nobody added.
    x.relay.groups.get(bookClub).revision += 1;
    assert.deepEqual(await add(x, ref, aliceRow), word('stale'));
    await x.settled('409');
    assert.deepEqual([x.group(bookClub).members.some((m) => m.aci === alice), x.group(bookClub).permissions.addMembers, noticeRows(x).length, items.length], [false, 'admins', 0, 0]);
    assert.deepEqual([(await x.call('groups.members', { ref, stamp: '' })).add, (await candidates(x, ref)).allowed], [false, false], 'and the dialog now says so');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 N1: the disband wipe clears a group-add journal naming the disbanded group, and resume() asks the relay nothing after it', async () => {
  const x = await groupsFixture();
  try {
    const store = x.f.h.store(), ref = await x.ref(GROUP), before = x.group(bookClub), answer = await candidates(x, ref);
    x.relay.mode.patch = 'lost';
    assert.equal((await add(x, ref, pick(answer, 'recent', 'Alice Liddell'))).state, 'offline');
    assert.deepEqual(readAddRecord(store), { format: 'msgr-group-add/1', groupId: bookClub, revision: before.revision, added: [alice] }, 'journalled, kept on no answer');
    assert.equal(await x.f.groupWipe.wipe(bookClub), 'wiped');
    assert.equal(readAddRecord(store), null, 'the journal naming the wiped group is gone');
    assert.equal(store.get('inbox', 'group-add'), null);
    const gets = x.relay.used('GET').length;
    assert.equal(await x.members.resume(), null, 'nothing to settle');
    await x.settled('resumed after the wipe');
    assert.equal(x.relay.used('GET').length, gets, 'resume asked the relay nothing');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 control: a group-add journal naming ANOTHER group survives the disbanded group\'s wipe', async () => {
  const y = await groupsFixture();
  try {
    const store = y.f.h.store(), other = { format: 'msgr-group-add/1', groupId: '0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00', revision: 1, added: [alice] };
    await store.put('inbox', 'group-add', other);
    assert.equal(await y.f.groupWipe.wipe(bookClub), 'wiped');
    assert.deepEqual(store.get('inbox', 'group-add'), other);
  } finally { await y.cleanup(); }
});

test('MSGR-11.247 N2: the block check is linear in the conversations, not people x conversations', async () => {
  const x = await groupsFixture();
  try {
    await addPeople(x, Array.from({ length: 40 }, (_, i) => `Person ${i}`));
    const ref = await x.ref(GROUP), counter = countConversationReads(x), length = readApplied(x.f.h.store()).conversations.length;
    const answer = await candidates(x, ref);
    assert.equal(answer.rows.filter((r) => r.tab === 'recent' && r.name.startsWith('Person ')).length, 40, 'every person offered');
    assert.ok(counter.n > 0, 'the counter sees the reads');
    assert.ok(counter.n <= 3 * length, `${counter.n} conversation reads for ${length} conversations and 40 people`);
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 N2 cap: the cap comes before the work, so only the people the dialog offers are asked about (the shots read)', async () => {
  const x = await groupsFixture();
  try {
    // Unpadded names sort as the conversation ids do, so both tabs drop the same last few people.
    const total = maxAddRows + 5;
    await addPeople(x, Array.from({ length: total }, (_, i) => `Person ${i}`));
    const asked = [];
    x.dialog.shots = { allowsShots: (list) => { asked.push([...list]); return new Set(); } };
    const ref = await x.ref(GROUP), answer = await candidates(x, ref), offered = new Set(answer.rows.map((r) => r.ref));
    const persons = new Set(answer.rows.filter((r) => r.name.startsWith('Person ')).map((r) => r.ref));
    assert.equal(answer.rows.filter((r) => r.tab === 'recent').length, maxAddRows, 'Recent chats is capped, as before');
    assert.ok(persons.size < total, `the cap dropped someone (${persons.size} of ${total} offered)`);
    assert.equal(asked.length, 1, 'ONE shots read');
    assert.equal(asked[0].length, offered.size, 'asked about exactly the people offered, nobody the cap dropped');
  } finally { await x.cleanup(); }
});

test('MSGR-11.247 control: the block decisions are the shared rule\'s (the account state\'s key decides when it exists, else the conversation flag)', async () => {
  const x = await groupsFixture();
  try {
    const store = x.f.h.store(), ref = await x.ref(GROUP);
    for (const [flag, key] of [[false, undefined], [true, undefined], [true, '0'], [false, '1'], [false, '0']]) {
      const a = readApplied(store);
      await store.put('profile', 'linked-state', { ...a, conversations: a.conversations.map((c) => (c.id === 'conv-alice' ? { ...c, blocked: flag } : c)) });
      const versions = { ...readAccountState(store).versions };
      if (key === undefined) delete versions[`block:${alice}`]; else versions[`block:${alice}`] = [1, key];
      await store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions });
      const offered = !blockDecides(readAccountState(store).versions, readApplied(store).conversations, alice);
      const rows = (await candidates(x, ref)).rows.filter((r) => r.name === 'Alice Liddell');
      assert.deepEqual(rows.map((r) => r.tab).sort(), offered ? ['contacts', 'recent'] : [], `flag ${flag}, key ${key}`);
    }
  } finally { await x.cleanup(); }
});
