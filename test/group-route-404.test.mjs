// MSGR-33.14-DESKTOP AC2 (main process): ANY group route the relay answers 404 "no such group" for a group this computer holds runs the
// same wipe, through the production group HTTP client (groups-ports.ts httpsGroups with the wipe's observer) and the production services
// that call it: groups.info (GET), the member service's journalled-leave settle (GET), groups.edit and groups.setRole (PATCH), and a
// group send (PUT /v1/groups/<id>/messages, whose 404 has no body to verify, so it triggers a GET check). The relay fake is transcribed
// from msgr-server (fixtures/groups/relay.mjs): the handler's own 404 NOT_FOUND "no such group" is what a disband leaves behind, while
// the router's route-not-found 404 and a bare 404 are NOT a disband and never wipe. Only the relay and the clock are controlled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { httpsGroups } from '../dist/main/groups-ports.js';
import { readApplied } from '../dist/main/sync.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { MARKER, assertWiped, groupId, held, seedBookClub } from './fixtures/groups/disband.mjs';

async function withGroup(body, { seed = true } = {}) {
  const g = await groupsFixture({ extraMembers: 1 });
  try { await body(g, seed ? await seedBookClub(g) : null); } finally { await g.cleanup(); }
}
const auth = (g) => () => { const c = g.f.h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
const heldGroups = (g) => readApplied(g.f.h.store()).groups.some((x) => x.groupId === groupId);

test('MSGR-33.14 AC2 GET 404 (groups.info) runs the wipe: the group, its history and keys are gone and groups.info no longer finds it', async () => {
  await withGroup(async (g, ctx) => {
    g.relay.disband(groupId);
    const shown = await g.call('groups.info', { ref: ctx.ref });
    await g.settled('wiped by the info refresh');
    await assertWiped(g, ctx);
    assert.equal(typeof shown.found, 'boolean');
    assert.equal((await g.call('groups.info', { ref: ctx.ref })).found, false, 'the wiped ref answers found:false');
  });
});

test('MSGR-33.14 AC2 GET 404 (the member service settling a journalled leave) runs the wipe', async () => {
  await withGroup(async (g, ctx) => {
    await g.f.h.store().put('inbox', 'group-leave', { format: 'msgr-group-leave/1', groupId });
    g.relay.disband(groupId);
    await g.members.resume(); await g.settled('wiped by the leave settle');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC2 PATCH 404 (groups.edit) runs the wipe and saves nothing', async () => {
  await withGroup(async (g, ctx) => {
    // The details panel reads the record first (the info record then sits at the held revision), so Save goes straight to its PATCH.
    await g.call('groups.info', { ref: ctx.ref }); await g.settled('record read');
    const gets = g.relay.used('GET', `/v1/groups/${groupId}`).length;
    g.relay.disband(groupId);
    const answer = await g.call('groups.edit', { ref: ctx.ref, name: 'quartz renamed', about: 'quartz about', picture: 'keep' });
    await g.settled('wiped by the edit');
    assert.notEqual(answer.state, 'saved', 'a 404 never saves');
    assert.equal(g.relay.used('GET', `/v1/groups/${groupId}`).length, gets, 'no GET: the wipe came from the PATCH\'s own 404');
    assert.ok(g.relay.used('PATCH', `/v1/groups/${groupId}`).length >= 1, 'the PATCH went out');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC2 PATCH 404 (groups.setRole) runs the wipe', async () => {
  await withGroup(async (g, ctx) => {
    const roster = await g.call('groups.members', { ref: ctx.ref, stamp: '' });
    const member = roster.rows.findIndex((r) => r.role === 'member' && !r.mine);
    assert.ok(member >= 0 && roster.manage === true, 'fixture: this account manages a roster with another member');
    g.relay.disband(groupId);
    const answer = await g.call('groups.setRole', { ref: ctx.ref, memberRef: roster.rows[member].memberRef, role: 'admin' });
    await g.settled('wiped by the role change');
    assert.notEqual(answer.state, 'saved');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC2 a group send answered 404 (no body to verify) triggers one GET check, whose handler 404 wipes', async () => {
  await withGroup(async (g, ctx) => {
    g.relay.disband(groupId);
    await g.call('messages.send', { ref: ctx.ref, text: 'quartz-lantern-late', quoteRef: '' });
    await g.settled('wiped by the send answer');
    assert.ok(g.relay.used('GET', `/v1/groups/${groupId}`).length >= 1, 'the verification GET was made');
    await assertWiped(g, ctx);
  });
});

test('MSGR-33.14 AC2 a router route-not-found 404 and a bare 404 are not a disband: nothing is wiped (an edge or version skew must not delete a group)', async () => {
  await withGroup(async (g, ctx) => {
    // The record is read once first (the info record then sits at the held revision, so groups.edit goes straight to its PATCH).
    await g.call('groups.info', { ref: ctx.ref }); await g.settled('record read');
    const before = await held(g, ctx), requests = (method) => g.relay.used(method, `/v1/groups/${groupId}`).length;
    for (const mode of ['route-404', 'bare-404']) {
      g.relay.mode.get = mode; g.relay.mode.patch = mode;
      const [gets, patches] = [requests('GET'), requests('PATCH')];
      g.f.h.clock.now += 31_000; // past groups.info's refresh interval, so it asks the relay again
      await g.call('groups.info', { ref: ctx.ref });
      await g.call('groups.edit', { ref: ctx.ref, name: 'quartz renamed', about: 'quartz about', picture: 'keep' });
      await g.settled(`${mode} answered`);
      assert.ok(requests('GET') > gets && requests('PATCH') > patches, `${mode}: the GET and the PATCH really went out`);
      assert.deepEqual(await held(g, ctx), before, `${mode} deletes nothing`);
    }
  });
});

test('MSGR-33.14 AC2 a 404 for a group this computer does not hold writes nothing', async () => {
  await withGroup(async (g) => {
    const f = g.f, other = '77777777-7777-4777-8777-777777777777', store = f.h.store();
    const before = JSON.stringify([store.get('profile', 'linked-state'), store.get('inbox', 'group-wipe') ?? null, store.get('inbox', 'messages-progress') ?? null]);
    const client = httpsGroups(f.h.http, auth(g), (id) => f.groupDisband.gone(id));
    assert.deepEqual(await client.get(other), { state: 'missing', noSuchGroup: true });
    assert.deepEqual(await client.patch(other, '{}'), { state: 'offline' });
    await g.settled('unheld 404');
    assert.equal(JSON.stringify([store.get('profile', 'linked-state'), store.get('inbox', 'group-wipe') ?? null, store.get('inbox', 'messages-progress') ?? null]), before, 'no write');
    assert.equal(heldGroups(g), true, 'the held group is untouched');
    assert.equal(f.h.search.query(MARKER).length, 0, 'no history to disturb');
  }, { seed: false });
});
