// MSGR-15.4-DESKTOP: the blackboard proposal contracts/msgr-15-4-desktop.yaml against the PRODUCTION codec
// (dist/main/groups-codec.js encodeMembersPatchBody) and msgr-server's group routes / store and msgr-ios GroupManager (the sibling
// checkouts, when present: an absent sibling SKIPS those cases, never passes them).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { defaultPermissions, encodeMembersPatchBody, groupRecordFields, patchGroupFields, permissionKeys, permissionLevels, rosterMemberRoles } from '../dist/main/groups-codec.js';
import { memberPermissionKeys } from '../dist/main/groups-members-security.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const sibling = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8').catch(() => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')).catch(() => null);
const record = parseYamlSubset(await read('contracts/msgr-15-4-desktop.yaml'));
const store = await sibling('msgr-server/src/groups/group-store.ts'), manager = await sibling('msgr-ios/Sources/MsgrProtocol/GroupManager.swift');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

test('the proposal exposes only the six member channels, no published wire, and depends on the PATCH request and group record', () => {
  assert.equal(record.key, 'MSGR-15.4-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: Object.keys(capabilities).slice(-6), registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-server-patch-group-request-v1', 'msgr-server-group-record-response-v1']);
  for (const fact of ['authorization', 'revision', 'soleAdmin', 'leave', 'convergence', 'nonExposure']) assert.ok(record.design[fact], fact);
  assert.match(record.design.convergence, /NO account-sync kind/); assert.match(record.design.convergence, /emits NONE/);
  assert.match(record.design.soleAdmin, /invalid/); assert.match(record.design.authorization, /ZERO network calls/);
  assert.match(record.consumes.patchRoster, /FULL replacement roster/);
  assert.match(record.evidence.incomplete, /INCOMPLETE, never passed/);
});

test('the PATCH fields are the codec\'s in schema order and encodeMembersPatchBody writes exactly the roster / permissions the contract names', () => {
  const [patch, get] = record.dependsOn;
  assert.deepEqual(patch.requires.fields, [...patchGroupFields]); assert.deepEqual(get.requires.fields, [...groupRecordFields]);
  for (const d of record.dependsOn) for (const [field, w] of Object.entries(d.requires.wire)) assert.equal(w.name, field, `${d.name}.${field}`);
  assert.equal(patch.requires.wire.members.optional, true); assert.equal(patch.requires.wire.permissions.optional, true);
  const members = [{ aci: A, role: 'admin' }, { aci: B, role: 'pending' }];
  assert.equal(encodeMembersPatchBody(3, { members }), `{"revision":3,"members":[{"aci":"${A}","role":"admin"},{"aci":"${B}","role":"pending"}]}`);
  assert.deepEqual(Object.keys(JSON.parse(encodeMembersPatchBody(3, { members, permissions: defaultPermissions }))), ['revision', 'members', 'permissions']);
  assert.deepEqual(Object.keys(JSON.parse(encodeMembersPatchBody(3, { permissions: defaultPermissions })).permissions), [...permissionKeys]);
  assert.deepEqual(JSON.parse(encodeMembersPatchBody(1, { members: [] })), { revision: 1, members: [] }, 'the last member leaving: an empty roster');
  assert.deepEqual([...rosterMemberRoles], ['admin', 'member', 'pending']); assert.deepEqual([...permissionLevels], ['admins', 'members']);
  assert.deepEqual([...memberPermissionKeys], [...permissionKeys], 'the IPC bound mirrors the codec');
  for (const [name, bad] of [['repeat', { members: [{ aci: A, role: 'admin' }, { aci: A, role: 'member' }] }], ['uppercase', { members: [{ aci: 'ABCDEFAB-1111-4111-8111-111111111111', role: 'admin' }] }],
    ['role', { members: [{ aci: A, role: 'owner' }] }], ['permissions', { permissions: { ...defaultPermissions, editInfo: 'everyone' } }], ['nothing', {}]]) {
    assert.throws(() => encodeMembersPatchBody(2, bad), /group patch refused/, name);
  }
  assert.throws(() => encodeMembersPatchBody(0, { members }), /group patch refused/, 'a revision below 1');
});

test('msgr-server group-store.ts still states the roster rules the contract consumes (sibling checkout)', { skip: store === null ? 'msgr-server sibling checkout absent: skipped, not passed' : false }, () => {
  for (const fact of ['a group with members needs at least one admin', 'only an admin can change a role or approve a join', 'only an admin can remove another member',
    'only an admin can change permissions', 'a pending joiner may only remove itself', 'the change leaves the group as it is']) assert.ok(store.includes(fact), fact);
  assert.match(store, /kind: 'deleted'/, 'the last active member leaving deletes the group');
});

test('msgr-ios GroupManager.leave PATCHes the roster without this account (sibling checkout)', { skip: manager === null ? 'msgr-ios sibling checkout absent: skipped, not passed' : false }, () => {
  assert.match(manager, /public func leave\(groupID: String\)/);
  assert.match(manager, /let remaining = record\.members\.filter \{ \$0\.aci != own \}/);
  assert.match(manager, /GroupPatchRequest\(revision: record\.revision, members: remaining\.map\(Self\.wire\)\)/);
});
