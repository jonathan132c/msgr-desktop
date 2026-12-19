// MSGR-11.272-DESKTOP nit 4: the attended media-leg launcher's TURN fixture (test/call-media/turn-fixture.mjs) is exposed on the host's
// own IPv4 address, so it answers only this host's own addresses (a source outside `clients` is dropped silently and counted in
// stats.refused) and relays only to and from permitted peers (RFC 5766 sections 8, 9 and 11: CreatePermission and ChannelBind install a
// peer IP per allocation; a Send indication or ChannelData to a peer without one, ChannelData on an unbound channel, and a datagram
// from a peer without one arriving at the relay are discarded and counted in stats.dropped). The fixture is driven over real UDP by an
// independent minimal client (fixtures/calls/turn-client.mjs) on 127.0.0.1. Absence is proven by the fixture's own counters under a
// bounded named wait, each paired with a permitted positive control, so a quiet no-op cannot pass. The bind-to-loopback half of the
// nit is DECLINED in a source comment (N4f pins it). Pre-fix red run retained as fixtures/calls/retained/msgr-11-272-prefix-red.log
// (fixtures/calls/prefix-red-msgr-11-272.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startTurn } from './call-media/turn-fixture.mjs';
import { listener, settled, turnClient } from './fixtures/calls/turn-client.mjs';

const password = 'turn-fixture-test-password', host = '127.0.0.1';
const ALLOCATED = 0x0103, REFRESHED = 0x0104, PERMITTED = 0x0108, BOUND = 0x0109, CHALLENGE = 0x0113, BINDING_OK = 0x0101;

async function rig(t, options = {}) {
  const turn = await startTurn({ address: host, password, ...options });
  t.after(() => turn.close());
  const server = { address: host, port: Number(/:(\d+)\?/.exec(turn.url)[1]) };
  const client = await turnClient({ server, password });
  t.after(() => client.close());
  const peer = await listener(host);
  t.after(() => peer.close());
  return { turn, server, client, peer };
}
const dropped = (r, n) => settled(() => r.turn.stats.dropped, (v) => v === n);
const inboxOf = (box, n) => settled(() => box.inbox.length, (v) => v >= n);

test('MSGR-11.272 N4a a Send indication to a peer without a permission is not relayed; a permission for another IP does not admit it; a permission for its IP does', async (t) => {
  const r = await rig(t);
  assert.equal((await r.client.allocate())?.type, ALLOCATED);
  await r.client.send(host, r.peer.port, 'no permission');
  assert.equal(await dropped(r, 1), 1, 'the fixture discarded and counted the Send to an unpermitted peer');
  assert.deepEqual(r.peer.inbox, [], 'nothing reached the peer');
  assert.equal(await r.client.createPermission('192.0.2.9'), PERMITTED);
  await r.client.send(host, r.peer.port, 'other ip permitted');
  assert.equal(await dropped(r, 2), 2, 'a permission is per peer IP: another IP\'s does not admit this peer');
  assert.deepEqual(r.peer.inbox, []);
  assert.equal(await r.client.createPermission(host), PERMITTED);
  await r.client.send(host, r.peer.port, 'permitted');
  assert.equal(await inboxOf(r.peer, 1), 1, 'positive control: the permitted Send arrives');
  assert.equal(r.peer.inbox[0].data.toString(), 'permitted');
  assert.equal(r.turn.stats.dropped, 2, 'a permitted Send is not counted as dropped');
});

test('MSGR-11.272 N4b a datagram from a peer without a permission is not delivered to the client; after CreatePermission it arrives as a Data indication', async (t) => {
  const r = await rig(t);
  const allocation = await r.client.allocate();
  assert.equal(allocation?.type, ALLOCATED);
  await r.peer.send('stranger', allocation.relayed.port, allocation.relayed.ip);
  assert.equal(await dropped(r, 1), 1, 'the fixture discarded and counted the unpermitted peer\'s datagram');
  assert.deepEqual(r.client.inbox, [], 'no Data indication, no ChannelData reached the client');
  assert.equal(await r.client.createPermission(host), PERMITTED);
  await r.peer.send('hello', allocation.relayed.port, allocation.relayed.ip);
  assert.equal(await inboxOf(r.client, 1), 1, 'positive control: after CreatePermission the datagram arrives');
  assert.deepEqual([r.client.inbox[0].kind, r.client.inbox[0].peer.port, r.client.inbox[0].data.toString()], ['data', r.peer.port, 'hello']);
  assert.equal(r.turn.stats.dropped, 1);
});

test('MSGR-11.272 N4c ChannelBind installs the peer\'s permission and ChannelData flows both ways; ChannelData on an unbound channel is dropped', async (t) => {
  const r = await rig(t);
  const allocation = await r.client.allocate();
  assert.equal(await r.client.channelBind(0x4000, host, r.peer.port), BOUND, 'bound with no CreatePermission');
  await r.client.channelData(0x4000, Buffer.from('to peer'));
  assert.equal(await inboxOf(r.peer, 1), 1, 'ChannelData to the bound peer arrives');
  assert.equal(r.peer.inbox[0].data.toString(), 'to peer');
  await r.peer.send('from peer', allocation.relayed.port, allocation.relayed.ip);
  assert.equal(await inboxOf(r.client, 1), 1, 'the bound peer\'s datagram comes back as ChannelData');
  assert.deepEqual([r.client.inbox[0].kind, r.client.inbox[0].channel, r.client.inbox[0].data.toString()], ['channel', 0x4000, 'from peer']);
  await r.client.channelData(0x4001, Buffer.from('unbound'));
  assert.equal(await dropped(r, 1), 1, 'ChannelData on an unbound channel is discarded and counted');
  assert.equal(r.peer.inbox.length, 1, 'the unbound channel reached nobody');
});

test('MSGR-11.272 N4d regression guard: the 401 challenge, the authenticated Allocate, Refresh and a wrong credential behave as before', async (t) => {
  const r = await rig(t);
  const challenge = await r.client.challenge();
  assert.deepEqual([challenge.type, challenge.realm !== '', challenge.nonce !== ''], [CHALLENGE, true, true]);
  const allocation = await r.client.allocate();
  assert.deepEqual([allocation.type, allocation.relayed.ip, allocation.relayed.port > 0], [ALLOCATED, host, true]);
  assert.equal(await r.client.refresh(), REFRESHED);
  assert.equal(r.turn.stats.allocations, 1);
  const wrong = await turnClient({ server: r.server, password: 'not the password' });
  t.after(() => wrong.close());
  assert.equal((await wrong.allocate())?.type, CHALLENGE, 'a wrong key is challenged again, never allocated');
  assert.equal(r.turn.stats.allocations, 1);
});

test('MSGR-11.272 N4e a request from a source outside `clients` gets no answer and is counted; by default this host\'s own address is answered', async (t) => {
  const limited = await rig(t, { clients: ['192.0.2.1'] });
  assert.equal(await settled(async () => { await limited.client.binding(); return limited.turn.stats.refused; }, (v) => v === 1, 1500), 1, 'the Binding request was refused and counted');
  assert.deepEqual(limited.client.inbox, []);
  assert.equal(await limited.client.binding(), null, 'no Binding answer, no 401 challenge');
  await limited.client.send(host, limited.peer.port, 'indication');
  assert.equal(await settled(() => limited.turn.stats.refused, (v) => v === 3), 3, 'an indication from the same stranger is dropped and counted too');
  assert.deepEqual(limited.peer.inbox, []);
  assert.equal(limited.turn.stats.allocations, 0);
  const open = await rig(t);
  assert.equal((await open.client.binding())?.type, BINDING_OK, 'positive control: the default client list answers this host\'s own address');
  assert.equal(open.turn.stats.refused, 0);
});

test('MSGR-11.272 N4f the header no longer says loopback, the declined loopback bind is named where it applies, and the launcher still passes the host\'s own address', async () => {
  const fixture = await readFile(new URL('./call-media/turn-fixture.mjs', import.meta.url), 'utf8');
  const launcher = await readFile(new URL('./call-media/launcher.mjs', import.meta.url), 'utf8');
  const head = (text) => text.slice(0, text.indexOf('\nimport '));
  assert.doesNotMatch(head(fixture), /loopback/i, 'the fixture header');
  assert.doesNotMatch(head(launcher), /loopback/i, 'the launcher header');
  assert.match(head(fixture).replace(/\n\/\/\s*/g, ' '), /answers only this host's own addresses and relays only to and from permitted peers/);
  assert.match(fixture, /MSGR-11\.272-DESKTOP nit 4[^\n]*DECLINED[\s\S]*?Chromium/,'a source comment at startTurn names the declined loopback bind');
  assert.match(fixture, /export async function startTurn\(\{ address, password, clients/);
  assert.match(launcher, /MSGR-11\.272-DESKTOP nit 4[\s\S]*?DECLINED[\s\S]*?const lanAddress = /, 'a source comment at lanAddress names it too');
  assert.match(launcher, /const address = lanAddress\(\);/);
  assert.match(launcher, /startTurn\(\{ address, password \}\)/);
});
