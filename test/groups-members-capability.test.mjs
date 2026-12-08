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

test('the registry gains exactly the five member channels, newest last: opaque refs and closed words in; display strings and words out', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-5), channels);
  assert.deepEqual(capabilities['groups.members'], { request: { ref: 'string', index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', count: 'number',
    name: 'string', role: 'string', memberRef: 'string', mine: 'boolean', manage: 'boolean', levels: 'string', stamp: 'string' } });
  assert.deepEqual(capabilities['groups.setRole'], { request: { ref: 'string', memberRef: 'string', role: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.remove'], { request: { ref: 'string', memberRef: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.setPermission'], { request: { ref: 'string', permission: 'string', level: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.leave'], { request: { ref: 'string' }, response: change });
  assert.deepEqual(Object.keys(boundaryModule), ['groupMembersBoundary']);
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave'\]\);/);
  assert.match(main, /createGroupMembers\(\{ store: \(\) => openStore, context: \(\) => link\.context\(\), chats: \(\) => chats,\n {2}client: \(\) => \(deliveryOrigin \? httpsGroups\(groupsSend, deviceAuth\) : null\), exclusive: \(work\) => initialSync\.exclusive\(work\) \}\);/,
    'the device-authed relay client (none unconfigured) and the initial sync\'s lane for the applied state');
  assert.match(main, /\.\.\.groupMembersBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? groupMembers : null\)\),\n/);
  assert.match(main, /connected: \(\) => \{[^\n]*void groupMembers\.resume\(\);/, 'a journalled leave is settled on every authenticated (re)connect');
  assert.match(main, /await groupsStopped; await groupMembers\.settled\(\);/, 'drained before the wipe closes the store');
});

test('whole-call refusals: malformed, forged or extra fields, words off their lists, non-group refs and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const net = x.f.h.requests.length, groupRef = await x.ref('Book club'), directRef = await x.ref('Alice Liddell');
    const member = (await x.call('groups.members', { ref: groupRef, index: 1 })).memberRef;
    const forged = 'f'.repeat(32);
    const bad = [
      ['groups.members', { ref: groupRef, index: -1 }], ['groups.members', { ref: groupRef, index: 1000 }], ['groups.members', { ref: groupRef, index: 0.5 }],
      ['groups.members', { ref: directRef, index: 0 }], ['groups.members', { ref: bookClub, index: 0 }], ['groups.members', { ref: groupRef }],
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
    const ref = await x.ref('Book club'), first = await x.call('groups.members', { ref, index: 0 });
    assert.equal(first.manage, false, 'the renderer is told not to offer the controls');
    const rows = [first];
    for (let index = 1; index < first.count; index++) rows.push(await x.call('groups.members', { ref, index }));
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

test('response bounds: a handler answering a role off the list, an aci-shaped ref, malformed levels or a filled not-found row is refused', async () => {
  const ok = { schemaVersion: 1, found: true, count: 2, name: 'Ines', role: 'member', memberRef: 'a'.repeat(32), mine: false, manage: true,
    levels: 'members members admins admins', stamp: 'b'.repeat(16) };
  const empty = { schemaVersion: 1, found: false, count: 0, name: '', role: '', memberRef: '', mine: false, manage: false, levels: '', stamp: '' };
  const read = (reply, channel = 'groups.members', payload = { ref: 'c'.repeat(32), index: 0 }) =>
    dispatchCapability({ [channel]: () => reply }, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await read(ok), ok); assert.deepEqual(await read(empty), empty);
  for (const bad of [{ role: 'owner' }, { memberRef: bob }, { levels: 'members admins' }, { levels: 'all all all all' }, { count: 0 }, { count: 1001 }, { name: '' },
    { stamp: 'revision-3' }, { aci: bob }]) await assert.rejects(read({ ...ok, ...bad }), refused, JSON.stringify(bad));
  for (const bad of [{ name: 'Ines' }, { count: 1 }, { manage: true }, { role: 'admin' }]) await assert.rejects(read({ ...empty, ...bad }), refused, `not found ${JSON.stringify(bad)}`);
  for (const [channel, state] of [['groups.setRole', 'promoted'], ['groups.remove', 'left'], ['groups.leave', 'saved'], ['groups.setPermission', 'admins']]) {
    await assert.rejects(read({ schemaVersion: 1, state }, channel, channel === 'groups.leave' ? { ref: 'c'.repeat(32) } : channel === 'groups.setPermission'
      ? { ref: 'c'.repeat(32), permission: 'editInfo', level: 'admins' } : channel === 'groups.remove' ? { ref: 'c'.repeat(32), memberRef: 'a'.repeat(32) }
        : { ref: 'c'.repeat(32), memberRef: 'a'.repeat(32), role: 'admin' }), refused, `${channel} ${state}`);
  }
});

test('MSGR-15.4 AC2: no answer carries an aci, a group id or a key, before or after leaving; an unlinked service answers unavailable / not found', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), first = await x.call('groups.members', { ref, index: 0 });
    for (let index = 1; index < first.count; index++) await x.call('groups.members', { ref, index });
    const other = (await x.call('groups.members', { ref, index: 1 })).memberRef;
    await x.call('groups.setRole', { ref, memberRef: other, role: 'admin' });
    await x.call('groups.setPermission', { ref, permission: 'pinMessages', level: 'members' });
    assert.equal((await x.call('groups.leave', { ref })).state, 'left');
    await x.settled('left');
    await x.call('groups.members', { ref, index: 0 }); await x.call('groups.info', { ref });
    const key = x.group(bookClub).key;
    for (const r of x.responses) for (const secret of [alice, bob, x.own, bookClub, key]) assert.ok(!r.includes(secret), `${r} leaks nothing`);
    const none = boundaryModule.groupMembersBoundary(() => null);
    assert.equal((await none['groups.members']({ ref: 'a'.repeat(32), index: 0 })).found, false);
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
