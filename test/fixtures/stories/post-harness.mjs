// TEST BUILD ONLY (MSGR-23.20-DESKTOP): posting a text story through the PRODUCTION path, composed as main.ts composes it:
// stories-boundary.ts 'stories.post' (through the production dispatcher) -> stories-post.ts createStoryPoster -> stories.ts
// myStoryAudience / acceptedDirect -> messages.ts storyLane() (real libsignal peer sessions) -> delivery.ts sendNow -> the relay.
// Built on fixtures/messages/harness.mjs (real encrypted store, the production initial-sync path, the real delivery session; FAKES
// only at the network edge, which answers PUT /v1/messages/<aci> as msgr-server's storeBatch does, 409 / 410 included, and the
// clock). The phone's newer snapshot adds the direct conversations each acceptance source needs:
//   Alice  (2 devices) accepted by the synced requestState (the retained vector's conversation)
//   Erin   a synced PENDING request this account accepted (the accept:<aci> account-state key)
//   Fay    a contact with no conversation, started here through New message (chats.start: a local start)
//   Gus    a synced ACCEPTED conversation blocked by this account's block:<aci> account-state key
//   Dora   a synced PENDING request (never accepted)
// (the vector's Cara is pending AND flagged blocked; Bob is a contact without a conversation.) Read through the module namespaces,
// so this fixture loads on a pre-fix base (no poster module, no storyLane) for the retained red run.
import { readAccountState } from '../../../dist/main/account-sync-reducers.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import * as boundaryModule from '../../../dist/main/stories-boundary.js';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { alice, bob, cara, entrypoint, groupId, messagesFixture } from '../messages/harness.mjs';
import { peerDevice } from '../messages/peers.mjs';

const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
// MSGR-23.10-DESKTOP: read through the namespace too, so this fixture still loads on a pre-fix base (no group audience modules).
const groupsModule = await import('../../../dist/main/story-groups.js').catch(() => ({}));
const groupsBoundary = await import('../../../dist/main/story-groups-boundary.js').catch(() => ({}));
export { alice, bob, cara, groupId };
export const erin = '66666666-6666-4666-8666-666666666666', fay = '77777777-7777-4777-8777-777777777777';
export const gus = '88888888-8888-4888-8888-888888888888', dora = '55555555-5555-4555-8555-555555555555';
/** The AC1 story: Moss (the renderer's swatch word; the document carries its wire hex #3E6B14), display, no link. */
export const movingDay = Object.freeze({ text: 'Moving day is Sunday. Pizza for anyone with a dolly.', background: 'moss', font: 'display', link: '', audience: 'my-story' });
const direct = (id, aci, title, requestState) => ({ id, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: false, blocked: false, requestState });
const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });

export async function postFixture() {
  const f = await messagesFixture();
  const state = JSON.parse(vector.snapshot);
  for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
  state.conversations.push(direct('conv-erin', erin, 'Erin Vale', 'pending'), direct('conv-gus', gus, 'Gus Moor', 'accepted'), direct('conv-dora', dora, 'Dora Quinn', 'pending'));
  state.contacts.push({ aci: fay, numberHashes: [], username: 'fay.11' });
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
  const account = readAccountState(f.h.store()), now = f.h.clock.now;
  await f.h.store().put('profile', 'account-state', { ...account, versions: { ...account.versions, [`accept:${erin}`]: [now, '1'], [`block:${gus}`]: [now, '1'] } });
  const contact = f.h.chats.contacts().find((c) => c.name === 'fay.11');
  if (!contact || (await f.call('chats.start', { ref: contact.ref })).started !== true) throw new Error('fixture: Fay\'s local start failed');
  for (const aci of [erin, fay, gus, dora]) f.accounts.set(aci, [peerDevice({ aci })]);
  // The relay edge: a scenario may make it refuse (`refuse`: aci -> HTTP status) a PUT /v1/messages/<aci>.
  const refuse = new Map(), route = f.h.hooks.route;
  f.h.hooks.route = (method, path, body) => {
    const aci = method === 'PUT' && path.startsWith('/v1/messages/') ? path.slice('/v1/messages/'.length) : null;
    return aci !== null && refuse.has(aci) ? json(refuse.get(aci), { error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } }) : route(method, path, body);
  };
  const poster = postModule.createStoryPoster?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, now: () => f.h.clock.now,
    lane: () => f.messages.storyLane?.() ?? null, members: () => f.h.chats.members(),
    // The send deadline's timer never fires here: every fake relay answer settles (the deadline is the fake-lane test's).
    timer: () => () => {} }) ?? null;
  const handlers = boundaryModule.storiesBoundary(() => f.stories, () => poster);
  /** stories.post through the production dispatcher; resolves after every consumer settled. */
  const post = async (payload = movingDay) => {
    const answer = await dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'stories.post', payload });
    await f.settled('story posted');
    return answer;
  };
  /** Every PUT /v1/messages/<aci> this computer sent whose items are stories (status + body). */
  const storyPuts = (aci) => f.puts(aci).filter((p) => p.body.messages.some((m) => m.type === 'story'));
  return { f, poster, post, refuse, storyPuts };
}

/** MSGR-23.10-DESKTOP: the synced group's name on the phone's snapshot, and one more synced member whose request is still pending. */
export const tenantsUnion = 'Tenants Union', pendingMember = '00000000-0000-4000-8000-0000000000ff';
/**
 * MSGR-23.10-DESKTOP: posting a story to a GROUP through the production path, composed as main.ts composes it: the dispatcher over
 * storiesBoundary + storyGroupsBoundary -> stories-post.ts (the REQUIRED `groups` port: story-groups.ts over chats.ts members()) ->
 * messages.ts storyLane() sealGroup (deliverGroup: sender-key hand-offs 1:1, ONE groupSeal) -> delivery.ts sendNow group:true -> the
 * relay's PUT /v1/groups/<id>/messages. The phone's newer snapshot renames the synced group "Tenants Union" and adds `pending` pending
 * members; with `extraMembers` 21 its roster is own + Bob + 21 active members = 23 (the pending one is never counted).
 * `refuseGroup.status` makes the relay answer that HTTP status to the group route.
 */
export async function groupPost({ extraMembers = 21, pending = 1, title = tenantsUnion } = {}) {
  const f = await messagesFixture({ extraMembers });
  let stamp = vector.timestamp + 2;
  /** The phone's snapshot of this scenario (a scenario may change it, then deliver it newer through the production initial-sync path). */
  const snapshot = () => {
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) {
      for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
      if (g.groupId === groupId) {
        g.members.push(...Array.from({ length: extraMembers }, (_, i) => ({ aci: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'member' })));
        for (let i = 0; i < pending; i++) g.members.push({ aci: i === 0 ? pendingMember : `00000000-0000-4000-8000-${String(0xf00 + i).padStart(12, '0')}`, role: 'pending' });
      }
    }
    for (const c of state.conversations) if (c.kind === 'group' && c.groupId === groupId) c.title = title;
    return state;
  };
  const deliverSnapshot = async (state) => {
    await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: stamp++ })));
    await f.settled('group snapshot applied');
  };
  await deliverSnapshot(snapshot());
  const refuseGroup = { status: null }, route = f.h.hooks.route;
  f.h.hooks.route = (method, path, body) => (refuseGroup.status !== null && method === 'PUT' && path === `/v1/groups/${groupId}/messages`
    ? json(refuseGroup.status, { error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } }) : route(method, path, body));
  const compose = () => {
    const groups = groupsModule.createStoryGroups?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, members: () => f.h.chats.members() }) ?? null;
    const poster = postModule.createStoryPoster?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, now: () => f.h.clock.now,
      lane: () => f.messages.storyLane?.() ?? null, members: () => f.h.chats.members(), lists: () => null, groups: () => groups, timer: () => () => {} }) ?? null;
    const handlers = Object.freeze({ ...boundaryModule.storiesBoundary(() => f.stories, () => poster), ...(groupsBoundary.storyGroupsBoundary?.(() => groups) ?? {}) });
    return { groups, poster, handlers };
  };
  let launch = compose();
  const log = [];
  const call = async (channel, payload = {}) => {
    const answer = await dispatchCapability(launch.handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    log.push({ channel, json: JSON.stringify(answer) });
    return answer;
  };
  /** Every group row, through the dispatcher: [{ref, name, meta}]. */
  const groupRows = async () => {
    const head = await call('stories.groupAudiences'), rows = [];
    for (let index = 0; index < head.count; index++) { const { ref, name, meta } = await call('stories.groupAudience', { index }); rows.push({ ref, name, meta }); }
    return rows;
  };
  return {
    f, refuseGroup, call, log, groupRows, groupId,
    /** A NEWER phone snapshot (`change` edits this scenario's state first), through the production initial-sync path. */
    async resync(change) { const state = snapshot(); change(state); await deliverSnapshot(state); },
    get service() { return launch.groups; }, get poster() { return launch.poster; },
    /** A second composition over the same store: a fresh per-launch key, so an earlier launch's refs are stale. */
    relaunchServices() { launch = compose(); },
    /** stories.post to `audience` (a group ref, or any string); resolves after every consumer settled. */
    async postTo(audience, payload = movingDay) {
      const answer = await call('stories.post', { ...payload, audience });
      await f.settled('story posted to a group');
      return answer;
    },
    /** The accepted PUT /v1/groups/<id>/messages batches this computer sent (status + body), and the 1:1 items tagged `story` across `acis`. */
    groupPuts: () => f.groupPuts(groupId),
    oneToOneStoryItems: (acis) => acis.flatMap((aci) => f.puts(aci)).flatMap((p) => p.body.messages).filter((m) => m.type === 'story'),
  };
}
