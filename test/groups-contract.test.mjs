// MSGR-15.3-DESKTOP: the blackboard proposal contracts/msgr-15-3-desktop.yaml against the PRODUCTION codec
// (dist/main/groups-codec.js), msgr-server's route constants (the sibling checkout's src/groups/routes.ts, when present: an
// absent sibling SKIPS those cases, never passes them) and msgr-ios's content-schema.md vectors (the group-state example and the
// groupKey document, transcribed verbatim here so the byte checks run without the sibling).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { createGroupFields, decodeGroupState, defaultPermissions, encodeCreateBody, encodeGroupKeyDocument, encodeGroupState, encodeMembersPatchBody, encodePatchBody, encodePermissionsPatchBody,
  groupRecordFields, groupStateFields, groupStateOptional, maxGroupMembers, maxStateCiphertextBytes, openGroupState, patchGroupFields, permissionKeys,
  permissionLevels, createMemberRoles, rosterMemberRoles, sealGroupState, stateNonceBytes, stateTagBytes } from '../dist/main/groups-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const sibling = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8').catch(() => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')).catch(() => null);
const record = parseYamlSubset(await read('contracts/msgr-15-3-desktop.yaml'));
const routes = await sibling('msgr-server/src/groups/routes.ts'), store = await sibling('msgr-server/src/groups/group-store.ts');
const schema = await sibling('msgr-ios/docs/content-schema.md');
const listOf = (source, name) => { const m = new RegExp(`export const ${name} = (\\[[^\\]]*\\])`).exec(source); return m ? JSON.parse(m[1].replaceAll("'", '"')) : null; };

test('the proposal exposes only the four group channels and no published wire; it depends on the three MSGR-1.14 server records', () => {
  assert.equal(record.key, 'MSGR-15.3-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-server-create-group-request-v1', 'msgr-server-patch-group-request-v1', 'msgr-server-group-record-response-v1']);
  for (const fact of ['idempotency', 'residual', 'convergence', 'authorization', 'stale', 'apply']) assert.ok(record.design[fact], fact);
  assert.match(record.design.idempotency, /NO client idempotency key/); assert.match(record.design.residual, /named, not solved/);
  assert.match(record.design.convergence, /NO account-sync kind/);
  assert.match(record.proposed.groupAvatarKey, /^desktop-PROPOSED/); assert.match(record.evidence.incomplete, /INCOMPLETE, never passed/);
});

test('every dependsOn field list is the production codec\'s (in schema order) and the wire optionality matches what the codec writes', () => {
  const [create, patch, get] = record.dependsOn;
  assert.deepEqual(create.requires.fields, [...createGroupFields]);
  assert.deepEqual(patch.requires.fields, [...patchGroupFields]);
  assert.deepEqual(get.requires.fields, [...groupRecordFields]);
  for (const d of record.dependsOn) for (const [field, w] of Object.entries(d.requires.wire)) assert.equal(w.name, field, `${d.name}.${field}`);
  assert.equal(create.requires.wire.inviteLinkApproval.optional, true); assert.equal(patch.requires.wire.stateCiphertext.optional, true);
  const body = JSON.parse(encodeCreateBody(['11111111-1111-4111-8111-111111111111'], Buffer.alloc(40, 1)));
  assert.deepEqual(Object.keys(body), [...createGroupFields], 'the create body writes exactly the server fields, in order');
  assert.deepEqual(body.members, [{ aci: '11111111-1111-4111-8111-111111111111', role: 'member' }]);
  assert.deepEqual(Object.keys(body.permissions), [...permissionKeys]);
  assert.deepEqual(Object.keys(JSON.parse(encodePatchBody(2, Buffer.alloc(40, 1)))), ['revision', 'stateCiphertext'], 'only revision + the sealed state: an info edit never sends members');
  assert.deepEqual(defaultPermissions, { addMembers: 'members', sendMessages: 'members', editInfo: 'admins', pinMessages: 'admins' }, 'msgr-ios GroupPermissions.defaults');
});

test('msgr-server routes.ts / group-store.ts constants equal the codec\'s (sibling checkout)', { skip: routes === null || store === null ? 'msgr-server sibling checkout absent: skipped, not passed' : false }, () => {
  assert.deepEqual(listOf(routes, 'CREATE_GROUP_FIELDS'), [...createGroupFields]);
  assert.deepEqual(listOf(routes, 'PATCH_GROUP_FIELDS'), [...patchGroupFields]);
  assert.deepEqual(listOf(routes, 'GROUP_RECORD_FIELDS'), [...groupRecordFields]);
  assert.deepEqual(listOf(routes, 'CREATE_MEMBER_ROLES'), [...createMemberRoles]);
  assert.deepEqual(listOf(routes, 'ROSTER_MEMBER_ROLES'), [...rosterMemberRoles]);
  assert.deepEqual(listOf(routes, 'PERMISSION_LEVELS'), [...permissionLevels]);
  assert.deepEqual(listOf(store, 'GROUP_PERMISSION_KEYS'), [...permissionKeys]);
  assert.match(store, new RegExp(`MAX_GROUP_MEMBERS = ${maxGroupMembers}\\b`));
  assert.equal(maxStateCiphertextBytes, 64 * 1024); assert.match(store, /MAX_STATE_CIPHERTEXT_BYTES = 64 \* 1024/);
});

test('the group state is content-schema.md\'s canonical JSON, byte for byte, sealed as nonce || AES-256-GCM || tag with no padding', () => {
  // The artboard group's state as content-schema.md "Group state" prints it before sealing.
  const example = '{"description":"Building updates and meeting notes","name":"Tenants Union","timerSeconds":2419200}';
  assert.equal(encodeGroupState({ name: 'Tenants Union', description: 'Building updates and meeting notes', timerSeconds: 2419200, avatarAttachmentId: null }).toString('utf8'), example);
  assert.deepEqual([...groupStateFields], ['avatarAttachmentId', 'description', 'name', 'timerSeconds']); assert.deepEqual([...groupStateOptional], ['avatarAttachmentId']);
  const key = Buffer.alloc(32, 9), nonce = Buffer.alloc(12, 3), state = { name: 'Tenants Union', description: 'x', timerSeconds: 0, avatarAttachmentId: '22222222-2222-4222-8222-222222222222' };
  const sealed = sealGroupState(state, key, nonce);
  assert.deepEqual(sealed.subarray(0, stateNonceBytes), nonce);
  assert.equal(sealed.length, stateNonceBytes + encodeGroupState(state).length + stateTagBytes);
  assert.deepEqual(openGroupState(sealed, key), state);
  const altered = Buffer.from(sealed); altered[20] ^= 1;
  assert.equal(openGroupState(altered, key), null, 'altered bytes do not open');
  assert.equal(decodeGroupState(Buffer.from('{"description":"","name":"G","timerSeconds":0,"extra":1}')), null, 'closed: an unknown field refuses');
  assert.equal(decodeGroupState(Buffer.from('{"avatarAttachmentId":"x","description":"","name":"G","timerSeconds":0}')), null);
  assert.equal(decodeGroupState(Buffer.from('{"description":"","name":"G","timerSeconds":-1}')), null);
  assert.deepEqual(decodeGroupState(Buffer.from('{"description":"","name":"","timerSeconds":0}')), { name: '', description: '', timerSeconds: 0, avatarAttachmentId: null }, 'a phone\'s empty name is read as given');
});

test('the groupKey document is content-schema.md\'s vector byte for byte', () => {
  const vector = '{"groupId":"0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=","kind":"groupKey","revision":3,"v":1}';
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  assert.equal(encodeGroupKeyDocument('0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00', key, 3).toString('utf8'), vector);
});

// MSGR-15.4-DESKTOP: the member / permission PATCH bodies against contracts/msgr-15-4-desktop.yaml and msgr-server.
const members = parseYamlSubset(await read('contracts/msgr-15-4-desktop.yaml'));
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

test('MSGR-15.4: the proposal exposes only the five member channels and no wire or account-sync kind; its PATCH facts are the codec\'s', () => {
  assert.equal(members.key, 'MSGR-15.4-DESKTOP');
  assert.deepEqual(members.exposedSurface, { capabilities: ['groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave'], registrationApi: false, recoveryKeyApi: false });
  for (const channel of members.exposedSurface.capabilities) assert.ok(Object.hasOwn(capabilities, channel), `${channel} is in the registry`);
  assert.deepEqual(members.exposes, []);
  assert.deepEqual(members.dependsOn.map((d) => d.name), ['msgr-server-patch-group-request-v1', 'msgr-server-group-record-response-v1']);
  const [patch, get] = members.dependsOn;
  assert.deepEqual(patch.requires.fields, [...patchGroupFields]); assert.deepEqual(get.requires.fields, [...groupRecordFields]);
  assert.deepEqual(patch.requires.roles, [...rosterMemberRoles]); assert.deepEqual(patch.requires.permissionKeys, [...permissionKeys]);
  assert.deepEqual(patch.requires.levels, [...permissionLevels]);
  for (const [field, w] of Object.entries(patch.requires.wire)) assert.equal(w.name, field);
  assert.equal(patch.requires.wire.members.optional, true); assert.equal(patch.requires.wire.permissions.optional, true);
  for (const fact of ['authorization', 'consistency', 'leave', 'convergence']) assert.ok(members.design[fact], fact);
  assert.match(members.design.authorization, /ZERO network calls/); assert.match(members.design.convergence, /NO account-sync kind/);
  assert.match(members.evidence.incomplete, /INCOMPLETE, never passed/);
});

test('MSGR-15.4: the roster body is the full replacement {revision, members [{aci, role}]} and the permission body {revision, permissions} in server key order; anything else refuses', () => {
  const roster = JSON.parse(encodeMembersPatchBody(3, [{ aci: A, role: 'admin' }, { aci: B, role: 'pending' }]));
  assert.deepEqual(roster, { revision: 3, members: [{ aci: A, role: 'admin' }, { aci: B, role: 'pending' }] });
  assert.deepEqual(Object.keys(roster), ['revision', 'members']); assert.deepEqual(Object.keys(roster.members[0]), ['aci', 'role']);
  const perms = JSON.parse(encodePermissionsPatchBody(3, { pinMessages: 'members', editInfo: 'admins', sendMessages: 'admins', addMembers: 'members' }));
  assert.deepEqual(Object.keys(perms), ['revision', 'permissions']); assert.deepEqual(Object.keys(perms.permissions), [...permissionKeys]);
  for (const bad of [() => encodeMembersPatchBody(0, []), () => encodeMembersPatchBody(3, [{ aci: A, role: 'owner' }]), () => encodeMembersPatchBody(3, [{ aci: A, role: 'admin' }, { aci: A, role: 'member' }]),
    () => encodeMembersPatchBody(3, [{ aci: 'A', role: 'admin' }]), () => encodePermissionsPatchBody(3, { ...defaultPermissions, editInfo: 'everyone' }),
    () => encodePermissionsPatchBody(3, { addMembers: 'members' })]) assert.throws(bad, /group patch refused/);
});

test('MSGR-15.4: msgr-server\'s PATCH rules the member service mirrors are still the store\'s (sibling checkout)', { skip: store === null ? 'msgr-server sibling checkout absent: skipped, not passed' : false }, () => {
  assert.match(store, /removing yourself is always allowed/);
  assert.match(store, /a group with members needs at least one admin/);
  assert.match(store, /only an admin can remove another member/);
  assert.match(store, /only an admin can change permissions/);
  assert.match(routes, /case 'invalid':\n\s*return sendError\(request, reply, 400, 'VALIDATION_FAILED'/);
});

test('msgr-ios content-schema.md still prints both vectors (sibling checkout)', { skip: schema === null ? 'msgr-ios sibling checkout absent: skipped, not passed' : false }, () => {
  assert.ok(schema.includes('`{"description":"Building updates and meeting notes","name":"Tenants Union","timerSeconds":2419200}`'));
  assert.ok(schema.includes('{"groupId":"0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=","kind":"groupKey","revision":3,"v":1}'));
  assert.match(schema, /`\{"avatarAttachmentId":"…","description":"…","name":"…","timerSeconds":<n>\}`/);
});
