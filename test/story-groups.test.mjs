// MSGR-23.10-DESKTOP (tests named MSGR-23.10 AC2 / AC3): the group audience listing in the MAIN process, through the production
// dispatcher (stories.groupAudiences / stories.groupAudience) over story-groups.ts and the real chat list + synced group state
// (fixtures/stories/post-harness.mjs groupPost). The measured row height is test/workspace-layout.test.mjs's (Electron), the rendered
// row test/story-groups-ui.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readApplied } from '../dist/main/sync.js';
import { storiesResponseOk } from '../dist/main/stories-security.js';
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
