// MSGR-15.4-DESKTOP: the registry, preload and composition pins of the six member channels, their whole-call refusals through
// the PRODUCTION dispatcher, the AC1 privileged boundary (a non-admin's forged role change / removal / permission change answers
// forbidden in main with ZERO network calls; the member-check broken candidate goes RED here:
// fixtures/groups/retained/msgr-15-4-prefix-red.log), the production client's 400 mapping, and no aci / groupId / key / revision
// in any answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as membersBoundary from '../dist/main/groups-members-boundary.js';
import { httpsGroups } from '../dist/main/groups-ports.js';
import { capabilities } from '../dist/main/security.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['groups.members', 'groups.member', 'groups.setRole', 'groups.removeMember', 'groups.setPermission', 'groups.leave'];
const state = { schemaVersion: 'number', state: 'string' };
async function rows(x, ref) {
  const m = await x.call('groups.members', { ref }), out = [];
  for (let index = 0; index < m.count; index++) out.push(await x.call('groups.member', { ref, index }));
  return { m, rows: out };
}

test('the registry gains exactly the six member channels after the four group channels; opaque refs in, closed words and names out', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-6), channels);
  assert.deepEqual(capabilities['groups.members'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', count: 'number', role: 'string',
    canManage: 'boolean', canLeave: 'boolean', soleAdmin: 'boolean', permissions: 'string', digest: 'string' } });
  assert.deepEqual(capabilities['groups.member'], { request: { ref: 'string', index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', memberRef: 'string', name: 'string', role: 'string', you: 'boolean' } });
  assert.deepEqual(capabilities['groups.setRole'], { request: { ref: 'string', memberRef: 'string', role: 'string' }, response: state });
  assert.deepEqual(capabilities['groups.removeMember'], { request: { ref: 'string', memberRef: 'string' }, response: state });
  assert.deepEqual(capabilities['groups.setPermission'], { request: { ref: 'string', permission: 'string', level: 'string' }, response: state });
  for (const channel of channels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|uuid|key|^id$|groupId|revision|conversation/i, `${channel}.${field}`);
    }
  }
  assert.deepEqual(capabilities['groups.leave'], { request: { ref: 'string' }, response: state });
  assert.deepEqual(Object.keys(membersBoundary), ['groupsMembersBoundary']);
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), security = await read('src/main/security.ts');
  assert.match(preload, /'groups\.edit',\n {2}'groups\.members', 'groups\.member', 'groups\.setRole', 'groups\.removeMember', 'groups\.setPermission', 'groups\.leave'\]\);/);
  assert.match(main, /\n {4}\.\.\.groupsMembersBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? groups : null\)\),\n/, 'composed beside groupsBoundary, the same linked gate');
  assert.doesNotMatch(security, /groups\.members|groupsMembers/, 'security.ts unchanged: the shapes fold into groups-security.ts\'s groupCapabilities');
});

test('the production client maps a PATCH 400 (an invalid roster) to refused, distinct from offline', async () => {
  const send = (status) => async () => ({ status, body: new Uint8Array(Buffer.from('{}')) });
  const auth = () => ({ username: 'me.2', password: 'p' }), gid = '6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f';
  assert.deepEqual(await httpsGroups(send(400), auth).patch(gid, '{}'), { state: 'refused' });
  assert.deepEqual(await httpsGroups(send(500), auth).patch(gid, '{}'), { state: 'offline' });
});

test('MSGR-15.4 AC1: a forged role change / removal / permission change by a non-admin answers forbidden in main with ZERO network calls', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ref = await x.ref('Book club'), { m, rows: listed } = await rows(x, ref);
    assert.deepEqual([m.role, m.canManage, m.canLeave], ['member', false, true], 'the renderer is told not to offer admin actions');
    const other = listed.find((r) => !r.you);
    assert.ok(other, 'another member is listed');
    await x.call('groups.info', { ref }); await x.settled('info read the record'); // the details panel's convergence read, before counting
    const net = x.f.h.requests.length, before = x.group(bookClub);
    // No renderer at all: each action straight through the production dispatcher, as forged IPC would.
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: 'admin' }), { schemaVersion: 1, state: 'forbidden' });
    assert.deepEqual(await x.call('groups.removeMember', { ref, memberRef: other.memberRef }), { schemaVersion: 1, state: 'forbidden' });
    for (const [permission, level] of [['sendMessages', 'admins'], ['addMembers', 'admins'], ['editInfo', 'members']]) {
      assert.deepEqual(await x.call('groups.setPermission', { ref, permission, level }), { schemaVersion: 1, state: 'forbidden' }, permission);
    }
    await x.settled('forbidden');
    assert.equal(x.f.h.requests.length - net, 0, 'ZERO network calls: refused before any PATCH');
    assert.deepEqual(x.relay.used('PATCH'), []);
    assert.deepEqual(x.group(bookClub), before, 'nothing applied');
  } finally { await x.cleanup(); }
});

test('whole-call refusals: malformed, forged, foreign or stale member refs, closed words and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), direct = await x.ref('Alice Liddell'), { rows: listed } = await rows(x, ref);
    const other = listed.find((r) => !r.you).memberRef, forged = 'ab'.repeat(16);
    const foreign = (await rows(x, ref)).rows[0].memberRef.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
    const puts = x.f.h.puts.length, net = x.f.h.requests.length;
    const bad = [
      ['groups.members', { ref: 'x'.repeat(32) }], ['groups.members', { ref: direct }], ['groups.members', { ref, groupId: bookClub }],
      ['groups.member', { ref, index: -1 }], ['groups.member', { ref, index: 1.5 }], ['groups.member', { ref, index: 1000 }],
      ['groups.setRole', { ref, memberRef: forged, role: 'admin' }], ['groups.setRole', { ref, memberRef: foreign, role: 'admin' }],
      ['groups.setRole', { ref, memberRef: other, role: 'pending' }], ['groups.setRole', { ref, memberRef: other, role: 'owner' }],
      ['groups.setRole', { ref, memberRef: alice, role: 'admin' }], ['groups.setRole', { ref: direct, memberRef: other, role: 'admin' }],
      ['groups.removeMember', { ref, memberRef: forged }], ['groups.removeMember', { ref, memberRef: other, aci: bob }],
      ['groups.setPermission', { ref, permission: 'inviteLinkApproval', level: 'admins' }], ['groups.setPermission', { ref, permission: 'sendMessages', level: 'everyone' }],
      ['groups.setPermission', { ref, key: 'sendMessages', level: 'admins' }],
      ['groups.leave', { ref: direct }], ['groups.leave', { ref: 'f'.repeat(31) }]];
    for (const [channel, payload] of bad) await assert.rejects(x.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    for (const channel of channels) await assert.rejects(x.call(channel, { ref }, 'https://example.com/'), refused, `${channel} foreign sender`);
    await x.settled('refused');
    assert.deepEqual([x.f.h.puts.length - puts, x.f.h.requests.length - net, x.relay.used('PATCH').length], [0, 0, 0], 'nothing written, nothing requested');
  } finally { await x.cleanup(); }
});

test('no member answer carries an aci, a group id, a key or a revision; member refs are per launch; an unlinked boundary answers not found / unavailable', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), first = await rows(x, ref);
    await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' });
    await x.call('groups.setRole', { ref, memberRef: first.rows.find((r) => !r.you).memberRef, role: 'admin' });
    await x.settled('acted');
    await rows(x, ref);
    const g = x.group(bookClub), secrets = [alice, bob, x.own, bookClub, g.key, `"revision":${g.revision}`];
    for (const r of x.responses) for (const secret of secrets) assert.ok(!r.includes(secret), `${r} leaks nothing`);
    for (const r of first.rows) assert.match(r.memberRef, /^[0-9a-f]{32}$/);
    const again = membersBoundary.groupsMembersBoundary(() => x.groups); // a relaunch makes a new in-memory key
    assert.notEqual((await again['groups.member']({ ref, index: 0 })).memberRef, first.rows[0].memberRef, 'refs do not outlive the launch');
    const none = membersBoundary.groupsMembersBoundary(() => null);
    assert.equal((await none['groups.members']({ ref })).found, false);
    assert.equal((await none['groups.member']({ ref, index: 0 })).found, false);
    for (const channel of ['groups.setRole', 'groups.removeMember', 'groups.setPermission', 'groups.leave']) {
      assert.equal((await none[channel]({ ref, memberRef: 'a'.repeat(32), role: 'admin', permission: 'editInfo', level: 'admins' })).state, 'unavailable', channel);
    }
  } finally { await x.cleanup(); }
});

test('the member service and boundary log nothing; the admin re-check precedes every member PATCH; groups.js is the only renderer caller', async () => {
  const service = await read('src/main/groups-members.ts'), boundary = await read('src/main/groups-members-boundary.ts'), shapes = await read('src/main/groups-members-security.ts');
  for (const source of [service, boundary, shapes]) assert.doesNotMatch(source, /console\.|emit\(|enqueue\(|sendNow/);
  assert.equal([...service.matchAll(/if \(!manageRights\(group, r\.aci\)\.canManage\) return 'forbidden'; \/\/ THE privileged check, before any network call/g)].length, 3);
  assert.equal([...service.matchAll(/client\.patch\(/g)].length, 1, 'one PATCH site (send), reached only past the checks');
  for (const file of ['chats.js', 'compose.js', 'block.js', 'folders.js', 'safety.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /invoke\('groups\./, file);
  const ui = await read('src/renderer/groups.js');
  assert.equal([...ui.matchAll(/invoke\('groups\.leave'/g)].length, 1, 'one Leave send site');
});
