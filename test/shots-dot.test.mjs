// MSGR-33.8-DESKTOP, the main-process half: the phone's "allow screenshots" flag read from a contact's profile (profile.ts over the
// real Profiles, the fake relay of fixtures/profile/harness.mjs built to the MSGR-33.2-SERVER contract text), the msgr-profile/2
// record, and the one boolean allowsShots the chat list and profiles.view carry (chats-boundary.ts / profile-boundary.ts through the
// production dispatcher). The renderer half is test/shots-dot-ui.test.mjs. Pre-fix red run: fixtures/screenshot-dot/prefix-red.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { alice, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { avatarUrl, peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';
import { flagsFalseVector, flagsTrueVector, sealFlags } from './fixtures/profile/flags.mjs';

const keyText = peerKey.toString('base64'), peerName = 'Fresh synthetic peer', entrypoint = 'file:///app/index.html';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const wrongKey = Buffer.alloc(32, 0x66);
const recordOf = (m, aci) => m.h.store().get('inbox', `profile/${aci}`);
const gets = (f, path) => f.requests.filter((call) => call.path === path).length;
/** Resolves alice's profile through the production path (learned key, GET, decrypt, commit). */
async function resolveAlice(f, answer) {
  f.responses.set(profilePath(alice), answer);
  const commit = f.nextCommit();
  await f.profiles.learned(alice, keyText);
  await within(commit, 'alice profile committed');
}
/** This account's own profile through refreshOwn(), whose outcome the test reads. */
function ownProfile(m) {
  const f = profileFixture(m.h), key = Buffer.from(m.h.ctx.profileKey()), aci = m.h.ctx.aci;
  return { f, key, aci, put: (name, options = {}) => f.responses.set(profilePath(aci), wire(name, { key, avatar: false, ...options })) };
}

test('MSGR-33.8 R1: a relay answer carrying flagsCiphertext still resolves name, about and avatar (the key list is no longer closed on it)', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    await resolveAlice(f, wire(peerName, { about: 'About text', flags: flagsTrueVector }));
    const shown = f.profiles.display(alice);
    assert.equal(f.profiles.name(alice), peerName);
    assert.deepEqual([shown.name, shown.about, shown.avatar !== null, shown.shots], [peerName, 'About text', true, true]);
    assert.equal(recordOf(m, alice).format, 'msgr-profile/2');
    // The strict relay shape still refuses what is not the contract: a non-string or oversized flagsCiphertext refuses the answer whole.
    for (const bad of [null, 5, 'x'.repeat(4097)]) {
      const route = { ...wire(peerName, { version: `bad-${typeof bad}`, flags: bad }) };
      f.responses.set(profilePath(alice), route);
      await f.profiles.refreshKnown('launch');
      assert.equal(f.profiles.display(alice).shots, true, 'a refused answer keeps the stored record, flag included');
    }
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 R2 / R3: an msgr-profile/1 record still reads (no flag), is re-resolved once and picks up a stored flag; a /2 record keeps the unchanged shortcut', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h), path = profilePath(alice);
  try {
    await m.h.store().put('inbox', `profile/${alice}`, { format: 'msgr-profile/1', key: keyText, learned: true, displayKey: keyText,
      updatedAt: 'v1', name: peerName, about: 'Synthetic about', avatar: null });
    const old = f.profiles.display(alice);
    assert.deepEqual([old.name, old.shots], [peerName, false], 'R2: the /1 record reads, shots false');
    assert.equal(f.profiles.name(alice), peerName);
    assert.equal(f.profiles.allowsShots([alice]).size, 0);
    f.responses.set(path, wire(peerName, { version: 'v1', flags: flagsTrueVector }));
    await f.profiles.learned(alice, keyText);
    await within(f.profiles.refreshOwn(), 'queued profile jobs drained');
    assert.equal(gets(f, path), 1, 'R3: the same updatedAt is re-resolved once');
    assert.equal(f.profiles.display(alice).shots, true);
    assert.deepEqual([...f.profiles.allowsShots([alice])], [alice]);
    assert.equal(recordOf(m, alice).format, 'msgr-profile/2');
    const transfers = () => f.requests.filter((call) => call.url === avatarUrl).length, before = transfers();
    await f.profiles.refreshKnown('launch');
    assert.equal(gets(f, path), 2);
    assert.equal(transfers(), before, 'a /2 record with an unchanged updatedAt takes the shortcut: no avatar transfer');
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 review nit: a legacy /1 record whose updatedAt is unchanged keeps its stored avatar (no transfer, no decode) and only re-reads the flag', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h), path = profilePath(alice);
  try {
    await resolveAlice(f, wire(peerName, { version: 'v1' }));
    const stored = recordOf(m, alice), transfers = () => f.requests.filter((call) => call.url === avatarUrl).length, before = transfers();
    assert.ok(stored.avatar !== null, 'the fixture profile has an avatar');
    const { shots: _shots, ...legacy } = stored;
    await m.h.store().put('inbox', `profile/${alice}`, { ...legacy, format: 'msgr-profile/1' });
    f.responses.set(path, wire(peerName, { version: 'v1', flags: flagsTrueVector }));
    await f.profiles.refreshKnown('launch');
    await within(f.profiles.refreshOwn(), 'queued profile jobs drained');
    assert.equal(transfers(), before, 'the first launch after upgrade fetches no avatar again');
    const now = recordOf(m, alice);
    assert.deepEqual([now.format, now.shots, now.avatar], ['msgr-profile/2', true, stored.avatar], 'the flag is picked up, the stored avatar kept');
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 R4: an unreadable flag is no dot and never a decrypt outcome; an unreadable name keeps today\'s decrypt and leaves the record', async () => {
  const m = await messagesFixture(), { f, key, aci, put } = ownProfile(m);
  try {
    put('Own name', { flags: sealFlags(key, true), version: 'v1' });
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    assert.equal(f.profiles.display(aci).shots, true, 'the own flag reads (the rail tile)');
    put('Own name', { flags: sealFlags(wrongKey, true), version: 'v2' });
    assert.equal(await f.profiles.refreshOwn(), 'updated', 'a flag sealed under another key: updated (the flag cleared), not decrypt');
    assert.equal(f.profiles.display(aci).shots, false);
    put('Own name', { flags: flagsTrueVector.replace(/.$/, 'A').replace(/^./, 'B'), version: 'v3' });
    assert.equal(await f.profiles.refreshOwn(), 'unchanged', 'a tampered flag: no flag, nothing else moved');
    put('Own name', { flags: sealFlags(key, true), version: 'v4' });
    await f.profiles.refreshOwn();
    assert.equal(f.profiles.display(aci).shots, true);
    f.responses.set(profilePath(aci), wire('Other name', { key: wrongKey, avatar: false, flags: sealFlags(wrongKey, false), version: 'v5' }));
    assert.equal(await f.profiles.refreshOwn(), 'decrypt', 'a name that will not open is still decrypt');
    assert.deepEqual([f.profiles.display(aci).name, f.profiles.display(aci).shots], ['Own name', true], 'the record, last flag included, is untouched');
    f.responses.set(profilePath(aci), () => ({ status: 500, bytes: Buffer.from('{}') }));
    assert.equal(await f.profiles.refreshOwn(), 'transport');
    assert.equal(f.profiles.display(aci).shots, true, 'a download failure keeps the stored flag');
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8: the profile revision, and chats.status\'s, move exactly once per flag change (a flags-only change moves updatedAt too)', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    await resolveAlice(f, wire(peerName, { version: 'v1', flags: flagsTrueVector }));
    const rowOf = async () => { for (let i = 0; ; i++) { const row = await f.call('chats.list', { index: i }); if (!row.found || row.title === peerName) return row; } };
    const status = () => f.call('chats.status', {});
    const first = await status(), shown = await rowOf();
    assert.equal(shown.allowsShots, true);
    const profileRevision = f.profiles.revision();
    f.responses.set(profilePath(alice), wire(peerName, { version: 'v2', flags: flagsFalseVector }));
    await f.profiles.refreshKnown('launch');
    assert.equal(f.profiles.revision(), profileRevision + 1);
    const second = await status();
    assert.notEqual(second.revision, first.revision);
    assert.equal((await rowOf()).allowsShots, false);
    f.responses.set(profilePath(alice), wire(peerName, { version: 'v3', flags: flagsFalseVector }));
    await f.profiles.refreshKnown('launch');
    assert.equal(f.profiles.revision(), profileRevision + 1, 'a new version with the same flag moves nothing');
    assert.equal((await status()).revision, second.revision);
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 allowsShots(): fail closed per aci, and an unchanged poll re-validates no record', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    await resolveAlice(f, wire(peerName, { flags: flagsTrueVector }));
    assert.deepEqual([...f.profiles.allowsShots([alice, 'not-a-uuid', '', alice.toUpperCase()])], [alice]);
    // A second Profiles over a counting view of the same store (the real store object is frozen).
    const real = m.h.store();
    let reads = 0;
    const counting = Object.create(real, { get: { value: (...args) => { if (String(args[1]).startsWith('profile/')) reads++; return real.get(...args); } } });
    const g = profileFixture(Object.create(m.h, { store: { value: () => counting } }));
    try {
      const warm = g.profiles.allowsShots([alice]);
      const again = g.profiles.allowsShots([alice]);
      assert.deepEqual([...warm], [alice]);
      assert.deepEqual([...again], [alice]);
      assert.equal(reads, 1, 'an unchanged record is read once across polls, not once per poll');
    } finally { await g.cleanup(); }
    await m.h.store().put('inbox', `profile/${alice}`, { ...recordOf(m, alice), shots: 'yes' });
    assert.equal(f.profiles.allowsShots([alice]).size, 0, 'an off-schema record shows nobody');
  } finally { await f.cleanup(); await m.cleanup(); }
});

/** A chatsBoundary over the harness's real chats with a stub shots reader, behind the production dispatcher. */
function stubbed(f, shots) {
  const handlers = chatsBoundary(() => f.chats, () => 0, f.profiles.revision, () => null, () => null, () => shots);
  return (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload });
}
async function listing(call) {
  const status = await call('chats.status'), rows = [];
  for (let i = 0; i < status.rows; i++) rows.push(await call('chats.list', { index: i }));
  const contacts = [];
  for (let i = 0; i < status.contacts; i++) contacts.push(await call('chats.contact', { index: i }));
  return { rows, contacts };
}

test('MSGR-33.8 R5: only a direct person row or picker contact can carry the dot, whatever the reader names; a throwing or non-Set reader shows nobody', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    const asked = [];
    const everyone = { allowsShots(acis) { asked.push(acis); return new Set([...acis, groupId, m.h.ctx.aci]); } };
    const { rows, contacts } = await listing(stubbed(f, everyone));
    assert.equal(asked.length, 1, 'one reader call per poll, however many rows and contacts');
    assert.equal(new Set(asked[0]).size, asked[0].length, 'deduped');
    assert.ok(rows.some((r) => r.kind === 'direct' && r.allowsShots === true), 'positive control: a direct row');
    for (const row of rows) if (row.kind !== 'direct') assert.equal(row.allowsShots, false, `${row.kind} row`);
    assert.ok(contacts.some((c) => c.allowsShots === true), 'positive control: a picker contact');
    for (const reader of [{ allowsShots() { throw new Error('unreadable'); } }, { allowsShots: () => [alice] }, { allowsShots: () => null }, null]) {
      const answer = await listing(stubbed(f, reader));
      assert.deepEqual([...answer.rows.map((r) => r.allowsShots), ...answer.contacts.map((c) => c.allowsShots)].filter(Boolean), []);
    }
    // verified is unchanged beside it.
    assert.ok(rows.every((r) => r.verified === false));
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 profiles.view: a person\'s own avatar reads the flag; a group row, Note to Self as listed and a found:false answer never do', async () => {
  const m = await messagesFixture(), { f, key, aci, put } = ownProfile(m);
  try {
    put('Own name', { flags: sealFlags(key, true) });
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    await resolveAlice(f, wire(peerName, { flags: flagsTrueVector }));
    const members = f.chats.members();
    const self = members.find((c) => c.row.kind === 'noteToSelf'), peer = members.find((c) => c.aci === alice), group = members.find((c) => c.groupId === groupId);
    const view = (ref, index = -1) => f.call('profiles.view', { ref, index });
    assert.equal((await view(peer.row.ref)).allowsShots, true, 'a direct chat\'s person');
    assert.equal((await view(self.row.ref)).allowsShots, false, 'Note to Self as listed, though the own flag is on');
    assert.equal((await view(self.row.ref, 0)).allowsShots, true, 'the rail tile (index 0): the account\'s own flag');
    assert.equal((await view(group.row.ref)).allowsShots, false, 'a group row');
    assert.deepEqual([(await view('ab'.repeat(16))).found, (await view('ab'.repeat(16))).allowsShots], [false, false]);
    assert.ok(aci);
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 AC5: nothing the flag touches logs a name, key, ciphertext or the flag document', async (t) => {
  const m = await messagesFixture(), f = profileFixture(m.h), { key, aci, put } = ownProfile(m);
  const logs = [];
  const capture = (chunk) => { logs.push(Buffer.from(chunk).toString()); return true; };
  t.mock.method(process.stdout, 'write', capture); t.mock.method(process.stderr, 'write', capture);
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, level, (...args) => { logs.push(args.map(String).join(' ')); });
  try {
    await resolveAlice(f, wire(peerName, { about: 'private about canary', flags: flagsTrueVector }));
    f.responses.set(profilePath(alice), wire(peerName, { about: 'private about canary', version: 'v2', flags: flagsFalseVector }));
    await f.profiles.refreshKnown('launch');
    f.responses.set(profilePath(alice), wire(peerName, { about: 'private about canary', version: 'v3', flags: flagsTrueVector.replace(/^./, 'B') }));
    await f.profiles.refreshKnown('launch');
    f.responses.set(profilePath(alice), () => ({ status: 500, bytes: Buffer.from('{}') }));
    await f.profiles.refreshKnown('launch');
    put('Own name', { flags: sealFlags(key, true) });
    await f.profiles.refreshOwn();
    await listing((channel, payload) => f.call(channel, payload));
    for (const member of f.chats.members()) await f.call('profiles.view', { ref: member.row.ref, index: -1 });
    const text = logs.join('\n');
    assert.ok(aci);
    for (const secret of [peerName, 'private about canary', keyText, key.toString('base64'), flagsTrueVector, flagsFalseVector, 'screenshotsAllowed', 'flagsCiphertext']) {
      assert.equal(text.includes(secret), false, `no log carries ${secret.slice(0, 12)}`);
    }
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-33.8 AC5: no console call in the flag\'s source, and the contract record names what it widens and depends on', async () => {
  for (const path of ['src/renderer/shots-dot.js', 'src/main/profile-codec.ts', 'src/main/profile.ts', 'src/main/profile-boundary.ts', 'src/main/chats-boundary.ts']) {
    assert.doesNotMatch(await read(path), /\bconsole\./, path);
  }
  const record = await read('contracts/msgr-33-8-desktop.yaml');
  assert.match(record, /^key: MSGR-33\.8-DESKTOP$/m);
  for (const entry of ['profiles.view.allowsShots', 'chats.list.allowsShots', 'chats.contact.allowsShots', 'groups.addCandidates.rows.allowsShots', 'flagsCiphertext', 'msgr-profile-v1/flags', 'msgr-profile/2', 'neverWrites']) {
    assert.ok(record.includes(entry), entry);
  }
  assert.match(record, /^ {2}registrationApi: false$/m);
  assert.match(record, /^ {2}recoveryKeyApi: false$/m);
});

test('MSGR-33.8 R10 / R11: the size-gated files stay within their limits and the field name passes the capability rule', async () => {
  const lines = async (path) => (await read(path)).split('\n').length - 1;
  assert.ok(await lines('src/main/main.ts') <= 700, 'main.ts');
  assert.ok(await lines('src/main/security.ts') <= 700, 'security.ts');
  assert.ok(await lines('src/renderer/search.js') <= 700, 'search.js');
  assert.doesNotMatch('allowsShots', /key|secret|seed|prekey|identity|private|password|pin|profile/i);
});
