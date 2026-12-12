// MSGR-15.3-DESKTOP: the registry, preload and composition pins of groups.create / groups.info / groups.pickPicture / groups.edit,
// their whole-call refusals through the PRODUCTION dispatcher (forged IPC never reaches the service or the relay), the AC2
// privileged boundary (a member's forged edit is refused in main with ZERO network calls; the broken candidate without that
// re-check goes red here: fixtures/groups/retained/msgr-15-3-broken-candidate.log) and the protocol boundary (the relay's 403 is
// the same distinct forbidden, nothing applied), the production client's answer mapping, and no aci / groupId / key in any answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/groups-boundary.js';
import * as portsModule from '../dist/main/groups-ports.js';
import { capabilities } from '../dist/main/security.js';
import { httpsAuthed, unsentError } from '../dist/main/unlink-ports.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit'];
const GID = '6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f';

test('the registry gains exactly the four group channels, newest last: opaque refs and text in; state words and display strings out', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-22, -18), channels, 'MSGR-15.4-DESKTOP\'s five member channels follow them (then groups.disband and MSGR-15.6-DESKTOP\'s two, then MSGR-15.9-DESKTOP\'s six call.* and MSGR-15.14-DESKTOP\'s four calls.* channels)');
  assert.deepEqual(capabilities['groups.create'], { request: { refs: 'string', name: 'string' }, response: { schemaVersion: 'number', created: 'boolean', state: 'string', ref: 'string' } });
  assert.deepEqual(capabilities['groups.info'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', name: 'string', about: 'string',
    picture: 'string', membersLabel: 'string', role: 'string', canEdit: 'boolean', timerLabel: 'string' } });
  assert.deepEqual(capabilities['groups.pickPicture'], { request: {}, response: { schemaVersion: 'number', state: 'string' } });
  assert.deepEqual(capabilities['groups.edit'], { request: { ref: 'string', name: 'string', about: 'string', picture: 'string' }, response: { schemaVersion: 'number', state: 'string' } });
  assert.deepEqual(Object.keys(boundaryModule), ['groupsBoundary']);
  assert.deepEqual(Object.keys(portsModule).sort(), ['createNeverRan', 'groupsResponseLimit', 'httpsGroups']);
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n/); // MSGR-15.4-DESKTOP's member channels, then MSGR-15.9-DESKTOP's call.* follow
  assert.match(main, /client: \(\) => \(deliveryOrigin \? httpsGroups\(send, deviceAuth, \(id\) => groupDisband\.gone\(id\)\) : null\),\n {4}exclusive: \(work\) => initialSync\.exclusive\(work\), lane: \(\) => messages\.pinLane\(\)/,
    'the device-authed relay client (none unconfigured), the initial sync\'s lane for the applied state and the message path\'s lane for the key');
  assert.match(main, /\.\.\.groupsBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? groups : null\)\),\n/);
  assert.match(main, /const groupsStopped = groups\.stop\(\);[^\n]*await groupsStopped;[^\n]*groups = composeGroups\(\);/, 'reset with the wipe / unlink / idle-expiry closeStore');
  assert.match(main, /connected: \(\) => \{[^\n]*void groups\.resume\(\);/, 'a retained create is finished on every authenticated (re)connect');
});

test('the production client maps the transcribed MSGR-6.1 answers exactly and never sends a malformed group id', async () => {
  const sent = [];
  const answer = (status, body = {}) => async (method, path, auth, payload) => { sent.push([method, path, auth.username, payload]); return { status, body: new Uint8Array(Buffer.from(JSON.stringify(body))) }; };
  const auth = () => ({ username: 'me.2', password: 'p' });
  assert.deepEqual(await portsModule.httpsGroups(answer(200, { id: GID, revision: 1 }), auth).create('{}'), { state: 'created', id: GID, revision: 1 });
  assert.deepEqual(await portsModule.httpsGroups(answer(400), auth).create('{}'), { state: 'refused' });
  // MSGR-15.3 AC1: offline (re-POSTable) ONLY when nothing can have been created; anything that may have committed is unconfirmed.
  for (const status of [401, 403, 413, 426, 429]) assert.deepEqual(await portsModule.httpsGroups(answer(status, { id: 'X', revision: 1 }), auth).create('{}'), { state: 'offline' }, String(status));
  for (const status of [200, 201, 404, 500, 502, 503]) assert.deepEqual(await portsModule.httpsGroups(answer(status, { id: 'X', revision: 1 }), auth).create('{}'), { state: 'unconfirmed' }, String(status));
  assert.deepEqual(await portsModule.httpsGroups(async () => { throw unsentError('request failed'); }, auth).create('{}'), { state: 'offline' }, 'never left');
  assert.deepEqual(await portsModule.httpsGroups(async () => { throw new Error('request failed'); }, auth).create('{}'), { state: 'unconfirmed' }, 'lost after a connection');
  assert.deepEqual(await portsModule.httpsGroups(answer(200, { revision: 5 }), auth).patch(GID, '{}'), { state: 'saved', revision: 5 });
  assert.deepEqual(await portsModule.httpsGroups(answer(409, { error: { code: 'REVISION_MISMATCH' }, revision: 7 }), auth).patch(GID, '{}'), { state: 'stale', revision: 7 });
  assert.deepEqual(await portsModule.httpsGroups(answer(409, { error: { code: 'OTHER' }, revision: 7 }), auth).patch(GID, '{}'), { state: 'offline' });
  assert.deepEqual(await portsModule.httpsGroups(answer(403), auth).patch(GID, '{}'), { state: 'forbidden' });
  assert.deepEqual(await portsModule.httpsGroups(answer(403), auth).get(GID), { state: 'forbidden' });
  // MSGR-15.4 review: only the GET handler's own envelope says "not a member"; any other 403 body proves nothing about the roster.
  const notMember = { error: { code: 'FORBIDDEN', message: 'not a member of this group', requestId: 'r' } };
  assert.deepEqual(await portsModule.httpsGroups(answer(403, notMember), auth).get(GID), { state: 'forbidden', notMember: true });
  for (const other of [{ error: { code: 'FORBIDDEN', message: 'forbidden', requestId: 'r' } }, { error: { ...notMember.error, extra: 1 } }, { ...notMember, revision: 1 }]) {
    assert.deepEqual(await portsModule.httpsGroups(answer(403, other), auth).get(GID), { state: 'forbidden' });
  }
  assert.deepEqual(await portsModule.httpsGroups(answer(404), auth).get(GID), { state: 'missing' });
  assert.deepEqual(sent.slice(0, 1), [['POST', '/v1/groups', 'me.2', '{}']]);
  const count = sent.length;
  assert.deepEqual(await portsModule.httpsGroups(answer(200), auth).get('../keys'), { state: 'missing' });
  assert.deepEqual(await portsModule.httpsGroups(answer(200), auth).patch(GID.toUpperCase(), '{}'), { state: 'offline' });
  assert.deepEqual(await portsModule.httpsGroups(answer(200), () => null).create('{}'), { state: 'offline' }, 'no credentials');
  assert.equal(sent.length, count, 'none of those reached the network');
  assert.deepEqual(await portsModule.httpsGroups(async () => { throw new Error('unreachable'); }, auth).get(GID), { state: 'offline' });
});

test('MSGR-15.3 AC1: httpsAuthed marks a failure unsent only while no connection to the server existed', async () => {
  const { EventEmitter } = await import('node:events');
  // The requester seam: `socket` is what node's ClientRequest emits ('socket' with a still-connecting socket, then 'connect').
  const fail = (socket) => (_target, _options) => {
    const req = new EventEmitter();
    req.destroy = () => undefined;
    req.end = () => queueMicrotask(() => { if (socket) { req.emit('socket', socket); socket.emit?.('connect'); } req.emit('error', new Error('ECONNRESET')); });
    return req;
  };
  const send = (requester) => httpsAuthed('https://relay.example', 1000, 4096, {}, requester)('POST', '/v1/groups', { username: 'me.2', password: 'p' }, '{}');
  const unsent = async (requester) => send(requester).then(() => 'resolved', (e) => e.unsent === true);
  assert.equal(await unsent(fail(null)), true, 'no socket at all (DNS / refused before a socket): never left');
  const connecting = Object.assign(new EventEmitter(), { connecting: true });
  assert.equal(await unsent((t, o) => { const r = fail(null)(t, o); r.end = () => queueMicrotask(() => { r.emit('socket', connecting); r.emit('error', new Error('ECONNREFUSED')); }); return r; }), true, 'a socket that never connected');
  assert.equal(await unsent(fail(Object.assign(new EventEmitter(), { connecting: true }))), false, 'connected, then failed: it may have reached the server');
  assert.equal(await unsent(fail({ connecting: false })), false, 'a reused (connected) socket');
});

test('whole-call refusals: malformed, forged, extra or non-group refs and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const puts = x.f.h.puts.length, net = x.f.h.requests.length, alicePick = (await x.contacts()).find((c) => c.name === 'Alice Liddell').ref;
    const directRef = await x.ref('Alice Liddell'), groupRef = await x.ref('Book club');
    const bad = [
      ['groups.create', { refs: '', name: 'G' }], ['groups.create', { refs: 'x'.repeat(32), name: 'G' }], ['groups.create', { refs: `${alicePick}  ${alicePick}`, name: 'G' }],
      ['groups.create', { refs: alicePick, name: 'G', members: [alice] }], ['groups.create', { refs: [alicePick], name: 'G' }], ['groups.create', { refs: alicePick, name: ' ' }],
      ['groups.create', { refs: 'f'.repeat(32), name: 'G' }], ['groups.create', { refs: `${alicePick} ${alicePick}`, name: 'G' }],
      ['groups.info', { ref: GID }], ['groups.info', { ref: directRef }], ['groups.info', { ref: groupRef, groupId: bookClub }],
      ['groups.edit', { ref: groupRef, name: 'N', about: '', picture: 'upload' }], ['groups.edit', { ref: directRef, name: 'N', about: '', picture: 'keep' }],
      ['groups.edit', { ref: groupRef, name: '', about: '', picture: 'keep' }], ['groups.edit', { ref: groupRef, name: 'N', about: '', picture: 'keep', revision: 9 }],
      ['groups.pickPicture', { path: '/etc/passwd' }]];
    for (const [channel, payload] of bad) await assert.rejects(x.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    for (const channel of channels) await assert.rejects(x.call(channel, {}, 'https://example.com/'), refused, `${channel} foreign sender`);
    await x.settled('refused');
    assert.deepEqual([x.f.h.puts.length - puts, x.f.h.requests.length - net, x.relay.calls.length], [0, 0, 0], 'nothing written, nothing requested');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2: a forged groups.edit by a member when editInfo is admins answers forbidden in main with ZERO network calls', async () => {
  const x = await groupsFixture();
  try {
    await x.bookClubRole('member');
    const ref = await x.ref('Book club');
    const info = await x.call('groups.info', { ref });
    assert.deepEqual([info.role, info.canEdit], ['member', false], 'the renderer is told not to offer Edit');
    await x.settled('info read the record'); // the details panel's member-convergence read (one GET), before the edits are counted
    const net = x.f.h.requests.length, gets = x.relay.used('GET').length;
    // No renderer at all: the edit comes straight through the production dispatcher, as forged IPC would.
    for (const picture of ['keep', 'remove']) assert.deepEqual(await x.call('groups.edit', { ref, name: 'Hijacked', about: '', picture }), { schemaVersion: 1, state: 'forbidden' });
    await x.settled('forbidden');
    assert.equal(x.f.h.requests.length - net, 0, 'ZERO network calls: refused before any GET or PATCH');
    assert.deepEqual(x.relay.used('PATCH'), []); assert.equal(x.relay.used('GET').length, gets);
    assert.equal(x.group(bookClub).name, 'Book club', 'nothing applied');
  } finally { await x.cleanup(); }
});

test('MSGR-15.3 AC2: the relay\'s 403 at the protocol boundary is the same distinct forbidden, and nothing is applied locally', async () => {
  const x = await groupsFixture();
  try {
    const ref = await x.ref('Book club'), before = x.group(bookClub);
    x.relay.mode.patch = 'forbidden';
    assert.deepEqual(await x.call('groups.edit', { ref, name: 'Readers', about: '', picture: 'remove' }), { schemaVersion: 1, state: 'forbidden' });
    await x.settled('relay forbidden');
    assert.equal(x.relay.used('PATCH').length, 1, 'main\'s check passed (an admin here); the relay refused');
    assert.deepEqual(x.group(bookClub), before, 'nothing applied');
  } finally { await x.cleanup(); }
});

test('no answer carries an aci, a group id, a key or a revision; an unlinked service answers unavailable / not found', async () => {
  const x = await groupsFixture();
  try {
    const cs = await x.contacts(), refs = cs.map((c) => c.ref).join(' ');
    const made = await x.call('groups.create', { refs, name: 'Tenants Union' });
    await x.settled('created');
    await x.call('groups.info', { ref: made.ref }); await x.call('groups.info', { ref: await x.ref('Book club') });
    await x.call('groups.edit', { ref: made.ref, name: 'Tenants', about: 'x', picture: 'keep' });
    const id = [...x.relay.groups.keys()].find((g) => g !== bookClub), key = x.group(id).key;
    for (const r of x.responses) for (const secret of [alice, bob, x.own, id, bookClub, key, x.group(bookClub).key]) assert.ok(!r.includes(secret), `${r} leaks nothing`);
    const none = boundaryModule.groupsBoundary(() => null);
    assert.deepEqual(await none['groups.create']({ refs: 'a'.repeat(32), name: 'G' }), { schemaVersion: 1, created: false, state: 'unavailable', ref: '' });
    assert.equal((await none['groups.info']({ ref: 'a'.repeat(32) })).found, false);
    assert.equal((await none['groups.edit']({ ref: 'a'.repeat(32), name: 'G', about: '', picture: 'keep' })).state, 'unavailable');
  } finally { await x.cleanup(); }
});

test('the service and its boundary log nothing; the key leaves only as the 1:1 groupKey over the message lane; groups.js is the only renderer caller', async () => {
  const service = await read('src/main/groups.ts'), ports = await read('src/main/groups-ports.ts'), boundary = await read('src/main/groups-boundary.ts'), codec = await read('src/main/groups-codec.ts');
  for (const source of [service, ports, boundary, codec]) assert.doesNotMatch(source, /console\.|enqueue\(|sendNow/);
  // MSGR-15.6-DESKTOP moved the hand-off unchanged into group-key-handoff.ts (groups.ts and groups-add.ts both call handOffGroupKey): still ONE queue site.
  const handoff = await read('src/main/group-key-handoff.ts'), adder = await read('src/main/groups-add.ts');
  assert.equal([...handoff.matchAll(/lane\.queue\(/g)].length, 1, 'one hand-off site');
  assert.equal([...service.matchAll(/lane\.queue\(/g)].length + [...adder.matchAll(/lane\.queue\(/g)].length, 0, 'the services only call it');
  assert.equal([...service.matchAll(/handOffGroupKey\(/g)].length + [...adder.matchAll(/handOffGroupKey\(/g)].length, 2, 'Create and Add members');
  assert.doesNotMatch(handoff, /console\.|enqueue\(|sendNow/);
  assert.match(service, /if \(!editRights\(group, r\.aci\)\.canEdit\) return 'forbidden';\n {4}if \(picture === 'new'/, 'the privileged check comes before anything else that could reach the network');
  const ui = await read('src/renderer/groups.js');
  assert.equal([...ui.matchAll(/invoke\('groups\.(create|edit)'/g)].length, 2, 'one send site each');
  for (const file of ['chats.js', 'compose.js', 'block.js', 'profile.js', 'safety.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /invoke\('groups\./, file);
});
