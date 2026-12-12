// MSGR-33.5-DESKTOP AC4 and AC5 through the production capability dispatcher: what a disband does when the relay refuses or cannot be reached
// (nothing is written, sealed or sent), the relay's own 404 (already disbanded), the own-device deadline against an explicit stop, the
// group client's DELETE mapping, and that no log line carries the group name, message text or keys. Same composition as
// group-disband-send.test.mjs (real encrypted store, real libsignal devices, the production disband service, group client, message path and
// THE wipe); only the relay (msgr-server's DELETE /v1/groups/:id, transcribed in fixtures/groups/relay.mjs) and the clock are controlled.
// 'down' (the request provably never left: unlink-ports unsentError) and 'lost' (it reached the relay and the answer was lost; nothing was
// deleted) are distinct named cases that both answer `offline`. Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { httpsGroups } from '../dist/main/groups-ports.js';
import { bookClubKey, groupsFixture, within } from './fixtures/groups/state.mjs';
import { GROUP_NAME, MARKER, assertWiped, captureLogs, controls, disbandText, groupId, held, noDirectSideEffects, seedBookClub, sender } from './fixtures/groups/disband.mjs';

// Loaded through import().catch so this suite still loads on a pre-fix base (no such module): its tests go red one by one (fixtures/groups/prefix-red-msgr-33-5.mjs).
const { disbandSendDeadlineMs = 10_000 } = await import('../dist/main/group-disband-send.js').catch(() => ({}));

const word = (state) => ({ schemaVersion: 1, state });
const deleted = (g) => g.relay.used('DELETE', `/v1/groups/${groupId}`).length;
async function withGroup(body, options = { extraMembers: 1, ownOthers: 1 }) {
  const g = await groupsFixture(options);
  try { await body(g, await seedBookClub(g)); } finally { await g.cleanup(); }
}
/** Disbands through the dispatcher with the relay in `mode`; asserts the answer, that exactly the ONE DELETE left, and that nothing at all changed. */
async function refusedWith(mode, expected) {
  await withGroup(async (g, ctx) => {
    const f = g.f, before = await held(g, ctx), control = await controls(g), side = await noDirectSideEffects(g), group = structuredClone(g.group(groupId));
    await g.settled('before');
    const net = f.h.requests.length, writes = f.h.puts.length, puts = f.h.sends().length;
    g.relay.mode.delete = mode;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word(expected), `relay mode ${mode}`);
    await g.settled('refused');
    assert.deepEqual(f.h.requests.slice(net).map((r) => `${r.method} ${r.path}`), [`DELETE /v1/groups/${groupId}`], 'exactly the one DELETE: no key fetch, no PUT of any kind');
    assert.equal(f.h.sends().length, puts, 'no groupDisband was sent');
    assert.equal(f.h.puts.length, writes, 'literally no store write');
    assert.deepEqual(await held(g, ctx), before, 'the store is exactly as it was');
    assert.deepEqual(await controls(g), control);
    assert.deepEqual(await noDirectSideEffects(g), side);
    assert.ok(g.relay.groups.has(groupId), 'the relay still holds the group');
    assert.deepEqual(g.group(groupId), group, 'the stored group (roster, key, revision) is untouched');
  });
}

test('MSGR-33.5 AC4: the relay answers 403 (while the stored roster says admin): forbidden, nothing sent, store unchanged', () => refusedWith('forbidden', 'forbidden'));
test('MSGR-33.5 AC4: the relay is unreachable and the request never left (down): offline, nothing sent, store unchanged', () => refusedWith('down', 'offline'));
test('MSGR-33.5 AC4: the request reached the relay and the answer was lost (lost): offline, nothing sent, store unchanged', () => refusedWith('lost', 'offline'));
test('MSGR-33.5 AC4: a 5xx, the router\'s route-not-found 404 and a bare 404 are not a disband: offline each, nothing sent, store unchanged', async () => {
  for (const mode of ['error', 'route-404', 'bare-404']) await refusedWith(mode, 'offline');
});

test('MSGR-33.5 AC4: with the whole network down the answer is offline and no request is even recorded; the group stays disbandable once the relay is back', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, net = f.h.requests.length;
    f.h.network.down = true; // the harness's http rejects every request as an unreachable relay (nothing recorded)
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('offline'));
    await g.settled('offline');
    assert.deepEqual(f.h.requests.length - net, 0);
    assert.equal(deleted(g), 0);
    f.h.network.down = false;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('disbanded'), 'a retry once the relay is back disbands');
    await g.settled('retried');
    assert.equal(deleted(g), 1);
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.5: the relay\'s own 404 "no such group" (already disbanded) answers gone: THE wipe runs through the group client\'s observer and no document is sent', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, net = f.h.requests.length, puts = f.h.sends().length;
    g.relay.disband(groupId); // another admin's device already did it
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('gone'));
    await g.settled('gone');
    assert.deepEqual(f.h.requests.slice(net).map((r) => `${r.method} ${r.path}`), [`DELETE /v1/groups/${groupId}`]);
    assert.equal(f.h.sends().length, puts, 'a disband this call did not make sends no document');
    await assertWiped(g, ctx);
  });
});

test('a confirmed relay deletion with an unavailable local wipe does not report completion', async () => {
  await withGroup(async (g, ctx) => {
    g.dialog.wipeDown = true;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('unavailable'));
    assert.equal(g.relay.groups.has(groupId), false);
    assert.ok(g.group(groupId), 'local state remains until the wipe can run');
    g.dialog.wipeDown = false;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('gone'));
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.5: an own-device send past its deadline counts as not reached, but the disband still answers disbanded and wipes', async () => {
  await withGroup(async (g, ctx) => {
    const hold = g.f.holdSendNow(), running = g.call('groups.disband', { ref: ctx.ref });
    await within(hold.entered, 'the own-device send reached the relay edge');
    assert.equal(g.disbandTimers().length, 1, 'ONE deadline armed for the stalled send');
    g.advanceDisband(disbandSendDeadlineMs - 1);
    assert.equal(g.disbandTimers().length, 1, 'not yet due: the send is still waited for');
    g.advanceDisband(2);
    assert.deepEqual(await within(running, 'disband past the deadline'), word('disbanded'));
    hold.release();
    await g.settled('stalled send released');
    assert.equal(deleted(g), 1);
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.5: a stopped service answers unavailable with ZERO requests and changes nothing', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, before = await held(g, ctx);
    await g.groupDisbander.stop();
    const net = f.h.requests.length;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('unavailable'));
    assert.equal(f.h.requests.length, net);
    assert.deepEqual(await held(g, ctx), before);
  });
});

test('MSGR-33.5: a stop DURING a disband lets it settle: it is neither dropped nor left running', async () => {
  await withGroup(async (g, ctx) => {
    const hold = g.f.holdSendNow(), running = g.call('groups.disband', { ref: ctx.ref });
    await within(hold.entered, 'the own-device send reached the relay edge');
    const stopping = g.groupDisbander.stop();
    g.advanceDisband(disbandSendDeadlineMs + 1);
    assert.deepEqual(await within(running, 'disband finished'), word('disbanded'));
    await within(stopping, 'stop settled');
    hold.release();
    await g.settled('released');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.5: a 410 for an own device re-linked with a new registration id refreshes its session and re-sends once', async () => {
  await withGroup(async (g, ctx) => {
    const f = g.f, me = f.h.ctx.deviceId, second = f.h.live.find((d) => d.deviceId === me + 1);
    const relinked = f.h.ownDevice(me + 1, second.registrationId + 1000);
    f.h.live.splice(f.h.live.indexOf(second), 1, relinked);
    const ownBefore = f.puts(f.h.ctx.aci).length;
    assert.deepEqual(await g.call('groups.disband', { ref: ctx.ref }), word('disbanded'));
    await g.settled('refreshed');
    assert.deepEqual(f.puts(f.h.ctx.aci).slice(ownBefore).map((p) => p.status), [410, 200], 'the stale registration was named, the refreshed send stored');
    const docs = (await f.h.reads(relinked)).map((t) => JSON.parse(t)).filter((x) => x.kind === 'groupDisband');
    assert.equal(docs.length, 1, 'the re-linked device read exactly one groupDisband');
  });
});

test('MSGR-33.5: groups-ports delete maps only a 204 to deleted, 403 to forbidden and the handler\'s 404 to missing (reported to the observer once, never awaited); everything else is offline', async () => {
  const auth = { username: 'u', password: 'p' }, uuid = '44444444-4444-4444-8444-4444444444ab', seen = [];
  const answer = (status, body = '') => async (method, path) => { seen.push(`${method} ${path}`); return { status, body: new Uint8Array(Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))) }; };
  const noSuch = { error: { code: 'NOT_FOUND', message: 'no such group', requestId: 'req-1' } }, routeMissing = { error: { code: 'NOT_FOUND', message: 'route DELETE /x not found', requestId: 'req-1' } };
  const run = async (send, observer = () => undefined, id = uuid, credentials = auth) => httpsGroups(send, () => credentials, observer).delete(id);
  assert.deepEqual(await run(answer(204)), { state: 'deleted' });
  assert.deepEqual(seen, [`DELETE /v1/groups/${uuid}`]);
  assert.deepEqual(await run(answer(403, { error: { code: 'FORBIDDEN', message: 'only an admin can disband the group', requestId: 'req-1' } })), { state: 'forbidden' });
  const told = [];
  let release;
  const hung = new Promise((resolve) => { release = resolve; });
  assert.deepEqual(await within(run(answer(404, noSuch), (id) => { told.push(id); return hung; }), 'an observer that never settles does not hold the answer'), { state: 'missing' });
  assert.deepEqual(told, [uuid], 'the observer heard it exactly once');
  release();
  for (const [name, send] of [['bare 404', answer(404)], ['route 404', answer(404, routeMissing)], ['500', answer(500, { error: { code: 'INTERNAL' } })], ['401', answer(401)],
    ['426', answer(426)], ['429', answer(429)], ['a 200', answer(200, {})], ['a transport error', async () => { throw new Error('socket hang up'); }]]) {
    const heard = [];
    assert.deepEqual(await run(send, (id) => heard.push(id)), { state: 'offline' }, name);
    assert.deepEqual(heard, [], `${name} is not reported as a disband`);
  }
  seen.length = 0;
  assert.deepEqual(await run(answer(204), undefined, uuid, null), { state: 'offline' }, 'no credentials');
  assert.deepEqual(await run(answer(204), undefined, uuid.toUpperCase()), { state: 'offline' }, 'a non-lowercase id');
  assert.deepEqual(await run(answer(204), undefined, '../groups'), { state: 'offline' });
  assert.deepEqual(seen, [], 'none of those reached the network');
});

test('MSGR-33.5 AC5: nothing the disband touches logs the group name, message text or keys (success, 403 and offline paths)', async () => {
  await withGroup(async (g, ctx) => {
    const logs = captureLogs();
    let chunks;
    try {
      g.relay.mode.delete = 'forbidden'; await g.call('groups.disband', { ref: ctx.ref });
      g.relay.mode.delete = 'down'; await g.call('groups.disband', { ref: ctx.ref });
      g.relay.mode.delete = undefined; await g.call('groups.disband', { ref: ctx.ref });
      await g.settled('logged');
    } finally { chunks = logs.restore(); }
    const text = chunks.join('\n');
    const secrets = [GROUP_NAME, MARKER, `${MARKER}-own`, 'quartz-lantern-draft', 'quartz-story-group', bookClubKey.toString('base64'), bookClubKey.toString('hex'), disbandText(groupId),
      groupId, g.own, sender, ...g.f.accounts.keys()];
    for (const secret of secrets) assert.equal(text.includes(secret), false, `no log chunk carries ${secret.slice(0, 12)}...`);
    assert.equal(deleted(g), 3, 'the three attempts really ran');
  });
});
