// MSGR-15.5-DESKTOP AC1 (the joiner half) through the production capability dispatcher and the production receive path: joining by an invite
// link, honoring approval BEFORE any group content is exposed, and verifying the key the approving admin sends. This linked desktop is the
// JOINER; Alice (a real libsignal device) is the group's admin, the relay (fixtures/groups/relay.mjs: invite-link, join, GET, PATCH) the only
// fake. The admin's groupKey travels as a real sealed 1:1 envelope through the real delivery session into messages.ts (authorize-before-
// decrypt, decrypt, handOffDocument -> groups-join.ts keyOffered -> ONE GET -> the apply on sync.ts's queue). Every wait is on a production
// settled() signal, bounded and named. Signal first: every clause is red on the base (no groups.join channel); retained pre-fix run
// fixtures/groups/retained/msgr-15-5-prefix-red.log, guard proofs fixtures/groups/retained/msgr-15-5-broken-candidate.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { joinRecordId } from '../dist/main/groups-invite-records.js';
import { readApplied } from '../dist/main/sync.js';
import { alice, bob, groupsFixture, inviteOrigin } from './fixtures/groups/state.mjs';
import { extraMemberAcis } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';

async function withJoin(body, { approval = true, ...options } = {}) {
  const g = await groupsFixture(options);
  try { await body(g, g.seedInviteGroup({ approval })); } finally { await g.cleanup(); }
}
const store = (g) => g.f.h.store();
const journal = (g) => store(g).get('inbox', joinRecordId) ?? null;
const rows = async (g) => (await g.f.call('chats.status')).rows;
const join = (g, link) => g.call('groups.join', { link });
const keyDoc = (invite, key = invite.key, revision = 1) => ({ v: 1, kind: 'groupKey', groupId: invite.gid, key: key.toString('base64'), revision });
/** `device` (a real libsignal peer) holds a session to this computer (installed from its published prekeys once). */
const paired = async (g, device) => { if (!device.hasSession(g.f.me())) await g.f.pairWith(device); return device; };
const offer = async (g, invite, options = {}, sender = alice) => {
  await g.f.deliver([await g.f.frame(await paired(g, g.f.device(sender)), keyDoc(invite, options.key, options.revision))]);
  await g.settled('key offered and verified'); // the detached verification (groups-join.ts) is on the joiner's own queue
};
/** What the relay does when the group's admin approves this account (role member, revision bump). */
const approveOnRelay = (g, invite, role = 'member') => {
  const record = g.relay.groups.get(invite.gid);
  record.members = record.members.map((m) => (m.aci === g.own ? { ...m, role } : m)); record.revision += 1;
  return record.revision;
};
const candidates = (g) => journal(g)?.pending[0]?.candidates.length ?? 0;

test('MSGR-15.5 a link that is not this server\'s invite link answers invalid with zero requests', async () => {
  await withJoin(async (g, invite) => {
    const before = g.f.h.requests.length, id = invite.linkId;
    for (const link of ['', 'nonsense', `http://msgr.example/g/${id}`, `https://evil.example/g/${id}`, `${inviteOrigin}/g/${id.slice(1)}`, `${inviteOrigin}/g/${id.toUpperCase()}x`,
      `${inviteOrigin}/g/${id}?x=1`, `${inviteOrigin}/g/${id}#frag`, `${inviteOrigin}/u/${id}`, `https://user:pw@msgr.example/g/${id}`, `${inviteOrigin}/g/${id}/extra`]) {
      assert.deepEqual(await join(g, link), { schemaVersion: 1, state: 'invalid' }, link);
    }
    assert.equal(g.f.h.requests.length, before, 'no request left');
    assert.equal(journal(g), null);
    await assert.rejects(g.call('groups.join', { link: 'x'.repeat(513) }), /refused/, 'an oversized link refuses whole');
  });
});

test('MSGR-15.5 a reset link fails as expired and stores nothing', async () => {
  await withJoin(async (g, invite) => {
    const rowsBefore = await rows(g);
    g.relay.invites.delete(invite.linkId); g.relay.invites.set(randomBytes(16).toString('hex'), invite.gid); // the admin reset: the new id replaced it
    assert.deepEqual(await join(g, invite.link), { schemaVersion: 1, state: 'expired' });
    assert.equal(g.relay.used('POST', '/v1/groups/join/').length, 1);
    assert.equal(journal(g), null, 'no journal entry');
    assert.equal(g.group(invite.gid), undefined, 'no group in the linked state');
    assert.equal(await rows(g), rowsBefore, 'the chat list is unchanged');
  });
});

test('MSGR-15.5 a disabled link fails as expired: the relay\'s 404 and a 410 both read expired, never joined', async () => {
  await withJoin(async (g, invite) => {
    g.relay.invites.delete(invite.linkId); // disabled: the discarded replacement is an id nobody holds
    assert.equal((await join(g, invite.link)).state, 'expired');
    g.relay.invites.set(invite.linkId, invite.gid); g.relay.mode.join = 'gone';
    assert.equal((await join(g, invite.link)).state, 'expired', '410');
    assert.equal(journal(g), null);
  });
});

test('MSGR-15.5 full and offline are their own answers and store nothing', async () => {
  await withJoin(async (g, invite) => {
    g.relay.maxMembers = 2;
    assert.equal((await join(g, invite.link)).state, 'full');
    g.relay.maxMembers = 1000;
    for (const mode of ['down', 'lost', 'error', 'route-404']) {
      g.relay.mode.join = mode;
      assert.equal((await join(g, invite.link)).state, 'offline', mode);
    }
    assert.equal(journal(g), null); assert.equal(g.group(invite.gid), undefined);
  });
});

test('MSGR-15.5 a pending join exposes no group content: one journal entry, nothing in the linked state, the chat list or a group envelope', async () => {
  await withJoin(async (g, invite) => {
    const rowsBefore = await rows(g);
    assert.deepEqual(await join(g, invite.link), { schemaVersion: 1, state: 'pending' });
    assert.equal(g.relay.groups.get(invite.gid).members.find((m) => m.aci === g.own).role, 'pending');
    assert.equal(journal(g).pending.length, 1); assert.equal(journal(g).pending[0].role, 'pending');
    assert.equal(g.group(invite.gid), undefined, 'no group, name or key in the linked state');
    assert.equal(await rows(g), rowsBefore, 'no conversation in the chat list');
    // A group-tagged envelope naming it is refused BEFORE decrypt: nothing is opened or written.
    const decrypts = g.f.decrypts.length, sealed = await (await paired(g, g.f.device(alice))).seal(g.f.me(), textDoc(g.f.h.clock.now, 'quartz-lantern-group'));
    await g.f.deliver([messageFrame({ type: 'ciphertext', sourceAci: alice, sourceDeviceId: 1, timestamp: g.f.h.clock.now, content: sealed.content, groupId: invite.gid })]);
    assert.equal(g.f.decrypts.length, decrypts, 'refused before decrypt');
    assert.equal(g.group(invite.gid), undefined);
    // Joining again keeps ONE entry (the relay answers the account\'s current role).
    assert.equal((await join(g, invite.link)).state, 'pending'); assert.equal(journal(g).pending.length, 1);
  });
});

test('MSGR-15.5 a key before approval applies nothing: a record that still lists this account as pending, and a GET 403, keep the journal and expose no group', async () => {
  await withJoin(async (g, invite) => {
    await join(g, invite.link);
    await offer(g, invite); // the admin's key arrives (forged early, or sent before the approval landed)
    assert.equal(candidates(g), 1, 'the candidate is journalled first');
    assert.equal(g.relay.used('GET', `/v1/groups/${invite.gid}`).length, 1, 'ONE verifying GET, answered 403 (still pending)');
    assert.equal(g.group(invite.gid), undefined, 'GET 403: nothing applied');
    // A record visible while this account is still pending is no approval either.
    g.relay.mode.get = 'any';
    await g.joins.resume(); await g.settled('resumed while pending');
    assert.equal(g.group(invite.gid), undefined, 'a pending role applies nothing');
    assert.equal(candidates(g), 1, 'the candidate stays for the approval');
    g.relay.mode.get = undefined;
  });
});

test('MSGR-15.5 the approved key applies the group once: member role, an active sender and an authenticated state expose the chat', async () => {
  await withJoin(async (g, invite) => {
    const rowsBefore = await rows(g);
    await join(g, invite.link);
    await offer(g, invite);
    assert.equal(g.group(invite.gid), undefined, 'not yet approved');
    const revision = approveOnRelay(g, invite);
    await g.joins.resume(); await g.settled('approved');
    const group = g.group(invite.gid);
    assert.equal(group.key, invite.key.toString('base64')); assert.equal(group.revision, revision); assert.equal(group.name, 'Hiking');
    assert.deepEqual(group.members.find((m) => m.aci === g.own), { aci: g.own, role: 'member' });
    assert.equal(await rows(g), rowsBefore + 1, 'one conversation appeared');
    assert.ok(await g.ref('Hiking'), 'the chat list lists it');
    assert.equal(journal(g), null, 'the journal entry is dropped');
    assert.equal((await g.call('groups.info', { ref: await g.ref('Hiking') })).found, true);
  });
});

test('MSGR-15.5 R-d: a key that does not open the group state is dropped, and so is one from a sender who is not an active member', async () => {
  await withJoin(async (g, invite) => {
    await join(g, invite.link);
    approveOnRelay(g, invite);
    await offer(g, invite, { key: randomBytes(32) });
    assert.equal(g.group(invite.gid), undefined, 'a key that does not authenticate the state applies nothing');
    assert.equal(candidates(g), 0, 'and is dropped');
    g.relay.groups.get(invite.gid).members = g.relay.groups.get(invite.gid).members.filter((m) => m.aci !== bob);
    await offer(g, invite, {}, bob);
    assert.equal(g.group(invite.gid), undefined, 'the right key from an account that is not an active member applies nothing');
    assert.equal(candidates(g), 0);
    assert.equal(journal(g).pending.length, 1, 'the join stays journalled for the real key');
    await offer(g, invite);
    assert.equal(g.group(invite.gid).name, 'Hiking', 'the admin\'s real key then applies');
  });
});

test('MSGR-15.5 R-e: under a pending join an unknown sender\'s text, typing and story are refused with only the guid recorded; without a join they are refused before decrypt', async () => {
  await withJoin(async (g, invite) => {
    // The extra member has no direct chat; removed from the synced group it is a sender this computer knows nothing about.
    const stranger = g.f.device(extraMemberAcis(1)[0]);
    await g.f.h.sync.exclusive(async () => {
      const applied = readApplied(store(g));
      await store(g).put('profile', 'linked-state', { ...applied, groups: applied.groups.map((x) => ({ ...x, members: x.members.filter((m) => m.aci !== stranger.aci) })) });
    });
    await paired(g, stranger);
    const send = async (doc, type) => g.f.deliver([await g.f.frame(stranger, doc, type ? { type } : {})]);
    const docs = [[textDoc(g.f.h.clock.now, 'quartz-lantern-stranger')], [{ v: 1, kind: 'typing', action: 'started', timestamp: g.f.h.clock.now }],
      [{ v: 1, kind: 'story', timestamp: g.f.h.clock.now, text: { body: 'quartz-story', background: '#3E6B14', font: 'display' } }, 'story']];
    const before = g.f.decrypts.length, rowsBefore = await rows(g);
    for (const [doc, type] of docs) await send(doc, type);
    assert.equal(g.f.decrypts.length, before, 'with no pending join every one is refused before decrypt');
    await join(g, invite.link);
    for (const [doc, type] of docs) await send(doc, type);
    assert.ok(g.f.decrypts.length > before, 'a pending join admits the envelope to decryption');
    assert.equal(await rows(g), rowsBefore, 'no chat, request or conversation was created');
    assert.equal(g.group(invite.gid), undefined);
    assert.equal(candidates(g), 0, 'and no candidate was recorded');
  }, { extraMembers: 1 });
});

test('MSGR-15.5 review round 3 (PRRT_kwDOVVY93c7FRmEW): through the production receive path a pending join admits at most maxJoinOnlySenders distinct strangers to decryption', async () => {
  const cap = 8; // groups-join.ts maxJoinOnlySenders
  await withJoin(async (g, invite) => {
    const strangers = extraMemberAcis(cap + 1).map((aci) => g.f.device(aci));
    await g.f.h.sync.exclusive(async () => { // none of them is a member of a synced group: each is a sender this computer knows nothing about
      const applied = readApplied(store(g)), out = new Set(strangers.map((s) => s.aci));
      await store(g).put('profile', 'linked-state', { ...applied, groups: applied.groups.map((x) => ({ ...x, members: x.members.filter((m) => !out.has(m.aci)) })) });
    });
    for (const s of strangers) await paired(g, s);
    await join(g, invite.link);
    const decryptsOf = async (s, i) => {
      const before = g.f.decrypts.length;
      await g.f.deliver([await g.f.frame(s, textDoc(g.f.h.clock.now + i, `quartz-budget-${i}`))]);
      return g.f.decrypts.length - before;
    };
    for (const [i, s] of strangers.slice(0, cap).entries()) assert.ok(await decryptsOf(s, i) > 0, `stranger ${i} is within the budget: admitted to decryption`);
    assert.equal(await decryptsOf(strangers[cap], cap), 0, `stranger ${cap} is past the budget: refused as unknown-sender before decrypt`);
    assert.ok(await decryptsOf(strangers[0], cap + 1) > 0, 'an already admitted sender (the admin\'s later envelopes) stays admitted');
    assert.equal(g.group(invite.gid), undefined);
  }, { extraMembers: cap + 1 });
});

test('MSGR-11.273 N1 (receive path): strangers that fill every candidate slot with forged keys before approval no longer strand the admin\'s only groupKey', async () => {
  const slots = 4; // groups-invite-records.ts maxCandidates
  await withJoin(async (g, invite) => {
    const strangers = extraMemberAcis(slots);
    await g.f.h.sync.exclusive(async () => { // each is a sender this computer knows nothing about (joinOnly), so none is a synced group member
      const applied = readApplied(store(g)), out = new Set(strangers);
      await store(g).put('profile', 'linked-state', { ...applied, groups: applied.groups.map((x) => ({ ...x, members: x.members.filter((m) => !out.has(m.aci)) })) });
    });
    // Every stranger pairs from the published bundle WITHOUT its one-time prekey (the first stranger's first message would consume it, and the
    // fixture's bundle holds one key): the signed + Kyber last-resort prekeys still open a session.
    const bundle = { ...await g.f.h.publishPrekeys(), oneTimePreKeys: [] };
    for (const aci of strangers) await g.f.device(aci).installFromUpload(g.f.me(), bundle, g.f.h.ctx.registrationId);
    const rowsBefore = await rows(g);
    await join(g, invite.link);
    for (const aci of strangers) await offer(g, invite, { key: randomBytes(32) }, aci); // each is journalled (and answered 403: still pending)
    assert.equal(candidates(g), slots, 'every slot is held by a forger');
    approveOnRelay(g, invite); // the admin approves FIRST (approve() PATCHes, then hands the key over), then sends the key exactly once
    await offer(g, invite);
    await g.joins.resume(); await g.settled('the held offer verified');
    const group = g.group(invite.gid);
    assert.equal(group?.name, 'Hiking', 'the admin\'s one offer applied the group');
    assert.equal(group.key, invite.key.toString('base64'));
    assert.equal(journal(g), null, 'the entry is dropped with its forged candidates');
    assert.equal(await rows(g), rowsBefore + 1, 'one conversation appeared');
  }, { extraMembers: slots });
});
