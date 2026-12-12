// MSGR-15.6-DESKTOP: the registry, preload and composition pins of groups.addCandidates / groups.addMembers, their whole-call refusals
// through the PRODUCTION dispatcher (forged IPC never reaches the service or the relay), the AC2 privileged boundary (a forged Confirm
// by a caller who may not add is refused in main with ZERO network calls; the broken candidate without the stored-roster check goes
// red here: fixtures/groups/retained/msgr-15-6-broken-candidate.log), the response bounds, and no aci / groupId / key in any answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/groups-members-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { GROUP, add, addDora, candidates, dora, pick, setStored, word } from './fixtures/groups/add-helpers.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const entry = 'file:///app/dist/renderer/index.html';
const people = { schemaVersion: 'number', found: 'boolean', allowed: 'boolean', count: 'number', rows: 'addRows' };

test('registry gains groups.addCandidates and groups.addMembers right after groups.disband; the preload equals the registry; the record and main.ts compose them', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-7, -4), ['groups.disband', 'groups.addCandidates', 'groups.addMembers']);
  assert.deepEqual(capabilities['groups.addCandidates'], { request: { ref: 'string' }, response: people });
  assert.deepEqual(capabilities['groups.addMembers'], { request: { ref: 'string', refs: 'string' }, response: { schemaVersion: 'number', state: 'string', notice: 'string' } });
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), record = await read('contracts/msgr-15-6-desktop.yaml');
  const listed = [...preload.slice(preload.indexOf('const channels'), preload.indexOf('contextBridge.exposeInMainWorld')).matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...listed].sort(), Object.keys(capabilities).sort(), 'the frozen allow-list is exactly the registry');
  assert.deepEqual(listed.slice(-7, -4), ['groups.disband', 'groups.addCandidates', 'groups.addMembers'], 'and ends with the same newest channels');
  assert.match(record, /capabilities:\n\s+- groups\.addCandidates\n\s+- groups\.addMembers\n/, 'the contract record owns exactly these channels');
  assert.match(main, /lane: \(\) => messages\.pinLane\(\), history: \(\) => search, now: \(\) => Date\.now\(\) \}\);/, 'main.ts composes the adder over the lane, the search history and the clock');
  assert.match(main, /connected: \(\) => \{[^\n]*void groupMembers\.resume\(\);/, 'a journalled add is settled on every authenticated (re)connect');
  assert.ok(main.trimEnd().split('\n').length <= 700, 'main.ts stays within the source size gate');
});

test('whole-call refusals: malformed, forged or extra fields, a non-group chat, a duplicate, an aci and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const net = x.f.h.requests.length, groupRef = await x.ref(GROUP), directRef = await x.ref('Alice Liddell'), noteRef = await x.ref('Note to Self'), ok = 'a'.repeat(32);
    const bad = [
      ['groups.addCandidates', { ref: directRef }], ['groups.addCandidates', { ref: noteRef }], ['groups.addCandidates', { ref: bookClub }], ['groups.addCandidates', { ref: 'x'.repeat(32) }],
      ['groups.addCandidates', {}], ['groups.addCandidates', { ref: groupRef, index: 0 }], ['groups.addCandidates', { ref: groupRef, aci: alice }],
      ['groups.addMembers', { ref: groupRef, refs: '' }], ['groups.addMembers', { ref: groupRef }], ['groups.addMembers', { ref: groupRef, refs: `${ok} ${ok}` }],
      ['groups.addMembers', { ref: groupRef, refs: alice }], ['groups.addMembers', { ref: groupRef, refs: `${ok}  ${'b'.repeat(32)}` }],
      ['groups.addMembers', { ref: groupRef, refs: Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(32, '0')).join(' ') }],
      ['groups.addMembers', { ref: groupRef, refs: ok, aci: bob }], ['groups.addMembers', { ref: directRef, refs: ok }], ['groups.addMembers', { ref: noteRef, refs: ok }],
      ['groups.addMembers', { ref: groupRef, refs: 5 }], ['groups.addMembers', { ref: bookClub, refs: ok }]];
    for (const [channel, payload] of bad) await assert.rejects(x.call(channel, payload), refused, `${channel} ${JSON.stringify(payload).slice(0, 80)}`);
    for (const [channel, payload] of [['groups.addCandidates', { ref: groupRef }], ['groups.addMembers', { ref: groupRef, refs: ok }]]) {
      await assert.rejects(x.call(channel, payload, 'https://example.com/'), refused, `${channel} foreign sender`);
    }
    await x.settled('refused');
    assert.deepEqual([x.f.h.requests.length - net, x.relay.calls.length], [0, 0], 'nothing requested');
  } finally { await x.cleanup(); }
});

test('MSGR-15.6 AC2: a forged groups.addMembers by a member under admins-only / a pending member answers forbidden with ZERO network calls', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    await addDora(x);
    const ref = await x.ref(GROUP), answer = await candidates(x, ref), rows = [pick(answer, 'recent', 'Alice Liddell'), pick(answer, 'recent', 'Dora Vance')];
    assert.equal(answer.allowed, true);
    for (const [name, change] of [['admins-only', (g) => ({ permissions: { ...g.permissions, addMembers: 'admins' } })],
      ['pending', (g) => ({ members: g.members.map((m) => (m.aci === x.own ? { ...m, role: 'pending' } : m)) })]]) {
      await setStored(x, (g) => ({ permissions: { ...g.permissions, addMembers: 'members' }, ...change(g) }));
      const net = x.f.h.requests.length;
      // No renderer at all: the Confirm comes straight through the production dispatcher, as forged IPC would.
      assert.deepEqual(await add(x, ref, ...rows), word('forbidden'), name);
      await x.settled(name);
      assert.equal(x.f.h.requests.length - net, 0, `${name}: ZERO network calls`);
      assert.deepEqual(x.relay.used('PATCH'), [], `${name}: no PATCH`);
    }
  } finally { await x.cleanup(); }
});

test('response bounds: rows off the closed words, an aci-shaped ref, a wrong count, a filled not-found / not-allowed answer or a notice outside `added` is refused', async () => {
  const row = (patch) => ({ ref: 'a'.repeat(32), name: 'Mara Okafor', line: 'Messaged today', tab: 'recent', member: false, allowsShots: false, ...patch });
  const ok = { schemaVersion: 1, found: true, allowed: true, count: 2, rows: [row({}), row({ ref: 'b'.repeat(32), tab: 'contacts', line: 'In your contacts' })] };
  const none = { schemaVersion: 1, found: false, allowed: false, count: 0, rows: [] }, denied = { ...none, found: true };
  const call = (reply, channel = 'groups.addCandidates', payload = { ref: 'c'.repeat(32) }) =>
    dispatchCapability({ [channel]: () => reply }, { senderUrl: entry, entrypoint: entry, channel, payload });
  for (const good of [ok, none, denied, { ...ok, count: 1, rows: [row({ member: true, line: 'Already in this group' })] }, { ...ok, rows: [row({ allowsShots: true }), row({ ref: 'b'.repeat(32) })] }]) {
    assert.deepEqual(await call(good), good);
  }
  // MSGR-33.8-DESKTOP: every row carries the REQUIRED boolean allowsShots (a row without it, or with a non-boolean, refuses the answer whole).
  const { allowsShots: _dropped, ...bare } = row({});
  for (const bad of [{ rows: [bare, row({})] }, { rows: [row({ allowsShots: 'true' }), row({})] }, { rows: [row({ allowsShots: 1 }), row({})] }]) {
    await assert.rejects(call({ ...ok, ...bad }), refused, `MSGR-33.8 ${JSON.stringify(bad).slice(0, 100)}`);
  }
  for (const bad of [{ count: 1 }, { count: 3 }, { rows: [row({ ref: alice })] }, { rows: [row({ name: '' }), row({})] }, { rows: [row({ tab: 'groups' }), row({})] },
    { rows: [row({ line: 'Messaged never' }), row({})] }, { rows: [row({ member: true }), row({})] }, { rows: [row({ line: 'Already in this group' }), row({})] },
    { rows: [row({ aci: alice }), row({})] }, { rows: 'Mara' }, { rows: Array.from({ length: 2001 }, () => row({})), count: 2001 }, { allowed: 'yes' }]) {
    await assert.rejects(call({ ...ok, ...bad }), refused, JSON.stringify(bad).slice(0, 100));
  }
  for (const bad of [{ allowed: true }, { count: 1 }, { rows: [row({})] }]) await assert.rejects(call({ ...none, ...bad }), refused, `not found ${JSON.stringify(bad).slice(0, 60)}`);
  for (const bad of [{ count: 1 }, { rows: [row({})] }]) await assert.rejects(call({ ...denied, ...bad }), refused, `not allowed ${JSON.stringify(bad).slice(0, 60)}`);
  const confirm = (reply) => call(reply, 'groups.addMembers', { ref: 'c'.repeat(32), refs: 'a'.repeat(32) });
  for (const good of [word('added', 'You added Mara'), word('forbidden'), word('stale'), word('invalid'), word('offline'), word('unavailable')]) assert.deepEqual(await confirm(good), good);
  for (const bad of [word('saved'), word('left'), word('added'), word('added', 'Mara was added'), word('added', `You added ${'x'.repeat(4090)}`), word('forbidden', 'You added Mara'), { schemaVersion: 1, state: 'added' },
    { ...word('added', 'You added Mara'), aci: alice }]) await assert.rejects(confirm(bad), refused, JSON.stringify(bad).slice(0, 80));
});

test('MSGR-15.6 AC2: no answer carries an aci, a group id or a key; an unlinked service answers not found / unavailable with an empty notice', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    const ref = await x.ref(GROUP), answer = await candidates(x, ref);
    assert.equal((await add(x, ref, pick(answer, 'recent', 'Alice Liddell'), pick(answer, 'recent', 'Dora Vance'))).state, 'added');
    await x.settled('added');
    await x.call('groups.members', { ref, stamp: '' }); await candidates(x, ref);
    const key = x.group(bookClub).key;
    for (const r of x.responses) for (const secret of [alice, bob, dora, x.own, bookClub, key]) assert.ok(!r.includes(secret), `${r} leaks nothing`);
    const none = boundaryModule.groupMembersBoundary(() => null);
    assert.deepEqual(await none['groups.addCandidates']({ ref: 'a'.repeat(32) }), { schemaVersion: 1, found: false, allowed: false, count: 0, rows: [] });
    assert.deepEqual(await none['groups.addMembers']({ ref: 'a'.repeat(32), refs: 'b'.repeat(32) }), word('unavailable'));
  } finally { await x.cleanup(); }
});

test('MSGR-33.8: every Add members row carries allowsShots from ONE profile read over the deduped people; a missing, throwing or non-Set reader shows nobody', async () => {
  const x = await groupsFixture();
  try {
    await addDora(x);
    const ref = await x.ref(GROUP), asked = [];
    x.dialog.shots = { allowsShots: (acis) => { asked.push([...acis]); return new Set([dora]); } };
    const answer = await candidates(x, ref);
    assert.ok(answer.rows.length >= 3 && answer.rows.some((r) => r.tab === 'contacts'), 'both tabs are listed');
    for (const r of answer.rows) assert.equal(r.allowsShots, r.name === 'Dora Vance', `${r.tab} ${r.name}`);
    assert.ok(answer.rows.filter((r) => r.name === 'Dora Vance').length >= 2, 'Dora is marked on both tabs');
    assert.equal(asked.length, 1, 'ONE read per candidates() call');
    assert.equal(new Set(asked[0]).size, asked[0].length, 'the acis asked are deduped');
    for (const reader of [null, { allowsShots: () => { throw new Error('profile store down'); } }, { allowsShots: () => [dora] }, { allowsShots: () => new Map([[dora, true]]) }]) {
      x.dialog.shots = reader;
      const rows = (await candidates(x, ref)).rows;
      assert.ok(rows.length >= 3 && rows.every((r) => r.allowsShots === false), `nobody shows the dot: ${reader === null ? 'absent' : String(reader.allowsShots)}`);
    }
    for (const r of x.responses) assert.ok(!r.includes(dora), 'no aci crosses');
  } finally { await x.cleanup(); }
});

test('the add service and its boundary log nothing; THE privileged check precedes every request; groups-add.js is the only renderer caller', async () => {
  const service = await read('src/main/groups-add.ts'), boundary = await read('src/main/groups-members-boundary.ts');
  for (const source of [service, boundary]) assert.doesNotMatch(source, /console\./);
  const body = service.slice(service.indexOf('    add(ref: string'), service.indexOf('    /** Settles a journalled add'));
  assert.ok(body.indexOf('if (!mayAdd(found.group, r.aci)) return answer(\'forbidden\');') > 0, 'the stored-roster check is in add()');
  for (const request of ['client.get(', 'client.patch(', 'settle(r, client', 'ports.client()']) {
    assert.ok(body.indexOf('if (!mayAdd(found.group, r.aci)) return answer(\'forbidden\');') < body.indexOf(request), `the check comes before ${request}`);
  }
  const ui = await read('src/renderer/groups-add.js');
  assert.equal([...ui.matchAll(/invoke\('groups\.addMembers'/g)].length, 1, 'one send site for Confirm');
  assert.equal([...ui.matchAll(/invoke\('groups\.addCandidates'/g)].length, 1, 'one read site for the people');
  for (const file of ['groups.js', 'groups-members.js', 'chats.js', 'compose.js', 'block.js', 'profile.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /groups\.add(Candidates|Members)/, file);
});
