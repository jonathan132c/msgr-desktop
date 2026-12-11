// MSGR-23.10-DESKTOP (tests named MSGR-23.10 AC2 / AC3): the group audience listing in the MAIN process, through the production
// dispatcher (stories.groupAudiences / stories.groupAudience) over story-groups.ts and the real chat list + synced group state
// (fixtures/stories/post-harness.mjs groupPost). The measured row height is test/workspace-layout.test.mjs's (Electron), the rendered
// row test/story-groups-ui.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readApplied } from '../dist/main/sync.js';
import { storiesResponseOk } from '../dist/main/stories-security.js';
import { createStoryGroups } from '../dist/main/story-groups.js';
import { vector } from './fixtures/sync/phone.mjs';
import { extraMemberAcis } from './fixtures/messages/harness.mjs';
import { alice, bob, groupId, groupPost, movingDay } from './fixtures/stories/post-harness.mjs';

// Read through the namespace, so this suite loads on a pre-fix base (no group boundary) and fails there on its assertions.
const boundaryModule = await import('../dist/main/story-groups-boundary.js').catch(() => ({}));
const refShape = /^group-[0-9a-f]{32}$/;

test('MSGR-23.10 AC2: the group row reads Tenants Union / Group story · 23 members', async () => {
  const t = await groupPost();
  try {
    const rows = await t.groupRows();
    assert.deepEqual(rows.map(({ name, meta }) => ({ name, meta })), [{ name: 'Tenants Union', meta: 'Group story · 23 members' }]);
    // 23 = the synced roster's non-pending members (own + Bob + 21); the one pending member is not counted. The same rule groups.ts reads.
    const roster = readApplied(t.f.h.store()).groups.find((g) => g.groupId === groupId).members;
    assert.equal(roster.length, 24); assert.equal(roster.filter((m) => m.role === 'pending').length, 1);
    assert.equal(roster.filter((m) => m.role !== 'pending').length, 23);
    // The ref is opaque: 'group-' + 32 hex, never the group id, and no capability answer holds the group id or an aci.
    assert.match(rows[0].ref, refShape);
    for (const { json } of t.log) for (const secret of [groupId, groupId.replaceAll('-', ''), bob, alice, ...extraMemberAcis(3)]) assert.equal(json.includes(secret), false, `no ${secret} in an answer`);
    // The shapes the dispatcher enforces are the ones these answers meet.
    const head = await t.call('stories.groupAudiences'), row = await t.call('stories.groupAudience', { index: 0 });
    assert.equal(head.count, 1); assert.equal(storiesResponseOk('stories.groupAudience', row), true);
    assert.deepEqual(await t.call('stories.groupAudience', { index: 1 }), { schemaVersion: 1, found: false, ref: '', name: '', meta: '' });
    await assert.rejects(t.call('stories.groupAudience', { index: 0.5 }), /capability refused/, 'a non-integer index is refused whole');
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC2: the count follows the synced roster; a one-member group reads "1 member"', async () => {
  const t = await groupPost({ extraMembers: 3 });
  try {
    assert.equal((await t.groupRows())[0].meta, 'Group story · 5 members');
    await t.resync((s) => { for (const g of s.groups) if (g.groupId === groupId) g.members.push({ aci: '00000000-0000-4000-8000-0000000000aa', role: 'member' }); });
    assert.equal((await t.groupRows())[0].meta, 'Group story · 6 members', 'a member added by a newer sync is counted');
    await t.resync((s) => { for (const g of s.groups) if (g.groupId === groupId) g.members = g.members.filter((m) => m.aci === t.f.h.ctx.aci); });
    assert.equal((await t.groupRows())[0].meta, 'Group story · 1 member');
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC2: a pending, left or blocked group and a direct chat are not listed', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    assert.deepEqual((await t.groupRows()).map((r) => r.name), ['Tenants Union'], 'the direct chats and Note to Self are not groups');
    await t.resync((s) => { for (const g of s.groups) for (const m of g.members) if (m.aci === t.f.h.ctx.aci) m.role = 'pending'; });
    assert.deepEqual(await t.groupRows(), [], 'this account\'s own membership is pending');
    await t.resync(() => {});
    assert.equal((await t.groupRows()).length, 1);
    await t.resync((s) => { for (const g of s.groups) g.members = g.members.filter((m) => m.aci !== t.f.h.ctx.aci); });
    assert.deepEqual(await t.groupRows(), [], 'a group this account left');
    await t.resync((s) => { for (const c of s.conversations) if (c.groupId === groupId) c.blocked = true; });
    assert.deepEqual(await t.groupRows(), [], 'a blocked group conversation');
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC2: a ref from another launch resolves to nothing; the boundary answers empty without a service', async () => {
  const t = await groupPost({ extraMembers: 2 });
  try {
    const [row] = await t.groupRows();
    assert.deepEqual(t.service.resolve(row.ref), { groupId });
    assert.equal(t.service.resolve(`group-${'0'.repeat(32)}`), null);
    for (const bad of ['', 'my-story', row.ref.slice(6), row.ref.toUpperCase(), groupId]) assert.equal(t.service.resolve(bad), null, `${bad} is no ref`);
    t.relaunchServices();
    assert.equal(t.service.resolve(row.ref), null, 'a per-launch key: the old ref is stale');
    const empty = boundaryModule.storyGroupsBoundary(() => null);
    assert.deepEqual(empty['stories.groupAudiences']({}), { schemaVersion: 1, count: 0, revision: 0 });
    assert.deepEqual(empty['stories.groupAudience']({ index: 0 }), { schemaVersion: 1, found: false, ref: '', name: '', meta: '' });
  } finally { await t.f.cleanup(); }
});

test('MSGR-23.10 AC3: no log line contains a group name, message content, a group id, an aci, a ref or sealed bytes', async () => {
  const t = await groupPost({ extraMembers: 2 });
  const lines = [], saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args) => { lines.push(args.map(String).join(' ')); return true; };
  const bodies = [];
  try {
    const [row] = await t.groupRows();
    Object.assign(console, { log: capture, info: capture, warn: capture, error: capture, debug: capture });
    process.stdout.write = capture; process.stderr.write = capture;
    let outcome;
    try {
      await t.groupRows();                                            // listing
      outcome = [(await t.postTo(row.ref)).state];                    // a post that lands
      t.refuseGroup.status = 503;
      outcome.push((await t.postTo(row.ref, { ...movingDay, text: 'Another one' })).state);   // a post that fails
      outcome.push((await t.postTo(`group-${'0'.repeat(32)}`)).state);                       // a refused one
      console.log('positive control', row.name ?? 'Tenants Union');
    } finally {
      Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
      process.stdout.write = saved.out; process.stderr.write = saved.err;
    }
    assert.deepEqual(outcome, ['posted', 'failed', 'refused']);
    for (const p of t.groupPuts()) for (const m of p.body.messages) bodies.push(m.content);
    assert.ok(bodies.length > 0);
    const secrets = ['Tenants Union', movingDay.text, 'Another one', groupId, groupId.replaceAll('-', ''), row.ref, bob, alice, t.f.h.ctx.aci, ...extraMemberAcis(2), ...bodies];
    const control = lines.filter((l) => l.includes('Tenants Union'));
    assert.equal(control.length, 1, 'the positive control is caught by the capture (the guard is not vacuous)');
    const rest = lines.filter((l) => !l.startsWith('positive control'));
    for (const secret of secrets) assert.equal(rest.some((l) => l.includes(secret)), false, `no log line holds ${secret.slice(0, 24)}`);
    assert.deepEqual(rest, [], 'nothing at all is logged by listing, a post, a failure or a refusal');
  } finally { await t.f.cleanup(); }
});

// MSGR-11.244-DESKTOP nit 2: groups() / resolve() cost reads of the synced groups and conversations proportional to the group count, not
// chats x groups, and resolve() stops at the first matching listed chat without building any later group's meta. Measured by counting
// reads through Proxy-wrapped linked-state arrays and chat members (deterministic, never timing), over the production createStoryGroups.
const own = '00000000-0000-4000-8000-0000000000ff', G = 60;
const fnv = (text) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };
const idOf = (i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`;
const numeric = (prop) => typeof prop === 'string' && /^\d+$/.test(prop);
/** A linked-state record with `count` synced groups (own + two members; `change(i, group, conversation)` edits one) and their conversations. */
function linkedRecord(count, change = () => {}) {
  const snapshot = JSON.parse(vector.snapshot), groupBase = snapshot.groups[0], conversationBase = snapshot.conversations.find((c) => c.kind === 'group');
  const groups = [], conversations = [];
  for (let i = 0; i < count; i++) {
    const group = { ...structuredClone(groupBase), groupId: idOf(i), members: [{ aci: own, role: 'admin' }, { aci: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'member' },
      { aci: `00000000-0000-4000-8000-${String(i + 5001).padStart(12, '0')}`, role: 'member' }] };
    const conversation = { ...structuredClone(conversationBase), id: `conv-g${i}`, groupId: idOf(i), title: `Group ${i}`, blocked: false, requestState: 'accepted' };
    change(i, group, conversation); groups.push(group); conversations.push(conversation);
  }
  return { format: 'msgr-linked-state/1', applied: { timestamp: vector.timestamp, snapshotId: '33333333-3333-4333-8333-333333333333' },
    contacts: snapshot.contacts, groups, conversations, settings: snapshot.settings };
}
const chatFor = (i, title = `Group ${i}`) => ({ aci: null, id: `conv-g${i}`, groupId: idOf(i), row: { kind: 'group', ref: String(i).padStart(32, '0'), title } });
const plainStore = (record) => ({ get: (ns, id) => (ns === 'profile' && id === 'linked-state' ? record : undefined), ids: () => [], put: async () => {} });
/** The same record through counting Proxies: element reads of groups + conversations, each group's `members` reads, each chat's `groupId` reads. */
function counting(record, chats) {
  const reads = { elements: 0, members: new Map(), groupId: new Map() };
  const groups = new Proxy(record.groups, { get(target, prop, receiver) {
    if (!numeric(prop)) return Reflect.get(target, prop, receiver);
    reads.elements++;
    const group = target[prop], at = Number(prop);
    return group && new Proxy(group, { get: (g, p, r) => { if (p === 'members') reads.members.set(at, (reads.members.get(at) ?? 0) + 1); return Reflect.get(g, p, r); } });
  } });
  const conversations = new Proxy(record.conversations, { get(target, prop, receiver) { if (numeric(prop)) reads.elements++; return Reflect.get(target, prop, receiver); } });
  const wrapped = { ...record, groups, conversations };
  const members = chats.map((chat, i) => new Proxy(chat, { get: (c, p, r) => { if (p === 'groupId') reads.groupId.set(i, (reads.groupId.get(i) ?? 0) + 1); return Reflect.get(c, p, r); } }));
  return { reads, store: plainStore(wrapped), members, reset() { reads.elements = 0; reads.members.clear(); reads.groupId.clear(); } };
}
const serviceOver = (store, members) => createStoryGroups({ store: () => store, ownAci: () => own, members: () => members });

test('MSGR-11.244 N2: groups() reads the synced groups and conversations in proportion to the group count, not chats x groups', () => {
  const record = linkedRecord(G), c = counting(record, Array.from({ length: G }, (_, i) => chatFor(i)));
  const view = serviceOver(c.store, c.members).groups();
  assert.equal(view.rows.length, G);
  assert.ok(c.reads.elements <= 5 * G, `${c.reads.elements} element reads for ${G} groups (a per-chat scan costs about ${G * G})`);
});

test('MSGR-11.244 N2: resolve() stops at the first matching chat: no later chat is read and no later group\'s meta is built', () => {
  const record = linkedRecord(G), c = counting(record, Array.from({ length: G }, (_, i) => chatFor(i))), service = serviceOver(c.store, c.members);
  const [first] = service.groups().rows;
  c.reset();
  assert.deepEqual(service.resolve(first.ref), { groupId: idOf(0) });
  for (let i = 1; i < G; i++) assert.equal(c.reads.groupId.get(i) ?? 0, 0, `chat ${i} was never read past the match`);
  // Each group's members are read once by the state's own validation; a built meta (or a membership check) would read them again.
  for (let i = 1; i < G; i++) assert.ok((c.reads.members.get(i) ?? 0) <= 1, `group ${i}'s members were read only by the validation`);
  assert.ok(c.reads.elements <= 5 * G, `${c.reads.elements} element reads`);
  // A ref of the LAST chat still resolves (the walk reaches it), and an unknown one is null.
  assert.deepEqual(service.resolve(service.groups().rows[G - 1].ref), { groupId: idOf(G - 1) });
  assert.equal(service.resolve(`group-${'0'.repeat(32)}`), null);
});

test('MSGR-11.244 N2 control: names, metas, order, the revision digest and every ref are what they were', () => {
  const record = linkedRecord(12, (i, group) => { if (i % 2 === 1) group.members.push({ aci: `00000000-0000-4000-8000-${String(i + 9001).padStart(12, '0')}`, role: 'pending' }); });
  const service = serviceOver(plainStore(record), Array.from({ length: 12 }, (_, i) => chatFor(i))), view = service.groups();
  assert.deepEqual(view.rows.map(({ name, meta }) => [name, meta]), Array.from({ length: 12 }, (_, i) => [`Group ${i}`, 'Group story · 3 members']), 'pending is not counted');
  assert.equal(view.revision, fnv(JSON.stringify(view.rows)));
  view.rows.forEach((row, i) => assert.deepEqual(service.resolve(row.ref), { groupId: idOf(i) }, `row ${i} resolves to its group`));
  assert.equal(new Set(view.rows.map((r) => r.ref)).size, 12);
});

test('MSGR-11.244 N2 control: a pending, left, blocked, unlisted-conversation or blank-titled group is not offered, a duplicate chat once', () => {
  const record = linkedRecord(8, (i, group, conversation) => {
    if (i === 1) group.members.find((m) => m.aci === own).role = 'pending';
    if (i === 2) group.members = group.members.filter((m) => m.aci !== own);
    if (i === 3) conversation.blocked = true;
  });
  const chats = [chatFor(0), chatFor(1), chatFor(2), chatFor(3), chatFor(4, '   '), chatFor(5), chatFor(0), chatFor(6), chatFor(99), { ...chatFor(7), row: { kind: 'direct', ref: '7'.repeat(32), title: 'Direct' } }];
  const view = serviceOver(plainStore(record), chats).groups();
  assert.deepEqual(view.rows.map((r) => r.name), ['Group 0', 'Group 5', 'Group 6']);
});

test('MSGR-11.244 N2 control: the 500 cap counts only offered groups', () => {
  const record = linkedRecord(503);
  const chats = Array.from({ length: 503 }, (_, i) => chatFor(i, i === 0 ? ' ' : `Group ${i}`));
  const service = serviceOver(plainStore(record), chats), view = service.groups();
  assert.equal(view.rows.length, 500, 'the blank-titled group is skipped, not counted');
  assert.equal(view.rows[0].name, 'Group 1'); assert.equal(view.rows[499].name, 'Group 500');
  assert.equal(service.resolve(view.rows[499].ref).groupId, idOf(500));
});
