// MSGR-15.4-DESKTOP: the registry, preload and composition pins of groups.members / setRole / remove / setPermission / leave, their
// whole-call refusals through the PRODUCTION dispatcher (forged IPC never reaches the service or the relay), the AC1 privileged
// boundary (a member's forged change is refused in main with ZERO network calls; the broken candidate without the stored-roster
// re-check goes red here: fixtures/groups/retained/msgr-15-4-broken-candidate.log), the response bounds, and no aci / groupId /
// key in any answer, before or after leaving.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/groups-members-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave'];
const change = { schemaVersion: 'number', state: 'string' };
const entry = 'file:///app/dist/renderer/index.html';

test('the registry gains exactly the five member channels (MSGR-33.5-DESKTOP\'s groups.disband follows them): opaque refs and closed words in; display strings and words out', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-14, -6), [...channels, 'groups.disband', 'groups.addCandidates', 'groups.addMembers']); // MSGR-15.5-DESKTOP appended its six invite channels after them
  // MSGR-15.6-DESKTOP widens the answer with the REQUIRED boolean `add` (this account may add members now).
  assert.deepEqual(capabilities['groups.members'], { request: { ref: 'string', stamp: 'string' }, response: { schemaVersion: 'number', found: 'boolean', count: 'number',
    manage: 'boolean', add: 'boolean', levels: 'string', stamp: 'string', rows: 'memberRows' } });
  assert.deepEqual(capabilities['groups.setRole'], { request: { ref: 'string', memberRef: 'string', role: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.remove'], { request: { ref: 'string', memberRef: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.setPermission'], { request: { ref: 'string', permission: 'string', level: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.leave'], { request: { ref: 'string' }, response: change });
  assert.deepEqual(Object.keys(boundaryModule), ['groupInviteBoundary', 'groupMembersBoundary'], 'MSGR-15.5-DESKTOP re-exports its boundary here so main.ts\'s import line only widens');
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'groups\.invite', 'groups\.inviteSet', 'groups\.inviteApproval', 'groups\.approve', 'groups\.refuse', 'groups\.join'\]\);/);
  // MSGR-15.5-DESKTOP: the member service is now built with the invite services by ONE statement (the same two lines, plus the lane and the origin).
  assert.match(main, /createGroupServices\(\{ store: \(\) => openStore, context: \(\) => link\.context\(\), chats: \(\) => chats,\n {2}client: \(\) => \(deliveryOrigin \? httpsGroups\(groupsSend, deviceAuth, \(id\) => groupDisband\.gone\(id\)\) : null\), exclusive: \(work\) => initialSync\.exclusive\(work\), lane: \(\) => messages\.pinLane\(\), history: \(\) => search, now: \(\) => Date\.now\(\), origin: deliveryOrigin \}\);/,
    'the device-authed relay client (none unconfigured) and the initial sync\'s lane for the applied state; MSGR-15.6: and Add members\' key-hand-off lane, search history and clock');
  assert.match(main, /\.\.\.groupMembersBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? groupMembers : null\)\), \.\.\.groupInviteBoundary\(/);
  assert.match(main, /connected: \(\) => \{[^\n]*void groupMembers\.resume\(\);/, 'a journalled leave is settled on every authenticated (re)connect');
  assert.match(main, /await groupsStopped; await groupMembers\.settled\(\);/, 'drained before the wipe closes the store');
});

test('whole-call refusals: malformed, forged or extra fields, words off their lists, non-group refs and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const net = x.f.h.requests.length, groupRef = await x.ref('Book club'), directRef = await x.ref('Alice Liddell');
    const member = (await x.call('groups.members', { ref: groupRef, stamp: '' })).rows[1].memberRef;
    const forged = 'f'.repeat(32);
    const bad = [
      ['groups.members', { ref: groupRef, stamp: 'revision-3' }], ['groups.members', { ref: groupRef, stamp: 'B'.repeat(16) }], ['groups.members', { ref: groupRef, index: 0 }],
      ['groups.members', { ref: directRef, stamp: '' }], ['groups.members', { ref: bookClub, stamp: '' }], ['groups.members', { ref: groupRef }],
      ['groups.members', { ref: groupRef, stamp: '', index: 0 }],
      ['groups.setRole', { ref: groupRef, memberRef: member, role: 'pending' }], ['groups.setRole', { ref: groupRef, memberRef: member, role: 'owner' }],
      ['groups.setRole', { ref: groupRef, memberRef: forged, role: 'admin' }], ['groups.setRole', { ref: groupRef, memberRef: bob, role: 'admin' }],
      ['groups.setRole', { ref: groupRef, memberRef: member, role: 'admin', aci: alice }], ['groups.remove', { ref: groupRef, memberRef: forged }],
      ['groups.remove', { ref: directRef, memberRef: member }], ['groups.setPermission', { ref: groupRef, permission: 'deleteGroup', level: 'admins' }],
      ['groups.setPermission', { ref: groupRef, permission: 'sendMessages', level: 'everyone' }], ['groups.setPermission', { ref: groupRef, permission: 'sendMessages', level: 'admins', revision: 1 }],
      ['groups.leave', { ref: directRef }], ['groups.leave', { ref: 'x'.repeat(32) }], ['groups.leave', { ref: groupRef, groupId: bookClub }]];
    for (const [channel, payload] of bad) await assert.rejects(x.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    for (const channel of channels) await assert.rejects(x.call(channel, { ref: groupRef }, 'https://example.com/'), refused, `${channel} foreign sender`);
    await x.settled('refused');
    assert.deepEqual([x.f.h.requests.length - net, x.relay.calls.length], [0, 0], 'nothing requested');
  } finally { await x.cleanup(); }
});

test('MSGR-15.4 AC1: a forged setRole / remove / setPermission by a member answers forbidden in main with ZERO network calls and changes nothing', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ref = await x.ref('Book club'), first = await x.call('groups.members', { ref, stamp: '' });
    assert.equal(first.manage, false, 'the renderer is told not to offer the controls');
    const rows = first.rows;
    const other = rows.find((r) => !r.mine), before = x.group(bookClub), net = x.f.h.requests.length;
    // No renderer at all: each change comes straight through the production dispatcher, as forged IPC would.
    assert.deepEqual(await x.call('groups.setRole', { ref, memberRef: other.memberRef, role: other.role === 'admin' ? 'member' : 'admin' }), { schemaVersion: 1, state: 'forbidden' });
    assert.deepEqual(await x.call('groups.remove', { ref, memberRef: other.memberRef }), { schemaVersion: 1, state: 'forbidden' });
    assert.deepEqual(await x.call('groups.setPermission', { ref, permission: 'sendMessages', level: 'admins' }), { schemaVersion: 1, state: 'forbidden' });
    await x.settled('forbidden');
    assert.equal(x.f.h.requests.length - net, 0, 'ZERO network calls: refused before any GET or PATCH');
    assert.deepEqual(x.relay.used('PATCH'), []);
    assert.deepEqual(x.group(bookClub), before, 'nothing applied');
  } finally { await x.cleanup(); }
});

test('response bounds: a handler answering a role off the list, an aci-shaped ref, malformed levels, a partial or open row array or a filled not-found answer is refused', async () => {
  const row = (patch) => ({ name: 'Ines', role: 'member', memberRef: 'a'.repeat(32), mine: false, ...patch });
  const ok = { schemaVersion: 1, found: true, count: 2, manage: true, add: true, levels: 'members members admins admins', stamp: 'b'.repeat(16),
    rows: [row({ name: 'You', role: 'admin', memberRef: 'd'.repeat(32), mine: true }), row({})] };
  const unchanged = { ...ok, rows: [] };
  const empty = { schemaVersion: 1, found: false, count: 0, manage: false, add: false, levels: '', stamp: '', rows: [] };
  const read = (reply, channel = 'groups.members', payload = { ref: 'c'.repeat(32), stamp: '' }) =>
    dispatchCapability({ [channel]: () => reply }, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await read(ok), ok); assert.deepEqual(await read(unchanged), unchanged); assert.deepEqual(await read(empty), empty);
  for (const bad of [{ levels: 'members admins' }, { levels: 'all all all all' }, { count: 0 }, { count: 1001 }, { count: 3 }, { stamp: 'revision-3' }, { aci: bob },
    { rows: [row({})] }, { rows: [row({ role: 'owner' }), row({})] }, { rows: [row({ memberRef: bob }), row({})] }, { rows: [row({ name: '' }), row({})] },
    { rows: [row({ aci: bob }), row({})] }, { rows: [row({ mine: true }), row({ mine: true })] }, { rows: 'Ines member' }]) {
    await assert.rejects(read({ ...ok, ...bad }), refused, JSON.stringify(bad));
  }
  for (const bad of [{ count: 1 }, { manage: true }, { add: true }, { stamp: 'b'.repeat(16) }, { rows: [row({})] }]) await assert.rejects(read({ ...empty, ...bad }), refused, `not found ${JSON.stringify(bad)}`);
  // MSGR-15.6-DESKTOP: `add` is required, a boolean, and an admin (manage) may always add.
  const { add: _add, ...withoutAdd } = ok;
  for (const bad of [withoutAdd, { ...ok, add: 'yes' }, { ...ok, manage: true, add: false }]) await assert.rejects(read(bad), refused, `add ${JSON.stringify(bad.add)}`);
  assert.deepEqual(await read({ ...ok, manage: false, add: false }), { ...ok, manage: false, add: false });
  assert.deepEqual(await read({ ...ok, manage: false, add: true }), { ...ok, manage: false, add: true });
  for (const [channel, state] of [['groups.setRole', 'promoted'], ['groups.remove', 'left'], ['groups.leave', 'saved'], ['groups.setPermission', 'admins']]) {
    await assert.rejects(read({ schemaVersion: 1, state }, channel, channel === 'groups.leave' ? { ref: 'c'.repeat(32) } : channel === 'groups.setPermission'
      ? { ref: 'c'.repeat(32), permission: 'editInfo', level: 'admins' } : channel === 'groups.remove' ? { ref: 'c'.repeat(32), memberRef: 'a'.repeat(32) }
        : { ref: 'c'.repeat(32), memberRef: 'a'.repeat(32), role: 'admin' }), refused, `${channel} ${state}`);
  }
});

test('MSGR-15.4 AC2: no answer carries an aci, a group id or a key, before or after leaving; an unlinked service answers unavailable / not found', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), first = await x.call('groups.members', { ref, stamp: '' });
    const other = first.rows.find((r) => !r.mine).memberRef;
    await x.call('groups.setRole', { ref, memberRef: other, role: 'admin' });
    await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' });
    assert.equal((await x.call('groups.leave', { ref })).state, 'left');
    await x.settled('left');
    await x.call('groups.members', { ref, stamp: '' }); await x.call('groups.info', { ref });
    const key = x.group(bookClub).key;
    for (const r of x.responses) for (const secret of [alice, bob, x.own, bookClub, key]) assert.ok(!r.includes(secret), `${r} leaks nothing`);
    const none = boundaryModule.groupMembersBoundary(() => null);
    assert.equal((await none['groups.members']({ ref: 'a'.repeat(32), stamp: '' })).found, false);
    for (const [channel, payload] of [['groups.setRole', { ref: 'a'.repeat(32), memberRef: 'b'.repeat(32), role: 'admin' }], ['groups.remove', { ref: 'a'.repeat(32), memberRef: 'b'.repeat(32) }],
      ['groups.setPermission', { ref: 'a'.repeat(32), permission: 'editInfo', level: 'admins' }], ['groups.leave', { ref: 'a'.repeat(32) }]]) {
      assert.deepEqual(await none[channel](payload), { schemaVersion: 1, state: 'unavailable' }, channel);
    }
  } finally { await x.cleanup(); }
});

test('the member service and its boundary log nothing; THE privileged check precedes every PATCH; groups-members.js is the only renderer caller', async () => {
  const service = await read('src/main/groups-members.ts'), boundary = await read('src/main/groups-members-boundary.ts');
  for (const source of [service, boundary]) assert.doesNotMatch(source, /console\.|enqueue\(|sendNow/);
  assert.equal([...service.matchAll(/if \(!isAdmin\(group, r\.aci\)\) return 'forbidden';/g)].length, 3, 'setRole, remove and setPermission each check first');
  for (const action of ['setRole', 'remove', 'setPermission']) {
    const body = service.slice(service.indexOf(`    ${action}(`), service.indexOf('});', service.indexOf(`    ${action}(`)));
    assert.ok(body.indexOf("if (!isAdmin(group, r.aci)) return 'forbidden';") < body.indexOf('patch('), `${action}: the check comes before the request`);
  }
  const ui = await read('src/renderer/groups-members.js');
  for (const channel of ['setRole', 'remove', 'setPermission', 'leave']) assert.equal([...ui.matchAll(new RegExp(`run\\('groups\\.${channel}'`, 'g'))].length, 1, `one send site for ${channel}`);
  for (const file of ['groups.js', 'chats.js', 'compose.js', 'block.js', 'profile.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /groups\.(members|setRole|remove|setPermission|leave)/, file);
});
