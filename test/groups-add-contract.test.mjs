// MSGR-15.6-DESKTOP: the blackboard proposal contracts/msgr-15-6-desktop.yaml against the PRODUCTION codec (dist/main/groups-codec.js),
// msgr-server's route constants and patch rule (the sibling checkout's src/groups/routes.ts and group-store.ts, when present: an
// absent sibling SKIPS those cases, never passes them), msgr-ios's Add members copy (AddMembersPresenter.swift, when present) and the
// design export's values (design/exports/DesktopAddMembers.dc.html against src/renderer/groups.css's --gr-add-* named values).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encodeGroupKeyDocument, encodeMembersPatchBody, groupRecordFields, patchGroupFields, permissionLevels, rosterMemberRoles } from '../dist/main/groups-codec.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const sibling = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8').catch(() => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')).catch(() => null);
// Loaded tolerantly so the pre-fix base (no record, no add module) still loads this file and each test goes red on its own (fixtures/groups/prefix-red-msgr-15-6.mjs).
const { addedRowText } = await import('../dist/main/groups-add.js').catch(() => ({}));
const record = parseYamlSubset(await read('contracts/msgr-15-6-desktop.yaml').catch(() => 'key: absent\n'));
const store = await sibling('msgr-server/src/groups/group-store.ts'), routes = await sibling('msgr-server/src/groups/routes.ts');
const presenter = await sibling('msgr-ios/Sources/MsgrConversationFeature/AddMembersPresenter.swift');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';

test('the proposal exposes only the two add channels and no wire or account-sync kind; its PATCH facts are the codec\'s', () => {
  assert.equal(record.key, 'MSGR-15.6-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['groups.addCandidates', 'groups.addMembers'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-server-patch-group-request-v1', 'msgr-server-group-record-response-v1']);
  const [patch, get] = record.dependsOn;
  assert.deepEqual(patch.requires.fields, [...patchGroupFields]); assert.deepEqual(get.requires.fields, [...groupRecordFields]);
  assert.deepEqual(patch.requires.roles, [...rosterMemberRoles]); assert.deepEqual(patch.requires.levels, [...permissionLevels]);
  for (const [field, w] of Object.entries(patch.requires.wire)) assert.equal(w.name, field);
  assert.equal(patch.requires.wire.members.optional, true);
  for (const fact of ['authorization', 'consistency', 'journal', 'systemRow', 'convergence']) assert.ok(record.design[fact], fact);
  assert.match(record.design.authorization, /ZERO network calls/); assert.match(record.design.convergence, /NO account-sync kind/);
  assert.match(record.consumes.bodies, /never admin or pending/);
  for (const gap of ['ownDevices', 'otherMembersRow', 'layout', 'designBoard']) assert.ok(record.namedGaps[gap], gap);
  assert.match(record.evidence.incomplete, /INCOMPLETE, never passed/);
});

test('the add body is the WHOLE roster in stored order plus each new aci as member at the stored revision; an admin, a pending or a repeated aci refuses', () => {
  const body = JSON.parse(encodeMembersPatchBody(3, [{ aci: A, role: 'admin' }, { aci: B, role: 'member' }, { aci: C, role: 'member' }]));
  assert.deepEqual(body, { revision: 3, members: [{ aci: A, role: 'admin' }, { aci: B, role: 'member' }, { aci: C, role: 'member' }] });
  assert.deepEqual(Object.keys(body), ['revision', 'members']);
  assert.throws(() => encodeMembersPatchBody(3, [{ aci: A, role: 'admin' }, { aci: A, role: 'member' }]), /group patch refused/, 'a re-added member would repeat an aci');
  // The groupKey the added people receive is the MSGR-15.3 document, byte for byte (msgr-ios content-schema.md "groupKey").
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  assert.equal(encodeGroupKeyDocument('0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00', key, 3).toString('utf8'),
    '{"groupId":"0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00","key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=","kind":"groupKey","revision":3,"v":1}');
});

test('msgr-server\'s patch still gates adding an aci on addMembers, refuses a pending add, and answers an invalid change 400 (sibling checkout)', { skip: store === null || routes === null ? 'msgr-server sibling checkout absent: skipped, not passed' : false }, () => {
  assert.match(store, /adding an aci needs addMembers/);
  assert.match(store, /if \(!satisfies\(callerRole, permissions\.addMembers\)\) return \{ kind: 'forbidden', reason: 'adding members needs addMembers' \}/);
  assert.match(store, /a new member cannot be added as pending/);
  assert.match(store, /only an admin can add an admin/);
  assert.match(routes, /case 'invalid':\n\s*return sendError\(request, reply, 400, 'VALIDATION_FAILED'/);
});

test('msgr-ios\'s Add members copy is the notice\'s: "You added Mara", "Mara and Jonas", "Mara, Jonas and Dad", blank = Unknown (sibling checkout)', { skip: presenter === null ? 'msgr-ios sibling checkout absent: skipped, not passed' : false }, () => {
  assert.match(presenter, /"You added \\\(joinedFirstNames\(names\)\)"/);
  assert.match(presenter, /"1 person added"/); assert.match(presenter, /"Only admins can add members now"/);
  assert.match(presenter, /"Could not add people\. Check your connection and try again\."/);
  assert.equal(addedRowText(['Mara Okafor']), 'You added Mara');
  assert.equal(addedRowText(['Mara', 'Jonas', 'Dad']), 'You added Mara, Jonas and Dad');
});

test('MSGR-11.247 N5: the done panel\'s gap is the export\'s own 14px, named once as --gr-add-done-gap (declared value, not measured geometry)', async () => {
  const css = (await read('src/renderer/groups.css')) + (await read('src/renderer/groups-add.css')), art = await read('design/exports/DesktopAddMembers.dc.html');
  const named = /--gr-add-done-gap: ([^;]+);/.exec(css);
  assert.ok(named, '--gr-add-done-gap is named');
  assert.equal(named[1], '14px');
  assert.ok(art.replace(/\s+/g, '').includes(`padding:40px32px32px32px;display:flex;flex-direction:column;align-items:center;gap:${named[1]}`), 'the artboard says 14px for the done panel');
  assert.match(css, /\.group-add-done \{[^}]*gap: var\(--gr-add-done-gap\)/);
});

test('groups.css\'s (and groups-add.css\'s scrim / shadow) --gr-add-* named values ARE DesktopAddMembers.dc.html\'s literals (the dialog, rows, chips, tabs and controls)', async () => {
  const css = (await read('src/renderer/groups.css')) + (await read('src/renderer/groups-add.css')), art = await read('design/exports/DesktopAddMembers.dc.html'), board = await read('design/exports/Desktop.dc.html');
  const named = (name) => { const m = new RegExp(`--gr-add-${name}: ([^;]+);`).exec(css); assert.ok(m, `--gr-add-${name}`); return m[1]; };
  const strip = (s) => s.replace(/\s+/g, '');
  const has = (source, text, what) => assert.ok(strip(source).includes(strip(text)), `${what}: ${text}`);
  has(art, `background: ${named('scrim')};`, 'scrim'); has(art, `box-shadow: ${named('shadow')};`, 'shadow');
  has(art, `max-width: ${named('max-width')}`, 'dialog width'); has(art, `border-radius: ${named('radius')}`, 'dialog radius');
  const px = (name) => { const v = named(name); return v.endsWith('rem') ? `${parseFloat(v) * 16}px` : v; }; // type sizes are rem at the 16 px base (MSGR-16.5-DESKTOP)
  has(art, `font-size: ${px('title-size')}; letter-spacing: ${named('title-tracking')}`, 'title');
  has(art, `font-size: ${px('subtitle-size')}; color: var(--muted)`, 'subtitle'); has(art, `font-weight: 600; font-size: ${px('tile-size')}; display: flex`, 'tile text');
  has(art, `font-size: ${px('chip-size')}; font-weight: 600`, 'chip text'); has(board, `font-weight: 600; font-size: ${px('button-size')}; display: flex`, 'Add members text');
  has(art, `min-height: ${named('row-min')}`, 'row'); has(art, `width: ${named('tile')}; height: ${named('tile')}; border-radius: ${named('tile-radius')}`, 'tile');
  has(art, `width: ${named('check')}; height: ${named('check')}`, 'check'); has(art, `border-radius: ${named('check-radius')}`, 'check radius');
  has(art, `width: ${named('chip-tile')}; height: ${named('chip-tile')}; border-radius: ${named('chip-radius')}`, 'chip tile');
  has(art, `width: ${named('remove')}; height: ${named('remove')}; border: 0; border-radius: ${named('remove-radius')}`, 'remove');
  has(art, `height: ${named('tab-height')}; border: 0; border-radius: ${named('tab-radius')}`, 'tab');
  has(art, `gap: 4px; padding: ${named('tablist-pad')}; border-radius: ${named('tablist-radius')}`, 'tablist');
  has(art, `width: ${named('control')}; height: ${named('control')}; border-radius: ${named('control-radius')}`, 'close control');
  has(art, `opacity: p.member ? ${named('member-opacity')} : 1`, 'member opacity');
  has(art, `font-size: ${px('line-size')}; color: var(--muted)`, 'line');
  has(board, `height: ${named('button-height')}; padding: 0 12px 0 10px; border-radius: ${named('button-radius')}`, 'Add members button');
  assert.doesNotMatch(css.slice(css.indexOf('MSGR-15.6-DESKTOP: Add members')), /#[0-9a-fA-F]{3,8}\b/, 'no colour literal: tokens.css vars only');
});
