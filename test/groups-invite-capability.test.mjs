// MSGR-15.5-DESKTOP: the registry, preload and composition pins of groups.invite / inviteSet / inviteApproval / approve / refuse / join, their
// whole-call refusals through the PRODUCTION dispatcher (forged IPC never reaches the service or the relay), the response bounds a hostile or
// buggy handler cannot get past (an empty not-found answer, a link only for a managing admin, a link only of the server's shape), no
// capability field that could carry an aci / group id / key / revision, and the size gate and receive-path pins of the widening in
// messages-policy.ts / messages.ts (an unknown sender is admitted only while a join is pending, and only a groupKey is read from it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/groups-invite-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['groups.invite', 'groups.inviteSet', 'groups.inviteApproval', 'groups.approve', 'groups.refuse', 'groups.join'];
const change = { schemaVersion: 'number', state: 'string' };
const entry = 'file:///app/dist/renderer/index.html';
const lines = async (path) => (await read(path)).split('\n').length - 1;

test('the registry gains exactly the six invite channels, together and in order: opaque refs and closed words in, words and one bounded link out; no identifier-shaped field', async () => {
  // MSGR-17.15-DESKTOP: pinned by name as one run (capability-pin.mjs), never by position from the registry's end.
  assertRegistryRun(capabilities, channels, 'the six invite channels');
  assert.deepEqual(capabilities['groups.invite'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', manage: 'boolean', enabled: 'boolean', approval: 'boolean', link: 'string' } });
  assert.deepEqual(capabilities['groups.inviteSet'], { request: { ref: 'string', action: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.inviteApproval'], { request: { ref: 'string', on: 'boolean' }, response: change });
  assert.deepEqual(capabilities['groups.approve'], { request: { ref: 'string', memberRef: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.refuse'], { request: { ref: 'string', memberRef: 'string' }, response: change });
  assert.deepEqual(capabilities['groups.join'], { request: { link: 'string' }, response: change });
  for (const channel of channels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /key|secret|seed|prekey|identity|private|password|pin|aci|groupId|linkId|revision|uuid|guid|conversation/i, `${channel}.${field}`);
    }
  }
  assert.deepEqual(Object.keys(boundaryModule), ['groupInviteBoundary']);
});

test('the preload lists them as one run, main.ts composes ONE service statement over the one lane and origin, and the connect, settle and boundary lines carry them', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), messages = await read('src/main/messages.ts');
  assertPreloadRun(preload, channels, 'the preload bridges the six invite channels together, in registry order');
  assert.match(main, /const \{ members: groupMembers, invites: groupInvites, joins: groupJoins \} = createGroupServices\(/);
  assert.match(main, /connected: \(\) => \{[^\n]*void groupInvites\.resume\(\); void groupJoins\.resume\(\);/, 'journalled hand-offs and joins are retried on every authenticated (re)connect');
  assert.match(main, /stories: \(\) => stories, groupDisband: \(\) => groupDisband, groupJoins: \(\) => groupJoins,/, 'messages.ts reads the joiner\'s journal through the one port');
  assert.match(main, /await groupMembers\.settled\(\); await groupJoins\.settled\(\);/, 'drained before the wipe closes the store');
  assert.match(messages, /authorizeEnvelope\(r, e, members, \(\) => ports\.groupJoins\?\.\(\)\?\.pending\(e\.sourceAci as string\) \?\? \[\]\)/);
  assert.match(messages, /verdict\.joinOnly \? doc\?\.kind !== 'groupKey'/, 'under joinOnly only a groupKey is read');
});

test('size gate: main.ts does not grow past the 700 it had, and messages.ts / security.ts stay at or under 700', async () => {
  assert.ok(await lines('src/main/main.ts') <= 700, 'main.ts');
  assert.ok(await lines('src/main/messages.ts') <= 700, 'messages.ts');
  assert.ok(await lines('src/main/security.ts') <= 700, 'security.ts');
});

test('whole-call refusals: malformed, forged or extra fields, words off their lists, non-group refs and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const net = x.f.h.requests.length, groupRef = await x.ref('Book club'), directRef = await x.ref('Alice Liddell');
    const memberRef = (await x.call('groups.members', { ref: groupRef, stamp: '' })).rows[1].memberRef, forged = 'f'.repeat(32);
    const bad = [
      ['groups.invite', { ref: 'x'.repeat(32) }], ['groups.invite', { ref: groupRef, groupId: bookClub }], ['groups.invite', { ref: directRef }], ['groups.invite', {}],
      ['groups.inviteSet', { ref: groupRef, action: 'revoke' }], ['groups.inviteSet', { ref: groupRef, action: 'CREATE' }], ['groups.inviteSet', { ref: groupRef }],
      ['groups.inviteSet', { ref: directRef, action: 'create' }], ['groups.inviteSet', { ref: groupRef, action: 'create', linkId: 'a'.repeat(32) }],
      ['groups.inviteApproval', { ref: groupRef, on: 'yes' }], ['groups.inviteApproval', { ref: groupRef, on: 1 }], ['groups.inviteApproval', { ref: groupRef }],
      ['groups.approve', { ref: groupRef, memberRef: alice }], ['groups.approve', { ref: groupRef, memberRef: forged }], ['groups.approve', { ref: directRef, memberRef }],
      ['groups.refuse', { ref: groupRef, memberRef: forged }], ['groups.refuse', { ref: groupRef, memberRef, aci: alice }],
      ['groups.join', {}], ['groups.join', { link: 7 }], ['groups.join', { link: 'x'.repeat(513) }], ['groups.join', { link: 'https://msgr.example/g/' + 'a'.repeat(32), extra: 1 }]];
    for (const [channel, payload] of bad) await assert.rejects(x.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    for (const channel of channels) await assert.rejects(x.call(channel, { ref: groupRef, link: 'x' }, 'https://example.com/'), refused, `${channel} foreign sender`);
    await x.settled('refused');
    assert.deepEqual([x.f.h.requests.length - net, x.relay.calls.length], [0, 0], 'nothing requested');
  } finally { await x.cleanup(); }
});

test('no service (unlinked, wiping): every channel answers an empty found:false / unavailable and nothing is requested', async () => {
  const none = boundaryModule.groupInviteBoundary(() => null, () => null);
  const call = (channel, payload) => dispatchCapability(none, { senderUrl: entry, entrypoint: entry, channel, payload });
  const ref = 'a'.repeat(32);
  assert.deepEqual(await call('groups.invite', { ref }), { schemaVersion: 1, found: false, manage: false, enabled: false, approval: false, link: '' });
  for (const [channel, payload] of [['groups.inviteSet', { ref, action: 'create' }], ['groups.inviteApproval', { ref, on: true }], ['groups.approve', { ref, memberRef: ref }],
    ['groups.refuse', { ref, memberRef: ref }], ['groups.join', { link: 'x' }]]) assert.deepEqual(await call(channel, payload), { schemaVersion: 1, state: 'unavailable' }, channel);
});

test('response bounds: a not-found invite answer is wholly empty, a link needs a managing admin and an enabled link, and only the server\'s link shape passes', async () => {
  const ref = 'a'.repeat(32), link = `https://msgr.example/g/${'b'.repeat(32)}`;
  const answer = (value) => dispatchCapability({ 'groups.invite': () => ({ schemaVersion: 1, found: true, manage: true, enabled: true, approval: false, link, ...value }) },
    { senderUrl: entry, entrypoint: entry, channel: 'groups.invite', payload: { ref } });
  assert.equal((await answer({})).link, link, 'control: a well-formed answer passes');
  for (const bad of [{ found: false }, { found: false, manage: false, enabled: false, approval: true, link: '' }, { manage: false }, { enabled: false }, { manage: false, enabled: true },
    { link: 'http://msgr.example/g/' + 'b'.repeat(32) }, { link: `https://msgr.example/g/${'B'.repeat(32)}` }, { link: `https://msgr.example/g/${'b'.repeat(31)}` },
    { link: `${link}?x=1` }, { link: `${link}#x` }, { link: 'https://msgr.example/u/' + 'b'.repeat(32) }, { link: `${link} ` }, { link: link + 'x'.repeat(600) }, { extra: 1 }]) {
    await assert.rejects(answer(bad), /capability response refused|refused/, JSON.stringify(bad));
  }
  for (const [channel, state, request] of [['groups.inviteSet', 'revoked', { ref, action: 'create' }], ['groups.inviteSet', 'unchanged', { ref, action: 'create' }],
    ['groups.join', 'saved', { link: 'x' }], ['groups.approve', 'gone', { ref, memberRef: ref }], ['groups.inviteApproval', 'joined', { ref, on: true }]]) {
    await assert.rejects(dispatchCapability({ [channel]: () => ({ schemaVersion: 1, state }) }, { senderUrl: entry, entrypoint: entry, channel, payload: request }), /refused/, `${channel} ${state}`);
  }
});

test('the invite services and boundary log nothing and are the only main-process writers of the link record; groups-invite-records.ts holds every record shape', async () => {
  for (const path of ['src/main/groups-invite.ts', 'src/main/groups-join.ts', 'src/main/groups-invite-boundary.ts', 'src/main/groups-invite-records.ts']) {
    assert.doesNotMatch(await read(path), /console\.|process\.std(out|err)|\blog\(/, path);
  }
  const invite = await read('src/main/groups-invite.ts');
  assert.ok(invite.indexOf('kit.isAdmin(group, r.aci)') < invite.indexOf('ports.client()'), 'THE privileged check precedes every client use in the first method');
  for (const method of ['setLink', 'setApproval', 'approve', 'refuse']) {
    const body = invite.slice(invite.indexOf(`${method}(`));
    assert.ok(body.indexOf('kit.isAdmin(') > 0 && body.indexOf('kit.isAdmin(') < body.search(/ports\.client\(\)|kit\.patchAt\(/), `${method}: the admin check comes first`);
  }
});
